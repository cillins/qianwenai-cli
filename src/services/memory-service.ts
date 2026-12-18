import type { DashScopeTransport, TransportRequest } from '../api/providers/dashscope/transport.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import {
  isObject,
  requestAgentJson,
  withAgentTransport,
  withRequestId,
  type JsonObject,
} from './agent-infra.js';
import { AsyncWaiter } from './async-waiter.js';

type Page = { page?: number; pageSize?: number };
type Owner = { userId: string; libraryId?: string };
export type MemoryRequest =
  | { command: 'add' | 'search' | 'schema-create'; body: JsonObject }
  | { command: 'add-async'; body: JsonObject; wait: boolean }
  | { command: 'event'; id: string; wait: boolean }
  | ({ command: 'list'; projectId?: string } & Owner & Page)
  | ({ command: 'schema-list' } & Page)
  | ({ command: 'profile-get'; id: string; detail?: boolean } & Owner)
  | { command: 'update' | 'schema-update'; id: string; body: JsonObject }
  | { command: 'delete' | 'schema-delete' | 'schema-get'; id: string };

const base = '/api/v2/apps/memory';
const nodes = base + '/memory_nodes';
const schemas = base + '/profile_schemas';

function segment(id: string): string {
  // URL resolves dot segments even after percent-encoding.
  if (!id.trim() || id === '.' || id === '..') {
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: 'Invalid memory resource ID.',
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    });
  }
  return encodeURIComponent(id);
}

function ownerQuery({ userId, libraryId }: Owner): URLSearchParams {
  const query = new URLSearchParams({ user_id: userId });
  if (libraryId !== undefined) query.set('memory_library_id', libraryId);
  return query;
}

function route(request: MemoryRequest): TransportRequest {
  switch (request.command) {
    case 'add':
    case 'add-async':
      return { method: 'POST', path: base + '/' + request.command, body: request.body };
    case 'event':
      return { method: 'GET', path: base + '/events/' + segment(request.id) };
    case 'search':
      return { method: 'POST', path: nodes + '/search', body: request.body };
    case 'schema-list':
    case 'list': {
      const query = request.command === 'list' ? ownerQuery(request) : new URLSearchParams();
      if (request.command === 'list' && request.projectId !== undefined)
        query.set('project_id', request.projectId);
      if (request.page !== undefined) query.set('page_num', String(request.page));
      if (request.pageSize !== undefined) query.set('page_size', String(request.pageSize));
      const path = request.command === 'list' ? nodes : schemas;
      return { method: 'GET', path: query.size ? path + '?' + query : path };
    }
    case 'update':
    case 'schema-update':
      return {
        method: 'PATCH',
        path: (request.command === 'update' ? nodes : schemas) + '/' + segment(request.id),
        body: request.body,
      };
    case 'delete':
    case 'schema-delete':
      return {
        method: 'DELETE',
        path: (request.command === 'delete' ? nodes : schemas) + '/' + segment(request.id),
      };
    case 'schema-create':
      return { method: 'POST', path: schemas, body: request.body };
    case 'schema-get':
      return { method: 'GET', path: schemas + '/' + segment(request.id) };
    case 'profile-get': {
      const query = ownerQuery(request);
      if (request.detail) query.set('need_detail', 'true');
      return {
        method: 'GET',
        path: schemas + '/' + segment(request.id) + '/user_profile?' + query,
      };
    }
  }
}

function invalidResponse(message: string, data: JsonObject): never {
  throw new CliError({
    code: 'MEMORY_RESPONSE_ERROR',
    message: withRequestId(message, data),
    exitCode: EXIT_CODES.GENERAL_ERROR,
  });
}

const activeStates = new Set(['PENDING', 'RUNNING']);
const knownStates = new Set([...activeStates, 'SUCCEEDED', 'FAILED', 'UNRECORDED']);

