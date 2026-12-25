// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { MappingRegistry } from '../api/providers/mapping-registry.js';
import type { RequestPayloadParser } from './request-payload-parser.js';
import type { LayerConflictDetector } from './layer-conflict-detector.js';
import type { DefaultModelResolver } from './default-model-resolver.js';
import type { ModelDeprecationGuard } from './model-deprecation-guard.js';
import type { InvocationEnvelope } from './invocation-envelope.js';
import { withFieldRejectionHint } from './invocation-envelope.js';
import type { MusicClient } from '../api/providers/dashscope/music-client.js';
import { HAPPYSHRIMP_SYNTHESIS_PATH } from '../api/providers/dashscope/endpoints.js';
import type { TaskClient } from '../api/providers/dashscope/task-client.js';
import { finalizeTaskEnvelope, type TaskService } from './task-service.js';
import {
  downloadMusic,
  musicAudioUrl,
  musicFileFormat,
  preflightMusicOutput,
} from './music-output.js';
import { HAPPYSHRIMP_MODEL } from './music-models.js';
import {
  buildHappyShrimpRequest,
  checkFunMusicOptions,
  musicFields,
  type HappyShrimpOptions,
} from './happyshrimp-request.js';
import type { ImageDownloader } from './image-downloader.js';
import type { SiteAvailabilityGuard } from './site-availability.js';
import type { SuccessEnvelope } from '../types/invocation-params.js';
import { expiresInFromUrl } from '../utils/expiry.js';
import { preflightOutPath } from '../utils/out-path.js';

const MUSIC_COMMAND = 'music generate';
const MUSIC_TASK_MODE = 'music';

export { DEFAULT_MUSIC_MODEL } from './music-models.js';

export const DEFAULT_MUSIC_TIMEOUT_MS = 5 * 60 * 1000;
export const HAPPYSHRIMP_TIMEOUT_MS = 15 * 60 * 1000;

export interface MusicGenerateInput extends HappyShrimpOptions {
  prompt?: string;
  model?: string;
  out?: string;
  request?: string;
  download?: boolean;
  timeoutMs?: number;
  stream?: boolean;
  onSubmitted?: (taskId: string) => void;
}

export interface MusicArtifact {
  url: string;
  path?: string;
}

export interface MusicServiceDeps {
  parser: RequestPayloadParser;
  conflictDetector: LayerConflictDetector;
  modelResolver: DefaultModelResolver;
  registry: MappingRegistry;
  envelope: InvocationEnvelope;
  client: MusicClient;
  happyShrimp: { client: TaskClient; tasks: TaskService };
  downloader: ImageDownloader;
  guard: SiteAvailabilityGuard;
  context: () => { site: string; account: string };
  deprecationGuard?: ModelDeprecationGuard;
}

export function registerMusicMappings(registry: MappingRegistry): void {
  registry.register({
    key: {
      command: MUSIC_COMMAND,
      protocol: 'dashscope-native',
      modelFamily: 'happyshrimp',
      taskMode: MUSIC_TASK_MODE,
    },
    fieldTemplates: musicFields,
    capabilities: { streaming: false, asynchronous: true },
    filePolicy: { allowBase64: true, allowTempUpload: false },
  });
  registry.register({
    key: {
      command: MUSIC_COMMAND,
      protocol: 'dashscope-native',
      modelFamily: 'fun',
      taskMode: MUSIC_TASK_MODE,
    },
    fieldTemplates: {},
    capabilities: { streaming: true, asynchronous: false },
    filePolicy: { allowBase64: false, allowTempUpload: false },
  });
}

function invalidArg(message: string): CliError {
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message,
    exitCode: EXIT_CODES.INVALID_ARGUMENT,
  });
}

export class MusicService {
  constructor(private readonly deps: MusicServiceDeps) {}

  async buildRequest(
    input: MusicGenerateInput,
  ): Promise<{ model: string; body: Record<string, unknown> }> {
    const hasPrompt = typeof input.prompt === 'string' && input.prompt.length > 0;
    const hasRequest = typeof input.request === 'string' && input.request.length > 0;

    if (!hasPrompt && !hasRequest) {
      throw invalidArg('Provide a prompt or a --request body for music generate.');
    }

    let body: Record<string, unknown> = {};
    if (hasRequest) {
      const parsed = this.deps.parser.parse(input.request as string);
      body = { ...parsed.body };
    }

    body = this.deps.conflictDetector.applyModelOverride(body, input.model);

    const existingModel =
      typeof body.model === 'string' && body.model.trim().length > 0
        ? (body.model as string)
        : undefined;
    const model = await this.deps.modelResolver.resolve(
      { command: MUSIC_COMMAND, taskMode: MUSIC_TASK_MODE },
      input.model ?? existingModel,
    );
    body.model = model;
    if (model === HAPPYSHRIMP_MODEL) {
      body = await buildHappyShrimpRequest(body, input, this.deps.conflictDetector);
    } else {
      if (!model.startsWith('fun-music-')) {
        throw invalidArg(`请使用 ${HAPPYSHRIMP_MODEL} 或 Fun-Music 模型。`);
      }
      checkFunMusicOptions(input);
      if (hasPrompt && Object.prototype.hasOwnProperty.call(body, 'input')) {
        throw invalidArg('A prompt cannot be combined with request.input. Use one or the other.');
      }
      if (hasPrompt) body.input = { prompt: input.prompt };
    }
    await this.deps.deprecationGuard?.notifyIfDeprecated(model);

    return { model, body };
  }

