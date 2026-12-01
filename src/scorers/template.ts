/**
 * The default scorer: no model, no download. The attempt's MFCCs are warped against each
 * reference clip by DTW; the best distance (over a few vocal-tract warps, so a different voice
 * still matches) is compared with the distances to the COMPETITORS' clips: the score is how
 * much closer the attempt is to the target than to other words, not an absolute distance
 * (which depends on the microphone and the speaker). With no competitors, an absolute curve
 * with a calibrated default is used. For Mandarin, tone contours are compared syllable by
 * syllable: against the reference recording when there is one (it already contains the
 * context tone changes), else against textbook shapes.
 */
import { dtw, frameDistance, type DtwResult, type FrameDistance } from '../dsp/dtw';
import { boundaryCost, segment } from '../dsp/segment';
import { gridFor, frameCount, type FrameGrid } from '../dsp/frames';
import { mfcc } from '../dsp/mfcc';
import { normalise, resample } from '../dsp/resample';
import { contour, semitoneTrack } from '../dsp/tone';
import { scoreTone, type ToneMethod, type ToneScoreOptions } from '../dsp/tone-score';
import { activity } from '../dsp/vad';
import { pitchTrack } from '../dsp/yin';
import { voicedShare } from '../dsp/voicing';
import type { Audio, MatchResult, Scorer, Target, UnitScore } from '../types';
import { spokenTones, parsePinyin, unitsOf } from '../units';
import { japanesePhones } from '../model/phones';

/** Every tunable of the default scorer, in one place. */
export interface TemplateConfig {
  sampleRate: number;
  /** Vocal-tract warp factors tried on the attempt. */
  warps: number[];
  /** Cost ratio (target / best competitors) at or below which the score is 1. */
  ratioLo: number;
  /** Cost ratio at which the score reaches 0, at tolerance 0; grows with tolerance by `ratioSpan`. */
  ratioHi: number;
  ratioSpan: number;
  /** Without competitors: DTW cost at or below which the score is 1, and at which it is 0 (tolerance 0). */
  costLo: number;
  costHi: number;
  costSpan: number;
  /** Weight of the rank score (how many competitors are closer than the target) against the ratio score; the rank is robust when reference and attempt differ in kind (sung vs spoken). */
  rankWeight: number;
  /** How many of the nearest competitors form the comparison cost. */
  nearest: number;
  /** Weight of the tone score in the total for Mandarin targets. */
  toneWeight: number;
  /** Weight of a syllable's tone score in its unit score (the rest is its acoustic score). Taking the minimum instead failed right words on real recordings, where contours are noisy. */
  toneInUnit: number;
  /** Tone distance (semitones) giving a score of 1/e, at tolerance 0 and added per unit of tolerance. */
  toneScale: number;
  toneSpan: number;
  /** How a syllable's tone is compared: `contour` (hand-tuned contour distance), `learned` (tone models trained on synthetic voices), or `auto` (contour against a reference, learned without one); see `scoreTone`. */
  toneMethod: ToneMethod;
  /** When the tone comparison is at least this confident (0..1) that the tone is wrong, the syllable's score is capped at its tone score + `toneGateSlack`, so a clear tone error can fail the word. Default `Infinity`: never. */
  toneGate: number;
  toneGateSlack: number;
  /** Pass mark = passBase - passSpan * tolerance. */
  passBase: number;
  passSpan: number;
  /** Seconds of silence assumed to wrap the speech: a clip with no speech scores 0. */
  minSpeechFrames: number;
  /**
   * Share of the frames that hold sound with a voice-like periodicity (YIN clarity 0.5 or more, 70-1100 Hz),
   * below which nothing like a voice was heard (noise, a breath, a tap): score 0 with `why: 'no voice heard'`.
   * For Japanese the floor is scaled by the share of morae that cannot be devoiced (ひとつ: a third of it;
   * ス, ツ, ふく: none, since said alone they can have no voiced frame at all). Whispering has no periodicity and is rejected, and a voice only below 70 Hz (deep creak) counts
   * as unvoiced; a tone in the voice range (a 150 Hz hum, a vibrato tone) is not caught.
   */
  minVoiced: number;
  /**
   * Also pass an attempt that is closer to the target than to every competitor, whatever its score: an
   * encouraging rule for learners (a bad but recognisable try passes; another word does not, provided the
   * other words are among the competitors). It overrides the worst-unit cap and the tone gate: a try with one
   * syllable or a tone wrong passes if it is still nearest the target, which is the point. A word that is
   * not among the competitors can come out nearest by chance (about 1 in N+1 with N competitors): give it
   * all the app's candidate words. Off by default (the score's pass mark alone); silence and unvoiced noise
   * are rejected before it applies.
   */
  passIfNearest: boolean;
  /** The fewest competitors `passIfNearest` needs to call an attempt "nearest". */
  passIfNearestMin: number;
  /** Reference segmentation into units: weight of spectral change vs energy (0: energy valleys only), and of the equal-length prior (see `segment`), for syllables and for morae (near-isochronous). */
  segChange: number;
  segLengthPrior: number;
  segLengthPriorMora: number;
  /** A unit's cohort ratio (its cost to the target / the competitors' median cost over the same attempt frames) at or below which it scores 1, and at which it scores 0 at tolerance 0 (grows by `unitSpan` per unit of tolerance). */
  unitLo: number;
  unitHi: number;
  unitSpan: number;
  /** Length morae (ッ, ン, ー): their duration relative to the word's plain morae, attempt over reference (see `lengthMoraRatios`), at or above which the length is right, and below which it scores 0 at tolerance 0 (halved at tolerance 1). */
  durOk: number;
  durMin: number;
  /** The word score is capped at the worst unit's score plus this slack (plus `unitSlackSpan` x tolerance): one clearly wrong unit fails the word. */
  unitSlack: number;
  unitSlackSpan: number;
}