function eventStates(data: JsonObject, id: string): string[] {
  if (!Array.isArray(data.events) || !data.events.length) {
    invalidResponse('Missing memory event results.', data);
  }
  return data.events.map((event) => {
    if (
      !isObject(event) ||
      (event.event_id != null && event.event_id !== id) ||
      typeof event.status !== 'string' ||
      !knownStates.has(event.status)
    ) {
      invalidResponse('Unexpected memory event ID or status.', data);
    }
    return event.status;
  });
}

async function readEvent(transport: DashScopeTransport, id: string, wait: boolean) {
  const req = route({ command: 'event', id, wait });
  const read = () => requestAgentJson(transport, req, 'MEMORY');
  if (!wait) {
    const result = await read();
    eventStates(result, id);
    return result;
  }
  const waiter = new AsyncWaiter({
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });
  try {
    const { completed, value } = await waiter.wait(
      async () => {
        const value = await read();
        // Profile extraction and fact extraction may finish at different times.
        const states = eventStates(value, id);
        const failure = states.find((state) => state === 'FAILED' || state === 'UNRECORDED');
        if (failure) {
          throw new CliError({
            code: 'MEMORY_EVENT_' + failure,
            message: withRequestId('Memory task status: ' + failure + '.', value),
            exitCode: EXIT_CODES.GENERAL_ERROR,
          });
        }
        const pending = states.some((state) => activeStates.has(state));
        return { status: pending ? 'pending' : 'terminal', value };
      },
      { timeoutMs: 300_000, pollIntervalMs: 2000 },
    );
    if (!completed)
      throw new CliError({
        code: 'MEMORY_WAIT_TIMEOUT',
        message: 'Stopped waiting after 5 minutes.',
        exitCode: EXIT_CODES.TASK_NOT_COMPLETED,
      });
    return value;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    throw new CliError({
      code: error.code,
      message: error.message + ' Check memory event --event-id ' + id + ' before submitting again.',
      exitCode: error.exitCode,
    });
  }
}

export async function runMemory(request: MemoryRequest, apiKey?: string): Promise<JsonObject> {
  return withAgentTransport('memory-' + request.command, apiKey, async (transport) => {
    if (request.command === 'event') return readEvent(transport, request.id, request.wait);
    const data = await requestAgentJson(transport, route(request), 'MEMORY');
    switch (request.command) {
      case 'add-async': {
        const id = data.event_id;
        if (typeof id !== 'string' || !id.trim() || id === '.' || id === '..')
          invalidResponse('Missing or invalid memory event ID.', data);
        if (!request.wait) return data;
        const result = await readEvent(transport, id, true);
        return { ...result, event_id: id, submit_request_id: data.request_id };
      }
      case 'add':
      case 'search':
      case 'list':
        if (!Array.isArray(data.memory_nodes) || !data.memory_nodes.every(isObject))
          invalidResponse('Missing or invalid memory_nodes.', data);
        if (request.command === 'search' && typeof request.body.min_score === 'number') {
          // Lite accepts min_score but returns candidates below the requested threshold.
          const version = data.plan_version ?? request.body.plan_version;
          const lite =
            typeof version === 'string'
              ? version.toLowerCase() === 'lite'
              : request.body.enable_rerank === false;
          if (lite) {
            const minimum = request.body.min_score;
            data.memory_nodes = data.memory_nodes.filter((node) => {
              if (typeof node.score !== 'number')
                invalidResponse('Missing memory search score.', data);
              return node.score >= minimum;
            });
          }
        }
        break;
      case 'schema-create':
        if (typeof data.profile_schema_id !== 'string' || !data.profile_schema_id.trim())
          invalidResponse('Missing profile schema ID.', data);
        break;
      case 'profile-get':
        if (
          !isObject(data.profile) ||
          !Array.isArray(data.profile.attributes) ||
          !data.profile.attributes.every(isObject)
        )
          invalidResponse('Missing or invalid profile attributes.', data);
        break;
    }
    return data;
  });
}
