import { constants } from 'node:buffer';
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { validateLocalMediaTiming } from './video-reference-probe.js';
import { findVideoCapability, type VideoProfile } from './video-capabilities.js';
import { OSS_RESOLVE_HEADER } from './asset-policy.js';
import { isTokenPlanToken } from './endpoint-resolver.js';
import { OssUploader } from './oss-uploader.js';
import { imageFormat, inlineImageRule, tokenPlanImageDataUrl } from './token-plan-image.js';

export interface MediaItem {
  type: string;
  url: string;
}

export interface VideoReferenceAssets {
  resolve(
    model: string,
    items: readonly MediaItem[],
    outputSeconds?: number,
  ): Promise<{ media: MediaItem[]; extraHeaders?: Record<string, string> }>;
}

const imageTypes = new Set(['first_frame', 'last_frame', 'reference_image']);
const flags = new Map([
  ['first_frame', '--first-frame'],
  ['last_frame', '--last-frame'],
  ['reference_image', '--ref-image'],
  ['reference_video', '--ref-video'],
  ['reference_audio', '--ref-audio'],
  ['file', '--ref-file'],
  ['link', '--ref-link'],
]);

function invalid(message: string, code = 'INVALID_ASSET_INPUT'): never {
  throw new CliError({ code, message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

function assetError(error: unknown, label: string, uploading = false): never {
  // The upload policy response may contain signed URLs, paths or the rejected key.
  if (uploading) {
    throw new CliError({
      code: error instanceof CliError ? error.code : 'UPLOAD_FAILED',
      exitCode: error instanceof CliError ? error.exitCode : EXIT_CODES.NETWORK_ERROR,
      message:
        label +
        (error instanceof CliError && error.code === 'FILE_TOO_LARGE'
          ? '文件超过临时上传限制，请压缩后重试。'
          : '临时上传失败，请检查网络和上传权限。'),
    });
  }
  if (!(error instanceof CliError)) throw error;
  throw new CliError({
    code: error.code,
    exitCode: error.exitCode,
    message: label + error.message,
  });
}

export function videoSource(url: string): 'public' | 'oss' | 'local' {
  if (!url.trim() || url.includes('\0') || /^[/\\]{2}/.test(url)) {
    invalid('请提供有效的本地素材路径或 URL。');
  }
  if (!/^[a-z][\w+.-]*:/i.test(url) || /^[a-z]:[/\\]/i.test(url)) return 'local';
  if (/^(https?|oss):\/\/[^/\s]/i.test(url) && !/\s/.test(url) && URL.canParse(url)) {
    const parsed = new URL(url);
    if (parsed.hostname && !parsed.username && !parsed.password) {
      if (parsed.protocol !== 'oss:') return 'public';
      if (parsed.pathname.length > 1) return 'oss';
    }
  }
  // Signed URLs and data URLs must not be echoed in diagnostics.
  invalid('请使用有效的 HTTP/HTTPS 链接、临时 oss:// 地址或本地文件路径。');
}

function readHeader(path: string, limitMB: number) {
  try {
    const stat = statSync(path);
    if (!stat.isFile() || !stat.size) invalid('请提供非空的本地素材文件。');
    if (stat.size > limitMB * 1024 * 1024) {
      invalid(`单个素材文件不能超过 ${limitMB} MB。请压缩后重试。`, 'FILE_TOO_LARGE');
    }
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(512);
      return { size: stat.size, bytes: buffer.subarray(0, readSync(fd, buffer)) };
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    if (err instanceof CliError) throw err;
    invalid('无法读取本地素材，请检查路径和权限。');
  }
}

function isDocument(path: string, bytes: Buffer): boolean {
  const ext = extname(path).toLowerCase();
  const prefix = bytes.toString('latin1');
  if (ext === '.pdf') return prefix.startsWith('%PDF-');
  if (['.docx', '.xlsx', '.pptx'].includes(ext)) return prefix.startsWith('PK\x03\x04');
  if (['.doc', '.xls', '.ppt'].includes(ext)) {
    return prefix.startsWith('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1');
  }
  if (ext === '.md' || ext === '.txt') {
    return !prefix.includes('\0') || prefix.startsWith('\xff\xfe') || prefix.startsWith('\xfe\xff');
  }
  return false;
}

function checkLocal(profile: VideoProfile, { type, url }: MediaItem, plan: boolean) {
  const model = profile.id;
  const family = model.replace(/-prime$/, '');
  const happy = profile.family === 'happywan';
  const image = imageTypes.has(type);
  // Only HappyWan explicitly allows audio data URLs. Temporary OSS requires a pay-as-you-go key.
  const inline = model === family && (image || (type === 'reference_audio' && happy));
  if (plan && !inline) {
    invalid(
      `Token Plan 暂不支持 ${model} 的这类本地素材直传，请使用可公开访问的 HTTPS 链接。`,
      'LOCAL_UPLOAD_UNSUPPORTED',
    );
  }
  if (image) {
    const rule = inlineImageRule('video', family)!;
    const { size, bytes } = readHeader(url, rule.max_mb);
    const format = imageFormat(bytes);
    if (!format || !rule.formats.includes(format)) {
      invalid(`请使用 ${rule.formats.join('、').toUpperCase()} 格式的图片。`);
    }
    if (
      !happy &&
      format === 'png' &&
      bytes.toString('ascii', 12, 16) === 'IHDR' &&
      (bytes[25] === 4 || bytes[25] === 6)
    ) {
      invalid('万相 3.0 不支持含透明通道的 PNG，请移除透明通道或转换为 JPEG。');
    }
    return { size };
  }
  if (type === 'file') {
    const { size, bytes } = readHeader(url, 100);
    if (!isDocument(url, bytes)) {
      invalid('请使用 DOCX、DOC、XLSX、XLS、PPTX、PPT、PDF、TXT 或 MD 文档。');
    }
    return { size };
  }
  if (type === 'reference_video') {
    const { size, bytes } = readHeader(url, profile.references.video_mb);
    const atom = bytes.toString('latin1', 4, 8);
    const brand = bytes.toString('latin1', 8, 12);
    const videoBrand = /^(iso.|mp4.|avc1|M4V |qt {2}|dash|MSNV|XAVC)$/.test(brand);
    if (!(atom === 'ftyp' && videoBrand) && !['moov', 'mdat', 'wide'].includes(atom)) {
      invalid('请使用 MP4 或 MOV 格式的视频。');
    }
    return { size };
  }
  const { size, bytes } = readHeader(url, profile.references.audio_mb);
  const prefix = bytes.toString('latin1', 0, 12);
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WAVE') return { size, mime: 'audio/wav' };
  if (prefix.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) {
    return { size, mime: 'audio/mpeg' };
  }
  invalid('请使用 WAV 或 MP3 格式的音频。');
}

function audioDataUrl(path: string, mime: string): string {
  try {
    return `data:${mime};base64,${readFileSync(path, 'base64')}`;
  } catch {
    invalid('无法读取本地音频，请检查路径和权限。');
  }
}

export function createVideoReferenceAssets(token: string): VideoReferenceAssets {
  const plan = isTokenPlanToken(token);
  const uploader = new OssUploader();
  return {
    async resolve(model, items, outputSeconds) {
      // Validate the entire batch before the first upload or full file read.
      const profile = findVideoCapability(model);
      if (!profile) {
        invalid('视频参考素材仅支持 happywan 和 wan3.0-video 及其 Prime 版本。');
      }
      const id = profile.id;
      const counts = new Map<string, number>();
      let encodedLength = 0;
      const checked = items.map(({ type, url }, index) => {
        const flag = flags.get(type);
        if (!flag) invalid(`第 ${index + 1} 份素材类型无效。`);
        const count = (counts.get(type) ?? 0) + 1;
        counts.set(type, count);
        const label = `第 ${index + 1} 份素材（${flag} 第 ${count} 项）`;
        try {
          if (!profile.references.document_or_link && (type === 'file' || type === 'link')) {
            invalid('文档和网页仅支持 wan3.0-video 和 wan3.0-video-prime。');
          }
          const kind = videoSource(url);
          if (type === 'link' && kind !== 'public') {
            invalid('仅支持 HTTP/HTTPS 公开网页链接。');
          }
          const local = kind === 'local' ? checkLocal(profile, { type, url }, plan) : undefined;
          if (plan && local) encodedLength += Math.ceil(local.size / 3) * 4;
          if (encodedLength >= constants.MAX_STRING_LENGTH) {
            invalid(
              '加入后素材编码总量超出请求可容纳的大小，请改用 HTTPS 链接。',
              'FILE_TOO_LARGE',
            );
          }
          return { type, url, local, label };
        } catch (error) {
          assetError(error, label);
        }
      });

      validateLocalMediaTiming(id, items, outputSeconds);
      const media: MediaItem[] = [];
      for (const { type, url, local, label } of checked) {
        let resolved = url;
        if (local) {
          try {
            if (!plan) resolved = (await uploader.upload(url, { model: id, apiKey: token })).ossUrl;
            else if (local.mime) resolved = audioDataUrl(url, local.mime);
            else resolved = tokenPlanImageDataUrl('video', id, url);
          } catch (error) {
            assetError(error, label, !plan);
          }
        }
        media.push({ type, url: resolved });
      }
      return media.some(({ url }) => /^oss:\/\//i.test(url))
        ? { media, extraHeaders: { [OSS_RESOLVE_HEADER]: 'enable' } }
        : { media };
    },
  };
}
