import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as runtime from '../../src/utils/runtime-mode.js';
import { runCommand } from '../integration/helpers.js';

const base = 'https://maas.qianwenaiapi.com/api/v2/apps/memory';
const http = vi.fn<typeof fetch>();
const run = (...args: string[]) => runCommand(['memory', ...args, '--format', 'json']);
const reply = (value: unknown, status = 200) =>
  http.mockResolvedValueOnce(Response.json(value, { status }));
const user = ['--user-id', 'u-1'];
const schema = ['--schema-id', 's-1'];
const node = { memory_node_id: 'n-1', content: '喜欢红茶' };
const content = ['--content', node.content];
const messages = [{ role: 'user', content: '我喜欢红茶' }];
const query = [...user, '--query', '喜欢喝什么？'];
const projects = ['--project-id', 'p-1', '--project-id', 'p-2'];
const event = { event_id: 'e-1', resource_type: 'observation', status: 'PENDING' };
const accepted = { request_id: 'submit', event_id: 'e-1', events: [event] };
const completed = { ...event, status: 'SUCCEEDED', result: [{ ...node, event: 'ADD' }] };

function request(i = 0) {
  const [input, init] = http.mock.calls[i];
  const url = new URL(String(input));
  return {
    url: url.origin + url.pathname,
    query: Object.fromEntries(url.searchParams),
    method: init?.method,
    auth: new Headers(init?.headers).get('Authorization'),
    body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
  };
}