/** Defaults tuned on the macOS TTS evaluation set (docs/evaluation.md): segmentation, unit and gate values chosen there. */
export const TEMPLATE_DEFAULTS: TemplateConfig = {
  sampleRate: 16000,
  warps: [0.88, 1, 1.12],
  ratioLo: 0.55,
  ratioHi: 0.95,
  ratioSpan: 0.6,
  costLo: 0.75,
  costHi: 1.15,
  costSpan: 0.6,
  rankWeight: 0.5,
  nearest: 3,
  toneWeight: 0.35,
  toneInUnit: 0.4,
  toneScale: 1.6,
  toneSpan: 3,
  toneMethod: 'auto',
  toneGate: Infinity,
  toneGateSlack: 0.2,
  passBase: 0.75,
  passSpan: 0.5,
  minSpeechFrames: 8,
  minVoiced: 0.3,
  passIfNearest: false,
  passIfNearestMin: 3,
  segChange: 0,
  segLengthPrior: 1.5,
  segLengthPriorMora: 5,
  unitLo: 0.6,
  unitHi: 0.95,
  unitSpan: 0.4,
  durOk: 0.95,
  durMin: 0.6,
  unitSlack: 0.2,
  unitSlackSpan: 0.2,
};

/**
 * The frames the template compares: by default MFCCs; `speech-match/model` passes a model's phone
 * posteriors instead. Called with the clip resampled and peak-normalised, its 10 ms frame grid,
 * the speech span (frame indices, inclusive) and a vocal-tract warp; returns one vector per frame of the span.
 */
export type Featurizer = (clip: { audio: Audio; samples: Float32Array; sampleRate: number; grid: FrameGrid }, span: { from: number; to: number }, warp: number) => Float64Array[];

/** The two seams of the template method: what a frame is, and how far apart two frames are. */
export interface TemplateSeams {
  features?: Featurizer;
  distance?: FrameDistance;
}

const mfccFeatures: Featurizer = ({ samples, sampleRate, grid }, { from, to }, warp) => mfcc(samples, sampleRate, grid, { alpha: warp, from, to });

