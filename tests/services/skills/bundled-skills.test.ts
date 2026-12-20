import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  listBundledSkills,
  bundledName,
  bundledManifest,
} from '../../../src/services/bundled-skills.js';
import { SkillsInstallService } from '../../../src/services/skills-install-service.js';
import { SkillsPackService } from '../../../src/services/skills-pack-service.js';
import { skillMetaPath } from '../../../src/services/skills-state-manager.js';
import type { SkillsHubService } from '../../../src/services/skills-hub-service.js';
import { createProgram } from '../../../src/cli.js';

const name = 'qianwenai-usage';
const slug = '@qianwenai-cli/' + name;
const packName = 'qianwenai-pack';
const source = resolve('skills');
const catalog = listBundledSkills();
const forge = catalog.packs['qianwenai-forge-pack'];
const full = catalog.packs[packName];

describe('project skill suite', () => {
  let baseDir: string;
  let installer: SkillsInstallService;
  let packs: SkillsPackService;
  const unexpected = vi.fn(() => {
    throw new Error('Unexpected Hub access');
  });
  beforeEach(() => {
    baseDir = mkdtempSync(join(tmpdir(), 'qwai-skills-'));
    const hub = {
      getPackDownload: unexpected,
      getSkillDetail: unexpected,
      getSkillDownload: unexpected,
    } as unknown as SkillsHubService;
    installer = new SkillsInstallService(hub, { fetchImpl: unexpected });
    packs = new SkillsPackService(hub, installer, { fetchImpl: unexpected });
  });
  afterEach(() => {
    rmSync(baseDir, { recursive: true, force: true });
    expect(unexpected).not.toHaveBeenCalled();
  });
  it('ships both sets of project skills without intercepting upstream names', () => {
    expect(new Set(forge).size).toBe(15);
    expect(full).toHaveLength(18);
    expect(full).toEqual([...forge, name, 'qianwenai-payment', 'qianwenai-cloud-deploy']);
    expect(catalog.skills.map((skill) => skill.name)).toEqual(full);
    expect(bundledManifest('qianwen-forge-pack')).toBeUndefined();
    expect(bundledName('@qianwen-ai/qianwenai-deploy')).toBeUndefined();
    expect(bundledName('@another/' + name)).toBeUndefined();
    expect(() => bundledName('@qianwenai-cli/not-a-skill')).toThrow();
  });
  it.each([
    'qianwenai-audio-asr',
    'qianwenai-music-generation',
    'qianwenai-3d-generation',
    'qianwenai-task',
    'qianwenai-docs',
    'qianwenai-rag',
    'qianwenai-memory',
    'qianwenai-managed-agent',
  ])('installs %s directly and skips it on a subsequent Forge install', async (skillName) => {
    expect(forge).toContain(skillName);
    const qualified = '@qianwenai-cli/' + skillName;
    const result = await installer.install({ baseDir, slug: skillName });
    expect(result).toMatchObject({ slug: qualified, outcome: 'installed' });
    expect((await installer.install({ baseDir, slug: qualified })).outcome).toBe('noop');
    const pack = await packs.installPack({ packName: 'qianwenai-forge-pack', baseDir });
    expect(pack.summary).toEqual({
      installed: forge.length - 1,
      changed: 0,
      skipped: 1,
      failed: 0,
    });
    expect(readFileSync(join(baseDir, skillName, 'SKILL.md'))).toEqual(
      readFileSync(join(source, skillName, 'SKILL.md')),
    );
  });
  it('installs the Forge set, adds the other three and leaves the second full install untouched', async () => {
    const first = await packs.installPack({ packName: 'qianwenai-forge-pack', baseDir });
    expect(first.summary.installed).toBe(forge.length);
    expect((await packs.installPack({ packName, baseDir })).summary).toEqual({
      installed: 3,
      changed: 0,
      skipped: forge.length,
      failed: 0,
    });
    const before = readFileSync(skillMetaPath(join(baseDir, name)), 'utf8');
    expect((await packs.installPack({ packName, baseDir })).summary.skipped).toBe(full.length);
    expect(readFileSync(skillMetaPath(join(baseDir, name)), 'utf8')).toBe(before);
    const helper = 'qianwenai-cloud-deploy/scripts/check_release.py';
    expect(readFileSync(join(baseDir, helper))).toEqual(readFileSync(join(source, helper)));
    expect(readdirSync(baseDir).sort()).toEqual([...catalog.packs[packName]].sort());
  });
  it('recognizes a copy of the repository skills without adding installer metadata', async () => {
    for (const skill of catalog.skills) {
      const target = join(baseDir, skill.name);
      cpSync(join(source, skill.name), target, { recursive: true });
      expect((await installer.install({ baseDir, slug: skill.slug })).outcome).toBe('noop');
      expect(existsSync(skillMetaPath(target))).toBe(false);
    }
  });
  it('honors the confirmation callback before any file is placed', async () => {
    await expect(
      packs.installPack({ packName, baseDir, onConfirm: async () => false }),
    ).rejects.toMatchObject({ code: 'USER_CANCELLED' });
    expect(readdirSync(baseDir)).toEqual([]);
  });
  it('reports partial success for an unmanaged conflict and never follows target symlinks', async () => {
    const outside = join(baseDir, 'own');
    mkdirSync(outside);
    writeFileSync(join(outside, 'SKILL.md'), 'private skill');
    symlinkSync(outside, join(baseDir, name), 'junction');
    const result = await packs.installPack({ packName, baseDir });
    expect(result.overallStatus).toBe('partial');
    expect(result.summary).toMatchObject({ installed: full.length - 1, failed: 1 });
    expect(readFileSync(join(outside, 'SKILL.md'), 'utf8')).toBe('private skill');
    expect(readdirSync(outside)).toEqual(['SKILL.md']);
  });
  it.each(['SKILL.md', 'local notes.txt'])('preserves user changes in %s', async (file) => {
    const item = await installer.install({ baseDir, slug: name });
    expect(item).toMatchObject({ slug, outcome: 'installed' });
    const target = join(item.targetDir, file);
    writeFileSync(target, 'keep this');
    await expect(installer.install({ baseDir, slug })).rejects.toMatchObject({
      code: 'LOCAL_CHANGES',
    });
    expect((await packs.installPack({ packName, baseDir })).summary.failed).toBe(1);
    expect(readFileSync(target, 'utf8')).toBe('keep this');
  });
  it('updates a clean earlier version but refuses to downgrade or take over another provider', async () => {
    const item = await installer.install({ baseDir, slug });
    const path = skillMetaPath(item.targetDir);
    const meta = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...meta, version: '0.0.1' }));
    expect((await packs.installPack({ baseDir, packName })).summary.changed).toBe(1);
    expect(JSON.parse(readFileSync(path, 'utf8')).version).toBe(catalog.version);
    writeFileSync(path, JSON.stringify({ ...meta, version: '999.0.0' }));
    await expect(installer.install({ baseDir, slug })).rejects.toMatchObject({
      code: 'NEWER_VERSION',
    });
    writeFileSync(path, JSON.stringify({ ...meta, slug: '@other/' + name }));
    await expect(
      installer.install({ baseDir, slug, allowSlugOverwrite: true }),
    ).rejects.toMatchObject({ code: 'SLUG_CONFLICT' });
  });
});

