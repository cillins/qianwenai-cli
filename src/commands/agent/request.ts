import { readFileSync } from 'node:fs';
import { managedRepeatable, managedValues, type ManagedOperation } from '../../managed-agent.js';
import { isObject, type JsonObject } from '../../services/agent-infra.js';
import { isReplMode } from '../../utils/runtime-mode.js';
import { invalid, positive, required } from '../agent-options.js';

export type Values = Record<string, string[]>;
export interface ManagedRequest {
  op: ManagedOperation;
  path: string;
  body?: JsonObject;
  file?: string;
  output?: string;
  secretOut?: string;
}

function readBody(source: string, credential: boolean): JsonObject {
  if (source === '-' && isReplMode()) invalid('Use --body @file in the interactive shell.');
  if (credential && source !== '-' && !source.startsWith('@'))
    invalid('Use --body @file or --body - for credentials to keep secrets out of command history.');
  let data: unknown;
  try {
    const raw =
      source === '-'
        ? readFileSync(0, 'utf8')
        : source.startsWith('@')
          ? readFileSync(source.slice(1), 'utf8')
          : source;
    data = JSON.parse(raw);
  } catch {
    invalid('Cannot read --body as JSON. Provide a JSON object, @file or - for stdin.');
  }
  if (!isObject(data)) invalid('--body requires a JSON object.');
  return data;
}

function set(body: JsonObject, key: string, value: unknown) {
  if (Object.hasOwn(body, key)) invalid('Duplicate field in --body and flags: ' + key);
  body[key] = value;
}

function stringField(value: unknown, key: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) invalid('Missing or blank ' + key + '.');
}

function versionField(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    invalid('Provide a positive integer version.');
}

function usage(name: string, body: JsonObject, args: Values) {
  const flag = (key: string) => args[key]?.[0];
  if (flag('agent-id')) set(body, 'agent_id', flag('agent-id'));
  if (flag('session-id')) set(body, 'session_id', flag('session-id'));
  if (flag('version')) set(body, 'agent_version', flag('version'));
  if (flag('granularity')) set(body, 'granularity', flag('granularity'));
  if (flag('from') || flag('to'))
    set(body, 'time_range', { start_time: flag('from'), end_time: flag('to') });
  if (flag('limit')) set(body, 'page_size', positive(flag('limit'), '--limit', 100));
  if (flag('page')) set(body, 'page_token', flag('page'));
  if (body.dimension === undefined)
    body.dimension =
      body.session_id !== undefined
        ? 'session'
        : body.agent_id !== undefined
          ? 'agent'
          : 'workspace';
  const dim = body.dimension;
  if (dim !== 'agent' && dim !== 'session' && dim !== 'workspace')
    invalid('Invalid usage dimension.');
  if (dim === 'agent') {
    stringField(body.agent_id, '--agent-id');
    if (body.agent_version != null) stringField(body.agent_version, '--version');
  } else if (body.agent_id !== undefined || body.agent_version !== undefined)
    invalid('Only agent usage accepts --agent-id and --version.');
  if (dim === 'session') {
    if (
      name !== 'agent usage summary' ||
      body.time_range !== undefined ||
      body.granularity !== undefined
    )
      invalid('Session usage is a lifetime summary. Omit dates and granularity.');
    stringField(body.session_id, '--session-id');
    return;
  }
  if (body.session_id !== undefined) invalid('Only session usage accepts --session-id.');
  const range = body.time_range;
  if (!isObject(range)) invalid('Provide --from and --to for workspace or agent usage.');
  const time = (v: unknown) => {
    if (
      typeof v !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(v) ||
      !Number.isFinite(Date.parse(v))
    )
      invalid('Use --from and --to with RFC 3339 timestamps including seconds and a time zone.');
    return Date.parse(v);
  };
  if (time(range.start_time) >= time(range.end_time)) invalid('--from must precede --to.');
  if (
    body.granularity !== undefined &&
    (typeof body.granularity !== 'string' ||
      !managedValues[name]['--granularity'].includes(body.granularity))
  )
    invalid('Use --granularity hour, day or month.');
  if (
    body.page_size !== undefined &&
    (typeof body.page_size !== 'number' ||
      !Number.isInteger(body.page_size) ||
      body.page_size < 1 ||
      body.page_size > 100)
  )
    invalid('--limit must be 1–100.');
}

