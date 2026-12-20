import { Command } from 'commander';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerInitCommand } from '../../src/commands/init.js';
import { bundledManifest } from '../../src/services/bundled-skills.js';
import { inspectInitAuth } from '../../src/services/init-auth.js';
import { skillMetaPath } from '../../src/services/skills-state-manager.js';
import { upgradeAndRestart } from '../../src/upgrade/init.js';

vi.mock('../../src/services/init-auth.js', () => ({ inspectInitAuth: vi.fn() }));
vi.mock('../../src/upgrade/init.js', () => ({ upgradeAndRestart: vi.fn() }));

const pending = {
  status: 'pending',
  verification_url: 'https://t.qianwenai.com/test-login',
  expires_in: 120,
} as const;
const complete = 'qianwenai auth login --complete --timeout 180 --format json';
const total = bundledManifest('qianwenai-pack')!.skills.length;

async function run(args: string[]) {
  const cli = new Command().enablePositionalOptions().option('--format <fmt>');
  registerInitCommand(cli);
  const lines: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((line) => {
    lines.push(line);
  });
  const previousExitCode = process.exitCode;
  process.exitCode = 0;
  try {
    await cli.parseAsync(args, { from: 'user' });
    return { stdout: lines.join('\n'), exitCode: process.exitCode };
  } finally {
    process.exitCode = previousExitCode;
    log.mockRestore();
  }
}

