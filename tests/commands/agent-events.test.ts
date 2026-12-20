import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCommand } from '../integration/helpers.js';

type Row = Record<string, unknown>;
const http = vi.fn<typeof fetch>();
const run = (command: string, ...args: string[]) =>
  runCommand(['agent', 'session', command, '--session-id', 'sesn_test', ...args]);
const history = (...flags: string[]) => run('events', ...flags, '--format', 'json');
const live = (...flags: string[]) => run('stream', ...flags, '--format', 'json');
const text = (value: string) => ({ type: 'text', text: value });
const message = { type: 'message', id: 'm1', role: 'assistant', content: [text('检查完成')] };
const data = (type: string, value: Row) => ({ type, content: [{ type: 'data', data: value }] });
const usage = {
  runtime_ms: 127,
  model_usage: [{ model: 'mock', input_tokens: 35, output_tokens: 7, total_tokens: 42 }],
};
const end = data('session_status', {
  session_status: 'idle',
  stop_reason: { type: 'end_turn' },
  turn_usage: usage,
});
const fixture = [
  data('session_status', { session_status: 'running' }),
  { type: 'message', role: 'user', content: [text('prompt'), { type: 'file', file_id: 'input' }] },
  data('model_request_start', { model: 'mock' }),
  { type: 'reasoning', content: [text('hidden text')] },
  data('model_request_end', { model: 'mock', is_error: false, input_tokens: 35, output_tokens: 7 }),
  data('tool_call', {
    call_id: 't',
    name: 'activate_skill',
    arguments: JSON.stringify({ name: 'planner' }),
  }),
  data('tool_call_output', {
    call_id: 't',
    name: 'activate_skill',
    output: 'long tool content'.repeat(800),
  }),
  message,
  end,
];
const serve = (rows: Row[], extra: Row = {}) =>
  http.mockResolvedValueOnce(Response.json({ data: rows, ...extra }));
