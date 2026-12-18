import { readFileSync } from 'node:fs';
import type { Command, OptionValues } from 'commander';
import { isObject, type JsonObject } from '../../services/agent-infra.js';
import type { MemoryRequest } from '../../services/memory-service.js';
import { isReplMode } from '../../utils/runtime-mode.js';
import { invalid, positive, required } from '../agent-options.js';

function jsonInput(source: string, flag: string): unknown {
  if (source === '-' && isReplMode())
    invalid(flag + ' requires inline JSON or @file in the interactive shell.');
  try {
    const raw =
      source === '-'
        ? readFileSync(0, 'utf8')
        : source.startsWith('@')
          ? readFileSync(source.slice(1), 'utf8')
          : source;
    return JSON.parse(raw.trim());
  } catch {
    // JSON.parse diagnostics may contain personal data from the dialogue.
    invalid(flag + ' expects valid JSON, @file or - for standard input.');
  }
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function searchPart(part: unknown): JsonObject {
  if (isObject(part)) {
    if (part.type === 'text' && nonBlank(part.text)) return { type: 'text', text: part.text };
    if (part.type === 'image_url' && isObject(part.image_url) && nonBlank(part.image_url.url))
      return { type: 'image_url', image_url: { url: part.image_url.url } };
  }
  invalid('Search content parts require text or image_url.url.');
}

// Project only the search fields. Agent exports may include private trace data or headers.
function searchMessage(message: JsonObject): JsonObject {
  const { role, content } = message;
  if (role !== 'user' && role !== 'assistant')
    invalid('Search messages require a user or assistant role.');
  if (message.tool_calls !== undefined || message.tool_call_id !== undefined)
    invalid('Search messages cannot include tool calls or tool replies.');
  if (nonBlank(content)) return { role, content };
  if (Array.isArray(content) && content.length) return { role, content: content.map(searchPart) };
  invalid('Each search message needs text or a nonempty array of text or image_url parts.');
}

function messages(source: string, mode: 'sync' | 'async' | 'search'): JsonObject[] {
  const items = jsonInput(source, '--messages');
  if (!Array.isArray(items) || !items.length || !items.every(isObject)) {
    invalid('--messages expects a nonempty JSON array of messages.');
  }
  if (mode === 'search') return items.map(searchMessage);
  if (items.length > 50) invalid('--messages supports up to 50 messages for add.');
  const asyncMode = mode === 'async';
  for (const m of items) {
    if (m.role !== 'user' && m.role !== 'assistant' && !(asyncMode && m.role === 'tool')) {
      invalid('Messages must have a user or assistant role. Tool messages require --async.');
    }
    if (m.role === 'tool' && !nonBlank(m.tool_call_id))
      invalid('Tool messages require tool_call_id.');
    if (
      m.tool_calls !== undefined &&
      (!asyncMode ||
        m.role !== 'assistant' ||
        !Array.isArray(m.tool_calls) ||
        !m.tool_calls.length ||
        !m.tool_calls.every(isObject))
    ) {
      invalid('tool_calls requires an asynchronous assistant message and a nonempty array.');
    }
    const parts =
      asyncMode &&
      Array.isArray(m.content) &&
      m.content.length &&
      m.content.every((p) => isObject(p) && nonBlank(p.type));
    if (!nonBlank(m.content) && !parts && !m.tool_calls) {
      invalid('Each message needs text, or multimodal content or tool calls with --async.');
    }
  }
  return items;
}

function plan(value?: string) {
  if (value === undefined) return undefined;
  switch (value.toLowerCase()) {
    case 'pro':
      return 'Pro';
    case 'lite':
      return 'Lite';
    default:
      invalid('--plan expects Pro or Lite.');
  }
}

function customContent(value?: string): string {
  if (!nonBlank(value) || Array.from(value).length > 512)
    invalid('--content expects 1–512 characters.');
  return value;
}

function libraryId(opts: OptionValues): string | undefined {
  if (opts.libraryId === undefined) return undefined;
  if (opts.libraryId.length !== 1) invalid('Specify only one --library-id.');
  return required(opts.libraryId[0], '--library-id');
}

function projectIds(opts: OptionValues): string[] {
  return (opts.projectId ?? []).map((id: string) => required(id, '--project-id'));
}

function memoryScope(opts: OptionValues, userId: string, command: 'add' | 'search'): JsonObject {
  const body: JsonObject = { user_id: userId };
  const library = libraryId(opts);
  if (library !== undefined) body.memory_library_id = library;
  const projects = projectIds(opts);
  if (projects.length > 1) {
    if (command === 'add' && (!opts.async || opts.messages === undefined))
      invalid('Repeating --project-id for add requires --async and --messages.');
    body.project_ids = projects;
  } else if (projects.length) body.project_id = projects[0];
  return body;
}

function addRequest(opts: OptionValues, userId: string): MemoryRequest {
  if ((opts.content === undefined) === (opts.messages === undefined))
    invalid('Provide exactly one of --content and --messages.');
  if (opts.wait && !opts.async) invalid('Use --async with --wait when adding memories.');
  if (opts.messages === '-' && opts.metadata === '-')
    invalid('Only one option can read standard input.');
  const body = memoryScope(opts, userId, 'add');
  if (opts.schemaId !== undefined) body.profile_schema = required(opts.schemaId, '--schema-id');
  if (opts.timestamp !== undefined) {
    const seconds = Number(opts.timestamp);
    if (!/^\d+$/.test(opts.timestamp) || !Number.isSafeInteger(seconds))
      invalid('--timestamp expects nonnegative integer Unix seconds.');
    body.timestamp = seconds;
  }
  if (
    opts.skillName !== undefined ||
    opts.skillDescription !== undefined ||
    opts.skillTag !== undefined
  ) {
    if (!opts.async || opts.content === undefined || !opts.skillTag?.length)
      invalid(
        'Skill content requires --async, --content, --skill-name, --skill-description and --skill-tag.',
      );
    body.skill_name = required(opts.skillName, '--skill-name');
    body.skill_description = required(opts.skillDescription, '--skill-description');
    body.skill_tags = opts.skillTag.map((tag: string) => required(tag, '--skill-tag'));
  }
  if (opts.metadata !== undefined) {
    const metadata = jsonInput(opts.metadata, '--metadata');
    if (!isObject(metadata)) invalid('--metadata expects a JSON object.');
    body.meta_data = metadata;
  }
  if (opts.content !== undefined) body.custom_content = customContent(opts.content);
  else body.messages = messages(opts.messages, opts.async ? 'async' : 'sync');
  return opts.async ? { command: 'add-async', body, wait: !!opts.wait } : { command: 'add', body };
}

function searchBody(opts: OptionValues, userId: string): JsonObject {
  if ((opts.query === undefined) === (opts.messages === undefined))
    invalid('Provide exactly one of --query and --messages.');
  if (opts.plan !== undefined && opts.rerank !== undefined)
    invalid('Use either --plan or an explicit reranking option.');
  const body: JsonObject = {
    ...memoryScope(opts, userId, 'search'),
    enable_rewrite: opts.rewrite,
    enable_rerank: opts.rerank,
    plan_version: plan(opts.plan),
  };
  if (opts.memoryType !== undefined) {
    const types = new Set<string>(opts.memoryType);
    for (const type of types) {
      if (type !== 'observation' && type !== 'skill')
        invalid('--memory-type expects observation or skill.');
    }
    body.memory_types = [...types];
  }
  if (opts.limit !== undefined) body.top_k = positive(opts.limit, '--limit', 100);
  if (opts.minScore !== undefined) {
    const score = required(opts.minScore, '--min-score');
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(score) || Number(score) > 1)
      invalid('--min-score expects a number between 0 and 1.');
    body.min_score = Number(score);
  }
  body.messages =
    opts.messages === undefined
      ? [{ role: 'user', content: required(opts.query, '--query') }]
      : messages(opts.messages, 'search');
  return body;
}