interface Prepared {
  x: Float32Array;
  from: number;
  to: number;
  frames: number;
  /** MFCCs of the speech span, per warp. */
  feats: Map<number, Float64Array[]>;
  st: Array<number | null>;
  /** Per frame: holds sound (energy). */
  active: Uint8Array;
  /** Per-frame RMS over the whole clip. */
  rms: Float64Array;
  /** Seconds per frame (the hop). */
  hopS: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const ramp = (v: number, lo: number, hi: number) => clamp01((hi - v) / (hi - lo));
const median = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)] ?? 0;

// Per featurizer, per clip: prepared once (references and competitors recur across attempts and scorers).
const caches = new WeakMap<Featurizer, WeakMap<Audio, Map<string, Prepared>>>();

function prepare(audio: Audio, cfg: TemplateConfig, warps: number[], features: Featurizer): Prepared {
  let cache = caches.get(features);
  if (!cache) caches.set(features, (cache = new WeakMap()));
  const key = JSON.stringify([cfg.sampleRate, warps]);
  const hit = cache.get(audio)?.get(key);
  if (hit) return hit;
  const rs = resample(audio, cfg.sampleRate);
  const x = normalise(rs.samples);
  const grid = gridFor(cfg.sampleRate);
  const act = activity(x, grid);
  const frames = frameCount(x.length, grid);
  const feats = new Map<number, Float64Array[]>();
  for (const a of warps) feats.set(a, act.end >= act.start ? features({ audio, samples: x, sampleRate: cfg.sampleRate, grid }, { from: act.start, to: act.end }, a) : []);
  const st = semitoneTrack(pitchTrack(x, cfg.sampleRate, grid.hop, frames));
  const p: Prepared = { x, from: act.start, to: act.end, frames, feats, st, active: act.active, rms: act.rms, hopS: grid.hop / cfg.sampleRate };
  if (!cache.has(audio)) cache.set(audio, new Map());
  cache.get(audio)!.set(key, p);
  return p;
}

