import type { Command } from 'commander';
import { getEffectiveConfig } from '../../config/manager.js';
import {
  formatTextTable,
  outputJSON,
  outputText,
  resolveFormatFromCommand,
} from '../../output/format.js';
import {
  DEFAULT_IMAGE_MODEL,
  IMAGE_MODELS,
  findImageCapability,
  type ImageProfile,
} from '../../services/image-capabilities.js';
import {
  DEFAULT_VIDEO_MODEL,
  DOCUMENT_MODEL,
  videoReferenceOptions,
  videoSwitchOptions,
  VIDEO_MODES,
  type VideoProfile,
  VIDEO_MODELS,
  findVideoCapability,
} from '../../services/video-capabilities.js';
import type { VideoCapability } from '../../services/media-capability.js';
import { inlineImageRule } from '../../services/token-plan-image.js';
import { CliError, handleError } from '../../utils/errors.js';
import { EXIT_CODES } from '../../utils/exit-codes.js';
import { formatCmd } from '../../utils/runtime-mode.js';
import { addExamples } from '../../utils/commander-helpers.js';

interface Options {
  model?: string;
  output?: string;
}

const labels = {
  'text-to-image': '文生图',
  'image-edit': '图片编辑',
  'text-to-video': '文生视频',
  'image-to-video': '首帧',
  'last-frame': '单尾帧',
  'first-last-frame': '首尾帧',
  'reference-to-video': '多素材参考',
  'document-to-video': '文档或网页',
  'video-edit': '编辑',
  'video-extend': '延长',
} as const;
type Mode = keyof typeof labels;

function describeImage(model: ImageProfile) {
  const modes: Mode[] = [];
  const flags = ['--size'];
  if (model.generate) modes.push('text-to-image');
  if (model.edit) {
    modes.push('image-edit');
    flags.push('--image');
  }
  if (model.maxImages > 1) flags.push('--n');
  return {
    id: model.id,
    output: 'image' as const,
    token_plan_inline_image: inlineImageRule('image', model.id) ?? null,
    modes,
    default_for: model.id === DEFAULT_IMAGE_MODEL ? [...modes] : [],
    flags,
    size_presets: model.generate ? model.sizes : [],
    edit_size_presets: model.edit ? model.sizes : [],
    max_images: model.maxImages,
    min_pixels: model.minPixels,
    max_aspect_ratio: model.maxAspectRatio,
    notes: model.notes,
  };
}

function videoConstraints(model: VideoProfile): string[] {
  const constraints: string[] = [];
  if (model.promptExtend && model.references.document_or_link)
    constraints.push('文档或网页参考必须开启提示词扩写，不能使用 --no-prompt-extend。');
  if (model.family === 'happywan')
    constraints.push('编辑和延长仅支持 --ratio adaptive，可省略画幅参数。');
  if (model.ratios.includes('UHD') || model.ratios.includes('DCI'))
    constraints.push('UHD 和 DCI 画幅要求 --resolution 4K，不能指定首帧或尾帧。');
  if (model.dynamicRanges?.includes('hdr'))
    constraints.push('--dynamic-range hdr 要求 --resolution 4K。');
  if (model.resolutions.includes('4K') && model.outputFormats?.includes('mov'))
    constraints.push('4K 输出不支持 --output-format mov。');
  return constraints;
}

function describeVideo(model: VideoProfile) {
  const limits = model.references;
  const modes: Mode[] = ['text-to-video', 'image-to-video', 'first-last-frame'];
  if (limits.last_frame_only) modes.push('last-frame');
  modes.push('reference-to-video', 'video-edit', 'video-extend');
  if (limits.document_or_link) modes.push('document-to-video');
  const defaults: Mode[] =
    model.id === DEFAULT_VIDEO_MODEL
      ? [...modes]
      : model.id === DOCUMENT_MODEL
        ? ['document-to-video']
        : [];
  const flags: string[] = videoReferenceOptions
    .filter(([key]) => limits.document_or_link || (key !== 'refFile' && key !== 'refLink'))
    .map(([, flag]) => flag);
  flags.push('--duration', '--resolution', '--ratio');
  for (const [key, name] of videoSwitchOptions) {
    if (key === 'promptExtend' && !model.promptExtend) continue;
    flags.push('--' + name, '--no-' + name);
  }
  if (model.dynamicRanges?.length) flags.push('--dynamic-range');
  if (model.outputFormats?.length) flags.push('--output-format');
  if (model.saveLastFrame) flags.push('--save-last-frame');
  return {
    id: model.id,
    output: 'video' as const,
    token_plan_inline_image: inlineImageRule('video', model.id) ?? null,
    token_plan_inline_audio: model.id === 'happywan',
    modes,
    default_for: defaults,
    flags,
    reference_limits: limits,
    task_modes: VIDEO_MODES,
    resolutions: model.resolutions,
    duration_seconds: model.duration,
    ratios: model.ratios,
    prompt_extend: model.promptExtend,
    // Informational API defaults. The request builder sends only explicit switches.
    switch_defaults: {
      audio: true,
      watermark: false,
      ...(model.promptExtend ? { prompt_extend: true } : {}),
    },
    dynamic_ranges: model.dynamicRanges ?? [],
    output_formats: model.outputFormats ?? [],
    constraints: videoConstraints(model),
    notes: model.notes,
  };
}

