// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/**
 * Unit tests for MusicService — assembly of native HappyShrimp and
 * Fun-Music bodies, asynchronous polling, streaming, audio download, and the
 * site-availability guard on the generate path.
 *
 * Real base collaborators are injected (parsing, conflict detection, resolver,
 * registry, envelope, guard); only the synthesis client and downloader are
 * substituted.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import {
  MusicService,
  DEFAULT_MUSIC_MODEL,
  DEFAULT_MUSIC_TIMEOUT_MS,
  registerMusicMappings,
  type MusicServiceDeps,
} from '../../src/services/music-service.js';
import { RequestPayloadParser } from '../../src/services/request-payload-parser.js';
import { LayerConflictDetector } from '../../src/services/layer-conflict-detector.js';
import { DefaultModelResolver } from '../../src/services/default-model-resolver.js';
import { MappingRegistry } from '../../src/api/providers/mapping-registry.js';
import { InvocationEnvelope } from '../../src/services/invocation-envelope.js';
import { SiteAvailabilityGuard } from '../../src/services/site-availability.js';
import type { MusicClient } from '../../src/api/providers/dashscope/music-client.js';
import type { ImageDownloader } from '../../src/services/image-downloader.js';
import { AsyncWaiter } from '../../src/services/async-waiter.js';
import { TaskService } from '../../src/services/task-service.js';
import { TaskClient } from '../../src/api/providers/dashscope/task-client.js';
import type { DashScopeTransport } from '../../src/api/providers/dashscope/transport.js';
import { CliError } from '../../src/utils/errors.js';

const AUDIO_URL = 'https://mock-api.test.qianwenai.com/song.mp3';

function makeParser(): RequestPayloadParser {
  return new RequestPayloadParser({
    readFile: () => {
      throw new Error('unexpected readFile');
    },
    readStdin: () => '',
  });
}

function makeResolver(): DefaultModelResolver {
  return new DefaultModelResolver({
    fetchMapping: async () => ({ [`music generate:music`]: DEFAULT_MUSIC_MODEL }),
    readCache: () => null,
    writeCache: () => {},
  });
}

/**
 * Build a client whose `generateStream` yields the given SSE events, plus a
 * `generate` stub for the `--no-stream` path.
 */
function makeStreamClient(
  events: Array<Record<string, unknown>>,
  syncResponse: Record<string, unknown> = { output: { audio: { url: AUDIO_URL } } },
): {
  client: MusicClient;
  generateStream: ReturnType<typeof vi.fn>;
  generate: ReturnType<typeof vi.fn>;
} {
  const generateStream = vi.fn(async function* () {
    for (const event of events) yield event;
  });
  const generate = vi.fn().mockResolvedValue(syncResponse);
  return {
    client: { generateStream, generate } as unknown as MusicClient,
    generateStream,
    generate,
  };
}

function makeDownloader(): { downloader: ImageDownloader; download: ReturnType<typeof vi.fn> } {
  const download = vi.fn(async (_url: string, index: number) => `downloads/music-${index}.mp3`);
  return {
    downloader: {
      download,
      writeBytes: vi.fn((_bytes: Uint8Array, index: number) => `downloads/music-${index}.mp3`),
      inferFileName: vi.fn(() => 'x.mp3'),
      fetchBytes: vi.fn(async () => new Uint8Array([1])),
    } as unknown as ImageDownloader,
    download,
  };
}

function makeDownloaderWithBytes(): {
  downloader: ImageDownloader;
  download: ReturnType<typeof vi.fn>;
  writeBytes: ReturnType<typeof vi.fn>;
} {
  const download = vi.fn(async (_url: string, index: number) => `downloads/music-${index}.mp3`);
  const writeBytes = vi.fn((_bytes: Uint8Array, index: number) => `downloads/music-${index}.mp3`);
  return {
    downloader: {
      download,
      writeBytes,
      inferFileName: vi.fn(() => 'x.mp3'),
      fetchBytes: vi.fn(async () => new Uint8Array([1])),
    } as unknown as ImageDownloader,
    download,
    writeBytes,
  };
}

function makeGuard(site = 'qianwen'): SiteAvailabilityGuard {
  return new SiteAvailabilityGuard({
    site: () => site,
    availableSites: new Set(['qianwen']),
    command: 'music generate',
  });
}

function makeRegistry(): MappingRegistry {
  const registry = new MappingRegistry();
  registerMusicMappings(registry);
  return registry;
}

