// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import type { Command } from 'commander';
import { registerImageGenerateCommand } from './generate.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { imageGenerateAction, registerImageGenerateCommand } from './generate.js';

export function registerImageCommands(program: Command): void {
  const image = program.command('image').description('Generate and edit images with Qwen Image');

  const generate = registerImageGenerateCommand(image);

  addExamples(generate, [
    formatCmd('image generate "a cyberpunk city at night"'),
    formatCmd('image generate "a serene lake" --model qwen-image-3.0-pro --size 2K --n 1'),
    formatCmd('image generate "replace the sky" --model qwen-image-3.0 --image ./photo.png'),
    formatCmd('models capabilities --output image'),
  ]);

  image.action(() => {
    image.outputHelp();
    process.stdout.write('\n');
  });
}
