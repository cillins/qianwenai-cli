import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { validateLocalMediaTiming as validate } from '../../src/services/video-reference-probe.js';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawnSync: spawn,
}));

// Use a regular local file as stdin. The mocked process never reads its contents.
const url = fileURLToPath(import.meta.url);
const video = { type: 'reference_video', url };
const audio = { type: 'reference_audio', url };

function media(seconds: number, rate = '24/1', extra = {}, audioCodec = 'aac', brand = 'isom') {
  const streams = [
    { codec_type: 'video', avg_frame_rate: rate, codec_name: 'h264', ...extra },
    { codec_type: 'audio', codec_name: audioCodec },
  ];
  const format = { duration: String(seconds), tags: { major_brand: brand } };
  return { status: 0, stdout: JSON.stringify({ streams, format }) };
}

beforeEach(() => spawn.mockReset());

describe('validateLocalMediaTiming', () => {
  it('only passes the open file to ffprobe and restricts protocols and demuxers', () => {
    spawn.mockReturnValue(media(2));
    validate('happywan', [video, audio]);
    expect(spawn).toHaveBeenCalledTimes(2);
    for (const [index, formats] of ['mov', 'wav,mp3'].entries()) {
      const [program, args, options] = spawn.mock.calls[index];
      expect(program).toBe('ffprobe');
      expect(args.join(' ')).toContain(`-protocol_whitelist fd -format_whitelist ${formats}`);
      expect(args.slice(-2)).toEqual(['-i', 'fd:']);
      expect(args).not.toContain(url);
      expect(options).toMatchObject({
        shell: false,
        stdio: [expect.any(Number), 'pipe', 'ignore'],
      });
      expect(options.timeout).toBeGreaterThan(0);
    }
  });

  it('skips other models, images, URLs, missing files and directories', () => {
    validate('other', [video]);
    validate('happywan', [
      { type: 'reference_image', url },
      ...[
        'https://host/a',
        'oss://host/b',
        'data:audio/mp3;base64,AA',
        'file:' + url,
        '.',
        url + '.missing',
      ].map((url) => ({ type: audio.type, url })),
    ]);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('defers failed probes, timeouts and unknown metadata without printing diagnostics', () => {
    spawn
      .mockImplementationOnce(() => {
        throw new Error('ENOENT');
      })
      .mockReturnValueOnce({ status: null, error: new Error('ETIMEDOUT') })
      .mockReturnValueOnce({ status: 1, stderr: 'private', stdout: media(90).stdout })
      .mockReturnValueOnce({ status: 0, stdout: '{' })
      .mockReturnValueOnce(media(NaN, '0/0'));
    expect(() => validate('happywan', Array(5).fill(video))).not.toThrow();
  });

  it.each([
    ['happywan', video, 1.999, '2-45'],
    ['happywan-prime', audio, 45.001, '2-45'],
    ['wan3.0-video', video, 0.99, '1-15'],
    ['wan3.0-video-prime', audio, 15.01, '1-15'],
  ] as const)('checks per-clip limits for %s %o', (model, item, seconds, range) => {
    spawn.mockReturnValue(media(seconds));
    expect(() => validate(model, [item])).toThrowError(
      expect.objectContaining({
        code: 'INVALID_ARGUMENT',
        exitCode: 4,
        message: expect.stringContaining(range + ' 秒'),
      }),
    );
  });

  it('sums audio and video separately and only counts video towards the explicit output limit', () => {
    spawn.mockReturnValue(media(7.5, '16/1'));
    const mixed = [video, video, audio, audio];
    for (const duration of [undefined, -1, 15]) validate('wan3.0-video', mixed, duration);
    expect(() => validate('wan3.0-video', mixed, 16)).toThrow(/30 秒/);
    expect(() => validate('wan3.0-video', [...mixed, audio])).toThrow(/音频.*15 秒/);
  });

  it('does not add HappyWan output to the input limit', () => {
    spawn.mockReturnValue(media(22.5, '60/1'));
    validate('happywan', [video, video], 45);
    expect(() => validate('happywan', [video, video, video])).toThrow(/视频.*45 秒/);
  });

  it('checks average frame rate and only applies the upper bound to HappyWan', () => {
    spawn.mockReturnValue(media(3, '24000/1001'));
    expect(() => validate('happywan', [video])).toThrow(/24-60 fps/);
    spawn.mockReturnValue(media(3, '61/1'));
    expect(() => validate('happywan', [video])).toThrow(/24-60 fps/);
    validate('wan3.0-video', [video]);
    spawn.mockReturnValue(media(3, '15/1'));
    expect(() => validate('wan3.0-video', [video])).toThrow(/16 fps/);
  });

  it('checks known dimensions and HappyWan codec restrictions', () => {
    spawn.mockReturnValue(media(3, '24/1', { width: 240, height: 1921 }));
    expect(() => validate('wan3.0-video', [video])).toThrow(/8:1/);
    spawn.mockReturnValue(media(3, '24/1', { codec_name: 'av1' }));
    expect(() => validate('happywan', [video])).toThrow(/H\.264/);
    spawn.mockReturnValue(media(3, '24/1', {}, 'pcm_s16le'));
    expect(() => validate('happywan', [video])).toThrow(/PCM/);
    spawn.mockReturnValue(media(3, '24/1', {}, 'pcm_s16le', 'qt  '));
    validate('happywan', [video]);
  });
});
