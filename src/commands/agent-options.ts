import { CliError } from '../utils/errors.js';
import { EXIT_CODES } from '../utils/exit-codes.js';

export function invalid(message: string): never {
  throw new CliError({ code: 'INVALID_ARGUMENT', message, exitCode: EXIT_CODES.INVALID_ARGUMENT });
}

export function required(value: string | undefined, flag: string): string {
  if (!value?.trim()) invalid(flag + ' is required and cannot be blank.');
  return value.trim();
}

export function positive(value: string, flag: string, max?: number): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < 1 || (max && n > max)) {
    invalid(
      flag + (max ? ' must be an integer from 1 to ' + max + '.' : ' must be a positive integer.'),
    );
  }
  return n;
}

export function append(value: string, values: string[] = []): string[] {
  return [...values, value];
}
