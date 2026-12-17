/** Validate all media and task combinations before opening files or requesting OSS credentials. */
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { VIDEO_MODES, videoReferenceOptions, type VideoProfile } from './video-capabilities.js';
import {
  videoSource,
  type MediaItem as Media,
  type VideoReferenceAssets,
} from './video-reference-assets.js';
import { inlineImageRule } from './token-plan-image.js';
import { OSS_RESOLVE_HEADER } from './asset-policy.js';

export interface VideoReferenceInput {
  firstFrame?: string;
  lastFrame?: string;
  refImage?: string[];
  refVideo?: string[];
  refAudio?: string[];
  refFile?: string;
  refLink?: string;
  mode?: string;
}

export function referenceFlags(input: VideoReferenceInput): string[] {
  return videoReferenceOptions.filter(([key]) => input[key] !== undefined).map(([, flag]) => flag);
}

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

type Fields = Record<string, unknown>;

function mediaFromFlags(input: VideoReferenceInput): Media[] {
  const media: Media[] = [];
  function add(type: string, url?: string) {
    if (url !== undefined) media.push({ type, url });
  }
  add('first_frame', input.firstFrame);
  add('last_frame', input.lastFrame);
  // Each type has its own numbering in the prompt. Preserve the order of each repeated flag.
  for (const url of input.refImage ?? []) add('reference_image', url);
  for (const url of input.refVideo ?? []) add('reference_video', url);
  for (const url of input.refAudio ?? []) add('reference_audio', url);
  add('file', input.refFile);
  add('link', input.refLink);
  return media;
}

function checkMedia(profile: VideoProfile, items: Media[]) {
  const rules = profile.references;
  const counts = new Map<string, number>();
  const allowed: Record<string, [string, number]> = {
    first_frame: ['--first-frame', 1],
    last_frame: ['--last-frame', 1],
    reference_image: ['--ref-image', rules.max_images],
    reference_video: ['--ref-video', rules.max_videos],
    reference_audio: ['--ref-audio', rules.max_audios],
    file: ['--ref-file', 1],
    link: ['--ref-link', 1],
  };
  for (const [i, item] of items.entries()) {
    if (
      !item ||
      typeof item.type !== 'string' ||
      !Object.hasOwn(allowed, item.type) ||
      typeof item.url !== 'string' ||
      !item.url.trim()
    )
      invalid(`${profile.id} 的第 ${i + 1} 份素材需要有效的 type 和 url。`);
    if ('reference_voice' in item)
      invalid('当前视频模型不支持 reference_voice，请使用 --ref-audio 做声音参考。');
    const [flag, max] = allowed[item.type];
    const count = (counts.get(item.type) ?? 0) + 1;
    counts.set(item.type, count);
    if (count > max) invalid(`${profile.id} 的 ${flag} 最多允许 ${max} 份。`);
  }
  const frames = (counts.get('first_frame') ?? 0) + (counts.get('last_frame') ?? 0);
  const refs = items.length - frames;
  const videos = counts.get('reference_video') ?? 0;
  const doc = counts.has('file') || counts.has('link');
  if (frames && refs) invalid('首尾帧（--first-frame、--last-frame）与 --ref-* 参考素材不能混用。');
  if (!rules.last_frame_only && counts.has('last_frame') && !counts.has('first_frame'))
    invalid('万相 3.0 的 --last-frame 需要同时提供 --first-frame。');
  if (doc && !rules.document_or_link)
    invalid(`${profile.id} 不支持 --ref-file 或 --ref-link，请使用万相 3.0。`);
  if (counts.has('file') && counts.has('link')) invalid('--ref-file 与 --ref-link 只能选一个。');
  if (refs > rules.max_total) invalid(`${profile.id} 最多允许 ${rules.max_total} 份参考素材。`);
  return { frames, refs, videos, doc };
}

