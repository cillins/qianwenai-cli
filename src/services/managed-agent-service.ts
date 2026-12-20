import type { ManagedRequest } from '../commands/agent/request.js';
import { site } from '../site.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { isObject, withAgentTransport, withRequestId, type JsonObject } from './agent-infra.js';
import { saveDownload, streamEvents, uploadForm } from './managed-io.js';

function failure(message: string, code = 'AGENT_RESPONSE_ERROR'): never {
  throw new CliError({ code, message, exitCode: EXIT_CODES.GENERAL_ERROR });
}

async function readResult(response: Response, op: string): Promise<JsonObject> {
  if (response.status === 204) return { success: true };
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    failure('Invalid JSON response from Managed Agents.');
  }
  if (!isObject(data)) failure('Expected an object from Managed Agents.');
  // A deployment run can have its own error even when reading the record succeeded.
  if (
    data.type === 'error' ||
    (data.code != null && data.message != null) ||
    (isObject(data.error) && !data.id && data.type !== 'deployment_run')
  ) {
    const e = isObject(data.error) ? data.error : data;
    const code = typeof e.code === 'string' ? e.code : 'AGENT_API_ERROR';
    const msg = typeof e.message === 'string' ? e.message : 'Managed Agent request failed.';
    failure(withRequestId(msg, data), code);
  }
  if (
    op.endsWith(' list') ||
    op.endsWith(' versions') ||
    op.endsWith(' events') ||
    op.endsWith(' runs')
  ) {
    if (!Array.isArray(data.data))
      failure(withRequestId('Expected a Managed Agent list response.', data));
  }
  return data;
}

async function downloadSkill(data: JsonObject, output: string) {
  let url: URL;
  try {
    url = new URL(String(data.file_url));
  } catch {
    failure('Missing or invalid skill download URL.');
  }
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    !/^([a-z0-9-]+\.)?oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname)
  )
    failure('Unexpected skill download host.');
  // Never forward API credentials to storage or include the signed URL in diagnostics.
  let response: Response;
  try {
    response = await fetch(url.href, { redirect: 'error', signal: AbortSignal.timeout(120000) });
  } catch {
    failure('Could not fetch the skill ZIP.');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    failure('Skill download failed (HTTP ' + response.status + ').');
  }
  return saveDownload(response, output);
}

function maskFields(obj: unknown): void {
  if (Array.isArray(obj)) {
    for (const item of obj) maskFields(item);
    return;
  }
  if (!isObject(obj)) return;
  for (const [key, value] of Object.entries(obj)) {
    if (
      [
        'signing_secret',
        'secret_value',
        'access_token',
        'refresh_token',
        'client_secret',
        'environment_variables',
        'headers',
        'authorization',
        'api_key',
      ].includes(key.toLowerCase()) &&
      value != null
    )
      obj[key] = '[REDACTED]';
    else maskFields(value);
  }
}

export async function runManagedAgent(
  request: ManagedRequest,
  apiKey: string | undefined,
  emit: (event: JsonObject) => void,
): Promise<JsonObject | undefined> {
  const { op, path, body, output } = request;
  const stream = op.name === 'agent session stream';
  const sensitive =
    op.name.startsWith('agent credential ') || !!body?.environment_variables || !!body?.mcp_configs;
  return withAgentTransport(
    op.name.replaceAll(' ', '-'),
    apiKey,
    async (transport) => {
      try {
        const response = await transport.requestRaw({
          method: op.method,
          path,
          stream: true,
          body: request.file ? await uploadForm(request.file) : body,
          headers: stream ? { Accept: 'text/event-stream' } : undefined,
        });
        if (stream) {
          await streamEvents(response, (event) => {
            maskFields(event);
            emit(event);
          });
          return;
        }
        if (op.name === 'agent file download' && output)
          return await saveDownload(response, output);
        const data = await readResult(response, op.name);
        if (op.name === 'agent skill download' && output) return await downloadSkill(data, output);
        maskFields(data);
        return data;
      } catch (e) {
        if (
          op.name === 'agent skill upload-version' &&
          e instanceof CliError &&
          e.code === '11300023'
        ) {
          throw new CliError({
            code: e.code,
            message: e.message,
            exitCode: e.exitCode,
            hint: 'Check agent skill versions. Wait for the current review to finish before uploading another version.',
          });
        }
        if (sensitive && e instanceof CliError && e.code !== 'AGENT_RESPONSE_ERROR') {
          const id = e.message.match(/\(request_id [\w-]+\)$/)?.[0];
          throw new CliError({
            code: e.code,
            message:
              'Managed Agent request failed. Sensitive details omitted.' + (id ? ' ' + id : ''),
            exitCode: e.exitCode,
          });
        }
        throw e;
      }
    },
    site.managedAgentEndpoint,
  );
}
