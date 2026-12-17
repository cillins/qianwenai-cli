// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/** `video generate` — asynchronous video synthesis with tier 2 convenience flags and tier 3 passthrough. */

import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import { resolveFormatFromCommand, resolveExplicitFormat } from '../../output/format.js';
import {
  detail,
  expiryNote,
  hintText,
  labelText,
  lastFrameLines,
  readString,
  renderInvocation,
  savedLines,
  submittedView,
  title,
  videoUsageLines,
} from '../../output/invocation-view.js';
import { handleError, CliError, HandledError } from '../../utils/errors.js';
import { preflightLastFramePath, preflightOutPath } from '../../utils/out-path.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import {
  videoReferenceOptions,
  videoSwitchOptions,
  VIDEO_RATIOS,
} from '../../services/video-capabilities.js';
import { createVideoService } from '../../services/video-runtime.js';
import {
  videoDuration,
  videoResolution,
  type VideoGenerateInput,
} from '../../services/video-service.js';
import type { SuccessEnvelope } from '../../types/invocation-params.js';
import type { ResolvedFormat } from '../../types/config.js';
import { withSpinner } from '../../ui/spinner.js';

// Commander stores both spellings under one key. Preserve contradictory switches for validation.
function toggle(enabled: boolean) {
  return (_: string, previous?: boolean | 'conflict') =>
    previous === undefined || previous === enabled ? enabled : 'conflict';
}

function coerceTimeout(raw: string): number {
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message: `Invalid value "${raw}" for --timeout. Must be a positive number of seconds.`,
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    });
  }
  return Math.round(seconds * 1000);
}

export function videoGenerateAction(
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
      const input: VideoGenerateInput = {};
      if (typeof prompt === 'string' && prompt.length > 0) input.prompt = prompt;
      if (typeof options.model === 'string') input.model = options.model;
      for (const [key, flag] of videoReferenceOptions) {
        const values = options[key] as string[] | undefined;
        if (values === undefined) continue;
        if (values.some((v) => !v.trim())) {
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message: flag + ' 不能为空。',
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          });
        }
        if (key === 'refImage' || key === 'refVideo' || key === 'refAudio') {
          input[key] = values;
        } else {
          if (values.length !== 1)
            throw new CliError({
              code: 'INVALID_ARGUMENT',
              message:
                flag +
                ' 只能使用一次。' +
                (key === 'firstFrame' ? '多张参考图请重复使用 --ref-image。' : ''),
              exitCode: EXIT_CODES.INVALID_ARGUMENT,
            });
          input[key] = values[0];
        }
      }
      if (typeof options.duration === 'string') input.duration = videoDuration(options.duration);
      if (typeof options.resolution === 'string')
        input.resolution = videoResolution(options.resolution);
      for (const key of ['ratio', 'dynamicRange', 'outputFormat'] as const) {
        const value = options[key];
        if (typeof value === 'string') input[key] = value;
      }
      for (const [key, name] of videoSwitchOptions) {
        const value = options[key];
        if (value === 'conflict') {
          throw new CliError({
            code: 'INVALID_ARGUMENT',
            message: `--${name} 和 --no-${name} 不能同时使用。`,
            exitCode: EXIT_CODES.INVALID_ARGUMENT,
          });
        }
        if (typeof value === 'boolean') input[key] = value;
      }
      if (options.wait === false) input.wait = false;
      if (typeof options.timeout === 'string') input.timeoutMs = coerceTimeout(options.timeout);
      if (typeof options.out === 'string') input.out = options.out;
      if (typeof options.request === 'string') input.request = options.request;

      const framePath = preflightLastFramePath(options.saveLastFrame, input.out, input.wait);
      if (framePath !== undefined) input.saveLastFrame = framePath;
      preflightOutPath(input.out);
      const runtimeOptions: { apiKey?: string; silentGuard?: boolean } = {
        silentGuard: resolveExplicitFormat(this ?? cmd) === 'json',
      };
      if (typeof options.apiKey === 'string') runtimeOptions.apiKey = options.apiKey;
      const service = createVideoService(runtimeOptions);
      const label = input.wait === false ? '提交视频生成任务' : '视频生成中';
      const outcome = await withSpinner(label, () => service.generate(input), format);
      if (service.lastDeprecationNotice) {
        outcome.envelope.meta.model_offline_warning = service.lastDeprecationNotice;
      }
      renderVideo(outcome.envelope, format, outcome.completed, input);

      // A wait timeout is a non-success exit, while an intentional --no-wait
      // is a successful submission even though the remote task is incomplete.
      if (input.wait !== false && !outcome.completed) {
        throw new HandledError(EXIT_CODES.TASK_NOT_COMPLETED);
      }
    } catch (error) {
      if (error instanceof HandledError) throw error;
      handleError(error, format);
    }
  };
}

