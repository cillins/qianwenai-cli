// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/**
 * Command-layer tests for `music generate`.
 *
 * Real Commander wiring through runCommand, substituting only the service
 * factory boundary. Focus: flag surface, argument forwarding, exit codes and
 * JSON envelope emission.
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
vi.mock('../../../src/services/music-runtime.js', () => ({
  createMusicService: () => ({
    generate: (input: unknown) => holder.generate(input),
  }),
}));

const { registerMusicCommands } = await import('../../../src/commands/music/index.js');

function okEnvelope(data: Record<string, unknown> = {}): Record<string, unknown> {
  return { meta: {}, data };
}

beforeEach(() => {
  holder.generate = vi
    .fn()
    .mockResolvedValue(okEnvelope({ output: { audio: { url: 'u' } }, artifacts: [{ url: 'u' }] }));
});

describe('music generate — flag surface', () => {
  it('registers every tier 1/2/3 flag', () => {
    const program = new Command().name('qianwen');
    registerMusicCommands(program);
    const group = program.commands.find((c) => c.name() === 'music')!;
    const generate = group.commands.find((c) => c.name() === 'generate')!;
    const flags = generate.options.map((o) => o.long);

    for (const flag of ['--model', '--out', '--request', '--format', '--api-key']) {
      expect(flags).toContain(flag);
    }
  });

  it('exposes HappyShrimp parameters and task controls', () => {
    const program = new Command().name('qianwen');
    registerMusicCommands(program);
    const group = program.commands.find((c) => c.name() === 'music')!;
    const generate = group.commands.find((c) => c.name() === 'generate')!;
    const flags = generate.options.map((o) => o.long);

    expect(flags).toEqual(
      expect.arrayContaining([
        '--timeout',
        '--wait',
        '--no-wait',
        '--title',
        '--lyrics',
        '--ref-audio',
        '--audio-format',
        '--watermark',
        '--no-watermark',
      ]),
    );
  });

  it('exposes --no-stream to opt out of SSE streaming', () => {
    const program = new Command().name('qianwen');
    registerMusicCommands(program);
    const group = program.commands.find((c) => c.name() === 'music')!;
    const generate = group.commands.find((c) => c.name() === 'generate')!;
    const flags = generate.options.map((o) => o.long);

    expect(flags).toContain('--no-stream');
  });
});

describe('music generate — argument forwarding', () => {
  it('forwards the prompt and tier flags into the service input', async () => {
    await runCommand(
      (program) => registerMusicCommands(program),
      [
        'music',
        'generate',
        '轻快的钢琴曲',
        '--model',
        'fun-music-v1',
        '--out',
        'travel.mp3',
        '--format',
        'json',
      ],
    );

    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.prompt).toBe('轻快的钢琴曲');
    expect(input.model).toBe('fun-music-v1');
    expect(input.out).toBe('travel.mp3');
  });

  it('forwards --request passthrough', async () => {
    await runCommand(
      (program) => registerMusicCommands(program),
      [
        'music',
        'generate',
        '--request',
        '{"model":"fun-music-v1","input":{"lyrics":"[verse]x"}}',
        '--format',
        'json',
      ],
    );
    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.request).toBe('{"model":"fun-music-v1","input":{"lyrics":"[verse]x"}}');
  });

  it('forwards --timeout as milliseconds into the service input', async () => {
    await runCommand(
      (program) => registerMusicCommands(program),
      ['music', 'generate', 'tune', '--timeout', '30', '--format', 'json'],
    );

    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.timeoutMs).toBe(30000);
  });

  it('leaves model-specific defaults to the service', async () => {
    await runCommand(
      (program) => registerMusicCommands(program),
      ['music', 'generate', 'tune', '--format', 'json'],
    );

    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.stream).toBeUndefined();
    expect(input.watermark).toBeUndefined();
    expect(input.wait).toBeUndefined();
  });

  it('forwards --no-stream as stream=false', async () => {
    await runCommand(
      (program) => registerMusicCommands(program),
      ['music', 'generate', 'tune', '--model', 'fun-music-v1', '--no-stream', '--format', 'json'],
    );

    const input = holder.generate.mock.calls[0]![0] as Record<string, unknown>;
    expect(input.stream).toBe(false);
  });
});

