import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DashScopeTransport } from '../../../src/api/providers/dashscope/transport.js';
import { registerTaskCommands } from '../../../src/commands/task/index.js';
import { registerVideoCommands } from '../../../src/commands/video/index.js';
import { ImageDownloader } from '../../../src/services/image-downloader.js';
import { ModelDeprecationGuard } from '../../../src/services/model-deprecation-guard.js';
import { runCommand } from '../../helpers/run-command.js';

const output = {
  task_id: 'v-1',
  task_status: 'SUCCEEDED',
  video_url: 'https://mock-media.test.qianwenai.com/clip.mp4',
};
const usage = {
  served_model: 'wan3.0-video',
  video_count: 1,
  duration: 5,
  input_video_duration: 0,
  output_video_duration: 5,
  fps: 24,
  SR: 720,
  dynamic_range: 'sdr',
  ratio: '16:9',
  extension: { extra: false },
};

// Exercise both commands and their real services without submitting or downloading anything.
describe.each([
  {
    name: 'video generate',
    register: registerVideoCommands,
    argv: ['video', 'generate', 'sunset', '--model', 'wan3.0-video', '--wait'],
  },
  { name: 'task get', register: registerTaskCommands, argv: ['task', 'get', 'v-1'] },
])('$name video usage', ({ register, argv }) => {
  beforeEach(() => {
    vi.spyOn(ModelDeprecationGuard.prototype, 'notifyIfDeprecated').mockResolvedValue(null);
    vi.spyOn(ImageDownloader.prototype, 'download').mockResolvedValue('clip.mp4');
  });

  async function run(response: Record<string, unknown>, format: 'json' | 'text') {
    const request = vi.spyOn(DashScopeTransport.prototype, 'request');
    if (argv[0] === 'video') {
      request.mockResolvedValueOnce({ output: { task_id: 'v-1', task_status: 'PENDING' } });
    }
    request.mockResolvedValueOnce(response).mockRejectedValue(new Error('Unexpected request'));
    const result = await runCommand(register, [...argv, '--api-key', 'mock', '--format', format]);
    expect(result.exitCode).toBeUndefined();
    expect(request.mock.lastCall?.[0]).toMatchObject({ method: 'GET' });
    return result.stdout;
  }

  it('retains all top-level metering fields in JSON after finalization', async () => {
    const result = JSON.parse(await run({ request_id: 'q-1', output, usage }, 'json'));
    expect(result.meta.request_id).toBe('q-1');
    expect(result.meta.usage).toEqual(usage);
    expect(result.data.video_url).toBe(output.video_url);
    expect(result.data).not.toHaveProperty('output');
    expect(result.data).not.toHaveProperty('usage');
  });

  it('shows reported video details once, including zero input seconds', async () => {
    const text = await run({ output, usage }, 'text');
    expect(text).toContain('输出 5s · 16:9 · 720P · 24 fps · SDR · 1 个视频 · 输入 0s');
    expect(text.match(/5s/g)).toHaveLength(1);
    expect(text.match(/wan3\.0-video/g)).toHaveLength(1);
  });

  it('identifies a video by the API field even with an extensionless URL', async () => {
    const text = await run(
      {
        output: { ...output, video_url: 'https://mock-media.test.qianwenai.com/asset/123' },
        usage,
      },
      'text',
    );
    expect(text).toContain('输出 5s');
    expect(text).toContain('720P');
  });

  it('distinguishes input, output and total time in legacy metering', async () => {
    const legacy = {
      input_video_duration: 2,
      output_video_duration: 4.8,
      duration: 6.8,
      resolution: '4K',
    };
    const text = await run({ output: { ...output, usage: legacy } }, 'text');
    expect(text).toContain('输出 4.8s · 4K · 输入 2s · 总计 6.8s');
  });

  it('labels a lone duration as the total and does not duplicate the resolution', async () => {
    const text = await run(
      { output, usage: { duration: 7, resolution: '1080P', SR: '1080' } },
      'text',
    );
    expect(text).toContain('总计 7s · 1080P');
    expect(text.match(/1080P/g)).toHaveLength(1);
    expect(text).not.toContain('输出 7s');
  });

  it('still renders a completed task with no metering', async () => {
    const text = await run({ output }, 'text');
    expect(text).toContain('v-1');
    expect(text).not.toMatch(/输出 |输入 |总计 |个视频| fps|undefined/);
  });
});
