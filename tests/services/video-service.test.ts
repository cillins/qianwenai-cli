// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
// Exercise the real request builder and task orchestration with offline transports.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  VideoService,
  type VideoGenerateInput,
  type VideoServiceDeps,
} from '../../src/services/video-service.js';
import { RequestPayloadParser } from '../../src/services/request-payload-parser.js';
import { LayerConflictDetector } from '../../src/services/layer-conflict-detector.js';
import { createVideoReferenceAssets } from '../../src/services/video-reference-assets.js';
import { InvocationEnvelope } from '../../src/services/invocation-envelope.js';
import { AsyncWaiter } from '../../src/services/async-waiter.js';
import { TaskService } from '../../src/services/task-service.js';
import { TaskClient } from '../../src/api/providers/dashscope/task-client.js';
import { VideoClient } from '../../src/api/providers/dashscope/video-client.js';
import { ImageDownloader } from '../../src/services/image-downloader.js';
import type { DashScopeTransport } from '../../src/api/providers/dashscope/transport.js';

function makeParser(): RequestPayloadParser {
  return new RequestPayloadParser({
    readFile: (p: string) => {
      throw new Error(`unexpected readFile(${p})`);
    },
    readStdin: () => {
      throw new Error('unexpected readStdin');
    },
  });
}

function makeDownloader(record?: { downloaded: string[] }): ImageDownloader {
  return new ImageDownloader({
    fetchBytes: async () => new Uint8Array([1, 2, 3]),
    writeFile: (path: string) => {
      record?.downloaded.push(path);
    },
    ensureDir: () => {},
    fileExists: () => false,
    isDirectory: () => false,
  });
}

function makeTaskService(responses: Array<Record<string, unknown>>): {
  taskService: TaskService;
  request: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn();
  for (const r of responses) request.mockResolvedValueOnce(r);
  const transport = { request, requestRaw: vi.fn() } as unknown as DashScopeTransport;
  const client = new TaskClient({ transport });
  let clock = 0;
  const waiter = new AsyncWaiter({
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  });
  return {
    taskService: new TaskService({ client, waiter, envelope: new InvocationEnvelope() }),
    request,
  };
}

function makeVideoClient(submitResponse: Record<string, unknown>) {
  const request = vi.fn().mockResolvedValue(submitResponse);
  const transport = { request, requestRaw: vi.fn() } as unknown as DashScopeTransport;
  return {
    client: new VideoClient({ transport }),
    submitHeaders: () => (request.mock.calls[0]![0] as { headers: Record<string, string> }).headers,
    submitBody: () => (request.mock.calls[0]![0] as { body: Record<string, unknown> }).body,
  };
}

