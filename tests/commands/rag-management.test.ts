import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
