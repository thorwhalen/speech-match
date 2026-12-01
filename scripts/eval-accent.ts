/**
 * Evaluate accent scoring on an evaluation set (dev tooling, not shipped): the numbers in
 * docs/evaluation.md. For each attempt, its accent against its own word; per group, the right words'
 * mean score and share of phones flagged, and for near misses the mean score, the ROC area right vs
 * near, how often the lowest unit is the wrong one, and how often a phone of the wrong unit is flagged.
 * --own: native statistics from the set's own references, each word left out of its own (shipped
 * statistics where a pool is too small).
 *
 * usage: npx tsx scripts/eval-accent.ts <set-dir> [--own]
 */
import { parseArgs } from 'node:util';
import { auc } from '../src/eval/metrics';
import { buildNativeTable, createAccentScorer } from '../src/model/accent';
import { NATIVE_GOP } from '../src/model/native-gop';
import { JA_HUBERT, ZIPA_SMALL } from '../src/model/specs';
import type { PhoneModel } from '../src/model/types';
import { loadPhoneModelNode, loadSet } from '../src/node';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { own: { type: 'boolean', default: false } } });
const set = positionals[0];
if (!set) throw new Error('usage: eval-accent.ts <set-dir> [--own]');
const { clips } = loadSet(set);
const models: Record<string, PhoneModel> = { ja: await loadPhoneModelNode(JA_HUBERT), zh: await loadPhoneModelNode(ZIPA_SMALL) };
const shipped = createAccentScorer({ models });
const refs = new Map(clips.filter((c) => c.role === 'reference').map((c) => [`${c.lang}/${c.word}`, c]));

const ownScorers = new Map<string, ReturnType<typeof createAccentScorer>>();
async function scorerFor(c: (typeof clips)[number]) {
  if (!values.own) return shipped;
  const key = `${c.lang}/${c.word}`;
  if (!ownScorers.has(key)) {
    const model = models[c.lang]!;
    const name = model.id.split('@')[0]!;
    const others = [...refs.values()].filter((r) => r.lang === c.lang && r.word !== c.word).map((r) => ({ audio: r.audio, target: { text: r.text, lang: r.lang, hanzi: r.hanzi } }));
    ownScorers.set(key, createAccentScorer({ models, native: { [name]: await buildNativeTable(others, model, { base: NATIVE_GOP[name] }) } }));
  }
  return ownScorers.get(key)!;
}

type Row = { lang: string; cond: string; voice: string; correct: boolean; score: number; phones: number; flagged: number; wrong?: number; lowest: number; flaggedInWrong: boolean };
const rows: Row[] = [];
for (const c of clips.filter((x) => x.role === 'attempt')) {
  const w = refs.get(`${c.lang}/${c.word}`)!;
  const r = await (await scorerFor(c))(c.audio, { text: w.text, lang: w.lang, hanzi: w.hanzi });
  if (!r || !Number.isFinite(r.score)) continue;
  const us = r.units.map((u) => (Number.isFinite(u.score) ? u.score : 1));
  rows.push({ lang: c.lang, cond: c.condition, voice: c.speaker.split('-')[0]!, correct: c.correct, score: r.score, phones: r.phones.length, flagged: r.phones.filter((p) => p.deviates).length, wrong: c.wrongUnit, lowest: us.indexOf(Math.min(...us)), flaggedInWrong: r.phones.some((p) => p.deviates && p.unit === c.wrongUnit) });
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const groups: Record<string, (r: Row) => boolean> = { all: () => true, ja: (r) => r.lang === 'ja', zh: (r) => r.lang === 'zh' };
for (const l of ['ja', 'zh']) for (const cond of ['clean', 'voice-down', 'voice-up', 'noise', 'spliced']) groups[`${l}/${cond}`] = (r) => r.lang === l && r.cond === cond;
for (const v of [...new Set(rows.filter((r) => r.lang === 'zh').map((r) => r.voice))]) groups[`zh/voice ${v}`] = (r) => r.lang === 'zh' && r.voice === v && r.cond === 'clean';
console.log('group | right words: mean accent, phones flagged | near misses: mean accent, AUC right vs near, lowest unit = wrong one, a flagged phone in the wrong unit');
for (const [name, f] of Object.entries(groups)) {
  const g = rows.filter(f);
  const pos = g.filter((r) => r.correct);
  if (!pos.length) continue;
  const near = g.filter((r) => !r.correct);
  const multi = near.filter((r) => r.wrong !== undefined);
  const posPart = `${pos.length} right: ${mean(pos.map((r) => r.score)).toFixed(2)}, flagged ${pct(pos.reduce((a, r) => a + r.flagged, 0) / Math.max(1, pos.reduce((a, r) => a + r.phones, 0)))}`;
  const nearPart = near.length ? ` | ${near.length} near: ${mean(near.map((r) => r.score)).toFixed(2)}, AUC ${auc(pos.map((r) => r.score), near.map((r) => r.score)).toFixed(3)}, lowest=wrong ${pct(mean(multi.map((r) => (r.lowest === r.wrong ? 1 : 0))))}, flagged in wrong unit ${pct(mean(multi.map((r) => (r.flaggedInWrong ? 1 : 0))))}` : '';
  console.log(`${name.padEnd(18)} ${posPart}${nearPart}`);
}
