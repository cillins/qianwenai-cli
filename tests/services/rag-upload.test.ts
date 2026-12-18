import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RagApi } from '../../src/services/rag-api.js';
import { uploadRagFiles } from '../../src/services/rag-upload.js';
import { CliError } from '../../src/utils/errors.js';
import { EXIT_CODES } from '../../src/utils/exit-codes.js';

const connector = '/api/v1/connector/dash/';
const param = {
  method: 'PUT',
  url: 'https://bucket.oss-cn-beijing.aliyuncs.com/data?Signature=secret%2Bvalue',
  headers: { 'x-bailian-extra': 'secret-header', 'Content-Type': 'application/pdf' },
};
const lease = { type: 'OSS.PreSignedUrl', leaseId: 'secret-lease', param };
const bytes = Buffer.from([0, 255, 128, 1]);
const put = vi.fn<typeof fetch>();
const request = vi.fn<RagApi>();
let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'qianwenai-rag-'));
  path = join(dir, '手册 #1.pdf');
  writeFileSync(path, bytes);
  vi.stubGlobal(
    'fetch',
    put.mockReset().mockImplementation(async () => new Response(null)),
  );
  request.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

function registerFile() {
  return request
    .mockResolvedValueOnce({ categoryList: [] })
    .mockResolvedValueOnce(lease)
    .mockResolvedValueOnce({ fileId: 'file_1' });
}