  extractUrls(upstream: Record<string, unknown>): string[] {
    const output =
      upstream.output && typeof upstream.output === 'object'
        ? (upstream.output as Record<string, unknown>)
        : undefined;
    if (!output) return [];
    const audio = output.audio;
    if (typeof audio === 'string') {
      return isHttpUrl(audio) ? [audio] : [];
    }
    if (audio && typeof audio === 'object') {
      const url = (audio as Record<string, unknown>).url;
      if (typeof url === 'string' && isHttpUrl(url)) return [url];
      return [];
    }

    const url = output.url;
    if (typeof url === 'string' && isHttpUrl(url)) return [url];
    return [];
  }

  async generate(input: MusicGenerateInput): Promise<SuccessEnvelope> {
    this.deps.guard.assertAvailable();
    const { model, body } = await this.buildRequest(input);
    if (model === HAPPYSHRIMP_MODEL) return this.generateHappyShrimp(body, input);
    if (input.download !== false) preflightOutPath(input.out);
    if (input.stream !== false) {
      return this.generateViaStream(model, body, input);
    }
    const upstream = await withFieldRejectionHint(model, () =>
      this.deps.client.generate(body, undefined, input.timeoutMs ?? DEFAULT_MUSIC_TIMEOUT_MS),
    );
    const urls = this.extractUrls(upstream);
    const artifacts = await this.buildArtifacts(urls, input);
    const audio = buildAudio(artifacts);
    return this.deps.envelope.success({ audio }, this.extractMeta(upstream, model));
  }

  private async generateHappyShrimp(
    body: Record<string, unknown>,
    input: MusicGenerateInput,
  ): Promise<SuccessEnvelope> {
    const format = musicFileFormat(input.out, input.audioFormat);
    if (input.wait !== false && input.download !== false) preflightMusicOutput(input.out, format);
    const { client, tasks } = this.deps.happyShrimp;
    const submitted = await withFieldRejectionHint(HAPPYSHRIMP_MODEL, () =>
      client.submit(HAPPYSHRIMP_SYNTHESIS_PATH, body),
    );
    const taskId = client.extractTaskId(submitted);
    if (!taskId || client.normalizeStatus(submitted) === 'failed') {
      const output = submitted.output as Record<string, unknown> | undefined;
      const code = output?.code ?? submitted.code;
      const message = output?.message ?? submitted.message;
      throw new CliError({
        code: typeof code === 'string' ? code : 'UPSTREAM_ERROR',
        message:
          typeof message === 'string' ? message : 'HappyShrimp 未返回任务 ID，请先核对提交记录。',
        exitCode: EXIT_CODES.GENERAL_ERROR,
      });
    }

    if (input.wait !== false) input.onSubmitted?.(taskId);
    let hint = `可用 qianwenai task get ${taskId} --out song.${format} 查询并下载，保存路径需重新指定。请勿重复提交。`;
    try {
      const { envelope, completed } = await tasks.waitForTaskDetailed(submitted, {
        wait: input.wait !== false,
        timeoutMs: input.timeoutMs ?? HAPPYSHRIMP_TIMEOUT_MS,
        pollIntervalMs: 5000,
      });
      if (envelope.data.task_status === 'FAILED') {
        hint = `请用 qianwenai task get ${taskId} 核对任务状态和失败原因。`;
        tasks.assertNotFailed(envelope);
      }
      const result = finalizeTaskEnvelope(envelope);
      result.meta.model = HAPPYSHRIMP_MODEL;
      if (!completed) {
        result.data.hint = hint;
        return result;
      }
      const url = musicAudioUrl(result.data, format);
      const path =
        input.download === false
          ? undefined
          : await downloadMusic(this.deps.downloader, url, taskId, input.out, format);
      result.data.audio = { ...buildAudio([{ url, path }]), format };
      return result;
    } catch (error) {
      if (error instanceof CliError && error.code === 'MUSIC_DOWNLOAD_FAILED') throw error;
      // There is already a billable job. Preserve its ID even if the GET or download failed.
      throw new CliError({
        code: error instanceof CliError ? error.code : 'MUSIC_TASK_ERROR',
        message: error instanceof CliError ? error.message : '查询音乐任务或保存音频失败。',
        exitCode: error instanceof CliError ? error.exitCode : EXIT_CODES.GENERAL_ERROR,
        model: HAPPYSHRIMP_MODEL,
        hint,
      });
    }
  }

