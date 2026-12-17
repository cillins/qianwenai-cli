/**
 * Qwen TTS can leave streaming length placeholders in a complete PCM download.
 * Only finalize this specific 44-byte header. Other audio formats, normal WAV
 * files, extra chunks and incomplete sample frames must pass through untouched.
 */
export function finalizeSpeechWav(bytes: Uint8Array): Uint8Array {
  const dataSize = bytes.byteLength - 44;
  if (dataSize <= 0 || dataSize >= 0x7fffff9b) return bytes;
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, 44);
  if (
    header.toString('latin1', 0, 4) !== 'RIFF' ||
    header.readUInt32LE(4) !== 0x7fffffbf ||
    header.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
    header.readUInt32LE(16) !== 16 ||
    header.readUInt16LE(20) !== 1 ||
    header.toString('latin1', 36, 40) !== 'data' ||
    header.readUInt32LE(40) !== 0x7fffff9b
  ) {
    return bytes;
  }
  const blockAlign = header.readUInt16LE(32);
  if (blockAlign === 0 || dataSize % blockAlign !== 0) return bytes;

  const result = Buffer.from(bytes);
  result.writeUInt32LE(bytes.byteLength - 8, 4);
  result.writeUInt32LE(dataSize, 40);
  return result;
}
