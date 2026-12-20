import { randomUUID } from 'node:crypto';
import { existsSync, openAsBlob } from 'node:fs';
import { link, mkdir, open, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { isObject, type JsonObject } from './agent-infra.js';

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

function local(path: string): boolean {
  return (
    !!path.trim() &&
    !/^[/\\]{2}/.test(path) &&
    (!/^[a-z][\w+.-]*:/i.test(path) || /^[a-z]:[/\\]/i.test(path))
  );
}

export async function uploadForm(path: string): Promise<FormData> {
  if (!local(path)) invalid('--file requires a local file path.');
  try {
    if (!(await stat(path)).isFile()) invalid('--file requires a regular file.');
    // Keep the form file-backed so the CLI need not buffer the entire upload.
    const file = await openAsBlob(path);
    if (file.size > 50 * 1024 * 1024) invalid('--file exceeds the 50 MB upload limit.');
    const form = new FormData();
    form.append('file', file, basename(path));
    return form;
  } catch (error) {
    if (error instanceof CliError) throw error;
    invalid('Could not read --file. Check the local file path and permissions.');
  }
}

export async function saveDownload(response: Response, output: string): Promise<JsonObject> {
  try {
    if (!local(output) || /[/\\]$/.test(output)) invalid('--output requires a local file path.');
    if (existsSync(output)) invalid('--output already exists. Choose a new file path.');
    if (response.status !== 200 || !response.body) throw new Error('Missing full response.');
    const dir = dirname(output);
    await mkdir(dir, { recursive: true });
    const temp = join(dir, '.qianwenai-' + randomUUID() + '.part');
    const file = await open(temp, 'wx', 0o600);
    try {
      const writer = file.createWriteStream();
      await pipeline(response.body, writer);
      const size = writer.bytesWritten;
      const expected = response.headers.get('content-length');
      const encoding = response.headers.get('content-encoding');
      // Fetch decompresses responses while keeping the compressed Content-Length.
      if (expected !== null && (!encoding || encoding === 'identity') && size !== Number(expected))
        throw new Error('Content length mismatch.');
      // Publish a complete file atomically. Unlike rename, link never replaces a file
      // created by another process while the response was streaming.
      await link(temp, output);
      return { path: output, size_bytes: size };
    } finally {
      try {
        await file.close();
      } finally {
        await unlink(temp);
      }
    }
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    if (error instanceof CliError) throw error;
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST')
      invalid('--output already exists. Choose a new file path.');
    // Storage failures may echo a signed URL, so never report the raw exception.
    throw new CliError({
      code: 'AGENT_DOWNLOAD_FAILED',
      message: 'Could not save the complete download. Check the connection and output directory.',
      exitCode: EXIT_CODES.GENERAL_ERROR,
    });
  }
}

function streamError(message: string, code = 'AGENT_STREAM_ERROR'): never {
  throw new CliError({ code, message, exitCode: EXIT_CODES.GENERAL_ERROR });
}

function dispatch(
  data: string,
  name: string,
  id: string | undefined,
  emit: (event: JsonObject) => void,
): boolean {
  if (data.trim() === '[DONE]') return true;
  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    streamError('Invalid JSON in the Managed Agent event stream.');
  }
  if (!isObject(event)) streamError('Expected a Managed Agent event object.');
  if (name === 'error' || event.type === 'error' || isObject(event.error)) {
    const detail = isObject(event.error) ? event.error : event;
    const code =
      typeof detail.code === 'string' && /^[\w.-]{1,100}$/.test(detail.code)
        ? detail.code
        : undefined;
    streamError('The Managed Agent service reported a stream error.', code);
  }
  if (id) event.sse_id = id;
  if (name && name !== 'message') event.sse_event = name;
  emit(event);
  if (event.type !== 'session_status' || !Array.isArray(event.content)) return false;
  for (const block of event.content) {
    if (!isObject(block) || !isObject(block.data)) continue;
    const { session_status, stop_reason } = block.data;
    if (
      session_status === 'idle' &&
      isObject(stop_reason) &&
      stop_reason.type === 'retries_exhausted'
    )
      streamError('The Managed Agent session exhausted its retries.', 'AGENT_RETRIES_EXHAUSTED');
    // An idle session may be waiting for tool approvals. Return those pending IDs.
    if (session_status === 'idle' || session_status === 'terminated') return true;
  }
  return false;
}

export async function streamEvents(
  response: Response,
  emit: (event: JsonObject) => void,
): Promise<void> {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    streamError('No Managed Agent event stream available.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let name = '';
  let id: string | undefined;
  let data: string[] = [];
  function line(text: string) {
    if (!text) {
      const done = data.length > 0 && dispatch(data.join('\n'), name, id, emit);
      name = '';
      data = [];
      return done;
    }
    if (text.startsWith(':')) return false;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    const value = colon < 0 ? '' : text.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') data.push(value);
    if (field === 'event') name = value;
    if (field === 'id' && !value.includes('\0')) id = value;
    return false;
  }

  let partial = '';
  let previousCR = false;
  try {
    for (;;) {
      let text: string;
      let eof: boolean;
      try {
        const { value, done } = await reader.read();
        eof = done;
        text = decoder.decode(value, { stream: !done });
      } catch {
        streamError('Managed Agent stream interrupted. Check session events before sending again.');
      }
      // A CR and its following LF can arrive in different network chunks.
      if (!text) {
        if (eof) break;
        continue;
      }
      if (previousCR && text.startsWith('\n')) text = text.slice(1);
      previousCR = text.endsWith('\r');
      const lines = text.split(/\r\n|[\r\n]/);
      lines[0] = partial + lines[0];
      partial = lines.pop()!;
      for (const complete of lines) if (line(complete)) return;
      if (eof) break;
    }
    if (partial) line(partial);
    if (line('')) return;
    streamError(
      'Stream ended before idle or termination. Check session events before sending again.',
      'AGENT_STREAM_INCOMPLETE',
    );
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
