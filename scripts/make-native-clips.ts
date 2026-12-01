/**
 * Native renditions for the accent statistics (dev tooling, not shipped): the macOS Japanese voice
 * saying seeded random two- and three-mora kana sequences built from the kana the phone table knows
 * (no hand-written list), at three speaking rates. Mandarin uses the tone clips (make-tone-clips.ts).
 * Regenerable, never committed.
 *
 * usage: npx tsx scripts/make-native-clips.ts <out-dir> [--words 240]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { seededRandom } from '../src/eval/degrade';
import { seedOf } from '../src/node/tts';
import { japanesePhones } from '../src/model/phones';

const GEMINABLE = new Set(['k', 's', 'sh', 't', 'ch', 'ts', 'p', 'ky', 'py']);
const RATES: Record<string, string[]> = { normal: [], slow: ['-r', '120'], fast: ['-r', '230'] };
const { values, positionals } = parseArgs({ allowPositionals: true, options: { words: { type: 'string', default: '240' } } });
const out = positionals[0];
if (!out) throw new Error('usage: make-native-clips.ts <out-dir> [--words N]');
// Plain hiragana morae the phone table can spell (the small kana and ゔ-forms are left out).
const kana: string[] = [];
for (let c = 0x3041; c <= 0x3093; c++) {
  const ch = String.fromCodePoint(c);
  if ('ぁぃぅぇぉっゃゅょゎゐゑをん'.includes(ch)) continue;
  if (japanesePhones([ch])[0]) kana.push(ch);
}
const rnd = seededRandom(20261202);
const words = Array.from({ length: Number(values.words) }, (_, i) => {
  const n = 2 + (i % 2);
  let w = '';
  for (let k = 0; k < n; k++) w += kana[Math.floor(rnd() * kana.length)];
  // Now and then a length mora, so ン ッ ー get native statistics too.
  const extra = rnd();
  if (extra < 0.15) w += 'ん';
  // ッ only before a mora that starts with a voiceless obstruent, where Japanese geminates.
  else if (extra < 0.25 && GEMINABLE.has(japanesePhones([w.slice(1, 2)])[0]![0]!.alts[0]!)) w = w.slice(0, 1) + 'っ' + w.slice(1);
  else if (extra < 0.35) w = w.slice(0, 1) + 'ー' + w.slice(1);
  return { id: `w${i}`, text: w };
});
const clips: Array<{ file: string; voice: string; rate: string; lang: string; text: string }> = [];
for (const [rate, args] of Object.entries(RATES)) {
  const dir = join(out, 'ja', `kyoko-${rate}`);
  mkdirSync(dir, { recursive: true });
  for (const w of words) {
    // Named by what is said, so a changed word list never reuses old audio under new labels.
    const file = join(dir, `${w.id}-${seedOf(w.text).toString(16)}.wav`);
    if (!existsSync(file)) execFileSync('say', ['-v', 'Kyoko', ...args, '--file-format=WAVE', '--data-format=LEI16@16000', '-o', file, w.text]);
    clips.push({ file: file.slice(out.length + 1), voice: 'Kyoko', rate, lang: 'ja', text: w.text });
  }
}
writeFileSync(join(out, 'ja-clips.json'), JSON.stringify({ source: 'scripts/make-native-clips.ts', kana: kana.length, clips }, null, 1));
console.error(`${clips.length} clips from ${kana.length} kana`);
