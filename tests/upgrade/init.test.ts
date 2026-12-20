import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { upgradeAndRestart } from '../../src/upgrade/init.js';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawnSync: spawn,
}));

const args = ['init', '--dir', 'a project/skills', '--skip-auth', '--format', 'json'];
const fetchMock = vi.fn();
const repo = 'https://github.com/cillins/qianwenai-cli';
const sha = 'a'.repeat(40);
let dir: string;
let gitAnswers: Record<string, string>;
let failAt: string | undefined;

beforeEach(() => {
  dir = path.join(mkdtempSync(path.join(homedir(), 'upgrade-')), 'qianwenai-cli');
  mkdirSync(dir);
  gitAnswers = {
    'rev-parse --show-toplevel': dir,
    'remote get-url origin': repo + '.git',
    'branch --show-current': 'main',
    'status --porcelain': '',
    'rev-parse --verify FETCH_HEAD^{commit}': sha,
  };
  failAt = undefined;
  vi.stubGlobal('fetch', fetchMock.mockReset());
  spawn.mockImplementation((exe, parts) => {
    const cmd = parts.join(' ');
    if (cmd === failAt) return { status: 1, stdout: '', stderr: 'private error' };
    if (exe === process.execPath) return { status: 7, stdout: '', stderr: '' };
    if (exe === 'npm') return { status: 0, stdout: cmd === 'root -g' ? path.dirname(dir) : '' };
    return { status: 0, stdout: gitAnswers[cmd] ?? '' };
  });
});
afterEach(() => vi.unstubAllGlobals());

const calls = (exe: string) =>
  spawn.mock.calls.filter(([file]) => file === exe).map(([, parts]) => parts.join(' '));

describe('init --upgrade from source', () => {
  beforeEach(() => mkdirSync(path.join(dir, '.git')));

  it('updates the CLI checkout only, rebuilds, and restarts in the original project', async () => {
    vi.stubEnv('QIANWEN_API_KEY', 'never-forward-to-build');
    try {
      expect(await upgradeAndRestart(args, dir)).toBe(7);
      expect(calls('git').slice(-4)).toEqual([
        'fetch --no-tags origin refs/heads/main',
        'rev-parse --verify FETCH_HEAD^{commit}',
        'merge-base --is-ancestor HEAD ' + sha,
        'merge --ff-only ' + sha,
      ]);
      expect(calls('npm')).toEqual(['ci --include=dev --no-audit --no-fund']);
      for (const [, , options] of spawn.mock.calls.slice(0, -1)) {
        expect(options.cwd).toBe(dir);
        expect(options.env.QIANWEN_API_KEY).toBeUndefined();
      }
      expect(spawn).toHaveBeenLastCalledWith(
        process.execPath,
        [path.join(dir, 'dist/bin/qianwenai.js'), ...args],
        expect.not.objectContaining({ cwd: expect.anything() }),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['branch --show-current', 'feature'],
    ['remote get-url origin', repo + '.example.org'],
    ['status --porcelain', '?? edits'],
  ])('preserves untrusted or modified sources (%s)', async (cmd, value) => {
    gitAnswers[cmd] = value;
    await expect(upgradeAndRestart(args, dir)).rejects.toMatchObject({ code: 'UPGRADE_FAILED' });
    expect(calls('git').some((c) => c.startsWith('fetch'))).toBe(false);
    expect(calls('npm')).toEqual([]);
    expect(calls(process.execPath)).toEqual([]);
  });

  it('never merges divergent history or leaks subprocess logs', async () => {
    failAt = 'merge-base --is-ancestor HEAD ' + sha;
    await expect(upgradeAndRestart(args, dir)).rejects.toThrow(/无法安全快进/);
    expect(calls('git')).not.toContain('merge --ff-only ' + sha);
    expect(calls('npm')).toEqual([]);
  });
});

describe('init --upgrade from a global package', () => {
  const filename = 'qianwenai-cli-99.0.0.tgz';
  const content = Buffer.from('mock tarball');
  const checksum = createHash('sha256').update(content).digest('hex');
  function prepare(digest: string) {
    fetchMock
      .mockResolvedValueOnce(Response.json({ tag_name: 'v99.0.0' }))
      .mockResolvedValueOnce(new Response(digest + '  ' + filename + '\n'))
      .mockResolvedValueOnce(new Response(content));
  }

  it('checks the release archive before installation and cleans it up', async () => {
    prepare(checksum);
    let staged = '';
    const run = spawn.getMockImplementation()!;
    spawn.mockImplementation((exe, parts, options) => {
      if (exe === 'npm' && parts[0] === 'install') {
        staged = path.join(options.cwd, filename);
        expect(readFileSync(staged)).toEqual(content);
      }
      return run(exe, parts, options);
    });
    expect(await upgradeAndRestart(args, dir)).toBe(7);
    expect(calls('npm')[1]).toBe('install -g --ignore-scripts --no-audit --no-fund ./' + filename);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.github.com/repos/cillins/qianwenai-cli/releases/latest',
      repo + '/releases/download/v99.0.0/SHA256SUMS',
      repo + '/releases/download/v99.0.0/' + filename,
    ]);
    expect(existsSync(staged)).toBe(false);
  });

  it('does not install a mismatched archive', async () => {
    prepare('0'.repeat(64));
    await expect(upgradeAndRestart(args, dir)).rejects.toThrow(/SHA-256/);
    expect(calls('npm')).toEqual(['root -g']);
    expect(calls(process.execPath)).toEqual([]);
  });

  it('does not downgrade a newer CLI but still synchronizes skills', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ tag_name: 'v0.0.1' }));
    expect(await upgradeAndRestart(args, dir)).toBe(7);
    expect(calls('npm')).toEqual(['root -g']);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('refuses to replace a project dependency with a global install', async () => {
    spawn.mockReturnValueOnce({ status: 0, stdout: path.join(dir, 'elsewhere') });
    await expect(upgradeAndRestart(args, dir)).rejects.toThrow(/原包管理器/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
