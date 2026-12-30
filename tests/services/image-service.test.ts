// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/**
 * Unit tests for ImageService — orchestration of tiers 0/1/2/3 into a native
 * DashScope image body, plus the synchronous generate path with download / b64
 * post-processing.
 *
 * Real base collaborators are injected (request parsing, conflict detection,
 * envelope construction, mapping registry). Only the outermost boundaries are
 * substituted: the model resolver (network), the asset policy (fs/upload), the
 * image client (HTTP) and the downloader (fs/network).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  ImageService,
  type ImageServiceDeps,
  registerImageMappings,
  DEFAULT_IMAGE_TIMEOUT_MS,
} from '../../src/services/image-service.js';
import { RequestPayloadParser } from '../../src/services/request-payload-parser.js';
import { LayerConflictDetector } from '../../src/services/layer-conflict-detector.js';
import { InvocationEnvelope } from '../../src/services/invocation-envelope.js';
import { MappingRegistry } from '../../src/api/providers/mapping-registry.js';
import type { DefaultModelResolver } from '../../src/services/default-model-resolver.js';
import { AssetPolicy } from '../../src/services/asset-policy.js';
import {
  DEFAULT_IMAGE_MODEL,
  IMAGE_MODELS,
  findImageCapability,
} from '../../src/services/image-capabilities.js';
import type { ImageClient } from '../../src/api/providers/dashscope/image-client.js';
import type { ImageDownloader } from '../../src/services/image-downloader.js';

const aliases = [
  'qwen-image-3.5',
  'qwen-image-3.0-pro',
  'qwen-image-3.0',
  'qwen-image-2.1-pro',
  'qwen-image-2.1-turbo',
  'qwen-image-2.0-pro',
  'qwen-image-2.0',
];
const supportedModels = [
  ...aliases,
  'qwen-image-2.0-pro-2026-06-22',
  'qwen-image-2.0-pro-2026-04-22',
  'qwen-image-2.0-pro-2026-03-03',
  'qwen-image-2.0-2026-03-03',
];

function makeRegistry(): MappingRegistry {
  const registry = new MappingRegistry();
  registerImageMappings(registry);
  return registry;
}

function makeResolver(model: string): DefaultModelResolver {
  return {
    resolve: vi.fn(async (_q: unknown, flag?: string) => flag ?? model),
  } as unknown as DefaultModelResolver;
}

function makeAssetPolicy(url: string): AssetPolicy {
  return {
    resolve: vi.fn(async () => ({ url, delivery: 'public-url' as const })),
  } as unknown as AssetPolicy;
}

function makeOssAssetPolicy(url: string): AssetPolicy {
  return {
    resolve: vi.fn(async () => ({
      url,
      delivery: 'temp-upload' as const,
      extraHeaders: { 'X-DashScope-OssResourceResolve': 'enable' },
    })),
  } as unknown as AssetPolicy;
}

function makeClient(response: Record<string, unknown>): {
  client: ImageClient;
  generate: ReturnType<typeof vi.fn>;
} {
  const generate = vi.fn().mockResolvedValue(response);
  return { client: { generate } as unknown as ImageClient, generate };
}

function makeDownloader(): { downloader: ImageDownloader; download: ReturnType<typeof vi.fn> } {
  const download = vi.fn(async (_url: string, index: number) => `downloads/img-${index}.png`);
  return {
    downloader: {
      download,
      inferFileName: vi.fn(() => 'x.png'),
      fetchBytes: vi.fn(async () => new Uint8Array([9, 9])),
    } as unknown as ImageDownloader,
    download,
  };
}

