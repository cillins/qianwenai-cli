import { describe, it, expect } from 'vitest';
import semver from 'semver';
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

describe('public distribution', () => {
  it('pins the same patched ws for npm consumers and CI (GHSA-37g9-w4hg-h9qr)', () => {
    const version = lock.packages['node_modules/ws'].version;
    expect(pkg.dependencies.ws).toBe(version);
    expect(lock.packages[''].dependencies.ws).toBe(version);
    expect(semver.satisfies(version, '>=8.23.0'), `ws@${version} must be >=8.23.0`).toBe(true);
  });

  it('ships matching package metadata, executables and attribution', () => {
    expect(pkg.license).toBe('Apache-2.0');
    expect(pkg.engines.node).toBe('>=20.19.0');
    expect(pkg.bin).toEqual({
      qianwenai: 'dist/bin/qianwenai.js',
      'qianwenai-cli': 'dist/bin/qianwenai.js',
    });
    expect(pkg.publishConfig).toEqual({
      access: 'public',
      registry: 'https://registry.npmjs.org/',
    });
    expect(pkg.keywords).toEqual(expect.arrayContaining([expect.stringMatching(/\S/)]));
    expect(lock.packages['']).toMatchObject({
      license: pkg.license,
      bin: pkg.bin,
      engines: pkg.engines,
    });
    expect(readFileSync('LICENSE', 'utf8')).toMatch(/^\s*Apache License\s+Version 2\.0,/);
    const notice = readFileSync('NOTICE', 'utf8');
    expect(notice).toContain(
      'https://github.com/MaaSOpenSourcePlatform/qianwen-cli/commit/054b874c985021ab4424dcf2d7e01c28aa99ad23',
    );
    expect(notice).toMatch(/independent community distribution/i);
    expect(notice).toMatch(/not an official\s+release/i);
  });

  it('links the legal files, initialization and release instructions', () => {
    const readme = readFileSync('README.md', 'utf8');
    const repo = 'https://github.com/cillins/qianwenai-cli';
    for (const file of ['LICENSE', 'NOTICE', 'skills.md', 'docs/releasing.md']) {
      const links = [`](./${file})`, `](${repo}/blob/main/${file})`];
      expect(
        links.some((link) => readme.includes(link)),
        file,
      ).toBe(true);
    }
    expect(readFileSync('skills.md', 'utf8')).toContain(repo + '.git');
  });
});

describe('release workflow', () => {
  const [header, body] = readFileSync('.github/workflows/release.yml', 'utf8').split(/^jobs:$/m);
  // Keep checks scoped to the owning job so a guard in one cannot cover another.
  const jobs: Record<string, string> = Object.fromEntries(
    [...body.matchAll(/^  ([\w-]+):\n((?:    .*\n|\n)+)/gm)].map(([, name, job]) => [name, job]),
  );

  it('limits write permissions to publishing jobs on live repository tags', () => {
    expect(header).toMatch(/^permissions: \{\}$/m);
    expect(Object.keys(jobs).sort()).toEqual(['check', 'github', 'npm']);
    const permissions = (job: string) =>
      job
        .match(/^    permissions:\n((?:      .*\n)+)/m)?.[1]
        .trim()
        .split(/\n +/)
        .sort();
    expect(permissions(jobs.check)).toEqual(['contents: read']);
    expect(permissions(jobs.github)).toEqual(['contents: write']);
    expect(permissions(jobs.npm)).toEqual(['contents: read', 'id-token: write']);
    for (const job of [jobs.github, jobs.npm]) {
      expect(job.match(/^    if: (.*)$/m)?.[1]).toBe(
        "github.repository == 'cillins/qianwenai-cli' && github.event_name == 'push' && github.ref_type == 'tag' && !github.event.deleted",
      );
    }
    expect(jobs.check).toContain('git merge-base --is-ancestor HEAD origin/main');
  });

  it('only previews manual runs and checks npm integrity before and after publishing', () => {
    expect(header).toMatch(/^  workflow_dispatch:$/m);
    expect(jobs.check).toContain(
      "if: github.event_name == 'workflow_dispatch' || !github.event.deleted",
    );
    expect(jobs.check).not.toContain('gh release create');
    const preview = jobs.check.split(/^      - /m).filter((step) => step.includes('npm publish'));
    expect(preview).toHaveLength(1);
    expect(preview[0]).toMatch(/^ +if: github.event_name == 'workflow_dispatch'$/m);
    expect(preview[0]).toMatch(/npm publish .* --dry-run(?:\s|$)/);
    for (const job of [jobs.check, jobs.npm]) {
      const publish = job.match(/npm publish .*/g);
      expect(publish).toHaveLength(1);
      const args = publish?.[0].split(/\s+/);
      expect(args).toContain('--ignore-scripts');
      expect(args).toContain('--provenance=false');
    }
    expect(jobs.npm).toContain('openssl dgst -sha512');
    expect(jobs.npm).toContain("if: steps.registry.outputs.published == 'false'");
    for (const file of ['metadata.json', 'published.json']) {
      expect(jobs.npm).toContain('test "$(jq -er .dist.integrity ' + file + ')" = "$INTEGRITY"');
    }
  });

  it('lists the same four release assets in the workflow and the guide', () => {
    const files = jobs.github.match(/^ +files=\((.*)\)$/m)?.[1] ?? '';
    const assets = files.replaceAll('"', '').split(/\s+/);
    expect(assets.sort()).toEqual([
      'SHA256SUMS',
      'qianwenai-cli-$VERSION.tgz',
      'qianwenai-forge-pack-$VERSION.zip',
      'qianwenai-pack-$VERSION.zip',
    ]);
    const guide = readFileSync('docs/releasing.md', 'utf8');
    for (const asset of assets) {
      expect(guide).toContain(asset.replace('$VERSION', '<version>'));
    }
  });
});