function makeDeps(overrides: Partial<VideoServiceDeps> = {}): VideoServiceDeps {
  return {
    parser: makeParser(),
    conflictDetector: new LayerConflictDetector(),
    referenceAssets: createVideoReferenceAssets('sk-ws-offline'),
    taskService: makeTaskService([]).taskService,
    client: makeVideoClient({ output: { task_id: 't' } }).client,
    downloader: makeDownloader(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

const frame = 'https://media.test/first.png';
const last = 'https://media.test/last.png';
const video = 'https://media.test/source.mp4';
const audio = 'https://media.test/sound.mp3';
const document = 'https://media.test/brief.pdf';
const link = 'https://media.test/page';
const models = ['happywan', 'happywan-prime', 'wan3.0-video', 'wan3.0-video-prime'];

async function rejectBeforeUpload(input: VideoGenerateInput, code = 'INVALID_ARGUMENT') {
  const deps = makeDeps();
  const resolve = vi.spyOn(deps.referenceAssets, 'resolve');
  const submit = vi.spyOn(deps.client, 'submit');
  await expect(new VideoService(deps).generate({ ...input, wait: false })).rejects.toMatchObject({
    code,
    exitCode: 4,
  });
  expect(resolve).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
}

describe('VideoService — video generation controls', () => {
  it.each(models)(
    'omits all unset parameters, including return_last_frame, on %s',
    async (model) => {
      const service = new VideoService(makeDeps());
      const { body } = await service.buildRequest({ model, prompt: 'sea', ratio: '9:16' });
      expect(body.parameters).toStrictEqual({ ratio: '9:16' });
    },
  );

  it.each(['happywan', 'happywan-prime'])(
    'requests the generated last frame separately from the input last frame on %s',
    async (model) => {
      const { body } = await new VideoService(makeDeps()).buildRequest({
        model,
        lastFrame: last,
        saveLastFrame: 'generated.jpg',
        request: '{"parameters":{"watermark":false}}',
      });
      expect(body).toStrictEqual({
        model,
        input: { media: [{ type: 'last_frame', url: last }] },
        parameters: { watermark: false, return_last_frame: true },
      });
    },
  );

  it.each(['wan3.0-video', 'wan3.0-video-prime'])(
    'keeps explicit false on %s with native input',
    async (model) => {
      const input = { prompt: 'morning' };
      const { body } = await new VideoService(makeDeps()).buildRequest({
        request: JSON.stringify({ model, input, parameters: { resolution: '720P' } }),
        ratio: '9:16',
        promptExtend: false,
        audio: false,
        watermark: false,
      });
      expect(body).toEqual({
        model,
        input,
        parameters: {
          resolution: '720P',
          ratio: '9:16',
          prompt_extend: false,
          audio: false,
          watermark: false,
        },
      });
    },
  );

  it('normalizes case and combines 4K output options with a raw parameter', async () => {
    const { body } = await new VideoService(makeDeps()).buildRequest({
      model: 'happywan-prime',
      prompt: 'lights',
      ratio: 'dci',
      resolution: '4k',
      dynamicRange: 'HDR',
      outputFormat: 'MP4',
      request: '{"parameters":{"return_last_frame":true}}',
    });
    expect(body.parameters).toEqual({
      resolution: '4K',
      ratio: 'DCI',
      dynamic_range: 'hdr',
      output_format: 'mp4',
      return_last_frame: true,
    });
  });

  it('keeps the explicit audio override and relies on Wan defaults for a document', async () => {
    const { body } = await new VideoService(makeDeps()).buildRequest({
      refFile: document,
      audio: false,
    });
    expect(body.model).toBe('wan3.0-video');
    expect(body.parameters).toStrictEqual({ audio: false });
  });

  it('preserves explicitly requested defaults for a webpage', async () => {
    const { body } = await new VideoService(makeDeps()).buildRequest({
      refLink: link,
      audio: true,
      watermark: false,
      promptExtend: true,
    });
    expect(body.parameters).toStrictEqual({ audio: true, watermark: false, prompt_extend: true });
  });

  it.each([
    ['happywan-prime', { prompt_extend: false }],
    ['happywan', { ratio: 'UHD' }],
    ['happywan', { dynamic_range: 'HDR' }],
    ['happywan-prime', { dynamic_range: 'hdr', resolution: '1080P' }],
    ['happywan-prime', { output_format: 'MOV', resolution: '4K' }],
    ['happywan', { output_format: 'webm' }],
    ['wan3.0-video', { output_format: 'mp4' }],
    ['wan3.0-video-prime', { dynamic_range: 'sdr' }],
    ['wan3.0-video', { prompt_extend: 0 }],
    ['happywan', { audio: 'false' }],
    ['happywan', { watermark: null }],
    ['wan3.0-video', { ratio: '3:2' }],
  ] as const)(
    'validates native %s options %j before resolving media',
    async (model, parameters) => {
      await rejectBeforeUpload({
        firstFrame: 'source.jpg',
        request: JSON.stringify({ model, parameters }),
      });
    },
  );
});

describe('VideoService — model selection and media', () => {
  it('defaults text to HappyWan, combining native parameters and normalized shortcuts', async () => {
    const result = await new VideoService(makeDeps()).buildRequest({
      prompt: 'sunset',
      request: JSON.stringify({ parameters: { ratio: '9:16', watermark: false } }),
      duration: 2,
      resolution: ' 480p ',
    });
    expect(result).toEqual({
      model: 'happywan',
      body: {
        model: 'happywan',
        input: { prompt: 'sunset' },
        parameters: { ratio: '9:16', watermark: false, duration: 2, resolution: '480P' },
      },
    });
  });

  it('resolves local first and last frames together, then submits the returned URLs and header', async () => {
    const stub = makeVideoClient({ output: { task_id: 'vt-frames' } });
    const deps = makeDeps({ client: stub.client });
    const media = [
      { type: 'first_frame', url: 'oss://bucket/a.jpg' },
      { type: 'last_frame', url: 'oss://bucket/b.jpg' },
    ];
    const resolve = vi.spyOn(deps.referenceAssets, 'resolve').mockResolvedValue({
      media,
      extraHeaders: { 'X-DashScope-OssResourceResolve': 'enable' },
    });
    const result = await new VideoService(deps).generate({
      firstFrame: 'a.jpg',
      lastFrame: 'b.jpg',
      duration: 7,
      wait: false,
    });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(
      'happywan',
      [
        { type: 'first_frame', url: 'a.jpg' },
        { type: 'last_frame', url: 'b.jpg' },
      ],
      7,
    );
    expect(stub.submitBody()).toEqual({
      model: 'happywan',
      input: { media },
      parameters: { duration: 7 },
    });
    expect(stub.submitHeaders()).toMatchObject({
      'X-DashScope-OssResourceResolve': 'enable',
      'X-DashScope-Async': 'enable',
    });
    expect(result.envelope.meta.model).toBe('happywan');
  });

  it.each(models)('accepts first and last frames together on %s', async (model) => {
    const { body } = await new VideoService(makeDeps()).buildRequest({
      model,
      firstFrame: frame,
      lastFrame: last,
      prompt: 'pan',
    });
    expect(body.input).toEqual({
      prompt: 'pan',
      media: [
        { type: 'first_frame', url: frame },
        { type: 'last_frame', url: last },
      ],
    });
    expect(body.parameters).toEqual({});
  });

  it.each(['happywan', 'happywan-prime'])('supports a last frame alone on %s', async (model) => {
    const { body } = await new VideoService(makeDeps()).buildRequest({ model, lastFrame: last });
    expect(body.input).toEqual({ media: [{ type: 'last_frame', url: last }] });
  });

  it('keeps each type in prompt numbering order and picks HappyWan reference mode', async () => {
    const { body } = await new VideoService(makeDeps()).buildRequest({
      prompt: '图1走向图2，参考视频1和音频2',
      refImage: [last, frame],
      refVideo: [video],
      refAudio: [audio, 'oss://bucket/beat.wav'],
    });
    expect(body).toEqual({
      model: 'happywan',
      input: {
        prompt: '图1走向图2，参考视频1和音频2',
        media: [
          { type: 'reference_image', url: last },
          { type: 'reference_image', url: frame },
          { type: 'reference_video', url: video },
          { type: 'reference_audio', url: audio },
          { type: 'reference_audio', url: 'oss://bucket/beat.wav' },
        ],
      },
      parameters: { reference_task_type: 'reference' },
    });
  });

  it.each([
    ['file', { refFile: document }, document],
    ['link', { refLink: link }, link],
  ] as const)(
    'defaults --ref-%s to Wan 3.0 without writing any switch values',
    async (type, flags, url) => {
      const { body } = await new VideoService(makeDeps()).buildRequest({
        ...flags,
        refImage: [frame],
      });
      expect(body).toEqual({
        model: 'wan3.0-video',
        input: {
          media: [
            { type: 'reference_image', url: frame },
            { type, url },
          ],
        },
        parameters: {},
      });
    },
  );

  it('honors a valid model override and applies its limits', async () => {
    const { model, body } = await new VideoService(makeDeps()).buildRequest({
      model: 'HAPPYWAN-PRIME',
      request: JSON.stringify({
        model: 'wan3.0-video',
        input: { prompt: 'sunset' },
        parameters: { dynamic_range: 'hdr', ratio: 'DCI' },
      }),
      resolution: '4k',
      duration: 45,
    });
    expect(model).toBe('happywan-prime');
    expect(body).toEqual({
      model,
      input: { prompt: 'sunset' },
      parameters: { dynamic_range: 'hdr', ratio: 'DCI', resolution: '4K', duration: 45 },
    });
  });

  it.each([
    ['happywan', 45, '1080P'],
    ['happywan-prime', -1, '4K'],
    ['wan3.0-video', -1, '480P'],
    ['wan3.0-video-prime', 30, '720P'],
  ] as const)(
    'normalizes duration and resolution with %s selected by --request',
    async (model, duration, resolution) => {
      const input = { prompt: 'sunset' };
      const { body } = await new VideoService(makeDeps()).buildRequest({
        request: JSON.stringify({ model, input }),
        duration,
        resolution: resolution.toLowerCase(),
      });
      expect(body).toEqual({ model, input, parameters: { duration, resolution } });
    },
  );
});

describe('VideoService — task modes', () => {
  it.each([
    ['auto', undefined, { reference_task_type: 'auto' }],
    ['reference', 3, { reference_task_type: 'reference', duration: 3 }],
    ['edit', undefined, { reference_task_type: 'edit', duration: -1, ratio: 'adaptive' }],
    ['extend', 7, { reference_task_type: 'extend', duration: 7, ratio: 'adaptive' }],
  ] as const)('sets HappyWan parameters for %s', async (mode, duration, parameters) => {
    const { body } = await new VideoService(makeDeps()).buildRequest({
      mode,
      duration,
      prompt: 'pan',
      refVideo: [video],
    });
    expect(body.input).toEqual({ prompt: 'pan', media: [{ type: 'reference_video', url: video }] });
    expect(body.parameters).toEqual(parameters);
  });

  it.each([
    ['edit', '替换天空', '编辑视频，替换天空'],
    ['extend', '继续向前', '延长视频，继续向前'],
    ['edit', '编辑视频，换背景', '编辑视频，换背景'],
  ])(
    'expresses Wan 3.0 %s as a single prompt instruction for %s',
    async (mode, prompt, expected) => {
      const { body } = await new VideoService(makeDeps()).buildRequest({
        model: 'wan3.0-video-prime',
        mode,
        prompt,
        refVideo: [video],
        refImage: [frame],
      });
      expect(body.input).toEqual({
        prompt: expected,
        media: [
          { type: 'reference_image', url: frame },
          { type: 'reference_video', url: video },
        ],
      });
      expect(body.parameters).toEqual({ ratio: 'adaptive', duration: -1 });
    },
  );
});

describe('VideoService — preflight before uploads or submission', () => {
  it.each(['unsupported', 'wan2.7-r2v', 'happyhorse-1.1-t2v', ' ', ''])(
    'rejects model %j by flag or request',
    async (model) => {
      await rejectBeforeUpload({ model, firstFrame: 'a.png' });
      await rejectBeforeUpload({ request: JSON.stringify({ model }), firstFrame: 'a.png' });
    },
  );

  it.each([{ model: null }, { model: 42 }, { model: {} }, { model: ['happywan'] }])(
    'rejects invalid model value %j in --request',
    async ({ model }) => {
      await rejectBeforeUpload({ request: JSON.stringify({ model }), refImage: ['a.png'] });
    },
  );

  it.each([
    ['happywan', { duration: 0 }],
    ['happywan', { duration: 1 }],
    ['happywan', { duration: 46 }],
    ['happywan-prime', { duration: 3.5 }],
    ['wan3.0-video', { duration: 31 }],
    ['wan3.0-video-prime', { duration: -2 }],
    ['happywan', { resolution: '4K' }],
    ['wan3.0-video', { resolution: '4k' }],
    ['wan3.0-video-prime', { resolution: '4K' }],
    ['happywan-prime', { resolution: '8K' }],
  ] as const)(
    'rejects invalid %s settings %j as flags or native parameters',
    async (model, parameters) => {
      await rejectBeforeUpload({ model, ...parameters, firstFrame: 'frame.jpg' });
      await rejectBeforeUpload({
        request: JSON.stringify({ model, parameters }),
        firstFrame: 'frame.jpg',
      });
    },
  );

  it.each([
    ['duration', { duration: 5 }],
    ['resolution', { resolution: '720P' }],
    ['size', { resolution: '720P' }],
    ['audio', { audio: false }],
    ['watermark', { watermark: false }],
    ['ratio', { ratio: '9:16' }],
    ['prompt_extend', { promptExtend: false }],
    ['dynamic_range', { dynamicRange: 'sdr' }],
    ['output_format', { outputFormat: 'mov' }],
    ['return_last_frame', { saveLastFrame: 'last.jpg' }],
    ['reference_task_type', { mode: 'edit' }],
  ] as const)(
    'detects a conflict with parameters.%s even if the value is null',
    async (field, flags) => {
      await rejectBeforeUpload(
        {
          ...flags,
          refVideo: ['clip.mp4'],
          prompt: 'pan',
          request: JSON.stringify({ parameters: { [field]: null } }),
        },
        'PARAM_LAYER_CONFLICT',
      );
    },
  );

  it.each([
    ['happywan', 'true'],
    ['happywan-prime', 1],
    ['wan3.0-video', true],
    ['wan3.0-video-prime', false],
  ])('rejects invalid native return_last_frame for %s before upload (%j)', async (model, value) => {
    await rejectBeforeUpload({
      firstFrame: 'start.jpg',
      request: JSON.stringify({ model, parameters: { return_last_frame: value } }),
    });
  });

  it.each([true, false])(
    'rejects --save-last-frame with native return_last_frame=%s before upload',
    async (value) => {
      await rejectBeforeUpload(
        {
          firstFrame: 'start.jpg',
          saveLastFrame: 'last.jpg',
          request: JSON.stringify({ parameters: { return_last_frame: value } }),
        },
        'PARAM_LAYER_CONFLICT',
      );
    },
  );

  it.each([
    { firstFrame: 'a.png' },
    { lastFrame: 'b.png' },
    { refImage: ['a.png'] },
    { refVideo: ['clip.mp4'] },
    { refAudio: ['music.wav'] },
    { refFile: 'slides.pptx' },
    { refLink: link },
    { mode: 'auto' },
  ])('prevents shortcuts %j from overwriting native input', async (flags) => {
    await rejectBeforeUpload(
      { ...flags, request: JSON.stringify({ input: { prompt: 'native' } }) },
      'PARAM_LAYER_CONFLICT',
    );
  });

  it.each([
    ['happywan', 'refImage', 50],
    ['happywan-prime', 'refVideo', 10],
    ['happywan', 'refAudio', 10],
    ['wan3.0-video-prime', 'refImage', 10],
    ['wan3.0-video', 'refVideo', 5],
    ['wan3.0-video', 'refAudio', 5],
  ] as const)('enforces %s %s maximum of %i', async (model, key, limit) => {
    const url = key === 'refImage' ? frame : key === 'refVideo' ? video : audio;
    const values = Array.from({ length: limit }, () => url);
    const { body } = await new VideoService(makeDeps()).buildRequest({ model, [key]: values });
    expect((body.input as { media: unknown[] }).media).toHaveLength(limit);
    await rejectBeforeUpload({ model, [key]: [...values, url] });
  });

  it('counts a document against the 20 total Wan 3.0 inputs', async () => {
    const options = {
      refImage: Array<string>(10).fill(frame),
      refVideo: Array<string>(5).fill(video),
      refAudio: Array<string>(5).fill(audio),
    };
    const { body } = await new VideoService(makeDeps()).buildRequest({
      model: 'wan3.0-video',
      ...options,
    });
    expect((body.input as { media: unknown[] }).media).toHaveLength(20);
    await rejectBeforeUpload({ ...options, refFile: 'brief.pdf' });
  });

  it.each([
    {},
    { prompt: '   ' },
    { prompt: 'p', mode: 'unknown' },
    { mode: 'reference', firstFrame: 'frame.png' },
    { prompt: 'p', mode: 'edit', refImage: ['a.png'] },
    { mode: 'extend', refVideo: ['a.mp4'] },
    { prompt: 'p', mode: 'edit', refVideo: ['a.mp4'], duration: 5 },
    { prompt: 'p', mode: 'extend', refVideo: ['a.mp4'], refAudio: ['b.wav'] },
    { prompt: 'p', mode: 'edit', refVideo: ['a.mp4'], request: '{"parameters":{"ratio":"9:16"}}' },
    { prompt: 'p', mode: 'extend', refVideo: ['a.mp4'], refLink: link },
    { firstFrame: 'a.jpg', refImage: ['b.jpg'] },
    { lastFrame: 'a.jpg', refVideo: ['b.mp4'] },
    { model: 'wan3.0-video', lastFrame: 'b.jpg' },
    { model: 'wan3.0-video-prime', lastFrame: 'b.jpg' },
    { model: 'wan3.0-video', firstFrame: 'a.jpg', saveLastFrame: 'last.jpg' },
    { model: 'wan3.0-video-prime', firstFrame: 'a.jpg', saveLastFrame: 'last.jpg' },
    { refFile: 'doc.pdf', saveLastFrame: 'last.jpg' },
    { model: 'happywan', refFile: 'doc.pdf' },
    { model: 'happywan-prime', refLink: link },
    { refLink: link, refFile: 'doc.pdf' },
    { refFile: 'doc.pdf', request: '{"parameters":{"prompt_extend":false}}' },
    {
      model: 'wan3.0-video',
      refVideo: ['a.mp4'],
      request: '{"parameters":{"reference_task_type":"edit"}}',
    },
    {
      model: 'happywan-prime',
      resolution: '4k',
      firstFrame: 'a.jpg',
      request: '{"parameters":{"ratio":"UHD"}}',
    },
    {
      model: 'happywan-prime',
      resolution: '4k',
      firstFrame: 'a.jpg',
      request: '{"parameters":{"output_format":"mov"}}',
    },
    {
      model: 'happywan-prime',
      resolution: '1080p',
      firstFrame: 'a.jpg',
      request: '{"parameters":{"dynamic_range":"hdr"}}',
    },
    { prompt: 'flag', request: '{"input":{"prompt":"native"}}' },
  ])('rejects incompatible input %j', async (input) => {
    await rejectBeforeUpload(input);
  });

  it.each(['', ' ', '[1]', 'null', 'broken'])('rejects invalid --request %j', async (request) => {
    await rejectBeforeUpload({ request, firstFrame: 'frame.jpg' }, 'INVALID_REQUEST_PAYLOAD');
  });

  it.each([null, [], true, 'invalid', { duration: '5' }, { resolution: 720 }])(
    'rejects malformed native parameters %j',
    async (parameters) => {
      await rejectBeforeUpload({
        request: JSON.stringify({ parameters }),
        firstFrame: 'frame.jpg',
      });
    },
  );
});

describe('VideoService — native request media', () => {
  it.each([
    ['file', document],
    ['link', link],
  ])('selects Wan 3.0 for a native %s without a model', async (type, url) => {
    const input = { media: [{ type, url }] };
    const { model, body } = await new VideoService(makeDeps()).buildRequest({
      request: JSON.stringify({ input }),
    });
    expect(model).toBe('wan3.0-video');
    expect(body.input).toEqual(input);
  });

  it('keeps native media order and parameters, enabling OSS resolution without local reads', async () => {
    const deps = makeDeps();
    const resolve = vi.spyOn(deps.referenceAssets, 'resolve');
    const original = {
      model: 'happywan',
      input: {
        prompt: 'edit',
        media: [
          { type: 'reference_video', url: 'oss://tmp/source.mp4' },
          { type: 'reference_image', url: 'data:image/jpeg;base64,/9j/' },
          { type: 'reference_audio', url: audio },
        ],
      },
      parameters: {
        ratio: 'adaptive',
        duration: -1,
        reference_task_type: 'edit',
        return_last_frame: true,
      },
    };
    const result = await new VideoService(deps).buildRequest({ request: JSON.stringify(original) });
    expect(result.body).toEqual(original);
    expect(result.extraHeaders).toEqual({ 'X-DashScope-OssResourceResolve': 'enable' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    {},
    { prompt: 5 },
    { media: false },
    { media: [null] },
    { media: [{ type: '__proto__', url: frame }] },
    { prompt: 'test', img_url: frame },
    { prompt: 'test', reference_urls: [frame] },
    { media: [{ type: 'reference_image', url: frame, reference_voice: audio }] },
    { media: [{ type: 'reference_image', url: './private.jpg' }] },
    { media: [{ type: 'reference_image', url: 'data:image/svg+xml;base64,QUJD' }] },
    { media: [{ type: 'reference_image', url: 'data:image/jpeg;base64,' }] },
    { media: [{ type: 'reference_image', url: 'data:image/png;base64,a?b!' }] },
    { media: [{ type: 'reference_video', url: 'data:video/mp4;base64,AAAA' }] },
    {
      media: [
        { type: 'first_frame', url: frame },
        { type: 'reference_audio', url: audio },
      ],
    },
    {
      media: [
        { type: 'first_frame', url: frame },
        { type: 'first_frame', url: last },
      ],
    },
  ])('rejects invalid native input %j', async (input) => {
    await rejectBeforeUpload({ request: JSON.stringify({ input }) });
  });

  it.each([
    ['link', 'oss://tmp/page.html'],
    ['link', 'data:text/plain;base64,QUJD'],
    ['reference_audio', 'data:audio/mpeg;base64,QUJD'],
    ['file', 'data:application/pdf;base64,QUJD'],
  ])('rejects unsupported native Wan 3.0 %s source %s', async (type, url) => {
    const input = { media: [{ type, url }] };
    await rejectBeforeUpload({ request: JSON.stringify({ model: 'wan3.0-video', input }) });
  });

  it('rejects native file URLs before accessing a local path', async () => {
    const input = { media: [{ type: 'link', url: 'file:///private.html' }] };
    await rejectBeforeUpload({ request: JSON.stringify({ input }) }, 'INVALID_ASSET_INPUT');
  });
});

describe('VideoService.generate — generated last frame', () => {
  const output = {
    task_id: 'vt-frame',
    task_status: 'SUCCEEDED',
    video_url: 'https://media.test/clip.mp4',
    last_frame_url: 'https://media.test/frame?id=42',
  };

  function setup(taskOutput: Record<string, unknown> = output) {
    const downloaded: string[] = [];
    const downloader = makeDownloader({ downloaded });
    const download = vi.spyOn(downloader, 'download');
    const service = new VideoService(
      makeDeps({
        client: makeVideoClient({ output: { task_id: output.task_id } }).client,
        taskService: makeTaskService([{ output: taskOutput }]).taskService,
        downloader,
      }),
    );
    return { service, download, downloaded };
  }

  it('saves only a JPEG without --out and leaves the video path unset', async () => {
    const { service, download, downloaded } = setup();
    const result = await service.generate({ prompt: 'pan', saveLastFrame: 'frames/end' });

    expect(result.completed).toBe(true);
    expect(result.envelope.data).toStrictEqual({ ...output, last_frame_path: 'frames/end.jpg' });
    expect(download.mock.calls.map(([url]) => url)).toEqual([output.last_frame_url]);
    expect(downloaded).toEqual(['frames/end.jpg']);
  });

  it('saves the video and last frame to their respective destinations', async () => {
    const { service, download, downloaded } = setup();
    const result = await service.generate({
      model: 'happywan-prime',
      prompt: 'pan',
      out: 'clip.mp4',
      saveLastFrame: 'frames/end.jpg',
    });

    expect(result.envelope.data).toStrictEqual({
      ...output,
      path: 'clip.mp4',
      last_frame_path: 'frames/end.jpg',
    });
    expect(download).toHaveBeenCalledWith(output.video_url, 0, 'clip.mp4', 'mp4');
    expect(download).toHaveBeenCalledWith(output.last_frame_url, 0, 'frames/end.jpg', 'jpg');
    expect(downloaded.sort()).toEqual(['clip.mp4', 'frames/end.jpg']);
  });

  it('returns both URLs without downloads for a native return_last_frame request', async () => {
    const { service, download } = setup();
    const result = await service.generate({
      request: '{"input":{"prompt":"pan"},"parameters":{"return_last_frame":true}}',
    });

    expect(result.envelope.data).toStrictEqual(output);
    expect(download).not.toHaveBeenCalled();
  });

  it('downloads only the video for --out with native return_last_frame', async () => {
    const { service, download, downloaded } = setup();
    const result = await service.generate({
      prompt: 'pan',
      request: '{"parameters":{"return_last_frame":true}}',
      out: 'clip.mp4',
    });

    expect(result.envelope.data).toStrictEqual({ ...output, path: 'clip.mp4' });
    expect(download.mock.calls.map(([url]) => url)).toEqual([output.video_url]);
    expect(downloaded).toEqual(['clip.mp4']);
  });

  it('reports the completed task id when a requested frame is missing', async () => {
    const { service, download } = setup({
      task_id: output.task_id,
      task_status: 'SUCCEEDED',
      video_url: output.video_url,
    });
    await expect(
      service.generate({ prompt: 'pan', saveLastFrame: 'end.jpg' }),
    ).rejects.toMatchObject({
      code: 'LAST_FRAME_UNAVAILABLE',
      exitCode: 1,
      message: expect.stringContaining(output.task_id),
    });
    expect(download).not.toHaveBeenCalled();
  });
});

describe('VideoService.generate — async submit + wait', () => {
  it('submits, waits to succeeded, and returns urls without downloading when --out is absent', async () => {
    const submit = { output: { task_id: 'vt-1', task_status: 'PENDING' } };
    const succeeded = {
      request_id: 'q-1',
      output: {
        task_id: 'vt-1',
        task_status: 'SUCCEEDED',
        video_url: 'https://mock-media.test.qianwenai.com/out.mp4',
      },
    };
    const record = { downloaded: [] as string[] };
    const service = new VideoService(
      makeDeps({
        client: makeVideoClient(submit).client,
        taskService: makeTaskService([succeeded]).taskService,
        downloader: makeDownloader(record),
      }),
    );

    const outcome = await service.generate({ prompt: 'sunset' });

    expect(outcome.completed).toBe(true);
    expect(outcome.envelope.data.task_status).toBe('SUCCEEDED');
    expect(outcome.envelope.data.video_url).toBe('https://mock-media.test.qianwenai.com/out.mp4');
    expect('urls' in outcome.envelope.data).toBe(false);
    expect('artifacts' in outcome.envelope.data).toBe(false);
    expect('path' in outcome.envelope.data).toBe(false);
    expect(outcome.envelope.data).not.toHaveProperty('last_frame_url');
    expect(outcome.envelope.data).not.toHaveProperty('last_frame_path');
    expect(record.downloaded).toEqual([]);
  });

  it('throws the upstream reason when the task reaches a FAILED terminal state', async () => {
    const submit = { output: { task_id: 'vt-2', task_status: 'PENDING' } };
    const failed = {
      request_id: 'q-2',
      output: {
        task_id: 'vt-2',
        task_status: 'FAILED',
        code: 'InvalidParameter',
        message: 'ratio is not supported by this model',
      },
    };
    const service = new VideoService(
      makeDeps({
        client: makeVideoClient(submit).client,
        taskService: makeTaskService([failed]).taskService,
      }),
    );

    await expect(service.generate({ prompt: 'sunset' })).rejects.toThrowError(
      /ratio is not supported/,
    );
  });

  it('downloads the video and records artifacts when --out is provided', async () => {
    const submit = { output: { task_id: 'vt-2', task_status: 'PENDING' } };
    const succeeded = {
      output: {
        task_id: 'vt-2',
        task_status: 'SUCCEEDED',
        video_url: 'https://mock-media.test.qianwenai.com/clip.mp4',
      },
    };
    const record = { downloaded: [] as string[] };
    const service = new VideoService(
      makeDeps({
        client: makeVideoClient(submit).client,
        taskService: makeTaskService([succeeded]).taskService,
        downloader: makeDownloader(record),
      }),
    );

    const outcome = await service.generate({ prompt: 'sunset', out: 'clip.mp4' });

    expect(outcome.completed).toBe(true);
    expect(outcome.envelope.data.video_url).toBe('https://mock-media.test.qianwenai.com/clip.mp4');
    expect(outcome.envelope.data.path).toBe('clip.mp4');
    expect(record.downloaded).toEqual(['clip.mp4']);
  });

  it('uses the requested MOV extension when the task returns a URL without a suffix or output metadata', async () => {
    const record = { downloaded: [] as string[] };
    const service = new VideoService(
      makeDeps({
        taskService: makeTaskService([
          {
            output: {
              task_id: 't',
              task_status: 'SUCCEEDED',
              video_url: 'https://media.test/export?id=1',
            },
          },
        ]).taskService,
        downloader: makeDownloader(record),
      }),
    );
    const outcome = await service.generate({ prompt: 'clip', outputFormat: 'MOV', out: 'clip' });
    expect(outcome.envelope.data.path).toBe('clip.mov');
    expect(record.downloaded).toEqual(['clip.mov']);
  });

  it.each([undefined, 'private-path.mp4'])(
    'requests a frame and names all requested outputs on --no-wait (out=%s)',
    async (out) => {
      const submit = { output: { task_id: 'vt-3', task_status: 'PENDING' } };
      const { taskService, request } = makeTaskService([]);
      const stub = makeVideoClient(submit);
      const deps = makeDeps({ client: stub.client, taskService });
      const download = vi.spyOn(deps.downloader, 'download');

      const outcome = await new VideoService(deps).generate({
        prompt: 'sunset',
        saveLastFrame: 'end.jpg',
        out,
        wait: false,
      });

      expect(stub.submitBody().parameters).toStrictEqual({ return_last_frame: true });
      expect(outcome.completed).toBe(false);
      expect(outcome.envelope.data.task_id).toBe('vt-3');
      expect(outcome.envelope.data.hint).toContain('--save-last-frame');
      expect(String(outcome.envelope.data.hint).includes('--out')).toBe(Boolean(out));
      expect(outcome.envelope.data.hint).not.toContain('private-path');
      expect(outcome.envelope.data.task_status).toBe('PENDING');
      expect(request).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
    },
  );

  it('reports completed=false with a follow-up hint on timeout', async () => {
    const submit = { output: { task_id: 'vt-4', task_status: 'PENDING' } };
    const pending = { output: { task_id: 'vt-4', task_status: 'RUNNING' } };
    const deps = makeDeps({
      client: makeVideoClient(submit).client,
      taskService: makeTaskService([pending, pending, pending]).taskService,
    });
    const download = vi.spyOn(deps.downloader, 'download');

    const outcome = await new VideoService(deps).generate({
      prompt: 'sunset',
      saveLastFrame: 'end.jpg',
      out: 'clip.mp4',
      wait: true,
      timeoutMs: 1000,
      pollIntervalMs: 2000,
    });

    expect(outcome.completed).toBe(false);
    expect(outcome.envelope.data.task_id).toBe('vt-4');
    expect(String(outcome.envelope.data.hint)).toContain('task get');
    expect(outcome.envelope.data.hint).toContain('vt-4');
    expect(download).not.toHaveBeenCalled();
  });
});

describe('VideoService.generate — OSS resolve header propagation', () => {
  it('forwards the OSS resolve header (alongside the async header) for an oss:// frame', async () => {
    const stub = makeVideoClient({ output: { task_id: 'vt-oss' } });
    const service = new VideoService(makeDeps({ client: stub.client }));

    await service.generate({
      prompt: 'animate',
      firstFrame: 'oss://qwen-uploads/20260610/cat.png',
      wait: false,
    });

    const headers = stub.submitHeaders();
    expect(headers?.['X-DashScope-OssResourceResolve']).toBe('enable');
    expect(headers?.['X-DashScope-Async']).toBe('enable');
  });

  it('omits the resolve header for text-to-video (no --first-frame)', async () => {
    const stub = makeVideoClient({ output: { task_id: 'vt-t2v' } });
    const service = new VideoService(makeDeps({ client: stub.client }));

    await service.generate({ prompt: 'sunset', wait: false });

    const headers = stub.submitHeaders();
    expect(headers?.['X-DashScope-OssResourceResolve']).toBeUndefined();
    expect(headers?.['X-DashScope-Async']).toBe('enable');
  });
});