/** Best DTW over warps of `attempt` against one clip: the lowest cost, with its path. */
function align(attempt: Prepared, clip: Prepared, warps: number[], distance: FrameDistance) {
  const ref = clip.feats.get(1) ?? [...clip.feats.values()][0]!;
  let best: ReturnType<typeof dtw> | null = null;
  for (const a of warps) {
    const f = attempt.feats.get(a)!;
    if (!f.length || !ref.length) continue;
    const r = dtw(f, ref, { distance });
    if (!best || r.cost < best.cost) best = r;
  }
  return best;
}

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export function createTemplateScorer(overrides: Partial<TemplateConfig> = {}, { features = mfccFeatures, distance }: TemplateSeams = {}): Scorer {
  const cfg = { ...TEMPLATE_DEFAULTS, ...overrides };
  checkToneMethod(cfg.toneMethod);
  const dist = distance ?? frameDistance;
  // The alignment of an attempt with a clip does not depend on the target or the tolerance, so it is
  // computed once per pair (an evaluation scores one attempt against every word, at several tolerances).
  const aligned = new WeakMap<Audio, WeakMap<Audio, ReturnType<typeof align>>>();
  const alignOnce = (attemptAudio: Audio, attempt: Prepared, clipAudio: Audio) => {
    let row = aligned.get(attemptAudio);
    if (!row) aligned.set(attemptAudio, (row = new WeakMap()));
    if (!row.has(clipAudio)) row.set(clipAudio, align(attempt, prepare(clipAudio, cfg, [1], features), cfg.warps, dist));
    return row.get(clipAudio)!;
  };
  return (audio, target, { tolerance }) => {
    const refs = asArray(target.reference);
    if (!refs.length) throw new Error('template scorer: the target needs a reference recording (target.reference)');
    const attempt = prepare(audio, cfg, cfg.warps, features);
    const empty = (why: string): MatchResult => ({ score: 0, pass: false, units: [], detail: { why } });
    if (attempt.to - attempt.from + 1 < cfg.minSpeechFrames) return empty('no speech heard');
    const voiced = attemptVoiced(attempt, cfg.sampleRate);
    if (voiced < voiceFloor(target, cfg.minVoiced)) return { ...empty('no voice heard'), detail: { why: 'no voice heard', voiced } };
    const toRefs = refs.map((r) => ({ ref: prepare(r, cfg, [1], features), a: alignOnce(audio, attempt, r) })).filter((x): x is { ref: Prepared; a: NonNullable<typeof x.a> } => !!x.a);
    if (!toRefs.length) return empty('reference has no speech');
    const { a: best, ref } = toRefs.reduce((b, x) => (x.a.cost < b.a.cost ? x : b));
    const compAligned = asArray(target.competitors)
      .map((c) => alignOnce(audio, attempt, c))
      .filter((c): c is NonNullable<typeof c> => !!c && Number.isFinite(c.cost));
    const compCosts = compAligned.map((c) => c.cost).sort((p, q) => p - q);
    let acoustic: number;
    const detail: Record<string, unknown> = { cost: best.cost, competitors: compCosts.length };
    if (compCosts.length) {
      const near = compCosts.slice(0, cfg.nearest);
      const ratio = best.cost / (near.reduce((s, v) => s + v, 0) / near.length);
      const rank = compCosts.filter((c) => c < best.cost).length;
      // Rank 0 (closer than every other word) is full marks; tolerance widens how many may be closer.
      const rankScore = clamp01(1 - rank / (1 + tolerance * compCosts.length * 0.5));
      const ratioScore = ramp(ratio, cfg.ratioLo, cfg.ratioHi + cfg.ratioSpan * tolerance);
      acoustic = clamp01(cfg.rankWeight * rankScore + (1 - cfg.rankWeight) * ratioScore);
      detail.ratio = ratio;
      detail.rank = rank;
    } else {
      acoustic = ramp(best.cost, cfg.costLo, cfg.costHi + cfg.costSpan * tolerance);
    }
    const specs = unitsOf(target);
    const units = unitScores(specs, best, ref, attempt, acoustic, cfg, tolerance, target, compAligned);
    const toneScores = units.filter((u) => u.kind === 'syllable' && u.heard !== undefined).map((u) => u.detailTone!);
    const tone = toneScores.length ? toneScores.reduce((s, v) => s + v, 0) / toneScores.length : null;
    let total = tone === null ? acoustic : (1 - cfg.toneWeight) * acoustic + cfg.toneWeight * tone;
    detail.acoustic = acoustic;
    if (tone !== null) detail.tone = tone;
    if (units.length > 1) {
      // One clearly wrong unit fails the word, however close the rest is.
      const worst = Math.min(...units.map((u) => u.score));
      detail.worstUnit = worst;
      total = Math.min(total, worst + cfg.unitSlack + cfg.unitSlackSpan * tolerance);
    }
    const score = clamp01(total);
    const nearest = cfg.passIfNearest && compCosts.length >= cfg.passIfNearestMin && detail.rank === 0;
    if (nearest) detail.nearest = true;
    return { score, pass: score >= cfg.passBase - cfg.passSpan * tolerance || nearest, units: units.map(({ detailTone: _d, ...u }) => u), detail };
  };
}

type UnitOut = UnitScore & { detailTone?: number };

const voicedCache = new WeakMap<Prepared, number>();
/** The attempt's voiced share (see `voicedShare`), computed once and only for attempts. */
function attemptVoiced(p: Prepared, sampleRate: number): number {
  if (!voicedCache.has(p)) voicedCache.set(p, voicedShare(p.x, sampleRate, p.active));
  return voicedCache.get(p)!;
}

/**
 * The voice floor for a target: `minVoiced`, scaled for Japanese by the share of morae that cannot be
 * devoiced (ひとつ has one in three, so a third of the floor; ス, ツ, ふく have none, so no floor: said
 * alone they can be voiceless). Other languages: `minVoiced` as is.
 */
function voiceFloor(target: Target, minVoiced: number): number {
  const lang = (target.lang ?? '').toLowerCase().split('-')[0];
  if (lang !== 'ja') return minVoiced;
  const units = unitsOf(target);
  if (!units.length || units.some((u) => u.kind !== 'mora')) return minVoiced;
  const slots = japanesePhones(units.map((u) => u.label));
  const voicedMorae = slots.filter((m) => !m?.some((s) => s.optional)).length;
  return minVoiced * (voicedMorae / units.length);
}