type MediaModel = ReturnType<typeof describeImage> | ReturnType<typeof describeVideo>;

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', exitCode: EXIT_CODES.INVALID_ARGUMENT, message });
}

export function queryCapabilities(id: string | undefined, opts: Options): MediaModel[] {
  const output = opts.output;
  if (output !== undefined && output !== 'image' && output !== 'video') {
    invalid('--output 仅支持 image 或 video。');
  }
  if (id !== undefined && opts.model !== undefined && id !== opts.model) {
    invalid('位置参数与 --model 必须指定同一型号。');
  }
  const key = (id ?? opts.model)?.trim();
  if (key === '') invalid('请提供非空的模型 ID。');
  if (key !== undefined) {
    const image = findImageCapability(key);
    if (image && output !== 'video') return [describeImage(image)];
    const video = findVideoCapability(key);
    if (video && output !== 'image') return [describeVideo(video)];
    if (image || video) invalid('模型类型与 --output 不匹配。');
    throw new CliError({
      code: 'MODEL_NOT_FOUND',
      exitCode: EXIT_CODES.NOT_FOUND,
      message: '本地生图和视频能力表未收录该型号，无法判断平台是否支持。',
      hint: formatCmd('models capabilities'),
    });
  }
  return [
    ...(output === 'video' ? [] : IMAGE_MODELS.map(describeImage)),
    ...(output === 'image' ? [] : VIDEO_MODELS.map(describeVideo)),
  ];
}

function durationLabel(d: VideoCapability['duration']): string {
  if (!d) return '';
  if (!('min' in d)) return d.join('/') + ' 秒';
  return (d.min === d.max ? d.min : d.min + '–' + d.max) + ' 秒' + (d.auto ? '，-1 自动' : '');
}

function modeLabel(m: MediaModel): string {
  if (m.output === 'video' && m.default_for.length === m.modes.length)
    return m.modes.map((mode) => labels[mode]).join('、') + '（默认）';
  return m.modes.map((mode) => labels[mode] + (m.default_for.includes(mode) ? '*' : '')).join('、');
}

function summary(m: MediaModel): string {
  if (m.output === 'image') {
    return m.size_presets.join('/') + ' · 最多 ' + m.max_images + ' 张';
  }
  return (
    [m.resolutions.join('/'), durationLabel(m.duration_seconds)].filter(Boolean).join(' · ') ||
    '原生参数'
  );
}

