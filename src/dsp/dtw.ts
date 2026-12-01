/**
 * Dynamic time warping between two feature sequences (Euclidean frame distance by default, steps
 * (1,0) (0,1) (1,1), a Sakoe-Chiba band). Returns the mean cost along the path and the path
 * itself, so a caller can read the cost over any span of either sequence.
 */

export interface DtwResult {
  /** Total path cost divided by path length. */
  cost: number;
  /** Aligned pairs [i in a, j in b], from start to end. */
  path: Array<[number, number]>;
  /** Frame distance of each path step. */
  stepCost: number[];
}

export const frameDistance = (a: Float64Array, b: Float64Array) => {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += (a[k]! - b[k]!) ** 2;
  return Math.sqrt(s / a.length);
};

export type FrameDistance = (a: Float64Array, b: Float64Array) => number;

export function dtw(a: Float64Array[], b: Float64Array[], { band = 0.4, distance = frameDistance }: { band?: number; distance?: FrameDistance } = {}): DtwResult {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return { cost: Infinity, path: [], stepCost: [] };
  // The band is relative to the longer sequence, and always wide enough to reach the corner.
  const w = Math.max(Math.abs(n - m) + 2, Math.ceil(band * Math.max(n, m)));
  const INF = Infinity;
  const D = new Float64Array(n * m).fill(INF);
  const L = new Uint32Array(n * m); // path length, for the mean
  const local = new Float64Array(n * m).fill(INF);
  for (let i = 0; i < n; i++) {
    const jc = Math.round((i * (m - 1)) / Math.max(1, n - 1));
    for (let j = Math.max(0, jc - w); j <= Math.min(m - 1, jc + w); j++) {
      const d = distance(a[i]!, b[j]!);
      local[i * m + j] = d;
      if (i === 0 && j === 0) {
        D[0] = d;
        L[0] = 1;
        continue;
      }
      let best = INF;
      let len = 0;
      const cand = (pi: number, pj: number) => {
        if (pi < 0 || pj < 0) return;
        const v = D[pi * m + pj]!;
        if (v < best) {
          best = v;
          len = L[pi * m + pj]!;
        }
      };
      cand(i - 1, j - 1);
      cand(i - 1, j);
      cand(i, j - 1);
      if (best < INF) {
        D[i * m + j] = best + d;
        L[i * m + j] = len + 1;
      }
    }
  }
  const total = D[n * m - 1]!;
  if (!Number.isFinite(total)) return { cost: Infinity, path: [], stepCost: [] };
  // Backtrack.
  const path: Array<[number, number]> = [];
  let i = n - 1;
  let j = m - 1;
  while (true) {
    path.push([i, j]);
    if (i === 0 && j === 0) break;
    const opts: Array<[number, number]> = [];
    if (i > 0 && j > 0) opts.push([i - 1, j - 1]);
    if (i > 0) opts.push([i - 1, j]);
    if (j > 0) opts.push([i, j - 1]);
    let bi = opts[0]!;
    for (const o of opts) if (D[o[0] * m + o[1]]! < D[bi[0] * m + bi[1]]!) bi = o;
    [i, j] = bi;
  }
  path.reverse();
  return { cost: total / L[n * m - 1]!, path, stepCost: path.map(([p, q]) => local[p * m + q]!) };
}
