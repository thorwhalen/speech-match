/**
 * A learned tone classifier: multinomial logistic regression from a syllable's pitch contour to
 * P(tone 1..4). Features are the contour's six points (semitones from the speaker's median, so
 * level counts: a third tone sits low), its slope, curvature, range, where its minimum is, and its
 * net rise. The weights ship in `tone-model.ts`, trained on the macOS Mandarin voices by
 * scripts/train-tones.ts on syllables none of the evaluation words use; `fitToneModel` is the trainer.
 */
import { CONTOUR_POINTS } from './tone';
import { TONE_MODEL } from './tone-model';

export interface ToneModel {
  /** Standardisation of the features. */
  mean: number[];
  sd: number[];
  /** Per tone (1..4): weights for the standardised features, then the bias. */
  weights: number[][];
  /** Where the weights came from. */
  trainedOn?: string;
  /** The pair comparison ("are these two contours the same tone?"), a binary logistic regression on `pairFeatures`. */
  pair?: { mean: number[]; sd: number[]; weights: number[] };
}

/** The features `toneProbs` reads, from a `CONTOUR_POINTS`-point contour. */
export function toneFeatures(c: readonly number[]): number[] {
  if (c.length !== CONTOUR_POINTS) throw new Error(`tone features need ${CONTOUR_POINTS} contour points, got ${c.length}`);
  const n = c.length;
  const xs = c.map((_, i) => i / (n - 1) - 0.5);
  const my = c.reduce((s, v) => s + v, 0) / n;
  const sxx = xs.reduce((s, x) => s + x * x, 0);
  const slope = xs.reduce((s, x, i) => s + x * (c[i]! - my), 0) / sxx;
  // Curvature: the quadratic coefficient after removing the line (x^2 centred is orthogonal to x on a symmetric grid).
  const q = xs.map((x) => x * x - sxx / n);
  const curv = q.reduce((s, v, i) => s + v * (c[i]! - my), 0) / q.reduce((s, v) => s + v * v, 0);
  const min = Math.min(...c);
  const max = Math.max(...c);
  const argmin = c.indexOf(min) / (n - 1);
  return [...c, slope, curv, max - min, argmin, c[n - 1]! - c[0]!];
}

/** P(tone 1..4 | contour), as a 4-array. */
export function toneProbs(c: readonly number[], model: ToneModel = TONE_MODEL): number[] {
  const f = toneFeatures(c).map((v, i) => (v - model.mean[i]!) / (model.sd[i]! || 1));
  const z = model.weights.map((w) => f.reduce((s, v, i) => s + v * w[i]!, w[f.length]!));
  const m = Math.max(...z);
  const e = z.map((v) => Math.exp(v - m));
  const sum = e.reduce((s, v) => s + v, 0);
  return e.map((v) => v / sum);
}

export interface FitOptions {
  /** L2 penalty on the weights (not the biases). */
  l2?: number;
  iterations?: number;
  rate?: number;
}

/** Fit a tone model to contours `X` (each `CONTOUR_POINTS` points) with tones `y` in 1..4, by gradient descent on the mean cross-entropy. */
export function fitToneModel(X: readonly (readonly number[])[], y: readonly number[], { l2 = 1e-3, iterations = 2000, rate = 0.5 }: FitOptions = {}): ToneModel {
  if (!X.length || X.length !== y.length) throw new Error('fitToneModel: need as many contours as tones, and at least one');
  const F = X.map((c) => toneFeatures(c));
  const d = F[0]!.length;
  const mean = Array.from({ length: d }, (_, j) => F.reduce((s, f) => s + f[j]!, 0) / F.length);
  const sd = Array.from({ length: d }, (_, j) => Math.sqrt(F.reduce((s, f) => s + (f[j]! - mean[j]!) ** 2, 0) / F.length) || 1);
  const Z = F.map((f) => f.map((v, j) => (v - mean[j]!) / sd[j]!));
  const W = Array.from({ length: 4 }, () => new Array<number>(d + 1).fill(0));
  const model: ToneModel = { mean, sd, weights: W };
  for (let it = 0; it < iterations; it++) {
    const G = W.map(() => new Array<number>(d + 1).fill(0));
    Z.forEach((z, n) => {
      const logits = W.map((w) => z.reduce((s, v, j) => s + v * w[j]!, w[d]!));
      const m = Math.max(...logits);
      const e = logits.map((v) => Math.exp(v - m));
      const sum = e.reduce((s, v) => s + v, 0);
      e.forEach((p, k) => {
        const g = p / sum - (y[n] === k + 1 ? 1 : 0);
        for (let j = 0; j < d; j++) G[k]![j]! += g * z[j]!;
        G[k]![d]! += g;
      });
    });
    for (let k = 0; k < 4; k++) for (let j = 0; j <= d; j++) W[k]![j]! -= rate * (G[k]![j]! / Z.length + (j < d ? l2 * W[k]![j]! : 0));
  }
  return model;
}

