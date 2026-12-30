// Exercise the real packaged binary from an unrelated directory, with networking disabled.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
function runCli(args, status = 0, cwd = home) {
  const result = spawnSync(
    process.execPath,
    ['--import', offline, entry, ...args, '--format', 'json'],
    {
      cwd,
      env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, QIANWEN_KEYRING: 'no' },
      encoding: 'utf8',
      timeout: 10000,
    },
  );
  assert.equal(result.status, status, result.stderr || result.error?.message);
  return JSON.parse(result.stdout.trim() || result.stderr);
}
const run = (args, status) => runCli(['skills', ...args], status);
try {
  const data = run(['list']);
  assert.equal(existsSync(join(home, '.agents')), false);
  assert.equal(existsSync(join(home, '.codex', 'skills')), false);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(data.version, pkg.version);
  assert.equal(data.source, 'bundled');
  const forgeSize = data.packs['qianwenai-forge-pack'].length;
  assert.match(
    pkg.description,
    new RegExp(`\\b${data.skills.length} Chinese agent skills\\b`, 'i'),
  );
  for (const keyword of ['music-generation', '3d-generation', 'rag', 'memory', 'managed-agent']) {
    assert.ok(pkg.keywords.includes(keyword), `Missing npm keyword: ${keyword}`);
  }
  const guide = readFileSync(resolve(entry, '../../../skills.md'), 'utf8');
  assert.ok(guide.includes(`随包提供的 ${data.skills.length} 个技能`));
  assert.ok(guide.includes(`Forge 版（${forgeSize} 个技能）`));
  assert.ok(guide.includes('qianwenai auth login --complete --timeout 180 --format json'));
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.ok(
    readme.includes('https://raw.githubusercontent.com/cillins/qianwenai-cli/main/skills.md'),
  );
  assert.ok(readme.includes(`${data.skills.length} 个中文技能`));
  const skillFiles = pkg.files.filter((file) => file.endsWith('/SKILL.md'));
  assert.deepEqual(
    data.skills.map(({ name }) => 'skills/' + name + '/SKILL.md').sort(),
    skillFiles.sort(),
  );
  for (const file of skillFiles) {
    assert.ok(readme.includes(`](./${file})`), `Missing README skill link: ${file}`);
  }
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

  // No Agent markers or target flags. Initialization must stay inside the project.
  const project = realpathSync(mkdtempSync(join(home, 'new project ')));
  const init = (args, status) => runCli(['init', ...args], status, project);
  const target = join(project, '.agents', 'skills');
  const before = init(['--check'], 1);
  assert.equal(before.version, pkg.version);
  assert.equal(before.agent, 'generic');
  assert.equal(before.dir, target);
  assert.equal(before.auth.status, 'login_required');
  assert.equal(before.api_key, 'missing');
  assert.equal(before.skills.ready, 0);
  assert.deepEqual(before.skills.missing.sort(), data.skills.map(({ name }) => name).sort());
  assert.deepEqual(readdirSync(project), []);

  const first = init(['--skip-auth']);
  assert.equal(first.auth.status, 'skipped');
  assert.equal(first.skills.installed, data.skills.length);
  assert.equal(first.skills.ready, data.skills.length);
  assert.deepEqual(readFileSync(join(target, helper)), readFileSync(join(root, 'skills', helper)));
  const again = init(['--skip-auth']);
  assert.equal(again.skills.installed, 0);
  assert.equal(again.skills.updated, 0);
  assert.equal(again.skills.ready, data.skills.length);
  assert.equal(init(['--check']).skills.ready, data.skills.length);
  assert.equal(existsSync(join(home, '.agents')), false);

  const modified = join(target, user, 'SKILL.md');
  writeFileSync(modified, 'project edits');
  for (const flag of ['--check', '--skip-auth']) {
    const conflict = init([flag], 1);
    assert.equal(conflict.skills.ready, data.skills.length - 1);
    assert.deepEqual(conflict.skills.failed, [{ name: user, code: 'LOCAL_CHANGES' }]);
    assert.equal(readFileSync(modified, 'utf8'), 'project edits');
  }
  console.log(
    `Verified both offline packs, all ${data.skills.length} skill files, deployment helper, project init, read-only checks, repeat installs and edit protection.`,
  );
} finally {
  rmSync(home, { recursive: true, force: true });
}