function makeHappyShrimp(...responses: unknown[]) {
  const request = vi.fn(async () => {
    if (!responses.length) throw new Error('unexpected API call');
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const client = new TaskClient({ transport: { request } as unknown as DashScopeTransport });
  let time = 0;
  const tasks = new TaskService({
    client,
    envelope: new InvocationEnvelope(),
    waiter: new AsyncWaiter({
      sleep: async (ms) => {
        time += ms;
      },
      now: () => time,
    }),
  });
  return { client, tasks, request };
}

function makeDeps(overrides: Partial<MusicServiceDeps> = {}): MusicServiceDeps {
  return {
    parser: makeParser(),
    conflictDetector: new LayerConflictDetector(),
    modelResolver: makeResolver(),
    registry: makeRegistry(),
    envelope: new InvocationEnvelope(),
    happyShrimp: makeHappyShrimp(),
    client: makeStreamClient([
      { requestId: 'r-1', audioData: 'YWJj', finishReason: 'null' },
      { requestId: 'r-1', url: AUDIO_URL, finishReason: 'stop', usage: { duration: 30 } },
    ]).client,
    downloader: makeDownloader().downloader,
    guard: makeGuard(),
    context: () => ({ site: 'qianwen', account: 'QIANWEN_API_KEY' }),
    ...overrides,
  };
}

describe('MusicService.buildRequest — tier 0 / tier 1', () => {
  it('wraps a bare prompt into input.prompt with the default model', async () => {
    const svc = new MusicService(makeDeps());

    const { model, body } = await svc.buildRequest({ prompt: '轻快的钢琴曲' });

    expect(model).toBe('happyshrimp-2.0');
    expect(body.model).toBe(DEFAULT_MUSIC_MODEL);
    expect(body.input).toEqual({ prompt: '轻快的钢琴曲' });
  });

  it('honours an explicit --model over the default', async () => {
    const svc = new MusicService(makeDeps());

    const { model } = await svc.buildRequest({ prompt: 'x', model: 'fun-music-v2' });

    expect(model).toBe('fun-music-v2');
  });

  it('preserves native lyrics/instrumental fields from --request verbatim', async () => {
    const svc = new MusicService(makeDeps());

    const { body } = await svc.buildRequest({
      request:
        '{"model":"fun-music-v1","input":{"lyrics":"[verse]清晨的风","is_instrumental":true}}',
    });

    const input = body.input as Record<string, unknown>;
    expect(input.lyrics).toBe('[verse]清晨的风');
    expect(input.is_instrumental).toBe(true);
    expect(body).not.toHaveProperty('parameters');
  });

  it('rejects an empty invocation with neither prompt nor --request', async () => {
    const svc = new MusicService(makeDeps());

    await expect(svc.buildRequest({})).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
      exitCode: 4,
    });
  });

  it('rejects combining a prompt with request.input', async () => {
    const svc = new MusicService(makeDeps());

    await expect(
      svc.buildRequest({ prompt: 'x', request: '{"input":{"prompt":"y"}}' }),
    ).rejects.toMatchObject({ exitCode: 4 });
  });
});

describe('MusicService.extractUrls', () => {
  it('reads output.audio.url', () => {
    const svc = new MusicService(makeDeps());
    expect(svc.extractUrls({ output: { audio: { url: AUDIO_URL } } })).toEqual([AUDIO_URL]);
  });

  it('reads a scalar output.audio string url', () => {
    const svc = new MusicService(makeDeps());
    expect(svc.extractUrls({ output: { audio: AUDIO_URL } })).toEqual([AUDIO_URL]);
  });

  it('returns an empty list when no audio url is present', () => {
    const svc = new MusicService(makeDeps());
    expect(svc.extractUrls({ output: {} })).toEqual([]);
  });
});

