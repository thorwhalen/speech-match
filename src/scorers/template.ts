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
import { dtw } from '../dsp/dtw';
import { gridFor, frameCount } from '../dsp/frames';
import { mfcc } from '../dsp/mfcc';
import { normalise, resample } from '../dsp/resample';
import { contour, contourDistance, classifyTone, semitoneTrack, TONE_SHAPES } from '../dsp/tone';
import { activity } from '../dsp/vad';
import { pitchTrack } from '../dsp/yin';
import type { Audio, MatchResult, Scorer, Target, UnitScore } from '../types';
import { spokenTones, parsePinyin, unitsOf } from '../units';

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
  /** Tone distance (semitones) giving a score of 1/e, at tolerance 0 and added per unit of tolerance. */
  toneScale: number;
  toneSpan: number;
  /** Pass mark = passBase - passSpan * tolerance. */
  passBase: number;
  passSpan: number;
  /** Seconds of silence assumed to wrap the speech: a clip with no speech scores 0. */
  minSpeechFrames: number;
}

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
  toneScale: 1.6,
  toneSpan: 3,
  passBase: 0.75,
  passSpan: 0.5,
  minSpeechFrames: 8,
};

interface Prepared {
  x: Float32Array;
  from: number;
  to: number;
  frames: number;
  /** MFCCs of the speech span, per warp. */
  feats: Map<number, Float64Array[]>;
  st: Array<number | null>;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const ramp = (v: number, lo: number, hi: number) => clamp01((hi - v) / (hi - lo));
const median = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)] ?? 0;

const cache = new WeakMap<Audio, Map<string, Prepared>>();

function prepare(audio: Audio, cfg: TemplateConfig, warps: number[]): Prepared {
  const key = JSON.stringify([cfg.sampleRate, warps]);
  const hit = cache.get(audio)?.get(key);
  if (hit) return hit;
  const rs = resample(audio, cfg.sampleRate);
  const x = normalise(rs.samples);
  const grid = gridFor(cfg.sampleRate);
  const act = activity(x, grid);
  const frames = frameCount(x.length, grid);
  const feats = new Map<number, Float64Array[]>();
  for (const a of warps) feats.set(a, act.end >= act.start ? mfcc(x, cfg.sampleRate, grid, { alpha: a, from: act.start, to: act.end }) : []);
  const st = semitoneTrack(pitchTrack(x, cfg.sampleRate, grid.hop, frames));
  const p: Prepared = { x, from: act.start, to: act.end, frames, feats, st };
  if (!cache.has(audio)) cache.set(audio, new Map());
  cache.get(audio)!.set(key, p);
  return p;
}

/** Best DTW over warps of `attempt` against one clip: the lowest cost, with its path. */
function align(attempt: Prepared, clip: Prepared, warps: number[]) {
  const ref = clip.feats.get(1) ?? [...clip.feats.values()][0]!;
  let best: ReturnType<typeof dtw> | null = null;
  for (const a of warps) {
    const f = attempt.feats.get(a)!;
    if (!f.length || !ref.length) continue;
    const r = dtw(f, ref);
    if (!best || r.cost < best.cost) best = r;
  }
  return best;
}

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

