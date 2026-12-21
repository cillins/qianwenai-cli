import type { DashScopeTransport, TransportRequest } from '../api/providers/dashscope/transport.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import {
  checkResult,
  isObject as isRagObject,
  requestAgentJson,
  withRequestId,
  type JsonObject,
} from './agent-infra.js';
export { isObject as isRagObject, withRequestId, type JsonObject } from './agent-infra.js';

export type RagApi = (
  path: string,
  body: JsonObject,
  method?: 'GET' | 'POST',
) => Promise<JsonObject>;

export function ragError(message: string, code = 'RAG_RESPONSE_ERROR'): CliError {
  return new CliError({
    code,
    message,
    exitCode: EXIT_CODES.GENERAL_ERROR,
  });
}

export function requestJson(transport: DashScopeTransport, req: TransportRequest) {
  return requestAgentJson(transport, req, 'RAG');
}

// Keep the CLI's flat rows/nodes format for list and retrieve. Search exposes the
// published service response, including its pagination and request metadata.
export function unpack(result: JsonObject): JsonObject {
  if (!isRagObject(result.data)) return result;
  const id = result.request_id ?? result.requestId;
  return { ...result.data, ...(id ? { request_id: id } : {}) };
}

// Only the service layer supplies paths. User-provided IDs go into encoded
// query parameters or JSON, never into the URL path.
export function createRagApi(transport: DashScopeTransport): RagApi {
  return async (path, fields, method = 'POST') => {
    const query = new URLSearchParams();
    if (method === 'GET') {
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) query.set(key, String(value));
      }
    }
    const result = await requestJson(transport, {
      path: query.size ? path + '?' + query : path,
      method,
      body: method === 'GET' ? undefined : fields,
    });
    const data = unpack(result);
    // These writes have no entity to validate. Require a positive receipt from
    // the envelope and reject contradictory failures inside data as well.
    const chunkWrite = /\/chunk\/(create|update|delete)$/.test(path);
    if (chunkWrite || path.endsWith('/delete')) {
      if (data !== result) checkResult(data, 'RAG');
      if (
        (result.success !== true && result.code !== 'Success') ||
        (result.data != null && !isRagObject(result.data))
      ) {
        const target = chunkWrite ? 'rag chunk list' : 'rag list';
        throw ragError(
          withRequestId('Missing write receipt. Check ' + target + ' before retrying.', result),
        );
      }
    } else if (data !== result && (data.success === false || data.error)) {
      checkResult(data, 'RAG');
    }
    return data;
  };
}
