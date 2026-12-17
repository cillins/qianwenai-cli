// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
/** Orchestrates tiers 0/1/2/3 into a native async video body and drives the video client. */

import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import type { RequestPayloadParser } from './request-payload-parser.js';
import type { LayerConflictDetector } from './layer-conflict-detector.js';
import type { ModelDeprecationGuard } from './model-deprecation-guard.js';
import type { TaskService } from './task-service.js';
import { downloadVideoFrame, finalizeTaskEnvelope, videoFileExtension } from './task-service.js';
import { withFieldRejectionHint } from './invocation-envelope.js';
import type { VideoClient } from '../api/providers/dashscope/video-client.js';
import type { ImageDownloader } from './image-downloader.js';
import type { Layer2Assignment, SuccessEnvelope } from '../types/invocation-params.js';
import type { VideoArtifact } from '../types/video.js';
import {
  DEFAULT_VIDEO_MODEL,
  DOCUMENT_MODEL,
  VIDEO_MODELS,
  findVideoCapability,
  VIDEO_RESOLUTIONS,
  type VideoProfile,
} from './video-capabilities.js';
import {
  buildReferenceInput,
  checkNativeVideoInput,
  referenceFlags,
  type VideoReferenceInput,
} from './video-references.js';
import type { VideoReferenceAssets } from './video-reference-assets.js';

export const DEFAULT_VIDEO_TIMEOUT_MS = 15 * 60 * 1000;
export const DEFAULT_VIDEO_POLL_INTERVAL_MS = 2000;

export interface VideoGenerateInput extends VideoReferenceInput {
  prompt?: string;
  model?: string;
  duration?: number;
  resolution?: string;
  ratio?: string;
  audio?: boolean;
  watermark?: boolean;
  promptExtend?: boolean;
  dynamicRange?: string;
  outputFormat?: string;
  wait?: boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
  out?: string;
  saveLastFrame?: string;
  request?: string;
  download?: boolean;
}

export interface VideoServiceDeps {
  parser: RequestPayloadParser;
  conflictDetector: LayerConflictDetector;
  referenceAssets: VideoReferenceAssets;
  taskService: TaskService;
  client: VideoClient;
  downloader: ImageDownloader;
  deprecationGuard?: ModelDeprecationGuard;
}

export interface VideoGenerateOutcome {
  envelope: SuccessEnvelope;
  completed: boolean;
}

function invalidArg(message: string): CliError {
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message,
    exitCode: EXIT_CODES.INVALID_ARGUMENT,
  });
}

export function videoDuration(raw: string | number, capability?: VideoProfile): number {
  const value = Number(raw);
  if (!/^(?:[1-9]\d*|-1)$/.test(String(raw).trim()) || !Number.isSafeInteger(value)) {
    throw invalidArg(
      '--duration expects whole seconds, or -1 for automatic duration on supported models.',
    );
  }
  const range = capability?.duration;
  if (range && value !== -1 && (value < range.min || value > range.max)) {
    throw invalidArg(
      `${capability.id} 的 --duration 应为 ${range.min}–${range.max} 秒，或 -1 自动时长。`,
    );
  }
  return value;
}

export function videoResolution(raw: string, capability?: VideoProfile): string {
  const value = raw.trim().toUpperCase();
  const allowed = capability?.resolutions ?? VIDEO_RESOLUTIONS;
  if (!allowed.includes(value)) {
    const target = capability ? ` for "${capability.id}"` : '';
    throw invalidArg(`--resolution${target} must be one of ${allowed.join(', ')}.`);
  }
  return value;
}

// Use the same mapping for request construction and conflict detection, including explicit false.
const parameterFields = [
  ['duration', 'duration'],
  ['resolution', 'resolution'],
  ['ratio', 'ratio'],
  ['audio', 'audio'],
  ['watermark', 'watermark'],
  ['promptExtend', 'prompt_extend'],
  ['dynamicRange', 'dynamic_range'],
  ['outputFormat', 'output_format'],
] as const;