/**
 * Human-readable view for video generation. Incomplete tasks (`--no-wait` or a
 * wait timeout) render the submitted form with a `task get` pointer; completed
 * ones show the URL, any saved path, and the clip's shape.
 */
function renderVideo(
  envelope: SuccessEnvelope,
  format: ResolvedFormat,
  completed: boolean,
  input: VideoGenerateInput,
): void {
  renderInvocation(envelope, format, (data, meta) => {
    const taskId = readString(data, 'task_id');

    if (!completed) {
      return submittedView(
        data,
        '已提交视频生成任务',
        input.saveLastFrame === undefined
          ? ''
          : input.out === undefined
            ? '，完成后加 --save-last-frame <path> 保存尾帧，路径不会自动保留'
            : '，完成后加 --out <video> --save-last-frame <path> 保存视频和尾帧，路径不会自动保留',
      );
    }

    const lines = [title('视频生成完成')];

    const savedPath = readString(data, 'path');
    if (savedPath !== undefined) lines.push(...savedLines([savedPath]));

    const url = readString(data, 'video_url');
    const expires = readString(data, 'expires_in') ?? '24h';
    if (url !== undefined) {
      lines.push(detail(`${labelText('video_url')}  ${url}${expiryNote(expires)}`));
    }

    lines.push(...lastFrameLines(data), ...videoUsageLines(meta));

    if (savedPath === undefined && url !== undefined) {
      lines.push(detail(hintText(`URL ${expires} 后失效；加 --out <path> 可保存到本地`)));
    }

    return {
      body: lines.join('\n'),
      footerExtras: [taskId !== undefined ? `task_id ${taskId}` : ''],
    };
  });
}

export function registerVideoGenerateCommand(parent: Command): Command {
  const generate = parent
    .command('generate [prompt]')
    .description('Generate or edit a video')
    .option(
      '--model <id>',
      'happywan (default), happywan-prime, wan3.0-video (default for documents/links) or wan3.0-video-prime.',
    );
  for (const [key, flag, description] of videoReferenceOptions) {
    const arg = key === 'mode' ? 'mode' : key === 'refLink' ? 'url' : 'path-or-url';
    generate.option(flag + ' <' + arg + '>', description, (value: string, previous?: string[]) => [
      ...(previous ?? []),
      value,
    ]);
  }
  for (const [, name, enable, disable] of videoSwitchOptions) {
    generate.option('--' + name, enable, toggle(true));
    generate.option('--no-' + name, disable, toggle(false));
  }
  generate
    .option(
      '--duration <seconds>',
      'Whole seconds, 2-45 for HappyWan or 2-30 for Wan 3.0. Use -1 for auto.',
    )
    .option(
      '--resolution <preset>',
      'Output preset by model, e.g. 480P, 720P, 1080P or 4K (HappyWan Prime only).',
    )
    .option(
      '--ratio <ratio>',
      `Aspect ratio: ${VIDEO_RATIOS.join(', ')}. UHD and DCI require HappyWan Prime 4K without first/last frames.`,
    )
    .option('--dynamic-range <range>', 'HappyWan: sdr or hdr. HDR requires HappyWan Prime 4K.')
    .option('--output-format <format>', 'HappyWan: mp4 or mov. 4K requires mp4.')
    .option('--wait', 'Wait for the task to complete (default)')
    .option('--no-wait', 'Return the task id immediately without waiting')
    .option('--timeout <seconds>', 'Maximum seconds to wait for completion')
    .option('--out <path>', 'Output file or directory for the downloaded video (tier 2)')
    .option(
      '--save-last-frame <path>',
      'Save the generated last frame as JPEG (HappyWan only). With --no-wait, pass the path again to task get.',
    )
    .option('--request <json|@file|->', 'Native request body passthrough (tier 3)')
    .option('--api-key <key>', 'API key for this invocation (tier 0)')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');

  generate.action(videoGenerateAction(generate));
  return generate;
}