beforeEach(() => {
  vi.stubEnv('QIANWEN_API_KEY', 'offline-memory-key');
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  vi.useRealTimers();
  http.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.for(['add', 'search'])(
  'memory %s reads a messages file without optional fields',
  async (command, { onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-test-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'messages.json');
    writeFileSync(path, JSON.stringify(messages));
    reply({ memory_nodes: [] });
    const result = await run(command, ...user, '--messages', '@' + path);
    expect(result.exitCode).toBe(0);
    expect(request().body).toEqual({ user_id: 'u-1', messages });
  },
);

describe('memory writes and events', () => {
  it('adds content to a single project, retaining the library, profile and metadata', async () => {
    const response = {
      request_id: 'sync',
      memory_nodes: [{ ...node, event: 'UPDATE', old_content: '喜欢绿茶' }],
    };
    reply(response);
    const result = await run(
      'add',
      ...user,
      ...content,
      ...schema,
      '--library-id',
      'lib-1',
      '--project-id',
      'p-1',
      '--metadata',
      '{"source":"chat","turn":2}',
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(http).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      method: 'POST',
      url: base + '/add',
      query: {},
      auth: 'Bearer offline-memory-key',
      body: {
        user_id: 'u-1',
        custom_content: node.content,
        memory_library_id: 'lib-1',
        project_id: 'p-1',
        profile_schema: 's-1',
        meta_data: { source: 'chat', turn: 2 },
      },
    });
  });

  it.each([
    { input: content, seconds: 0, path: '/add', response: { memory_nodes: [] } },
    {
      input: ['--messages', JSON.stringify(messages), '--async'],
      seconds: 1767225600,
      path: '/add-async',
      response: accepted,
    },
  ])(
    'sends a numeric timestamp in seconds to $path',
    async ({ input, seconds, path, response }) => {
      reply(response);
      const result = await run('add', ...user, ...input, '--timestamp', String(seconds));
      expect(result.exitCode).toBe(0);
      expect(request().url).toBe(base + path);
      expect(request().body.timestamp).toBe(seconds);
    },
  );

  it('submits tool messages once for multiple projects and waits using the same API key', async () => {
    const dialogue = [
      { role: 'user', content: [{ type: 'text', text: '帮我点红茶' }] },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'order', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: '已下单' },
    ];
    const finished = { request_id: 'poll', events: [completed] };
    reply(accepted);
    reply(finished);
    const result = await run(
      'add',
      ...user,
      '--messages',
      JSON.stringify(dialogue),
      ...projects,
      '--async',
      '--wait',
      '--api-key',
      'override',
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      ...finished,
      event_id: 'e-1',
      submit_request_id: 'submit',
    });
    expect(http).toHaveBeenCalledTimes(2);
    expect(request()).toMatchObject({
      method: 'POST',
      url: base + '/add-async',
      auth: 'Bearer override',
    });
    expect(request().body).toEqual({
      user_id: 'u-1',
      messages: dialogue,
      project_ids: ['p-1', 'p-2'],
    });
    expect(request(1)).toMatchObject({
      method: 'GET',
      url: base + '/events/e-1',
      auth: 'Bearer override',
      body: undefined,
    });
  });

  it('returns the async receipt immediately for custom skill content', async () => {
    reply(accepted);
    const result = await run(
      'add',
      ...user,
      ...content,
      '--async',
      '--project-id',
      'p-1',
      '--skill-name',
      'tea',
      '--skill-description',
      '选茶',
      '--skill-tag',
      '饮品',
      '--skill-tag',
      '茶',
    );
    expect(JSON.parse(result.stdout)).toEqual(accepted);
    expect(http).toHaveBeenCalledTimes(1);
    expect(request().url).toBe(base + '/add-async');
    expect(request().body).toEqual({
      user_id: 'u-1',
      custom_content: node.content,
      project_id: 'p-1',
      skill_name: 'tea',
      skill_description: '选茶',
      skill_tags: ['饮品', '茶'],
    });
  });

  it('returns all event statuses immediately unless asked to wait', async () => {
    const snapshot = {
      request_id: 'poll',
      events: [completed, { ...event, resource_type: 'user_profile', status: 'RUNNING' }],
    };
    reply(snapshot);
    const result = await run('event', '--event-id', 'e-1');
    expect(JSON.parse(result.stdout)).toEqual(snapshot);
    expect(request()).toMatchObject({ method: 'GET', url: base + '/events/e-1' });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('waits for the profile task too and never resubmits the original write', async () => {
    vi.useFakeTimers();
    const profile = { ...event, resource_type: 'user_profile' };
    reply(accepted);
    reply({ events: [completed, profile] });
    reply({ events: [completed, { ...profile, status: 'RUNNING' }] });
    reply({ events: [completed, { ...profile, status: 'SUCCEEDED' }] });
    const pending = run('add', ...user, ...content, '--async', '--wait');
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout).events[1].status).toBe('SUCCEEDED');
    expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(['POST', 'GET', 'GET', 'GET']);
  });

  it('reports the original event ID after timing out on a pending extraction', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    reply(accepted);
    http.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 301_000);
      return Response.json({ events: [event] });
    });
    const result = await run('add', ...user, ...content, '--async', '--wait');
    expect(result.exitCode).toBe(8);
    expect(result.stderr).toContain('--event-id e-1');
    expect(http).toHaveBeenCalledTimes(2);
  });

  it.each(['FAILED', 'UNRECORDED'])(
    'reports a %s profile task even if facts succeeded',
    async (status) => {
      reply({
        request_id: 'poll',
        events: [completed, { ...event, resource_type: 'profile', status }],
      });
      const result = await run('event', '--event-id', 'e-1', '--wait');
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stderr).error.code).toBe('MEMORY_EVENT_' + status);
      expect(result.stderr).toContain('--event-id e-1');
      expect(result.stdout).toBe('');
      expect(http).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects a successful response for the wrong event', async () => {
    reply({ request_id: 'stale', events: [{ ...completed, event_id: 'e-2' }] });
    const result = await run('event', '--event-id', 'e-1', '--wait');
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'MEMORY_RESPONSE_ERROR',
      message: expect.stringContaining('stale'),
    });
    expect(result.stdout).toBe('');
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('patches only the chosen node for the supplied user', async () => {
    reply({ request_id: 'patch' });
    const result = await run('update', ...user, '--node-id', 'n/1?', ...content);
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({ method: 'PATCH', url: base + '/memory_nodes/n%2F1%3F' });
    expect(request().body).toEqual({ user_id: 'u-1', custom_content: node.content });
  });
});