function videoParameters(input: VideoGenerateInput, profile: VideoProfile, raw: unknown) {
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) {
    throw invalidArg('--request 的 parameters 必须为对象。');
  }
  const parameters: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const [key, field] of parameterFields) {
    if (input[key] !== undefined) parameters[field] = input[key];
  }
  if (input.saveLastFrame !== undefined) parameters.return_last_frame = true;
  if ('return_last_frame' in parameters) {
    if (!profile.saveLastFrame)
      throw invalidArg(
        `${profile.id} 不支持 --save-last-frame，该功能仅适用于 HappyWan 及其 Prime 版。`,
      );
    if (typeof parameters.return_last_frame !== 'boolean')
      throw invalidArg('parameters.return_last_frame 必须为布尔值。');
  }
  if ('duration' in parameters) {
    if (typeof parameters.duration !== 'number')
      throw invalidArg('parameters.duration 必须为整数。');
    parameters.duration = videoDuration(parameters.duration, profile);
  }
  if ('resolution' in parameters) {
    if (typeof parameters.resolution !== 'string')
      throw invalidArg('parameters.resolution 必须为字符串。');
    parameters.resolution = videoResolution(parameters.resolution, profile);
  }
  for (const field of ['audio', 'watermark', 'prompt_extend']) {
    if (!(field in parameters)) continue;
    if (field === 'prompt_extend' && !profile.promptExtend)
      throw invalidArg(`${profile.id} 不支持 --prompt-extend，该参数仅适用于万相 3.0。`);
    if (typeof parameters[field] !== 'boolean')
      throw invalidArg(`parameters.${field} 必须为布尔值。`);
  }
  for (const [field, values] of [
    ['ratio', profile.ratios],
    ['dynamic_range', profile.dynamicRanges],
    ['output_format', profile.outputFormats],
  ] as const) {
    if (!(field in parameters)) continue;
    const flag = '--' + field.replaceAll('_', '-');
    if (!values) throw invalidArg(`${profile.id} 不支持 ${flag}，该参数仅适用于 HappyWan。`);
    const rawValue = parameters[field];
    const value = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
    const matched = values.find((item) => item.toLowerCase() === value);
    if (!matched) throw invalidArg(`${profile.id} 的 ${flag} 可选值为 ${values.join('、')}。`);
    parameters[field] = matched;
  }
  return parameters;
}

export class VideoService {
  /** Populated after `buildRequest`; non-null when the model has a retirement notice. */
  lastDeprecationNotice: string | null = null;

  constructor(private readonly deps: VideoServiceDeps) {}

  async buildRequest(input: VideoGenerateInput): Promise<{
    model: string;
    body: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
  }> {
    const raw = input.request !== undefined ? this.deps.parser.parse(input.request).body : {};
    if (input.model !== undefined && !input.model.trim()) throw invalidArg('--model 不能为空。');
    const body = this.deps.conflictDetector.applyModelOverride(raw, input.model);
    const nativeMedia = (body.input as { media?: unknown } | undefined)?.media;
    const hasDocument =
      input.refFile !== undefined ||
      input.refLink !== undefined ||
      (Array.isArray(nativeMedia) &&
        nativeMedia.some((item) => item?.type === 'file' || item?.type === 'link'));
    const modelId =
      body.model === undefined ? (hasDocument ? DOCUMENT_MODEL : DEFAULT_VIDEO_MODEL) : body.model;
    const profile = typeof modelId === 'string' ? findVideoCapability(modelId) : undefined;
    if (!profile)
      throw invalidArg('视频生成仅支持 ' + VIDEO_MODELS.map((m) => m.id).join('、') + '。');
    const model = profile.id;
    body.model = model;

    this.deps.conflictDetector.assertNoConflict(this.layer2Assignments(input), body);
    const parameters = videoParameters(input, profile, body.parameters);
    body.parameters = parameters;
    let extraHeaders: Record<string, string> | undefined;
    if (Object.hasOwn(body, 'input')) {
      if (input.prompt)
        throw invalidArg('A prompt cannot be combined with request.input. Use one or the other.');
      extraHeaders = checkNativeVideoInput(profile, body.input, parameters);
    } else {
      const built = await buildReferenceInput(
        profile,
        input,
        parameters,
        this.deps.referenceAssets,
      );
      body.input = built.input;
      extraHeaders = built.extraHeaders;
    }
    this.lastDeprecationNotice =
      (await this.deps.deprecationGuard?.notifyIfDeprecated(model)) ?? null;
    return { model, body, ...(extraHeaders ? { extraHeaders } : {}) };
  }

