// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/**
 * Command-layer tests for `video generate`.
 *
 * These exercise the real Commander wiring through runCommand, substituting
 * only the service factory boundary. Focus: flag surface, argument validation
 * exit codes, flag forwarding, timeout exit code, and JSON envelope emission.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Command } from 'commander';
import { runCommand } from '../../helpers/run-command.js';

const holder: { generate: ReturnType<typeof vi.fn> } = {
  generate: vi.fn(),
};

vi.mock('../../../src/auth/credentials.js', () => ({
  ensureAuthenticated: () => ({}),
}));
vi.mock('../../../src/services/video-runtime.js', () => ({
  createVideoService: () => ({
    generate: (input: unknown) => holder.generate(input),
  }),
}));

const { registerVideoCommands } = await import('../../../src/commands/video/index.js');

function okOutcome(data: Record<string, unknown> = {}): Record<string, unknown> {
  return { envelope: { meta: {}, data }, completed: true };
}

beforeEach(() => {
  holder.generate = vi.fn().mockResolvedValue(okOutcome({ task_status: 'SUCCEEDED', urls: [] }));
});

describe('video generate — flag surface', () => {
  it('registers every tier 1/2/3 and run-control flag on the generate command', () => {
    const program = new Command().name('qianwen');
    registerVideoCommands(program);
    const video = program.commands.find((c) => c.name() === 'video')!;
    const generate = video.commands.find((c) => c.name() === 'generate')!;
    const flags = generate.options.map((o) => o.long);
    expect(flags).not.toContain('--image');
    expect(flags).not.toContain('--seed');

    for (const flag of [
      '--model',
      '--first-frame',
      '--last-frame',
      '--save-last-frame',
      '--ref-image',
      '--ref-video',
      '--ref-audio',
      '--ref-file',
      '--ref-link',
      '--mode',
      '--duration',
      '--resolution',
      '--ratio',
      '--audio',
      '--no-audio',
      '--watermark',
      '--no-watermark',
      '--prompt-extend',
      '--no-prompt-extend',
      '--dynamic-range',
      '--output-format',
      '--wait',
      '--no-wait',
      '--timeout',
      '--out',
      '--request',
      '--format',
      '--api-key',
    ]) {
      expect(flags).toContain(flag);
    }
    const help = generate.helpInformation();
    for (const id of ['happywan', 'happywan-prime', 'wan3.0-video', 'wan3.0-video-prime']) {
      expect(help).toContain(id);
    }
    expect(flags).not.toContain('--first-clip');
    expect(flags).not.toContain('--driving-audio');
    expect(flags).not.toContain('--ref-voice');
  });
});

