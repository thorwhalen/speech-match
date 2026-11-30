/** Test helper: read a 16-bit PCM wav into `Audio`. */
import { readFileSync } from 'node:fs';
import type { Audio } from '../src/types';

export function readWav(path: string): Audio {
  const b = readFileSync(path);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 12;
  let rate = 16000;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = dv.getUint32(p + 4, true);
    if (id === 'fmt ') rate = dv.getUint32(p + 12, true);
    else if (id === 'data') {
      const n = Math.floor(Math.min(size, b.length - p - 8) / 2);
      return { samples: Float32Array.from({ length: n }, (_, i) => dv.getInt16(p + 8 + 2 * i, true) / 32768), sampleRate: rate };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}