  private layer2Assignments(input: VideoGenerateInput): Layer2Assignment[] {
    const assignments: Layer2Assignment[] = [];
    if (input.saveLastFrame !== undefined)
      assignments.push({ flag: '--save-last-frame', paths: ['parameters.return_last_frame'] });
    for (const flag of referenceFlags(input)) {
      assignments.push({
        flag,
        paths: flag === '--mode' ? ['input', 'parameters.reference_task_type'] : ['input'],
      });
    }
    for (const [key, field] of parameterFields) {
      if (input[key] === undefined) continue;
      const flag = (input[key] === false ? '--no-' : '--') + field.replaceAll('_', '-');
      const paths = ['parameters.' + field];
      if (field === 'resolution') paths.push('parameters.size');
      assignments.push({ flag, paths });
    }
    return assignments;
  }

  async generate(input: VideoGenerateInput): Promise<VideoGenerateOutcome> {
    const { model, body, extraHeaders } = await this.buildRequest(input);
    const submitUpstream = await withFieldRejectionHint(model, () =>
      this.deps.client.submit(body, extraHeaders),
    );

    const wait = input.wait !== false;
    const { envelope: raw, completed } = await this.deps.taskService.waitForTaskDetailed(
      submitUpstream,
      {
        wait,
        timeoutMs: input.timeoutMs ?? DEFAULT_VIDEO_TIMEOUT_MS,
        pollIntervalMs: input.pollIntervalMs ?? DEFAULT_VIDEO_POLL_INTERVAL_MS,
      },
    );

    // The task service only knows the polling response; stamp the model that
    // actually served this request so the envelope/footer can report it.
    const envelope: SuccessEnvelope = { ...raw, meta: { ...raw.meta, model } };

    if (!completed) {
      const data = { ...envelope.data };
      const taskId = typeof data.task_id === 'string' ? data.task_id : undefined;
      data.hint = taskId
        ? `Task still running. Query later: qianwenai task get ${taskId}.`
        : 'Task still running. Query later with: qianwenai task get <task-id>.';
      if (input.saveLastFrame !== undefined) {
        const files =
          input.out === undefined
            ? '--save-last-frame frame.jpg'
            : '--out video.mp4 --save-last-frame frame.jpg';
        data.hint = `Task still running. To download later, run qianwenai task get ${taskId ?? '<task-id>'} ${files}. Local paths are not retained.`;
      }
      return { envelope: { ...envelope, data }, completed: false };
    }

    // A terminal FAILED task is not a success: surface the upstream reason
    // instead of rendering an empty "completed" view with exit 0.
    this.deps.taskService.assertNotFailed(envelope);

    const urls = Array.isArray(envelope.data.urls) ? (envelope.data.urls as string[]) : [];
    let result = envelope;
    if (input.out !== undefined && input.download !== false && urls.length > 0) {
      const parameters = body.parameters as Record<string, unknown>;
      const artifacts = await this.downloadArtifacts(
        urls,
        input.out,
        videoFileExtension(envelope.data, urls[0], parameters.output_format),
      );
      result = { ...envelope, data: { ...envelope.data, artifacts } };
    }
    result = finalizeTaskEnvelope(result);
    if (input.saveLastFrame !== undefined && input.download !== false) {
      result = await downloadVideoFrame(result, input.saveLastFrame, (url, path) =>
        this.deps.downloader.download(url, 0, path, 'jpg'),
      );
    }
    return { envelope: result, completed: true };
  }

  private async downloadArtifacts(
    urls: string[],
    out: string,
    format: 'mp4' | 'mov',
  ): Promise<VideoArtifact[]> {
    const artifacts: VideoArtifact[] = [];
    for (let index = 0; index < urls.length; index += 1) {
      const url = urls[index] as string;
      const path = await this.deps.downloader.download(url, index, out, format);
      artifacts.push({ url, path });
    }
    return artifacts;
  }
}
