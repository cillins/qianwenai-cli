import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../../src/services/agent-infra.js';
import { saveDownload, streamEvents, uploadForm } from '../../src/services/managed-io.js';

const bytes = Buffer.from([0, 128, 64, 255, 0]);
const invalid = { code: 'INVALID_ARGUMENT', exitCode: 4 };

describe('Agent Studio file transfer', () => {
  let dir: string, path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qianwenai-agent-'));
    path = join(dir, '项目 #1.pdf');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('uploads a single file with its basename and exact binary content', async () => {
    writeFileSync(path, bytes);
    const form = await uploadForm(path);
    expect([...form.keys()]).toEqual(['file']);
    const file = form.get('file') as File;
    expect(file.name).toBe('项目 #1.pdf');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
  });

  it('checks the 50 MB limit before sending', async () => {
    writeFileSync(path, bytes);
    truncateSync(path, 50 * 1024 * 1024);
    expect((await uploadForm(path)).has('file')).toBe(true);
    truncateSync(path, 50 * 1024 * 1024 + 1);
    await expect(uploadForm(path)).rejects.toMatchObject(invalid);
  });

  it('rejects missing files, directories and remote inputs', async () => {
    for (const input of [path, dir, 'https://example.com/a?secret=x', '//server/file']) {
      await expect(uploadForm(input)).rejects.toMatchObject(invalid);
    }
  });

  it('streams raw bytes to the requested local file, ignoring server-supplied names', async () => {
    const output = join(dir, 'artifacts', 'example.bin');
    const response = new Response(bytes, {
      headers: {
        'content-length': String(bytes.length),
        'content-disposition': 'attachment; filename="../other.bin"',
      },
    });
    await expect(saveDownload(response, output)).resolves.toEqual({
      path: output,
      size_bytes: bytes.length,
    });
    expect(readFileSync(output)).toEqual(bytes);
    expect(readdirSync(dir)).toEqual(['artifacts']);
    expect(readdirSync(join(dir, 'artifacts'))).toEqual(['example.bin']);
  });

  it('preserves JSON artifact files and handles transparent decompression', async () => {
    const response = new Response('{"ok":true}', {
      headers: {
        'content-length': '31',
        'content-encoding': 'gzip',
        'content-type': 'application/json',
      },
    });
    await saveDownload(response, path);
    expect(readFileSync(path, 'utf8')).toBe('{"ok":true}');
  });

  it('never follows paths suggested by a response or clobbers existing files', async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    writeFileSync(path, 'original');
    await expect(saveDownload(response, path)).rejects.toMatchObject(invalid);
    expect(cancel).toHaveBeenCalledOnce();
    expect(readFileSync(path, 'utf8')).toBe('original');
    await expect(
      saveDownload(new Response(bytes), 'https://example.org/test'),
    ).rejects.toMatchObject(invalid);
  });

  it('leaves a dangling output symlink untouched', async () => {
    symlinkSync('missing', path);
    await expect(saveDownload(new Response(bytes), path)).rejects.toMatchObject(invalid);
    expect(readdirSync(dir)).toEqual(['项目 #1.pdf']);
  });

  it('does not publish partial, truncated or redirected responses', async () => {
    const responses = [
      new Response(bytes, { status: 206 }),
      new Response(bytes, { headers: { 'content-length': '24' } }),
      Response.redirect('https://example.com/temporary'),
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes);
          },
          pull(controller) {
            controller.error(new Error('secret-url'));
          },
        }),
      ),
    ];
    for (const response of responses) {
      await expect(saveDownload(response, path)).rejects.toMatchObject({
        code: 'AGENT_DOWNLOAD_FAILED',
        message: expect.not.stringContaining('secret-url'),
      });
      expect(readdirSync(dir)).toEqual([]);
    }
  });
});

function frame(data: JsonObject): string {
  return 'event: message\ndata: ' + JSON.stringify(data) + '\n\n';
}

function status(session_status: string, stop_reason?: JsonObject) {
  return {
    type: 'session_status',
    content: [{ type: 'data', data: { session_status, stop_reason } }],
  };
}