function makeDeps(overrides: Partial<ImageServiceDeps> = {}): ImageServiceDeps {
  return {
    parser: new RequestPayloadParser({
      readFile: () => {
        throw new Error('no file');
      },
      readStdin: () => '',
    }),
    conflictDetector: new LayerConflictDetector(),
    modelResolver: makeResolver(DEFAULT_IMAGE_MODEL),
    registry: makeRegistry(),
    assetPolicy: makeAssetPolicy('https://mock-api.test.qianwenai.com/src.png'),
    envelope: new InvocationEnvelope(),
    client: makeClient({ request_id: 'r-1' }).client,
    downloader: makeDownloader().downloader,
    context: () => ({ site: 'qianwen', account: 'acct-1' }),
    ...overrides,
  };
}

describe('ImageService.buildRequest — tier 0 generation', () => {
  it('wraps a bare prompt into a native input.messages content block', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({ prompt: 'cyberpunk city' });

    expect(body.input).toEqual({
      messages: [{ role: 'user', content: [{ text: 'cyberpunk city' }] }],
    });
  });

  it('resolves the default model and stamps it on the body', async () => {
    const svc = new ImageService(makeDeps({ modelResolver: makeResolver('qwen-image-2.0') }));

    const { model, body } = await svc.buildRequest({ prompt: 'x' });

    expect(model).toBe('qwen-image-2.0');
    expect(body.model).toBe('qwen-image-2.0');
  });

  it('omits parameters when neither size nor n is given', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({ prompt: 'x' });

    expect(body.parameters).toBeUndefined();
  });

  it('maps --size onto parameters.size', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({ prompt: 'x', size: '1024*1024' });

    expect((body.parameters as Record<string, unknown>).size).toBe('1024*1024');
  });

  it('maps --n onto parameters.n', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({ prompt: 'x', n: 3 });

    expect((body.parameters as Record<string, unknown>).n).toBe(3);
  });

  it('rejects a non-positive --n with exit 4', async () => {
    const svc = new ImageService(makeDeps());

    await expect(svc.buildRequest({ prompt: 'x', n: 0 })).rejects.toMatchObject({ exitCode: 4 });
  });

  it('rejects a fractional --n with exit 4', async () => {
    const svc = new ImageService(makeDeps());

    await expect(svc.buildRequest({ prompt: 'x', n: 2.5 })).rejects.toMatchObject({ exitCode: 4 });
  });

  it('rejects --n above the model ceiling with exit 4', async () => {
    const svc = new ImageService(makeDeps());

    await expect(svc.buildRequest({ prompt: 'x', n: 7 })).rejects.toMatchObject({ exitCode: 4 });
  });

  it('rejects a --size that is not a width*height shape with exit 4', async () => {
    const svc = new ImageService(makeDeps());

    await expect(svc.buildRequest({ prompt: 'x', size: '1024' })).rejects.toMatchObject({
      exitCode: 4,
    });
  });

  it('does not treat --out or --response-format as body fields', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({ prompt: 'x', out: 'pics/', responseFormat: 'b64' });

    expect('out' in body).toBe(false);
    expect('response_format' in body).toBe(false);
  });
});

