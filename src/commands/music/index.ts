// Modified for qianwenai-cli. Derived from QianWen CLI under Apache-2.0. See NOTICE.
import type { Command } from 'commander';
import { registerMusicGenerateCommand } from './generate.js';
import { addExamples } from '../../utils/commander-helpers.js';
import { formatCmd } from '../../utils/runtime-mode.js';

export { musicGenerateAction, registerMusicGenerateCommand } from './generate.js';

export function registerMusicCommands(program: Command): void {
  const group = program
    .command('music')
    .description('Music generation with HappyShrimp and Fun-Music');

  const generate = registerMusicGenerateCommand(group);

  addExamples(generate, [
    formatCmd('music generate "60 秒旅行配乐，轻快钢琴，纯音乐无人声" --out travel.mp3'),
    formatCmd(
      'music generate "木吉他民谣，副歌加入和声" --title "回家" --lyrics @lyrics.txt --out song.wav',
    ),
    formatCmd(
      'music generate "用音频2的音色翻唱音频1" --ref-audio song.mp3 --ref-audio voice.wav --no-wait',
    ),
    formatCmd('task get TASK_ID --out cover.wav'),
    formatCmd(
      'music generate --request \'{"model":"fun-music-v1","input":{"prompt":"轻快的钢琴曲","is_instrumental":true}}\'',
    ),
  ]);

  group.action(() => {
    group.outputHelp();
    process.stdout.write('\n');
  });
}
