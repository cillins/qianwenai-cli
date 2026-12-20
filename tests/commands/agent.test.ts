import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, type TestContext, vi } from 'vitest';
import { runCommand } from '../integration/helpers.js';

const base = 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/agentstudio';
const http = vi.fn<typeof fetch>();
const run = (...args: string[]) => runCommand(['agent', ...args, '--format', 'json']);
const reply = (body: unknown, status = 200) =>
  http.mockResolvedValueOnce(Response.json(body, { status }));
const agent = ['--agent-id', 'agent_a'];
const session = ['--session-id', 'sesn_a'];
const env = ['--env-id', 'env_a'];
const from = '2026-11-02T10:15:30+08:00';
const to = '2026-11-02T14:00:01+08:00';
const range = ['--from', from, '--to', to];
const config = { name: '分析助手', model: { id: 'qwen3.8-max' }, system: '简明回答' };
const definition = { id: 'agent_a', type: 'agent', version: 1, ...config };
const update = ['update', ...agent, '--body', JSON.stringify({ version: 1, ...config })];
const hook = ['--webhook-id', 'wep_a'];
const cursor = 'A+B=&page=bad/#';

function tempDir({ onTestFinished }: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'managed-agent-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function request(i = 0) {
  const [input, options] = http.mock.calls[i];
  const url = new URL(String(input));
  return {
    endpoint: url.origin + url.pathname,
    query: url.searchParams,
    headers: new Headers(options?.headers),
    method: options?.method,
    body: typeof options?.body === 'string' ? JSON.parse(options.body) : options?.body,
    redirect: options?.redirect,
  };
}

