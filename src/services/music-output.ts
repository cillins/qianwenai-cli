import { statSync, lstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { isMusicUrl } from '../api/providers/dashscope/task-client.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';
import { preflightOutPath } from '../utils/out-path.js';
import type { ImageDownloader } from './image-downloader.js';

function isDirectory(path: string): boolean {
  return path.endsWith('/') || !!statSync(path, { throwIfNoEntry: false })?.isDirectory();
}

/** Resolve a local encoding choice without guessing from a signed URL. */
export function musicFileFormat(out?: string, requested?: string): 'mp3' | 'wav' {
  function invalid(message: string): never {
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message,
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    });
  }
  if (requested !== undefined && requested !== 'mp3' && requested !== 'wav') {
    invalid('--audio-format 仅支持 mp3 或 wav。');
  }
  if (out === undefined) return requested ?? 'mp3';
  if (!out.trim() || out.includes('\0') || /^[a-z]+:\/\//i.test(out)) {
    invalid('--out 需要本地音乐文件路径或目录。');
  }
  if (isDirectory(out)) return requested ?? 'mp3';
  const extension = extname(out).toLowerCase();
  if (!extension) return requested ?? 'mp3';
  if (extension !== '.wav' && extension !== '.mp3') {
    invalid('HappyShrimp 的 --out 仅支持 MP3、WAV 文件或目录。');
  }
  if (requested !== undefined && extension !== `.${requested}`) {
    invalid('--audio-format 与 --out 文件扩展名不一致。');
  }
  return extension === '.wav' ? 'wav' : 'mp3';
}

/** A missing rendition must never silently produce the other format. */
export function musicAudioUrl(data: Record<string, unknown>, format: 'mp3' | 'wav'): string {
  const output =
    data.output && typeof data.output === 'object'
      ? (data.output as Record<string, unknown>)
      : data;
  const url = format === 'wav' ? output.raw_audio_url : output.audio_url;
  if (isMusicUrl(url)) return url;
  throw new CliError({
    code: 'MUSIC_AUDIO_UNAVAILABLE',
    message: `音乐任务 ${data.task_id ?? ''} 已完成，但没有可用的 ${format.toUpperCase()} 下载链接。`,
    exitCode: EXIT_CODES.GENERAL_ERROR,
  });
}

// Check explicit filenames before billing. For directories, use the task ID
// so different songs never share a generic filename from a signed URL.
export function preflightMusicOutput(out: string | undefined, format: 'mp3' | 'wav'): void {
  if (out !== undefined && !isDirectory(out)) {
    const path = extname(out) ? out : out + '.' + format;
    if (lstatSync(path, { throwIfNoEntry: false })) {
      throw new CliError({
        code: 'INVALID_ARGUMENT',
        message: '音乐输出文件已存在，请用 --out 指定新文件名，避免覆盖原始音频。',
        exitCode: EXIT_CODES.INVALID_ARGUMENT,
      });
    }
  }
  preflightOutPath(out ?? '.');
}

export async function downloadMusic(
  downloader: ImageDownloader,
  url: string,
  taskId: string,
  out: string | undefined,
  format: 'mp3' | 'wav',
): Promise<string> {
  const name = 'music-' + taskId.replace(/[^a-z0-9_-]/gi, '_') + '.' + format;
  const path =
    out === undefined || isDirectory(out)
      ? join(out ?? '.', name)
      : extname(out)
        ? out
        : out + '.' + format;
  try {
    const bytes = await downloader.fetchBytes(url);
    if (!bytes.length) throw new Error('Empty audio');
    await writeFile(path, bytes, { flag: 'wx' });
    return path;
  } catch (error) {
    throw new CliError({
      code: 'MUSIC_DOWNLOAD_FAILED',
      exitCode: error instanceof CliError ? error.exitCode : EXIT_CODES.GENERAL_ERROR,
      message: `任务 ${taskId} 已完成，但音频保存失败。请检查链接有效期、网络和文件名是否已被占用。`,
      hint: `无需重新生成，可用 qianwenai task get ${taskId} --out song.${format} 重试。`,
    });
  }
}
