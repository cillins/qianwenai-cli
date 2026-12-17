import { accessSync, constants, existsSync, mkdirSync, statSync } from 'fs';
import { dirname, extname, join, resolve } from 'path';
import { CliError } from './errors.js';
import { EXIT_CODES } from './exit-codes.js';
import { friendlyFsMessage } from './api-errors.js';

function toIoError(error: unknown): CliError {
  const message = friendlyFsMessage(error) ?? 'Cannot write the output path.';
  return new CliError({ code: 'IO_ERROR', message, exitCode: EXIT_CODES.GENERAL_ERROR });
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Resolve a JPEG destination independently of the video, including for extensionless URLs. */
export function preflightLastFramePath(
  value: unknown,
  videoOut?: string,
  wait = true,
): string | undefined {
  if (value === undefined) return undefined;
  function invalid(message: string): never {
    throw new CliError({
      code: 'INVALID_ARGUMENT',
      message,
      exitCode: EXIT_CODES.INVALID_ARGUMENT,
    });
  }
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.includes('\0') ||
    /^[a-z]+:\/\//i.test(value)
  )
    invalid('--save-last-frame 需要本地 JPEG 文件路径或目录。');
  let target = value;
  if (target.endsWith('/') || isDir(target)) target = join(target, 'last-frame.jpg');
  else if (!extname(target)) target += '.jpg';
  if (!/\.jpe?g$/i.test(target)) invalid('--save-last-frame 仅支持 .jpg 或 .jpeg 文件。');
  if (videoOut && resolve(videoOut) === resolve(target))
    invalid('--out 和 --save-last-frame 不能写入同一个文件。');
  if (wait) {
    preflightOutPath(target);
    if (isDir(target)) invalid('--save-last-frame 的输出文件已被同名目录占用。');
    if (existsSync(target)) {
      try {
        accessSync(target, constants.W_OK);
      } catch (error) {
        throw toIoError(error);
      }
    }
  }
  return target;
}

/**
 * Verify that `out` can be written before starting a billable generation.
 * Resolves the target directory the way the downloader does, creates it when
 * missing, and checks write access. Throws an IO_ERROR CliError otherwise.
 * A trailing-slash or existing-directory `out` is treated as a directory.
 */
export function preflightOutPath(out: string | undefined): void {
  if (out === undefined || out.length === 0) return;

  const treatAsDir = out.endsWith('/') || isDir(out);
  const dir = treatAsDir ? out.replace(/\/+$/, '') || '/' : dirname(out) || '.';

  try {
    if (!isDir(dir)) mkdirSync(dir, { recursive: true });
  } catch (error) {
    throw toIoError(error);
  }

  try {
    accessSync(dir, constants.W_OK);
  } catch (error) {
    throw toIoError(error);
  }
}
