import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prepareMusicReferences } from '../../src/services/music-references.js';

const url = 'https://media.example.com/download?signature=private';
const min = 320 * 1024;

function sample(signature: string) {
  const bytes = Buffer.alloc(min);
  bytes.write(signature, 'latin1');
  return bytes;
}

describe('HappyShrimp reference audio', () => {
  it('keeps order, native fields and signed URLs, including extensionless links', async () => {
    const clip = {
      url,
      tags: ['人声', '歌曲小样', '🎵'.repeat(10)],
      start_ms: 0,
      end_ms: 10000,
    };
    const refs = [{ url: 'http://example.com/a.mp3' }, clip, { url: 'https://example.com/a.wav' }];
    expect(
      await prepareMusicReferences([refs[0].url, JSON.stringify(clip), refs[2].url], 'cli'),
    ).toEqual(refs);
    expect(await prepareMusicReferences(refs, 'request')).toEqual(refs);
  });

  it.each(
    [
      null,
      [],
      [url],
      [{ url }, { url }, { url }, { url }],
      [null],
      [{}],
      [{ url: 1 }],
      [{ url: ' ' }],
      [{ url, tags: 'a' }],
      [{ url, tags: [1] }],
      [{ url, tags: [' '] }],
      [{ url, tags: ['a', 'b', 'c', 'd'] }],
      [{ url, tags: ['歌'.repeat(11)] }],
      [{ url, start_ms: 0 }],
      [{ url, end_ms: 1 }],
      [{ url, start_ms: -1, end_ms: 1 }],
      [{ url, start_ms: 2, end_ms: 2 }],
      [{ url, start_ms: 2, end_ms: 1 }],
      [{ url, start_ms: 1.5, end_ms: 2 }],
      [{ url, start_ms: '1', end_ms: 2 }],
      [{ url, start_ms: 0, end_ms: Number.MAX_SAFE_INTEGER + 1 }],
    ].map((refs) => ({ refs })),
  )('rejects invalid request references (#%#)', async ({ refs }) => {
    await expect(prepareMusicReferences(refs, 'request')).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
  });

  it.each([
    'ftp://example.com/a.mp3',
    'https://private:secret@example.com/a.wav',
    'https:///a.mp3',
    'https://example.com/demo.m4a?signature=private',
    'file:///private.wav',
    '//private/f.wav',
    'data:audio/mpeg;base64,SUQz',
    'data:audio/mp4;base64,AAAA',
    'data:audio/wav;base64,AB<?',
    'data:audio/wav;base64,AAA',
    'SUQz',
    'demo.m4a',
    '{"url":"private',
  ])('rejects invalid inputs without echoing private values (#%#)', async (input) => {
    const result = prepareMusicReferences([input], 'cli');
    await expect(result).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(result).rejects.not.toThrow(/private|secret/);
  });

  it('accepts complete MP3 and WAV data URIs but rejects a mismatched payload', async () => {
    const mp3 = sample('\xff\xfb').toString('base64');
    const wav = sample('RIFF....WAVE').toString('base64');
    const refs = [
      { url: `data:audio/mpeg;base64,${mp3}` },
      { url: `data:audio/wav;base64,${wav}` },
    ];
    expect(await prepareMusicReferences(refs, 'request')).toEqual(refs);
    await expect(prepareMusicReferences([`data:audio/wav;base64,${mp3}`], 'cli')).rejects.toThrow(
      /格式/,
    );
  });

  describe('local files', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'music-refs-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('inlines local MP3 and WAV in order, only via explicit flags', async () => {
      const mp3 = join(dir, 'demo.MP3');
      const wav = join(dir, '小样 1.wav');
      const rawMp3 = sample('ID3');
      const rawWav = sample('RIFF....WAVE');
      writeFileSync(mp3, rawMp3);
      writeFileSync(wav, rawWav);
      const clip = { url: wav, tags: ['人声'], start_ms: 100, end_ms: 12345 };
      const result = await prepareMusicReferences([mp3, url, JSON.stringify(clip)], 'cli');
      expect(result).toEqual([
        { url: 'data:audio/mpeg;base64,' + rawMp3.toString('base64') },
        { url },
        { ...clip, url: 'data:audio/wav;base64,' + rawWav.toString('base64') },
      ]);
      await expect(prepareMusicReferences([clip], 'request')).rejects.toThrow(/--ref-audio/);
    });

    it('rejects missing, disguised, undersized and oversized files', async () => {
      const path = join(dir, 'private.wav');
      await expect(prepareMusicReferences([path], 'cli')).rejects.toThrow(/读取/);
      writeFileSync(path, sample('not audio'));
      await expect(prepareMusicReferences([path], 'cli')).rejects.toThrow(/格式/);
      writeFileSync(path, sample('RIFF....WAVE'));
      for (const size of [min - 1, 25 * 1024 * 1024 + 1]) {
        truncateSync(path, size);
        await expect(prepareMusicReferences([path], 'cli')).rejects.toThrow(/320 KiB/);
      }
    });
  });
});