function sse(rows: Row[]) {
  http.mockResolvedValueOnce(
    new Response(rows.map((row) => 'data: ' + JSON.stringify(row) + '\n\n').join(''), {
      headers: { 'Content-Type': 'text/event-stream' },
    }),
  );
}
function lines(output: string) {
  return output
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((s) => JSON.parse(s));
}
beforeEach(() => {
  vi.stubEnv('QIANWEN_API_KEY', 'offline-event-key');
  vi.stubGlobal('fetch', http);
});
afterEach(() => {
  http.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(['events', 'stream'])('agent session %s', (command) => {
  async function fetchRows(input: Row[], ...flags: string[]) {
    if (command === 'events') serve(input);
    else sse(input);
    const result = await run(command, ...flags, '--format', 'json');
    expect(result.exitCode, result.stderr).toBe(0);
    expect(http).toHaveBeenCalledOnce();
    expect(new URL(String(http.mock.calls[0][0])).search).toBe('');
    return command === 'events' ? JSON.parse(result.stdout).data : lines(result.stdout);
  }

  it('only emits assistant replies by default', async () => {
    expect(await fetchRows(fixture)).toEqual([message]);
  });

  it('preserves reported model failures without showing token details', async () => {
    const failure = { model: 'mock', is_error: true, error: { code: 'quota' } };
    const input = data('model_request_end', { ...failure, input_tokens: 90 });
    expect(await fetchRows([input, end])).toEqual([data('model_request_end', failure)]);
  });

  it('includes reported usage once and hides successful tool activity', async () => {
    expect(await fetchRows(fixture, '--usage')).toEqual([message, end]);
  });

  it('shows tool and model summaries without raw results, reasoning or token counts', async () => {
    const rows = await fetchRows(fixture, '--verbose');
    expect(rows.map((row: Row) => row.type)).toEqual([
      'session_status',
      'model_request_start',
      'model_request_end',
      'tool_call',
      'tool_call_output',
      'message',
      'session_status',
    ]);
    expect(rows[3].content[0].data).toEqual({
      name: 'activate_skill',
      call_id: 't',
      skill: 'planner',
    });
    expect(JSON.stringify(rows)).not.toMatch(
      /turn_usage|input_tokens|output_tokens|hidden text|long tool content|prompt/,
    );
  });

  it('combines usage and summaries without extra requests', async () => {
    const rows = await fetchRows(fixture, '--usage', '--verbose');
    expect(rows.at(-1)).toEqual(end);
    expect(JSON.stringify(rows)).toContain('activate_skill');
    expect(JSON.stringify(rows)).not.toMatch(/hidden text|long tool content/);
  });

  it('lets raw preserve the complete events even when other switches are present', async () => {
    expect(await fetchRows(fixture, '--verbose', '--usage', '--raw')).toEqual(fixture);
  });

  it('preserves media blocks, structured artifact references and refusals', async () => {
    const file = { type: 'file', file_id: 'f1', filename: 'report.pdf' };
    const media = [
      { type: 'image', image_url: 'image.png' },
      { type: 'video', file_id: 'f2' },
    ];
    const audio = { type: 'audio', file_id: 'f3' };
    const refusal = { type: 'refusal', refusal: 'unavailable' };
    const answer = { ...message, content: [...media, refusal] };
    const generated = data('tool_call_output', {
      name: 'mark_artifacts',
      output: JSON.stringify({ files: [{ ...file, extra: 'ignore' }] }),
    });
    const output = data('mcp_call_output', { name: 'speak', output: 'large result' });
    const rows = await fetchRows([
      answer,
      generated,
      { ...output, content: [...output.content, audio] },
      end,
    ]);
    expect(rows).toEqual([
      answer,
      { type: 'tool_call_output', content: [file] },
      { type: 'mcp_call_output', content: [audio] },
    ]);
  });

  it('retains caller actions, pending IDs and failures without a full tool transcript', async () => {
    const request = {
      ...data('tool_approval_request', {
        batch_id: 'b',
        call_id: 'c',
        name: 'write',
        arguments: '{}',
      }),
      thread_id: 'thread',
    };
    const wait = data('session_status', {
      session_status: 'idle',
      stop_reason: { type: 'requires_action', pending_batch_id: 'b', pending_call_ids: ['c'] },
    });
    const failed = {
      ...data('tool_call_output', { call_id: 'x', output: 'interrupted' }),
      is_error: true,
    };
    const callback = data('function_call', { name: 'local_task', call_id: 'x', arguments: '{}' });
    expect(await fetchRows([failed, callback, request, wait])).toEqual([
      failed,
      callback,
      request,
      wait,
    ]);
  });
});

describe('history and stream formats', () => {
  it('keeps pagination on a filtered empty page and never invents usage', async () => {
    serve(fixture.slice(0, 5), { next_page: 'opaque+cursor=', request_id: 'r' });
    const response = await history('--limit', '5', '--usage', '--order', 'desc');
    expect(JSON.parse(response.stdout)).toEqual({ data: [], next_page: 'opaque+cursor=' });
    expect(http).toHaveBeenCalledOnce();
    expect(new URL(String(http.mock.calls[0][0])).searchParams.get('limit')).toBe('5');
  });

  it('keeps page metadata and applies the existing redaction to raw mode', async () => {
    serve([{ ...message, headers: { Authorization: 'secret' } }], {
      next_page: null,
      request_id: 'req',
    });
    const result = await run('events', '--format', 'text', '--raw');
    expect(JSON.parse(result.stdout)).toEqual({
      data: [{ ...message, headers: '[REDACTED]' }],
      next_page: null,
      request_id: 'req',
    });
  });

  it('retains runtime errors and retry exhaustion but ignores a stale terminated stop reason', async () => {
    const error = { type: 'error', error: { code: 'invalid_tool_approval', message: 'expired' } };
    const failed = data('session_status', {
      session_status: 'idle',
      stop_reason: { type: 'retries_exhausted' },
    });
    const terminated = data('session_status', {
      session_status: 'terminated',
      stop_reason: { type: 'requires_action' },
    });
    serve([error, failed, terminated]);
    expect(JSON.parse((await history()).stdout).data).toEqual([error, failed]);
  });

  it('prints only the reply for text history', async () => {
    serve(fixture);
    expect((await run('events', '--format', 'text')).stdout).toBe('检查完成\n');
  });

  it('delivers deltas by block once and retains new text and files from the final message', async () => {
    const delta = {
      type: 'event_delta',
      event_id: 'm1',
      delta: { index: 0, type: 'content_delta', content: text('检查') },
    };
    const file = { type: 'file', file_id: 'file1' };
    const done = { ...message, content: [text('检查完成'), file] };
    sse([
      { type: 'event_start', event: { id: 'r1', type: 'reasoning' } },
      {
        type: 'event_delta',
        event_id: 'r1',
        delta: { index: 0, type: 'reasoning_delta', reasoning: 'private' },
      },
      delta,
      done,
      end,
    ]);
    const result = await live('--delta', 'message', '--delta', 'reasoning');
    expect(lines(result.stdout)).toEqual([delta, { ...message, content: [text('完成'), file] }]);
    expect(result.exitCode).toBe(0);
  });

  it('streams plain text without repeating the full response', async () => {
    const deltas = ['检查', '完成'].map((value) => ({
      type: 'event_delta',
      event_id: 'm1',
      delta: { index: 0, content: text(value) },
    }));
    sse([...deltas, message, end]);
    const result = await run('stream', '--delta', 'message', '--format', 'text');
    expect(result.stdout).toBe('检查完成\n');
  });

  it('keeps an attachment on its own line after text deltas', async () => {
    const file = { type: 'file', file_id: 'f1' };
    const chunk = {
      type: 'event_delta',
      event_id: 'm1',
      delta: { index: 0, content: text('检查完成') },
    };
    sse([chunk, { ...message, content: [...message.content, file] }, end]);
    const result = await run('stream', '--format', 'text', '--delta', 'message');
    expect(result.stdout).toBe('检查完成\n' + JSON.stringify(file) + '\n');
  });

  it('still signals a failed stream even if no events are visible', async () => {
    sse([
      fixture[0],
      { type: 'error', error: { code: 'bad_request', message: 'sensitive payload' } },
    ]);
    const result = await live();
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('sensitive payload');
    expect(JSON.parse(result.stderr).error.code).toBe('bad_request');
  });
});
