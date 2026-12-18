import { createHash } from 'node:crypto';
import { accessSync, constants, openAsBlob, statSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { AsyncWaiter } from './async-waiter.js';
import { isRagObject, ragError, withRequestId, type RagApi } from './rag-api.js';

const CONNECTOR = '/api/v1/connector/dash/';
const CATEGORY_TYPE = 'UNSTRUCTURED';
const PARSE_TIMEOUT_MS = 10 * 60_000;

function localPath(input: string, index: number): string {
  const invalid = new CliError({
    code: 'INVALID_ARGUMENT',
    message: `File ${index + 1} must be a readable, non-empty local file.`,
    exitCode: EXIT_CODES.INVALID_ARGUMENT,
  });
  let path = input;
  try {
    if (/^file:\/\//i.test(input)) {
      const url = new URL(input);
      if (url.hostname || url.search || url.hash) throw invalid;
      path = fileURLToPath(url);
    } else if (/^[a-z][\w+.-]*:/i.test(input) && !/^[a-z]:[/\\]/i.test(input)) {
      throw invalid;
    }
    if (!path.trim() || /^[/\\]{2}/.test(path)) throw invalid;
    const info = statSync(path);
    if (!info.isFile() || !info.size) throw invalid;
    accessSync(path, constants.R_OK);
    return path;
  } catch {
    // A rejected URL may contain a signature. Identify the input by position.
    throw invalid;
  }
}

function isOssUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.hash &&
    /(?:^|\.)oss(?:-[a-z0-9-]+)?\.aliyuncs\.com(?:\.cn)?$/.test(url.hostname) &&
    url.pathname.length > 1 &&
    Boolean(url.search)
  );
}

function isLeaseHeaders(value: unknown): value is Record<string, string> {
  return (
    isRagObject(value) &&
    Object.entries(value).every(
      ([key, header]) =>
        /^(?:content-(?:type|md5|length)|x-bailian-extra|x-oss-[\w-]+)$/i.test(key) &&
        typeof header === 'string',
    )
  );
}

async function putFile(param: unknown, file: Blob): Promise<void> {
  if (
    !isRagObject(param) ||
    param.method !== 'PUT' ||
    !isOssUrl(param.url) ||
    !isLeaseHeaders(param.headers)
  ) {
    throw ragError('Invalid OSS upload parameters.');
  }
  // Keep the signed URL and raw bytes out of the authenticated API transport
  // and its diagnostics. OSS errors may repeat the signed URL or headers.
  let response: Response;
  try {
    response = await fetch(param.url, {
      method: 'PUT',
      headers: param.headers,
      body: file,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10 * 60_000),
    });
    await response.body?.cancel();
  } catch {
    throw new CliError({
      code: 'RAG_UPLOAD_FAILED',
      message: 'Could not upload the file to OSS.',
      exitCode: EXIT_CODES.NETWORK_ERROR,
    });
  }
  if (!response.ok) {
    throw ragError(`OSS upload failed (HTTP ${response.status}).`, 'RAG_UPLOAD_FAILED');
  }
}

async function register(path: string, category: string, request: RagApi): Promise<string> {
  // Use a file-backed Blob for both passes so memory stays bounded for large files.
  const file = await openAsBlob(path);
  const hash = createHash('md5');
  for await (const chunk of file.stream()) hash.update(chunk);
  const lease = await request(CONNECTOR + 'applyFileUploadLease', {
    category,
    categoryType: CATEGORY_TYPE,
    fileName: basename(path),
    sizeBytes: String(file.size),
    contentMd5: hash.digest('hex'),
  });
  const { leaseId } = lease;
  if (typeof leaseId !== 'string' || !leaseId.trim()) {
    throw ragError(withRequestId('Missing upload lease ID.', lease));
  }
  await putFile(lease.param, file);
  try {
    const data = await request(CONNECTOR + 'addFile', {
      leaseId,
      category,
      categoryType: CATEGORY_TYPE,
      parser: 'AUTO_SELECT',
    });
    if (typeof data.fileId !== 'string' || !data.fileId.trim()) {
      throw ragError(withRequestId('Missing registered file ID.', data));
    }
    return data.fileId;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    // The connector can quote an invalid lease ID in a registration error.
    throw new CliError({
      code: error.code.replaceAll(leaseId, '[REDACTED]'),
      message: error.message.replaceAll(leaseId, '[REDACTED]'),
      exitCode: error.exitCode,
    });
  }
}

async function waitForParse(fileId: string, request: RagApi): Promise<void> {
  const waiter = new AsyncWaiter({
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });
  const result = await waiter.wait(
    async () => {
      const data = await request(CONNECTOR + 'describeFile', { fileId });
      const { status } = data;
      if (status === 'PARSE_SUCCESS') return { status: 'terminal', value: status };
      if (status === 'INIT' || status === 'IN_PARSE_QUEUE' || status === 'PARSING') {
        return { status: 'pending', value: status };
      }
      if (status === 'FAIL' || status === 'PARSE_FAILED' || status === 'FAILED') {
        throw ragError(withRequestId(`File parsing failed (${status}).`, data), 'RAG_PARSE_FAILED');
      }
      throw ragError(withRequestId('Unexpected file parsing status.', data));
    },
    { timeoutMs: PARSE_TIMEOUT_MS, pollIntervalMs: 2_000 },
  );
  if (!result.completed) {
    throw new CliError({
      code: 'RAG_PARSE_TIMEOUT',
      message: 'Timed out waiting for file parsing.',
      exitCode: EXIT_CODES.TASK_NOT_COMPLETED,
    });
  }
}

export async function uploadRagFiles(files: string[], request: RagApi): Promise<string[]> {
  const paths = files.map(localPath);
  if (!paths.length) return [];
  const { categoryList } = await request(CONNECTOR + 'listCategory', { type: CATEGORY_TYPE });
  const selected = Array.isArray(categoryList)
    ? categoryList.find((row) => isRagObject(row) && row.isDefault === true)
    : undefined;
  const category =
    typeof selected?.categoryId === 'string' && selected.categoryId.trim()
      ? selected.categoryId
      : 'default';
  const registered: string[] = [];
  for (const [index, path] of paths.entries()) {
    try {
      const fileId = await register(path, category, request);
      registered.push(fileId);
      await waitForParse(fileId, request);
    } catch (error) {
      const failure =
        error instanceof CliError ? error : ragError('File upload failed.', 'RAG_UPLOAD_FAILED');
      const partial = registered.length ? ` Registered file IDs: ${registered.join(', ')}.` : '';
      throw new CliError({
        code: failure.code,
        exitCode: failure.exitCode,
        message: `File ${index + 1}: ${failure.message}${partial}`,
      });
    }
  }
  return registered;
}