describe('video generate — flag forwarding', () => {
  it('keeps the input last frame separate from the two local outputs', async () => {
    holder.generate.mockResolvedValue(
      okOutcome({
        task_status: 'SUCCEEDED',
        path: 'clip.mp4',
        last_frame_path: 'end.jpg',
      }),
    );
    const result = await runCommand(registerVideoCommands, [
      'video',
      'generate',
      'pan',
      '--last-frame',
      'input.png',
      '--out',
      'clip.mp4',
      '--save-last-frame',
      'end',
      '--format',
      'text',
    ]);
    expect(holder.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        lastFrame: 'input.png',
        saveLastFrame: 'end.jpg',
        out: 'clip.mp4',
      }),
    );
    expect(result.stdout).toContain('clip.mp4');
    expect(result.stdout).toContain('尾帧已保存');
    expect(result.stdout).toContain('end.jpg');
  });

  it.each(['', '   ', 'file.png', 'https://media.test/output.jpg', './same.jpg'])(
    'rejects invalid or colliding frame path %j before generation',
    async (target) => {
      const result = await runCommand(registerVideoCommands, [
        'video',
        'generate',
        'pan',
        '--out',
        'same.jpg',
        '--save-last-frame',
        target,
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(holder.generate).not.toHaveBeenCalled();
    },
  );

  it('forwards prompt and tier flags into the service input', async () => {
    await runCommand(
      (program) => registerVideoCommands(program),
      [
        'video',
        'generate',
        'a running cat',
        '--model',
        'wan3.0-video',
        '--first-frame',
        'cat.png',
        '--last-frame',
        'end.png',
        '--duration',
        '7',
        '--resolution',
        '720p',
        '--out',
        'cat.mp4',
        '--format',
        'json',
      ],
    );

    expect(holder.generate).toHaveBeenCalledTimes(1);
    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.prompt).toBe('a running cat');
    expect(input.model).toBe('wan3.0-video');
    expect(input.firstFrame).toBe('cat.png');
    expect(input).not.toHaveProperty('image');
    expect(input.lastFrame).toBe('end.png');
    expect(input.duration).toBe(7);
    expect(input.resolution).toBe('720P');
    expect(input.out).toBe('cat.mp4');
  });

  it('forwards repeated references in order per type without splitting commas or signed links', async () => {
    const signed = 'https://media.test/first.jpg?key=x%2Fy&sig=signed';
    const result = await runCommand(registerVideoCommands, [
      'video',
      'generate',
      '图1变成图2',
      '--ref-video',
      'start.mp4',
      '--ref-image',
      signed,
      '--ref-audio',
      'music.wav',
      '--ref-image',
      'image,two.jpg',
      '--ref-video',
      'end.mov',
      '--ref-audio',
      'speech.mp3',
      '--mode',
      'reference',
      '--duration',
      '-1',
      '--resolution',
      '1080p',
      '--request',
      '{"parameters":{"watermark":false}}',
      '--format',
      'json',
    ]);
    expect(result.exitCode ?? 0).toBe(0);
    expect(holder.generate).toHaveBeenCalledWith({
      prompt: '图1变成图2',
      refImage: [signed, 'image,two.jpg'],
      refVideo: ['start.mp4', 'end.mov'],
      refAudio: ['music.wav', 'speech.mp3'],
      mode: 'reference',
      duration: -1,
      resolution: '1080P',
      request: '{"parameters":{"watermark":false}}',
    });
  });

  it.each([
    ['--ref-file', 'slides.pptx', 'refFile'],
    ['--ref-link', 'https://media.test/page', 'refLink'],
  ])(
    'passes %s without a prompt and delegates default model selection',
    async (flag, value, key) => {
      const result = await runCommand(registerVideoCommands, [
        'video',
        'generate',
        flag,
        value,
        '--format',
        'json',
      ]);
      expect(result.exitCode ?? 0).toBe(0);
      expect(holder.generate).toHaveBeenCalledWith({ [key]: value });
    },
  );

  it.each(['auto', 'edit', 'extend'])(
    'passes %s mode and a single video as a list',
    async (mode) => {
      await runCommand(registerVideoCommands, [
        'video',
        'generate',
        'slow pan',
        '--model',
        'wan3.0-video-prime',
        '--mode',
        mode,
        '--ref-video',
        'clip.mp4',
        '--format',
        'json',
      ]);
      expect(holder.generate).toHaveBeenCalledWith({
        prompt: 'slow pan',
        model: 'wan3.0-video-prime',
        mode,
        refVideo: ['clip.mp4'],
      });
    },
  );

  it.each(['--mode', '--first-frame', '--last-frame', '--ref-file', '--ref-link'])(
    'rejects repeated singleton %s instead of silently dropping one value',
    async (flag) => {
      const result = await runCommand(registerVideoCommands, [
        'video',
        'generate',
        flag,
        'first',
        flag,
        'second',
        '--format',
        'json',
      ]);
      expect(result.exitCode).toBe(4);
      expect(JSON.parse(result.stderr).error).toMatchObject({
        code: 'INVALID_ARGUMENT',
        message: expect.stringContaining(flag),
      });
      expect(holder.generate).not.toHaveBeenCalled();
    },
  );

  it('defaults wait to true and forwards --no-wait as wait=false', async () => {
    await runCommand(
      (program) => registerVideoCommands(program),
      ['video', 'generate', 'p', '--no-wait', '--format', 'json'],
    );
    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.wait).toBe(false);
    expect(input).not.toHaveProperty('duration');
    expect(input).not.toHaveProperty('resolution');
    expect(input).toEqual({ prompt: 'p', wait: false });
  });

  it('forwards explicit false values, including a switch before the prompt', async () => {
    await runCommand(registerVideoCommands, [
      'video',
      'generate',
      '--no-audio',
      'pan',
      '--model',
      'wan3.0-video',
      '--ratio',
      '9:16',
      '--no-watermark',
      '--no-prompt-extend',
      '--format',
      'json',
    ]);
    expect(holder.generate).toHaveBeenCalledWith({
      prompt: 'pan',
      model: 'wan3.0-video',
      ratio: '9:16',
      audio: false,
      watermark: false,
      promptExtend: false,
    });
  });

  it('distinguishes video format and CLI response format', async () => {
    const result = await runCommand(registerVideoCommands, [
      'video',
      'generate',
      'pan',
      '--dynamic-range',
      'sdr',
      '--output-format',
      'mov',
      '--audio',
      '--watermark',
      '--format',
      'json',
    ]);
    expect(holder.generate).toHaveBeenCalledWith({
      prompt: 'pan',
      audio: true,
      watermark: true,
      outputFormat: 'mov',
      dynamicRange: 'sdr',
    });
    expect(JSON.parse(result.stdout).data.task_status).toBe('SUCCEEDED');
  });

  it.each(['audio', 'watermark', 'prompt-extend'])(
    'rejects contradictory %s options in either order',
    async (key) => {
      const pair = ['--' + key, '--no-' + key];
      for (const flags of [pair, [...pair].reverse()]) {
        const result = await runCommand(registerVideoCommands, [
          'video',
          'generate',
          'pan',
          ...flags,
          '--format',
          'json',
        ]);
        expect(result.exitCode).toBe(4);
        expect(JSON.parse(result.stderr).error.code).toBe('INVALID_ARGUMENT');
      }
      expect(holder.generate).not.toHaveBeenCalled();
    },
  );

  it('accepts -1 for automatic duration and normalizes 4K', async () => {
    await runCommand(registerVideoCommands, [
      'video',
      'generate',
      'slow pan',
      '--model',
      'happywan-prime',
      '--duration',
      '-1',
      '--resolution',
      '4k',
      '--format',
      'json',
    ]);
    expect(holder.generate).toHaveBeenCalledWith(
      expect.objectContaining({ duration: -1, resolution: '4K' }),
    );
  });

  it.each([
    ['--duration', '0'],
    ['--duration', '1.5'],
    ['--duration', '-2'],
    ['--duration', '1e1'],
    ['--duration', '5s'],
    ['--resolution', '1280*720'],
    ['--resolution', '2k'],
    ['--ref-image', ' '],
    ['--ref-video', ''],
    ['--ref-audio', '\t'],
    ['--mode', ' '],
  ])('rejects invalid %s %s before contacting the service', async (flag, value) => {
    const result = await runCommand(registerVideoCommands, [
      'video',
      'generate',
      'slow pan',
      flag,
      value,
      '--format',
      'json',
    ]);
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stderr).error).toMatchObject({
      code: 'INVALID_ARGUMENT',
      message: expect.stringContaining(flag),
    });
    expect(holder.generate).not.toHaveBeenCalled();
  });

  it('coerces --timeout into milliseconds on the service input', async () => {
    await runCommand(
      (program) => registerVideoCommands(program),
      ['video', 'generate', 'p', '--timeout', '60', '--format', 'json'],
    );
    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.timeoutMs).toBe(60000);
  });
});

