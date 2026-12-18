import { stripVTControlCharacters } from 'node:util';
import { DashScopeTransport, type TransportRequest } from '../api/providers/dashscope/transport.js';
import { getConfigValueWithSource } from '../config/manager.js';
import { site, sourceUserAgent } from '../site.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { InvocationCredentialResolver } from './invocation-credential-resolver.js';

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function withRequestId(message: string, payload: unknown): string {
  const id = isObject(payload) ? (payload.request_id ?? payload.requestId) : undefined;
  return typeof id === 'string' ? message + ' (request_id ' + id + ')' : message;
}

// Both agent services use workspace credentials. Never follow redirects with a key.
export async function withAgentTransport<T>(
  commandType: string,
  apiKey: string | undefined,
  run: (transport: DashScopeTransport) => Promise<T>,
  baseUrl: string = site.agentInfraEndpoint,
): Promise<T> {
  const { token } = new InvocationCredentialResolver({
    readEnv: (name) => process.env[name],
    readConfig: (key) => {
      const entry = getConfigValueWithSource(key);
      return entry.source === 'global' ? entry.value : undefined;
    },
  }).resolve(apiKey);
  const transport = new DashScopeTransport({
    fetchImpl: (url, init) => fetch(url, { ...init, redirect: 'error' }),
    baseUrl,
    token,
    channel: site.sourceChannel,
    commandType,
    userAgent: sourceUserAgent(),
    mapHttpError: ({ code, message }, status, payload) =>
      new CliError({
        code,
        message: withRequestId(message, payload),
        exitCode:
          status === 401
            ? EXIT_CODES.AUTH_FAILURE
            : status === 429
              ? EXIT_CODES.RATE_LIMITED
              : EXIT_CODES.GENERAL_ERROR,
      }),
  });

  try {
    return await run(transport);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    // The service might echo a rejected key in its error message.
    const safe = (text: string) => stripVTControlCharacters(text.replaceAll(token, '[REDACTED]'));
    throw new CliError({
      code: safe(error.code),
      message: safe(error.message),
      exitCode: error.exitCode,
      hint: error.hint && safe(error.hint),
    });
  }
}

type Service = 'MEMORY' | 'RAG';

// A gateway can return an application error with HTTP 200.
export function checkResult(value: JsonObject, service: Service): void {
  const error = isObject(value.error) ? value.error : undefined;
  const code = error?.code ?? value.code;
  if (
    error ||
    value.success === false ||
    value.status === 'ERROR' ||
    value.status === 'FAILED' ||
    Number(value.status) >= 400 ||
    Number(value.status_code) >= 400 ||
    (code != null && !['200', 'Success', 'SUCCESS', '0'].includes(String(code)))
  ) {
    const detail = error?.message ?? value.message;
    throw new CliError({
      code: typeof code === 'string' && code !== '200' ? code : service + '_API_ERROR',
      message: withRequestId(
        typeof detail === 'string' ? detail : service + ' request failed.',
        value,
      ),
      exitCode: EXIT_CODES.GENERAL_ERROR,
    });
  }
}

export async function requestAgentJson(
  transport: DashScopeTransport,
  req: TransportRequest,
  service: Service,
): Promise<JsonObject> {
  const response = await transport.requestRaw({ ...req, stream: true });
  const raw = await response.text();
  if (!raw.trim() && (req.method === 'PATCH' || req.method === 'DELETE')) {
    return { success: true };
  }
  let result: unknown;
  try {
    result = JSON.parse(raw);
  } catch {
    // Do not include the response body in diagnostics.
  }
  if (!isObject(result)) {
    throw new CliError({
      code: service + '_RESPONSE_ERROR',
      message: 'Invalid JSON response from the ' + service + ' service.',
      exitCode: EXIT_CODES.GENERAL_ERROR,
    });
  }
  checkResult(result, service);
  return result;
}