  private async generateViaStream(
    model: string,
    body: Record<string, unknown>,
    input: MusicGenerateInput,
  ): Promise<SuccessEnvelope> {
    const chunks: string[] = [];
    let finalUrl: string | undefined;
    let requestId: string | undefined;
    let usage: Record<string, unknown> | undefined;
    const timeoutMs = input.timeoutMs ?? DEFAULT_MUSIC_TIMEOUT_MS;
    try {
      await withFieldRejectionHint(model, async () => {
        const stream = this.deps.client.generateStream(body, undefined, timeoutMs);
        for await (const event of stream) {
          if (event.requestId) requestId = event.requestId;
          if (event.audioData) chunks.push(event.audioData);
          if (event.url && isHttpUrl(event.url)) finalUrl = event.url;
          if (event.usage) usage = event.usage;
        }
      });
    } catch (error) {
      throw this.enrichStallError(error, timeoutMs);
    }

    const upstream: Record<string, unknown> = {};
    if (requestId) upstream.request_id = requestId;
    if (usage) upstream.usage = usage;
    const artifacts = await this.buildStreamArtifacts(finalUrl, chunks, input);
    const audio = buildAudio(artifacts);
    return this.deps.envelope.success({ audio }, this.extractMeta(upstream, model));
  }

  private enrichStallError(error: unknown, timeoutMs: number): unknown {
    if (error instanceof CliError && error.code === 'NETWORK_ERROR' && error.hint === undefined) {
      const seconds = Math.round(timeoutMs / 1000);
      return new CliError({
        code: error.code,
        message: error.message,
        exitCode: error.exitCode,
        ...(error.detail !== undefined ? { detail: error.detail } : {}),
        hint:
          `Fun-Music held the connection for ${seconds}s without returning audio. ` +
          `Generation can take several minutes and fun-music-preview may queue longer — ` +
          `retry with a larger window, e.g. \`--timeout 900\`, or try \`--model fun-music-v1\`.`,
      });
    }
    return error;
  }

  private async buildStreamArtifacts(
    finalUrl: string | undefined,
    chunks: string[],
    input: MusicGenerateInput,
  ): Promise<MusicArtifact[]> {
    if (finalUrl) {
      return this.buildArtifacts([finalUrl], input);
    }
    if (chunks.length === 0) return [];
    if (input.download === false) return [];
    const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk, 'base64')));
    if (bytes.length === 0) return [];
    const path = this.deps.downloader.writeBytes(new Uint8Array(bytes), 0, input.out, 'mp3');
    return [{ url: '', path }];
  }

  private async buildArtifacts(
    urls: string[],
    input: MusicGenerateInput,
  ): Promise<MusicArtifact[]> {
    if (input.download === false) {
      return urls.map((url) => ({ url }));
    }

    const artifacts: MusicArtifact[] = [];
    for (let index = 0; index < urls.length; index += 1) {
      const url = urls[index] as string;
      const path = await this.deps.downloader.download(url, index, input.out, 'mp3');
      artifacts.push({ url, path });
    }
    return artifacts;
  }

  private extractMeta(
    upstream: Record<string, unknown>,
    model: string,
  ): { requestId?: string; model?: string; usage?: Record<string, unknown> } {
    const meta: { requestId?: string; model?: string; usage?: Record<string, unknown> } = { model };
    if (typeof upstream.request_id === 'string' && upstream.request_id.length > 0) {
      meta.requestId = upstream.request_id;
    }
    const usage = upstream.usage;
    if (usage && typeof usage === 'object') meta.usage = usage as Record<string, unknown>;
    return meta;
  }
}

/** Fold the single generated track into the PRD `data.audio` object. */
function buildAudio(artifacts: MusicArtifact[]): Record<string, unknown> {
  const first = artifacts[0];
  if (!first?.url && !first?.path) {
    throw new CliError({
      code: 'UPSTREAM_ERROR',
      message: 'Music generation returned no usable audio URL or file.',
      exitCode: EXIT_CODES.GENERAL_ERROR,
    });
  }
  const audio: Record<string, unknown> = {};
  if (first.url !== undefined && first.url.length > 0) audio.url = first.url;
  if (first.path !== undefined) audio.path = first.path;
  const expiresIn = audio.url !== undefined ? expiresInFromUrl(audio.url as string) : undefined;
  if (expiresIn !== undefined) audio.expires_in = expiresIn;
  return audio;
}

function isHttpUrl(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://');
}