describe('uploadRagFiles', () => {
  it('uploads raw bytes with only lease headers and polls for parsing before returning IDs', async () => {
    vi.useFakeTimers();
    request
      .mockResolvedValueOnce({
        categoryList: [
          { categoryId: 'other', isDefault: false },
          { categoryId: 'cate_1', isDefault: true },
        ],
      })
      .mockResolvedValueOnce(lease)
      .mockResolvedValueOnce({ fileId: 'file_1' })
      .mockResolvedValueOnce({ status: 'INIT' })
      .mockResolvedValueOnce({ status: 'IN_PARSE_QUEUE' })
      .mockResolvedValueOnce({ status: 'PARSING' })
      .mockResolvedValueOnce({ status: 'PARSE_SUCCESS' });
    const pending = uploadRagFiles([pathToFileURL(path).href], request);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual(['file_1']);
    const destination = { category: 'cate_1', categoryType: 'UNSTRUCTURED' };
    expect(request.mock.calls).toEqual([
      [connector + 'listCategory', { type: 'UNSTRUCTURED' }],
      [
        connector + 'applyFileUploadLease',
        {
          ...destination,
          fileName: '手册 #1.pdf',
          sizeBytes: '4',
          contentMd5: '07c9943760f82725398c2a77dd39b92f',
        },
      ],
      [connector + 'addFile', { ...destination, leaseId: lease.leaseId, parser: 'AUTO_SELECT' }],
      ...Array(4).fill([connector + 'describeFile', { fileId: 'file_1' }]),
    ]);
    expect(put).toHaveBeenCalledTimes(1);
    const [url, options] = put.mock.calls[0];
    expect(url).toBe(param.url);
    expect(options).toMatchObject({ method: 'PUT', redirect: 'error', credentials: 'omit' });
    expect(options?.headers).toEqual(param.headers);
    expect(Buffer.from(await new Response(options?.body).arrayBuffer())).toEqual(bytes);
  });

  it('keeps file order and uses the default category when no default is listed', async () => {
    const second = join(dir, 'a.md');
    writeFileSync(second, '文本');
    registerFile()
      .mockResolvedValueOnce({ status: 'PARSE_SUCCESS' })
      .mockResolvedValueOnce({ ...lease, leaseId: 'secret-lease-2' })
      .mockResolvedValueOnce({ fileId: 'file_2' })
      .mockResolvedValueOnce({ status: 'PARSE_SUCCESS' });
    await expect(uploadRagFiles([path, relative(process.cwd(), second)], request)).resolves.toEqual(
      ['file_1', 'file_2'],
    );
    expect(request).toHaveBeenCalledWith(
      connector + 'applyFileUploadLease',
      expect.objectContaining({
        fileName: 'a.md',
        sizeBytes: '6',
        category: 'default',
      }),
    );
    expect(request).toHaveBeenCalledWith(
      connector + 'addFile',
      expect.objectContaining({
        leaseId: 'secret-lease-2',
        category: 'default',
      }),
    );
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('validates the whole batch before sending any requests', async () => {
    const empty = join(dir, 'empty.txt');
    writeFileSync(empty, '');
    for (const invalid of [
      ' ',
      dir,
      empty,
      join(dir, 'missing.pdf'),
      'https://example.com/a?secret',
      'oss://bucket/key',
      'file://remote/secret',
      'file:///%ZZ',
      '\u0000',
    ]) {
      await expect(uploadRagFiles([path, invalid], request)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringMatching(/^File 2 .*local file\.$/),
      });
    }
    await expect(uploadRagFiles([], request)).resolves.toEqual([]);
    expect(request).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it.each([
    { url: 'http://bucket.oss-cn-beijing.aliyuncs.com/key?secret' },
    { url: 'https://oss-cn-beijing.aliyuncs.com.example.org/key?secret' },
    { url: 'https://ecs.aliyuncs.com/key?secret' },
    { url: 'https://user:secret@bucket.oss-cn-beijing.aliyuncs.com/key?secret' },
    { url: 'https://bucket.oss-cn-beijing.aliyuncs.com/unsigned' },
    { method: 'POST' },
    { headers: { Authorization: 'Bearer secret' } },
    { headers: { Cookie: 'secret' } },
    { headers: { Host: 'example.org' } },
    { headers: { 'Content-Type': null } },
  ])('rejects unsafe lease parameters before PUT (%#)', async (invalid) => {
    request
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ...lease, param: { ...param, ...invalid } });
    await expect(uploadRagFiles([path], request)).rejects.toThrow('Invalid OSS upload parameters.');
    expect(request).toHaveBeenCalledTimes(2);
    expect(put).not.toHaveBeenCalled();
  });

  it('never echoes signed URLs or OSS error bodies and stops before registration', async () => {
    put
      .mockRejectedValueOnce(new Error(param.url))
      .mockResolvedValueOnce(new Response('secret-response', { status: 403 }));
    for (const reason of ['Could not upload', 'HTTP 403']) {
      request.mockResolvedValueOnce({}).mockResolvedValueOnce(lease);
      const result = await uploadRagFiles([path], request).catch((error: CliError) => error);
      expect(result).toMatchObject({
        code: 'RAG_UPLOAD_FAILED',
        message: expect.stringContaining(reason),
      });
      expect(JSON.stringify(result)).not.toContain('secret');
    }
    expect(request).toHaveBeenCalledTimes(4);
  });

  it('redacts the lease ID when addFile rejects registration', async () => {
    request
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(lease)
      .mockRejectedValueOnce(
        new CliError({
          code: 'InvalidParameter',
          exitCode: EXIT_CODES.GENERAL_ERROR,
          message: `Lease ${lease.leaseId} expired (request_id req_1)`,
        }),
      );
    await expect(uploadRagFiles([path], request)).rejects.toMatchObject({
      code: 'InvalidParameter',
      message: 'File 1: Lease [REDACTED] expired (request_id req_1)',
    });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('stops on a missing lease ID, file ID, or parse status', async () => {
    request.mockResolvedValueOnce({}).mockResolvedValueOnce({ param, request_id: 'req_1' });
    await expect(uploadRagFiles([path], request)).rejects.toThrow(
      'Missing upload lease ID. (request_id req_1)',
    );
    expect(put).not.toHaveBeenCalled();
    request.mockResolvedValueOnce({}).mockResolvedValueOnce(lease).mockResolvedValueOnce({});
    await expect(uploadRagFiles([path], request)).rejects.toThrow('Missing registered file ID.');
    registerFile().mockResolvedValueOnce({});
    await expect(uploadRagFiles([path], request)).rejects.toThrow(
      /Unexpected file parsing status.*file_1/,
    );
  });

  it.each(['FAIL', 'PARSE_FAILED', 'FAILED'])(
    'reports registered IDs if parsing returns %s',
    async (status) => {
      registerFile().mockResolvedValueOnce({ status });
      await expect(uploadRagFiles([path], request)).rejects.toMatchObject({
        code: 'RAG_PARSE_FAILED',
        message: expect.stringContaining('file_1'),
      });
      expect(request).toHaveBeenCalledTimes(4);
    },
  );

  it('times out without silently discarding the registered ID', async () => {
    vi.useFakeTimers();
    registerFile().mockResolvedValue({ status: 'PARSING' });
    const failure = expect(uploadRagFiles([path], request)).rejects.toMatchObject({
      code: 'RAG_PARSE_TIMEOUT',
      exitCode: EXIT_CODES.TASK_NOT_COMPLETED,
      message: expect.stringContaining('file_1'),
    });
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
    await vi.runAllTimersAsync();
    await failure;
  });

  it('preserves the connector error and preceding IDs if a later upload fails', async () => {
    registerFile()
      .mockResolvedValueOnce({ status: 'PARSE_SUCCESS' })
      .mockRejectedValueOnce(
        new CliError({
          code: 'RateLimited',
          exitCode: EXIT_CODES.RATE_LIMITED,
          message: 'Too many uploads.',
        }),
      );
    await expect(uploadRagFiles([path, path], request)).rejects.toMatchObject({
      code: 'RateLimited',
      exitCode: EXIT_CODES.RATE_LIMITED,
      message: expect.stringMatching(/File 2: Too many uploads.*file_1/),
    });
    expect(put).toHaveBeenCalledTimes(1);
  });
});