describe('music generate — output and exit codes', () => {
  it('prints the success envelope as JSON', async () => {
    const result = await runCommand(
      (program) => registerMusicCommands(program),
      ['music', 'generate', 'tune', '--format', 'json'],
    );
    const parsed = JSON.parse(result.stdout);
    expect(parsed.data.artifacts[0].url).toBe('u');
    expect(result.exitCode ?? 0).toBe(0);
  });

  it('exits 4 when the service raises the site-not-available guard', async () => {
    holder.generate = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('not available'), { code: 'INVALID_ARGUMENT', exitCode: 4 }),
      );

    const result = await runCommand(
      (program) => registerMusicCommands(program),
      ['music', 'generate', 'tune', '--format', 'json'],
    );

    expect(result.exitCode).toBe(4);
  });
});

describe('music generate — command group help', () => {
  it('registers the music command with a generate subcommand', () => {
    const program = new Command().name('qianwen');
    registerMusicCommands(program);
    const group = program.commands.find((c) => c.name() === 'music')!;
    expect(group.commands.map((c) => c.name())).toContain('generate');
  });
});

describe('music generate — HappyShrimp', () => {
  const run = (...args: string[]) =>
    runCommand(registerMusicCommands, ['music', 'generate', '作一首民谣', ...args]);

  it('forwards the original reference order, custom lyrics, title and toggles', async () => {
    await run(
      '--lyrics',
      '@song.txt',
      '--title',
      '海湾',
      '--ref-audio',
      'demo.mp3',
      '--ref-audio',
      'voice.wav',
      '--audio-format',
      'wav',
      '--no-watermark',
      '--wait',
      '--format',
      'json',
    );
    expect(holder.generate).toHaveBeenCalledWith({
      prompt: '作一首民谣',
      lyrics: '@song.txt',
      title: '海湾',
      refAudio: ['demo.mp3', 'voice.wav'],
      audioFormat: 'wav',
      watermark: false,
      wait: true,
    });
  });

  it.each(['wait', 'watermark'])(
    'rejects contradictory %s flags before submitting',
    async (name) => {
      const result = await run('--no-' + name, '--' + name, '--format', 'json');
      expect(result.exitCode).toBe(4);
      expect(holder.generate).not.toHaveBeenCalled();
    },
  );

  it('returns an ID on --no-wait and a nonzero exit on timeout without losing JSON', async () => {
    const data = { task_id: 'new-song', task_status: 'RUNNING' };
    holder.generate.mockResolvedValue(okEnvelope(data));
    const queued = await run('--no-wait', '--format', 'json');
    expect(queued.exitCode ?? 0).toBe(0);
    expect(holder.generate).toHaveBeenCalledWith({ prompt: '作一首民谣', wait: false });
    const expired = await run('--timeout', '1', '--format', 'json');
    expect(expired.exitCode).toBe(8);
    for (const response of [queued, expired])
      expect(JSON.parse(response.stdout).data).toEqual(data);
  });

  it('shows a retrieval command while pending, then the title, path and task ID on completion', async () => {
    holder.generate.mockResolvedValueOnce(
      okEnvelope({ task_id: 'music-id', task_status: 'PENDING' }),
    );
    const pending = await run('--no-wait', '--format', 'text');
    expect(pending.stdout).toContain('task get music-id');
    expect(pending.stdout).not.toContain('音乐生成完成');
    holder.generate.mockResolvedValueOnce(
      okEnvelope({
        task_id: 'music-id',
        task_status: 'SUCCEEDED',
        title: '晚风',
        audio: { path: 'song.wav', format: 'wav', url: 'https://example.org/song.wav' },
      }),
    );
    const success = await run('--format', 'text');
    for (const part of ['晚风', 'music-id', 'song.wav', 'raw_audio_url'])
      expect(success.stdout).toContain(part);
  });
});
