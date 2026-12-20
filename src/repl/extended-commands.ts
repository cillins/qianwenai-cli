import { managedFlags, managedSwitches, managedValues } from '../managed-agent.js';
import { INIT_AGENTS } from '../services/init-target.js';

/** New command paths shared by readline, Bash, Zsh and Fish. Only static tokens
 * belong here. Plugin metadata must never be interpolated into shell code. */
export const extraGroups = {
  init: 'Set up project skills and check authentication',
  api: 'Call OpenAPIs',
  rag: 'Manage and monitor knowledge bases, import documents and retrieve passages',
  memory: 'Manage long-term memories, user profiles and profile schemas',
  agent: 'Manage hosted agents, environments, sessions and deployments',
  plugin: 'Manage CLI plugins',
  benefit: 'Inspect account benefits',
};
export const extraCommands: Record<string, string[]> = {
  api: ['call'],
  rag: [
    'list',
    'create',
    'update',
    'delete',
    'monitor',
    'storage',
    'doc',
    'service',
    'retrieve',
    'search',
  ],
  'rag doc': ['list', 'add', 'delete', 'status'],
  'rag service': ['list'],
  memory: ['add', 'event', 'list', 'search', 'update', 'delete', 'profile', 'schema'],
  'memory profile': ['get'],
  'memory schema': ['create', 'list', 'get', 'update', 'delete'],
  plugin: ['list', 'install', 'uninstall', 'update', 'validate', 'init'],
  benefit: ['free-tier', 'agent-infra', 'coupon'],
  'benefit agent-infra': ['free-tier'],
  'benefit free-tier': ['free-quota-only'],
  'benefit free-tier free-quota-only': ['status', 'set'],
  'subscription tokenplan addons': ['list'],
};

// Derive every intermediate group, including paths like "agent session resource".
for (const path of Object.keys(managedFlags)) {
  const [first, ...steps] = path.split(' ');
  let group = first;
  for (const child of steps) {
    const siblings = (extraCommands[group] ??= []);
    if (!siblings.includes(child)) siblings.push(child);
    group += ' ' + child;
  }
}

