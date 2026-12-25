// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { resolveFormatFromCommand } from '../../output/format.js';
import {
  mediaView,
  renderInvocation,
  submittedView,
  readString,
} from '../../output/invocation-view.js';
import { handleError, CliError, HandledError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { DEFAULT_MUSIC_MODEL, FUN_MUSIC_MODEL } from '../../services/music-models.js';
import { createMusicService } from '../../services/music-runtime.js';
import type { MusicGenerateInput } from '../../services/music-service.js';
import type { SuccessEnvelope } from '../../types/invocation-params.js';
import type { ResolvedFormat } from '../../types/config.js';
import { clearSpinnerLine, withSpinner } from '../../ui/spinner.js';

function toggle(enabled: boolean) {
  return (_: string, previous?: boolean | 'conflict') =>
    previous === undefined || previous === enabled ? enabled : 'conflict';
}

function coerceTimeout(raw: string): number {
  const milliseconds = Math.round(Number(raw) * 1000);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: `Invalid value "${raw}" for --timeout. Must be a positive number of seconds.`,
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    });
  }
  return milliseconds;
}

export function musicGenerateAction(
  cmd: Command,
): (this: Command, prompt: string | undefined, options: Record<string, unknown>) => Promise<void> {
  return async function (
    this: Command,
    prompt: string | undefined,
    options: Record<string, unknown>,
  ) {
    const config = getEffectiveConfig();
    const format = resolveFormatFromCommand(this ?? cmd, config);

    try {
      const input: MusicGenerateInput = {};
      if (typeof prompt === 'string' && prompt.length > 0) input.prompt = prompt;
      if (typeof options.model === 'string') input.model = options.model;
      if (typeof options.out === 'string') input.out = options.out;
      if (typeof options.request === 'string') input.request = options.request;
      if (typeof options.timeout === 'string') input.timeoutMs = coerceTimeout(options.timeout);
      if (options.stream === false) input.stream = false;
      for (const key of ['title', 'lyrics', 'audioFormat'] as const) {
        if (typeof options[key] === 'string') input[key] = options[key];
      }
      if (Array.isArray(options.refAudio)) input.refAudio = options.refAudio;
      for (const key of ['watermark', 'wait'] as const) {
        if (options[key] === 'conflict') {
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message: `--${key} 和 --no-${key} 不能同时使用。`,
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          });
        }
        if (typeof options[key] === 'boolean') input[key] = options[key];
      }
      if (format !== 'json' && process.stdout.isTTY) {
        input.onSubmitted = (id) => {
          clearSpinnerLine();
          process.stdout.write(`音乐任务已提交，可用 qianwenai task get ${id} 续查。\n`);
        };
      }
      const runtimeOptions: { apiKey?: string } = {};
      if (typeof options.apiKey === 'string') runtimeOptions.apiKey = options.apiKey;
      const service = createMusicService(runtimeOptions);
      const label = input.wait === false ? '提交音乐生成任务' : '音乐生成中';
      const envelope = await withSpinner(label, () => service.generate(input), format);
      const pending =
        envelope.data.task_id !== undefined && envelope.data.task_status !== 'SUCCEEDED';
      renderMusic(envelope, format, pending, input.wait === false);
      if (pending && input.wait !== false) throw new HandledError(EXIT_CODES.TASK_NOT_COMPLETED);
    } catch (error) {
      if (error instanceof HandledError) throw error;
      handleError(error, format);
    }
  };
}

function renderMusic(
  envelope: SuccessEnvelope,
  format: ResolvedFormat,
  pending: boolean,
  noWait: boolean,
): void {
  renderInvocation(envelope, format, (data) => {
    if (pending) {
      return submittedView(
        data,
        noWait ? '已提交音乐生成任务' : '音乐任务等待超时',
        '，完成后加 --out song.mp3 或 --out song.wav 下载',
      );
    }
    const taskId = readString(data, 'task_id');
    const title = readString(data, 'title');
    const audio = data.audio as Record<string, unknown> | undefined;
    return mediaView(data, {
      title: title ? `音乐生成完成《${title}》` : '音乐生成完成',
      urlLabel: audio?.format === 'wav' ? 'raw_audio_url' : 'audio_url',
      expiresIn: '24h',
      extraLines: taskId ? [`task_id  ${taskId}`] : [],
    });
  });
}

export function registerMusicGenerateCommand(parent: Command): Command {
  const generate = parent
    .command('generate [prompt]')
    .description(
      'Generate, cover or edit music with HappyShrimp (Beijing), or generate with Fun-Music',
    )
    .option(
      '--model <id>',
      `Model to use (default: ${DEFAULT_MUSIC_MODEL}, also supports ${FUN_MUSIC_MODEL})`,
    )
    .option('--title <text>', 'HappyShrimp: song title, up to 50 characters')
    .option(
      '--lyrics <text|@file>',
      'HappyShrimp: custom lyrics or @UTF-8-file, up to 5000 characters',
    )
    .option(
      '--ref-audio <source|json>',
      'HappyShrimp: local MP3/WAV, URL, data URI or JSON with url, tags and start_ms/end_ms (repeat up to 3 times)',
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .option(
      '--watermark',
      'HappyShrimp: enable the audible AI disclosure (service default)',
      toggle(true),
    )
    .option('--no-watermark', 'HappyShrimp: disable the audible AI disclosure', toggle(false))
    .option('--wait', 'HappyShrimp: wait for completion (default)', toggle(true))
    .option(
      '--no-wait',
      'HappyShrimp: return the task ID immediately, then use task get --out',
      toggle(false),
    )
    .option(
      '--audio-format <mp3|wav>',
      'HappyShrimp: download format (default: infer from --out or use mp3)',
    )
    .option('--out <path>', 'Save audio to a file or directory (default: current directory)')
    .option('--timeout <seconds>', 'Maximum seconds to wait (HappyShrimp: 900, Fun-Music: 300)')
    .option('--no-stream', 'Fun-Music only: wait for the whole response instead of streaming (SSE)')
    .option('--request <json|@file|->', 'Native request body passthrough (tier 3)')
    .option('--api-key <key>', 'API key for this invocation (tier 0)')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');
  generate.action(musicGenerateAction(generate));
  return generate;
}