describe('bundled skill examples', () => {
  const cli = createProgram();
  it('keeps README skill links and overview counts aligned with both packs', () => {
    const readme = readFileSync(resolve('README.md'), 'utf8');
    const links = [...readme.matchAll(/\(\.\/skills\/(qianwenai-[\w-]+)\/SKILL\.md\)/g)];
    expect(links.map((match) => match[1])).toEqual(full);
    const overview = readme.split('\n## ')[0];
    expect(overview).toContain(`[${full.length} 个中文技能]`);
    expect(overview).toContain(`**${forge.length} 个**`);
  });
  it.each(catalog.skills)(
    'checks $name against registered commands and flags without running actions',
    ({ name, description }) => {
      const doc = readFileSync(join(source, name, 'SKILL.md'), 'utf8');
      expect(doc.split(/\r?\n/).slice(0, 4)).toEqual([
        '---',
        'name: ' + name,
        'description: ' + JSON.stringify(description),
        '---',
      ]);
      const commands = doc.split(/\r?\n/).filter((line) => line.startsWith('qianwenai '));
      if (name !== 'qianwenai-cloud-deploy') expect(commands.length).toBeGreaterThan(0);
      for (const line of commands) {
        const words = line.match(/"[^"]*"|'[^']*'|\S+/g)!.slice(1);
        let cmd = cli;
        while (words.length) {
          const child = cmd.commands.find((c) => c.name() === words[0]);
          if (!child) break;
          cmd = child;
          words.shift();
        }
        expect(cmd, line).not.toBe(cli);
        const flags = cmd.options.map((o) => o.long);
        const args: string[] = [];
        while (words.length) {
          const word = words.shift()!;
          if (!word.startsWith('--')) {
            args.push(word);
            continue;
          }
          if (word === '--help') continue;
          expect(flags, line).toContain(word);
          if (cmd.options.find((o) => o.long === word)?.required)
            expect(words.shift(), line).toBeDefined();
        }
        if (!line.endsWith(' --help')) {
          expect(args.length, line).toBeGreaterThanOrEqual(
            cmd.registeredArguments.filter((a) => a.required).length,
          );
          expect(args.length, line).toBeLessThanOrEqual(cmd.registeredArguments.length);
        }
      }
    },
  );
});