/**
 * Features of a contour PAIR (attempt, reference) for "same tone?": point-by-point shape differences
 * (means removed), and the differences of level, slope, curvature and net rise, all as absolute values
 * (the comparison is symmetric), plus how much the two contours' tone distributions overlap.
 */
export function pairFeatures(a: readonly number[], b: readonly number[], model: ToneModel = TONE_MODEL): number[] {
  const fa = toneFeatures(a);
  const fb = toneFeatures(b);
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  const shape = a.map((v, i) => Math.abs(v - ma - (b[i]! - mb)));
  const pa = toneProbs(a, model);
  const pb = toneProbs(b, model);
  const overlap = pa.reduce((s, p, k) => s + Math.sqrt(p * pb[k]!), 0);
  return [...shape, Math.abs(ma - mb), Math.abs(fa[6]! - fb[6]!), Math.abs(fa[7]! - fb[7]!), Math.abs(fa[10]! - fb[10]!), overlap];
}

/** P(same tone | attempt contour, reference contour), from the model's pair comparison; null when the model has none. */
export function sameToneProb(a: readonly number[], b: readonly number[], model: ToneModel = TONE_MODEL): number | null {
  if (!model.pair) return null;
  const { mean, sd, weights } = model.pair;
  const f = pairFeatures(a, b, model).map((v, i) => (v - mean[i]!) / (sd[i]! || 1));
  const z = f.reduce((s, v, i) => s + v * weights[i]!, weights[f.length]!);
  return 1 / (1 + Math.exp(-z));
}

/** Fit the pair comparison: binary logistic regression on standardised `pairFeatures` rows. */
export function fitPairModel(F: readonly (readonly number[])[], same: readonly boolean[], { l2 = 1e-3, iterations = 2000, rate = 0.5 }: FitOptions = {}): NonNullable<ToneModel['pair']> {
  const d = F[0]!.length;
  const mean = Array.from({ length: d }, (_, j) => F.reduce((s, f) => s + f[j]!, 0) / F.length);
  const sd = Array.from({ length: d }, (_, j) => Math.sqrt(F.reduce((s, f) => s + (f[j]! - mean[j]!) ** 2, 0) / F.length) || 1);
  const Z = F.map((f) => f.map((v, j) => (v - mean[j]!) / sd[j]!));
  const w = new Array<number>(d + 1).fill(0);
  for (let it = 0; it < iterations; it++) {
    const g = new Array<number>(d + 1).fill(0);
    Z.forEach((z, n) => {
      const p = 1 / (1 + Math.exp(-z.reduce((s, v, j) => s + v * w[j]!, w[d]!)));
      const e = p - (same[n] ? 1 : 0);
      for (let j = 0; j < d; j++) g[j]! += e * z[j]!;
      g[d]! += e;
    });
    for (let j = 0; j <= d; j++) w[j]! -= rate * (g[j]! / Z.length + (j < d ? l2 * w[j]! : 0));
  }
  return { mean, sd, weights: w };
}