/** A tone gate is on only for a finite number (a config that went through JSON turns Infinity into null). */
export const gateOn = (g: unknown): g is number => typeof g === 'number' && Number.isFinite(g);

const TONE_METHODS: readonly ToneMethod[] = ['auto', 'contour', 'learned'];
/** Throws on a `toneMethod` the scorers do not know (a typo would otherwise silently mean `contour`). */
export function checkToneMethod(m: string): void {
  if (!TONE_METHODS.includes(m as ToneMethod)) throw new Error(`toneMethod must be one of ${TONE_METHODS.join(', ')}; got "${m}"`);
}

/** The tone settings of a scorer config, as `scoreTone` takes them. */
export const toneOptions = (cfg: { toneMethod: ToneMethod; toneScale: number; toneSpan: number }, tolerance: number): ToneScoreOptions => ({ method: cfg.toneMethod, scale: cfg.toneScale, span: cfg.toneSpan, tolerance });

/** Mean of `stepCost` per attempt frame along a DTW path (a frame matched several times averages them). */
function frameCosts(r: DtwResult, attemptLen: number): Float64Array {
  const sum = new Float64Array(attemptLen);
  const count = new Float64Array(attemptLen);
  r.path.forEach(([i], k) => {
    sum[i] = sum[i]! + r.stepCost[k]!;
    count[i] = count[i]! + 1;
  });
  return sum.map((v, i) => (count[i]! ? v / count[i]! : NaN));
}

const meanOver = (xs: ArrayLike<number>, from: number, to: number) => {
  let s = 0;
  let n = 0;
  for (let i = from; i <= to; i++) if (Number.isFinite(xs[i]!)) (s += xs[i]!), n++;
  return n ? s / n : NaN;
};

/**
 * For each length mora (ー, ッ, ン), how long it lasts in the attempt compared with the reference,
 * both measured against the word's PLAIN morae (not the whole word, which shrinks by exactly the
 * missing beat when one is dropped: ノト for ノート). A long vowel is measured with the mora it
 * lengthens (ノー together), ッ and ン alone. 1 = same proportion as the reference; undefined when
 * the unit is not a length mora or the word has no plain mora to compare with.
 */
function lengthMoraRatios(specs: ReturnType<typeof unitsOf>, where: Array<{ a: number; b: number; i0: number; i1: number; is: number[] }>): Array<number | undefined> {
  return specs.map((s, u) => {
    if (!s.mora || s.mora === 'plain') return undefined;
    const region = s.mora === 'long' && u > 0 ? [u - 1, u] : [u];
    const plain = specs.flatMap((x, k) => (x.mora === 'plain' && !region.includes(k) && where[k]!.b > where[k]!.a && where[k]!.is.length ? [k] : []));
    if (!plain.length) return undefined;
    const attLen = (ks: number[]) => Math.max(...ks.map((k) => where[k]!.i1)) - Math.min(...ks.map((k) => where[k]!.i0)) + 1;
    const refLen = (ks: number[]) => Math.max(...ks.map((k) => where[k]!.b)) - Math.min(...ks.map((k) => where[k]!.a));
    const attPlain = plain.reduce((sum, k) => sum + attLen([k]), 0) / plain.length;
    const refPlain = plain.reduce((sum, k) => sum + refLen([k]), 0) / plain.length;
    return attLen(region) / attPlain / (refLen(region) / refPlain);
  });
}

/**
 * Per-unit scores. The REFERENCE's speech is cut into units at energy valleys with an equal-length
 * prior (`segment`); the DTW path carries each unit over to the attempt frames that answer it (its `span`).
 * A unit's score is its cohort ratio: its cost against the target over those frames, divided by the
 * competitors' median cost over the same frames (GOP-like: how much better the target explains this
 * stretch than other words do). Length morae (ッ, ン, ー) also need their duration; Mandarin
 * syllables mix in the tone contour.
 */
