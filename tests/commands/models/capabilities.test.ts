import { describe, it, expect, vi } from 'vitest';
import { registerModelsCommands } from '../../../src/commands/models/index.js';
import { queryCapabilities } from '../../../src/commands/models/capabilities.js';
import { runCommand } from '../../helpers/run-command.js';

const run = (...args: string[]) =>
  runCommand(registerModelsCommands, ['models', 'capabilities', ...args]);

describe('models capabilities', () => {
  it('lists unique local presets without a network call and identifies the defaults', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    try {
      const { stdout, stderr } = await run('--format', 'json');
      expect(stderr).toBe('');
      expect(fetch).not.toHaveBeenCalled();
      const result = JSON.parse(stdout);
      expect(result).toMatchObject({ source: 'local', account_checked: false });
      expect(result.models).toEqual(queryCapabilities(undefined, {}));
      const all = queryCapabilities(undefined, {});
      expect(new Set(all.map((item) => item.id)).size).toBe(all.length);
      expect(all.filter((item) => item.default_for.length).map((item) => item.id)).toEqual([
        'qwen-image-3.5',
        'happywan',
        'wan3.0-video',
      ]);
      for (const entry of all) {
        expect(queryCapabilities(entry.id, {})).toEqual([entry]);
        expect(entry.modes.length).toBeGreaterThan(0);
        expect(entry.flags.includes('--image')).toBe(entry.modes.includes('image-edit'));
        expect(entry.flags.includes('--first-frame')).toBe(entry.modes.includes('image-to-video'));
      }
    } finally {
      fetch.mockRestore();
    }
  });

  it('lists the supported Qwen Image presets for both generation and editing', async () => {
    const { stdout } = await run('--output', 'image', '--format', 'json');
    const models = JSON.parse(stdout).models;
    expect(models.map((model: { id: string }) => model.id)).toEqual([
      'qwen-image-3.5',
      'qwen-image-3.0-pro',
      'qwen-image-3.0',
      'qwen-image-2.1-pro',
      'qwen-image-2.1-turbo',
      'qwen-image-2.0-pro',
      'qwen-image-2.0',
    ]);
    for (const model of models) {
      expect(model).toMatchObject({
        output: 'image',
        modes: ['text-to-image', 'image-edit'],
        size_presets: ['1K', '2K'],
        edit_size_presets: ['1K', '2K'],
        max_images: 6,
      });
    }
    expect(models[0]).toMatchObject({
      default_for: ['text-to-image', 'image-edit'],
      flags: ['--size', '--image', '--n'],
      min_pixels: 512 ** 2,
      max_aspect_ratio: 8,
      token_plan_inline_image: { max_mb: 10, measured_as: 'file' },
    });
    expect(models[1].default_for).toEqual([]);
  });

  it('shows Qwen size presets and model-specific Token Plan support', async () => {
    const text = (await run('--model', 'qwen-image-3.0-pro', '--format', 'text')).stdout;
    expect(text).toMatch(/文生图预设.*1K.*2K/);
    expect(text).toMatch(/图片编辑预设.*1K.*2K/);
    expect(text).not.toContain('4K');
    expect(text).toContain('--image');
    expect(text).toMatch(/Token Plan.*10 MB.*JPEG/);
    expect(queryCapabilities('qwen-image-2.1-turbo', {})[0].token_plan_inline_image).toBeNull();
  });

  it('filters by output and supports a positional model or --model', async () => {
    const table = await run('--output', 'video', '--format', 'text');
    expect(table.stdout).toContain('happywan-prime');
    expect(table.stdout).not.toContain('happyhorse');
    const models = queryCapabilities(undefined, { output: 'video' });
    expect(models.map((m) => m.id)).toEqual([
      'happywan',
      'happywan-prime',
      'wan3.0-video',
      'wan3.0-video-prime',
    ]);
    for (const model of models) {
      expect(model.flags.includes('--ref-file')).toBe(model.id.startsWith('wan3.'));
      expect(model.flags).toEqual(
        expect.arrayContaining([
          '--mode',
          '--first-frame',
          '--last-frame',
          '--ref-image',
          '--ref-video',
          '--ref-audio',
        ]),
      );
    }
    expect(table.stdout).not.toContain('qwen-image');
    const result = await run('--model', 'happywan', '--format', 'json');
    expect(JSON.parse(result.stdout).models[0]).toMatchObject({
      modes: expect.arrayContaining([
        'text-to-video',
        'image-to-video',
        'last-frame',
        'first-last-frame',
        'reference-to-video',
        'video-edit',
        'video-extend',
      ]),
      reference_limits: expect.objectContaining({
        max_images: 50,
        max_total: 70,
        video_seconds: 45,
      }),
      duration_seconds: { min: 2, max: 45, auto: true },
      resolutions: ['480P', '720P', '1080P'],
      flags: expect.arrayContaining(['--resolution', '--duration', '--first-frame']),
      token_plan_inline_image: {
        max_mb: 30,
        measured_as: 'file',
        formats: expect.arrayContaining(['png', 'heic', 'gif']),
      },
    });
    const detail = await run('happywan', '--format', 'text');
    expect(detail.stdout).toContain('-1 自动');
    expect(detail.stdout).toContain('--resolution');
    expect(detail.stdout).toContain('--ref-video');
    expect(detail.stdout).toContain('--first-frame');
    expect(detail.stdout).not.toContain('--image');
    const wanDetail = await run('wan3.0-video-prime', '--format', 'text');
    expect(wanDetail.stdout).toMatch(/--last-frame.*需配合 --first-frame/);
    expect(wanDetail.stdout).not.toContain('--image');
    const wan = queryCapabilities('wan3.0-video', {})[0];
    expect(wan).toMatchObject({
      default_for: ['document-to-video'],
      reference_limits: expect.objectContaining({
        max_images: 10,
        max_total: 20,
        document_or_link: true,
      }),
    });
    expect(() => queryCapabilities('happyhorse-1.1-i2v', {})).toThrow();
  });

  it('reports the supported video controls and ranges for each model in JSON', async () => {
    const { stdout } = await run('--output', 'video', '--format', 'json');
    const ratios = ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
    for (const model of JSON.parse(stdout).models) {
      const wan = model.id.startsWith('wan3.');
      const supports4K = model.id === 'happywan-prime';
      expect(model.flags).toEqual(
        expect.arrayContaining([
          '--ratio',
          '--audio',
          '--no-audio',
          '--watermark',
          '--no-watermark',
        ]),
      );
      for (const flag of ['--prompt-extend', '--no-prompt-extend'])
        expect(model.flags.includes(flag)).toBe(wan);
      for (const flag of ['--dynamic-range', '--output-format', '--save-last-frame'])
        expect(model.flags.includes(flag)).toBe(!wan);
      expect(model.ratios).toEqual(supports4K ? [...ratios, 'UHD', 'DCI'] : ratios);
      expect(model.prompt_extend).toBe(wan);
      expect(model.switch_defaults).toEqual({
        audio: true,
        watermark: false,
        ...(wan ? { prompt_extend: true } : {}),
      });
      expect(model.output_formats).toEqual(wan ? [] : ['mp4', 'mov']);
      expect(model.dynamic_ranges).toEqual(wan ? [] : supports4K ? ['sdr', 'hdr'] : ['sdr']);
      expect(model.constraints.join(' ').includes('4K')).toBe(supports4K);
    }
  });

  it('shows JPEG last-frame output only on the two HappyWan models', async () => {
    for (const id of ['happywan', 'happywan-prime']) {
      const { stdout } = await run(id, '--format', 'text');
      expect(stdout).toMatch(/--save-last-frame <path>.*尾帧.*JPEG.*--out/);
      expect(stdout).toContain('--last-frame');
    }
    for (const id of ['wan3.0-video', 'wan3.0-video-prime']) {
      const { stdout } = await run(id, '--format', 'text');
      expect(stdout).not.toContain('--save-last-frame');
      expect(stdout).toContain('--last-frame');
    }
  });

  it('shows 4K restrictions only for HappyWan Prime and explains the audio and watermark switches', async () => {
    const prime = (await run('happywan-prime', '--format', 'text')).stdout;
    expect(prime).toMatch(/--audio .*--no-audio.*默认生成音频/);
    expect(prime).toMatch(/--watermark .*--no-watermark.*默认不加水印/);
    expect(prime).toMatch(/--ratio .*UHD.*DCI/);
    expect(prime).toMatch(/UHD.*DCI.*4K.*首帧.*尾帧/);
    expect(prime).toMatch(/--dynamic-range .*sdr.*hdr/);
    expect(prime).toMatch(/--dynamic-range hdr.*4K/);
    expect(prime).toMatch(/--output-format .*mp4.*mov/);
    expect(prime).toMatch(/4K.*不支持.*mov/);
    expect(prime).not.toContain('--prompt-extend');
    const standard = (await run('happywan', '--format', 'text')).stdout;
    expect(standard).toMatch(/--dynamic-range .*sdr/);
    expect(standard).not.toMatch(/4K|hdr|UHD|DCI/);
  });

  it('explains the Wan ratios and required prompt extension for documents and links', async () => {
    const text = (await run('wan3.0-video', '--format', 'text')).stdout;
    expect(text).toMatch(/--ratio .*adaptive.*16:9.*9:16/);
    expect(text).toMatch(/--prompt-extend .*--no-prompt-extend.*默认开启提示词扩写/);
    expect(text).toMatch(/文档或网页.*必须开启.*不能使用 --no-prompt-extend/);
    expect(text).not.toMatch(/--dynamic-range|--output-format|4K/);
  });

  it('keeps exact snapshot support separate from unknown IDs', () => {
    expect(queryCapabilities('qwen-image-2.0-pro-2026-06-22', {})[0].modes).toContain('image-edit');
    expect(() => queryCapabilities('qwen-image-2.0-pro-2099-01-01', {})).toThrow();
  });

  it.each([
    [['test-unknown'], 'MODEL_NOT_FOUND', 7],
    [['wan2.7-image-pro'], 'MODEL_NOT_FOUND', 7],
    [['--model', 'z-image-turbo'], 'MODEL_NOT_FOUND', 7],
    [['--output', 'audio'], 'INVALID_ARGUMENT', 4],
    [['--output', 'image', 'happywan'], 'INVALID_ARGUMENT', 4],
    [['happywan', '--model', 'qwen-image-3.0'], 'INVALID_ARGUMENT', 4],
  ] as const)('reports %j on stderr', async (args, code, exit) => {
    const result = await run(...args, '--format', 'json');
    expect(result.stdout).toBe('');
    expect(result.exitCode).toBe(exit);
    expect(JSON.parse(result.stderr).error.code).toBe(code);
  });
});
