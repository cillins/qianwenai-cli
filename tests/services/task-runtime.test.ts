import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskService } from '../../src/services/task-runtime.js';

describe('task get — HappyShrimp downloads', () => {
  const audio_url = 'https://media.example/first?sig=secret';
  const raw_audio_url = 'https://media.example/second?sig=secret';
  const options = { apiKey: 'test-key', endpoint: 'https://test.example' };
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qianwen-music-task-'));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { force: true, recursive: true });
  });

  function mockQuery(output = { audio_url, raw_audio_url }) {
    const network = vi.fn().mockResolvedValueOnce(
      Response.json({
        output: { task_status: 'SUCCEEDED', title: '雨', ...output },
      }),
    );
    vi.stubGlobal('fetch', network);
    return network;
  }

  it.each([
    ['song.wav', raw_audio_url, 'WAV'],
    ['song.mp3', audio_url, 'MP3'],
  ])('downloads only the requested encoding for %s', async (name, url, bytes) => {
    const network = mockQuery().mockResolvedValueOnce(new Response(bytes));
    const path = join(dir, name);
    const result = await createTaskService(options).get('m1', path);
    expect(network).toHaveBeenCalledTimes(2);
    expect(network).toHaveBeenNthCalledWith(2, url);
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    expect(result.data).toMatchObject({
      type: 'music',
      audio_url,
      raw_audio_url,
      path,
      title: '雨',
    });
  });

  it('defaults to a single MP3 when a directory has a misleading suffix', async () => {
    const network = mockQuery().mockResolvedValueOnce(new Response('MP3'));
    const album = join(dir, 'album.wav');
    mkdirSync(album);
    const result = await createTaskService(options).get('m2', album);
    expect(network).toHaveBeenNthCalledWith(2, audio_url);
    expect(readdirSync(album)).toEqual(['music-m2.mp3']);
    expect(result.data.path).toBe(join(album, 'music-m2.mp3'));
  });

  it('does not substitute MP3 if the WAV URL is unavailable', async () => {
    const network = mockQuery({ audio_url, raw_audio_url: 'file:///a.wav' });
    await expect(createTaskService(options).get('m3', join(dir, 'song.wav'))).rejects.toMatchObject(
      { code: 'MUSIC_AUDIO_UNAVAILABLE' },
    );
    expect(network).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('offers a retry using the same task ID without leaking expired signed links', async () => {
    mockQuery().mockResolvedValueOnce(new Response('', { status: 403 }));
    await expect(createTaskService(options).get('m4', join(dir, 'song.wav'))).rejects.toMatchObject(
      {
        code: 'MUSIC_DOWNLOAD_FAILED',
        message: expect.not.stringContaining('secret'),
        hint: expect.stringContaining('task get m4 --out song.wav'),
      },
    );
  });
});
