/**
 * Accent: how native-like each phone of an attempt is, beyond right or wrong. Each expected phone gets
 * its goodness of pronunciation (best-path log-probability with that phone, minus with anything or
 * nothing in its place, as the model scorer does per unit), which is then placed among the same
 * phone's goodness in native renditions: its native percentile. A phone below the native range is
 * flagged (`deviates`), and the phones, units and utterance get scores from 0 (unlike any native) to 1
 * (as good as the median native). Mandarin syllables also get a tone entry (`phone: 'tone N'`): the
 * learned tone classifier's log-probability of the expected tone (after sandhi), placed among native
 * renditions the same way. The native statistics ship per model in `native-gop.ts`, measured
 * by scripts/native-gop.ts on synthetic native voices; pass `native` to use your own (e.g. measured on
 * your teacher's recordings).
 */
import { ctcAlign, greedyDecode, type Slot } from './ctc';
import { loadPhoneModel, type LoadOptions } from './onnx';
import { NATIVE_GOP } from './native-gop';
import { clipVoiced, confidenceFloor, mergeFloors, MODEL_DEFAULTS, type Prepared, prepare, toSlots, unitPhones, unitPhonesWhy } from './scorer';
import { JA_HUBERT, ZIPA_SMALL } from './specs';
import type { PhoneModel } from './types';
import { contour } from '../dsp/tone';
import { toneProbs } from '../dsp/tone-learned';
import { parsePinyin, spokenTones, unitsOf } from '../units';
import type { Audio, Target, UnitScore } from '../types';

/** A phone's goodness of pronunciation over native renditions: how many, and its deciles (0%, 10%, ..., 100%). */
export interface NativePhoneStats {
  n: number;
  quantiles: number[];
}
/** Per model name (`ModelSpec.name`): per phone (its token), and `*` pooled over all phones. */
export type NativeTable = Record<string, Record<string, NativePhoneStats>>;

export interface PhoneAccent {
  /** Index of the unit (syllable, mora) the phone belongs to. */
  unit: number;
  /** The expected phone (the model's token), or `tone N` for a Mandarin syllable's tone. */
  phone: string;
  /** What the model heard over the phone's frames. */
  heard: string;
  /** Goodness of pronunciation, nats (0 = what the model hears best; very negative = something else); for a tone, log P(expected tone). */
  gop: number;
  /** Where that sits among native renditions of the phone, 0..1. */
  percentile: number;
  /** 0..1: min(1, 2 x percentile), so the native median and above score 1. */
  score: number;
  /** Below `deviateBelow` of natives. */
  deviates: boolean;
  /** Seconds in the attempt, when aligned. */
  span?: [number, number];
}

export interface AccentResult {
  /** 0..1: the mean phone score. NaN when the attempt could not be scored (`detail.why` says why); 0 when no speech, or nothing like the target, was heard. */
  score: number;
  /** Per unit, as `score()` reports units: its label and kind, its span in the attempt (seconds), its mean phone score, its phones. */
  units: Array<{ label: string; kind: UnitScore['kind']; score: number; span?: [number, number]; phones: PhoneAccent[] }>;
  phones: PhoneAccent[];
  detail: Record<string, unknown>;
}

type ModelSource = PhoneModel | (() => Promise<PhoneModel>);

export interface AccentOptions {
  /** Phone model per language (`*` for any other). Default: Japanese HuBERT for `ja`, ZIPA for `zh`. */
  models?: Record<string, ModelSource>;
  load?: LoadOptions;
  /** Native statistics per model, keyed by `ModelSpec.name` (the model's id before `@`); a model missing here, or a phone with neither its own nor pooled statistics in it, uses the shipped `NATIVE_GOP`. */
  native?: NativeTable;
  /** A phone below this native percentile is flagged as deviating. Default 0.05. */
  deviateBelow?: number;
  /** As in the model scorer: less speech than this (10 ms frames), a lower mean confidence in the target's phones, or (single-unit targets) less speech the model hears at all (`minSpeechMass`), scores 0 with a `why`. */
  minSpeechFrames?: number;
  minConfidence?: number | Record<string, number>;
  minSpeechMass?: number | Record<string, number>;
  minVoiced?: number | Record<string, number>;
}