function configureTask(
  profile: VideoProfile,
  items: Media[],
  parameters: Fields,
  prompt: string | undefined,
  modeFlag?: string,
  native = false,
) {
  const { frames, refs, videos, doc } = checkMedia(profile, items);
  const happy = profile.family === 'happywan';
  const requested = modeFlag ?? parameters.reference_task_type;
  const mode = requested === undefined ? (refs ? 'reference' : 'auto') : requested;
  if (typeof mode !== 'string' || !VIDEO_MODES.some((v) => v === mode))
    invalid('--mode 仅支持 auto、reference、edit 或 extend。');
  if (!happy && 'reference_task_type' in parameters)
    invalid(
      '万相 3.0 不接受 parameters.reference_task_type，请使用 --mode 并通过快捷参数提供素材。',
    );
  if (!items.length && !prompt?.trim()) invalid('请提供视频提示词或素材。');
  if (mode === 'reference' && !refs) invalid('--mode reference 至少需要一份参考素材。');
  // Wan enables expansion by default. Only an explicit opt-out conflicts with file/link input.
  if (doc && parameters.prompt_extend === false)
    invalid(
      '文档或网页参考要求开启提示词扩写，不能使用 --no-prompt-extend 或 parameters.prompt_extend=false。',
    );
  if (mode === 'edit' || mode === 'extend') {
    if (!videos) invalid(`--mode ${mode} 至少需要一个 --ref-video。`);
    if (!prompt?.trim()) invalid(`--mode ${mode} 需要用提示词描述如何编辑或延长视频。`);
    if (doc) invalid(`--mode ${mode} 不支持 --ref-file 或 --ref-link。`);
    if (happy) {
      if (mode === 'extend' && videos !== refs) invalid('HappyWan 延长模式仅接受 --ref-video。');
      if ('ratio' in parameters && parameters.ratio !== 'adaptive')
        invalid('HappyWan 编辑和延长要求 parameters.ratio=adaptive。');
      if (mode === 'edit' && 'duration' in parameters && parameters.duration !== -1)
        invalid('HappyWan 编辑要求 --duration -1，或省略时长。');
    } else {
      // Wan 3.0 selects these tasks from natural language. No task-type field exists.
      const intent = mode === 'edit' ? '编辑视频' : '延长视频';
      if (!prompt.trimStart().startsWith(intent)) prompt = intent + '，' + prompt;
    }
    if (!native) {
      parameters.ratio ??= 'adaptive';
      parameters.duration ??= -1;
    }
  }
  if (!native && happy && (refs || requested !== undefined)) parameters.reference_task_type = mode;
  if (parameters.ratio === 'UHD' || parameters.ratio === 'DCI') {
    if (parameters.resolution !== '4K' || frames)
      invalid('UHD 和 DCI 画幅仅适用于 HappyWan Prime 的非首尾帧 4K 任务。');
  }
  if (parameters.dynamic_range === 'hdr' && parameters.resolution !== '4K')
    invalid('HDR 输出要求 HappyWan Prime 和 4K 分辨率。');
  if (parameters.resolution === '4K' && parameters.output_format === 'mov')
    invalid('HappyWan Prime 4K 输出不支持 MOV。');
  return prompt;
}

export async function buildReferenceInput(
  profile: VideoProfile,
  options: VideoReferenceInput & { prompt?: string },
  parameters: Fields,
  assets: VideoReferenceAssets,
) {
  const items = mediaFromFlags(options);
  const prompt = configureTask(profile, items, parameters, options.prompt, options.mode);
  if (!items.length) return { input: { prompt }, extraHeaders: undefined };
  const result = await assets.resolve(
    profile.id,
    items,
    typeof parameters.duration === 'number' ? parameters.duration : undefined,
  );
  return {
    input: { ...(prompt?.trim() ? { prompt } : {}), media: result.media },
    extraHeaders: result.extraHeaders,
  };
}

function checkInlineMedia(profile: VideoProfile, type: string, url: string) {
  const header = /^data:(image|audio)\/([a-z0-9.+-]+);base64,/i.exec(url);
  if (!header) invalid('该素材类型不支持以 Data URL 传入，请使用公开 HTTPS 地址。');
  const mime = header[1].toLowerCase();
  const format = header[2].toLowerCase();
  const family = profile.family === 'happywan' ? 'happywan' : 'wan3.0-video';
  const images = inlineImageRule('video', family)!;
  const image =
    mime === 'image' &&
    ['reference_image', 'first_frame', 'last_frame'].includes(type) &&
    images.formats.includes(format === 'jpg' ? 'jpeg' : format);
  const audio =
    mime === 'audio' &&
    type === 'reference_audio' &&
    profile.family === 'happywan' &&
    ['mpeg', 'mp3', 'wav'].includes(format);
  if (!image && !audio) invalid('该模型或素材类型不支持此 Data URL 格式。');
  const data = url.slice(header[0].length);
  if (!data.length || data.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(data))
    invalid('素材的 Base64 编码无效。');
  const max = image ? images.max_mb : profile.references.audio_mb;
  if (Buffer.byteLength(data, 'base64') > max * 1024 * 1024)
    invalid(`单份素材不能超过 ${max} MB。`);
}

/** Never treat strings from a raw JSON body as local paths. */
export function checkNativeVideoInput(profile: VideoProfile, value: unknown, parameters: Fields) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid('--request 的 input 必须为对象。');
  const input = value as Fields;
  if ('img_url' in input || 'reference_urls' in input || 'reference_voice' in input)
    invalid('当前两个系列请通过 input.media 提供素材。');
  if (input.prompt !== undefined && typeof input.prompt !== 'string')
    invalid('input.prompt 必须为字符串。');
  const items = input.media === undefined ? [] : input.media;
  if (!Array.isArray(items)) invalid('input.media 必须为数组。');
  configureTask(profile, items, parameters, input.prompt, undefined, true);
  for (const { type, url } of items as Media[]) {
    if (/^data:/i.test(url)) {
      checkInlineMedia(profile, type, url);
      continue;
    }
    const kind = videoSource(url);
    if (type === 'link' && kind !== 'public') invalid('网页参考仅支持 HTTP/HTTPS 公开链接。');
    if (kind === 'local')
      invalid(
        '--request 不会读取本地素材路径，请改用 --first-frame、--last-frame 或对应的 --ref-* 参数。',
      );
  }
  return items.some((item: Media) => /^oss:\/\//i.test(item.url))
    ? { [OSS_RESOLVE_HEADER]: 'enable' }
    : undefined;
}
