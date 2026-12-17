import { describe, expect, it } from 'vitest';
import { finalizeSpeechWav } from '../../src/services/tts-wav.js';

// PCM mono, 24 kHz, 16 bits, with the streaming sizes returned by Qwen TTS.
function sample(): Buffer {
  return Buffer.from(
    '52494646bfffff7f57415645666d74201000000001000100c05d000080bb0000' +
      '02001000646174619bffff7fffff000001000200',
    'hex',
  );
}

describe('finalizeSpeechWav', () => {
  it('sets both lengths from the actual file and preserves the waveform', () => {
    const source = sample();
    const wav = Buffer.from(finalizeSpeechWav(source));
    expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    expect(wav.subarray(44)).toEqual(source.subarray(44));
    expect(source).toEqual(sample());
    expect(finalizeSpeechWav(wav)).toBe(wav);
  });

  it('leaves other files and partial samples untouched', () => {
    const other = sample();
    other.write('LIST', 36);
    const incomplete = sample().subarray(0, 49);
    const truncated = sample();
    truncated.writeUInt32LE(200, 40);
    for (const bytes of [other, incomplete, truncated, Buffer.from('ID3'), Buffer.alloc(120)]) {
      expect(finalizeSpeechWav(bytes)).toBe(bytes);
    }
  });
});