export const managedPathFlags = new Set(['--file', '--output']);
const pagination = ['--page', '--page-size', '--all', '--format'];
const apiFlags = ['--api-key', '--format'];
export const ragFileFlags = ['--file', '--file-id'];
export const ragMonitorPeriods = ['1h', '6h', '24h', '7d', '30d'];
export const memoryPlans = ['Pro', 'Lite'];
export const memoryTypes = ['observation', 'skill'];
export const memorySkillFlags = ['--skill-name', '--skill-description', '--skill-tag'];
export const memorySwitches = new Set([
  '--async',
  '--detail',
  '--wait',
  '--yes',
  '--rewrite',
  '--no-rewrite',
  '--rerank',
  '--no-rerank',
]);
export const extraFlags: Record<string, string[]> = {
  ...managedFlags,
  init: ['--check', '--upgrade', '--skip-auth', '--agent', '--dir', '--format'],
  'rag list': ['--page', '--page-size', '--index-name', ...apiFlags],
  'rag create': ['--name', '--description', ...ragFileFlags, '--wait', ...apiFlags],
  'rag update': ['--index-id', '--name', '--description', '--rerank-min-score', ...apiFlags],
  'rag delete': ['--index-id', '--yes', ...apiFlags],
  'rag monitor': ['--index-id', '--period', '--from', '--to', '--details', ...apiFlags],
  'rag storage': ['--index-id', ...apiFlags],
  'rag doc list': ['--index-id', '--page', '--page-size', ...apiFlags],
  'rag doc add': ['--index-id', ...ragFileFlags, '--wait', ...apiFlags],
  'rag doc delete': ['--index-id', '--doc-id', '--yes', ...apiFlags],
  'rag doc status': ['--index-id', '--job-id', '--wait', ...apiFlags],
  'rag service list': ['--page', '--page-size', ...apiFlags],
  'rag retrieve': [
    '--index-id',
    '--query',
    '--dense-top-k',
    '--sparse-top-k',
    '--rerank',
    '--no-rerank',
    '--rerank-model',
    ...apiFlags,
  ],
  'rag search': ['--agent-id', '--query', '--limit', ...apiFlags],
  'memory add': [
    '--user-id',
    '--content',
    '--messages',
    '--library-id',
    '--project-id',
    '--schema-id',
    '--metadata',
    '--timestamp',
    '--async',
    '--wait',
    ...memorySkillFlags,
    ...apiFlags,
  ],
  'memory event': ['--event-id', '--wait', ...apiFlags],
  'memory list': [
    '--user-id',
    '--library-id',
    '--project-id',
    '--page',
    '--page-size',
    ...apiFlags,
  ],
  'memory search': [
    '--user-id',
    '--query',
    '--messages',
    '--library-id',
    '--project-id',
    '--memory-type',
    '--limit',
    '--min-score',
    '--rewrite',
    '--no-rewrite',
    '--rerank',
    '--no-rerank',
    '--plan',
    ...apiFlags,
  ],
  'memory update': ['--user-id', '--node-id', '--content', ...apiFlags],
  'memory delete': ['--node-id', '--yes', ...apiFlags],
  'memory profile get': ['--user-id', '--schema-id', '--library-id', '--detail', ...apiFlags],
  'memory schema create': ['--name', '--description', '--attributes', '--plan', ...apiFlags],
  'memory schema list': ['--page', '--page-size', ...apiFlags],
  'memory schema get': ['--schema-id', ...apiFlags],
  'memory schema update': ['--schema-id', '--name', '--description', '--plan', ...apiFlags],
  'memory schema delete': ['--schema-id', '--yes', ...apiFlags],
  'api call': ['--product', '--action', '--params', '--format'],
  'plugin list': ['--format'],
  'plugin install': ['--format'],
  'plugin uninstall': ['--format'],
  'plugin update': ['--format'],
  'plugin validate': ['--format'],
  'plugin init': ['--name', '--command', '--force', '--format'],
  'benefit coupon': ['--status', '--type', ...pagination],
  'benefit agent-infra free-tier': ['--status', ...pagination],
  'benefit free-tier': ['--model', '--models', '--status', ...pagination],
  'benefit free-tier free-quota-only status': ['--model', ...pagination],
  'benefit free-tier free-quota-only set': ['--model', '--models', '--all', '--format'],
  'billing overview': ['--from', '--to', '--charge-type', '--format'],
  'billing total-due': ['--format'],
  'billing payg-breakdown': [
    '--from',
    '--to',
    '--service',
    '--granularity',
    '--model',
    '--api-key-id',
    '--workspace-id',
    '--production-step',
    '--fee-type',
    '--page',
    '--page-size',
    '--list-filter-values',
    '--format',
  ],
  'subscription tokenplan addons list': [
    '--edition',
    '--addon-id',
    '--status',
    '--page',
    '--page-size',
    '--format',
  ],
};

// Preserve filenames containing spaces as single completion candidates.
function bashPathCompletion(mode: '-d' | '-f'): string {
  return `local path
                while IFS= read -r path; do COMPREPLY+=("$path"); done < <(compgen ${mode} -- "$cur")
                compopt -o filenames 2>/dev/null || true`;
}
export const bashFileCompletion = bashPathCompletion('-f');

function pathChecks(shell: 'bash' | 'zsh', parts: string[]): string {
  return parts
    .map((word, i) =>
      shell === 'bash'
        ? `[ "\${COMP_WORDS[${i + 1}]}" = ${word} ]`
        : `[[ "\${words[${i + 2}]}" == ${word} ]]`,
    )
    .join(' && ');
}

// Resolve agent options before generic --output, --status and --type handlers.
// No values, especially credentials or user-defined names, come from a live request.
export function managedValueCompletions(shell: 'bash' | 'zsh'): string {
  const options = new Set(Object.values(managedFlags).flat());
  const scalar = [...options].filter(
    (name) =>
      !managedSwitches.has(name) &&
      !managedPathFlags.has(name) &&
      name !== '--format' &&
      name !== '--body',
  );
  const choices = Object.entries(managedValues).flatMap(([path, values]) =>
    Object.entries(values).map(([flag, choices]) => {
      const words = choices.join(' ');
      const offer =
        shell === 'bash'
          ? `COMPREPLY=( $(compgen -W "${words}" -- "$cur") )`
          : `compadd -- ${words}`;
      return `    if [ "$prev" = ${flag} ] && ${pathChecks(shell, path.split(' '))}; then ${offer}; return 0; fi`;
    }),
  );
  const body =
    shell === 'bash'
      ? `if [[ "$cur" == @* ]]; then
          local path
          while IFS= read -r path; do COMPREPLY+=("@$path"); done < <(compgen -f -- "\${cur#@}")
          compopt -o filenames 2>/dev/null || true
        fi`
      : "compset -P '@' && _files";
  return `  if ${pathChecks(shell, ['agent'])}; then
${choices.join('\n')}
    case "$prev" in
      ${[...managedPathFlags].join('|')}) ${shell === 'bash' ? bashFileCompletion : '_files'}; return ;;
      --body) ${body}; return 0 ;;
      ${scalar.join('|')}) return 0 ;;
    esac
  fi`;
}