/** Goodness values this close (nats) count as equal: the model's own noise. */
const TIE = 0.05;

/**
 * Native percentile of `gop` from a phone's deciles: the share of natives below it plus half of those
 * equal to it (mid-rank). Equal deciles form one block (most natives score exactly 0); a value within
 * `TIE` of a block is at its mid-rank; between blocks, interpolated from the top of the lower one to
 * the bottom of the upper one. 0 below the lowest decile, 1 above the highest, NaN without statistics.
 */
export function nativePercentile(gop: number, stats: NativePhoneStats): number {
  const q = stats.quantiles;
  const last = q.length - 1;
  if (!(last >= 0) || !Number.isFinite(gop)) return NaN;
  const blocks: Array<{ v: number; lo: number; hi: number }> = [];
  for (let k = 0; k <= last; ) {
    let e = k;
    while (e < last && q[e + 1] === q[k]) e++;
    blocks.push({ v: q[k]!, lo: last ? k / last : 0, hi: last ? e / last : 1 });
    k = e + 1;
  }
  for (const b of blocks) if (Math.abs(gop - b.v) <= TIE) return (b.lo + b.hi) / 2;
  if (gop < blocks[0]!.v) return 0;
  if (gop > blocks[blocks.length - 1]!.v) return 1;
  let i = 0;
  while (blocks[i + 1]!.v < gop) i++;
  const [a, b] = [blocks[i]!, blocks[i + 1]!];
  return a.hi + ((gop - a.v) / (b.v - a.v)) * (b.lo - a.hi);
}

/** Per slot: the phone's goodness (best path with it, minus with an optional wildcard in its place), and the best alignment. */
export function phoneGops(logp: Float32Array[], slots: Slot[], blank: number): { gops: number[]; spans: Array<[number, number] | null>; best: number } {
  const al = ctcAlign(logp, slots, blank);
  if (!Number.isFinite(al.score)) return { gops: slots.map(() => NaN), spans: al.spans, best: al.score };
  const gops = slots.map((_, i) => Math.min(0, al.score - ctcAlign(logp, slots.map((s, j) => (j === i ? { tokens: 'any' as const, optional: true } : s)), blank).score));
  return { gops, spans: al.spans, best: al.score };
}

/** Deciles of a sample (for building native statistics). */
export function deciles(xs: readonly number[]): number[] {
  const s = [...xs].sort((a, b) => a - b);
  return Array.from({ length: 11 }, (_, k) => s[Math.round((k / 10) * (s.length - 1))]!);
}

/** One rendition measured against a target: each expected phone's goodness and where it is, and (Mandarin) each syllable's tone value. */
interface Measured {
  phones: Array<{ unit: number; phone: string; optional: boolean; gop: number; frames: [number, number] | null; span: [number, number] | null }>;
  tones: Array<{ unit: number; tone: number; value: number; heard: number; span: [number, number] }>;
  units: ReturnType<typeof unitsOf>;
  logp: Float32Array[];
  /** 10 ms frames of speech (energy), and the model's mean confidence in the expected phones where it put them. */
  speechFrames: number;
  confidence: number;
  speechMass: number;
  /** The prepared clip, for measures taken only when a floor asks for them (voicing). */
  clip: Prepared;
}