describe('video generate — output and exit codes', () => {
  it('shows how to retrieve the frame later when submitting with --no-wait', async () => {
    holder.generate.mockResolvedValue({
      envelope: { meta: {}, data: { task_status: 'PENDING', task_id: 'vt-1' } },
      completed: false,
    });
    const result = await runCommand(registerVideoCommands, [
      'video',
      'generate',
      'pan',
      '--save-last-frame',
      'end.jpg',
      '--no-wait',
      '--format',
      'text',
    ]);
    expect(result.stdout).toContain('task get vt-1');
    expect(result.stdout).toContain('--save-last-frame');
    expect(result.stdout).not.toContain('尾帧已保存');
  });

  it('prints the success envelope as JSON', async () => {
    holder.generate = vi
      .fn()
      .mockResolvedValue(okOutcome({ task_status: 'SUCCEEDED', urls: ['u'] }));

    const result = await runCommand(
      (program) => registerVideoCommands(program),
      ['video', 'generate', 'p', '--format', 'json'],
    );

    const parsed = JSON.parse(result.stdout);
    expect(parsed.data.task_status).toBe('SUCCEEDED');
    expect(result.exitCode ?? 0).toBe(0);
  });

  it('renders --no-wait as a successful submitted task, not a completed video', async () => {
    holder.generate = vi.fn().mockResolvedValue({
      envelope: {
        meta: { model: 'happywan' },
        data: { task_status: 'PENDING', task_id: 'vt-submit' },
      },
      completed: false,
    });

    const result = await runCommand(
      (program) => registerVideoCommands(program),
      ['video', 'generate', 'p', '--no-wait', '--format', 'text'],
    );

    expect(result.exitCode ?? 0).toBe(0);
    expect(result.stdout).toContain('已提交视频生成任务');
    expect(result.stdout).toContain('task_id vt-submit · status PENDING');
    expect(result.stdout).toContain('qianwenai task get vt-submit');
    expect(result.stdout).not.toContain('视频生成完成');
  });

  it('exits 8 when the task did not complete before the timeout', async () => {
    holder.generate = vi.fn().mockResolvedValue({
      envelope: {
        meta: {},
        data: { task_status: 'running', task_id: 'vt-x', hint: 'task get vt-x' },
      },
      completed: false,
    });

    const result = await runCommand(
      (program) => registerVideoCommands(program),
      ['video', 'generate', 'p', '--format', 'json'],
    );

    expect(result.exitCode).toBe(8);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.data.task_id).toBe('vt-x');
  });

  it('exits 4 for a non-numeric --timeout', async () => {
    const result = await runCommand(
      (program) => registerVideoCommands(program),
      ['video', 'generate', 'p', '--timeout', 'abc', '--format', 'json'],
    );
    expect(result.exitCode).toBe(4);
  });

  it('exits 4 when the service rejects an invalid argument combination', async () => {
    holder.generate = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('bad'), { code: 'INVALID_ARGUMENT', exitCode: 4 }),
      );

    const result = await runCommand(
      (program) => registerVideoCommands(program),
      [
        'video',
        'generate',
        'p',
        '--first-frame',
        'x.png',
        '--ref-image',
        'y.png',
        '--format',
        'json',
      ],
    );
    expect(result.exitCode).toBe(4);
  });
});

describe('video generate — command group help', () => {
  it('registers the video command with a generate subcommand', () => {
    const program = new Command().name('qianwen');
    registerVideoCommands(program);
    const video = program.commands.find((c) => c.name() === 'video')!;
    expect(video).toBeDefined();
    expect(video.commands.map((c) => c.name())).toContain('generate');
  });
});