function details(m: MediaModel): string {
  const lines = [m.id + '  ' + modeLabel(m)];
  if (m.output === 'image') {
    lines.push('  --size          宽*高或下方预设');
    if (m.size_presets.length) lines.push('  文生图预设      ' + m.size_presets.join(' / '));
    if (m.edit_size_presets.length)
      lines.push('  图片编辑预设    ' + m.edit_size_presets.join(' / '));
    lines.push('  --n             1–' + m.max_images);
    if (m.max_aspect_ratio) lines.push('  最大长短边比    ' + m.max_aspect_ratio + '∶1');
  } else {
    if (m.resolutions.length) lines.push('  --resolution    ' + m.resolutions.join(' / '));
    const r = m.reference_limits;
    lines.push(
      '  --duration      ' + durationLabel(m.duration_seconds),
      '  --ratio         ' + m.ratios.join(' / '),
    );
    if (m.dynamic_ranges.length) lines.push('  --dynamic-range  ' + m.dynamic_ranges.join(' / '));
    if (m.output_formats.length) lines.push('  --output-format  ' + m.output_formats.join(' / '));
    if (m.flags.includes('--save-last-frame'))
      lines.push('  --save-last-frame <path>  将生成视频的尾帧保存为 JPEG，可与 --out 一起使用。');
    lines.push(
      '  --audio / --no-audio          默认生成音频',
      '  --watermark / --no-watermark  默认不加水印',
    );
    if (m.prompt_extend) lines.push('  --prompt-extend / --no-prompt-extend  默认开启提示词扩写');
    lines.push('  省略开关时不发送相应字段，使用接口默认值。');
    lines.push(
      '  --mode          ' + m.task_modes.join(' / '),
      '  --first-frame   单张首帧图片，可用文件路径或 URL',
      '  --last-frame    ' +
        (r.last_frame_only ? '可单独使用，也可配合 --first-frame' : '需配合 --first-frame'),
      `  --ref-image     最多 ${r.max_images} 张，每张 ≤ ${r.image_mb} MB`,
      `  --ref-video     最多 ${r.max_videos} 段，共 ≤ ${r.video_seconds} 秒，每段 ≤ ${r.video_mb} MB`,
      `  --ref-audio     最多 ${r.max_audios} 段，共 ≤ ${r.audio_seconds} 秒，每段 ≤ ${r.audio_mb} MB`,
      `  参考素材        合计最多 ${r.max_total} 份，不能与首尾帧混用`,
    );
    if (r.document_or_link)
      lines.push('  --ref-file / --ref-link    一份文档（≤100 MB）或一个公开网页');
    for (const constraint of m.constraints) lines.push('  ' + constraint);
    lines.push(
      '  套餐本地直传    ' +
        (m.token_plan_inline_audio
          ? '图片、音频'
          : m.token_plan_inline_image
            ? '图片'
            : '未适配 Prime 本地直传'),
    );
  }
  const rule = m.token_plan_inline_image;
  if (m.output === 'video' && rule) {
    lines.push('  图片格式        ' + rule.formats.join('/').toUpperCase());
  }
  if (m.output === 'image' && m.flags.includes('--image')) {
    lines.push('  --image         单张待编辑图片，可用文件路径或 URL');
    lines.push(
      '  Token Plan      ' +
        (rule
          ? `本地图片随请求直传，原图 ≤ ${rule.max_mb} MB，${rule.formats.join('/').toUpperCase()}`
          : 'CLI 未适配该模型的本地图片直传'),
    );
  }
  if (m.notes) lines.push('  ' + m.notes);
  lines.push('  完整命令帮助    ' + formatCmd(m.output + ' generate --help'));
  return lines.join('\n');
}

const notice = '仅显示本地 CLI 适配的快捷参数，未核验账号权限或模型在线状态。';

function render(models: MediaModel[]): string {
  const text =
    models.length === 1
      ? details(models[0])
      : formatTextTable(
          ['模型 ID', '用途', '参数摘要'],
          models.map((m) => [m.id, modeLabel(m), summary(m)]),
          0,
        );
  const parts = [text, ''];
  if (models.some((m) => m.default_for.length)) parts.push('* 表示默认型号。');
  if (models.length > 1)
    parts.push('查看单个型号的限制请运行 ' + formatCmd('models capabilities <id>'));
  parts.push(notice);
  return parts.join('\n');
}

export function registerCapabilities(models: Command): void {
  const command = models
    .command('capabilities [id]')
    .description('Show offline image and video model capabilities and supported flags')
    .option('--model <id>', 'Look up a single model by ID')
    .option('--output <type>', 'Filter by output type: image or video')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)')
    .action(function (this: Command, id: string | undefined, opts: Options) {
      const format = resolveFormatFromCommand(this, getEffectiveConfig());
      try {
        const result = queryCapabilities(id, opts);
        if (format === 'json') {
          outputJSON({ source: 'local', account_checked: false, models: result });
        } else {
          outputText(render(result));
        }
      } catch (error) {
        handleError(error, format);
      }
    });
  addExamples(command, [
    formatCmd('models capabilities --output image'),
    formatCmd(`models capabilities ${DEFAULT_IMAGE_MODEL}`),
    formatCmd('models capabilities --model happywan --format json'),
  ]);
}
