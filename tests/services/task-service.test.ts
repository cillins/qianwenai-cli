// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/**
 * Unit tests for TaskService — single-query normalization for `task get`, and
 * the reusable waitForTask orchestration consumed by async modality commands.
 *
 * Real InvocationEnvelope and AsyncWaiter (with a virtual clock) are injected;
 * only the TaskClient (HTTP) is substituted.
 */
import { describe, it, expect, vi } from 'vitest';
import { TaskService, type TaskServiceDeps } from '../../src/services/task-service.js';
import { AsyncWaiter } from '../../src/services/async-waiter.js';
import { InvocationEnvelope } from '../../src/services/invocation-envelope.js';
import { musicFileFormat } from '../../src/services/music-output.js';
import { TaskClient } from '../../src/api/providers/dashscope/task-client.js';
import type { DashScopeTransport } from '../../src/api/providers/dashscope/transport.js';
import { TranscriptFetcher } from '../../src/services/transcript.js';

function transcriptFetcher(text?: string): TranscriptFetcher {
  return new TranscriptFetcher({
    fetchText: async () => {
      if (text === undefined) throw new Error('no transcript');
      return JSON.stringify({ transcripts: [{ text }] });
    },
  });
}

function realClient(responses: Array<Record<string, unknown>>): {
  client: TaskClient;
  request: ReturnType<typeof vi.fn>;
} {
  const request = vi.fn();
  for (const r of responses) request.mockResolvedValueOnce(r);
  const transport = { request, requestRaw: vi.fn() } as unknown as DashScopeTransport;
  return { client: new TaskClient({ transport }), request };
}

function makeWaiter(): AsyncWaiter {
  let clock = 0;
  return new AsyncWaiter({
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  });
}

function makeDeps(overrides: Partial<TaskServiceDeps> = {}): TaskServiceDeps {
  return {
    client: realClient([{ output: {} }]).client,
    waiter: makeWaiter(),
    envelope: new InvocationEnvelope(),
    ...overrides,
  };
}

