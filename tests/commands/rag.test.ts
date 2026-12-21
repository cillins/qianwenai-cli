import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../integration/helpers.js';

const base = 'https://maas.qianwenaiapi.com';
const fetchMock = vi.fn<typeof fetch>();
const question = ['--query', '如何退款？'];
const index = ['--index-id', 'i-42', ...question];
const service = ['--agent-id', 'aid-test', ...question];
const run = (cmd: string, ...args: string[]) =>
  runCommand(['--format', 'json', 'rag', cmd, ...args]);
const request = (i = 0) => {
  const [url, init] = fetchMock.mock.calls[i];
  return {
    url: String(url),
    method: init?.method,
    headers: new Headers(init?.headers),
    body: init?.body === undefined ? undefined : JSON.parse(init.body as string),
  };
};

const nodes = [
  { text: '七天', score: 0.8, metadata: { doc_name: '手册', page_number: 2 } },
  { text: '七天', score: 0.6, metadata: { doc_name: '补充条款', page_number: 4 } },
];
const retrieval = { code: 'Success', request_id: 'retrieve-id', data: { nodes, total: 2 } };
const reranked = [
  { index: 1, relevance_score: 0.91 },
  { index: 0, relevance_score: 0.1 },
];
const reply = (value: unknown) => fetchMock.mockResolvedValueOnce(Response.json(value));

