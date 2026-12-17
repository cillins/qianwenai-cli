import type { Command } from 'commander';
import { registerSkillsSearchCommand } from './search.js';
import { registerSkillsInstallCommand } from './install.js';
import { registerSkillsPackInstallCommand } from './pack-install.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { getEffectiveConfig } from '../../config/manager.js';
import { resolveFormatFromCommand, outputJSON, outputText } from '../../output/format.js';
import { listBundledSkills } from '../../services/bundled-skills.js';
import { handleError } from '../../utils/errors.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { skillsSearchAction, registerSkillsSearchCommand } from './search.js';
export { skillsInstallAction, registerSkillsInstallCommand } from './install.js';
export { skillsPackInstallAction, registerSkillsPackInstallCommand } from './pack-install.js';

export function registerSkillsCommands(program: Command): void {
  const skills = program
    .command('skills')
    .description('Discover and install bundled skills and SkillHub skills');

  const list = skills
    .command('list')
    .description('List bundled skills and packs offline')
    .option('--format <fmt>', 'Output format: table, json, text (default: auto)');
  list.action(() => {
    const format = resolveFormatFromCommand(list, getEffectiveConfig());
    try {
      const catalog = listBundledSkills();
      if (format === 'json') return outputJSON(catalog);
      const lines = [`内置技能 v${catalog.version}`];
      for (const [name, members] of Object.entries(catalog.packs))
        lines.push(`  ${name} (${members.length})`);
      for (const skill of catalog.skills) lines.push(`\n${skill.slug}\n  ${skill.description}`);
      lines.push('', formatCmd('skills pack-install qianwenai-pack --dir .agents/skills'));
      outputText(lines.join('\n'));
    } catch (error) {
      handleError(error, format);
    }
  });
  const search = registerSkillsSearchCommand(skills);

  addExamples(search, [
    formatCmd('skills search qianwen'),
    formatCmd('skills search qianwen --limit 10 --format json'),
  ]);

  registerSkillsInstallCommand(skills);

  registerSkillsPackInstallCommand(skills);

  skills.action(() => {
    skills.outputHelp();
    process.stdout.write('\n');
  });
}