describe('qianwenai init', () => {
  let root: string;
  let dir: string;
  const json = async (...args: string[]) => {
    const result = await run(['init', '--dir', dir, '--format', 'json', ...args]);
    return { data: JSON.parse(result.stdout), exitCode: result.exitCode };
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(homedir(), 'init-'));
    dir = path.join(root, 'agent skills');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    vi.mocked(inspectInitAuth).mockImplementation(async ({ skipAuth }) => ({
      auth: { status: skipAuth ? 'skipped' : 'login_required' },
      api_key: 'missing',
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['--check', '--upgrade'],
    ['--agent', 'unknown'],
    ['--dir', ' '],
    ['--dir', '--check'],
    ['--dir', '--skip-auth'],
  ])('rejects invalid options %s %s before making changes', async (...args) => {
    await expect(json(...args)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(readdirSync(root)).toEqual([]);
    expect(inspectInitAuth).not.toHaveBeenCalled();
    expect(upgradeAndRestart).not.toHaveBeenCalled();
  });

  it.each(['skills', 'parent'])(
    'refuses a symlink at the %s directory before upgrade',
    async (level) => {
      const other = path.join(root, 'other');
      mkdirSync(other);
      symlinkSync(other, dir, 'junction');
      if (level === 'parent') dir = path.join(dir, 'skills');
      await expect(json('--upgrade')).rejects.toMatchObject({ code: 'INVALID_INSTALL_DIR' });
      await expect(json()).rejects.toMatchObject({ code: 'INVALID_INSTALL_DIR' });
      expect(readdirSync(other)).toEqual([]);
      expect(inspectInitAuth).not.toHaveBeenCalled();
      expect(upgradeAndRestart).not.toHaveBeenCalled();
    },
  );

  it('reports missing skills without creating the directory in check mode', async () => {
    const { data, exitCode } = await json('--check');
    expect(exitCode).toBe(1);
    expect(data.skills.ready).toBe(0);
    expect(data.skills.missing).toHaveLength(data.skills.total);
    expect(existsSync(dir)).toBe(false);
    expect(inspectInitAuth).toHaveBeenCalledWith({ check: true, skipAuth: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('installs once, returns the login handoff, and omits it after authentication', async () => {
    vi.mocked(inspectInitAuth)
      .mockResolvedValueOnce({ auth: pending, api_key: 'missing' })
      .mockResolvedValueOnce({
        auth: { status: 'authenticated', server_verified: true },
        api_key: 'configured',
      });
    const first = await json('--agent', 'codex');
    expect(first.exitCode).toBe(0);
    expect(first.data).toMatchObject({
      agent: 'codex',
      dir,
      skills: { total, ready: total, installed: total, updated: 0, failed: [] },
      auth: pending,
      complete_command: complete,
      api_key: 'missing',
    });
    expect(inspectInitAuth).toHaveBeenCalledWith({ check: false, skipAuth: false });
    const second = await json('--agent', 'codex');
    expect(second.data).toMatchObject({
      skills: { ready: total, installed: 0, updated: 0 },
      auth: { status: 'authenticated' },
      api_key: 'configured',
    });
    expect(second.data).not.toHaveProperty('complete_command');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows the device link and next step in text mode, separately from API key setup', async () => {
    vi.mocked(inspectInitAuth).mockResolvedValueOnce({ auth: pending, api_key: 'missing' });
    const { stdout } = await run(['--format', 'text', 'init', '--dir', dir]);
    expect(stdout).toContain(`${total}/${total}`);
    expect(stdout).toContain(pending.verification_url);
    expect(stdout).toContain(complete);
    expect(stdout).toContain('DASHSCOPE_API_KEY');
  });

  it('reports an auth error without undoing skills, so offline initialization can resume', async () => {
    vi.mocked(inspectInitAuth).mockResolvedValueOnce({
      auth: { status: 'error', error: 'Device authorization failed.' },
      api_key: 'configured',
    });
    const first = await json();
    expect(first.exitCode).toBe(1);
    expect(first.data.skills.ready).toBe(total);
    expect(first.data.auth.status).toBe('error');
    expect(first.data).not.toHaveProperty('complete_command');
    const resume = await json('--skip-auth');
    expect(resume.exitCode).toBe(0);
    expect(resume.data.skills).toMatchObject({ ready: total, installed: 0 });
    expect(inspectInitAuth).toHaveBeenLastCalledWith({ check: false, skipAuth: true });
  });

  it('detects and updates an older managed skill but preserves a newer version', async () => {
    await json('--skip-auth');
    const name = 'qianwenai-text';
    const meta = skillMetaPath(path.join(dir, name));
    const installed = JSON.parse(readFileSync(meta, 'utf8'));
    const old = JSON.stringify({ ...installed, version: '0.0.1' });
    writeFileSync(meta, old);
    const check = await json('--check');
    expect(check.exitCode).toBe(1);
    expect(check.data.skills.outdated).toEqual([name]);
    expect(readFileSync(meta, 'utf8')).toBe(old);
    const update = await json('--skip-auth');
    expect(update.exitCode).toBe(0);
    expect(update.data.skills).toMatchObject({ updated: 1, ready: total, installed: 0 });
    expect(JSON.parse(readFileSync(meta, 'utf8')).version).toBe(installed.version);

    const newer = JSON.stringify({ ...installed, version: '9999.0.0' });
    writeFileSync(meta, newer);
    const conflict = await json();
    expect(conflict.exitCode).toBe(1);
    expect(conflict.data.skills.failed).toEqual([{ name, code: 'NEWER_VERSION' }]);
    expect(readFileSync(meta, 'utf8')).toBe(newer);
    expect(inspectInitAuth).toHaveBeenLastCalledWith({ check: false, skipAuth: true });
  });

  it('restarts once with resolved flags, passing through the upgraded CLI exit code', async () => {
    vi.mocked(upgradeAndRestart).mockResolvedValue(7);
    const { exitCode } = await run([
      '--format',
      'json',
      'init',
      '--upgrade',
      '--dir',
      dir,
      '--agent',
      'claude',
      '--skip-auth',
    ]);
    expect(upgradeAndRestart).toHaveBeenCalledTimes(1);
    expect(upgradeAndRestart).toHaveBeenCalledWith([
      'init',
      '--agent',
      'claude',
      '--dir',
      dir,
      '--format',
      'json',
      '--skip-auth',
    ]);
    expect(exitCode).toBe(7);
    expect(existsSync(dir)).toBe(false);
    expect(inspectInitAuth).not.toHaveBeenCalled();
  });
});