function checkEvents(input: unknown) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50)
    invalid('Provide 1–50 events via --message or --body.');
  let batch: string | undefined;
  const calls = new Set<string>();
  for (const item of input) {
    if (!isObject(item)) invalid('Each event must be an object.');
    stringField(item.type, 'event type');
    stringField(item.role, 'event role');
    if (item.type === 'interrupt' && item.role === 'user') continue;
    if (!Array.isArray(item.content) || !item.content.length || !item.content.every(isObject))
      invalid('Event content must be a nonempty array of blocks.');
    if (item.type === 'message' && item.role === 'user') {
      for (const block of item.content) {
        switch (block.type) {
          case 'text':
            stringField(block.text, 'text');
            break;
          case 'file':
            stringField(block.file_id, 'file_id');
            stringField(block.filename, 'filename');
            break;
          case 'image':
          case 'video':
            stringField(
              block.file_id ?? block[block.type + '_url'],
              block.type + ' URL or file_id',
            );
            break;
          default:
            invalid('Use text, image, video or file message blocks.');
        }
      }
      continue;
    }
    const data = item.content[0].data;
    if (item.content.length !== 1 || item.content[0].type !== 'data' || !isObject(data))
      invalid('Expected a single event data block.');
    stringField(data.call_id, 'call_id');
    if (item.type === 'tool_approval_response' && item.role === 'user') {
      stringField(data.batch_id, 'batch_id');
      batch ??= data.batch_id;
      if (batch !== data.batch_id || calls.has(data.call_id))
        invalid('Use distinct call IDs from a single approval batch.');
      calls.add(data.call_id);
      if (data.result !== 'allow' && data.result !== 'deny')
        invalid('An approval decision must be allow or deny.');
    } else if (
      !['function_call_output', 'tool_call_output'].includes(item.type) ||
      item.role !== 'tool' ||
      typeof data.output !== 'string'
    )
      invalid('Invalid event type, role or tool output.');
  }
  if (batch && input.some((item) => item.type === 'message' || item.type === 'interrupt'))
    invalid('Send approval decisions separately from messages and interrupts.');
}