describe('memory retrieval', () => {
  it('only sends documented search fields from an exported conversation', async () => {
    const url = 'https://example.com/drinks.png';
    const exported = [
      { role: 'assistant', content: '选哪种？', trace: 'private' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '图里的', metadata: { private: true } },
          { type: 'image_url', image_url: { url, headers: { private: true } } },
        ],
      },
    ];
    reply({ memory_nodes: [] });
    const result = await run('search', ...user, '--messages', JSON.stringify(exported));
    expect(result.exitCode).toBe(0);
    expect(request().body.messages).toEqual([
      { role: 'assistant', content: '选哪种？' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '图里的' },
          { type: 'image_url', image_url: { url } },
        ],
      },
    ]);
  });

  it('avoids competing with the interactive shell for stdin', async ({ onTestFinished }) => {
    const interactive = vi.spyOn(runtime, 'isReplMode').mockReturnValue(true);
    onTestFinished(() => interactive.mockRestore());
    const result = await run('search', ...user, '--messages', '-');
    expect(result.exitCode).toBe(4);
    expect(result.stderr).toContain('interactive shell');
    expect(http).not.toHaveBeenCalled();
  });

  it('keeps text results readable without terminal control sequences', async () => {
    reply({ memory_nodes: [{ ...node, content: '\u001b[31m红茶\u001b[0m\n不加糖', score: 0 }] });
    const result = await runCommand(['memory', 'search', ...query, '--format', 'text']);
    expect(result.stdout).toContain('红茶 不加糖');
    expect(result.stdout).toContain('n-1');
    expect(result.stdout).not.toContain('\u001b');
  });

  it('identifies the project and type of each text result for a scoped search', async () => {
    reply({ memory_nodes: [{ ...node, project_id: 'p-2', memory_type: 'skill' }] });
    const result = await runCommand([
      'memory',
      'search',
      ...query,
      ...projects,
      '--memory-type',
      'skill',
      '--format',
      'text',
    ]);
    expect(result.stdout).toContain('p-2');
    expect(result.stdout).toContain('skill');
    expect(result.stdout).toContain(node.content);
  });

  it.each([
    { args: [], params: {} },
    { args: ['--page', '2', '--page-size', '5'], params: { page_num: '2', page_size: '5' } },
    {
      args: ['--library-id', 'lib+1&x', '--project-id', 'p/1#2', '--page', '3'],
      params: { memory_library_id: 'lib+1&x', project_id: 'p/1#2', page_num: '3' },
    },
  ])('keeps IDs intact and only sends explicit list options ($args)', async ({ args, params }) => {
    const response = { request_id: 'list', memory_nodes: [node] };
    reply(response);
    const result = await run('list', '--user-id', 'a+b&other=1', ...args);
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(request()).toEqual({
      method: 'GET',
      url: base + '/memory_nodes',
      query: { user_id: 'a+b&other=1', ...params },
      auth: 'Bearer offline-memory-key',
      body: undefined,
    });
  });

  it.each([
    { args: [], expected: {} },
    {
      args: ['--library-id', 'lib-1', '--project-id', 'p-1', '--memory-type', 'skill'],
      expected: { memory_library_id: 'lib-1', project_id: 'p-1', memory_types: ['skill'] },
    },
    {
      args: ['--memory-type', 'skill', '--memory-type', 'skill'],
      expected: { memory_types: ['skill'] },
    },
    { args: ['--plan', 'lite'], expected: { plan_version: 'Lite' } },
    {
      args: ['--no-rewrite', '--rerank'],
      expected: { enable_rewrite: false, enable_rerank: true },
    },
    {
      args: ['--limit', '7', '--min-score', '0', '--rewrite', '--no-rerank'],
      expected: { top_k: 7, min_score: 0, enable_rewrite: true, enable_rerank: false },
    },
  ])(
    'sends search options to the memory service in one request ($args)',
    async ({ args, expected }) => {
      const response = { request_id: 'search', memory_nodes: [{ ...node, score: 0.82 }] };
      reply(response);
      const result = await run('search', ...query, ...args);
      expect(JSON.parse(result.stdout)).toEqual(response);
      expect(http).toHaveBeenCalledTimes(1);
      expect(request()).toMatchObject({ method: 'POST', url: base + '/memory_nodes/search' });
      expect(request().body).toEqual({
        user_id: 'u-1',
        messages: [{ role: 'user', content: '喜欢喝什么？' }],
        ...expected,
      });
    },
  );

  it('searches multiple projects and memory types in one request using the full conversation', async () => {
    const dialogue = [
      ...messages,
      { role: 'assistant', content: '想搭配什么点心？' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '图里这种适合吗？' },
          { type: 'image_url', image_url: { url: 'https://example.com/cake.png' } },
        ],
      },
    ];
    const response = {
      memory_nodes: [
        {
          memory_node_id: 'n-2',
          project_id: 'p-2',
          memory_type: 'skill',
          content: '按茶的浓淡搭配点心',
          score: 0.93,
        },
        { ...node, project_id: 'p-1', memory_type: 'observation', score: 0.82 },
      ],
    };
    reply(response);
    const result = await run(
      'search',
      ...user,
      '--messages',
      JSON.stringify(dialogue),
      '--library-id',
      'lib-1',
      ...projects,
      '--memory-type',
      'observation',
      '--memory-type',
      'skill',
      '--limit',
      '3',
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(http).toHaveBeenCalledTimes(1);
    expect(request().url).toBe(base + '/memory_nodes/search');
    expect(request().body).toEqual({
      user_id: 'u-1',
      messages: dialogue,
      memory_library_id: 'lib-1',
      project_ids: ['p-1', 'p-2'],
      memory_types: ['observation', 'skill'],
      top_k: 3,
    });
  });

  it.each([['--plan', 'Lite'], ['--no-rerank']])(
    'filters the Lite scores locally when the service ignores min_score (%s)',
    async (...flags) => {
      const hit = { ...node, score: 0.731 };
      const miss = { memory_node_id: 'other', content: '旅行偏好', score: 0 };
      reply({ plan_version: 'lite', memory_nodes: [hit, miss], request_id: 'lite-1' });
      const result = await run('search', ...query, ...flags, '--min-score', '0.731');
      expect(JSON.parse(result.stdout)).toEqual({
        plan_version: 'lite',
        memory_nodes: [hit],
        request_id: 'lite-1',
      });
      expect(http).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps zero-score Lite results when no score threshold was requested', async () => {
    const response = { plan_version: 'lite', memory_nodes: [{ ...node, score: 0 }] };
    reply(response);
    const result = await run('search', ...query, '--plan', 'Lite');
    expect(JSON.parse(result.stdout)).toEqual(response);
  });
});

