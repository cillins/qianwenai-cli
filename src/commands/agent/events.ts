import { stripVTControlCharacters } from 'node:util';
import { outputJSON } from '../../output/format.js';
import { isObject, type JsonObject } from '../../services/agent-infra.js';
import type { ResolvedFormat } from '../../types/config.js';

interface EventOptions {
  usage?: boolean;
  verbose?: boolean;
  raw?: boolean;
  type?: string[];
}

const attachments = new Set(['file', 'image', 'video', 'audio', 'artifact']);
const toolEvents = new Set([
  'tool_call',
  'mcp_call',
  'tool_call_output',
  'function_call_output',
  'mcp_call_output',
]);

function fields(source: JsonObject, ...keys: string[]) {
  return Object.fromEntries(keys.filter((k) => source[k] != null).map((k) => [k, source[k]]));
}

function parseValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

// The artifact tool may return structured file references inside a JSON string.
// Never copy an arbitrary tool result (e.g. an entire skill) into a reply.
function artifacts(output: unknown): JsonObject[] {
  const result = parseValue(output);
  const items = isObject(result) ? (result.artifacts ?? result.files ?? result) : result;
  return (Array.isArray(items) ? items : [items]).filter(isObject).flatMap((item) => {
    if (typeof item.file_id !== 'string') return [];
    return [
      {
        type: 'file',
        ...fields(item, 'file_id', 'filename', 'name', 'path', 'mime_type', 'size_bytes'),
      },
    ];
  });
}

function statusBlock(data: JsonObject, details: boolean, usage: boolean): JsonObject[] {
  const idle = data.session_status === 'idle';
  const stop = idle && isObject(data.stop_reason) ? data.stop_reason : undefined;
  const attention = stop?.type === 'requires_action' || stop?.type === 'retries_exhausted';
  const totals = usage && isObject(data.turn_usage) ? data.turn_usage : undefined;
  if (!details && !attention && !totals) return [];
  const status = fields(data, 'session_status');
  if (stop) status.stop_reason = stop;
  if (totals) status.turn_usage = totals;
  return [{ type: 'data', data: status }];
}

function toolBlocks(
  kind: string,
  data: JsonObject,
  details: boolean,
  failed: boolean,
): JsonObject[] {
  const blocks = data.name === 'mark_artifacts' && !failed ? artifacts(data.output) : [];
  if (!details && !failed) return blocks;
  const summary = fields(data, 'name', 'call_id', 'tool_type', 'server_label');
  if (kind === 'tool_call' && data.name === 'activate_skill') {
    const args = parseValue(data.arguments);
    if (isObject(args) && typeof args.name === 'string') summary.skill = args.name;
  }
  if (failed && typeof data.output === 'string') {
    summary.output = data.output.length > 500 ? data.output.slice(0, 500) + '…' : data.output;
  }
  return [...blocks, { type: 'data', data: summary }];
}

function project(event: JsonObject, options: EventOptions): JsonObject | undefined {
  const kind = String(event.type);
  const failed = event.is_error === true || event.status === 'failed' || isObject(event.error);
  const details = options.verbose || options.type?.includes(kind) || false;
  const row = fields(event, 'type', 'id', 'role', 'is_error', 'error');
  if (details) Object.assign(row, fields(event, 'created_at', 'thread_id', 'status'));
  if (kind === 'error') return row;
  if (kind === 'reasoning' || kind === 'event_start') return;
  if (kind === 'message' && event.role && event.role !== 'assistant') return;
  if (kind === 'tool_approval_request' || kind === 'function_call') {
    // Callers need the original arguments, thread and batch IDs to respond.
    return event;
  }
  const blocks = Array.isArray(event.content) ? event.content.filter(isObject) : [];
  const content: JsonObject[] = [];
  for (const block of blocks) {
    if (attachments.has(String(block.type))) {
      content.push(block);
    } else if (kind === 'message' && (block.type === 'text' || block.type === 'refusal')) {
      content.push(block);
    } else if (isObject(block.data)) {
      if (kind === 'session_status') {
        content.push(...statusBlock(block.data, details, !!options.usage));
      } else if (toolEvents.has(kind)) {
        content.push(...toolBlocks(kind, block.data, details, failed));
      } else if (details && kind === 'tool_approval_response') {
        content.push({ type: 'data', data: fields(block.data, 'call_id', 'batch_id', 'result') });
      } else if (
        (details || failed || block.data.is_error === true) &&
        (kind === 'model_request_start' || kind === 'model_request_end')
      ) {
        content.push({ type: 'data', data: fields(block.data, 'model', 'is_error', 'error') });
      }
    }
  }
  if (!content.length && !failed) return;
  return { ...row, content };
}

