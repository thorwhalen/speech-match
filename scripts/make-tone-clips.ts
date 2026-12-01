/**
 * Tone training clips from the macOS Mandarin voices (dev tooling, not shipped): every character of
 * scripts/tone-chars.json alone, and seeded random pairs of them (so contours come with a neighbour,
 * as in real words), each voice at each speaking rate. Labels are the written tones, with 3-3 sandhi
 * applied to pairs. Regenerable, never committed.
 *
 * usage: npx tsx scripts/make-tone-clips.ts <out-dir> [--pairs 160]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { seededRandom } from '../src/eval/degrade';
import { seedOf } from '../src/node/tts';

const VOICES = ['Tingting', 'Meijia'];
const RATES: Record<string, string[]> = { normal: [], slow: ['-r', '120'], fast: ['-r', '230'] };

const { values, positionals } = parseArgs({ allowPositionals: true, options: { pairs: { type: 'string', default: '160' } } });
const out = positionals[0];
if (!out) throw new Error('usage: make-tone-clips.ts <out-dir> [--pairs N]');
const { chars } = JSON.parse(readFileSync(new URL('./tone-chars.json', import.meta.url), 'utf8')) as { chars: Record<string, Record<string, string>> };
const items: Array<{ base: string; tone: number; ch: string }> = Object.entries(chars).flatMap(([base, t]) => Object.entries(t).map(([tone, ch]) => ({ base, tone: Number(tone), ch })));
const rnd = seededRandom(20261201);
const words: Array<{ id: string; text: string; bases: string[]; tones: number[] }> = items.map((it, i) => ({ id: `s${i}`, text: it.ch, bases: [it.base], tones: [it.tone] }));
for (let i = 0; i < Number(values.pairs); i++) {
  const a = items[Math.floor(rnd() * items.length)]!;
  const b = items[Math.floor(rnd() * items.length)]!;
  const tones = [a.tone === 3 && b.tone === 3 ? 2 : a.tone, b.tone];
  words.push({ id: `p${i}`, text: a.ch + b.ch, bases: [a.base, b.base], tones });
}
mkdirSync(out, { recursive: true });
const clips: Array<{ file: string; voice: string; rate: string; word: string; bases: string[]; tones: number[] }> = [];
let n = 0;
for (const voice of VOICES) {
  for (const [rate, args] of Object.entries(RATES)) {
    const dir = join(out, `${voice.toLowerCase()}-${rate}`);
    mkdirSync(dir, { recursive: true });
    for (const w of words) {
      // Named by what is said (not by index), so a regenerated character list never reuses old audio under new labels.
      const file = join(dir, `${w.id}-${seedOf(w.text).toString(16)}.wav`);
      if (!existsSync(file)) execFileSync('say', ['-v', voice, ...args, '--file-format=WAVE', '--data-format=LEI16@16000', '-o', file, w.text]);
      clips.push({ file: file.slice(out.length + 1), voice, rate, word: w.id, bases: w.bases, tones: w.tones });
      if (++n % 200 === 0) console.error(`  ${n} clips`);
    }
  }
}
writeFileSync(join(out, 'clips.json'), JSON.stringify({ created: new Date().toISOString().slice(0, 10), source: 'scripts/make-tone-clips.ts', clips }, null, 1));
console.error(`${clips.length} clips in ${out}`);
