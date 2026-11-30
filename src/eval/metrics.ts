/**
 * Detection metrics over scores, pure: ROC area (the probability that a random positive outscores
 * a random negative), and the equal error rate. The vocabulary is the
 * speaker-verification one: a "positive" is an attempt at the target word, a "negative" is not.
 */

/** Area under the ROC curve, by the Mann-Whitney statistic (ties count half). NaN when either side is empty. */
export function auc(positives: readonly number[], negatives: readonly number[]): number {
  if (!positives.length || !negatives.length) return NaN;
  const all = [...positives.map((s) => [s, 1] as const), ...negatives.map((s) => [s, 0] as const)].sort((a, b) => a[0] - b[0]);
  // Average ranks over ties, then the rank-sum of the positives.
  let rankSum = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1]![0] === all[i]![0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (all[k]![1] === 1) rankSum += avg;
    i = j + 1;
  }
  const p = positives.length;
  return (rankSum - (p * (p + 1)) / 2) / (p * negatives.length);
}

/**
 * Equal error rate: the threshold where the miss rate (positives below it) equals the false-pass
 * rate (negatives at or above it), and that rate. Thresholds are swept over the observed scores.
 */
export function eer(positives: readonly number[], negatives: readonly number[]): { rate: number; threshold: number } {
  if (!positives.length || !negatives.length) return { rate: NaN, threshold: NaN };
  const candidates = [...new Set([...positives, ...negatives, 0, 1, Infinity])].sort((a, b) => a - b);
  let best = { rate: 1, threshold: NaN, gap: Infinity };
  for (const t of candidates) {
    const miss = positives.filter((s) => s < t).length / positives.length;
    const fa = negatives.filter((s) => s >= t).length / negatives.length;
    const gap = Math.abs(miss - fa);
    if (gap < best.gap) best = { rate: (miss + fa) / 2, threshold: t, gap };
  }
  return { rate: best.rate, threshold: best.threshold };
}

/** Round for reports: 3 decimals, NaN kept. */
export const r3 = (v: number) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v);