function unitScores(
  specs: ReturnType<typeof unitsOf>,
  best: DtwResult,
  ref: Prepared,
  attempt: Prepared,
  acoustic: number,
  cfg: TemplateConfig,
  tolerance: number,
  target: Target,
  competitors: DtwResult[],
): UnitOut[] {
  const attLen = attempt.to - attempt.from + 1;
  const secs = (i0: number, i1: number): [number, number] => [(attempt.from + i0) * attempt.hopS, (attempt.from + i1 + 1) * attempt.hopS];
  if (specs.length <= 1) return specs.map((s) => ({ label: s.label, kind: s.kind, score: acoustic, span: secs(0, attLen - 1) }));
  const n = specs.length;
  const refFeats = ref.feats.get(1)!;
  const lengthPrior = specs.some((x) => x.kind === 'mora') ? cfg.segLengthPriorMora : cfg.segLengthPrior;
  const edges = segment(boundaryCost(ref.rms.subarray(ref.from, ref.to + 1), refFeats, { change: cfg.segChange }), n, { lengthPrior });
  const T = frameCosts(best, attLen);
  const C = competitors.map((c) => frameCosts(c, attLen));
  const med = Float64Array.from({ length: attLen }, (_, i) => median(C.map((c) => c[i]!).filter(Number.isFinite)));
  const wordT = meanOver(T, 0, attLen - 1);
  const isZh = (target.lang ?? '').toLowerCase().startsWith('zh');
  const expectedTones = isZh && target.text ? spokenTones(parsePinyin(target.text), target.hanzi) : [];
  // Where each unit is: its reference frames [a, b) and the attempt frames [i0, i1] the path matches to them.
  const where = specs.map((_, u) => {
    const a = edges[u]!;
    const b = edges[u + 1]!;
    const is = best.path.filter(([, j]) => j >= a && j < b).map(([i]) => i);
    return { a, b, is, i0: is.length ? Math.min(...is) : 0, i1: is.length ? Math.max(...is) : attLen - 1 };
  });
  const durations = lengthMoraRatios(specs, where);
  return specs.map((s, u) => {
    const { a, b, is, i0, i1 } = where[u]!;
    if (b <= a) return { label: s.label, kind: s.kind, score: acoustic }; // a reference too short to give this unit a frame
    const unitT = meanOver(T, i0, i1);
    let local: number;
    if (C.length) {
      const ratio = unitT / meanOver(med, i0, i1);
      local = Number.isFinite(ratio) ? ramp(ratio, cfg.unitLo, cfg.unitHi + cfg.unitSpan * tolerance) : acoustic;
    } else {
      // No competitors: the word's score, moved by how this unit's cost compares with the word's.
      const rel = wordT > 0 ? unitT / wordT : 1;
      local = clamp01(acoustic * (1.15 - 0.15 * rel) - Math.max(0, rel - 1.4) * 0.3);
    }
    const d = durations[u];
    if (d !== undefined) {
      const lo = cfg.durMin * (1 - 0.5 * tolerance);
      local *= clamp01((d - lo) / Math.max(1e-6, cfg.durOk - lo));
    }
    const out: UnitOut = { label: s.label, kind: s.kind, score: local, span: secs(i0, i1) };
    if (isZh && s.tone && is.length) {
      const att = contour(attempt.st, attempt.from + i0, attempt.from + i1 + 1);
      const refC = contour(ref.st, ref.from + a, ref.from + b);
      const expected = expectedTones[u] ?? s.tone;
      const t = att && (expected <= 4 || refC) ? scoreTone({ attempt: att, reference: refC, expected }, toneOptions(cfg, tolerance)) : null;
      if (t) {
        out.detailTone = t.score;
        out.expected = `tone ${expected}`;
        out.heard = `tone ${t.heard}`;
        out.score = clamp01((1 - cfg.toneInUnit) * local + cfg.toneInUnit * t.score);
        // A confident tone mismatch can bound the syllable (and, through the worst-unit cap, the word).
        if (t.heard !== (expectedTones[u] ?? s.tone) && gateOn(cfg.toneGate) && t.confidence >= cfg.toneGate) out.score = Math.min(out.score, t.score + cfg.toneGateSlack);
      }
    }
    return out;
  });
}