function clean(text: string) {
  return stripVTControlCharacters(text).replaceAll('\r', '');
}

function printText(event: JsonObject) {
  if (event.type === 'message' && Array.isArray(event.content)) {
    for (const block of event.content) {
      if (typeof block.text === 'string') console.log(clean(block.text));
      else console.log(JSON.stringify(block));
    }
  } else console.log(JSON.stringify(event));
}

export function printHistory(page: JsonObject, options: EventOptions, format: ResolvedFormat) {
  if (options.raw) return outputJSON(page);
  const data = (Array.isArray(page.data) ? page.data : [])
    .filter(isObject)
    .map((event) => project(event, options))
    .filter(isObject);
  if (format === 'json') return outputJSON({ data, ...fields(page, 'next_page') });
  for (const row of data) printText(row);
  if (page.next_page) console.log('Next page  ' + clean(String(page.next_page)));
}

// Live deltas are followed by a full message with the same ID. Keep track of
// each text block separately so that attachments and any missing suffix survive.
export function streamOutput(options: EventOptions, format: ResolvedFormat) {
  const partials = new Map<string, Map<number, string>>();
  let openLine = false;
  function newline() {
    if (openLine) process.stdout.write('\n');
    openLine = false;
  }
  function emit(event: JsonObject) {
    if (options.raw) return console.log(JSON.stringify(event));
    if (event.type === 'event_delta' && isObject(event.delta)) {
      const { delta, event_id } = event;
      if (delta.type === 'reasoning_delta' || delta.reasoning != null) return;
      const part = delta.content;
      const text =
        typeof part === 'string'
          ? part
          : isObject(part) && part.type === 'text'
            ? part.text
            : undefined;
      if (typeof text !== 'string' || !text) return;
      if (typeof event_id === 'string') {
        const byIndex = partials.get(event_id) ?? new Map<number, string>();
        const index = typeof delta.index === 'number' ? delta.index : 0;
        byIndex.set(index, (byIndex.get(index) ?? '') + text);
        partials.set(event_id, byIndex);
      }
      if (format === 'json') console.log(JSON.stringify({ type: event.type, event_id, delta }));
      else {
        process.stdout.write(clean(text));
        openLine = !text.endsWith('\n');
      }
      return;
    }
    if (event.type === 'message' && typeof event.id === 'string') {
      const byIndex = partials.get(event.id);
      partials.delete(event.id);
      if (byIndex && Array.isArray(event.content)) {
        const content = event.content.flatMap((block, i) => {
          const prefix = byIndex.get(i);
          if (
            !prefix ||
            block?.type !== 'text' ||
            typeof block.text !== 'string' ||
            !block.text.startsWith(prefix)
          )
            return [block];
          const text = block.text.slice(prefix.length);
          return text ? [{ ...block, text }] : [];
        });
        event = { ...event, content };
      }
    }
    const row = project(event, options);
    if (format === 'json') {
      if (row) console.log(JSON.stringify(row));
    } else {
      if (
        row &&
        (row.type !== 'message' || !Array.isArray(row.content) || row.content[0]?.type !== 'text')
      )
        newline();
      if (row) printText(row);
      if (event.type === 'message') {
        if (row) openLine = false;
        newline();
      }
    }
  }
  return { emit, finish: newline };
}
