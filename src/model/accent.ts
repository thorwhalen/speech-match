/**
 * Accent: how native-like each phone of an attempt is, beyond right or wrong. Each expected phone gets
 * its goodness of pronunciation (best-path log-probability with that phone, minus with anything or
 * nothing in its place, as the model scorer does per unit), which is then placed among the same
 * phone's goodness in native renditions: its native percentile. A phone below the native range is
 * flagged (`deviates`), and the phones, units and utterance get scores from 0 (unlike any native) to 1
 * (as good as the median native). The native statistics ship per model in `native-gop.ts`, measured
 * by scripts/native-gop.ts on synthetic native voices; pass `native` to use your own (e.g. measured on
 * your teacher's recordings).
 */
import { ctcAlign, greedyDecode, type Slot } from './ctc';
import { loadPhoneModel, type LoadOptions } from './onnx';
import { NATIVE_GOP } from './native-gop';
import { prepare, toSlots, unitPhones } from './scorer';
import { JA_HUBERT, ZIPA_SMALL } from './specs';
import type { PhoneModel } from './types';
import { unitsOf } from '../units';
import type { Audio, Target } from '../types';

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
  /** The expected phone (the model's token). */
  phone: string;
  /** What the model heard over the phone's frames. */
  heard: string;
  /** Goodness of pronunciation, nats (0 = what the model hears best; very negative = something else). */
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
  /** 0..1: the mean phone score. */
  score: number;
  units: Array<{ label: string; score: number; phones: PhoneAccent[] }>;
  phones: PhoneAccent[];
  detail: Record<string, unknown>;
}

type ModelSource = PhoneModel | (() => Promise<PhoneModel>);

export interface AccentOptions {
  /** Phone model per language (`*` for any other). Default: Japanese HuBERT for `ja`, ZIPA for `zh`. */
  models?: Record<string, ModelSource>;
  load?: LoadOptions;
  /** Native statistics; default the shipped ones. Keyed by the model's `ModelSpec.name` (its id before `@`). */
  native?: NativeTable;
  /** A phone below this native percentile is flagged as deviating. Default 0.05. */
  deviateBelow?: number;
}

/** Native percentile of `gop` from a phone's deciles, by linear interpolation (ties count as at or above). */
export function nativePercentile(gop: number, stats: NativePhoneStats): number {
  const q = stats.quantiles;
  if (gop >= q[q.length - 1]!) return 1;
  if (gop < q[0]!) return 0;
  // The highest decile at or below gop, then interpolate to the next.
  let k = 0;
  while (k < q.length - 1 && q[k + 1]! <= gop) k++;
  const lo = q[k]!;
  const hi = q[k + 1]!;
  const frac = hi > lo ? (gop - lo) / (hi - lo) : 0;
  return (k + frac) / (q.length - 1);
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

export function createAccentScorer(opts: AccentOptions = {}): (audio: Audio, target: Target) => Promise<AccentResult | null> {
  const { models: given, load, native = NATIVE_GOP, deviateBelow = 0.05 } = opts;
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
    const lang = (target.lang ?? '').toLowerCase().split('-')[0]!;
    const phones = unitPhones(target, lang);
    const modelP = phones ? modelFor(lang) : null;
    if (!phones || !modelP) return null;
    const model = await modelP;
    const flat = toSlots(phones, model);
    if (!flat) return null;
    const table = native[model.id.split('@')[0]!] ?? {};
    const clip = await prepare(audio, model);
    const { gops, spans, best } = phoneGops(clip.logp, flat.slots, model.blank);
    if (!Number.isFinite(best)) return null;
    const at = (frame: number) => Math.max(0, Math.min(clip.duration, model.frameOffset + frame * model.frameSeconds - clip.pad));
    const specs = unitsOf(target);
    const all: PhoneAccent[] = [];
    const nextInUnit = new Map<number, number>();
    flat.slots.forEach((_, i) => {
      const u = flat.unitOf[i]!;
      if (u < 0) return; // a word-boundary slot, not a phone
      const j = nextInUnit.get(u) ?? 0;
      nextInUnit.set(u, j + 1);
      const p = phones[u]![j]!;
      const phone = p.alts[0]!;
      const stats = table[phone] ?? table['*'];
      const gop = gops[i]!;
      const sp = spans[i];
      // A phone allowed to vanish (a devoiced vowel) that the path skipped is as native as it gets.
      const percentile = sp === null && p.optional ? 1 : stats ? nativePercentile(gop, stats) : NaN;
      all.push({
        unit: u,
        phone,
        heard: sp ? greedyDecode(clip.logp.slice(sp[0], sp[1]), model.blank).map((t) => model.vocab[t]).join(' ') : '',
        gop,
        percentile,
        score: Number.isFinite(percentile) ? Math.min(1, 2 * percentile) : NaN,
        deviates: Number.isFinite(percentile) && percentile < deviateBelow,
        ...(sp ? { span: [at(sp[0]), at(sp[1])] as [number, number] } : {}),
      });
    });
    const scored = all.filter((p) => Number.isFinite(p.score));
    const mean = (xs: PhoneAccent[]) => (xs.length ? xs.reduce((s, p) => s + p.score, 0) / xs.length : NaN);
    return {
      score: mean(scored),
      units: specs.map((s, u) => ({ label: s.label, score: mean(scored.filter((p) => p.unit === u)), phones: all.filter((p) => p.unit === u) })),
      phones: all,
      detail: { scorer: `accent:${model.id}`, native: Object.keys(table).length ? model.id.split('@')[0] : 'none', deviating: all.filter((p) => p.deviates).map((p) => p.phone) },
    };
  };
}
