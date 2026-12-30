// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import type { Command } from 'commander';
import { registerImageGenerateCommand } from './generate.js';
import { DEFAULT_IMAGE_MODEL } from '../../services/image-capabilities.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { imageGenerateAction, registerImageGenerateCommand } from './generate.js';

export function registerImageCommands(program: Command): void {
  const image = program.command('image').description('Generate and edit images with Qwen Image');

  const generate = registerImageGenerateCommand(image);

  addExamples(generate, [
    formatCmd('image generate "a cyberpunk city at night"'),
    formatCmd(`image generate "a serene lake" --model ${DEFAULT_IMAGE_MODEL} --size 2K --n 1`),
    formatCmd('image generate "replace the sky" --image ./photo.png'),
    formatCmd('models capabilities --output image'),
  ]);

  image.action(() => {
    image.outputHelp();
    process.stdout.write('\n');
  });
}
