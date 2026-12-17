// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import type { Command } from 'commander';
import { registerVideoGenerateCommand } from './generate.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { videoGenerateAction, registerVideoGenerateCommand } from './generate.js';

export function registerVideoCommands(program: Command): void {
  const video = program
    .command('video')
    .description('Video generation and editing with HappyWan and Wan 3.0');

  const generate = registerVideoGenerateCommand(video);

  addExamples(generate, [
    formatCmd('video generate "sunset" --duration 5 --resolution 720P --ratio 9:16'),
    formatCmd('video generate "人物走向窗边" --out scene01.mp4 --save-last-frame scene01.jpg'),
    formatCmd('video generate "海边日落" --model wan3.0-video --no-prompt-extend'),
    formatCmd(
      'video generate "极光" --model happywan-prime --resolution 4K --dynamic-range hdr --output-format mp4',
    ),
    formatCmd(
      'video generate "从清晨过渡到黄昏" --model wan3.0-video --first-frame start.jpg --last-frame end.jpg',
    ),
    formatCmd(
      'video generate "图1的人走进图2的房间" --model happywan --ref-image person.jpg --ref-image room.jpg',
    ),
    formatCmd('video generate "移除路人" --model happywan --mode edit --ref-video scene.mp4'),
    formatCmd(
      'video generate "向后延长，镜头升高" --model wan3.0-video --mode extend --ref-video scene.mp4',
    ),
    formatCmd(
      'video generate "make the cat run" --model happywan --first-frame cat.png --out cat.mp4',
    ),
    formatCmd(
      'video generate --request \'{"model":"wan3.0-video","input":{"prompt":"a sunset"}}\'',
    ),
    formatCmd('models capabilities --output video'),
  ]);

  video.action(() => {
    video.outputHelp();
    process.stdout.write('\n');
  });
}