/** Compile deep paths first so a child's flags win over its parent's. */
export function extraCompletions(shell: 'bash' | 'zsh' | 'fish', cli: string): string {
  const paths = Array.from(
    new Set([...Object.keys(extraCommands), ...Object.keys(extraFlags)]),
  ).sort((a, b) => b.length - a.length);
  return paths
    .map((key) => {
      const parts = key.split(' ');
      const children = extraCommands[key] ?? [];
      const flags = extraFlags[key] ?? [];
      if (shell === 'fish') {
        const seen = `__${cli}_seen_path ${key}`;
        const condition = [seen, ...children.map((sub) => `and not ${seen} ${sub}`)].join('; ');
        const prefix = `complete -c ${cli} -n '${condition}'`;
        return [
          // Reusing the guard once keeps large groups from generating quadratic shell code.
          ...(children.length ? [`${prefix} -f -a '${children.join(' ')}'`] : []),
          ...flags.map((name) => {
            if (key === 'init') {
              if (name === '--agent') return `${prefix} -l agent -x -a '${INIT_AGENTS.join(' ')}'`;
              if (name === '--dir') return `${prefix} -l dir -x -a '(__fish_complete_directories)'`;
              if (name === '--format') return `${prefix} -l format -x -a 'table json text'`;
            }
            if (parts[0] === 'agent' && !managedSwitches.has(name)) {
              const option = `${prefix} -l ${name.slice(2)}`;
              if (managedPathFlags.has(name)) return `${option} -r`;
              if (name === '--body') return `${option} -x -a '(__${cli}_agent_body)'`;
              const values =
                name === '--format' ? ['table', 'json', 'text'] : managedValues[key]?.[name];
              return values ? `${option} -x -a '${values.join(' ')}'` : `${option} -x`;
            }
            if (parts[0] === 'memory' && !memorySwitches.has(name)) {
              const option = `${prefix} -l ${name.slice(2)} -x`;
              if (name === '--plan') return `${option} -a '${memoryPlans.join(' ')}'`;
              if (name === '--memory-type') return `${option} -a '${memoryTypes.join(' ')}'`;
              if (name === '--format') return `${option} -a 'table json text'`;
              return option;
            }
            if (key === 'rag monitor' && name === '--period') {
              return `${prefix} -l period -x -a '${ragMonitorPeriods.join(' ')}'`;
            }
            const value = name === '--file' ? ' -r' : name === '--file-id' ? ' -x' : '';
            return `${prefix} -l ${name.slice(2)}${value}`;
          }),
        ].join('\n');
      }
      let valueCases = '';
      if (key === 'init') {
        const agents = INIT_AGENTS.join(' ');
        const offer =
          shell === 'bash'
            ? `COMPREPLY=( $(compgen -W "${agents}" -- "$cur") )`
            : `compadd -- ${agents}`;
        const directories = shell === 'bash' ? bashPathCompletion('-d') : '_files -/';
        valueCases = `case "$prev" in --agent) ${offer}; return ;; --dir) ${directories}; return ;; esac; `;
      } else if (parts[0] === 'rag' && flags.includes('--file')) {
        valueCases = `case "$prev" in --file) ${shell === 'bash' ? bashFileCompletion : '_files'}; return ;; --file-id) return 0 ;; esac; `;
      }
      const words = [...children, ...flags, '--help'].join(' ');
      const checks = pathChecks(shell, parts);
      return shell === 'bash'
        ? `  if [ "$COMP_CWORD" -gt ${parts.length} ] && ${checks}; then ${valueCases}COMPREPLY=( $(compgen -W "${words}" -- "$cur") ); return 0; fi`
        : `  if (( CURRENT > ${parts.length + 1} )) && ${checks}; then ${valueCases}compadd -- ${words}; return; fi`;
    })
    .join('\n');
}