describe('MusicService.generate — Fun-Music SSE streaming', () => {
  it('raises the site-not-available error before building or requesting', async () => {
    const svc = new MusicService(makeDeps({ guard: makeGuard('other-site') }));

    await expect(svc.generate({ model: 'fun-music-v1', prompt: 'x' })).rejects.toMatchObject({
      exitCode: 4,
    });
  });

  it('streams over SSE and downloads the terminal audio url', async () => {
    const { downloader, download } = makeDownloader();
    const { client, generateStream, generate } = makeStreamClient([
      { audioData: 'YWJj', finishReason: 'null' },
      { requestId: 'r-9', url: AUDIO_URL, finishReason: 'stop', usage: { duration: 30 } },
    ]);
    const svc = new MusicService(makeDeps({ client, downloader }));

    const envelope = await svc.generate({ model: 'fun-music-v1', prompt: 'x' });

    expect(generateStream).toHaveBeenCalledTimes(1);
    expect(generate).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(1);
    const audio = (envelope.data as Record<string, unknown>).audio as Record<string, unknown>;
    expect(audio.url).toBe(AUDIO_URL);
    expect(audio.path).toBe('downloads/music-0.mp3');
    expect(envelope.meta.request_id).toBe('r-9');
  });

  it('reconstructs audio from base64 chunks when only interim frames arrive', async () => {
    const { downloader, download, writeBytes } = makeDownloaderWithBytes();
    const { client } = makeStreamClient([
      { audioData: Buffer.from('hello').toString('base64'), finishReason: 'null' },
      { audioData: Buffer.from('world').toString('base64'), finishReason: 'stop' },
    ]);
    const svc = new MusicService(makeDeps({ client, downloader }));

    const envelope = await svc.generate({ model: 'fun-music-v1', prompt: 'x' });

    expect(download).not.toHaveBeenCalled();
    expect(writeBytes).toHaveBeenCalledTimes(1);
    const writtenBytes = writeBytes.mock.calls[0]![0] as Uint8Array;
    expect(Buffer.from(writtenBytes).toString('utf-8')).toBe('helloworld');
    const audio = (envelope.data as Record<string, unknown>).audio as Record<string, unknown>;
    expect(audio.path).toBe('downloads/music-0.mp3');
  });

  it('skips download when download is false and returns url-only artifacts', async () => {
    const { downloader, download } = makeDownloader();
    const svc = new MusicService(makeDeps({ downloader }));

    const envelope = await svc.generate({ model: 'fun-music-v1', prompt: 'x', download: false });

    expect(download).not.toHaveBeenCalled();
    const audio = (envelope.data as Record<string, unknown>).audio as Record<string, unknown>;
    expect(audio.url).toBe(AUDIO_URL);
    expect('path' in audio).toBe(false);
  });

  it('forwards --out to the downloader', async () => {
    const { downloader, download } = makeDownloader();
    const svc = new MusicService(makeDeps({ downloader }));

    await svc.generate({ model: 'fun-music-v1', prompt: 'x', out: 'travel.mp3' });

    expect(download.mock.calls[0]![2]).toBe('travel.mp3');
  });

  it.each([
    { name: 'empty stream', events: [] },
    { name: 'stop without audio', events: [{ finishReason: 'stop' }] },
    { name: 'missing URL', events: [{ url: ' ', finishReason: 'stop' }] },
    { name: 'empty decoded audio', events: [{ audioData: ' ', finishReason: 'stop' }] },
  ])('rejects $name without writing a file', async ({ events }) => {
    const { client } = makeStreamClient(events);
    const { downloader, download, writeBytes } = makeDownloaderWithBytes();
    const svc = new MusicService(makeDeps({ client, downloader }));

    await expect(svc.generate({ model: 'fun-music-v1', prompt: 'x' })).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      exitCode: 1,
      message: expect.stringContaining('audio'),
    });
    expect(download).not.toHaveBeenCalled();
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('rejects a chunk-only stream when downloads are disabled and no URL is available', async () => {
    const { client } = makeStreamClient([{ audioData: 'YWJj', finishReason: 'stop' }]);
    const { downloader, writeBytes } = makeDownloaderWithBytes();
    const svc = new MusicService(makeDeps({ client, downloader }));

    await expect(
      svc.generate({ model: 'fun-music-v1', prompt: 'x', download: false }),
    ).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
    });
    expect(writeBytes).not.toHaveBeenCalled();
  });

  it('enriches a stream stall (NETWORK_ERROR) with an actionable timeout hint', async () => {
    const generateStream = vi.fn(async function* () {
      // Simulate the transport aborting on an inactivity stall before any frame.
      throw new CliError({
        code: 'NETWORK_ERROR',
        message: 'Request stalled: the server sent no response for 300000ms',
        exitCode: 3,
      });
      yield {} as never;
    });
    const client = { generateStream, generate: vi.fn() } as unknown as MusicClient;
    const svc = new MusicService(makeDeps({ client }));

    await expect(svc.generate({ model: 'fun-music-v1', prompt: 'x' })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      hint: expect.stringContaining('--timeout'),
    });
  });

  it('forwards the per-request timeout to the stream (only bounds the connection open)', async () => {
    const { client, generateStream } = makeStreamClient([{ url: AUDIO_URL, finishReason: 'stop' }]);
    const svc = new MusicService(makeDeps({ client }));

    await svc.generate({ model: 'fun-music-v1', prompt: 'x' });
    expect(generateStream.mock.calls[0]![2]).toBe(DEFAULT_MUSIC_TIMEOUT_MS);

    generateStream.mockClear();
    await svc.generate({ model: 'fun-music-v1', prompt: 'x', timeoutMs: 123456 });
    expect(generateStream.mock.calls[0]![2]).toBe(123456);
  });
});