/** The rendition measured, or why it cannot be. */
async function measure(audio: Audio, target: Target, model: PhoneModel): Promise<Measured | { why: string }> {
  const lang = (target.lang ?? '').toLowerCase().split('-')[0]!;
  const phones = unitPhones(target, lang);
  if (!phones) return { why: unitPhonesWhy(target, lang) ?? 'no phones for the target' };
  const flat = toSlots(phones, model);
  if (!flat) return { why: `${model.id} cannot spell every phone of the target` };
  const clip = await prepare(audio, model);
  const { gops, spans, best } = phoneGops(clip.logp, flat.slots, model.blank);
  if (!Number.isFinite(best)) return { why: 'too short for the expected phones' };
  const at = (frame: number) => Math.max(0, Math.min(clip.duration, model.frameOffset + frame * model.frameSeconds - clip.pad));
  const out: Measured['phones'] = [];
  const nextInUnit = new Map<number, number>();
  const perUnit = new Map<number, { sum: number; n: number }>();
  flat.slots.forEach((slot, i) => {
    const u = flat.unitOf[i]!;
    if (u < 0) return; // a word-boundary slot, not a phone
    const j = nextInUnit.get(u) ?? 0;
    nextInUnit.set(u, j + 1);
    const p = phones[u]![j]!;
    const sp = spans[i] ?? null;
    if (sp && slot.tokens !== 'any') {
      const acc = perUnit.get(u) ?? { sum: 0, n: 0 };
      for (let t = sp[0]; t < sp[1]; t++) (acc.sum += Math.max(...slot.tokens.map((tok) => Math.exp(clip.logp[t]![tok]!)))), acc.n++;
      perUnit.set(u, acc);
    }
    out.push({ unit: u, phone: p.alts[0]!, optional: !!p.optional, gop: gops[i]!, frames: sp, span: sp ? [at(sp[0]), at(sp[1])] : null });
  });
  const units = unitsOf(target);
  return { phones: out, tones: lang === 'zh' ? measureTones(target, units.length, out, clip) : [], units, logp: clip.logp, speechFrames: clip.speechFrames, confidence: meanOfUnitMeans(perUnit, units.length), speechMass: clip.speechMass, clip };
}

/** As the model scorer measures it: each unit's mean confidence over its own frames, averaged over the units (0 for a unit with no frames). */
function meanOfUnitMeans(perUnit: Map<number, { sum: number; n: number }>, n: number): number {
  let total = 0;
  for (let u = 0; u < n; u++) {
    const a = perUnit.get(u);
    total += a && a.n ? a.sum / a.n : 0;
  }
  return n ? total / n : 0;
}

/** Where each unit is (seconds): from its first phone to the next unit's first phone, the last one to the end of the speech. */
function unitSpans(phones: Measured['phones'], n: number, speechEnd: number): Array<[number, number] | null> {
  const starts = Array.from({ length: n }, (_, u) => Math.min(...phones.filter((p) => p.unit === u && p.span).map((p) => p.span![0])));
  const ends = Array.from({ length: n }, (_, u) => Math.max(...phones.filter((p) => p.unit === u && p.span).map((p) => p.span![1])));
  return starts.map((a, u) => {
    if (!Number.isFinite(a)) return null;
    const next = starts.slice(u + 1).find(Number.isFinite);
    return [a, next ?? Math.max(ends[u]!, speechEnd)];
  });
}

/** The value native statistics are kept for, per syllable: log P(expected tone) from the learned classifier, or null without a contour. */
export function toneValue(c: number[] | null, tone: number): number | null {
  return c && tone >= 1 && tone <= 4 ? Math.log(Math.max(1e-6, toneProbs(c)[tone - 1]!)) : null;
}

function measureTones(target: Target, n: number, phones: Measured['phones'], clip: { st: Array<number | null>; hopS: number; speechEnd: number }): Measured['tones'] {
  const syls = parsePinyin(target.text ?? '');
  if (syls.length !== n) return [];
  const spans = unitSpans(phones, n, clip.speechEnd);
  const out: Measured['tones'] = [];
  spokenTones(syls, target.hanzi).forEach((t, u) => {
    const sp = spans[u];
    const c = sp ? contour(clip.st, Math.floor(sp[0] / clip.hopS), Math.ceil(sp[1] / clip.hopS)) : null;
    const v = toneValue(c, t);
    if (v === null) return;
    const p = toneProbs(c!);
    out.push({ unit: u, tone: t, value: v, heard: p.indexOf(Math.max(...p)) + 1, span: sp! });
  });
  return out;
}