function buildBody(op: ManagedOperation, args: Values): JsonObject {
  const name = op.name;
  const body = args.body ? readBody(args.body[0], name.startsWith('agent credential ')) : {};
  if (name.startsWith('agent usage ')) {
    usage(name, body, args);
    return body;
  }
  const isDeployment = name.startsWith('agent deployment ');
  const isAgent = name === 'agent create' || name === 'agent update';
  const displayName = name.startsWith('agent vault ') || name.startsWith('agent credential ');
  for (const [flag, key] of Object.entries({
    name: displayName ? 'display_name' : 'name',
    description: 'description',
    system: 'system',
    title: 'title',
    'file-id': 'file_id',
    'env-id': 'environment_id',
    'mount-path': 'mount_path',
    url: 'url',
  })) {
    if (args[flag] && !op.ids.includes(flag)) set(body, key, args[flag][0]);
  }
  if (args.event) set(body, 'events', args.event);
  if (args.model) set(body, 'model', { id: args.model[0] });
  if (isAgent) {
    if (args.version) set(body, 'version', positive(args.version[0], '--version'));
    stringField(body.name, '--name');
    if (!isObject(body.model)) invalid('Provide --model or model.id in --body.');
    stringField(body.model.id, 'model.id');
    if (name === 'agent update') versionField(body.version);
  }
  if (name === 'agent env create') stringField(body.name, '--name');
  if (name === 'agent vault create') stringField(body.display_name, '--name');
  if (name === 'agent credential create' && !isObject(body.auth))
    invalid('Provide credential auth in --body @file or --body -.');
  if (name === 'agent session create' || isDeployment) {
    if (args['agent-id']) {
      const agent: JsonObject = { id: args['agent-id'][0] };
      if (!isDeployment) agent.type = 'agent';
      set(body, 'agent', agent);
    }
    if (body.agent !== undefined || args.version || name.endsWith(' create')) {
      if (!isObject(body.agent)) invalid('Provide --agent-id or agent.id in --body.');
      stringField(body.agent.id, 'agent.id');
      if (args.version) set(body.agent, 'version', positive(args.version[0], '--version'));
      if (body.agent.version !== undefined) versionField(body.agent.version);
    }
    if (!isDeployment) stringField(body.environment_id, '--env-id');
  }
  if (args.message) {
    set(body, isDeployment ? 'initial_events' : 'input', [
      { role: 'user', type: 'message', content: [{ type: 'text', text: args.message[0] }] },
    ]);
  }
  if (args.interrupt) set(body, 'input', [{ role: 'user', type: 'interrupt' }]);
  if (name === 'agent session send') checkEvents(body.input);
  if (isDeployment) {
    if (name.endsWith(' create')) stringField(body.name, '--name');
    if (name.endsWith(' create') || body.initial_events !== undefined)
      checkEvents(body.initial_events);
    if (body.schedule != null && !args.yes)
      invalid('Scheduling may incur recurring charges. Review the schedule and pass --yes.');
  }
  if (name === 'agent session resource create') {
    if (body.type === undefined) body.type = 'file';
    if (body.type !== 'file') invalid('Only file mounts are supported.');
    stringField(body.mount_path, '--mount-path');
    if (
      !body.mount_path.startsWith('/uploads/') ||
      body.mount_path
        .slice(9)
        .split('/')
        .some((s) => !s || s === '.' || s === '..' || s.includes('\\'))
    )
      invalid('Use a file path under /uploads/ without traversal.');
  }
  if (name === 'agent session resource create' || name.startsWith('agent skill '))
    stringField(body.file_id, '--file-id');
  if (name.startsWith('agent webhook ')) {
    if (name.endsWith(' create') || body.url !== undefined) {
      stringField(body.url, '--url');
      let url: URL;
      try {
        url = new URL(body.url);
      } catch {
        invalid('Invalid webhook URL.');
      }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
        invalid('Use a public HTTP(S) webhook URL without credentials.');
    }
    if (name.endsWith(' create') || body.events !== undefined) {
      if (
        !Array.isArray(body.events) ||
        !body.events.length ||
        body.events.some((e) => typeof e !== 'string' || !e.trim() || e.includes('*'))
      )
        invalid('Provide one --event per named webhook event.');
    }
  }
  if (!Object.keys(body).length) invalid('Provide fields to update or use --body.');
  return body;
}

export function managedRequest(op: ManagedOperation, args: Values): ManagedRequest {
  for (const [flag, values] of Object.entries(args)) {
    if (values.length > 1 && !managedRepeatable(op.name, flag))
      invalid('Specify --' + flag + ' only once.');
    for (const v of values) required(v, '--' + flag);
  }
  if (
    op.flags.includes('yes') &&
    !args.yes &&
    !(op.name === 'agent deployment create' || op.name === 'agent deployment update')
  )
    invalid('Review the operation and pass --yes to confirm.');
  const path = op.path.replace(/:([a-z-]+)/g, (_, key: string) => {
    const id = required(args[key]?.[0], '--' + key);
    if (id === '.' || id === '..') invalid('Invalid --' + key + '.');
    return encodeURIComponent(id);
  });
  const query = new URLSearchParams();
  for (const [flag, key] of Object.entries(op.query)) {
    const choices = managedValues[op.name]?.['--' + flag];
    for (const value of args[flag] ?? []) {
      if (flag === 'limit') positive(value, '--limit', 100);
      if (flag === 'version') positive(value, '--version');
      if (choices && !choices.includes(value))
        invalid('Invalid --' + flag + '. Choose ' + choices.join(', ') + '.');
      query.append(key, value);
    }
  }
  const request: ManagedRequest = { op, path: query.size ? path + '?' + query : path };
  if (op.flags.includes('body')) request.body = buildBody(op, args);
  if (op.flags.includes('file')) request.file = required(args.file?.[0], '--file');
  if (op.flags.includes('output')) request.output = required(args.output?.[0], '--output');
  if (op.flags.includes('secret-out'))
    request.secretOut = required(args['secret-out']?.[0], '--secret-out');
  return request;
}