describe('memory profiles and schemas', () => {
  it('requests a detailed profile from the given library and displays every item', async () => {
    const items = [
      { item_id: 'item-1', value: '红茶', status: 'ACTIVE' },
      { item_id: 'item-2', value: '绿茶', status: 'INACTIVE' },
    ];
    const response = {
      profile: {
        attributes: [
          { name: '饮品', value_items: items },
          { name: '温度', value: '常温' },
          { name: '甜度', value_items: [] },
        ],
      },
    };
    const args = ['profile', 'get', ...schema, ...user, '--library-id', 'lib+1&x', '--detail'];
    reply(response);
    expect(JSON.parse((await run(...args)).stdout)).toEqual(response);
    expect(request().query).toEqual({
      user_id: 'u-1',
      memory_library_id: 'lib+1&x',
      need_detail: 'true',
    });

    reply(response);
    const result = await runCommand(['memory', ...args, '--format', 'text']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('饮品');
    expect(result.stdout).toContain('常温');
    expect(result.stdout).toMatch(/甜度\s+—/);
    for (const item of items) {
      const row = result.stdout.split('\n').find((line) => line.includes(item.item_id));
      expect(row).toContain(item.value);
      expect(row).toContain(item.status);
    }
  });

  it('shows missing profile values in text and keeps the original JSON intact', async () => {
    const response = {
      profile: { attributes: [{ name: '周报格式', id: 'field-1' }], schema_name: '偏好' },
      request_id: 'empty-profile',
    };
    const args = ['profile', 'get', ...schema, ...user];
    reply(response);
    const result = await runCommand(['memory', ...args, '--format', 'text']);
    expect(result.stdout).toContain('VALUE');
    expect(result.stdout).toMatch(/周报格式\s+—/);
    reply(response);
    expect(JSON.parse((await run(...args)).stdout)).toEqual(response);
  });

  const attributes = [{ name: '饮品', description: '喜欢的饮品' }];
  const schemaId = { profile_schema_id: 's-1' };
  const definition = { ...schemaId, name: '偏好', attributes };

  it('creates a schema with its descriptions and a canonical plan name', async () => {
    const response = { ...schemaId, request_id: 'create' };
    reply(response);
    const result = await run(
      'schema',
      'create',
      '--name',
      '偏好',
      '--description',
      '用户偏好',
      '--attributes',
      JSON.stringify(attributes),
      '--plan',
      'pro',
    );
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(request()).toMatchObject({ method: 'POST', url: base + '/profile_schemas' });
    expect(request().body).toEqual({
      name: '偏好',
      description: '用户偏好',
      attributes,
      plan_version: 'Pro',
    });
  });

  it.each([
    {
      args: ['schema', 'list', '--page', '3', '--page-size', '8'],
      path: '/profile_schemas',
      params: { page_num: '3', page_size: '8' },
      data: { profile_schemas: [definition] },
    },
    {
      args: ['schema', 'get', ...schema],
      path: '/profile_schemas/s-1',
      params: {},
      data: definition,
    },
    {
      args: ['profile', 'get', ...schema, ...user],
      path: '/profile_schemas/s-1/user_profile',
      params: { user_id: 'u-1' },
      data: { profile: { attributes: [{ name: '饮品', value: '红茶' }] } },
    },
  ])('reads $path with the requested scope', async ({ args, path, params, data }) => {
    const response = { request_id: 'read', ...data };
    reply(response);
    const result = await run(...args);
    expect(JSON.parse(result.stdout)).toEqual(response);
    expect(request()).toEqual({
      method: 'GET',
      url: base + path,
      query: params,
      auth: 'Bearer offline-memory-key',
      body: undefined,
    });
  });

  it('patches only the requested schema fields', async () => {
    reply({ request_id: 'update' });
    const result = await run(
      'schema',
      'update',
      ...schema,
      '--description',
      '新描述',
      '--plan',
      'Lite',
    );
    expect(result.exitCode).toBe(0);
    expect(request()).toMatchObject({ method: 'PATCH', url: base + '/profile_schemas/s-1' });
    expect(request().body).toEqual({ description: '新描述', plan_version: 'Lite' });
  });
});

describe('memory confirmation, errors and input validation', () => {
  it.each([
    ['add', ...user, ...content],
    ['add', ...user, ...content, '--async'],
    ['search', ...query],
  ])('preserves ServiceNotOpened on %s without retrying', async (...args) => {
    reply(
      {
        code: 'ServiceNotOpened',
        message: 'The memory service has not been activated.',
        request_id: 'not-opened',
      },
      403,
    );
    const result = await run(...args);
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'ServiceNotOpened',
      message: expect.stringContaining('not-opened'),
    });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it.each([
    { args: ['delete', '--node-id', 'n-1'], path: '/memory_nodes/n-1' },
    { args: ['schema', 'delete', ...schema], path: '/profile_schemas/s-1' },
  ])('requires confirmation before deleting $path', async ({ args, path }) => {
    const blocked = await run(...args);
    expect(blocked.exitCode).toBe(4);
    expect(blocked.stderr).toContain('--yes');
    expect(http).not.toHaveBeenCalled();
    http.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await run(...args, '--yes');
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ success: true });
    expect(http).toHaveBeenCalledTimes(1);
    expect(request()).toEqual({
      method: 'DELETE',
      url: base + path,
      query: {},
      auth: 'Bearer offline-memory-key',
      body: undefined,
    });
  });

  it.each([200, 403])(
    'redacts keys in errors without replaying writes (HTTP %s)',
    async (status) => {
      reply(
        { code: 'AccessDenied', message: 'denied offline-memory-key', request_id: 'denied-id' },
        status,
      );
      const result = await run('add', ...user, ...content);
      expect(result.exitCode).not.toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).not.toContain('offline-memory-key');
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'AccessDenied',
        message: expect.stringContaining('denied-id'),
      });
      expect(http).toHaveBeenCalledTimes(1);
    },
  );

  it('requires a key before sending user data', async () => {
    vi.stubEnv('QIANWEN_API_KEY', '');
    const result = await run('add', ...user, ...content);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr).error.code).toBe('AUTH_REQUIRED');
    expect(http).not.toHaveBeenCalled();
  });

  it.each(['add', 'search'])(
    'does not echo private dialogue fragments on invalid %s JSON',
    async (command) => {
      const result = await run(command, ...user, '--messages', 'private-dialogue-not-json');
      expect(result.exitCode).toBe(4);
      expect(result.stderr).not.toContain('private-dialogue');
      expect(http).not.toHaveBeenCalled();
    },
  );

  const conversation = ['--messages', JSON.stringify(messages)];
  const libraries = ['--library-id', 'lib-a', '--library-id', 'lib-b'];
  it.each(
    [
      ['add', ...content],
      ['add', ...user],
      ['add', ...user, ...content, ...conversation],
      ['add', ...user, ...content, '--wait'],
      ['add', ...user, ...conversation, ...projects],
      ['add', ...user, ...content, ...libraries],
      ['add', ...user, ...content, '--async', ...projects],
      ['add', ...user, ...content, '--skill-name', 'tea'],
      ['add', ...user, ...content, '--async', '--skill-name', 'tea'],
      ['add', ...user, '--messages', '[]'],
      ['add', ...user, '--messages', '-', '--metadata', '-'],
      ['add', ...user, '--messages', JSON.stringify(Array(51).fill(messages[0]))],
      ['add', ...user, '--messages', '[{"role":"tool","content":"ok"}]', '--async'],
      ['add', '--user-id', 'x'.repeat(65), ...content],
      ['add', ...user, '--messages', '[{"role":"tool","content":"ok"}]'],
      ['add', ...user, ...content, '--metadata', '[]'],
      ['add', ...user, ...content, '--timestamp', '-1'],
      ['add', ...user, ...content, '--timestamp', '1.5'],
      ['add', ...user, ...content, '--timestamp', '1e3'],
      ['add', ...user, ...conversation, '--async', '--timestamp', '9007199254740992'],
      ['add', ...user, '--content', '茶'.repeat(513)],
      ['event', '--event-id', ' '],
      ['delete', '--node-id', '..', '--yes'],
      ['list'],
      ['list', ...user, '--page', '0'],
      ['list', ...user, '--library-id', ' '],
      ['list', ...user, '--project-id', ' '],
      ['list', ...user, ...projects],
      ['list', ...user, ...libraries],
      ['search', ...query, ...libraries],
      ['profile', 'get', ...schema, ...user, ...libraries],
      ['search', ...user],
      ['search', ...query, ...conversation],
      ['search', ...user, '--messages', '[]'],
      ['search', ...user, '--messages', '[{"role":"tool","content":"ok","tool_call_id":"c1"}]'],
      ['search', ...user, '--messages', '[{"role":"assistant","content":"ok","tool_calls":[{}]}]'],
      ['search', ...user, '--messages', '[{"role":"user","content":[{"type":"text"}]}]'],
      [
        'search',
        ...user,
        '--messages',
        '[{"role":"user","content":[{"type":"image_url","image_url":{}}]}]',
      ],
      ['search', ...query, '--library-id', ' '],
      ['search', ...query, '--project-id', ' ', '--project-id', 'p-2'],
      ['search', ...query, '--memory-type', 'skill', '--memory-type', 'profile'],
      ['search', ...user, '--query', ' '],
      ['search', ...query, '--limit', '101'],
      ['search', ...query, '--min-score', '1.1'],
      ['search', ...query, '--plan', 'other'],
      ['search', ...query, '--plan', 'Pro', '--no-rerank'],
      ['search', ...query, '--plan', 'lite', '--rerank'],
      ['update', '--node-id', 'n-1', ...content],
      ['delete', '--node-id', '..', '--yes'],
      ['profile', 'get', ...schema],
      ['profile', 'get', ...schema, ...user, '--library-id', ' '],
      ['schema', 'list', '--page-size', '1.5'],
      ['schema', 'create', '--name', '偏好', '--attributes', '{}'],
      ['schema', 'update', ...schema],
    ].map((args) => ({ args })),
  )('rejects invalid input locally ($args)', async ({ args }) => {
    const result = await run(...args);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
    expect(result.stdout).toBe('');
    expect(http).not.toHaveBeenCalled();
  });
});