beforeEach(() => {
  vi.stubEnv('QIANWEN_API_KEY', 'offline-agent-key');
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  http.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Managed Agent definitions', () => {
  it('shows the archival date even when an archived deployment still reports active', async () => {
    const row = { id: 'depl_a', status: 'active', archived_at: '2026-11-02T10:15:30Z' };
    reply({ data: [row] });
    const result = await runCommand([
      'agent',
      'deployment',
      'list',
      '--include-archived',
      '--format',
      'text',
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('ARCHIVED_AT');
    expect(result.stdout).toContain(row.archived_at);
    expect(request().query.get('include_archived')).toBe('true');
  });

  it('preserves a skill receipt when an upload returns the parent skill instead of the version', async () => {
    const receipt = {
      id: 'skill_a',
      type: 'skill',
      latest_version: '2.0',
      status: 'checking',
    };
    const versions = [
      { id: 'skillver_b', version: '2.0', status: 'checking' },
      { id: 'skillver_a', version: '1.0', status: 'active' },
    ];
    reply(receipt);
    reply({ data: versions });
    const upload = await run(
      'skill',
      'upload-version',
      '--skill-id',
      'skill_a',
      '--file-id',
      'file_b',
    );
    expect(JSON.parse(upload.stdout)).toEqual(receipt);
    expect(request().body).toEqual({ file_id: 'file_b' });
    const list = await run('skill', 'versions', '--skill-id', receipt.id);
    expect(JSON.parse(list.stdout).data).toEqual(versions);
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('explains a pending review without retrying a skill version upload', async () => {
    reply(
      {
        type: 'error',
        error: { code: '11300023', message: '当前SKILL存在审核中的版本' },
        request_id: 'review-1',
      },
      400,
    );
    const result = await run(
      'skill',
      'upload-version',
      '--skill-id',
      'skill_a',
      '--file-id',
      'file_b',
    );
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: '11300023',
      message: expect.stringContaining('review-1'),
      hint: expect.stringContaining('agent skill versions'),
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('keeps the environment ID in the URL and only sends changed settings', async () => {
    reply({ id: 'env_a', name: 'new' });
    const result = await run('env', 'update', ...env, '--name', 'new');
    expect(result.exitCode).toBe(0);
    expect(request().body).toEqual({ name: 'new' });
    const empty = await run('env', 'update', ...env);
    expect(empty.exitCode).toBe(4);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('uses the regional endpoint and an explicit workspace key without following redirects', async () => {
    const response = { data: [definition], next_page: 'cursor+with/slash=', request_id: 'r1' };
    reply(response);
    const result = await run('list', '--api-key', 'override');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(http).toHaveBeenCalledTimes(1);
    const req = request();
    expect(req.method).toBe('GET');
    expect(req.endpoint).toBe(base + '/agents');
    expect(req.headers.get('authorization')).toBe('Bearer override');
    expect(req.redirect).toBe('error');
    expect(req.body).toBeUndefined();
    expect(req.query.has('page')).toBe(false);
  });

  it('treats the agent ID as one path segment and the version as a query parameter', async () => {
    reply(definition);
    const result = await run('get', '--agent-id', 'a/b?x#y', '--version', '1');
    expect(result.exitCode).toBe(0);
    expect(request().endpoint).toBe(base + '/agents/a%2Fb%3Fx%23y');
    expect(Object.fromEntries(request().query)).toEqual({ version: '1' });
  });

  it('builds the nested model object and omits unrequested configuration', async () => {
    reply(definition);
    const result = await run(
      'create',
      '--name',
      config.name,
      '--model',
      config.model.id,
      '--system',
      config.system,
    );
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({ method: 'POST', endpoint: base + '/agents' });
    expect(request().body).toEqual(config);
  });

  it('keeps nested toolkit and pinned skill settings in a full versioned replacement', async (ctx) => {
    const path = join(tempDir(ctx), 'agent.json');
    const body = {
      ...config,
      version: 1,
      tools: [{ type: 'builtin_toolkit', default_config: { enabled: false } }],
      skills: [{ type: 'customer', skill_id: 'skill_a', version: '1' }],
      metadata: { team: 'demo' },
    };
    writeFileSync(path, JSON.stringify(body));
    reply({ ...definition, ...body, version: 2 });
    const result = await run('update', ...agent, '--body', '@' + path, '--yes');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).version).toBe(2);
    expect(http).toHaveBeenCalledTimes(1);
    expect(request()).toMatchObject({ method: 'POST', endpoint: base + '/agents/agent_a' });
    expect(request().body).toEqual(body);
  });

  it('does not silently fetch the latest version or replay a conflicting replacement', async () => {
    reply(
      {
        type: 'error',
        error: { code: 'conflict', message: 'version mismatch' },
        request_id: 'lock-1',
      },
      409,
    );
    const result = await run(...update, '--yes');
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr).error.code).toBe('conflict');
    expect(result.stderr).toContain('lock-1');
    expect(http).toHaveBeenCalledTimes(1);
    expect(request().body).toEqual({ version: 1, ...config });
  });
});

describe('Managed Agent sessions', () => {
  const approval = (batch: string, call: string) => ({
    type: 'tool_approval_response',
    role: 'user',
    content: [{ type: 'data', data: { batch_id: batch, call_id: call, result: 'deny' } }],
  });

  it('pins the requested version on a session, leaving the source agent unchanged', async () => {
    reply({ id: 'sesn_a', status: 'idle', type: 'session' });
    const result = await run('session', 'create', ...agent, ...env, '--version', '2');
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({
      method: 'POST',
      endpoint: base + '/sessions',
      body: { agent: { type: 'agent', id: 'agent_a', version: 2 }, environment_id: 'env_a' },
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('preserves opaque cursors, repeated statuses and timezone offsets in session filters', async () => {
    reply({ data: [], next_page: 'p2' });
    const result = await run(
      'session',
      'list',
      ...agent,
      ...range,
      '--limit',
      '8',
      '--page',
      cursor,
      '--status',
      'running',
      '--status',
      'idle',
    );
    expect(result.exitCode).toBe(0);
    const { query } = request();
    expect(query.getAll('statuses[]')).toEqual(['running', 'idle']);
    expect(query.getAll('page')).toEqual([cursor]);
    expect(query.get('limit')).toBe('8');
    expect(query.get('created_at[gte]')).toBe(from);
    expect(query.get('created_at[lte]')).toBe(to);
    expect(query.get('agent_id')).toBe('agent_a');
    expect(JSON.parse(result.stdout).next_page).toBe('p2');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('submits exactly one text event and returns the receipt without starting a chat loop', async () => {
    const message = '整理这次运行的产物';
    const response = { data: [{ id: 'msg_a', role: 'user', type: 'message' }] };
    reply(response);
    const result = await run('session', 'send', ...session, '--message', message);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(request()).toMatchObject({ method: 'POST', endpoint: base + '/sessions/sesn_a/events' });
    expect(request().body).toEqual({
      input: [{ role: 'user', type: 'message', content: [{ type: 'text', text: message }] }],
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('sends structured file and text blocks without replacing them with a plain prompt', async () => {
    const content = [
      { type: 'text', text: '汇总销售额' },
      { type: 'file', file_id: 'file_a', filename: 'sales.csv' },
    ];
    const body = { input: [{ role: 'user', type: 'message', content }] };
    reply({ data: [{ ...body.input[0], id: 'msg_a' }] });
    const result = await run('session', 'send', ...session, '--body', JSON.stringify(body));
    expect(result.exitCode).toBe(0);
    expect(request().body).toEqual(body);
  });

  it('preserves approval batch and call IDs and submits interrupts as a separate event', async () => {
    const body = { input: [approval('batch_1', 'call_1'), approval('batch_1', 'call_2')] };
    reply({ data: body.input });
    reply({ data: [{ type: 'interrupt', role: 'user' }] });
    const first = await run('session', 'send', ...session, '--body', JSON.stringify(body));
    expect(first.exitCode).toBe(0);
    expect(request().body).toEqual(body);
    const second = await run('session', 'send', ...session, '--interrupt');
    expect(second.exitCode).toBe(0);
    expect(request(1).body).toEqual({ input: [{ role: 'user', type: 'interrupt' }] });
  });

  it.each([
    { kind: 'interrupt', other: { role: 'user', type: 'interrupt' } },
    {
      kind: 'message',
      other: { role: 'user', type: 'message', content: [{ type: 'text', text: '继续' }] },
    },
    { kind: 'another batch', other: approval('batch_2', 'call_2') },
    { kind: 'a duplicate decision', other: approval('batch_1', 'call_1') },
  ])('rejects an approval mixed with $kind before the batch can be ignored', async ({ other }) => {
    const body = { input: [other, approval('batch_1', 'call_1')] };
    const result = await run('session', 'send', ...session, '--body', JSON.stringify(body));
    expect(result.exitCode).toBe(4);
    expect(http).not.toHaveBeenCalled();
  });

  it('requires an explicit data block for a tool decision', async () => {
    const event = approval('batch_1', 'call_1');
    event.content[0].type = 'text';
    const result = await run(
      'session',
      'send',
      ...session,
      '--body',
      JSON.stringify({ input: [event] }),
    );
    expect(result.exitCode).toBe(4);
    expect(http).not.toHaveBeenCalled();
  });

  it('sends a tool result back to the original thread without executing it locally', async () => {
    const body = {
      input: [
        {
          type: 'function_call_output',
          role: 'tool',
          session_thread_id: 'thread_a',
          content: [{ type: 'data', data: { call_id: 'call_a', output: 'complete' } }],
        },
      ],
    };
    reply({ data: body.input });
    const result = await run('session', 'send', ...session, '--body', JSON.stringify(body));
    expect(result.exitCode).toBe(0);
    expect(request().body).toEqual(body);
  });

  it('uses repeated types for historical events, distinct from live stream deltas', async () => {
    reply({ data: [] });
    const result = await run(
      'session',
      'events',
      ...session,
      '--type',
      'error',
      '--type',
      'message',
      '--order',
      'asc',
    );
    expect(result.exitCode).toBe(0);
    expect(request().method).toBe('GET');
    expect(request().query.getAll('types')).toEqual(['error', 'message']);
    expect(request().query.get('order')).toBe('asc');
    const frame = {
      object: 'message',
      id: 'msg_a',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: '处理完毕' }],
    };
    const idle = {
      type: 'session_status',
      content: [{ type: 'data', data: { session_status: 'idle' } }],
    };
    const frames = [frame, idle].map(
      (value) => 'event: message\ndata: ' + JSON.stringify(value) + '\n\n',
    );
    http.mockResolvedValueOnce(
      new Response(frames.join(''), {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
    const stream = await run(
      'session',
      'stream',
      ...session,
      '--delta',
      'message',
      '--delta',
      'reasoning',
    );
    expect(stream.exitCode).toBe(0);
    expect(
      stream.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([frame, idle]);
    const req = request(1);
    expect(req.endpoint).toBe(base + '/sessions/sesn_a/events/stream');
    expect(req.headers.get('accept')).toBe('text/event-stream');
    expect(req.query.getAll('event_deltas[]')).toEqual(['message', 'reasoning']);
  });

  it('reports a stream cut short after partial output and never resubmits a message', async () => {
    const frame = { type: 'event_delta', event_id: 'e-1', delta: { index: 0, content: '片段' } };
    http.mockResolvedValueOnce(
      new Response('data: ' + JSON.stringify(frame) + '\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      }),
    );
    const result = await run('session', 'stream', ...session);
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(frame);
    expect(JSON.parse(result.stderr).error.code).toBe('AGENT_STREAM_INCOMPLETE');
    expect(http).toHaveBeenCalledTimes(1);
    expect(request().method).toBe('GET');
  });

  it('mounts a file on the specified session without a second upload', async () => {
    const path = '/uploads/report.csv';
    reply({ id: 'sesrsc_a', type: 'file', file_id: 'file_a', mount_path: '/mnt/session' + path });
    const result = await run(
      'session',
      'resource',
      'create',
      ...session,
      '--file-id',
      'file_a',
      '--mount-path',
      path,
    );
    expect(result.exitCode).toBe(0);
    expect(http).toHaveBeenCalledTimes(1);
    expect(request().endpoint).toBe(base + '/sessions/sesn_a/resources');
    expect(request().body).toEqual({ type: 'file', file_id: 'file_a', mount_path: path });
  });
});

describe('Managed Agent deployment and usage', () => {
  it('requires confirmation before creating a scheduled deployment', async () => {
    const schedule = { type: 'cron', expression: '0 9 * * 1-5', timezone: 'Asia/Shanghai' };
    const args = [
      'deployment',
      'create',
      '--name',
      '每日汇总',
      ...agent,
      ...env,
      '--version',
      '3',
      '--message',
      '汇总',
      '--body',
      JSON.stringify({ schedule }),
    ];
    const blocked = await run(...args);
    expect(blocked.exitCode).toBe(4);
    expect(blocked.stderr).toContain('--yes');
    expect(http).not.toHaveBeenCalled();
    reply({ id: 'depl_a', status: 'active' });
    const created = await run(...args, '--yes');
    expect(created.exitCode).toBe(0);
    expect(request().body).toEqual({
      name: '每日汇总',
      agent: { id: 'agent_a', version: 3 },
      environment_id: 'env_a',
      initial_events: [
        { role: 'user', type: 'message', content: [{ type: 'text', text: '汇总' }] },
      ],
      schedule,
    });
  });

  it('triggers a deployment just once and reads the run from its own collection', async () => {
    const started = {
      type: 'deployment_run',
      id: 'drun_a',
      deployment_id: 'depl_a',
      status: 'running',
      error: null,
    };
    const failed = {
      ...started,
      status: 'failed',
      error: { code: 'runtime', message: 'task failed' },
    };
    reply(started);
    reply(failed);
    const result = await run('deployment', 'run', '--deployment-id', 'depl_a', '--yes');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(started);
    expect(request()).toMatchObject({ method: 'POST', endpoint: base + '/deployments/depl_a/run' });
    const read = await run('deployment', 'get-run', '--run-id', 'drun_a');
    expect(read.exitCode).toBe(0);
    expect(JSON.parse(read.stdout)).toEqual(failed);
    expect(request(1)).toMatchObject({ method: 'GET', endpoint: base + '/deployment_runs/drun_a' });
    expect(http).toHaveBeenCalledTimes(2);
  });

  it('distinguishes session lifetime totals, version-specific totals and bucket pagination', async () => {
    const time_range = { start_time: from, end_time: to };
    const response = {
      data: { usage: { total: { total_tokens: { value: null, unit: 'tokens' } } } },
    };
    reply(response);
    reply(response);
    reply({ data: { points: [], next_page_token: 'next' } });
    const lifetime = await run('usage', 'summary', ...session);
    expect(JSON.parse(lifetime.stdout)).toEqual(response);
    expect(request()).toMatchObject({ method: 'POST', endpoint: base + '/usage/summary' });
    expect(request().body).toEqual({ dimension: 'session', session_id: 'sesn_a' });
    const totals = await run('usage', 'summary', ...agent, '--version', '2', ...range);
    expect(totals.exitCode).toBe(0);
    expect(request(1).body).toEqual({
      dimension: 'agent',
      agent_id: 'agent_a',
      agent_version: '2',
      time_range,
    });
    const trend = await run(
      'usage',
      'trend',
      ...range,
      '--granularity',
      'hour',
      '--page',
      cursor,
      '--limit',
      '10',
    );
    expect(trend.exitCode).toBe(0);
    expect(request(2).endpoint).toBe(base + '/usage/trend');
    expect(request(2).body).toEqual({
      dimension: 'workspace',
      time_range,
      granularity: 'hour',
      page_token: cursor,
      page_size: 10,
    });
  });
});

describe('Managed Agent file and hosted skill transport', () => {
  it('lets fetch generate the multipart boundary and downloads file contents directly', async (ctx) => {
    const dir = tempDir(ctx);
    const input = join(dir, 'report.csv');
    const output = join(dir, 'result.bin');
    writeFileSync(input, '数量\n5');
    reply({ id: 'file_a', status: 'checking', filename: 'report.csv' });
    const uploaded = await run('file', 'upload', '--file', input);
    expect(uploaded.exitCode).toBe(0);
    const req = request();
    expect(req.endpoint).toBe(base + '/files');
    expect(req.headers.get('content-type')).toBeNull();
    expect(req.headers.get('authorization')).toBe('Bearer offline-agent-key');
    expect(req.body).toBeInstanceOf(FormData);
    const part = req.body.get('file');
    expect(part.name).toBe('report.csv');
    expect(await part.text()).toBe('数量\n5');
    const bytes = Buffer.from([0, 255, 16]);
    http.mockResolvedValueOnce(
      new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }),
    );
    const downloaded = await run('file', 'download', '--file-id', 'file_a', '--output', output);
    expect(downloaded.exitCode).toBe(0);
    expect(request(1).endpoint).toBe(base + '/files/file_a/content');
    expect(readFileSync(output)).toEqual(bytes);
  });

  it('keeps the bearer token off the temporary OSS request and its signature out of output', async (ctx) => {
    const path = join(tempDir(ctx), 'skill.zip');
    const file_url =
      'https://a-bucket.oss-cn-beijing.aliyuncs.com/skill.zip?Signature=private-signature';
    reply({ skill_id: 'skill_a', version: '1.0', file_url });
    const bytes = Buffer.from([80, 75, 3, 4]);
    http.mockResolvedValueOnce(
      new Response(bytes, { headers: { 'Content-Type': 'application/zip' } }),
    );
    const result = await run(
      'skill',
      'download',
      '--skill-id',
      'skill_a',
      '--version',
      '1.0',
      '--output',
      path,
    );
    expect(result.exitCode).toBe(0);
    expect(request().endpoint).toBe(base + '/skills/skill_a/versions/1.0/content');
    expect(String(http.mock.calls[1][0])).toBe(file_url);
    expect(request(1).headers.has('authorization')).toBe(false);
    expect(request(1).redirect).toBe('error');
    expect(result.stdout + result.stderr).not.toContain('private-signature');
    expect(readFileSync(path)).toEqual(bytes);
  });

  it('rejects a non-OSS link without contacting it or creating a file', async (ctx) => {
    const path = join(tempDir(ctx), 'skill.zip');
    reply({
      file_url:
        'https://bucket.oss-cn-beijing.aliyuncs.com.invalid/skill.zip?Signature=private-signature',
    });
    const result = await run(
      'skill',
      'download',
      '--skill-id',
      'skill_a',
      '--version',
      '1.0',
      '--output',
      path,
    );
    expect(result.exitCode).not.toBe(0);
    expect(http).toHaveBeenCalledTimes(1);
    expect(result.stdout + result.stderr).not.toContain('private-signature');
    expect(existsSync(path)).toBe(false);
  });
});

describe('Managed Agent secrets and request safety', () => {
  const register = [
    'webhook',
    'create',
    '--url',
    'https://example.com/events',
    '--event',
    'session.updated',
  ];
  const rotate = ['webhook', 'reset-secret', ...hook, '--yes'];
  it.each([
    ['11800001', 'get', 'agent webhook list'],
    ['11800016', 'events', 'pagination'],
    ['11800015', 'test', 'HTTP 2xx'],
  ])('provides safe guidance on webhook error %s', async (code, subcommand, hint) => {
    reply(
      { type: 'error', request_id: 'wh-1', error: { code, message: 'private callback response' } },
      400,
    );
    const result = await run(
      'webhook',
      subcommand,
      ...hook,
      ...(subcommand === 'test' ? ['--yes'] : []),
    );
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code,
      message: expect.stringContaining('wh-1'),
      hint: expect.stringContaining(hint),
    });
    expect(result.stderr).not.toContain('private callback response');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('gives a safe URL hint for a rejected callback and releases the secret path', async (ctx) => {
    const output = join(tempDir(ctx), 'blocked.key');
    reply({ type: 'error', error: { code: '11800016', message: 'private URL' } }, 400);
    const result = await run(...register, '--secret-out', output);
    expect(JSON.parse(result.stderr).error.hint).toContain('public callback URL');
    expect(result.stderr).not.toContain('private URL');
    expect(existsSync(output)).toBe(false);
  });

  it('updates the selected webhook via PUT and keeps all named subscriptions', async () => {
    const events = ['agent.updated', 'session.status_idled'];
    reply({ id: 'wep_a', events });
    const result = await run(
      'webhook',
      'update',
      ...hook,
      '--event',
      events[0],
      '--event',
      events[1],
    );
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({ method: 'PUT', endpoint: base + '/webhook_endpoints/wep_a' });
    expect(request().body).toEqual({ events });
  });

  it.for([
    { args: register, path: '/webhook_endpoints', status: 201 },
    { args: rotate, path: '/webhook_endpoints/wep_a/reset_secret', status: 200 },
  ])(
    'stores the one-time secret from $path outside stdout and refuses to overwrite it',
    async ({ args, path, status }, ctx) => {
      const secretFile = join(tempDir(ctx), 'webhook.key');
      const secret = 'whsec_example';
      reply({ id: 'wep_a', signing_secret: secret }, status);
      const result = await run(...args, '--secret-out', secretFile);
      expect(result.exitCode).toBe(0);
      expect(request().endpoint).toBe(base + path);
      expect(result.stdout + result.stderr).not.toContain(secret);
      expect(readFileSync(secretFile, 'utf8').trim()).toBe(secret);
      if (process.platform !== 'win32') expect(statSync(secretFile).mode & 0o077).toBe(0);
      const again = await run(...args, '--secret-out', secretFile);
      expect(again.exitCode).not.toBe(0);
      expect(http).toHaveBeenCalledTimes(1);
      expect(readFileSync(secretFile, 'utf8').trim()).toBe(secret);
    },
  );

  it('removes the reserved local file after a rejected rotation and never retries it', async (ctx) => {
    const output = join(tempDir(ctx), 'reserved.key');
    reply({ type: 'error', error: { code: 'denied', message: 'rejected' } }, 403);
    const result = await run(...rotate, '--secret-out', output);
    expect(result.exitCode).not.toBe(0);
    expect(existsSync(output)).toBe(false);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('sends a vault credential from a file but never echoes its value in an error', async (ctx) => {
    const file = join(tempDir(ctx), 'credential.json');
    const body = {
      auth: {
        type: 'environment_variable',
        secret_name: 'EXAMPLE',
        secret_value: 'sensitive-value',
        networking: { allowed_hosts: ['example.com'] },
        injection_location: { header: true },
      },
    };
    writeFileSync(file, JSON.stringify(body));
    reply(
      {
        type: 'error',
        error: { code: 'denied', message: 'rejected sensitive-value with offline-agent-key' },
        request_id: 'reject-1',
      },
      403,
    );
    const result = await run('credential', 'create', '--vault-id', 'vlt_a', '--body', '@' + file);
    expect(request().endpoint).toBe(base + '/vaults/vlt_a/credentials');
    expect(request().body).toEqual(body);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout + result.stderr).not.toMatch(/sensitive-value|offline-agent-key/);
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a write on a gateway error or expose the key', async () => {
    reply({ code: 'InvalidApiKey', message: 'bad offline-agent-key', request_id: 'denied-1' }, 401);
    const result = await run('session', 'send', ...session, '--message', '统计数据');
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr).error.code).toBe('InvalidApiKey');
    expect(result.stdout + result.stderr).not.toContain('offline-agent-key');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('recognizes a service error even if the transport returns HTTP 200', async () => {
    reply({
      type: 'error',
      error: { code: 'AGENT_001', message: 'not found' },
      request_id: 'read-1',
    });
    const result = await run('get', ...agent);
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(result.stderr).error.code).toBe('AGENT_001');
    expect(result.stderr).toContain('read-1');
    expect(result.stdout).toBe('');
  });

  it('keeps sensitive nested settings out of session list output', async () => {
    reply({
      data: [
        {
          id: 'sesn_a',
          environment_variables: { SERVICE: 'private-setting' },
          mcp_configs: [{ headers: { Authorization: 'private-header' } }],
        },
      ],
    });
    const result = await run('session', 'list');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).data[0].id).toBe('sesn_a');
    expect(result.stdout + result.stderr).not.toMatch(/private-setting|private-header/);
  });

  it('rejects invalid configuration locally without printing its content', async () => {
    const result = await run('create', '--body', '{"model": private-prompt}');
    expect(result.exitCode).toBe(4);
    expect(result.stdout + result.stderr).not.toContain('private-prompt');
    expect(http).not.toHaveBeenCalled();
  });

  it('rejects inline credentials before sending them and omits their value from diagnostics', async () => {
    const body = JSON.stringify({
      auth: { type: 'environment_variable', secret_value: 'avoid-history' },
    });
    const result = await run('credential', 'create', '--vault-id', 'vlt_a', '--body', body);
    expect(result.exitCode).toBe(4);
    expect(result.stdout + result.stderr).not.toContain('avoid-history');
    expect(http).not.toHaveBeenCalled();
  });

  it.each([
    update,
    ['archive', ...agent],
    ['env', 'delete', ...env],
    ['session', 'delete', ...session],
    ['deployment', 'run', '--deployment-id', 'depl_a'],
    ['webhook', 'test', ...hook],
    ['get', '--agent-id', '..'],
    ['list', '--limit', '101'],
    ['list', '--limit', '4', '--limit', '2'],
    ['create', '--name', '缺少模型'],
    ['create', '--name', '重复名称', '--body', JSON.stringify(config)],
    ['update', ...agent, '--body', JSON.stringify(config), '--yes'],
    ['session', 'create', ...agent],
    ['session', 'send', ...session, '--message', '重复输入', '--interrupt'],
    ['session', 'send', ...session, '--body', '{"input":[]}'],
    [
      'session',
      'send',
      ...session,
      '--body',
      JSON.stringify({ input: Array(51).fill({ type: 'interrupt', role: 'user' }) }),
    ],
    [
      'session',
      'resource',
      'create',
      ...session,
      '--file-id',
      'file_a',
      '--mount-path',
      '/etc/report.csv',
    ],
    ['usage', 'summary', ...session, ...range],
    ['usage', 'summary', ...session, ...agent],
    ['usage', 'summary', '--from', to, '--to', from],
    ['usage', 'trend', '--body', '{"dimension":"session","session_id":"sesn_a"}'],
    ['usage', 'trend', ...range, '--limit', '101'],
  ])(
    'rejects missing confirmations or invalid input for %s before making any request',
    async (...args) => {
      const result = await run(...args);
      expect(result.exitCode).toBe(4);
      expect(http).not.toHaveBeenCalled();
    },
  );
});
