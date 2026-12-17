import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OssUploader } from '../../src/services/oss-uploader.js';
import { createVideoReferenceAssets } from '../../src/services/video-reference-assets.js';

const plan = 'sk-sp-offline';
const payg = 'sk-ws-offline';
const network = vi.fn();
const headers = { 'X-DashScope-OssResourceResolve': 'enable' };
let dir: string;

function file(name: string, signature: string) {
  const path = join(dir, name);
  writeFileSync(path, signature, 'latin1');
  return path;
}

function png(colorType: number) {
  const header = Buffer.from('89504e470d0a1a0a0000000d4948445200000200000002000800', 'hex');
  header[25] = colorType;
  return file('test.png', header.toString('latin1'));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'video-assets-'));
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { force: true, recursive: true });
  expect(network).not.toHaveBeenCalled();
});

describe('video reference assets', () => {
  it('refuses other model IDs before resolving any inputs', async () => {
    await expect(
      createVideoReferenceAssets(payg).resolve('other-model', [
        { type: 'reference_image', url: 'https://example.test/image.jpg' },
      ]),
    ).rejects.toMatchObject({
      code: 'INVALID_ASSET_INPUT',
      message: expect.stringContaining('happywan 和 wan3.0-video'),
    });
  });

  it('preserves signed URLs and adds a resolve header only for OSS', async () => {
    const assets = createVideoReferenceAssets(plan);
    const link = { type: 'link', url: 'https://example.test/page?sig=a%2Fb%3D' };
    const audio = { type: 'reference_audio', url: 'http://example.test/audio' };
    const video = { type: 'reference_video', url: 'oss://bucket/clip.mp4' };
    await expect(assets.resolve('wan3.0-video', [link, audio])).resolves.toEqual({
      media: [link, audio],
    });
    await expect(assets.resolve('wan3.0-video', [video, link])).resolves.toEqual({
      media: [video, link],
      extraHeaders: headers,
    });
  });

  it.each([
    ['link', './page.html'],
    ['link', 'oss://bucket/page.html'],
    ['file', 'https://'],
    ['reference_image', 'data:image/png;base64,SECRET'],
    ['reference_video', 'ftp://example.test/a?sig=SECRET'],
    ['reference_audio', 'https://name:SECRET@example.test/a'],
  ])('rejects invalid %s inputs without disclosing credentials', async (type, url) => {
    await expect(
      createVideoReferenceAssets(payg).resolve('wan3.0-video', [{ type, url }]),
    ).rejects.toMatchObject({
      code: 'INVALID_ASSET_INPUT',
      exitCode: 4,
      message: expect.not.stringContaining('SECRET'),
    });
  });

  it.each(['wan3.0-video', 'wan3.0-video-prime'])(
    'uploads local files in order for %s with the requested key, preserving remote items',
    async (model) => {
      let count = 0;
      const upload = vi
        .spyOn(OssUploader.prototype, 'upload')
        .mockImplementation(async (_path, { model }) => ({
          ossUrl: `oss://bucket/${model}/${++count}`,
          filename: 'test',
          size: 12,
        }));
      const files = [
        { type: 'reference_image', url: file('item.jpg', '\xff\xd8\xff') },
        { type: 'reference_video', url: file('clip.mp4', '\0\0\0\x18ftypisom') },
        { type: 'reference_audio', url: file('beat.wav', 'RIFF....WAVE') },
        { type: 'file', url: file('slides.pptx', 'PK\x03\x04') },
      ];
      const remote = { type: 'reference_image', url: 'https://example.test/b' };
      await expect(
        createVideoReferenceAssets(payg).resolve(model, [remote, ...files]),
      ).resolves.toEqual({
        media: [
          remote,
          ...files.map(({ type }, i) => ({ type, url: `oss://bucket/${model}/${i + 1}` })),
        ],
        extraHeaders: headers,
      });
      expect(upload.mock.calls).toEqual(files.map(({ url }) => [url, { model, apiKey: payg }]));
    },
  );

  it('allows HappyWan Prime to upload a PNG with an alpha channel under its own model ID', async () => {
    const upload = vi.spyOn(OssUploader.prototype, 'upload').mockResolvedValue({
      ossUrl: 'oss://bucket/photo.png',
      filename: 'photo.png',
      size: 26,
    });
    const url = png(6);
    await expect(
      createVideoReferenceAssets(payg).resolve('happywan-prime', [
        { type: 'reference_image', url },
      ]),
    ).resolves.toEqual({
      media: [{ type: 'reference_image', url: 'oss://bucket/photo.png' }],
      extraHeaders: headers,
    });
    expect(upload).toHaveBeenCalledWith(url, { model: 'happywan-prime', apiKey: payg });
  });

  it.each([
    ['reference_video', 'fake.mp4', 'RIFF....WAVE'],
    ['reference_audio', 'fake.mp3', 'unrelated text'],
    ['reference_image', 'fake.png', 'GIF89a'],
    ['file', 'fake.pdf', 'renamed text'],
    ['file', 'secret.env', 'private text'],
    ['file', 'empty.txt', ''],
  ])(
    'checks all files before uploading when the last %s is invalid',
    async (type, name, content) => {
      const upload = vi.spyOn(OssUploader.prototype, 'upload');
      await expect(
        createVideoReferenceAssets(payg).resolve('wan3.0-video', [
          { type: 'reference_image', url: file('a.png', '\x89PNG\r\n\x1a\n') },
          { type, url: file(name, content) },
        ]),
      ).rejects.toMatchObject({ code: 'INVALID_ASSET_INPUT' });
      expect(upload).not.toHaveBeenCalled();
    },
  );

  it('reports the batch and flag positions without disclosing the path', async () => {
    const upload = vi.spyOn(OssUploader.prototype, 'upload');
    const result = createVideoReferenceAssets(payg).resolve('happywan', [
      { type: 'reference_image', url: file('image.jpg', '\xff\xd8\xff') },
      { type: 'reference_video', url: 'https://example.test/video.mp4' },
      { type: 'reference_video', url: join(dir, 'PRIVATE-secret.mp4') },
    ]);
    await expect(result).rejects.toMatchObject({
      code: 'INVALID_ASSET_INPUT',
      message: expect.stringContaining('第 3 份素材（--ref-video 第 2 项）'),
    });
    await expect(result).rejects.toHaveProperty('message', expect.not.stringContaining('PRIVATE'));
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    [4, payg, 'wan3.0-video'],
    [6, plan, 'wan3.0-video'],
    [6, payg, 'wan3.0-video-prime'],
  ] as const)(
    'rejects local PNG color type %i only for Wan 3.0',
    async (colorType, token, model) => {
      const items = [{ type: 'first_frame', url: png(colorType) }];
      await expect(createVideoReferenceAssets(token).resolve(model, items)).rejects.toMatchObject({
        code: 'INVALID_ASSET_INPUT',
        message: expect.stringMatching(/--first-frame.*透明通道/),
      });
      await expect(createVideoReferenceAssets(plan).resolve('happywan', items)).resolves.toEqual({
        media: [{ type: 'first_frame', url: expect.stringMatching(/^data:image\/png;base64,/) }],
      });
    },
  );

  it('allows opaque PNG input on Wan 3.0', async () => {
    await expect(
      createVideoReferenceAssets(plan).resolve('wan3.0-video', [
        { type: 'reference_image', url: png(2) },
      ]),
    ).resolves.toEqual({
      media: [{ type: 'reference_image', url: expect.stringMatching(/^data:image\/png;base64,/) }],
    });
  });

  it.each([
    ['happywan', 'reference_image', 30, plan],
    ['wan3.0-video', 'last_frame', 20, payg],
    ['happywan', 'reference_audio', 15, plan],
    ['happywan', 'reference_video', 200, payg],
    ['happywan-prime', 'reference_video', 200, payg],
    ['wan3.0-video-prime', 'reference_video', 100, payg],
    ['wan3.0-video', 'reference_video', 100, payg],
    ['wan3.0-video', 'file', 100, payg],
  ] as const)(
    'rejects oversize %s %s before reading the body',
    async (model, type, limit, token) => {
      const url = file('oversize.pdf', 'x');
      truncateSync(url, limit * 1024 * 1024 + 1);
      await expect(
        createVideoReferenceAssets(token).resolve(model, [{ type, url }]),
      ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });
    },
  );

  it.each([
    ['RIFF....WAVE', 'wav'],
    ['ID3\x04', 'mpeg'],
    ['\xff\xfb\x90\x64', 'mpeg'],
  ])('inlines HappyWan images and audio by signature, including %j', async (signature, format) => {
    const image = file('pic', 'GIF89a');
    const audio = file('sound', signature);
    await expect(
      createVideoReferenceAssets(plan).resolve('happywan', [
        { type: 'reference_image', url: image },
        { type: 'reference_audio', url: audio },
      ]),
    ).resolves.toEqual({
      media: [
        { type: 'reference_image', url: 'data:image/gif;base64,R0lGODlh' },
        {
          type: 'reference_audio',
          url: `data:audio/${format};base64,${Buffer.from(signature, 'latin1').toString('base64')}`,
        },
      ],
    });
  });

  it('inlines both Wan 3.0 frames with no OSS request', async () => {
    const url = file('a.jpg', '\xff\xd8\xff');
    const frames = ['first_frame', 'last_frame'];
    await expect(
      createVideoReferenceAssets(plan).resolve(
        'wan3.0-video',
        frames.map((type) => ({ type, url })),
      ),
    ).resolves.toEqual({
      media: frames.map((type) => ({ type, url: 'data:image/jpeg;base64,/9j/' })),
    });
  });

  it.each([
    ['happywan-prime', 'reference_image'],
    ['happywan-prime', 'reference_audio'],
    ['wan3.0-video-prime', 'last_frame'],
    ['wan3.0-video-prime', 'file'],
    ['happywan', 'reference_video'],
    ['wan3.0-video', 'reference_video'],
    ['wan3.0-video', 'reference_audio'],
    ['wan3.0-video', 'file'],
  ])(
    'requires a URL for %s %s with Token Plan, without trying another key',
    async (model, type) => {
      await expect(
        createVideoReferenceAssets(plan).resolve(model, [{ type, url: './local' }]),
      ).rejects.toMatchObject({
        code: 'LOCAL_UPLOAD_UNSUPPORTED',
        message: expect.stringContaining('HTTPS'),
      });
    },
  );

  it('checks the combined encoded length before allocating huge data URLs', async () => {
    const url = file('photo.jpg', '\xff\xd8\xff');
    truncateSync(url, 30 * 1024 * 1024);
    const items = Array.from({ length: 20 }, () => ({ type: 'reference_image', url }));
    await expect(createVideoReferenceAssets(plan).resolve('happywan', items)).rejects.toMatchObject(
      { code: 'FILE_TOO_LARGE' },
    );
  });

  it('redacts a reflected API key and never retries a failed upload', async () => {
    const upload = vi
      .spyOn(OssUploader.prototype, 'upload')
      .mockRejectedValue(new Error(`Rejected ${payg} at https://example.test?sig=SECRET`));
    const url = file('photo.jpg', '\xff\xd8\xff');
    await expect(
      createVideoReferenceAssets(payg).resolve('happywan', [{ type: 'reference_image', url }]),
    ).rejects.toMatchObject({
      code: 'UPLOAD_FAILED',
      message: '第 1 份素材（--ref-image 第 1 项）临时上传失败，请检查网络和上传权限。',
    });
    expect(upload).toHaveBeenCalledTimes(1);
  });
});
