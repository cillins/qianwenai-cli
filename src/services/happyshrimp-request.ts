import { readFile, stat } from 'node:fs/promises';
import type { LayerConflictDetector } from './layer-conflict-detector.js';
import { prepareMusicReferences } from './music-references.js';
import { FUN_MUSIC_MODEL, HAPPYSHRIMP_MODEL } from './music-models.js';
import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

export interface HappyShrimpOptions {
  lyrics?: string;
  title?: string;
  refAudio?: string[];
  watermark?: boolean;
  wait?: boolean;
  audioFormat?: string;
}

function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

function objectField(value: unknown, name: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    invalid(`--request 的 ${name} 必须是 JSON 对象。`);
  }
  return { ...value };
}

function checkText(value: unknown, name: string, limit: number): void {
  if (
    typeof value !== 'string' ||
    value.length > limit * 2 ||
    !value.trim() ||
    [...value].length > limit
  ) {
    invalid(`${name} 需要 1～${limit} 个字符。`);
  }
}

// Only interpret @file on an explicit CLI flag, never inside native JSON.
async function readLyrics(value: string): Promise<string> {
  if (!value.startsWith('@')) return value;
  const path = value.slice(1);
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 5000 * 4 + 3) {
      invalid('--lyrics 需要最多 5000 个字符的 UTF-8 文本文件。');
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
  } catch (error) {
    if (error instanceof CliError) throw error;
    invalid('无法读取 --lyrics 文件，请检查路径、读取权限和 UTF-8 编码。');
  }
}

export const musicFields = {
  '--lyrics': 'input.lyrics',
  '--title': 'input.title',
  '--ref-audio': 'input.ref_audios',
  '--watermark': 'parameters.enable_aigc_watermark',
};

export function checkFunMusicOptions(options: HappyShrimpOptions): void {
  const flags: Record<keyof HappyShrimpOptions, string> = {
    lyrics: '--lyrics',
    title: '--title',
    refAudio: '--ref-audio',
    watermark: options.watermark === false ? '--no-watermark' : '--watermark',
    wait: options.wait === false ? '--no-wait' : '--wait',
    audioFormat: '--audio-format',
  };
  for (const key of Object.keys(flags) as (keyof HappyShrimpOptions)[]) {
    if (options[key] !== undefined) {
      invalid(
        `${flags[key]} 需要 --model ${HAPPYSHRIMP_MODEL}。Fun-Music 的原生参数请用 --request。`,
      );
    }
  }
}

export async function buildHappyShrimpRequest(
  body: Record<string, unknown>,
  options: HappyShrimpOptions & { prompt?: string; stream?: boolean },
  conflicts: LayerConflictDetector,
): Promise<Record<string, unknown>> {
  if (options.stream !== undefined) {
    invalid(
      `HappyShrimp 只支持异步任务。立即返回任务 ID 请用 --no-wait，--no-stream 仅适用于 --model ${FUN_MUSIC_MODEL}。`,
    );
  }
  const input = objectField(body.input, 'input');
  const parameters = objectField(body.parameters, 'parameters');
  const assignments = [
    { flag: 'prompt', path: 'input.prompt', value: options.prompt },
    { flag: '--title', path: musicFields['--title'], value: options.title },
    { flag: '--lyrics', path: musicFields['--lyrics'], value: options.lyrics },
    { flag: '--ref-audio', path: musicFields['--ref-audio'], value: options.refAudio },
    {
      flag: options.watermark === false ? '--no-watermark' : '--watermark',
      path: musicFields['--watermark'],
      value: options.watermark,
    },
  ];
  conflicts.assertNoConflict(
    assignments
      .filter(({ value }) => value !== undefined)
      .map(({ flag, path }) => ({ flag, paths: [path] })),
    body,
  );

  if ('is_instrumental' in input) {
    invalid(
      `HappyShrimp 请在提示词中写明“纯音乐，无人声”并省略歌词。input.is_instrumental 适用于 --model ${FUN_MUSIC_MODEL}。`,
    );
  }
  if (options.prompt !== undefined) input.prompt = options.prompt;
  if (options.title !== undefined) input.title = options.title;
  checkText(input.prompt, 'input.prompt', 5000);
  if (input.title !== undefined) checkText(input.title, 'input.title', 50);
  if (options.lyrics !== undefined) input.lyrics = await readLyrics(options.lyrics);
  if (input.lyrics !== undefined) checkText(input.lyrics, 'input.lyrics', 5000);
  if (options.watermark !== undefined) parameters.enable_aigc_watermark = options.watermark;
  if (
    'enable_aigc_watermark' in parameters &&
    typeof parameters.enable_aigc_watermark !== 'boolean'
  ) {
    invalid('parameters.enable_aigc_watermark 必须是布尔值。');
  }
  if (options.refAudio !== undefined) {
    input.ref_audios = await prepareMusicReferences(options.refAudio, 'cli');
  } else if (input.ref_audios !== undefined) {
    input.ref_audios = await prepareMusicReferences(input.ref_audios, 'request');
  }
  return { ...body, input, ...(Object.keys(parameters).length ? { parameters } : {}) };
}
