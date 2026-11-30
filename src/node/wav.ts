/** WAV files in Node: read 16-bit PCM (any channel count, mixed to mono) and write mono 16-bit PCM. */
import { readFileSync, writeFileSync } from 'node:fs';
import type { Audio } from '../types';

export function readWav(path: string): Audio {
  const b = readFileSync(path);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${path}: not a WAV file`);
  let p = 12;
  let rate = 0;
  let ch = 1;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = dv.getUint32(p + 4, true);
    if (id === 'fmt ') {
      const format = dv.getUint16(p + 8, true);
      // WAVE_FORMAT_EXTENSIBLE carries the real format in the first two bytes of its sub-format GUID.
      const pcm = format === 1 || (format === 0xfffe && size >= 40 && dv.getUint16(p + 32, true) === 1);
      const bits = dv.getUint16(p + 22, true);
      if (!pcm || bits !== 16) throw new Error(`${path}: ${pcm ? `${bits}-bit` : `format 0x${format.toString(16)}`} WAV; only 16-bit integer PCM is read (convert with: ffmpeg -i in -ac 1 -c:a pcm_s16le out.wav)`);
      ch = dv.getUint16(p + 10, true);
      rate = dv.getUint32(p + 12, true);
    } else if (id === 'data') {
      if (!rate) throw new Error(`${path}: data before fmt chunk`);
      const n = Math.floor(Math.min(size, b.length - p - 8) / 2 / ch);
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        let v = 0;
        for (let c = 0; c < ch; c++) v += dv.getInt16(p + 8 + 2 * (i * ch + c), true) / 32768;
        s[i] = v / ch;
      }
      return { samples: s, sampleRate: rate };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error(`${path}: no data chunk`);
}

export function writeWav(path: string, { samples, sampleRate }: Audio): void {
  const n = samples.length;
  const b = Buffer.alloc(44 + 2 * n);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + 2 * n, 4);
  b.write('WAVEfmt ', 8, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22); // mono
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(2 * n, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32767))), 44 + 2 * i);
  writeFileSync(path, b);
}