describe('MusicService.generate — blocking (--no-stream)', () => {
  it('rejects an empty output without downloading', async () => {
    const { client } = makeStreamClient([], { output: {} });
    const { downloader, download } = makeDownloader();
    const svc = new MusicService(makeDeps({ client, downloader }));

    await expect(
      svc.generate({ model: 'fun-music-v1', prompt: 'x', stream: false }),
    ).rejects.toMatchObject({
      code: 'UPSTREAM_ERROR',
      exitCode: 1,
      message: expect.stringContaining('audio'),
    });
    expect(download).not.toHaveBeenCalled();
  });

  it('uses the one-shot generate() and raises the request timeout', async () => {
    const { client, generate } = makeStreamClient([], {
      request_id: 'r-1',
      output: { audio: { url: AUDIO_URL } },
    });
    const svc = new MusicService(makeDeps({ client }));

    await svc.generate({ model: 'fun-music-v1', prompt: 'x', stream: false });
    expect(generate.mock.calls[0]![2]).toBe(DEFAULT_MUSIC_TIMEOUT_MS);

    generate.mockClear();
    await svc.generate({ model: 'fun-music-v1', prompt: 'x', stream: false, timeoutMs: 123456 });
    expect(generate.mock.calls[0]![2]).toBe(123456);
  });

  it('downloads the synthesized audio and records the artifact path', async () => {
    const { downloader, download } = makeDownloader();
    const { client } = makeStreamClient([], {
      request_id: 'r-1',
      output: { audio: { url: AUDIO_URL } },
    });
    const svc = new MusicService(makeDeps({ client, downloader }));

    const envelope = await svc.generate({ model: 'fun-music-v1', prompt: 'x', stream: false });

    expect(download).toHaveBeenCalledTimes(1);
    const audio = (envelope.data as Record<string, unknown>).audio as Record<string, unknown>;
    expect(audio.url).toBe(AUDIO_URL);
    expect(audio.path).toBe('downloads/music-0.mp3');
  });
});