beforeEach(() => {
  vi.stubEnv('DASHSCOPE_API_KEY', 'test-dashscope-key');
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('rag commands', () => {
  const hidden = { text: '隐藏条款', metadata: { is_displayed_chunk_content: false } };
  it('excludes hidden passages from the rerank request and the final results', async () => {
    reply({ data: { nodes: [hidden, ...nodes] } });
    reply({ output: { results: reranked } });
    const result = await run('retrieve', ...index);
    expect(result.exitCode).toBe(0);
    expect(request(1).body.input.documents).toEqual(['七天', '七天']);
    expect(JSON.parse(result.stdout).nodes).toHaveLength(2);
    expect(result.stdout).not.toContain(hidden.text);
  });

  it.each([[], ['--no-rerank'], ['--dense-top-k', '10']])(
    'does not expose hidden-only matches or send an empty rerank request',
    async (...flags) => {
      reply({ data: { nodes: [hidden], total: 1 } });
      const result = await run('retrieve', ...index, ...flags);
      expect(JSON.parse(result.stdout)).toMatchObject({ nodes: [], total: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([1, 10])('applies --limit %i after removing hidden service results', async (limit) => {
    reply({ data: { nodes: [hidden, ...nodes], total: 3 } });
    const result = await run('search', ...service, '--limit', String(limit));
    expect(JSON.parse(result.stdout).data).toEqual({ nodes: nodes.slice(0, limit), total: 3 });
  });

  it('lists by name with a single authenticated GET, no body or login', async () => {
    vi.stubEnv('QIANWEN_API_KEY', 'test-cli-key');
    vi.stubEnv('QIANWEN_ENDPOINT', 'https://example.invalid');
    const data = {
      rows: [{ id: 'i-42', name: '产品售后手册' }],
      total_count: 6,
      page_number: 2,
      page_size: 5,
    };
    reply({ code: 'Success', data, request_id: 'list-id' });
    const result = await run('list', '--page', '2', '--page-size', '5', '--index-name', '售后');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ ...data, request_id: 'list-id' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, method, headers, body } = request();
    expect(method).toBe('GET');
    expect(body).toBeUndefined();
    expect(url.split('?')[0]).toBe(base + '/api/v1/indices/rag/index/list');
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      page_number: '2',
      page_size: '5',
      pipeline_name: '售后',
    });
    expect(headers.get('Authorization')).toBe('Bearer test-cli-key');
  });

  it('renders a plain list with the default first page, sanitizing terminal escapes', async () => {
    reply({ data: { rows: [{ id: 'i-42', name: '\x1b[31m售后手册\x1b[0m' }] } });
    const result = await runCommand(['rag', 'list', '--format', 'text']);
    expect(Object.fromEntries(new URL(request().url).searchParams)).toEqual({
      page_number: '1',
      page_size: '10',
    });
    expect(result.stdout).toContain('i-42');
    expect(result.stdout).toContain('售后手册');
    expect(result.stdout).not.toContain('\x1b');
  });

  it.each(
    [
      [],
      ['--rerank'],
      ['--rerank-model', 'qwen3-rerank'],
      ['--dense-top-k', '100', '--sparse-top-k', '100'],
    ].map((args) => ({ args })),
  )(
    'retrieves and reranks once, preserving duplicate text, original scores and metadata ($args)',
    async ({ args }) => {
      reply(retrieval);
      reply({ output: { results: reranked }, request_id: 'rank-id', usage: { total_tokens: 30 } });
      const result = await run('retrieve', ...index, ...args, '--api-key', 'flag-key');
      expect(result.exitCode).toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(request()).toMatchObject({
        url: base + '/api/v1/indices/rag/index/retrieve',
        method: 'POST',
        body: { index_id: 'i-42', query: '如何退款？', top_k: 100 },
      });
      expect(request(1)).toMatchObject({
        url: base + '/api/v1/services/rerank/text-rerank/text-rerank',
        method: 'POST',
      });
      expect(request(1).body).toEqual({
        model: 'qwen3-rerank',
        input: { query: '如何退款？', documents: ['七天', '七天'] },
        parameters: { top_n: 2, return_documents: false },
      });
      for (const i of [0, 1])
        expect(request(i).headers.get('Authorization')).toBe('Bearer flag-key');
      expect(JSON.parse(result.stdout)).toEqual({
        nodes: [
          { ...nodes[1], score: 0.91, retrieval_score: 0.6 },
          { ...nodes[0], score: 0.1, retrieval_score: 0.8 },
        ],
        total: 2,
        request_id: 'retrieve-id',
        rerank: { model: 'qwen3-rerank', request_id: 'rank-id', usage: { total_tokens: 30 } },
      });
    },
  );

  it('renders the reordered passages and source pages in human output', async () => {
    reply(retrieval);
    reply({ output: { results: reranked } });
    const result = await runCommand(['rag', 'retrieve', ...index, '--format', 'text']);
    expect(result.stdout).toMatch(/补充条款.*4.*0\.91\n七天[\s\S]*手册.*2.*0\.1\n七天/);
  });

  it('returns raw results without an extra request for --no-rerank', async () => {
    reply(retrieval);
    const result = await run('retrieve', ...index, '--no-rerank');
    expect(JSON.parse(result.stdout).nodes).toEqual(nodes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(request().url).toBe(base + '/api/v1/indices/rag/index/retrieve');
  });

  it('skips the paid rerank request on an empty retrieval', async () => {
    reply({ data: { nodes: [] } });
    const result = await run('retrieve', ...index);
    expect(JSON.parse(result.stdout).nodes).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requests hybrid ranking natively with independent candidate counts and no second rerank', async () => {
    reply(retrieval);
    const result = await run(
      'retrieve',
      ...index,
      '--dense-top-k',
      '8',
      '--sparse-top-k',
      '1',
      '--rerank',
      '--rerank-model',
      'qwen3-rerank-hybrid',
      '--api-key',
      'flag-key',
    );
    expect(result.exitCode).toBe(0);
    expect(request().url).toBe('https://dashscope.aliyuncs.com/api/v1/indices/rag/index/retrieve');
    expect(request().headers.get('Authorization')).toBe('Bearer flag-key');
    expect(request().body).toEqual({
      index_id: 'i-42',
      query: '如何退款？',
      dense_similarity_top_k: 8,
      sparse_similarity_top_k: 1,
      enable_reranking: true,
      rerank: [{ model_name: 'qwen3-rerank-hybrid', rerank_mode: 'similar' }],
      search_filters: [],
    });
    expect(JSON.parse(result.stdout).nodes).toEqual(nodes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps standard ranking on when setting independent candidate counts', async () => {
    reply({ data: { nodes } });
    const result = await run('retrieve', ...index, '--dense-top-k', '7');
    expect(request().body).toMatchObject({
      dense_similarity_top_k: 7,
      sparse_similarity_top_k: 100,
      enable_reranking: true,
      rerank: [{ model_name: 'qwen3-rerank' }],
    });
    expect(result.exitCode).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('allows independent recall without ranker parameters', async () => {
    reply({ nodes });
    const result = await run('retrieve', ...index, '--sparse-top-k', '12', '--no-rerank');
    expect(request().body).toMatchObject({
      dense_similarity_top_k: 100,
      sparse_similarity_top_k: 12,
      enable_reranking: false,
    });
    expect(request().body).not.toHaveProperty('rerank');
    expect(JSON.parse(result.stdout).nodes).toEqual(nodes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never substitutes a model or retries on denied hybrid requests', async () => {
    reply({ code: 'AccessDenied', message: 'not enabled', success: false });
    const result = await run('retrieve', ...index, '--rerank-model', 'qwen3-rerank-hybrid');
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stderr).error.code).toBe('AccessDenied');
    expect(request().body.rerank[0].model_name).toBe('qwen3-rerank-hybrid');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { results: [] },
    { results: [reranked[0], reranked[0]] },
    { results: [reranked[0], { index: 2, relevance_score: 0.1 }] },
    { results: [reranked[0], { index: 0, relevance_score: null }] },
    { results: [reranked[0], { index: -1, relevance_score: 0 }] },
  ])('rejects corrupt ranking results without printing misattributed passages', async (output) => {
    reply(retrieval);
    reply({ output, request_id: 'failed-id' });
    const result = await run('retrieve', ...index);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error.message).toContain('failed-id');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports ranker failures without silently returning the raw order', async () => {
    reply(retrieval);
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: 'Throttling', message: 'Too many requests', request_id: 'r-2' },
        { status: 429 },
      ),
    );
    const result = await run('retrieve', ...index);
    expect(result.exitCode).toBe(5);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error.message).toContain('r-2');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([{}, { data: { nodes: [null] } }, { data: { nodes: [{ text: ' ' }] } }])(
    'stops on unusable passages before ranking',
    async (payload) => {
      reply(payload);
      const result = await run('retrieve', ...index);
      expect(result.exitCode).not.toBe(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  const searchNodes = [nodes[1], nodes[0], { text: '退货', score: 0.9 }];
  const searchText = ['rag', 'search', ...service, '--format', 'text'];
  it.each([
    { args: [], expected: searchNodes },
    { args: ['--limit', '2'], expected: [nodes[1], nodes[0]] },
    { args: ['--limit', String(Number.MAX_SAFE_INTEGER)], expected: searchNodes },
  ])(
    'limits search locally, preserving service order and metadata ($args)',
    async ({ args, expected }) => {
      const data = { nodes: searchNodes, total: 42 };
      const response = { code: 'Success', success: true, request_id: 'req', data };
      reply(response);
      const result = await run('search', ...service, ...args);
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        ...response,
        data: { ...data, nodes: expected },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(request().url).toBe(base + '/api/v1/indices/knowledge/search');
      expect(request().body).toEqual({ agent_id: 'aid-test', query: '如何退款？' });
      expect(request().headers.get('Authorization')).toBe('Bearer test-dashscope-key');
    },
  );

  it('prints only the first search passage for --limit 1 in text output', async () => {
    reply({ data: { nodes: searchNodes } });
    const human = await runCommand([...searchText, '--limit', '1']);
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toMatch(/补充条款.*4.*0\.6\n七天/);
    expect(human.stdout).not.toMatch(/手册|退货/);
  });

  it('distinguishes a successful empty search from a business failure', async () => {
    reply({ success: true, data: { nodes: [] } });
    const empty = await runCommand([...searchText, '--limit', '1']);
    expect(empty.exitCode).toBe(0);
    expect(empty.stdout).toContain('No matching passages');
    fetchMock.mockResolvedValueOnce(
      Response.json({
        code: 'InvalidParameter',
        message: 'kb not bound to agent',
        request_id: 'req-4',
        success: false,
      }),
    );
    const failure = await run('search', ...service);
    expect(failure.exitCode).toBe(1);
    expect(failure.stdout).toBe('');
    expect(JSON.parse(failure.stderr).error).toMatchObject({
      code: 'InvalidParameter',
      message: expect.stringContaining('req-4'),
    });
  });

  it('fails safely on a denied HTTP response and redacts the key', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { code: 'InvalidApiKey', message: 'Denied test-dashscope-key' },
        { status: 401 },
      ),
    );
    const failure = await run('search', ...service);
    expect(failure.exitCode).not.toBe(0);
    expect(failure.stdout).toBe('');
    expect(failure.stderr).not.toContain('test-dashscope-key');
    expect(JSON.parse(failure.stderr).error.code).toBe('InvalidApiKey');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports service errors instead of assuming a model error for a Token Plan key', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          code: 'AccessDenied',
          message: 'Knowledge service unavailable.',
          request_id: 'req-403',
        },
        { status: 403 },
      ),
    );
    const failure = await run('list', '--api-key', 'sk-sp-offline');
    expect(failure.exitCode).toBe(1);
    expect(JSON.parse(failure.stderr).error).toMatchObject({
      code: 'AccessDenied',
      message: expect.stringContaining('req-403'),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('requires a key before making requests', async () => {
    vi.stubEnv('DASHSCOPE_API_KEY', '');
    const result = await run('list');
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr).error.code).toBe('AUTH_REQUIRED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['list', '--page', '0'],
    ['list', '--page-size', '2.1'],
    ['list', '--page-size', '101'],
    ['list', '--index-name', 'x&foo=1'],
    ['list', '--index-name', 'x'.repeat(21)],
    ['list', '--index-name', ' '],
    ['retrieve', ...question],
    ['retrieve', '--index-id', 'i', '--query', '  '],
    ['retrieve', ...index, '--dense-top-k', '101'],
    ['retrieve', ...index, '--sparse-top-k', '0'],
    ['retrieve', ...index, '--rerank-model', 'unsupported'],
    ['retrieve', ...index, '--no-rerank', '--rerank-model', 'qwen3-rerank'],
    ['search', ...question],
    ['search', '--agent-id', 'aid'],
    ['search', '--limit', '0', ...service],
    ['search', '--limit', '-1', ...service],
    ['search', '--limit', '1.5', ...service],
    ['search', '--limit', '1e2', ...service],
    ['search', '--limit', 'abc', ...service],
    ['search', '--limit', '9007199254740992', ...service],
  ])('rejects invalid input before authentication: %s %s %s', async (cmd, ...args) => {
    vi.stubEnv('DASHSCOPE_API_KEY', '');
    const result = await run(cmd, ...args);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
