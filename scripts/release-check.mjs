// Build and test exactly the package bytes that will be promoted. No publication here.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';

export function releasePlan(pkg, lock, tag) {
  assert.equal(pkg.name, 'qianwenai-cli');
  assert.equal(pkg.repository.url, 'git+https://github.com/cillins/qianwenai-cli.git');
  assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/');
  assert.equal(pkg.publishConfig.access, 'public');
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.packages[''].name, pkg.name);
  const version = pkg.version;
  assert.equal(
    semver.valid(version),
    version,
    'Expected a canonical SemVer without build metadata',
  );
  assert.equal(lock.version, version, 'Lockfile and package versions differ');
  assert.equal(lock.packages[''].version, version, 'Lockfile root and package versions differ');
  if (tag !== undefined) assert.equal(tag, 'v' + version, 'Tag must match package.json exactly');
  return { version, channel: semver.prerelease(version) ? 'next' : 'latest' };
}

class ReleaseDiagnostic extends Error {}

function cmd(exe, ...args) {
  try {
    // npm can list unchecked filenames (pack) or absolute paths (install)
    // on either stream. Let the validator report the verified package.
    const stdio = exe === 'npm' ? 'ignore' : 'pipe';
    const output = execFileSync(exe, args, { stdio, encoding: 'utf8' });
    if (output) process.stdout.write(output);
  } catch (error) {
    // Only relay the asset validator's single-line diagnostic.
    const diagnostic = error.stderr?.trim();
    if (exe === 'python3' && /^Release assets: [^\r\n]+$/.test(diagnostic)) {
      throw new ReleaseDiagnostic(diagnostic);
    }
    // The first argument is a fixed npm subcommand or a relative script name.
    throw new ReleaseDiagnostic('Release check failed during ' + args[0] + '.');
  }
}

function check() {
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const { version, channel } = releasePlan(
    read('package.json'),
    read('package-lock.json'),
    process.env.RELEASE_TAG,
  );
  const temp = mkdtempSync(join(tmpdir(), 'qianwenai-release-'));
  let keepAssets = false;
  try {
    const dir = mkdtempSync(join(temp, 'assets-'));
    const install = join(temp, 'install');
    const tarball = join(dir, 'qianwenai-cli-' + version + '.tgz');
    // npm 10 can still run prepare despite --ignore-scripts. Reuse npm ci's production build.
    cmd(
      'npm',
      'pack',
      '--offline',
      '--ignore-scripts',
      '--script-shell=/usr/bin/true',
      '--pack-destination',
      dir,
    );
    cmd('python3', 'scripts/release-assets.py', '--dir', dir);
    cmd(
      'npm',
      'install',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
      '--no-package-lock',
      '--prefix',
      install,
      tarball,
    );
    for (const name of ['qianwenai', 'qianwenai-cli']) {
      const binary = join(install, 'node_modules', '.bin', name);
      const actual = execFileSync(binary, ['--version'], { stdio: 'pipe', encoding: 'utf8' });
      assert.equal(actual.trim(), version);
    }
    const entry = join(install, 'node_modules', 'qianwenai-cli', 'dist/bin/qianwenai.js');
    for (const script of [
      'check-cli-coverage',
      'check-skills',
      'check-smoke',
      'check-video-references',
    ]) {
      cmd(process.execPath, 'scripts/' + script + '.mjs', entry);
    }
    cmd('python3', 'scripts/release-assets.py', '--dir', dir, '--verify');
    const digest = createHash('sha256')
      .update(readFileSync(join(dir, 'SHA256SUMS')))
      .digest('hex');
    const integrity =
      'sha512-' + createHash('sha512').update(readFileSync(tarball)).digest('base64');
    if (process.env.GITHUB_OUTPUT) {
      const output = { version, channel, digest, integrity, dir };
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        Object.entries(output)
          .map(([k, v]) => k + '=' + v + '\n')
          .join(''),
      );
      keepAssets = true;
    }
    console.log(
      'Verified release assets for v' + version + ' (' + channel + '). No publish was attempted.',
    );
  } finally {
    if (!keepAssets) rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    check();
  } catch (error) {
    console.error(error instanceof ReleaseDiagnostic ? error.message : 'Release check failed.');
    process.exitCode = 1;
  }
}
