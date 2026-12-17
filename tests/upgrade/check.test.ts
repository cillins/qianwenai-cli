// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  compareVersions,
  fetchLatestVersion,
  detectNodePackageManager,
  getUpgradeHint,
} from '../../src/upgrade/check.js';

describe('compareVersions', () => {
  it('returns -1 when a < b', () => {
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('1.2.3', '2.0.0')).toBe(-1);
    expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
  });

  it('returns 1 when a > b', () => {
    expect(compareVersions('1.0.1', '1.0.0')).toBe(1);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
  });

  it('returns 0 for equal versions', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });

  it('ignores leading v prefix and prerelease suffix', () => {
    expect(compareVersions('v1.2.3', 'v1.2.3-beta.1')).toBe(0);
    expect(compareVersions('1.2.3-rc.1', '1.2.3')).toBe(0);
    expect(compareVersions('v1.0.0', 'v2.0.0')).toBe(-1);
  });

  it('treats missing segments as zero', () => {
    expect(compareVersions('1', '1.0.0')).toBe(0);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.2', '1.2.1')).toBe(-1);
  });
});

describe('npm release lookup', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  it('checks only this package without forwarding credentials', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'unused');
    const request = vi
      .fn()
      .mockResolvedValue(Response.json({ name: 'qianwenai-cli', version: '0.3.0' }));
    vi.stubGlobal('fetch', request);
    expect(await fetchLatestVersion()).toBe('0.3.0');
    expect(request.mock.calls[0][0]).toBe('https://registry.npmjs.org/qianwenai-cli/latest');
    expect(request.mock.calls[0][1].headers).toBeUndefined();
  });
  it.each([{}, { name: 'other', version: '1.0.0' }, { name: 'qianwenai-cli', version: 'invalid' }])(
    'ignores invalid metadata %o',
    async (data) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(data)));
      expect(await fetchLatestVersion()).toBeNull();
    },
  );
  it('handles an unpublished package and an offline registry', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('', { status: 404 }))
        .mockRejectedValueOnce(new Error('offline')),
    );
    expect(await fetchLatestVersion()).toBeNull();
    expect(await fetchLatestVersion()).toBeNull();
  });
  it.each(['bun', 'pnpm', 'npm'] as const)('suggests the right %s package', (manager) => {
    expect(getUpgradeHint(manager).join(' ')).toContain(
      `${manager} ${manager === 'npm' ? 'install' : 'add'} -g qianwenai-cli@latest`,
    );
  });
});

describe('detectNodePackageManager', () => {
  it('returns bun when module URL contains a /.bun/ directory segment', () => {
    expect(
      detectNodePackageManager(
        'file:///Users/u/.bun/install/global/node_modules/qianwenai-cli/dist/upgrade/check.js',
      ),
    ).toBe('bun');
  });

  it('returns pnpm when module URL contains a /.pnpm/ directory segment', () => {
    expect(
      detectNodePackageManager(
        'file:///Users/u/project/node_modules/.pnpm/@qianwenai+qianwen-cli@1.0.0/node_modules/qianwenai-cli/dist/upgrade/check.js',
      ),
    ).toBe('pnpm');
  });

  it('prefers bun over pnpm when both markers are present', () => {
    expect(
      detectNodePackageManager(
        'file:///Users/u/.bun/install/global/node_modules/.pnpm/foo/dist/check.js',
      ),
    ).toBe('bun');
  });

  it('returns npm for a plain global node_modules path', () => {
    expect(
      detectNodePackageManager(
        'file:///usr/local/lib/node_modules/qianwenai-cli/dist/upgrade/check.js',
      ),
    ).toBe('npm');
  });

  it('requires real path separators around the marker directory', () => {
    // Incidental substrings like `my.bun.demo` or `fake.pnpm.dir` must not match.
    expect(
      detectNodePackageManager(
        'file:///Users/u/my.bun.demo/node_modules/qianwenai-cli/dist/check.js',
      ),
    ).toBe('npm');
    expect(
      detectNodePackageManager(
        'file:///Users/u/fake.pnpm.dir/node_modules/qianwenai-cli/dist/check.js',
      ),
    ).toBe('npm');
  });

  it('matches Windows-style backslash paths', () => {
    expect(
      detectNodePackageManager(
        'C:\\Users\\u\\.bun\\install\\global\\node_modules\\@qianwenai\\qianwen-cli\\dist\\check.js',
      ),
    ).toBe('bun');
    expect(
      detectNodePackageManager('C:\\Users\\u\\project\\node_modules\\.pnpm\\foo\\check.js'),
    ).toBe('pnpm');
  });

  it('falls back to npm on an unparseable input', () => {
    expect(detectNodePackageManager('not a url')).toBe('npm');
  });
});
