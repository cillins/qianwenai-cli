import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runRagManagement } from '../../src/services/rag-management.js';
import { runCommand } from '../integration/helpers.js';

const gateway = 'https://maas.qianwenaiapi.com/api/v1/';
const base = gateway + 'indices/rag/index/';
const http = vi.fn<typeof fetch>();
const run = (...args: string[]) => runCommand(['rag', ...args, '--format', 'json']);
const index = ['--index-id', 'kb-1'];
const status = ['doc', 'status', ...index, '--job-id', 'job-1'];
const task = { pipelineId: 'kb-1', ingestionId: 'job-1', status: 'PENDING' };
const doc = { doc_id: 'doc-1', doc_name: '售后', status: 'FINISH', ingestion_id: 'job-1' };
const complete = { ingestion_status: 'COMPLETED', total_count: 1, rows: [doc] };
const reply = (data?: unknown) =>
  http.mockResolvedValueOnce(
    Response.json({ code: 'Success', success: true, data, request_id: 'req' }),
  );
function request(i = 0) {
  const [url, init] = http.mock.calls[i];
  return {
    url: String(url),
    method: init?.method,
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    auth: new Headers(init?.headers).get('Authorization'),
    redirect: init?.redirect,
  };
}

beforeEach(() => {
  vi.stubEnv('QIANWEN_API_KEY', 'offline-kb-key');
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  http.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('knowledge base writes', () => {
  it('creates a standard document index only from the given file IDs and returns a resumable job', async () => {
    reply(task);
    const result = await run(
      'create',
      '--name',
      '商品',
      '--file-id',
      'f1',
      '--file-id',
      'f2',
      '--file-id',
      'f1',
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      index_id: 'kb-1',
      job_id: 'job-1',
      ingestion_status: 'PENDING',
      file_ids: ['f1', 'f2'],
      request_id: 'req',
    });
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + 'create_v2',
      auth: 'Bearer offline-kb-key',
      redirect: 'error',
      body: {
        name: '商品',
        description: '商品',
        sourceType: 'DATA_CENTER_FILE',
        docIds: ['f1', 'f2'],
        dataSources: [{ sourceType: 'DATA_CENTER_FILE' }],
        pipelineCommercialType: 'standard',
        structureType: 'unstructured',
        knowledgeType: 'document',
        knowledgeScene: 'basic_document_qa',
        embeddingModelName: 'text-embedding-v4',
      },
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('integrates local uploads with explicit files, waits for indexing and never forwards the API key to OSS', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-integration-'));
    const path = join(dir, 'manual.txt');
    try {
      writeFileSync(path, 'refund policy');
      reply({ categoryList: [] });
      reply({
        leaseId: 'lease',
        param: {
          url: 'https://example.oss-cn-beijing.aliyuncs.com/upload?Signature=private',
          method: 'PUT',
          headers: { 'Content-Type': 'text/plain' },
        },
      });
      http.mockResolvedValueOnce(new Response(null));
      reply({ fileId: 'uploaded' });
      reply({ status: 'PARSE_SUCCESS' });
      reply(task);
      reply(complete);
      const result = await run(
        'doc',
        'add',
        ...index,
        '--file',
        path,
        '--file-id',
        'existing',
        '--wait',
        '--api-key',
        'override',
      );
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        index_id: 'kb-1',
        job_id: 'job-1',
        ingestion_status: 'COMPLETED',
        rows: [doc],
      });
      expect(result.stdout + result.stderr).not.toMatch(/Signature|private|override|lease/);
      expect(request(2)).toMatchObject({ method: 'PUT', auth: null, redirect: 'error' });
      for (const i of [0, 1, 3, 4, 5, 6]) expect(request(i).auth).toBe('Bearer override');
      expect(request(5).url).toBe(base + 'job/create');
      expect(request(5).body).toEqual({
        indexId: 'kb-1',
        docIds: ['existing', 'uploaded'],
        sourceType: 'DATA_CENTER_FILE',
      });
      expect(request(6).method).toBe('GET');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('updates only requested fields and preserves the minimum score zero', async () => {
    reply({ id: 'kb-1' });
    const result = await run('update', ...index, '--rerank-min-score', '0');
    expect(result.exitCode).toBe(0);
    expect(request().url).toBe(base + 'update');
    expect(request().body).toEqual({ id: 'kb-1', rerankMinScore: 0 });
  });

  it('deletes only the selected document, leaving the source file and index intact', async () => {
    reply({ deleted: ['doc-1'] });
    const result = await run('doc', 'delete', ...index, '--doc-id', 'doc-1', '--yes');
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + 'delete_file',
      body: { index_id: 'kb-1', doc_ids: ['doc-1'] },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ doc_id: 'doc-1', deleted: ['doc-1'] });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('does not claim an unconfirmed document deletion in text output', async () => {
    reply({ deleted: [] });
    const result = await runCommand([
      'rag',
      'doc',
      'delete',
      ...index,
      '--doc-id',
      'doc-1',
      '--yes',
      '--format',
      'text',
    ]);
    expect(result.stdout).toContain('Deletion requested');
    expect(result.stdout).not.toContain('Deleted document');
  });

  it('requires a valid success receipt for a single, non-cascading index deletion', async () => {
    reply();
    const result = await run('delete', ...index, '--yes');
    expect(JSON.parse(result.stdout)).toEqual({
      success: true,
      index_id: 'kb-1',
      request_id: 'req',
    });
    expect(request()).toMatchObject({
      url: base + 'delete',
      method: 'POST',
      body: { index_id: 'kb-1' },
    });
    expect(http).toHaveBeenCalledTimes(1);
    http.mockResolvedValueOnce(Response.json({}));
    const broken = await run('delete', ...index, '--yes');
    expect(broken.exitCode).not.toBe(0);
    expect(broken.stdout).toBe('');
  });

  it.each([
    { data: {} },
    { success: true, data: { success: false, message: 'Not deleted' } },
    { data: { status: 'FAILED' } },
  ])('rejects misleading deletion receipts', async (receipt) => {
    http.mockResolvedValueOnce(Response.json(receipt));
    const result = await run('delete', ...index, '--yes');
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe('');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('redacts keys in HTTP 200 errors and does not replay writes', async () => {
    http.mockResolvedValueOnce(
      Response.json({
        code: 'AccessDenied',
        status: 403,
        requestId: 'denied-request',
        message: 'denied offline-kb-key',
      }),
    );
    const failed = await run('create', '--name', '手册', '--file-id', 'f1', '--wait');
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).not.toContain('offline-kb-key');
    expect(JSON.parse(failed.stderr).error).toMatchObject({
      code: 'AccessDenied',
      message: expect.stringContaining('denied-request'),
    });
    expect(http).toHaveBeenCalledTimes(1);
  });
});

describe('RAG management input', () => {
  it.each([
    ['create', '--name', 'a'],
    ['create', '--file-id', 'f'],
    ['create', '--name', 'a/b', '--file', 'f'],
    ['create', '--name', 'a', '--file-id', 'f', '--description', 'x'.repeat(201)],
    ['update', ...index],
    ['update', ...index, '--name', ' '],
    ...['NaN', '1.01', '-1', '0x1', ''].map((score) => [
      'update',
      ...index,
      '--rerank-min-score',
      score,
    ]),
    ['delete', ...index],
    ['delete', ...index, '--yes', '--api-key', '  '],
    ['delete', '--yes'],
    ['doc', 'list'],
    ['doc', 'list', ...index, '--page', '0'],
    ['doc', 'add', ...index],
    ['doc', 'add', '--file', 'f'],
    ['doc', 'add', ...index, '--file-id', ' '],
    ['doc', 'delete', ...index, '--doc-id', 'd'],
    ['doc', 'delete', ...index, '--yes'],
    ['doc', 'delete', '--doc-id', 'd', '--yes'],
    ['doc', 'status', ...index],
    ['service', 'list', '--page-size', '101'],
  ])(
    'blocks invalid or unconfirmed operations before sending requests (%s %s)',
    async (...args) => {
      const result = await run(...args);
      expect(result.exitCode).toBe(4);
      expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
      expect(result.stdout).toBe('');
      expect(http).not.toHaveBeenCalled();
    },
  );
});

describe('job status and discovery', () => {
  it('encodes both IDs in a read-only status query and returns immediately by default', async () => {
    reply({ ingestion_status: 'PENDING', rows: [] });
    const result = await run('doc', 'status', '--index-id', 'a&b', '--job-id', 'one/two');
    expect(JSON.parse(result.stdout)).toMatchObject({
      job_id: 'one/two',
      index_id: 'a&b',
      ingestion_status: 'PENDING',
    });
    const url = new URL(request().url);
    expect(url.origin + url.pathname).toBe(gateway + 'indices/rag/index_job/status');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      index_id: 'a&b',
      job_id: 'one/two',
    });
    expect(request().body).toBeUndefined();
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('waits for a running job without resubmitting the creation', async () => {
    vi.useFakeTimers();
    reply(task);
    reply({ ingestion_status: 'RUNNING' });
    reply(complete);
    const pending = run('create', '--file-id', 'f1', '--name', '产品', '--wait');
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      index_id: 'kb-1',
      job_id: 'job-1',
      ingestion_status: 'COMPLETED',
      rows: [doc],
    });
    expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET']);
  });

  it('checks all result pages for partial failures on a completed import', async () => {
    reply({ ...complete, total_count: 2 });
    reply({
      ...complete,
      total_count: 2,
      rows: [{ doc_id: 'doc-2', status: 'PARSE_FAILED', message: 'bad file' }],
    });
    const failed = await run(...status, '--wait');
    expect(new URL(request(1).url).searchParams.get('page_number')).toBe('2');
    expect(failed.exitCode).toBe(1);
    expect(JSON.parse(failed.stderr).error.code).toBe('RAG_IMPORT_FAILED');
    expect(failed.stderr).toContain('doc-2');
    expect(failed.stderr).toContain('--job-id job-1');
  });

  it.each([
    { page_number: 1 },
    { id: 'wrong-job' },
    { ingestion_status: 'FAILED' },
    { rows: [doc] },
  ])('does not count a stale or mismatched second page as success', async (overrides) => {
    reply({ ...complete, total_count: 2 });
    reply({ ...complete, total_count: 2, rows: [{ ...doc, doc_id: 'doc-2' }], ...overrides });
    const failed = await run(...status, '--wait');
    expect(failed.exitCode).toBe(1);
    expect(failed.stdout).toBe('');
    expect(failed.stderr).toContain('--job-id job-1');
  });

  it('exposes the original failure on a status query and fails a waited job', async () => {
    const failure = { ingestion_status: 'FAILED', ingestion_message: 'indexing failed' };
    reply(failure);
    expect(JSON.parse((await run(...status)).stdout)).toMatchObject(failure);
    reply(failure);
    const waited = await run(...status, '--wait');
    expect(waited.exitCode).toBe(1);
    expect(waited.stderr).toContain('indexing failed');
  });

  it('times out without cancelling or retrying the import and includes both IDs', async () => {
    vi.useFakeTimers();
    http.mockImplementation(async () => Response.json({ data: { ingestion_status: 'PENDING' } }));
    const pending = run(...status, '--wait');
    await vi.runAllTimersAsync();
    const timedOut = await pending;
    expect(timedOut.exitCode).toBe(8);
    expect(timedOut.stderr).toContain('RAG_IMPORT_TIMEOUT');
    expect(timedOut.stderr).toContain('--index-id kb-1 --job-id job-1');
    expect(http.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });

  it('lists indexed document and job IDs for the requested page', async () => {
    reply({ rows: [doc] });
    const result = await runCommand([
      'rag',
      'doc',
      'list',
      ...index,
      '--page',
      '3',
      '--page-size',
      '15',
      '--format',
      'text',
    ]);
    const url = new URL(request().url);
    expect(url.origin + url.pathname).toBe(base + 'files');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      page_number: '3',
      page_size: '15',
      index_id: 'kb-1',
    });
    expect(result.stdout).toMatch(/doc-1.*售后.*FINISH.*job-1/);
  });

  it('discovers only published search services, including those with undeployed edits', async () => {
    const service = {
      agent_id: 'a',
      agent_name: '售后',
      agent_scene: 'search',
      agent_status: 'edited',
      pipeline_list: [{ pipeline_id: 'kb-1' }],
    };
    reply({
      rows: [
        service,
        { ...service, agent_scene: 'chat' },
        { ...service, agent_status: 'draft' },
        { ...service, agent_status: 'deleted' },
      ],
    });
    const result = await run('service', 'list');
    expect(request()).toMatchObject({
      method: 'POST',
      url: gateway + 'indices/rag/app/list',
      body: {
        agent_scene: 'search',
        agent_status: 'deployed',
        page_number: 1,
        page_size: 10,
      },
    });
    expect(JSON.parse(result.stdout).rows).toEqual([service]);
    reply({ rows: [service] });
    const text = await runCommand(['rag', 'service', 'list', '--format', 'text']);
    expect(text.stdout).toMatch(/a.*售后.*kb-1/);
  });
});

describe('multimodal index creation and category/chunking imports', () => {
  it('maps table knowledge type to structured with basic_table_qa and omits document defaults', async () => {
    reply(task);
    const result = await run('create', '--name', '数据表', '--type', 'table', '--file-id', 'f1');
    expect(result.exitCode).toBe(0);
    expect(request().body).toEqual({
      name: '数据表',
      description: '数据表',
      structureType: 'structured',
      knowledgeType: 'table',
      knowledgeScene: 'basic_table_qa',
      pipelineCommercialType: 'standard',
      sinkType: 'DEFAULT',
      sourceType: 'DATA_CENTER_FILE',
      docIds: ['f1'],
      dataSources: [{ sourceType: 'DATA_CENTER_FILE' }],
    });
  });

  it('creates image_qa and visual_perception_qa indexes with required multimodal embedding model', async () => {
    reply(task);
    const img = await run(
      'create',
      '--name',
      '图片库',
      '--type',
      'image',
      '--multimodal-embedding-model',
      'qwen3-vl-embedding',
      '--category-id',
      'c-1',
      '--category-id',
      'c-2',
      '--category-id',
      'c-1',
    );
    expect(img.exitCode).toBe(0);
    expect(JSON.parse(img.stdout)).toEqual({
      index_id: 'kb-1',
      job_id: 'job-1',
      category_ids: ['c-1', 'c-2'],
      ingestion_status: 'PENDING',
      request_id: 'req',
    });
    expect(request().body).toEqual({
      name: '图片库',
      description: '图片库',
      structureType: 'unstructured',
      knowledgeType: 'image',
      knowledgeScene: 'image_qa',
      pipelineCommercialType: 'standard',
      sinkType: 'DEFAULT',
      multimodalEmbeddingModelName: 'qwen3-vl-embedding',
      sourceType: 'DATA_CENTER_CATEGORY',
      categoryIds: ['c-1', 'c-2'],
      dataSources: [{ sourceType: 'DATA_CENTER_CATEGORY' }],
    });
    expect(request().body).not.toHaveProperty('docIds');

    reply(task);
    const visual = await run(
      'create',
      '--name',
      '视觉库',
      '--scene',
      'visual_perception_qa',
      '--embedding-model',
      'text-embedding-v4',
      '--multimodal-embedding-model',
      'qwen3-vl-embedding',
      '--chunk-size',
      '800',
      '--file-id',
      'f-1',
    );
    expect(visual.exitCode).toBe(0);
    expect(request(1).body).toMatchObject({
      structureType: 'unstructured',
      knowledgeType: 'document',
      knowledgeScene: 'visual_perception_qa',
      embeddingModelName: 'text-embedding-v4',
      multimodalEmbeddingModelName: 'qwen3-vl-embedding',
      chunkSize: 800,
    });
  });

  it('auto-selects BUILT_IN sinkType for lite_document_qa and maps multimedia defaults', async () => {
    reply(task);
    const lite = await run(
      'create',
      '--name',
      '极速库',
      '--scene',
      'lite_document_qa',
      '--file-id',
      'f1',
    );
    expect(lite.exitCode).toBe(0);
    expect(request().body).toMatchObject({
      knowledgeType: 'document',
      knowledgeScene: 'lite_document_qa',
      structureType: 'unstructured',
      sinkType: 'BUILT_IN',
    });

    reply(task);
    const media = await run(
      'create',
      '--name',
      '音视频',
      '--type',
      'multimedia',
      '--file-id',
      'f2',
    );
    expect(media.exitCode).toBe(0);
    expect(request(1).body).toEqual({
      name: '音视频',
      description: '音视频',
      structureType: 'unstructured',
      knowledgeType: 'multimedia',
      knowledgeScene: 'basic_multimedia_qa',
      pipelineCommercialType: 'standard',
      sinkType: 'DEFAULT',
      sourceType: 'DATA_CENTER_FILE',
      docIds: ['f2'],
      dataSources: [{ sourceType: 'DATA_CENTER_FILE' }],
    });
  });

  it('submits doc add with category sourceType and chunking options without omitting sourceType', async () => {
    reply(task);
    const cat = await run(
      'doc',
      'add',
      ...index,
      '--category-id',
      'cate-1',
      '--category-id',
      'cate-2',
      '--category-id',
      'cate-1',
      '--chunk-mode',
      'length',
      '--chunk-size',
      '500',
      '--overlap-size',
      '0',
      '--enable-headers',
    );
    expect(cat.exitCode).toBe(0);
    expect(JSON.parse(cat.stdout)).toEqual({
      index_id: 'kb-1',
      job_id: 'job-1',
      category_ids: ['cate-1', 'cate-2'],
      ingestion_status: 'PENDING',
      request_id: 'req',
    });
    expect(request().url).toBe(base + 'job/create');
    expect(request().body).toEqual({
      indexId: 'kb-1',
      sourceType: 'DATA_CENTER_CATEGORY',
      categoryIds: ['cate-1', 'cate-2'],
      chunkMode: 'length',
      chunkSize: 500,
      overlapSize: 0,
      enableHeaders: true,
    });
    expect(request().body).not.toHaveProperty('docIds');

    reply(task);
    const regex = await run(
      'doc',
      'add',
      ...index,
      '--file-id',
      'f-1',
      '--chunk-mode',
      'regex',
      '--separator',
      ' ',
    );
    expect(regex.exitCode).toBe(0);
    expect(request(1).body).toEqual({
      indexId: 'kb-1',
      sourceType: 'DATA_CENTER_FILE',
      docIds: ['f-1'],
      chunkMode: 'regex',
      separator: ' ',
    });

    reply(task);
    const heading = await run('doc', 'add', ...index, '--file-id', 'f-2', '--chunk-mode', 'h2');
    expect(heading.exitCode).toBe(0);
    expect(request(2).body).toEqual({
      indexId: 'kb-1',
      sourceType: 'DATA_CENTER_FILE',
      docIds: ['f-2'],
      chunkMode: 'h2',
    });

    reply(task);
    const text = await runCommand([
      'rag',
      'doc',
      'add',
      ...index,
      '--category-id',
      'cate-1',
      '--format',
      'text',
    ]);
    expect(text.stdout).toContain('Category IDs: cate-1');
  });

  it('refuses to call job/create or create_v2 without an explicit unambiguous sourceType', async () => {
    const api = vi.fn();
    await expect(
      runRagManagement(
        {
          command: 'doc-add',
          indexId: 'kb-1',
          files: [],
          fileIds: [],
          categoryIds: [],
          wait: false,
        },
        api,
      ),
    ).rejects.toThrow(/files\/file IDs or category IDs/);
    await expect(
      runRagManagement(
        {
          command: 'doc-add',
          indexId: 'kb-1',
          files: [],
          fileIds: ['f1'],
          categoryIds: ['c1'],
          wait: false,
        },
        api,
      ),
    ).rejects.toThrow(/files\/file IDs or category IDs/);
    expect(api).not.toHaveBeenCalled();
  });

  it.each([
    ['create', '--name', 'kb', '--type', 'unknown', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--scene', 'visual_document_qa', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--type', 'table', '--scene', 'image_qa', '--file-id', 'f1'],
    [
      'create',
      '--name',
      'kb',
      '--scene',
      'lite_document_qa',
      '--sink-type',
      'DEFAULT',
      '--file-id',
      'f1',
    ],
    ['create', '--name', 'kb', '--sink-type', 'OTHER', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--type', 'image', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--scene', 'visual_perception_qa', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--embedding-model', ' ', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--multimodal-embedding-model', ' ', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--chunk-size', '0', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--chunk-size', '6001', '--file-id', 'f1'],
    ['create', '--name', 'kb', '--file-id', 'f1', '--category-id', 'c1'],
    ['create', '--name', 'kb', '--category-id', ' '],
    ['doc', 'add', ...index, '--file-id', 'f1', '--category-id', 'c1'],
    ['doc', 'add', ...index, '--category-id', ' '],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'auto'],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'length'],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'length', '--chunk-size', '6001'],
    [
      'doc',
      'add',
      ...index,
      '--file-id',
      'f1',
      '--chunk-mode',
      'length',
      '--chunk-size',
      '500',
      '--overlap-size',
      '1025',
    ],
    [
      'doc',
      'add',
      ...index,
      '--file-id',
      'f1',
      '--chunk-mode',
      'length',
      '--chunk-size',
      '500',
      '--overlap-size',
      '-1',
    ],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'h2', '--overlap-size', '100'],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'regex'],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'regex', '--separator', ''],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'h2', '--separator', '---'],
    ['doc', 'add', ...index, '--file-id', 'f1', '--chunk-mode', 'page', '--chunk-size', '500'],
    [
      'doc',
      'add',
      ...index,
      '--file-id',
      'f1',
      '--chunk-mode',
      'regex',
      '--separator',
      '---',
      '--chunk-size',
      '500',
    ],
  ])('rejects invalid create/doc-add options before network calls (%s %s)', async (...args) => {
    const result = await run(...args);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    expect(result.stdout).toBe('');
    expect(http).not.toHaveBeenCalled();
  });
});

