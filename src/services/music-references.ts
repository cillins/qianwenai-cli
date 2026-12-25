import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

type Reference = Record<string, unknown> & { url: string };
type Source = 'cli' | 'request';

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

function parseReference(value: unknown, source: Source): Reference {
  if (source === 'cli') {
    if (typeof value !== 'string') invalid('--ref-audio 需要音频地址、文件路径或 JSON 对象。');
    try {
      value = value.trimStart().startsWith('{') ? JSON.parse(value) : { url: value };
    } catch {
      invalid('--ref-audio 的 JSON 对象格式无效。');
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalid('input.ref_audios 的每项都必须是包含 url 的对象。');
  const { url, tags, start_ms: start, end_ms: end } = value as Record<string, unknown>;
  if (typeof url !== 'string' || !url.trim() || url.includes('\0'))
    invalid('每条参考音频都需要有效的 url。');
  if (
    tags !== undefined &&
    (!Array.isArray(tags) ||
      tags.length > 3 ||
      tags.some((tag) => typeof tag !== 'string' || !tag.trim() || [...tag].length > 10))
  )
    invalid('每条参考音频的 tags 数组最多包含 3 个标签，每个标签须为 1～10 个字符。');
  if (start !== undefined || end !== undefined) {
    if (
      typeof start !== 'number' ||
      !Number.isSafeInteger(start) ||
      start < 0 ||
      typeof end !== 'number' ||
      !Number.isSafeInteger(end) ||
      end <= start
    )
      invalid('start_ms 和 end_ms 必须同时提供，均为整数毫秒且 0 ≤ start_ms < end_ms。');
  }
  return value as Reference;
}

function checkSize(size: number): void {
  if (size < 320 * 1024 || size > 25 * 1024 * 1024)
    invalid('每条参考音频的大小须为 320 KiB～25 MiB。');
}

function checkHeader(bytes: Buffer, wav: boolean): void {
  const valid = wav
    ? bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WAVE'
    : bytes.toString('latin1', 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2);
  if (!valid) invalid('参考音频内容与声明的 MP3 或 WAV 格式不符。');
}

function checkDataUri(url: string): void {
  const header = /^data:audio\/(mpeg|mp3|wav);base64,/i.exec(url);
  if (!header) invalid('参考音频仅支持 MP3 或 WAV 的完整 Base64 Data URI。');
  const data = url.slice(header[0].length);
  if (!data || data.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(data))
    invalid('参考音频的 Base64 编码无效。');
  checkSize(Buffer.byteLength(data, 'base64'));
  // Check the signature without decoding the full recording a second time.
  checkHeader(Buffer.from(data.slice(0, 16), 'base64'), header[1].toLowerCase() === 'wav');
}

async function localDataUri(path: string): Promise<string> {
  const ext = extname(path).toLowerCase();
  if (ext !== '.mp3' && ext !== '.wav') invalid('--ref-audio 仅支持本地 MP3 或 WAV 文件。');
  try {
    const file = await stat(path);
    if (!file.isFile()) invalid('--ref-audio 需要普通音频文件。');
    checkSize(file.size);
    const bytes = await readFile(path);
    checkSize(bytes.length);
    checkHeader(bytes, ext === '.wav');
    return `data:audio/${ext === '.wav' ? 'wav' : 'mpeg'};base64,${bytes.toString('base64')}`;
  } catch (error) {
    if (error instanceof CliError) throw error;
    invalid('无法读取参考音频，请检查本地路径和读取权限。');
  }
}

/** Preserve prompt numbering. Only explicit --ref-audio values may read local files. */
export async function prepareMusicReferences(
  refs: unknown,
  source: Source,
): Promise<Record<string, unknown>[]> {
  if (!Array.isArray(refs) || refs.length < 1 || refs.length > 3)
    invalid('--ref-audio 或 input.ref_audios 须提供 1～3 条参考音频。');
  const items = refs.map((ref) => parseReference(ref, source));
  const result: Reference[] = [];
  for (const item of items) {
    const { url } = item;
    if (/^data:/i.test(url)) {
      checkDataUri(url);
    } else if (/^https?:\/\/[^/]/i.test(url) && !/[\s\\]/.test(url) && URL.canParse(url)) {
      const parsed = new URL(url);
      if (!parsed.hostname || parsed.username || parsed.password)
        invalid('请使用不含账号密码的 HTTP(S) 公开音频链接。');
      if (/\.(m4a|aac|ogg|flac|mp4|wma|opus)$/i.test(parsed.pathname))
        invalid('参考音频仅支持 MP3 或 WAV 格式。');
    } else {
      if (source === 'request')
        invalid('--request 的参考音频仅支持 HTTP(S) 或 Data URI，本地文件请用 --ref-audio。');
      if (/^[/\\]{2}/.test(url) || (/^[a-z][\w+.-]*:/i.test(url) && !/^[a-z]:[/\\]/i.test(url)))
        invalid('请提供有效的 HTTP(S) 音频链接、Data URI 或本地 MP3/WAV 路径。');
      result.push({ ...item, url: await localDataUri(url) });
      continue;
    }
    result.push(item);
  }
  return result;
}
