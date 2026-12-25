// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import type { Command } from 'commander';
import { registerTaskGetCommand } from './get.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { taskGetAction, registerTaskGetCommand } from './get.js';

export function registerTaskCommands(program: Command): void {
  const task = program
    .command('task')
    .description('Query asynchronous tasks (video, music, 3D, transcription)');

  const get = registerTaskGetCommand(task);

  addExamples(get, [
    formatCmd('task get 0385dc79-5ff8-4d82-bcb6-000000000000'),
    formatCmd('task get TASK_ID --save-last-frame scene01.jpg'),
    formatCmd('task get TASK_ID --out song.wav'),
  ]);

  task.action(() => {
    task.outputHelp();
    process.stdout.write('\n');
  });
}