describe('TaskService.get', () => {
  it('does not report a successful music result when both URLs are unusable', async () => {
    const { client } = realClient([
      { output: { task_status: 'SUCCEEDED', audio_url: 'file:///a.mp3', raw_audio_url: '' } },
    ]);
    const service = new TaskService(makeDeps({ client }));
    await expect(service.get('song-0')).rejects.toMatchObject({
      code: 'MUSIC_AUDIO_UNAVAILABLE',
      message: expect.stringContaining('song-0'),
    });
  });

  it('returns both HappyShrimp formats, title, timed lyrics and usage without an implicit download', async () => {
    const output = {
      task_id: 'song-1',
      task_status: 'SUCCEEDED',
      title: '晨光',
      lyrics: '[Verse]\n清晨',
      timed_lyrics: [
        { text: '清晨', start_ms: 1200, end_ms: 5500, confidence: 0.93, estimated: false },
      ],
      audio_url: 'https://media.example/one?sig=1',
      raw_audio_url: 'https://media.example/two?sig=2',
    };
    const usage = { song_count: 1, ref_audio_count: 0, output_audio_duration: 152.4 };
    const { client } = realClient([{ output, usage }]);
    const download = vi.fn();
    const service = new TaskService(
      makeDeps({ client, assetDownloader: { supports: () => true, download } }),
    );
    const result = await service.get('song-1');
    expect(result.data).toEqual({ ...output, type: 'music' });
    expect(result.meta.usage).toEqual(usage);
    expect(download).not.toHaveBeenCalled();
  });

  it('keeps a missing or unsafe MP3 link distinct from a valid instrumental WAV', async () => {
    const raw_audio_url = 'https://media.example/wav';
    const { client } = realClient([
      { output: { task_status: 'SUCCEEDED', audio_url: 'file:///local.mp3', raw_audio_url } },
    ]);
    const service = new TaskService(makeDeps({ client }));
    const result = await service.get('song-2');
    expect(result.data).toEqual({
      type: 'music',
      task_id: 'song-2',
      task_status: 'SUCCEEDED',
      raw_audio_url,
    });
  });

  it('queries the client once and normalizes the status into data', async () => {
    const { client, request } = realClient([
      {
        request_id: 'q-1',
        output: {
          task_id: 'abc',
          task_status: 'SUCCEEDED',
          results: [{ url: 'https://mock-api.test.qianwenai.com/out.mp4' }],
        },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('abc');

    expect(request).toHaveBeenCalledTimes(1);
    expect((env.data as { task_status: string }).task_status).toBe('SUCCEEDED');
    expect((env.data as { type: string }).type).toBe('video');
    expect((env.data as { video_url: string }).video_url).toBe(
      'https://mock-api.test.qianwenai.com/out.mp4',
    );
    expect('urls' in env.data).toBe(false);
  });

  it('exposes only the normalized PRD fields, dropping the raw upstream output', async () => {
    const upstream = {
      request_id: 'q-2',
      output: { task_id: 'abc', task_status: 'RUNNING', extra: 'keep-me' },
    };
    const { client } = realClient([upstream]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('abc');

    expect('output' in env.data).toBe(false);
    expect('request_id' in env.data).toBe(false);
    expect(env.data).toEqual({ task_id: 'abc', task_status: 'RUNNING' });
  });

  it('normalizes a Fun-ASR transcription result URL and infers its task type', async () => {
    const transcriptionUrl = 'https://mock-api.test.qianwenai.com/transcription.json';
    const { client } = realClient([
      {
        output: {
          task_id: 'asr-1',
          task_status: 'SUCCEEDED',
          results: [{ transcription_url: transcriptionUrl }],
        },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('asr-1');

    expect(env.data.type).toBe('transcription');
    expect(env.data.transcription_url).toBe(transcriptionUrl);
    expect('urls' in env.data).toBe(false);
  });

  it('attaches a truncated transcript preview for a succeeded transcription', async () => {
    const transcriptionUrl = 'https://mock-api.test.qianwenai.com/transcription.json';
    const { client } = realClient([
      {
        output: {
          task_id: 'asr-2',
          task_status: 'SUCCEEDED',
          results: [{ transcription_url: transcriptionUrl }],
        },
      },
    ]);
    const svc = new TaskService(
      makeDeps({ client, transcriptFetcher: transcriptFetcher('字'.repeat(250)) }),
    );

    const env = await svc.get('asr-2');

    expect([...(env.data.text as string)]).toHaveLength(200);
    expect(env.data.text_truncated).toBe(true);
    expect(env.data.text_limit).toBe(200);
  });

  it('leaves non-transcription tasks untouched by the transcript fetcher', async () => {
    const { client } = realClient([
      {
        output: {
          task_id: 'v-9',
          task_status: 'SUCCEEDED',
          results: [{ url: 'https://mock-api.test.qianwenai.com/out.mp4' }],
        },
      },
    ]);
    const svc = new TaskService(
      makeDeps({ client, transcriptFetcher: transcriptFetcher('should not be used') }),
    );

    const env = await svc.get('v-9');

    expect(env.data.text).toBeUndefined();
  });

  it('maps the query request_id into meta.request_id', async () => {
    const { client } = realClient([{ request_id: 'q-3', output: { task_status: 'PENDING' } }]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('abc');

    expect(env.meta.request_id).toBe('q-3');
  });

  it('omits meta.request_id when the query has none', async () => {
    const { client } = realClient([{ output: { task_status: 'PENDING' } }]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('abc');

    expect('request_id' in env.meta).toBe(false);
  });

  it('omits usage when the task response has none', async () => {
    const { client } = realClient([{ request_id: 'q', output: { task_status: 'PENDING' } }]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('abc');

    expect('usage' in env.meta).toBe(false);
  });

  it('lifts output.usage (product metering) into meta.usage when present', async () => {
    const { client } = realClient([
      {
        output: {
          task_id: 'v-1',
          task_status: 'SUCCEEDED',
          results: [{ url: 'https://mock-api.test.qianwenai.com/out.mp4' }],
          usage: { output_video_duration: 10, ratio: '16:9', SR: 720, video_count: 1 },
        },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('v-1');

    expect(env.meta.usage).toEqual({
      output_video_duration: 10,
      ratio: '16:9',
      SR: 720,
      video_count: 1,
    });
  });

  it('merges usage by field, preferring top-level counters even when zero', async () => {
    const { client } = realClient([
      {
        output: {
          task_status: 'SUCCEEDED',
          usage: { input_video_duration: 2, ratio: '16:9', extra: { enabled: false } },
        },
        usage: { input_video_duration: 0, output_video_duration: 4.8 },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));

    expect((await svc.get('v-2')).meta.usage).toEqual({
      input_video_duration: 0,
      output_video_duration: 4.8,
      ratio: '16:9',
      extra: { enabled: false },
    });
  });

  it.each([[{}], [null], [['bad']], ['bad']])(
    'ignores empty or malformed usage %j',
    async (usage) => {
      const output = { task_status: 'SUCCEEDED', usage };
      const { client } = realClient([
        { usage, output },
        { usage, output: { ...output, usage: { video_count: 1 } } },
        { usage: { fps: 24 }, output },
      ]);
      const svc = new TaskService(makeDeps({ client }));

      expect((await svc.get('v-2')).meta).not.toHaveProperty('usage');
      expect((await svc.get('v-2')).meta.usage).toEqual({ video_count: 1 });
      expect((await svc.get('v-2')).meta.usage).toEqual({ fps: 24 });
    },
  );

  it('rejects an empty task id with exit 4 without querying', async () => {
    const { client, request } = realClient([{ output: {} }]);
    const svc = new TaskService(makeDeps({ client }));

    await expect(svc.get('   ')).rejects.toMatchObject({ exitCode: 4 });
    expect(request).not.toHaveBeenCalled();
  });

  it('downloads model3d assets and attaches them for a succeeded task', async () => {
    const { client } = realClient([
      {
        output: {
          task_id: 'm-1',
          task_status: 'SUCCEEDED',
          results: [
            {
              pbr_model_url: 'https://mock-api.test.qianwenai.com/model.glb?auth=1',
              rendered_image_url: 'https://mock-api.test.qianwenai.com/preview.webp?auth=2',
            },
          ],
        },
      },
    ]);
    const download = vi.fn(async (data: Record<string, unknown>, out?: string) => [
      {
        type: 'model',
        url: 'https://mock-api.test.qianwenai.com/model.glb?auth=1',
        path: `${out ?? '.'}/model.glb`,
      },
      {
        type: 'preview',
        url: 'https://mock-api.test.qianwenai.com/preview.webp?auth=2',
        path: `${out ?? '.'}/preview.webp`,
      },
    ]);
    const svc = new TaskService(
      makeDeps({
        client,
        assetDownloader: { supports: (t) => t === 'model3d', download },
      }),
    );

    const env = await svc.get('m-1', 'out');

    expect(download).toHaveBeenCalledTimes(1);
    expect(env.data.type).toBe('model3d');
    expect(env.data.files).toEqual([
      {
        type: 'model',
        url: 'https://mock-api.test.qianwenai.com/model.glb?auth=1',
        path: 'out/model.glb',
      },
      {
        type: 'preview',
        url: 'https://mock-api.test.qianwenai.com/preview.webp?auth=2',
        path: 'out/preview.webp',
      },
    ]);
    expect('artifacts' in env.data).toBe(false);
    expect('urls' in env.data).toBe(false);
  });

  it('skips the asset downloader for unsupported task types', async () => {
    const { client } = realClient([
      {
        output: {
          task_id: 'v-1',
          task_status: 'SUCCEEDED',
          results: [{ url: 'https://mock-api.test.qianwenai.com/out.mp4' }],
        },
      },
    ]);
    const download = vi.fn();
    const svc = new TaskService(
      makeDeps({
        client,
        assetDownloader: { supports: (t) => t === 'model3d', download },
      }),
    );

    const env = await svc.get('v-1');

    expect(download).not.toHaveBeenCalled();
    expect('artifacts' in env.data).toBe(false);
  });
});

describe('TaskService.get — HappyWan last frame', () => {
  const video = 'https://media.test/video.mp4';
  const frame = 'https://media.test/frame?signature=private';
  function setup(fields: Record<string, unknown> = {}) {
    const { client } = realClient([
      {
        output: {
          task_status: 'SUCCEEDED',
          video_url: video,
          last_frame_url: frame,
          ...fields,
        },
      },
    ]);
    const download = vi.fn().mockResolvedValue([{ type: 'video', url: video, path: 'movie.mp4' }]);
    const downloadLastFrame = vi.fn().mockResolvedValue('frame.jpg');
    const service = new TaskService(
      makeDeps({
        client,
        assetDownloader: {
          supports: () => true,
          download,
          downloadLastFrame,
        },
      }),
    );
    return { service, download, downloadLastFrame };
  }

  it('retains the frame link and downloads only the video by default', async () => {
    const { service, download, downloadLastFrame } = setup();
    const { data } = await service.get('t1');
    expect(data).toMatchObject({ video_url: video, path: 'movie.mp4', last_frame_url: frame });
    expect(data).not.toHaveProperty('last_frame_path');
    expect(download.mock.calls[0][0].urls).toEqual([video]);
    expect(downloadLastFrame).not.toHaveBeenCalled();
  });

  it('can recover only the frame without re-downloading the video', async () => {
    const { service, download, downloadLastFrame } = setup();
    const { data } = await service.get('t1', undefined, 'frame.jpg');
    expect(data).toMatchObject({
      task_id: 't1',
      video_url: video,
      last_frame_url: frame,
      last_frame_path: 'frame.jpg',
    });
    expect(data).not.toHaveProperty('path');
    expect(download).not.toHaveBeenCalled();
    expect(downloadLastFrame).toHaveBeenCalledWith(frame, 'frame.jpg');
  });

  it('keeps both file paths distinct when both are requested', async () => {
    const { service, download, downloadLastFrame } = setup();
    const { data } = await service.get('t1', 'movie.mp4', 'frame.jpg');
    expect(data).toMatchObject({ path: 'movie.mp4', last_frame_path: 'frame.jpg' });
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ urls: [video] }), 'movie.mp4');
    expect(downloadLastFrame).toHaveBeenCalledOnce();
  });

  it.each(['PENDING', 'RUNNING', 'FAILED'])(
    'preserves %s without attempting any download',
    async (task_status) => {
      const { service, download, downloadLastFrame } = setup({ task_status });
      const { data } = await service.get('t1', 'movie.mp4', 'frame.jpg');
      expect(data.task_status).toBe(task_status);
      expect(data).not.toHaveProperty('last_frame_url');
      expect(download).not.toHaveBeenCalled();
      expect(downloadLastFrame).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, ' ', 'file:///tmp/private.jpg'])(
    'rejects unavailable frame link %j and retains the task ID',
    async (last_frame_url) => {
      const { service, downloadLastFrame } = setup({ last_frame_url });
      await expect(service.get('t1', undefined, 'frame.jpg')).rejects.toMatchObject({
        code: 'LAST_FRAME_UNAVAILABLE',
        exitCode: 1,
        message: expect.stringContaining('t1'),
      });
      expect(downloadLastFrame).not.toHaveBeenCalled();
    },
  );

  it('does not write a non-video task to a requested video path', async () => {
    const { service, download, downloadLastFrame } = setup({
      video_url: undefined,
      results: [{ url: 'https://media.test/image.jpg' }],
    });
    await expect(service.get('t1', 'movie.mp4', 'frame.jpg')).rejects.toMatchObject({
      code: 'LAST_FRAME_UNAVAILABLE',
    });
    expect(download).not.toHaveBeenCalled();
    expect(downloadLastFrame).not.toHaveBeenCalled();
  });

  it('gives a retry command without exposing the signed URL on download errors', async () => {
    const { service, downloadLastFrame } = setup();
    downloadLastFrame.mockRejectedValue(new Error('failed: ' + frame));
    await expect(service.get('t1', undefined, 'frame.jpg')).rejects.toMatchObject({
      code: 'LAST_FRAME_DOWNLOAD_FAILED',
      exitCode: 1,
      message: expect.not.stringContaining('private'),
      hint: expect.stringContaining('task get t1 --save-last-frame'),
    });
  });
});

describe('TaskService.waitForTask', () => {
  const submitted = {
    request_id: 's-1',
    output: { task_id: 'job-1', task_status: 'PENDING' },
  };

  it('returns immediately from the submit payload when wait is false', async () => {
    const { client, request } = realClient([]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.waitForTask(submitted, {
      wait: false,
      timeoutMs: 900_000,
      pollIntervalMs: 2000,
    });

    expect(request).not.toHaveBeenCalled();
    expect((env.data as { task_id: string }).task_id).toBe('job-1');
    expect((env.data as { task_status: string }).task_status).toBe('PENDING');
  });

  it('polls until the task succeeds and normalizes the terminal response', async () => {
    const { client, request } = realClient([
      { output: { task_id: 'job-1', task_status: 'RUNNING' } },
      {
        output: {
          task_id: 'job-1',
          task_status: 'SUCCEEDED',
          results: [{ url: 'https://mock-api.test.qianwenai.com/done.mp4' }],
        },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.waitForTask(submitted, {
      wait: true,
      timeoutMs: 60_000,
      pollIntervalMs: 2000,
    });

    expect(request).toHaveBeenCalledTimes(2);
    expect((env.data as { task_status: string }).task_status).toBe('SUCCEEDED');
    expect((env.data as { urls: string[] }).urls).toEqual([
      'https://mock-api.test.qianwenai.com/done.mp4',
    ]);
  });

  it('stops on a failed terminal state and normalizes it as failed', async () => {
    const { client } = realClient([{ output: { task_id: 'job-1', task_status: 'FAILED' } }]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.waitForTask(submitted, {
      wait: true,
      timeoutMs: 60_000,
      pollIntervalMs: 2000,
    });

    expect((env.data as { task_status: string }).task_status).toBe('FAILED');
  });

  it('stops polling an explicitly UNKNOWN task and explains how the id may have expired', async () => {
    const { client, request } = realClient([{ output: { task_status: 'UNKNOWN' } }]);
    const service = new TaskService(makeDeps({ client }));
    const result = await service.waitForTaskDetailed(submitted, {
      wait: true,
      timeoutMs: 60_000,
      pollIntervalMs: 2000,
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.completed).toBe(true);
    expect(result.envelope.data).toMatchObject({
      task_status: 'FAILED',
      task_id: 'job-1',
      code: 'TASK_UNKNOWN',
    });
    expect(() => service.assertNotFailed(result.envelope)).toThrow(/过期/);
  });

  it('returns the last running state without throwing when the wait times out', async () => {
    const running = { output: { task_id: 'job-1', task_status: 'RUNNING' } };
    const { client } = realClient([running, running, running, running, running]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.waitForTask(submitted, {
      wait: true,
      timeoutMs: 5000,
      pollIntervalMs: 2000,
    });

    expect((env.data as { task_status: string }).task_status).toBe('RUNNING');
    expect((env.data as { task_id: string }).task_id).toBe('job-1');
  });
});

describe('musicFileFormat', () => {
  it('respects an explicit selection for directories and extensionless paths', () => {
    expect(musicFileFormat()).toBe('mp3');
    expect(musicFileFormat(undefined, 'wav')).toBe('wav');
    expect(musicFileFormat('album.mp3/', 'wav')).toBe('wav');
    expect(musicFileFormat('chorus', 'wav')).toBe('wav');
    expect(musicFileFormat('chorus.WAV')).toBe('wav');
  });

  it('rejects conflicting or unsupported formats and remote destinations', () => {
    expect(() => musicFileFormat('song.wav', 'mp3')).toThrow(/--audio-format/);
    expect(() => musicFileFormat('song', 'aac')).toThrow(/--audio-format/);
    expect(() => musicFileFormat('song.flac')).toThrow(/--out/);
    expect(() => musicFileFormat('https://host/song.wav')).toThrow(/--out/);
  });
});

describe('TaskService failure surfacing', () => {
  it('lifts output.code / output.message onto data for a failed task', async () => {
    const { client } = realClient([
      {
        output: {
          task_id: 'job-1',
          task_status: 'FAILED',
          code: 'InternalError.Timeout',
          message: 'The model timed out.',
        },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));

    const env = await svc.get('job-1');

    expect((env.data as { code: string }).code).toBe('InternalError.Timeout');
    expect((env.data as { message: string }).message).toBe('The model timed out.');
  });

  it('assertNotFailed throws the upstream reason for a FAILED envelope', async () => {
    const { client } = realClient([
      {
        output: {
          task_id: 'job-1',
          task_status: 'FAILED',
          code: 'InvalidParameter',
          message: 'ratio not supported',
        },
      },
    ]);
    const svc = new TaskService(makeDeps({ client }));
    const env = await svc.get('job-1');

    expect(() => svc.assertNotFailed(env)).toThrowError(/ratio not supported/);
  });

  it('assertNotFailed falls back to a generic reason when none is reported', async () => {
    const { client } = realClient([{ output: { task_id: 'job-1', task_status: 'FAILED' } }]);
    const svc = new TaskService(makeDeps({ client }));
    const env = await svc.get('job-1');

    expect(() => svc.assertNotFailed(env)).toThrowError(/failed/i);
  });

  it('assertNotFailed is a no-op for a succeeded task', async () => {
    const { client } = realClient([{ output: { task_id: 'job-1', task_status: 'SUCCEEDED' } }]);
    const svc = new TaskService(makeDeps({ client }));
    const env = await svc.get('job-1');

    expect(() => svc.assertNotFailed(env)).not.toThrow();
  });
});
