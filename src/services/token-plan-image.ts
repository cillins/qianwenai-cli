import { readFileSync, statSync } from 'node:fs';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

export type ImageUse = 'image' | 'video' | 'chat';
export interface InlineImageRule {
  formats: readonly string[];
  max_mb: number;
  measured_as: 'file' | 'data-url';
}

// Intersection of the Token Plan model lists and native APIs with Data URL support.
// This describes input handling only. The gateway checks the subscription and quota.
const basic = ['jpeg', 'png', 'webp'];
const wan = [...basic, 'bmp'];
const qwen = [...wan, 'tiff', 'gif'];
const edit: InlineImageRule = { formats: qwen, max_mb: 10, measured_as: 'file' };
const wanImage: InlineImageRule = { formats: wan, max_mb: 20, measured_as: 'file' };
const vision: InlineImageRule = {
  formats: [...wan, 'tiff', 'heic'],
  max_mb: 50,
  measured_as: 'data-url',
};
const rules: Record<ImageUse, ReadonlyMap<string, InlineImageRule>> = {
  image: new Map([
    ['qwen-image-3.5', edit],
    ['qwen-image-3.0-pro', edit],
    ['qwen-image-2.0-pro', edit],
    ['qwen-image-2.0', edit],
  ]),
  video: new Map<string, InlineImageRule>([
    ['happywan', { formats: [...qwen, 'heic', 'heif'], max_mb: 30, measured_as: 'file' }],
    ['wan3.0-video', wanImage],
  ]),
  chat: new Map([
    ['qwen4-max', vision],
    ['qwen3.8-max', vision],
    ['qwen3.8-flash', vision],
    ['qwen3.7-plus', vision],
    ['qwen3.6-plus', vision],
    ['qwen3.6-flash', vision],
  ]),
};

export function inlineImageRule(use: ImageUse, model: string): InlineImageRule | undefined {
  return rules[use].get(model.trim().toLowerCase());
}

// Determine MIME type from file signatures rather than an untrusted extension.
export function imageFormat(bytes: Buffer): string | undefined {
  const prefix = bytes.toString('latin1', 0, 12);
  if (prefix.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (prefix.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP') return 'webp';
  if (prefix.startsWith('BM')) return 'bmp';
  if (/^GIF8[79]a/.test(prefix)) return 'gif';
  if (prefix.startsWith('II*\0') || prefix.startsWith('MM\0*')) return 'tiff';
  if (prefix.slice(4, 8) === 'ftyp') {
    if (['heic', 'heix', 'hevc', 'hevx'].includes(prefix.slice(8))) return 'heic';
    if (['mif1', 'msf1'].includes(prefix.slice(8))) return 'heif';
  }
  return undefined;
}

function invalid(model: string, code: string, message: string): never {
  throw new CliError({ model, code, message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

export function tokenPlanImageDataUrl(use: ImageUse, model: string, path: string): string {
  const rule = inlineImageRule(use, model);
  if (!rule) {
    invalid(
      model,
      'LOCAL_UPLOAD_UNSUPPORTED',
      `Token Plan 暂未适配 ${model} 的本地图片直传。请确认套餐支持该模型，并使用可访问的 HTTPS URL。`,
    );
  }
  const limit = rule.max_mb * 1024 * 1024;
  const encoded = rule.measured_as === 'data-url';
  function checkSize(size: number, prefixLength = 0) {
    const length = encoded ? prefixLength + Math.ceil(size / 3) * 4 : size;
    if (length > limit) {
      invalid(
        model,
        'FILE_TOO_LARGE',
        `${model} 的单张图片${encoded ? '编码后' : ''}不能超过 ${limit / 1024 / 1024} MB。请压缩图片后重试。`,
      );
    }
  }

  let bytes: Buffer;
  try {
    checkSize(statSync(path).size);
    bytes = readFileSync(path);
  } catch (error) {
    if (error instanceof CliError) throw error;
    invalid(model, 'INVALID_ASSET_INPUT', `无法读取本地图片，请检查路径和权限。`);
  }
  const format = imageFormat(bytes);
  if (!format || !rule.formats.includes(format)) {
    invalid(
      model,
      'INVALID_ASSET_INPUT',
      `${model} 无法识别或不支持这张图片。请使用 ${rule.formats.join('、').toUpperCase()} 格式。`,
    );
  }
  const prefix = `data:image/${format};base64,`;
  checkSize(bytes.length, prefix.length);
  return prefix + bytes.toString('base64');
}
