/**
 * Train the tone classifier (dev tooling, not shipped): reads the clips of scripts/make-tone-clips.ts,
 * takes each syllable's contour exactly as the scorers do (resample, peak-normalise, YIN, semitones from
 * the clip's median; pairs cut at the energy valley), adds voice-shifted and noisy copies, reports
 * held-out accuracy (by syllable: no held-out syllable is trained on) against the textbook-shape
 * classifier, then fits on everything and writes src/dsp/tone-model.ts.
 *
 * usage: npx tsx scripts/train-tones.ts <clips-dir> [--write]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { addNoise, shiftVoice } from '../src/eval/degrade';
import { readWav } from '../src/node/wav';
import { frameCount, gridFor } from '../src/dsp/frames';
import { normalise, resample } from '../src/dsp/resample';
import { boundaryCost, segment } from '../src/dsp/segment';
import { classifyTone, contour, semitoneTrack } from '../src/dsp/tone';
import { fitPairModel, fitToneModel, pairFeatures, toneProbs, type ToneModel } from '../src/dsp/tone-learned';
import { contourDistance } from '../src/dsp/tone';
import { auc } from '../src/eval/metrics';
import { seededRandom } from '../src/eval/degrade';
import { activity } from '../src/dsp/vad';
import { pitchTrack } from '../src/dsp/yin';
import type { Audio } from '../src/types';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { write: { type: 'boolean', default: false } } });
const dir = positionals[0];
if (!dir) throw new Error('usage: train-tones.ts <clips-dir> [--write]');
const { clips } = JSON.parse(readFileSync(join(dir, 'clips.json'), 'utf8')) as { clips: Array<{ file: string; voice: string; rate: string; bases: string[]; tones: number[] }> };

const SR = 16000;
function syllableContours(audio: Audio, n: number): Array<number[] | null> {
  const x = normalise(resample(audio, SR).samples);
  const grid = gridFor(SR);
  const act = activity(x, grid);
  if (act.end < act.start) return new Array(n).fill(null);
  const st = semitoneTrack(pitchTrack(x, SR, grid.hop, frameCount(x.length, grid)));
  const len = act.end - act.start + 1;
  const edges = n === 1 ? [0, len] : segment(boundaryCost(act.rms.subarray(act.start, act.end + 1), Array.from({ length: len }, () => new Float64Array(1)), { change: 0 }), n, { lengthPrior: 1.5 });
  return Array.from({ length: n }, (_, u) => contour(st, act.start + edges[u]!, act.start + edges[u + 1]!));
}

type Row = { c: number[]; tone: number; base: string; voice: string };
const rows: Row[] = [];
let k = 0;
for (const clip of clips) {
  const audio = readWav(join(dir, clip.file));
  for (const variant of [audio, shiftVoice(audio, 0.9), shiftVoice(audio, 1.1), addNoise(audio, 15, k + 1)]) {
    syllableContours(variant, clip.tones.length).forEach((c, u) => c && rows.push({ c, tone: clip.tones[u]!, base: clip.bases[u]!, voice: clip.voice }));
  }
  if (++k % 200 === 0) console.error(`  ${k}/${clips.length} clips, ${rows.length} syllables`);
}
const bases = [...new Set(rows.map((r) => r.base))].sort();
const heldOut = new Set(bases.filter((_, i) => i % 4 === 0));
const train = rows.filter((r) => !heldOut.has(r.base));
const test = rows.filter((r) => heldOut.has(r.base));
const argmax = (p: number[]) => p.indexOf(Math.max(...p)) + 1;
const acc = (m: ToneModel, rs: Row[]) => rs.filter((r) => argmax(toneProbs(r.c, m)) === r.tone).length / rs.length;
const shapeAcc = (rs: Row[]) => rs.filter((r) => classifyTone(r.c).tone === r.tone).length / rs.length;
const confusion = (m: ToneModel, rs: Row[]) => [1, 2, 3, 4].map((t) => [1, 2, 3, 4].map((h) => rs.filter((r) => r.tone === t && argmax(toneProbs(r.c, m)) === h).length));
console.error(`${rows.length} syllables (${train.length} train, ${test.length} held out by syllable: ${heldOut.size} of ${bases.length})`);
for (const l2 of [1e-4, 1e-3, 1e-2]) {
  const m = fitToneModel(train.map((r) => r.c), train.map((r) => r.tone), { l2 });
  console.log(`l2=${l2}: held-out accuracy ${(acc(m, test) * 100).toFixed(1)}% (train ${(acc(m, train) * 100).toFixed(1)}%)`);
}
console.log(`textbook shapes (classifyTone): held-out accuracy ${(shapeAcc(test) * 100).toFixed(1)}%`);
const chosen = fitToneModel(train.map((r) => r.c), train.map((r) => r.tone), { l2: 1e-3 });
console.log('held-out confusion (rows: true tone 1-4, columns: heard 1-4):', JSON.stringify(confusion(chosen, test)));
// Pairs like an attempt and its reference: the same syllable, by the other voice where possible; same tone
// (positive) or another tone (a tone near miss).
function pairsOf(rs: Row[], seed: number) {
  const rnd = seededRandom(seed);
  const byBase = new Map<string, Row[]>();
  for (const r of rs) byBase.set(r.base, [...(byBase.get(r.base) ?? []), r]);
  const out: Array<{ a: Row; b: Row; same: boolean }> = [];
  for (const a of rs) {
    const pool = byBase.get(a.base)!;
    for (const same of [true, false]) {
      const cands = pool.filter((b) => b !== a && (b.tone === a.tone) === same);
      const other = cands.filter((b) => b.voice !== a.voice);
      const pick = (other.length ? other : cands)[Math.floor(rnd() * (other.length || cands.length))];
      if (pick) out.push({ a, b: pick, same });
    }
  }
  return out;
}
const sub = (rs: Row[], every: number) => rs.filter((_, i) => i % every === 0);
const trPairs = pairsOf(sub(train, 3), 1);
const tePairs = pairsOf(sub(test, 2), 2);
const pairAuc = (score: (p: { a: Row; b: Row }) => number, ps: typeof tePairs) => auc(ps.filter((p) => p.same).map(score), ps.filter((p) => !p.same).map(score));
const pairModel = fitPairModel(trPairs.map((p) => pairFeatures(p.a.c, p.b.c, chosen)), trPairs.map((p) => p.same));
const withPair = { ...chosen, pair: pairModel };
const { sameToneProb } = await import('../src/dsp/tone-learned');
console.log(`pairs (same syllable, same vs other tone), held out: learned comparison AUC ${pairAuc((p) => sameToneProb(p.a.c, p.b.c, withPair)!, tePairs).toFixed(3)}, contour distance AUC ${pairAuc((p) => -contourDistance(p.a.c, p.b.c), tePairs).toFixed(3)}, classifier overlap AUC ${pairAuc((p) => pairFeatures(p.a.c, p.b.c, chosen).at(-1)!, tePairs).toFixed(3)} (${trPairs.length} train pairs, ${tePairs.length} held out)`);
if (values.write) {
  const all = fitToneModel(rows.map((r) => r.c), rows.map((r) => r.tone), { l2: 1e-3 });
  const allPairs = pairsOf(sub(rows, 3), 3);
  const pairAll = fitPairModel(allPairs.map((p) => pairFeatures(p.a.c, p.b.c, all)), allPairs.map((p) => p.same));
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  const model: ToneModel = { mean: all.mean.map(r4), sd: all.sd.map(r4), weights: all.weights.map((w) => w.map(r4)), pair: { mean: pairAll.mean.map(r4), sd: pairAll.sd.map(r4), weights: pairAll.weights.map(r4) }, trainedOn: `${rows.length} syllables from the macOS Mandarin voices (scripts/make-tone-clips.ts: ${bases.length} syllables x 4 tones, alone and in pairs, 3 rates, clean / voice-shifted / noisy); none of the evaluation words' syllables` };
  writeFileSync(new URL('../src/dsp/tone-model.ts', import.meta.url), `/** Generated by scripts/train-tones.ts: do not edit by hand. */\nimport type { ToneModel } from './tone-learned';\n\nexport const TONE_MODEL: ToneModel = ${JSON.stringify(model)};\n`);
  console.error('wrote src/dsp/tone-model.ts');
}