describe('ImageService — supported models', () => {
  it('lists only the current Qwen Image aliases', () => {
    expect(DEFAULT_IMAGE_MODEL).toBe('qwen-image-3.5');
    expect(IMAGE_MODELS.map(({ id }) => id)).toEqual(aliases);
  });

  it('rejects a stale default outside the supported models', async () => {
    const deps = makeDeps({ modelResolver: makeResolver('wan2.7-image') });
    await expect(new ImageService(deps).generate({ prompt: 'city' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
    });
    expect(deps.client.generate).not.toHaveBeenCalled();
  });

  it.each([null, 42])('rejects malformed --request.model %j without defaulting', async (model) => {
    const deps = makeDeps();
    await expect(
      new ImageService(deps).generate({
        prompt: 'edit',
        image: './src.png',
        request: JSON.stringify({ model }),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(deps.assetPolicy.resolve).not.toHaveBeenCalled();
    expect(deps.client.generate).not.toHaveBeenCalled();
  });

  it.each(supportedModels)(
    'generates with %s via --request on the synchronous client',
    async (model) => {
      expect(findImageCapability(model)).toMatchObject({
        id: model,
        generate: true,
        edit: true,
        sizes: ['1K', '2K'],
        maxImages: 6,
      });
      const stub = makeClient({});
      const svc = new ImageService(makeDeps({ client: stub.client }));

      const result = await svc.generate({
        prompt: 'city',
        request: JSON.stringify({ model }),
        n: 6,
      });

      expect(stub.generate).toHaveBeenCalledWith(
        {
          model,
          input: { messages: [{ role: 'user', content: [{ text: 'city' }] }] },
          parameters: { n: 6 },
        },
        undefined,
        DEFAULT_IMAGE_TIMEOUT_MS,
      );
      expect(result.meta.model).toBe(model);
    },
  );

  it.each([
    '  ',
    'wan2.7-image-pro',
    'wan2.6-image',
    'wanx2.1-t2i-turbo',
    'z-image-turbo',
    'custom',
    'qwen-image-edit-plus',
    'qwen-image-max',
    'qwen-image-2.0-pro-preview',
    'qwen-image-3.0-2028-01-01',
    'qwen-image-3.5-pro',
  ])('rejects unsupported %j in both flags and native requests before upload', async (model) => {
    const deps = makeDeps();
    const svc = new ImageService(deps);
    const request = JSON.stringify({ model });
    expect(findImageCapability(model)).toBeUndefined();
    for (const input of [
      { prompt: 'city', model },
      { request: JSON.stringify({ model, input: { messages: [] } }) },
      { prompt: 'edit', image: './src.png', model },
      { prompt: 'edit', image: './src.png', request },
      { prompt: 'edit', image: './src.png', request, model: DEFAULT_IMAGE_MODEL },
      { prompt: 'city', model, request: JSON.stringify({ model: DEFAULT_IMAGE_MODEL }) },
    ]) {
      await expect(svc.generate(input), JSON.stringify(input)).rejects.toMatchObject({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
      });
    }
    expect(deps.assetPolicy.resolve).not.toHaveBeenCalled();
    expect(deps.client.generate).not.toHaveBeenCalled();
  });
});

describe('ImageService.buildRequest — edit mode via --image', () => {
  it.each(supportedModels)(
    'uses the native edit message and upload policy for %s',
    async (model) => {
      const uploadTemp = vi.fn().mockResolvedValue('oss://uploaded/image.png');
      const assetPolicy = new AssetPolicy({
        readFileBytes: () => Buffer.from('test'),
        fileExists: () => true,
        uploadTemp,
        readCache: () => null,
        writeCache: () => {},
      });
      const svc = new ImageService(makeDeps({ assetPolicy }));
      const { body, extraHeaders } = await svc.buildRequest({
        model,
        prompt: 'edit',
        image: './src.png',
      });

      expect(uploadTemp).toHaveBeenCalledWith({ model, path: './src.png' });
      expect(extraHeaders).toEqual({ 'X-DashScope-OssResourceResolve': 'enable' });
      expect(body).toEqual({
        model,
        input: {
          messages: [
            { role: 'user', content: [{ image: 'oss://uploaded/image.png' }, { text: 'edit' }] },
          ],
        },
      });

      const image = 'https://example.org/a.jpg';
      const remote = await svc.buildRequest({ model, prompt: 'edit', image, size: '2k' });
      expect(uploadTemp).toHaveBeenCalledTimes(1);
      expect(remote.extraHeaders).toBeUndefined();
      expect(remote.body.input).toEqual({
        messages: [{ role: 'user', content: [{ image }, { text: 'edit' }] }],
      });
      expect(remote.body.parameters).toEqual({ size: '2048*2048' });
    },
  );

  it('requires a prompt for --image even when --request supplies the model', async () => {
    const deps = makeDeps();
    await expect(
      new ImageService(deps).buildRequest({
        request: JSON.stringify({ model: DEFAULT_IMAGE_MODEL }),
        image: './src.png',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', exitCode: 4 });
    expect(deps.assetPolicy.resolve).not.toHaveBeenCalled();
  });
});

describe('ImageService — model size and count constraints', () => {
  it.each([
    [DEFAULT_IMAGE_MODEL, '1k', '1024*1024'],
    ['qwen-image-2.1-turbo', '2K', '2048*2048'],
    ['qwen-image-2.0', '1K', '1024*1024'],
    ['qwen-image-2.0-pro-2026-06-22', '2K', '2048*2048'],
    [DEFAULT_IMAGE_MODEL, '4096*512', '4096*512'],
    ['qwen-image-3.5', '512*4096', '512*4096'],
    [DEFAULT_IMAGE_MODEL, '512*512', '512*512'],
  ])('maps %s --size %s to %s without losing native options', async (model, size, expected) => {
    const svc = new ImageService(makeDeps());
    const { body } = await svc.buildRequest({
      model,
      size,
      prompt: 'x',
      request: '{"parameters":{"seed":7}}',
    });
    expect(body.parameters).toEqual({ size: expected, seed: 7 });
  });

  it.each([
    { model: DEFAULT_IMAGE_MODEL, size: '4K' },
    { model: DEFAULT_IMAGE_MODEL, size: '2049*2048' },
    { model: 'qwen-image-2.1-pro', size: '512*511' },
    { model: DEFAULT_IMAGE_MODEL, size: '4097*512' },
    { model: 'qwen-image-3.5', size: '512*4097', image: './src.png' },
    { model: DEFAULT_IMAGE_MODEL, size: '0*100' },
    { model: DEFAULT_IMAGE_MODEL, size: '4K', image: './src.png' },
    { model: 'qwen-image-2.0-pro', n: 7, image: './src.png' },
  ])('rejects $model invalid options before upload, %#', async (input) => {
    const deps = makeDeps();
    await expect(
      new ImageService(deps).buildRequest({ prompt: 'x', ...input }),
    ).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
    });
    expect(deps.assetPolicy.resolve).not.toHaveBeenCalled();
  });

  it('reports mapped dimensions and prefers the actual dimensions of an edit', async () => {
    const svc = new ImageService(makeDeps());
    const qwen = await svc.generate({ prompt: 'city', size: '1K' });
    expect(qwen.meta.usage).toEqual({ width: 1024, height: 1024 });
    const client = makeClient({ usage: { size: '2985*1405' } }).client;
    const edit = await new ImageService(makeDeps({ client })).generate({
      prompt: 'city',
      image: './x.png',
      size: '2K',
    });
    expect(edit.meta.usage).toEqual({ width: 2985, height: 1405 });
  });
});

describe('ImageService.buildRequest — tier 3 passthrough & conflicts', () => {
  it('passes through transparent generation and consistent editing with the new default', async () => {
    const svc = new ImageService(makeDeps());
    const prompt = 'a badge on a transparent background';
    const generated = await svc.buildRequest({
      prompt,
      request: '{"parameters":{"force_rgba":true}}',
    });
    expect(generated.body).toEqual({
      model: 'qwen-image-3.5',
      input: { messages: [{ role: 'user', content: [{ text: prompt }] }] },
      parameters: { force_rgba: true },
    });

    const image = 'https://example.org/previous.png';
    const edit = {
      input: { messages: [{ role: 'user', content: [{ image }, { text: 'change the title' }] }] },
      parameters: { consistent_edit: true },
    };
    const edited = await svc.buildRequest({ request: JSON.stringify(edit) });
    expect(edited.body).toEqual({ model: 'qwen-image-3.5', ...edit });
  });

  it.each([null, 'native', false, 1, []])(
    'preserves non-object parameters %j unless merging flags',
    async (parameters) => {
      const svc = new ImageService(makeDeps());
      const request = JSON.stringify({ input: { messages: [] }, parameters });
      expect((await svc.buildRequest({ request })).body.parameters).toEqual(parameters);
      for (const input of [{ size: '2K' }, { n: 1 }]) {
        await expect(svc.buildRequest({ request, ...input })).rejects.toMatchObject({
          code: 'INVALID_ARGUMENT',
          exitCode: 4,
          message: expect.stringContaining('parameters'),
        });
      }
    },
  );

  it('keeps native size fields intact and rejects overlapping flags', async () => {
    const svc = new ImageService(makeDeps());
    const request = JSON.stringify({
      model: 'qwen-image-3.0',
      input: { messages: [] },
      parameters: { size: 'native', n: 20 },
    });
    expect((await svc.buildRequest({ request })).body).toEqual(JSON.parse(request));
    for (const input of [{ size: '2K' }, { n: 1 }, { image: './src.png' }]) {
      await expect(svc.buildRequest({ request, ...input })).rejects.toMatchObject({
        code: 'PARAM_LAYER_CONFLICT',
      });
    }
  });

  it('passes a --request body through unchanged when no flags collide', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({
      request:
        '{"input":{"messages":[{"role":"user","content":[{"text":"hi"}]}]},"parameters":{"seed":123}}',
    });

    expect((body.parameters as Record<string, unknown>).seed).toBe(123);
    expect(body.input).toBeDefined();
  });

  it('lets --model override request.model while keeping other keys', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({
      model: 'qwen-image-2.0-pro',
      request: '{"model":"qwen-image-2.0","input":{"messages":[]}}',
    });

    expect(body).toEqual({ model: 'qwen-image-2.0-pro', input: { messages: [] } });
  });

  it('honors request.model when --model is absent (does not fall back to default)', async () => {
    const svc = new ImageService(makeDeps());

    const { model, body } = await svc.buildRequest({
      request: '{"model":"qwen-image-2.1-turbo","input":{"messages":[]}}',
    });

    expect(model).toBe('qwen-image-2.1-turbo');
    expect(body.model).toBe('qwen-image-2.1-turbo');
  });

  it('rejects a prompt together with request.input (exit 4)', async () => {
    const svc = new ImageService(makeDeps());

    await expect(
      svc.buildRequest({ prompt: 'x', request: '{"input":{"messages":[]}}' }),
    ).rejects.toMatchObject({ exitCode: 4 });
  });

  it('rejects when neither a prompt nor a --request is supplied (exit 4)', async () => {
    const svc = new ImageService(makeDeps());

    await expect(svc.buildRequest({})).rejects.toMatchObject({ exitCode: 4 });
  });

  it('rejects a --size that duplicates a request parameters.size (exit 4)', async () => {
    const svc = new ImageService(makeDeps());

    await expect(
      svc.buildRequest({
        prompt: 'x',
        size: '1024*1024',
        request: '{"parameters":{"size":"512*512"}}',
      }),
    ).rejects.toMatchObject({ exitCode: 4 });
  });

  it('does not construct input from the prompt when request already supplies it', async () => {
    const svc = new ImageService(makeDeps());

    const { body } = await svc.buildRequest({
      request: '{"input":{"messages":[{"role":"user","content":[{"text":"only"}]}]}}',
    });

    const messages = (body.input as { messages: unknown[] }).messages;
    expect(messages).toHaveLength(1);
  });
});

describe('ImageService.extractUrls', () => {
  it('reads image URLs from output.choices[].message.content[].image', () => {
    const svc = new ImageService(makeDeps());

    const urls = svc.extractUrls({
      output: {
        choices: [
          { message: { content: [{ image: 'https://mock-api.test.qianwenai.com/a.png' }] } },
          { message: { content: [{ image: 'https://mock-api.test.qianwenai.com/b.png' }] } },
        ],
      },
    });

    expect(urls).toEqual([
      'https://mock-api.test.qianwenai.com/a.png',
      'https://mock-api.test.qianwenai.com/b.png',
    ]);
  });

  it('falls back to the legacy output.results[].url shape', () => {
    const svc = new ImageService(makeDeps());

    const urls = svc.extractUrls({
      output: { results: [{ url: 'https://mock-api.test.qianwenai.com/c.png' }] },
    });

    expect(urls).toEqual(['https://mock-api.test.qianwenai.com/c.png']);
  });

  it('returns an empty list when the response carries no image fields', () => {
    const svc = new ImageService(makeDeps());

    expect(svc.extractUrls({ output: {} })).toEqual([]);
    expect(svc.extractUrls({})).toEqual([]);
  });

  it('skips non-string and empty image entries', () => {
    const svc = new ImageService(makeDeps());

    const urls = svc.extractUrls({
      output: {
        choices: [
          { message: { content: [{ image: '' }, { image: 42 }, { text: 'no image here' }] } },
          { message: { content: [{ image: 'https://mock-api.test.qianwenai.com/d.png' }] } },
        ],
      },
    });

    expect(urls).toEqual(['https://mock-api.test.qianwenai.com/d.png']);
  });
});

describe('ImageService.generate — synchronous download path', () => {
  const upstream = {
    request_id: 'req-99',
    output: {
      choices: [
        { message: { content: [{ image: 'https://mock-api.test.qianwenai.com/a.png' }] } },
        { message: { content: [{ image: 'https://mock-api.test.qianwenai.com/b.png' }] } },
      ],
    },
  };

  it('sends the assembled body to the client', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    await svc.generate({ prompt: 'city' });

    const sent = stub.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent.input).toEqual({
      messages: [{ role: 'user', content: [{ text: 'city' }] }],
    });
  });

  it('raises the per-request timeout past the transport 60s default and honours --timeout', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    // qwen-image is synchronous and slow at high resolution; the request timeout
    // must be raised or the shared 60s transport default aborts before the URL.
    await svc.generate({ prompt: 'city' });
    expect(stub.generate.mock.calls[0]![2]).toBe(DEFAULT_IMAGE_TIMEOUT_MS);

    stub.generate.mockClear();
    await svc.generate({ prompt: 'city', timeoutMs: 123456 });
    expect(stub.generate.mock.calls[0]![2]).toBe(123456);
  });

  it('downloads every extracted URL and normalizes artifacts to {url, path}', async () => {
    const stub = makeClient(upstream);
    const dl = makeDownloader();
    const svc = new ImageService(makeDeps({ client: stub.client, downloader: dl.downloader }));

    const env = await svc.generate({ prompt: 'city' });

    expect(dl.download).toHaveBeenCalledTimes(2);
    expect((env.data as { images: unknown[] }).images).toEqual([
      { index: 1, url: 'https://mock-api.test.qianwenai.com/a.png', path: 'downloads/img-0.png' },
      { index: 2, url: 'https://mock-api.test.qianwenai.com/b.png', path: 'downloads/img-1.png' },
    ]);
  });

  it('threads --out through to the downloader', async () => {
    const stub = makeClient(upstream);
    const dl = makeDownloader();
    const svc = new ImageService(makeDeps({ client: stub.client, downloader: dl.downloader }));

    await svc.generate({ prompt: 'city', out: 'pics/' });

    expect(dl.download.mock.calls[0]![2]).toBe('pics/');
  });

  it('passes a png fallback extension so an extensionless --out is saved as .png', async () => {
    const stub = makeClient(upstream);
    const dl = makeDownloader();
    const svc = new ImageService(makeDeps({ client: stub.client, downloader: dl.downloader }));

    await svc.generate({ prompt: 'city', out: 'apple' });

    expect(dl.download.mock.calls[0]![3]).toBe('png');
  });

  it('exposes only the normalized images[] in data, not the raw upstream output', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    const env = await svc.generate({ prompt: 'city' });

    expect('output' in (env.data as Record<string, unknown>)).toBe(false);
    expect('request_id' in (env.data as Record<string, unknown>)).toBe(false);
    expect(Object.keys(env.data as Record<string, unknown>)).toEqual(['images']);
  });

  it('maps the upstream request_id into meta.request_id', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    const env = await svc.generate({ prompt: 'city' });

    expect(env.meta.request_id).toBe('req-99');
  });

  it('omits meta.request_id when the upstream has none', async () => {
    const stub = makeClient({ output: { results: [] } });
    const svc = new ImageService(makeDeps({ client: stub.client }));

    const env = await svc.generate({ prompt: 'city' });

    expect('request_id' in env.meta).toBe(false);
  });

  it('reports image_count metering in meta.usage and no token fields', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    const env = await svc.generate({ prompt: 'city' });

    expect(env.meta.usage).toEqual({ image_count: 2 });
  });

  it('adds width/height to meta.usage when a --size is supplied', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    const env = await svc.generate({ prompt: 'city', size: '2048*2048' });

    expect(env.meta.usage).toEqual({ image_count: 2, width: 2048, height: 2048 });
  });
});

