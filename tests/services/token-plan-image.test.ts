import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createImageAssetPolicy } from '../../src/services/image-asset-policy.js';
import { OssUploader } from '../../src/services/oss-uploader.js';
import { tokenPlanImageDataUrl } from '../../src/services/token-plan-image.js';

const imagePolicy = { allowBase64: false, allowTempUpload: true, allowImageDataUrl: true };
const context = { model: 'qwen-image-3.0-pro', site: 'qianwen', account: 'test' };
const token = 'sk-sp-offline-test';
const network = vi.fn();
let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'inline-image-'));
  file = join(dir, 'source.png');
  network.mockReset();
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
  expect(network).not.toHaveBeenCalled();
});

describe('Token Plan local image input', () => {
  it.each([
    ['jpeg', 'ffd8ffe0'],
    ['png', '89504e470d0a1a0a'],
    ['webp', '524946460000000057454250'],
    ['bmp', '424d30000000'],
    ['gif', '474946383961'],
    ['tiff', '49492a00'],
    ['tiff', '4d4d002a'],
    ['heic', '000000186674797068656963'],
    ['heif', '00000018667479706d696631'],
  ])('uses the %s signature, not the filename, and skips OSS headers', async (format, hex) => {
    const bytes = Buffer.from(hex, 'hex');
    writeFileSync(file, bytes);
    const assets = createImageAssetPolicy(token, 'video');
    await expect(
      assets.resolve(file, { ...context, model: 'happywan' }, imagePolicy),
    ).resolves.toEqual({
      delivery: 'base64',
      url: `data:image/${format};base64,${bytes.toString('base64')}`,
    });
  });

  it.each([
    ['image', 'qwen-image-3.5', 10],
    ['image', 'qwen-image-3.0-pro', 10],
    ['image', 'qwen-image-2.0-pro', 10],
    ['video', 'happywan', 30],
    ['video', 'wan3.0-video', 20],
    ['chat', 'qwen3.8-flash', 37.5],
  ] as const)('rejects %s %s over the applicable limit before encoding', async (use, model, mb) => {
    writeFileSync(file, Buffer.from('ffd8ffe0', 'hex'));
    truncateSync(file, mb * 1024 * 1024 + 1);
    await expect(
      createImageAssetPolicy(token, use).resolve(file, { ...context, model }, imagePolicy),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE', exitCode: 4 });
  });

  it.each(['', 'renamed text file', 'data:image/png;base64,not-an-image'])(
    'rejects invalid file contents %j',
    async (text) => {
      writeFileSync(file, text);
      await expect(
        createImageAssetPolicy(token, 'image').resolve(file, context, imagePolicy),
      ).rejects.toMatchObject({ code: 'INVALID_ASSET_INPUT' });
    },
  );

  it('accepts GIF and rejects HEIC edits for supported Qwen Image models', async () => {
    writeFileSync(file, 'GIF89a');
    expect(tokenPlanImageDataUrl('image', 'qwen-image-2.0', file)).toMatch(
      /^data:image\/gif;base64,/,
    );
    writeFileSync(file, Buffer.from('000000186674797068656963', 'hex'));
    await expect(
      createImageAssetPolicy(token, 'image').resolve(file, context, imagePolicy),
    ).rejects.toMatchObject({ code: 'INVALID_ASSET_INPUT' });
  });

  it.each(['wan2.7-image', 'wan2.7-image-pro', 'qwen-image-2.1-turbo', 'unlisted'])(
    'rejects local editing with %s without a Token Plan upload rule',
    async (model) => {
      writeFileSync(file, Buffer.from('89504e470d0a1a0a', 'hex'));
      const assets = createImageAssetPolicy(token, 'image');
      await expect(assets.resolve(file, { ...context, model }, imagePolicy)).rejects.toMatchObject({
        code: 'LOCAL_UPLOAD_UNSUPPORTED',
      });
    },
  );

  it('preserves a signed public URL and the existing oss:// resolve header', async () => {
    const assets = createImageAssetPolicy(token, 'image');
    const url = 'https://example.test/diagram.png?sig=x%2Fy';
    await expect(assets.resolve(url, context, imagePolicy)).resolves.toEqual({
      delivery: 'public-url',
      url,
    });
    await expect(assets.resolve('oss://tmp/diagram.png', context, imagePolicy)).resolves.toEqual({
      delivery: 'public-url',
      url: 'oss://tmp/diagram.png',
      extraHeaders: { 'X-DashScope-OssResourceResolve': 'enable' },
    });
  });

  it('never enables local video delivery or OSS policy requests with a plan key', async () => {
    writeFileSync(file, 'GIF89a');
    await expect(
      createImageAssetPolicy(token, 'chat').resolve(
        file,
        { ...context, model: 'qwen3.8-max' },
        { allowBase64: false, allowTempUpload: true },
      ),
    ).rejects.toMatchObject({ code: 'LOCAL_UPLOAD_UNSUPPORTED' });
    await expect(
      new OssUploader().upload(file, { model: context.model, apiKey: token }),
    ).rejects.toMatchObject({ code: 'LOCAL_UPLOAD_UNSUPPORTED' });
  });
});