export function createTemplateScorer(overrides: Partial<TemplateConfig> = {}): Scorer {
  const cfg = { ...TEMPLATE_DEFAULTS, ...overrides };
  // The alignment of an attempt with a clip does not depend on the target or the tolerance, so it is
  // computed once per pair (an evaluation scores one attempt against every word, at several tolerances).
  const aligned = new WeakMap<Audio, WeakMap<Audio, ReturnType<typeof align>>>();
  const alignOnce = (attemptAudio: Audio, attempt: Prepared, clipAudio: Audio) => {
    let row = aligned.get(attemptAudio);
    if (!row) aligned.set(attemptAudio, (row = new WeakMap()));
    if (!row.has(clipAudio)) row.set(clipAudio, align(attempt, prepare(clipAudio, cfg, [1]), cfg.warps));
    return row.get(clipAudio)!;
  };
  return (audio, target, { tolerance }) => {
    const refs = asArray(target.reference);
    if (!refs.length) throw new Error('template scorer: the target needs a reference recording (target.reference)');
    const attempt = prepare(audio, cfg, cfg.warps);
    const empty = (why: string): MatchResult => ({ score: 0, pass: false, units: [], detail: { why } });
    if (attempt.to - attempt.from + 1 < cfg.minSpeechFrames) return empty('no speech heard');
    const toRefs = refs.map((r) => ({ ref: prepare(r, cfg, [1]), a: alignOnce(audio, attempt, r) })).filter((x): x is { ref: Prepared; a: NonNullable<typeof x.a> } => !!x.a);
    if (!toRefs.length) return empty('reference has no speech');
    const { a: best, ref } = toRefs.reduce((b, x) => (x.a.cost < b.a.cost ? x : b));
    const compCosts = asArray(target.competitors)
      .map((c) => alignOnce(audio, attempt, c)?.cost)
      .filter((c): c is number => c !== undefined && Number.isFinite(c))
      .sort((p, q) => p - q);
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
    const units = unitScores(specs, best, ref, attempt, acoustic, cfg, tolerance, target);
    const toneScores = units.filter((u) => u.kind === 'syllable' && u.heard !== undefined).map((u) => u.detailTone!);
    const tone = toneScores.length ? toneScores.reduce((s, v) => s + v, 0) / toneScores.length : null;
    const total = tone === null ? acoustic : (1 - cfg.toneWeight) * acoustic + cfg.toneWeight * tone;
    detail.acoustic = acoustic;
    if (tone !== null) detail.tone = tone;
    const score = clamp01(total);
    return { score, pass: score >= cfg.passBase - cfg.passSpan * tolerance, units: units.map(({ detailTone: _d, ...u }) => u), detail };
  };
}

type UnitOut = UnitScore & { detailTone?: number };

/** Per-unit scores: the reference's speech span is cut into equal parts, the DTW path says which attempt frames answer each. */
function unitScores(
  specs: ReturnType<typeof unitsOf>,
  best: NonNullable<ReturnType<typeof align>>,
  ref: Prepared,
  attempt: Prepared,
  acoustic: number,
  cfg: TemplateConfig,
  tolerance: number,
  target: Target,
): UnitOut[] {
  if (specs.length <= 1) return specs.map((s) => ({ label: s.label, kind: s.kind, score: acoustic }));
  const n = specs.length;
  const refLen = best.path[best.path.length - 1]![0] >= 0 ? ref.feats.get(1)!.length : 0;
  const costs = best.stepCost;
  const globalMed = median(costs);
  const isZh = (target.lang ?? '').toLowerCase().startsWith('zh');
  const expectedTones = isZh && target.text ? spokenTones(parsePinyin(target.text), target.hanzi) : [];
  return specs.map((s, u) => {
    const a = Math.floor((u * refLen) / n);
    const b = Math.floor(((u + 1) * refLen) / n);
    const steps = best.path.map((p, k) => [p, k] as const).filter(([[, j]]) => j >= a && j < b);
    const unitCost = steps.length ? steps.reduce((s0, [, k]) => s0 + costs[k]!, 0) / steps.length : globalMed;
    // A unit's acoustic score: the whole-word score, moved by how its own cost compares with the word's median.
    const rel = globalMed > 0 ? unitCost / globalMed : 1;
    const base = clamp01(acoustic * (1.15 - 0.15 * rel) - Math.max(0, rel - 1.4) * 0.3);
    const out: UnitOut = { label: s.label, kind: s.kind, score: base };
    if (isZh && s.tone && steps.length) {
      const frameOf = (j: number) => ref.from + j;
      const attFrames = steps.map(([[i]]) => attempt.from + i);
      const att = contour(attempt.st, Math.min(...attFrames), Math.max(...attFrames) + 1);
      const refC = contour(ref.st, frameOf(a), frameOf(b));
      const exp = s.tone >= 1 && s.tone <= 4 ? TONE_SHAPES[expectedTones[u] ?? s.tone] : undefined;
      if (att && s.tone <= 4) {
        const dist = refC ? contourDistance(att, refC) : exp ? contourDistance(att.map((v) => v - att.reduce((p, q) => p + q, 0) / att.length), exp) : null;
        if (dist !== null) {
          const ts = clamp01(Math.exp(-dist / (cfg.toneScale + cfg.toneSpan * tolerance)));
          out.detailTone = ts;
          out.expected = `tone ${expectedTones[u] ?? s.tone}`;
          out.heard = `tone ${classifyTone(att).tone}`;
          out.score = clamp01(0.6 * base + 0.4 * ts);
        }
      }
    }
    return out;
  });
}
