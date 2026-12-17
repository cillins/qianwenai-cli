// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { MappingRegistry, type MappingKey } from '../api/providers/mapping-registry.js';
import type { RequestPayloadParser } from './request-payload-parser.js';
import type { LayerConflictDetector } from './layer-conflict-detector.js';
import type { DefaultModelResolver } from './default-model-resolver.js';
import type { ModelDeprecationGuard } from './model-deprecation-guard.js';
import type { AssetPolicy } from './asset-policy.js';
import type { InvocationEnvelope } from './invocation-envelope.js';
import { withFieldRejectionHint } from './invocation-envelope.js';
import type { ImageClient } from '../api/providers/dashscope/image-client.js';
import type { ImageDownloader } from './image-downloader.js';
import type { Layer2Assignment, SuccessEnvelope } from '../types/invocation-params.js';
import type { ImageArtifact } from '../types/image.js';
import { expiresInFromUrl } from '../utils/expiry.js';
import { findImageCapability, IMAGE_MODELS, type ImageProfile } from './image-capabilities.js';

const IMAGE_COMMAND = 'image generate';
const IMAGE_TASK_MODE = 'image';
const SIZE_SHAPE = /^\d+\*\d+$/;

export const DEFAULT_IMAGE_TIMEOUT_MS = 5 * 60 * 1000;

export interface ImageGenerateInput {
  prompt?: string;
  model?: string;
  size?: string;
  n?: number;
  image?: string;
  out?: string;
  responseFormat?: 'b64';
  request?: string;
  download?: boolean;
  timeoutMs?: number;
}

export interface ImageServiceDeps {
  parser: RequestPayloadParser;
  conflictDetector: LayerConflictDetector;
  modelResolver: DefaultModelResolver;
  registry: MappingRegistry;
  assetPolicy: AssetPolicy;
  envelope: InvocationEnvelope;
  client: ImageClient;
  downloader: ImageDownloader;
  context: () => { site: string; account: string };
  deprecationGuard?: ModelDeprecationGuard;
}

const imageMapping: MappingKey = {
  command: IMAGE_COMMAND,
  protocol: 'dashscope-native',
  modelFamily: 'qwen',
  taskMode: IMAGE_TASK_MODE,
};

export function registerImageMappings(registry: MappingRegistry): void {
  registry.register({
    key: imageMapping,
    fieldTemplates: {
      '--size': 'parameters.size',
      '--n': 'parameters.n',
      '--image': 'input.messages[].content[].image',
    },
    capabilities: { streaming: false, asynchronous: false },
    filePolicy: { allowBase64: false, allowTempUpload: true, allowImageDataUrl: true },
  });
}

function invalidArg(message: string): CliError {
  return new CliError({
    code: 'INVALID_ARGUMENT',
    message,
    exitCode: EXIT_CODES.INVALID_ARGUMENT,
  });
}

