// Exercise the real packaged binary from an unrelated directory, with networking disabled.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const entry = process.argv[2] ? resolve(process.argv[2]) : join(root, 'dist/bin/qianwenai.js');
const home = mkdtempSync(join(tmpdir(), 'qianwenai-bundled-'));
const offline =
  'data:text/javascript,' +
  encodeURIComponent(
    'import net from "node:net"; const deny=()=>process.exit(97); const original=globalThis.fetch; globalThis.fetch=(url,...args)=>/^(data|file):/.test(String(url))?original(url,...args):deny(); net.Socket.prototype.connect=deny;',
  );
function run(args, status = 0) {
  const result = spawnSync(
    process.execPath,
    ['--import', offline, entry, 'skills', ...args, '--format', 'json'],
    {
      cwd: home,
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, QIANWEN_KEYRING: 'no' },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(result.status, status, result.stderr || result.error?.message);
  return JSON.parse(result.stdout.trim() || result.stderr);
}
try {
  const data = run(['list']);
  assert.equal(existsSync(join(home, '.agents')), false);
  assert.equal(existsSync(join(home, '.codex', 'skills')), false);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(data.version, pkg.version);
  assert.equal(data.source, 'bundled');
  const skillFiles = pkg.files.filter((file) => file.endsWith('/SKILL.md'));
  assert.deepEqual(
    data.skills.map(({ name }) => 'skills/' + name + '/SKILL.md').sort(),
    skillFiles.sort(),
  );
  const forgeSize = data.packs['qianwenai-forge-pack'].length;
  assert.equal(
    pkg.files.some((file) => file.startsWith('.agents/')),
    false,
  );
  const dest = join(home, 'project with spaces', '.agents', 'skills');
  mkdirSync(dest, { recursive: true });
  const user = 'qianwenai-usage';
  const install = (name) => ['install', name, '--dir', dest];
  assert.equal(run(install('@qianwenai-cli/' + user)).outcome, 'installed');
  assert.equal(run(install(user)).outcome, 'noop');
  const full = ['pack-install', 'qianwenai-pack', '--dir', dest];
  const forge = run(['pack-install', 'qianwenai-forge-pack', '--dir', dest]);
  assert.equal(forge.summary.installed, forgeSize);
  const result = run(full);
  assert.deepEqual(result.summary, {
    installed: data.skills.length - forgeSize - 1,
    changed: 0,
    skipped: forgeSize + 1,
    failed: 0,
  });
  assert.equal(run(full).summary.skipped, data.skills.length);
  for (const skill of data.skills) {
    const file = join(skill.name, 'SKILL.md');
    assert.equal(
      readFileSync(join(dest, file), 'utf8'),
      readFileSync(join(root, 'skills', file), 'utf8'),
    );
  }
  const helper = 'qianwenai-cloud-deploy/scripts/check_release.py';
  assert.deepEqual(readFileSync(join(dest, helper)), readFileSync(join(root, 'skills', helper)));
  const edited = join(dest, user, 'SKILL.md');
  writeFileSync(edited, 'user edits');
  const partial = run(full, 1);
  assert.equal(partial.overallStatus, 'partial');
  assert.equal(partial.items.find((i) => i.slug.endsWith('/' + user)).error.code, 'LOCAL_CHANGES');
  assert.equal(readFileSync(edited, 'utf8'), 'user edits');
  assert.equal(run(install('@qianwenai-cli/missing'), 1).error.code, 'SKILL_NOT_FOUND');
  console.log(
    `Verified both offline packs, all ${data.skills.length} skill files, deployment helper, single installs, repeat installs and edit protection.`,
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