/** A skipped optional phone (a devoiced vowel left out) is as native as it gets; it is not a native sample either. */
const skipped = (p: Measured['phones'][number]) => p.frames === null && p.optional;

/** Scores how native-like an attempt is; see `createAccentScorer`. */
export type AccentScorer = (audio: Audio, target: Target) => Promise<AccentResult>;

export function createAccentScorer(opts: AccentOptions = {}): AccentScorer {
  const { models: given, load, native = {}, deviateBelow = 0.05, minSpeechFrames = MODEL_DEFAULTS.minSpeechFrames, minConfidence: floors, minSpeechMass: massFloors, minVoiced: voicedFloors } = opts;
  const minVoiced = mergeFloors(MODEL_DEFAULTS.minVoiced, voicedFloors);
  const minConfidence = mergeFloors(MODEL_DEFAULTS.minConfidence, floors);
  const minSpeechMass = mergeFloors(MODEL_DEFAULTS.minSpeechMass, massFloors);
  const sources: Record<string, ModelSource> = given ?? { ja: () => loadPhoneModel(JA_HUBERT, load), zh: () => loadPhoneModel(ZIPA_SMALL, load) };
  const loaded = new Map<string, Promise<PhoneModel>>();
  const modelFor = (lang: string) => {
    const key = sources[lang] ? lang : '*';
    const src = sources[key];
    if (!src) return null;
    if (!loaded.has(key)) {
      const p = typeof src === 'function' ? src() : Promise.resolve(src);
      p.catch(() => loaded.delete(key));
      loaded.set(key, p);
    }
    return loaded.get(key)!;
  };

  return async (audio, target) => {
    const unscored = (why: string): AccentResult => ({ score: NaN, units: [], phones: [], detail: { why } });
    const lang = (target.lang ?? '').toLowerCase().split('-')[0]!;
    const noPhones = unitPhonesWhy(target, lang);
    if (noPhones) return unscored(noPhones);
    const modelP = modelFor(lang);
    if (!modelP) return unscored(`no phone model for language "${lang}"`);
    const model = await modelP;
    // Your table for this model, phone by phone, falling back on the shipped one; neither: nothing to place the phones among.
    const name = model.id.split('@')[0]!;
    const given = native[name] ?? {};
    const shipped = NATIVE_GOP[name] ?? {};
    if (!Object.keys(given).length && !Object.keys(shipped).length) return unscored(`no native statistics for ${model.id}`);
    let fellBack = 0;
    const m = await measure(audio, target, model);
    if ('why' in m) return unscored(m.why);
    // As in the model scorer: no speech, or nothing like the target's phones, is not an accent to grade.
    if (m.speechFrames < minSpeechFrames) return { ...unscored('no speech heard'), score: 0 };
    const unheard =
      m.units.length > 1
        ? m.confidence < confidenceFloor(minConfidence, lang) && "the target's phones were not heard"
        : (m.speechMass < confidenceFloor(minSpeechMass, lang) && 'nothing like speech heard') || (confidenceFloor(minVoiced, lang) > 0 && clipVoiced(m.clip) < confidenceFloor(minVoiced, lang) && 'no voice heard');
    if (unheard) return { ...unscored(unheard), score: 0 };
    const place = (key: string, pooled: string, value: number) => {
      const own = given[key] ?? given[pooled];
      if (!own && Object.keys(given).length) fellBack++;
      const stats = own ?? shipped[key] ?? shipped[pooled];
      const percentile = stats && Number.isFinite(value) ? nativePercentile(value, stats) : NaN;
      return { percentile, score: Number.isFinite(percentile) ? Math.min(1, 2 * percentile) : NaN, deviates: Number.isFinite(percentile) && percentile < deviateBelow };
    };
    const all: PhoneAccent[] = m.phones.map((p) => ({
      unit: p.unit,
      phone: p.phone,
      heard: p.frames ? greedyDecode(m.logp.slice(p.frames[0], p.frames[1]), model.blank).map((t) => model.vocab[t]).join(' ') : '',
      gop: p.gop,
      ...(skipped(p) ? { percentile: 1, score: 1, deviates: false } : place(p.phone, '*', p.gop)),
      ...(p.span ? { span: p.span } : {}),
    }));
    for (const t of m.tones) all.push({ unit: t.unit, phone: `tone ${t.tone}`, heard: `tone ${t.heard}`, gop: t.value, ...place(`tone ${t.tone}`, 'tone *', t.value), span: t.span });
    const scored = all.filter((p) => Number.isFinite(p.score));
    const mean = (xs: PhoneAccent[]) => (xs.length ? xs.reduce((s, p) => s + p.score, 0) / xs.length : NaN);
    return {
      score: mean(scored),
      units: m.units.map((s, u) => {
        const own = all.filter((p) => p.unit === u);
        const spans = own.filter((p) => p.span && !p.phone.startsWith('tone')).map((p) => p.span!);
        return { label: s.label, kind: s.kind, score: mean(scored.filter((p) => p.unit === u)), ...(spans.length ? { span: [Math.min(...spans.map((x) => x[0])), Math.max(...spans.map((x) => x[1]))] as [number, number] } : {}), phones: own };
      }),
      phones: all,
      detail: { scorer: `accent:${model.id}`, native: Object.keys(given).length ? 'given' : 'shipped', ...(fellBack ? { shippedFallbacks: fellBack } : {}), deviating: all.filter((p) => p.deviates).map((p) => p.phone) },
    };
  };
}