describe('HappyShrimp requests', () => {
  it('explicitly disables the audible watermark by default', async () => {
    const svc = new MusicService(makeDeps());
    const plain = await svc.buildRequest({ prompt: '10 秒纯音乐，无人声' });
    expect(plain.body).toEqual({
      model: 'happyshrimp-2.0',
      input: { prompt: '10 秒纯音乐，无人声' },
      parameters: { enable_aigc_watermark: false },
    });
  });

  it.each([true, false])('preserves a native watermark value of %s', async (watermark) => {
    const svc = new MusicService(makeDeps());
    const parameters = { enable_aigc_watermark: watermark, future: true };
    const { body } = await svc.buildRequest({
      request: JSON.stringify({ input: { prompt: '民谣' }, parameters }),
    });
    expect(body.parameters).toEqual(parameters);
  });

  it('merges disjoint native and CLI fields', async () => {
    const svc = new MusicService(makeDeps());
    const ref = { url: 'https://example.org/song.mp3', tags: ['人声'], start_ms: 0, end_ms: 12000 };
    const { body } = await svc.buildRequest({
      request: JSON.stringify({
        input: { prompt: '把音频1的副歌改成轻唱' },
        parameters: { future: true },
      }),
      refAudio: [JSON.stringify(ref), 'https://example.org/other.wav'],
      title: '归途',
      lyrics: '[Chorus]\n一线微光',
      watermark: false,
    });
    expect(body).toEqual({
      model: 'happyshrimp-2.0',
      input: {
        prompt: '把音频1的副歌改成轻唱',
        title: '归途',
        lyrics: '[Chorus]\n一线微光',
        ref_audios: [ref, { url: 'https://example.org/other.wav' }],
      },
      parameters: { future: true, enable_aigc_watermark: false },
    });
  });

  it('accepts Unicode limits, native refs and literal @ lyrics from JSON', async () => {
    const svc = new MusicService(makeDeps());
    const input = {
      prompt: '🎼'.repeat(5000),
      title: '🎵'.repeat(50),
      lyrics: '@not-a-file',
      ref_audios: [{ url: 'https://example.org/music' }],
    };
    const { body } = await svc.buildRequest({
      request: JSON.stringify({ input }),
      watermark: true,
    });
    expect(body.input).toEqual(input);
    expect(body.parameters).toEqual({ enable_aigc_watermark: true });
  });

  it.each([
    { prompt: '  ' },
    { prompt: 'a'.repeat(5001) },
    { title: '🎵'.repeat(51) },
    { lyrics: 'a'.repeat(5001) },
    { lyrics: '@__missing_music_file.txt' },
    { stream: false },
    { audioFormat: 'ogg' },
    { out: 'song.mp3', audioFormat: 'wav' },
    { out: 'song.flac' },
    { model: 'fun-music-v1', wait: false },
    { model: 'fun-music-v1', watermark: false },
    { model: 'fun-music-v1', refAudio: ['x'] },
    { model: 'happyshrimp-1.0' },
    { request: '{"input":{"is_instrumental":true}}' },
    { request: '{"input":[]}' },
    { request: '{"parameters":null}' },
    { request: '{"parameters":{"enable_aigc_watermark":"true"}}' },
    { request: '{"parameters":{"enable_aigc_watermark":null}}' },
    { request: '{"input":{"ref_audios":[{"url":"secret.wav"}]}}' },
    { prompt: undefined, request: '{"input":{"title":"song"}}' },
  ])('rejects invalid combinations before submitting (%#)', async (invalid) => {
    const happyShrimp = makeHappyShrimp();
    const svc = new MusicService(makeDeps({ happyShrimp }));
    await expect(svc.generate({ prompt: 'a', ...invalid })).rejects.toMatchObject({ exitCode: 4 });
    expect(happyShrimp.request).not.toHaveBeenCalled();
  });

  it.each([
    { title: 'x', request: '{"input":{"title":"old"}}' },
    { lyrics: '@unused.txt', request: '{"input":{"lyrics":"old"}}' },
    { refAudio: ['unused.wav'], request: '{"input":{"ref_audios":[]}}' },
    { watermark: false, request: '{"parameters":{"enable_aigc_watermark":true}}' },
  ])('rejects duplicate flag and native fields (%#)', async (input) => {
    const svc = new MusicService(makeDeps());
    await expect(svc.buildRequest({ prompt: 'a', ...input })).rejects.toMatchObject({
      code: 'PARAM_LAYER_CONFLICT',
    });
  });
});

