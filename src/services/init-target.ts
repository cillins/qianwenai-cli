import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { getKnownAgents } from '../utils/agent-dirs.js';
import { invalidArgError } from '../utils/errors.js';

export const INIT_AGENTS = ['auto', 'generic', 'codex', 'claude', 'cursor', 'openclaw'];

function detectAgent(cwd: string, env: NodeJS.ProcessEnv): string {
  // Session markers outrank project hints. User-wide settings like CODEX_HOME
  // can exist in every shell and do not identify the agent running this command.
  const sessions = {
    codex: env.CODEX_THREAD_ID,
    claude: env.CLAUDECODE === '1' || env.CLAUDE_CODE_SESSION_ID,
    cursor: env.CURSOR_TRACE_ID || env.CURSOR_AGENT === '1',
    openclaw: env.OPENCLAW_SHELL,
  };
  const agents = Object.keys(sessions);
  const active = Object.entries(sessions).filter(([, marker]) => marker);
  if (active.length) return active.length === 1 ? active[0][0] : 'generic';

  const projects = agents.filter((name) =>
    lstatSync(path.join(cwd, '.' + name), { throwIfNoEntry: false })?.isDirectory(),
  );
  return projects.length === 1 ? projects[0] : 'generic';
}

function projectDir(agent: string): string {
  // OpenClaw loads <workspace>/skills before <workspace>/.agents/skills.
  if (agent === 'openclaw') return 'skills';
  const name = agent === 'claude' ? 'claude-code' : agent;
  return getKnownAgents().find((entry) => entry.name === name)?.projectDir ?? '.agents/skills';
}

// A globally installed CLI may be invoked from a different checkout of this
// repo. Guard the target checkout's sources, not just the running package.
function insideBundledSkills(dir: string): boolean {
  for (let current = dir; current !== path.dirname(current); current = path.dirname(current)) {
    if (path.basename(current).toLowerCase() !== 'skills') continue;
    const file = path.join(path.dirname(current), 'package.json');
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
    try {
      if (JSON.parse(readFileSync(file, 'utf8')).name === 'qianwenai-cli') return true;
    } catch {
      // An unrelated project's package.json need not be valid JSON.
    }
  }
  return false;
}

export function resolveInitTarget(
  options: { agent?: string; dir?: string },
  cwd = process.cwd(),
  env = process.env,
): { agent: string; dir: string } {
  const requested = options.agent ?? 'auto';
  if (!INIT_AGENTS.includes(requested)) {
    throw invalidArgError('--agent 必须是 ' + INIT_AGENTS.join('、') + ' 之一。');
  }
  if (options.dir !== undefined && !options.dir.trim()) {
    throw invalidArgError('--dir 不能为空。');
  }
  // Commander accepts the next flag as the value of a missing required option.
  // In particular, "init --dir --check" must never turn into a write.
  if (options.dir?.startsWith('-')) {
    throw invalidArgError('--dir 需要目录路径。目录名以短横线开头时请使用 ./ 前缀。');
  }
  const agent = requested === 'auto' ? detectAgent(cwd, env) : requested;
  let dir = path.resolve(cwd, options.dir ?? projectDir(agent));
  if (insideBundledSkills(dir)) {
    if (agent === 'openclaw' && options.dir === undefined)
      dir = path.resolve(cwd, '.agents/skills');
    if (insideBundledSkills(dir)) {
      throw invalidArgError('请在千问 CLI 的内置技能源码目录之外选择 --dir。');
    }
  }
  return { agent, dir };
}