export function memoryRequest(cmd: Command): MemoryRequest {
  const opts = cmd.opts();
  const parent = cmd.parent?.name();
  const command = parent === 'memory' ? cmd.name() : parent + '-' + cmd.name();
  const userId = () => {
    const id = required(opts.userId, '--user-id');
    if (Array.from(id).length > 64) invalid('--user-id must be at most 64 characters.');
    return id;
  };
  const schemaId = () => required(opts.schemaId, '--schema-id');
  const nodeId = () => required(opts.nodeId, '--node-id');
  const page = () => ({
    page: opts.page === undefined ? undefined : positive(opts.page, '--page'),
    pageSize: opts.pageSize === undefined ? undefined : positive(opts.pageSize, '--page-size'),
  });
  switch (command) {
    case 'add':
      return addRequest(opts, userId());
    case 'event':
      return { command, id: required(opts.eventId, '--event-id'), wait: !!opts.wait };
    case 'list': {
      const projects = projectIds(opts);
      if (projects.length > 1) invalid('memory list accepts only one --project-id.');
      return {
        command,
        userId: userId(),
        libraryId: libraryId(opts),
        projectId: projects[0],
        ...page(),
      };
    }
    case 'search':
      return { command, body: searchBody(opts, userId()) };
    case 'update':
      return {
        command,
        id: nodeId(),
        body: { user_id: userId(), custom_content: customContent(opts.content) },
      };
    case 'delete':
    case 'schema-delete': {
      const id = command === 'delete' ? nodeId() : schemaId();
      if (!opts.yes)
        invalid(
          command === 'delete'
            ? 'Verify the memory node ID and pass --yes to permanently delete it.'
            : 'Deleting this schema also deletes all associated profiles. Verify the ID and pass --yes.',
        );
      return { command, id };
    }
    case 'profile-get':
      return {
        command,
        id: schemaId(),
        userId: userId(),
        libraryId: libraryId(opts),
        detail: opts.detail,
      };
    case 'schema-list':
      return { command, ...page() };
    case 'schema-get':
      return { command, id: schemaId() };
    case 'schema-create':
    case 'schema-update': {
      const body: JsonObject = {};
      if (opts.name !== undefined || command === 'schema-create')
        body.name = required(opts.name, '--name');
      if (opts.description !== undefined) body.description = opts.description;
      if (opts.plan !== undefined) body.plan_version = plan(opts.plan);
      if (command === 'schema-update') {
        if (!Object.keys(body).length)
          invalid('Provide --name, --description or --plan to update a schema.');
        return { command, id: schemaId(), body };
      }
      const attrs = jsonInput(required(opts.attributes, '--attributes'), '--attributes');
      if (
        !Array.isArray(attrs) ||
        !attrs.length ||
        !attrs.every((a) => isObject(a) && nonBlank(a.name) && nonBlank(a.description))
      ) {
        invalid('--attributes expects a nonempty JSON array of objects with name and description.');
      }
      return { command, body: { ...body, attributes: attrs } };
    }
    default:
      invalid('Unknown memory command.');
  }
}
