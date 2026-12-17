import { describe, it, expect } from 'vitest';
import { releasePlan } from '../scripts/release-check.mjs';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
function plan(version: string, tag?: string) {
  return releasePlan(
    { ...pkg, version },
    { ...lock, version, packages: { '': { ...lock.packages[''], version } } },
    tag,
  );
}

describe('npm and GitHub release plan', () => {
  it('uses the same name and version as both lockfile entries', () => {
    expect(releasePlan(pkg, lock, 'v' + pkg.version).version).toBe(pkg.version);
  });
  it('routes prereleases away from latest', () => {
    expect(plan('1.2.3', 'v1.2.3').channel).toBe('latest');
    expect(plan('1.2.3-rc.1', 'v1.2.3-rc.1').channel).toBe('next');
  });
  it.each(['v1.2', '1.2.3', 'v1.2.4', 'v1.2.3\n', 'v1.2.3-rc.0'])(
    'blocks invalid or mismatched tag %s',
    (tag) => {
      expect(() => plan('1.2.3', tag)).toThrow();
    },
  );
  it.each(['v1.2.3', '01.2.3', '1.2.3+meta', '1.2', '1.2.3/other'])(
    'blocks noncanonical npm versions %s',
    (version) => {
      expect(() => plan(version)).toThrow();
    },
  );
  it('stops if metadata drifts before publishing', () => {
    expect(() => releasePlan({ ...pkg, name: 'other' }, lock)).toThrow();
    expect(() => releasePlan(pkg, { ...lock, version: 'stale' })).toThrow();
    expect(() =>
      releasePlan(pkg, { ...lock, packages: { '': { ...pkg, version: 'stale' } } }),
    ).toThrow();
    expect(() =>
      releasePlan({ ...pkg, publishConfig: { registry: 'https://example.test/' } }, lock),
    ).toThrow();
  });
});
