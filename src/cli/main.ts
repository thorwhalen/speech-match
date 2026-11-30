#!/usr/bin/env node
/** CLI: `speech-match <attempt.wav> <reference.wav> [--text hao3 --lang zh --tolerance 0.5 --against other.wav ...]` (16-bit PCM wav only). */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { score } from '../score';
import type { Audio } from '../types';

function readWav(path: string): Audio {
  const b = readFileSync(path);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.toString('ascii', 0, 4) !== 'RIFF') throw new Error(`${path}: not a wav`);
  let p = 12;
  let rate = 16000;
  let ch = 1;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4);
    const size = dv.getUint32(p + 4, true);
    if (id === 'fmt ') {
      if (dv.getUint16(p + 8, true) !== 1 || dv.getUint16(p + 22, true) !== 16) throw new Error(`${path}: only 16-bit PCM wav`);
      ch = dv.getUint16(p + 10, true);
      rate = dv.getUint32(p + 12, true);
    } else if (id === 'data') {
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

const { values, positionals } = parseArgs({ allowPositionals: true, options: { text: { type: 'string' }, lang: { type: 'string' }, tolerance: { type: 'string' }, against: { type: 'string', multiple: true } } });
const [attempt, reference] = positionals;
if (!attempt || !reference) {
  console.error('usage: speech-match <attempt.wav> <reference.wav> [--text T] [--lang zh|ja] [--tolerance 0..1] [--against other.wav ...]');
  process.exit(2);
}
const result = await score(readWav(attempt), { text: values.text, lang: values.lang, reference: readWav(reference), competitors: (values.against ?? []).map(readWav) }, values.tolerance ? { tolerance: Number(values.tolerance) } : {});
console.log(JSON.stringify(result, null, 2));
