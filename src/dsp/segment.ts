/**
 * Cut a stretch of speech into `n` units (syllables, morae) where the boundaries are likely: at
 * energy valleys (and, if weighted, at fast spectral change), with a prior that units are of
 * similar length (morae are near-isochronous; Mandarin syllables roughly so). A small dynamic
 * programme over cut positions; no model. Used on the REFERENCE clip, whose units the DTW path then
 * carries over to the attempt. On the TTS evaluation set, energy alone did better than energy plus
 * spectral change, so the scorer's default weight for change is 0.
 */

export interface SegmentOptions {
  /** Weight of the equal-length prior. Default 1.5. */
  lengthPrior?: number;
  /** Shortest unit, frames. Default 3. */
  minLength?: number;
}

const zscore = (xs: number[]) => {
  const m = xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length);
  const sd = Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, xs.length)) || 1;
  return xs.map((v) => (v - m) / sd);
};

/**
 * How good a boundary each frame is (lower is better): z-scored log energy minus z-scored spectral
 * change. `energy` is per-frame RMS, `feats` per-frame features (their first `dims` columns are used
 * for the change).
 */
export function boundaryCost(energy: ArrayLike<number>, feats: Float64Array[], { change = 1, dims = 12 }: { change?: number; dims?: number } = {}): number[] {
  const n = feats.length;
  const logE = Array.from({ length: n }, (_, f) => Math.log((energy[f] ?? 0) + 1e-6));
  if (!change) return zscore(logE);
  const delta = Array.from({ length: n }, (_, f) => {
    const a = feats[Math.max(0, f - 1)]!;
    const b = feats[Math.min(n - 1, f + 1)]!;
    let s = 0;
    for (let k = 0; k < Math.min(dims, a.length); k++) s += (b[k]! - a[k]!) ** 2;
    return Math.sqrt(s);
  });
  const e = zscore(logE);
  const d = zscore(delta);
  return e.map((v, f) => v - change * d[f]!);
}

/**
 * `n` units over frames `0..cost.length`: returns the `n + 1` edges (first 0, last `cost.length`).
 * Minimises the sum of `cost` at the n-1 cuts plus `lengthPrior` x the squared relative deviation of
 * each unit's length from the mean. Falls back to equal parts when the stretch is too short.
 */
export function segment(cost: readonly number[], n: number, { lengthPrior = 1.5, minLength = 3 }: SegmentOptions = {}): number[] {
  const L = cost.length;
  const equal = () => Array.from({ length: n + 1 }, (_, k) => Math.round((k * L) / n));
  if (n <= 1) return [0, L];
  if (L < n * minLength) return equal();
  const mean = L / n;
  const lenPenalty = (len: number) => lengthPrior * ((len - mean) / mean) ** 2;
  // best[k][t]: lowest cost of cutting frames [0, t) into k units, the k-th ending at t.
  const INF = Infinity;
  const best = Array.from({ length: n + 1 }, () => new Float64Array(L + 1).fill(INF));
  const from = Array.from({ length: n + 1 }, () => new Int32Array(L + 1).fill(-1));
  best[0]![0] = 0;
  for (let k = 1; k <= n; k++) {
    for (let t = k * minLength; t <= L - (n - k) * minLength; t++) {
      const cut = k < n ? cost[t]! : 0; // the last unit ends at L, no cut cost
      for (let s = (k - 1) * minLength; s <= t - minLength; s++) {
        const prev = best[k - 1]![s]!;
        if (prev === INF) continue;
        const v = prev + lenPenalty(t - s) + cut;
        if (v < best[k]![t]!) {
          best[k]![t] = v;
          from[k]![t] = s;
        }
      }
    }
  }
  if (best[n]![L] === INF) return equal();
  const edges = [L];
  for (let k = n, t = L; k > 0; k--) {
    t = from[k]![t]!;
    edges.push(t);
  }
  return edges.reverse();
}