describe('document details and chunk management', () => {
  const detailRow = {
    doc_id: 'doc-1',
    doc_name: 'manual.md',
    status: 'FINISH',
    chunkMode: 'h2',
    chunkSize: 1200,
    overlapSize: 0,
  };
  const chunkNode = {
    text: '完整切片正文内容',
    score: 0,
    metadata: {
      _id: 'chunk-1',
      doc_id: 'doc-1',
      doc_name: 'manual.md',
      title: '概述',
      _chunk_status: 0,
      _chunk_status_message: '成功',
      is_displayed_chunk_content: false,
    },
  };

  it('queries doc details using camelCase pagination and renders chunking fields', async () => {
    reply({ page_number: 2, page_size: 10, total_count: 11, rows: [detailRow] });
    const result = await run('doc', 'details', ...index, '--page', '2', '--page-size', '10');
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({
      method: 'POST',
      url: gateway + 'indices/rag/list/index/file/details',
      body: { indexId: 'kb-1', pageNumber: 2, pageSize: 10 },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ rows: [detailRow], request_id: 'req' });

    reply({ rows: [detailRow] });
    const text = await runCommand(['rag', 'doc', 'details', ...index, '--format', 'text']);
    expect(text.stdout).toMatch(/doc-1.*manual\.md.*FINISH.*h2.*1200.*0/);
  });

  it('rejects doc details page-size above 10 and surfaces HTTP 200 business errors', async () => {
    const tooLarge = await run('doc', 'details', ...index, '--page-size', '11');
    expect(tooLarge.exitCode).toBe(4);
    expect(http).not.toHaveBeenCalled();

    http.mockResolvedValueOnce(
      Response.json({
        code: 'Index.InvalidParameter',
        status_code: 400,
        message: 'bad index',
        request_id: 'det-err',
      }),
    );
    const failed = await run('doc', 'details', ...index);
    expect(failed.exitCode).toBe(1);
    expect(JSON.parse(failed.stderr).error).toMatchObject({
      code: 'Index.InvalidParameter',
      message: expect.stringContaining('det-err'),
    });
  });

  it('lists chunks with pageNum/pageSize defaults and optional docId filter', async () => {
    reply({ total: 1, nodes: [chunkNode] });
    const result = await run('chunk', 'list', ...index, '--doc-id', 'doc-1');
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + 'chunklist',
      body: { indexId: 'kb-1', pageNum: 1, pageSize: 20, docId: 'doc-1' },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      total: 1,
      nodes: [chunkNode],
      request_id: 'req',
    });

    reply({ total: 1, nodes: [chunkNode] });
    const text = await runCommand(['rag', 'chunk', 'list', ...index, '--format', 'text']);
    expect(text.stdout).toMatch(/chunk-1.*manual\.md.*概述.*成功.*hidden/);
    expect(text.stdout).toContain('完整切片正文内容');
  });

  it('adds document chunks with flags and dynamic table/image chunks via --request @file', async () => {
    http.mockResolvedValueOnce(
      Response.json({ code: 'Success', status_code: 200, success: true, request_id: 'add-1' }),
    );
    const docAdd = await run(
      'chunk',
      'add',
      ...index,
      '--data-id',
      'file-1',
      '--title',
      '标题',
      '--content',
      '正文内容示例',
      '--image-url',
      'https://example.com/a.png',
      '--image-url',
      'https://example.com/b.png',
    );
    expect(docAdd.exitCode).toBe(0);
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + 'chunk/create',
      body: {
        pipelineId: 'kb-1',
        dataId: 'file-1',
        field: {
          content: '正文内容示例',
          title: '标题',
          image_urls: ['https://example.com/a.png', 'https://example.com/b.png'],
        },
      },
    });
    expect(JSON.parse(docAdd.stdout)).toEqual({
      index_id: 'kb-1',
      data_id: 'file-1',
      success: true,
      request_id: 'add-1',
    });

    const dir = mkdtempSync(join(tmpdir(), 'rag-chunk-'));
    const payloadPath = join(dir, 'chunk.json');
    try {
      writeFileSync(
        payloadPath,
        JSON.stringify({
          dataId: 'excel-file-1',
          field: { 'Product Name': 'Headphones', 'Unit Price': 299.99 },
        }),
      );
      http.mockResolvedValueOnce(
        Response.json({ code: 'Success', status_code: 200, success: true, request_id: 'add-2' }),
      );
      const tableAdd = await run('chunk', 'add', ...index, '--request', '@' + payloadPath);
      expect(tableAdd.exitCode).toBe(0);
      expect(request(1)).toMatchObject({
        method: 'POST',
        url: base + 'chunk/create',
        body: {
          pipelineId: 'kb-1',
          dataId: 'excel-file-1',
          field: { 'Product Name': 'Headphones', 'Unit Price': 299.99 },
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('updates chunks using pipelineId, supports empty title clearing and --no-displayed', async () => {
    http.mockResolvedValueOnce(
      Response.json({ code: 'Success', status_code: 200, request_id: 'upd-1' }),
    );
    const displayed = await run(
      'chunk',
      'update',
      ...index,
      '--chunk-id',
      'chunk-1',
      '--data-id',
      'file-1',
      '--content',
      '这是超过十个字符的新切片正文',
      '--displayed',
    );
    expect(displayed.exitCode).toBe(0);
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + 'chunk/update',
      body: {
        pipelineId: 'kb-1',
        chunkId: 'chunk-1',
        dataId: 'file-1',
        content: '这是超过十个字符的新切片正文',
        isDisplayedChunkContent: true,
      },
    });
    expect(request().body).not.toHaveProperty('title');

    http.mockResolvedValueOnce(
      Response.json({ code: 'Success', status_code: 200, request_id: 'upd-2' }),
    );
    const cleared = await run(
      'chunk',
      'update',
      ...index,
      '--chunk-id',
      'chunk-1',
      '--data-id',
      'file-1',
      '--content',
      '这是超过十个字符的隐藏切片正文',
      '--title',
      '',
      '--no-displayed',
    );
    expect(cleared.exitCode).toBe(0);
    expect(JSON.parse(cleared.stdout).warning).toContain('rag chunk list');
    expect(request(1).body).toMatchObject({
      pipelineId: 'kb-1',
      title: '',
      isDisplayedChunkContent: false,
    });
  });

  const updateChunk = ['chunk', 'update', ...index, '--chunk-id', 'c1', '--data-id', 'd1'];
  it.each([
    ['--content', '1234567890'],
    ['--content', '--no-displayed'],
    ['--content', '--no-displayed', '--displayed'],
    ['--content', '1234567890', '--title', '--no-displayed', '--displayed'],
    ['--content', '1234567890', '--displayed', '--no-displayed'],
    ['--content', '1234567890', '--no-displayed', '--displayed'],
  ])('rejects missing values or ambiguous visibility before writing (%s %s)', async (...flags) => {
    const result = await run(...updateChunk, ...flags);
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toMatch(/--displayed|requires a value/);
    expect(http).not.toHaveBeenCalled();
  });

  it.each([
    ['add', ['chunk', 'add', ...index, '--content', 'sample text']],
    ['update', [...updateChunk, '--content', 'sample text', '--no-displayed']],
    ['delete', ['chunk', 'delete', ...index, '--chunk-id', 'c1', '--yes']],
  ] as const)(
    'rejects missing or contradictory chunk %s receipts without retrying',
    async (_, args) => {
      for (const receipt of [
        {},
        { data: {} },
        { success: true, data: false },
        { success: true, data: { code: 'Index.InvalidParameter' } },
        { code: 'Success', data: { status: 'FAILED', message: 'failed' } },
        { code: 'Success', data: { status_code: 403 } },
        { code: 'Success', data: { success: false } },
      ]) {
        http.mockResolvedValueOnce(Response.json({ ...receipt, request_id: 'check-write-id' }));
        const result = await run(...args);
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('check-write-id');
        expect(http).toHaveBeenCalledTimes(1);
        http.mockClear();
      }
    },
  );

  it('deletes up to 10 deduplicated chunks with pipelineId and requires valid deletion receipts', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => 'c-' + (i + 1));
    const args = [...ids, 'c-1'].flatMap((id) => ['--chunk-id', id]);
    http.mockResolvedValueOnce(
      Response.json({ code: 'Success', status_code: 200, request_id: 'del-1' }),
    );
    const result = await run('chunk', 'delete', ...index, ...args, '--yes');
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + 'chunk/delete',
      body: { pipelineId: 'kb-1', chunkIds: ids },
    });
    expect(JSON.parse(result.stdout)).toEqual({
      index_id: 'kb-1',
      chunk_ids: ids,
      success: true,
      request_id: 'del-1',
    });

    http.mockResolvedValueOnce(Response.json({ data: {} }));
    const broken = await run('chunk', 'delete', ...index, '--chunk-id', 'c-1', '--yes');
    expect(broken.exitCode).toBe(1);
    expect(broken.stdout).toBe('');
    expect(broken.stderr).toContain('rag chunk list');

    http.mockResolvedValueOnce(
      Response.json({
        code: 'Success',
        status_code: 200,
        success: true,
        data: {},
        request_id: 'del-2',
      }),
    );
    const text = await runCommand([
      'rag',
      'chunk',
      'delete',
      ...index,
      '--chunk-id',
      'c-1',
      '--yes',
      '--format',
      'text',
    ]);
    expect(text.stdout).toContain('Deleted 1 chunk from kb-1: c-1');
  });

  it('surfaces HTTP 200 business failures for chunk writes', async () => {
    http.mockResolvedValueOnce(
      Response.json({
        code: 'Index.RateLimited',
        status: 'FAILED',
        message: 'too fast',
        request_id: 'chk-err',
      }),
    );
    const failed = await run('chunk', 'add', ...index, '--content', 'test content');
    expect(failed.exitCode).toBe(1);
    expect(JSON.parse(failed.stderr).error).toMatchObject({
      code: 'Index.RateLimited',
      message: expect.stringContaining('chk-err'),
    });
  });

  it.each([
    ['chunk', 'list', ...index, '--page-size', '101'],
    ['chunk', 'list', ...index, '--doc-id', ' '],
    ['chunk', 'add', ...index],
    ['chunk', 'add', ...index, '--content', ' '],
    ['chunk', 'add', ...index, '--content', 'a'.repeat(6001)],
    ['chunk', 'add', ...index, '--content', 'ok', '--title', ' '],
    ['chunk', 'add', ...index, '--content', 'ok', '--title', 't'.repeat(51)],
    [
      'chunk',
      'add',
      ...index,
      '--content',
      'ok',
      ...Array.from({ length: 11 }, (_, i) => ['--image-url', 'https://example.com/' + i]).flat(),
    ],
    ['chunk', 'add', ...index, '--content', 'ok', '--request', '{"field":{"content":"ok"}}'],
    ['chunk', 'add', ...index, '--request', '{"field":{}}'],
    ['chunk', 'add', ...index, '--request', '{"fields":{"a":1}}'],
    ['chunk', 'add', ...index, '--request', '{"pipelineId":"other","field":{"a":1}}'],
    ['chunk', 'add', ...index, '--data-id', 'd1', '--request', '{"dataId":"d2","field":{"a":1}}'],
    ['chunk', 'update', ...index, '--chunk-id', 'c1', '--data-id', 'd1', '--content', 'short'],
    [
      'chunk',
      'update',
      ...index,
      '--chunk-id',
      'c1',
      '--data-id',
      'd1',
      '--content',
      ' '.repeat(12),
    ],
    [
      'chunk',
      'update',
      ...index,
      '--chunk-id',
      'c1',
      '--data-id',
      'd1',
      '--content',
      'a'.repeat(6001),
    ],
    [
      'chunk',
      'update',
      ...index,
      '--chunk-id',
      'c1',
      '--data-id',
      'd1',
      '--content',
      '1234567890',
      '--title',
      't'.repeat(51),
    ],
    ['chunk', 'delete', ...index, '--yes'],
    ['chunk', 'delete', ...index, '--chunk-id', 'c1'],
    ['chunk', 'delete', ...index, '--chunk-id', ' ', '--yes'],
    [
      'chunk',
      'delete',
      ...index,
      ...Array.from({ length: 11 }, (_, i) => ['--chunk-id', 'c-' + i]).flat(),
      '--yes',
    ],
  ])('rejects invalid chunk arguments before sending requests (%s %s)', async (...args) => {
    const result = await run(...args);
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe('');
    expect(http).not.toHaveBeenCalled();
  });
});