describe('Managed Agent event stream', () => {
  it('handles byte boundaries inside UTF-8, CRLF, comments, multi-line data and a pending approval', async () => {
    const approval = { type: 'requires_action', pending_batch_id: 'b1', pending_call_ids: ['c1'] };
    const delta = {
      type: 'event_delta',
      event_id: 'e2',
      delta: { index: 0, content: { type: 'text', text: '完成📚' } },
    };
    const raw =
      ': connected\n\n' +
      frame(status('running')) +
      'id: 8\nevent: change\ndata: {"type": "message",\ndata: "id":"e1"}\n\n' +
      frame(delta) +
      frame(status('idle', approval));
    const body = Buffer.from(raw.replaceAll('\n', '\r\n'));
    const cancel = vi.fn();
    const events: JsonObject[] = [];
    // The HTTP connection may stay open until the subscriber disconnects.
    const response = new Response(
      new ReadableStream({
        start(controller) {
          for (const b of body) controller.enqueue(Uint8Array.of(b));
        },
        cancel,
      }),
    );
    await streamEvents(response, (e) => events.push(e));
    expect(events).toEqual([
      status('running'),
      { type: 'message', id: 'e1', sse_id: '8', sse_event: 'change' },
      { ...delta, sse_id: '8' },
      { ...status('idle', approval), sse_id: '8' },
    ]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('delivers failed tool output as an event and stops on termination', async () => {
    const tool = { type: 'tool_call_output', is_error: true, id: 'm1' };
    const emit = vi.fn();
    await streamEvents(
      new Response(frame(tool) + frame(status('terminated')) + frame({ type: 'message' })),
      emit,
    );
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenNthCalledWith(1, tool);
  });

  it('accepts CR-only line endings and a final sentinel without a trailing newline', async () => {
    const emit = vi.fn();
    await streamEvents(new Response('data: {"type":"message"}\r\rdata: [DONE]'), emit);
    expect(emit).toHaveBeenCalledOnce();
  });

  it('surfaces the service error code without leaking message data', async () => {
    const error = { type: 'error', error: { code: 'invalid_tool_approval', message: 'private' } };
    await expect(streamEvents(new Response(frame(error)), vi.fn())).rejects.toMatchObject({
      code: 'invalid_tool_approval',
      message: expect.not.stringContaining('private'),
    });
  });

  it('ignores an earlier idle stop reason on a terminated session', async () => {
    const end = status('terminated', { type: 'retries_exhausted' });
    const emit = vi.fn();
    await streamEvents(new Response(frame(end)), emit);
    expect(emit).toHaveBeenCalledWith(end);
  });

  it('preserves the terminal frame when retries are exhausted before failing', async () => {
    const end = status('idle', { type: 'retries_exhausted' });
    const emit = vi.fn();
    await expect(streamEvents(new Response(frame(end)), emit)).rejects.toMatchObject({
      code: 'AGENT_RETRIES_EXHAUSTED',
    });
    expect(emit).toHaveBeenCalledWith(end);
  });

  it('reports EOF during a turn and preserves the last event for recovery', async () => {
    const event = { type: 'message', id: 'm1', created_at: '2026-01-01T12:00:00Z' };
    const emit = vi.fn();
    await expect(streamEvents(new Response(frame(event)), emit)).rejects.toMatchObject({
      code: 'AGENT_STREAM_INCOMPLETE',
    });
    expect(emit).toHaveBeenCalledWith(event);
  });

  it('reports bad frames and disconnects rather than skipping data', async () => {
    const responses = [
      new Response('data: private\n\n'),
      new Response('data: []\n\n'),
      new Response(Uint8Array.of(255)),
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error('private'));
          },
        }),
      ),
    ];
    for (const response of responses) {
      await expect(streamEvents(response, vi.fn())).rejects.toMatchObject({
        code: 'AGENT_STREAM_ERROR',
        message: expect.not.stringContaining('private'),
      });
    }
  });
});
