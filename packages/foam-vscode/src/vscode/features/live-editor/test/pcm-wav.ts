/** Generates a tiny PCM fixture without checking in a media binary. */
export function pcmWav(): Buffer {
  const wav = Buffer.alloc(48);
  wav.write('RIFF');
  wav.writeUInt32LE(40, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(4, 40);
  wav.writeInt16LE(931, 46);
  return wav;
}