describe('HappyShrimp submission, polling and recovery', () => {
  const task = { task_id: 'song-id' };
  const pending = { output: { ...task, task_status: 'PENDING' } };
  const running = { output: { task_status: 'RUNNING' } };
  const song = {
    ...task,
    task_status: 'SUCCEEDED',
    audio_url: AUDIO_URL,
    raw_audio_url: 'https://example.org/wav',
    title: '小路',
    lyrics: '回家的路',
    timed_lyrics: [{ text: '回家的路', start_ms: 0, end_ms: 3000 }],
  };
  const usage = { song_count: 1 };
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qianwen-song-'));
  });
  afterEach(() => rmSync(dir, { force: true, recursive: true }));

  it('protects the reference file before creating a paid task, including inferred extensions', async () => {
    const bytes = Buffer.alloc(320 * 1024);
    bytes.write('ID3');
    const ref = join(dir, 'demo.mp3');
    writeFileSync(ref, bytes);
    const happyShrimp = makeHappyShrimp();
    const svc = new MusicService(makeDeps({ happyShrimp }));
    await expect(
      svc.generate({
        prompt: '改编',
        refAudio: [JSON.stringify({ url: ref })],
        out: join(dir, 'demo'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(happyShrimp.request).not.toHaveBeenCalled();
    expect(readFileSync(ref)).toEqual(bytes);
  });

  const complete = { request_id: 'req', output: song, usage };

  it('submits once via Async, polls the task and selects WAV by extension', async () => {
    const happyShrimp = makeHappyShrimp(pending, running, complete);
    const { downloader } = makeDownloader();
    const svc = new MusicService(makeDeps({ happyShrimp, downloader }));
    const onSubmitted = vi.fn();
    const out = join(dir, 'song.wav');
    const result = await svc.generate({ prompt: '民谣', out, onSubmitted });
    expect(onSubmitted).toHaveBeenCalledExactlyOnceWith('song-id');
    expect(onSubmitted.mock.invocationCallOrder[0]).toBeLessThan(
      happyShrimp.request.mock.invocationCallOrder[1],
    );
    expect(readFileSync(out)).toEqual(Buffer.from([1]));
    expect(happyShrimp.request).toHaveBeenCalledTimes(3);
    expect(happyShrimp.request).toHaveBeenNthCalledWith(1, {
      path: '/api/v1/services/aigc/music-generation/music-synthesis',
      method: 'POST',
      headers: { 'X-DashScope-Async': 'enable' },
      body: {
        model: 'happyshrimp-2.0',
        input: { prompt: '民谣' },
        parameters: { enable_aigc_watermark: false },
      },
    });
    for (const n of [2, 3])
      expect(happyShrimp.request).toHaveBeenNthCalledWith(n, {
        path: '/api/v1/tasks/song-id',
        method: 'GET',
      });
    expect(downloader.fetchBytes).toHaveBeenCalledExactlyOnceWith(song.raw_audio_url);
    expect(result.meta).toEqual({ model: 'happyshrimp-2.0', request_id: 'req', usage });
    expect(result.data).toMatchObject({
      ...song,
      audio: { format: 'wav', url: song.raw_audio_url },
    });
  });

  it('defaults to MP3 for instrumental results with no lyrics', async () => {
    const happyShrimp = makeHappyShrimp(pending, {
      output: { task_status: 'SUCCEEDED', audio_url: AUDIO_URL },
    });
    const { downloader } = makeDownloader();
    const result = await new MusicService(makeDeps({ happyShrimp, downloader })).generate({
      prompt: '纯音乐',
      out: dir,
    });
    expect(downloader.fetchBytes).toHaveBeenCalledExactlyOnceWith(AUDIO_URL);
    expect(result.data).toMatchObject({
      task_id: 'song-id',
      audio: { format: 'mp3', url: AUDIO_URL, path: join(dir, 'music-song-id.mp3') },
    });
    expect(result.data).not.toHaveProperty('lyrics');
  });

  it.each([true, false])(
    'returns a reusable ID on timeout or --no-wait (wait=%s)',
    async (wait) => {
      const happyShrimp = makeHappyShrimp(pending, running);
      const { downloader } = makeDownloader();
      const result = await new MusicService(makeDeps({ happyShrimp, downloader })).generate({
        prompt: 'x',
        wait,
        timeoutMs: 1,
        audioFormat: 'wav',
      });
      expect(happyShrimp.request).toHaveBeenCalledTimes(wait ? 2 : 1);
      expect(result.data).toMatchObject({
        ...task,
        task_status: wait ? 'RUNNING' : 'PENDING',
        hint: expect.stringContaining('task get song-id --out song.wav'),
      });
      expect(downloader.fetchBytes).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ output: { task_status: 'FAILED', code: 'Rejected', message: 'Failure' } }, 'Rejected'],
    [{ output: { task_status: 'CANCELED' } }, 'TASK_FAILED'],
    [{ output: { task_status: 'UNKNOWN' } }, 'TASK_UNKNOWN'],
    [{ output: { task_status: 'SUCCEEDED' } }, 'MUSIC_AUDIO_UNAVAILABLE'],
    [
      new CliError({ code: 'NETWORK_ERROR', message: 'Network failed', exitCode: 3 }),
      'NETWORK_ERROR',
    ],
  ])('preserves ID on a failed job or poll (%#)', async (response, code) => {
    const happyShrimp = makeHappyShrimp(pending, response);
    await expect(
      new MusicService(makeDeps({ happyShrimp })).generate({ prompt: 'x' }),
    ).rejects.toMatchObject({ code, hint: expect.stringContaining('task get song-id') });
    expect(happyShrimp.request).toHaveBeenCalledTimes(2);
  });

  it('rejects a submission without a task ID and never resubmits', async () => {
    const happyShrimp = makeHappyShrimp({ output: { task_status: 'PENDING' } });
    await expect(
      new MusicService(makeDeps({ happyShrimp })).generate({ prompt: 'x', wait: false }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect(happyShrimp.request).toHaveBeenCalledTimes(1);
  });
});
