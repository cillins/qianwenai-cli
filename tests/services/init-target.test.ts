import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { INIT_AGENTS, resolveInitTarget } from '../../src/services/init-target.js';

describe('init skill targets', () => {
  let cwd: string;
  beforeEach(() => {
    // tests/setup.ts gives each suite an isolated HOME and removes it afterwards.
    cwd = mkdtempSync(path.join(homedir(), 'project-'));
  });

  it.each([
    ['generic', '.agents/skills'],
    ['codex', '.agents/skills'],
    ['claude', '.claude/skills'],
    ['cursor', '.cursor/skills'],
    ['openclaw', 'skills'],
  ])('resolves --agent %s relative to the workspace without creating it', (agent, dir) => {
    expect(INIT_AGENTS).toContain(agent);
    expect(resolveInitTarget({ agent }, cwd, { CLAUDECODE: '1' })).toEqual({
      agent,
      dir: path.join(cwd, dir),
    });
    expect(readdirSync(cwd)).toEqual([]);
  });

  it.each([
    ['codex', { CODEX_THREAD_ID: 'thread' }],
    ['claude', { CLAUDECODE: '1' }],
    ['cursor', { CURSOR_TRACE_ID: 'trace' }],
    ['openclaw', { OPENCLAW_SHELL: 'exec' }],
  ] as const)('prefers the active %s session over existing directories', (agent, env) => {
    mkdirSync(path.join(cwd, '.claude'));
    mkdirSync(path.join(cwd, '.cursor'));
    expect(resolveInitTarget({ agent: 'auto' }, cwd, env).agent).toBe(agent);
  });

  it('ignores settings from the home directory and handles ambiguous hints safely', () => {
    mkdirSync(path.join(cwd, '.cursor'));
    expect(resolveInitTarget({}, cwd, { CODEX_HOME: '/home/user/.codex' }).agent).toBe('cursor');
    expect(resolveInitTarget({}, cwd, { CLAUDECODE: '1', CODEX_THREAD_ID: 'id' }).agent).toBe(
      'generic',
    );
    mkdirSync(path.join(cwd, '.claude'));
    expect(resolveInitTarget({}, cwd, {})).toEqual({
      agent: 'generic',
      dir: path.join(cwd, '.agents/skills'),
    });
  });

  it('falls back to the shared project directory when there is no agent hint', () => {
    expect(resolveInitTarget({}, cwd, {})).toEqual({
      agent: 'generic',
      dir: path.join(cwd, '.agents/skills'),
    });
  });

  it('honors --dir while still validating both flags', () => {
    const dir = path.join(cwd, 'custom skills');
    const agent = 'cursor';
    expect(resolveInitTarget({ agent, dir: './custom skills' }, cwd, {})).toEqual({ agent, dir });
    expect(resolveInitTarget({ dir }, cwd, { CURSOR_TRACE_ID: 'trace' })).toEqual({ agent, dir });
    expect(() => resolveInitTarget({ agent: 'unknown', dir }, cwd, {})).toThrow('--agent');
    expect(() => resolveInitTarget({ dir: ' ' }, cwd, {})).toThrow('--dir');
  });

  it('uses the alternate OpenClaw target in the CLI repository and protects sources', () => {
    writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'qianwenai-cli' }));
    mkdirSync(path.join(cwd, 'skills'));
    expect(resolveInitTarget({ agent: 'openclaw' }, cwd, {}).dir).toBe(
      path.join(cwd, '.agents/skills'),
    );
    for (const dir of ['skills', 'skills/subfolder']) {
      expect(() => resolveInitTarget({ dir }, cwd, {})).toThrow('--dir');
    }
    expect(readdirSync(path.join(cwd, 'skills'))).toEqual([]);
  });
});