describe('ImageService.generate — b64 and download-disabled paths', () => {
  const upstream = {
    request_id: 'req-b64',
    output: { results: [{ url: 'https://mock-api.test.qianwenai.com/a.png' }] },
  };

  it('encodes bytes locally as base64 and omits path in b64 mode', async () => {
    const stub = makeClient(upstream);
    const dl = makeDownloader();
    const svc = new ImageService(makeDeps({ client: stub.client, downloader: dl.downloader }));

    const env = await svc.generate({ prompt: 'city', responseFormat: 'b64' });

    const images = (env.data as { images: Array<Record<string, unknown>> }).images;
    expect(dl.download).not.toHaveBeenCalled();
    expect(images).toHaveLength(1);
    expect(images[0]!.index).toBe(1);
    expect(images[0]!.url).toBe('https://mock-api.test.qianwenai.com/a.png');
    expect('path' in images[0]!).toBe(false);
    expect(typeof images[0]!.b64).toBe('string');
    expect((images[0]!.b64 as string).length).toBeGreaterThan(0);
  });

  it('normalizes artifacts to {url} only and touches neither fs nor network when download is disabled', async () => {
    const stub = makeClient(upstream);
    const dl = makeDownloader();
    const svc = new ImageService(makeDeps({ client: stub.client, downloader: dl.downloader }));

    const env = await svc.generate({ prompt: 'city', download: false });

    const images = (env.data as { images: Array<Record<string, unknown>> }).images;
    expect(dl.download).not.toHaveBeenCalled();
    expect(images).toEqual([{ index: 1, url: 'https://mock-api.test.qianwenai.com/a.png' }]);
  });
});