/**
 * The values native statistics are kept for, from one rendition: per expected phone its goodness, and
 * for Mandarin per syllable its tone value, keyed as in a `NativeTable`.
 */
export async function nativeSamples(audio: Audio, target: Target, model: PhoneModel): Promise<Array<[string, number]>> {
  const m = await measure(audio, target, model);
  if ('why' in m) return [];
  return [...m.phones.filter((p) => !skipped(p) && Number.isFinite(p.gop)).map((p): [string, number] => [p.phone, p.gop]), ...m.tones.map((t): [string, number] => [`tone ${t.tone}`, t.value])];
}

export interface BuildNativeOptions {
  /** A phone (or tone) needs this many samples for its own statistics. Default 20. */
  minSamples?: number;
  /** Statistics to fall back on (e.g. the shipped `NATIVE_GOP[model]`) when your renditions are too few to pool. */
  base?: Record<string, NativePhoneStats>;
}

/**
 * Native statistics for one model from native renditions (e.g. a teacher's recordings). Phones and
 * tones with `minSamples` samples get their own deciles; the others are judged against your pooled
 * ones (`*`, `tone *`: the same speaker, all phones), so within a group (phones, tones) statistics
 * come from one speaker. When a group's pool has fewer than `minSamples`, `base` stands in for that
 * whole group; with no base it is left out, and the accent scorer then uses the shipped statistics for it.
 */
export async function buildNativeTable(renditions: ReadonlyArray<{ audio: Audio; target: Target }>, model: PhoneModel, { minSamples = 20, base = {} }: BuildNativeOptions = {}): Promise<Record<string, NativePhoneStats>> {
  const by = new Map<string, number[]>();
  const add = (k: string, v: number) => by.set(k, [...(by.get(k) ?? []), v]);
  for (const r of renditions) for (const [k, v] of await nativeSamples(r.audio, r.target, model)) (add(k, v), add(k.startsWith('tone') ? 'tone *' : '*', v));
  const out: Record<string, NativePhoneStats> = {};
  for (const [pool, isTone] of [['*', false], ['tone *', true]] as const) {
    const own = by.get(pool) ?? [];
    const inGroup = (k: string) => k.startsWith('tone') === isTone;
    if (own.length >= minSamples) {
      out[pool] = { n: own.length, quantiles: deciles(own) };
      for (const [k, xs] of by) if (k !== pool && inGroup(k) && xs.length >= minSamples) out[k] = { n: xs.length, quantiles: deciles(xs) };
    } else for (const [k, st] of Object.entries(base)) if (inGroup(k)) out[k] = st;
  }
  return out;
}