function requireImageProfile(id: unknown): ImageProfile {
  const profile = typeof id === 'string' ? findImageCapability(id) : undefined;
  if (!profile)
    throw invalidArg(
      '生图和图片编辑仅支持 Qwen Image 系列。可用型号包括 ' +
        IMAGE_MODELS.map((item) => item.id).join('、') +
        '。',
    );
  return profile;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function resolveSize(size: string, profile: ImageProfile): string {
  const model = profile.id;
  const preset = size.toUpperCase();
  if (profile.sizes.includes(preset)) return preset === '1K' ? '1024*1024' : '2048*2048';

  const [width, height] = size.split('*').map(Number);
  if (
    !SIZE_SHAPE.test(size) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isSafeInteger(width * height)
  ) {
    throw invalidArg(
      '--size must be a positive width*height (e.g. "1024*1024") or a 1K or 2K preset.',
    );
  }
  const maxPixels = 2048 ** 2;
  if (width * height < profile.minPixels || width * height > maxPixels) {
    throw invalidArg(
      `--size for "${model}" must contain ${profile.minPixels} to ${maxPixels} pixels.`,
    );
  }
  const ratio = profile.maxAspectRatio;
  if (ratio && (width > ratio * height || height > ratio * width)) {
    throw invalidArg(
      `--size for "${model}" must have an aspect ratio between 1:${ratio} and ${ratio}:1.`,
    );
  }
  return size;
}

export class ImageService {
  /** Populated after `buildRequest`; non-null when the model has a retirement notice. */
  lastDeprecationNotice: string | null = null;

  constructor(private readonly deps: ImageServiceDeps) {}

  private layer2Assignments(input: ImageGenerateInput): Layer2Assignment[] {
    const assignments: Layer2Assignment[] = [];
    if (input.size !== undefined) {
      assignments.push({ flag: '--size', paths: ['parameters.size'] });
    }
    if (input.n !== undefined) {
      assignments.push({ flag: '--n', paths: ['parameters.n'] });
    }
    if (input.image !== undefined) {
      assignments.push({ flag: '--image', paths: ['input'] });
    }
    return assignments;
  }

  async buildRequest(input: ImageGenerateInput): Promise<{
    model: string;
    body: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
  }> {
    const hasPrompt = typeof input.prompt === 'string' && input.prompt.length > 0;
    const hasRequest = typeof input.request === 'string' && input.request.length > 0;

    if (!hasPrompt && !hasRequest) {
      throw invalidArg('Provide a prompt or a --request body for image generate.');
    }

    const raw = hasRequest ? this.deps.parser.parse(input.request as string).body : {};
    // Validate both sources before an explicit flag can mask an unsupported native model.
    if (raw.model !== undefined) requireImageProfile(raw.model);
    if (input.model !== undefined && !input.model.trim()) throw invalidArg('--model 不能为空。');
    const body = this.deps.conflictDetector.applyModelOverride(raw, input.model);
    const requestHasInput = Object.hasOwn(body, 'input');
    if (hasPrompt && requestHasInput) {
      throw invalidArg('A prompt cannot be combined with request.input. Use one or the other.');
    }
    const profile = requireImageProfile(
      await this.deps.modelResolver.resolve(
        { command: IMAGE_COMMAND, taskMode: IMAGE_TASK_MODE },
        typeof body.model === 'string' ? body.model : undefined,
      ),
    );
    const model = profile.id;
    body.model = model;
    this.deps.conflictDetector.assertNoConflict(this.layer2Assignments(input), body);
    const editMode = input.image !== undefined;
    if (editMode && !hasPrompt) {
      throw invalidArg('Provide an editing prompt with --image.');
    }

    if (
      (input.size !== undefined || input.n !== undefined) &&
      body.parameters !== undefined &&
      !isRecord(body.parameters)
    ) {
      throw invalidArg('--request field "parameters" must be an object when using --size or --n.');
    }
    const parameters = record(body.parameters);
    if (input.n !== undefined) {
      if (!Number.isInteger(input.n) || input.n <= 0) {
        throw invalidArg('--n must be a positive integer.');
      }
      if (input.n > profile.maxImages) {
        throw invalidArg(`--n exceeds the limit of ${profile.maxImages} for "${model}".`);
      }
      parameters.n = input.n;
    }
    if (input.size !== undefined) parameters.size = resolveSize(input.size, profile);
    if (Object.keys(parameters).length > 0) body.parameters = parameters;

    this.lastDeprecationNotice =
      (await this.deps.deprecationGuard?.notifyIfDeprecated(model)) ?? null;
    let extraHeaders: Record<string, string> | undefined;
    if (hasPrompt && !requestHasInput) {
      const built = await this.buildInput(input, model, editMode);
      body.input = built.input;
      extraHeaders = built.extraHeaders;
    }

    return { model, body, ...(extraHeaders ? { extraHeaders } : {}) };
  }

  private async buildInput(
    input: ImageGenerateInput,
    model: string,
    editMode: boolean,
  ): Promise<{
    input: { messages: Array<{ role: string; content: Array<Record<string, unknown>> }> };
    extraHeaders?: Record<string, string>;
  }> {
    const prompt = input.prompt as string;
    const content: Array<Record<string, unknown>> = [];
    let extraHeaders: Record<string, string> | undefined;

    if (editMode) {
      const entry = this.deps.registry.require(imageMapping);
      const ctx = this.deps.context();
      const asset = await this.deps.assetPolicy.resolve(
        input.image as string,
        { site: ctx.site, account: ctx.account, model },
        entry.filePolicy,
      );
      content.push({ image: asset.url });
      if (asset.extraHeaders) extraHeaders = { ...asset.extraHeaders };
    }

    content.push({ text: prompt });
    return {
      input: { messages: [{ role: 'user', content }] },
      ...(extraHeaders ? { extraHeaders } : {}),
    };
  }

  extractUrls(upstream: Record<string, unknown>): string[] {
    const output =
      upstream.output && typeof upstream.output === 'object'
        ? (upstream.output as Record<string, unknown>)
        : undefined;
    if (!output) return [];
    const fromChoices = this.urlsFromChoices(output.choices);
    if (fromChoices.length > 0) return fromChoices;
    return this.urlsFromResults(output.results);
  }

  private urlsFromChoices(choices: unknown): string[] {
    if (!Array.isArray(choices)) return [];
    const urls: string[] = [];
    for (const choice of choices) {
      if (!choice || typeof choice !== 'object') continue;
      const message = (choice as Record<string, unknown>).message;
      if (!message || typeof message !== 'object') continue;
      const content = (message as Record<string, unknown>).content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        const image = (part as Record<string, unknown>).image;
        if (typeof image === 'string' && image.length > 0) urls.push(image);
      }
    }
    return urls;
  }

  private urlsFromResults(results: unknown): string[] {
    if (!Array.isArray(results)) return [];
    const urls: string[] = [];
    for (const result of results) {
      if (!result || typeof result !== 'object') continue;
      const url = (result as Record<string, unknown>).url;
      if (typeof url === 'string' && url.length > 0) urls.push(url);
    }
    return urls;
  }

  async generate(input: ImageGenerateInput): Promise<SuccessEnvelope> {
    const { model, body, extraHeaders } = await this.buildRequest(input);
    const upstream = await withFieldRejectionHint(model, () =>
      this.deps.client.generate(body, extraHeaders, input.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS),
    );
    const urls = this.extractUrls(upstream);
    const artifacts = await this.buildArtifacts(urls, input);
    const data = { images: this.toImages(artifacts) };
    return this.deps.envelope.success(
      data,
      this.extractMeta(upstream, model, body, artifacts.length),
    );
  }

  private async buildArtifacts(
    urls: string[],
    input: ImageGenerateInput,
  ): Promise<ImageArtifact[]> {
    if (input.download === false) {
      return urls.map((url) => ({ url }));
    }

    if (input.responseFormat === 'b64') {
      const artifacts: ImageArtifact[] = [];
      for (const url of urls) {
        const bytes = await this.deps.downloader.fetchBytes(url);
        artifacts.push({ url, b64: Buffer.from(bytes).toString('base64') });
      }
      return artifacts;
    }

    const artifacts: ImageArtifact[] = [];
    for (let index = 0; index < urls.length; index += 1) {
      const url = urls[index] as string;
      const path = await this.deps.downloader.download(url, index, input.out, 'png');
      artifacts.push({ url, path });
    }
    return artifacts;
  }

  private toImages(artifacts: ImageArtifact[]): Array<Record<string, unknown>> {
    return artifacts.map((artifact, index) => {
      const image: Record<string, unknown> = { index: index + 1, url: artifact.url };
      if (artifact.path !== undefined) image.path = artifact.path;
      if (artifact.b64 !== undefined) image.b64 = artifact.b64;
      const expiresIn = expiresInFromUrl(artifact.url);
      if (expiresIn !== undefined) image.expires_in = expiresIn;
      return image;
    });
  }

  private extractMeta(
    upstream: Record<string, unknown>,
    model: string,
    body: Record<string, unknown>,
    count: number,
  ): { requestId?: string; model?: string; usage?: Record<string, unknown> } {
    const meta: { requestId?: string; model?: string; usage?: Record<string, unknown> } = { model };
    if (typeof upstream.request_id === 'string' && upstream.request_id.length > 0) {
      meta.requestId = upstream.request_id;
    }
    const usage = buildImageUsage(body, count, record(upstream.usage));
    if (usage !== undefined) meta.usage = usage;
    return meta;
  }
}

/** Prefer actual dimensions reported by the upstream service. */
function buildImageUsage(
  body: Record<string, unknown>,
  count: number,
  reported: Record<string, unknown> = {},
): Record<string, unknown> | undefined {
  const usage: Record<string, unknown> = {};
  if (count > 0) usage.image_count = count;
  const width = reported.output_width ?? reported.width;
  const height = reported.output_height ?? reported.height;
  if (typeof width === 'number' && typeof height === 'number') {
    usage.width = width;
    usage.height = height;
  } else {
    const size = reported.size ?? record(body.parameters).size;
    if (typeof size === 'string' && SIZE_SHAPE.test(size)) {
      [usage.width, usage.height] = size.split('*').map(Number);
    }
  }
  return Object.keys(usage).length > 0 ? usage : undefined;
}