describe('ImageService.generate — OSS resolve header propagation', () => {
  const upstream = {
    request_id: 'r-oss',
    output: {
      choices: [{ message: { content: [{ image: 'https://mock-api.test.qianwenai.com/o.png' }] } }],
    },
  };

  it('forwards the OSS resolve header to the client for an oss:// edit asset', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(
      makeDeps({
        client: stub.client,
        assetPolicy: makeOssAssetPolicy('oss://qwen-uploads/20260610/src.png'),
      }),
    );

    await svc.generate({ prompt: 'edit', image: './src.png' });

    const headers = stub.generate.mock.calls[0]![1] as Record<string, string> | undefined;
    expect(headers?.['X-DashScope-OssResourceResolve']).toBe('enable');
  });

  it('omits the resolve header for pure text-to-image generation', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    await svc.generate({ prompt: 'a city' });

    const headers = stub.generate.mock.calls[0]![1] as Record<string, string> | undefined;
    expect(headers?.['X-DashScope-OssResourceResolve']).toBeUndefined();
  });

  it('omits the resolve header for a public-URL edit asset', async () => {
    const stub = makeClient(upstream);
    const svc = new ImageService(makeDeps({ client: stub.client }));

    await svc.generate({ prompt: 'edit', image: 'https://mock-api.test.qianwenai.com/src.png' });

    const headers = stub.generate.mock.calls[0]![1] as Record<string, string> | undefined;
    expect(headers?.['X-DashScope-OssResourceResolve']).toBeUndefined();
  });
});
