/** New command paths shared by readline, Bash, Zsh and Fish. Only static tokens
 * belong here. Plugin metadata must never be interpolated into shell code. */
export const extraGroups = {
  api: 'Call OpenAPIs',
  plugin: 'Manage CLI plugins',
  benefit: 'Inspect account benefits',
};
export const extraCommands: Record<string, string[]> = {
  api: ['call'],
  plugin: ['list', 'install', 'uninstall', 'update', 'validate', 'init'],
  benefit: ['free-tier', 'agent-infra', 'coupon'],
  'benefit agent-infra': ['free-tier'],
  'benefit free-tier': ['free-quota-only'],
  'benefit free-tier free-quota-only': ['status', 'set'],
  'subscription tokenplan addons': ['list'],
};
const pagination = ['--page', '--page-size', '--all', '--format'];
export const extraFlags: Record<string, string[]> = {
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
          ...children.map((name) => `${prefix} -a ${name}`),
          ...flags.map((name) => `${prefix} -l ${name.slice(2)}`),
        ].join('\n');
      }
      const words = [...children, ...flags, '--help'].join(' ');
      const checks = parts
        .map((word, i) =>
          shell === 'bash'
            ? `[ "\${COMP_WORDS[${i + 1}]}" = ${word} ]`
            : `[[ "\${words[${i + 2}]}" == ${word} ]]`,
        )
        .join(' && ');
      return shell === 'bash'
        ? `  if [ "$COMP_CWORD" -gt ${parts.length} ] && ${checks}; then COMPREPLY=( $(compgen -W "${words}" -- "$cur") ); return 0; fi`
        : `  if (( CURRENT > ${parts.length + 1} )) && ${checks}; then compadd -- ${words}; return; fi`;
    })
    .join('\n');
}
