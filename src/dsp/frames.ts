/** Framing: the analysis grid every feature shares (25 ms windows, 10 ms hop at 16 kHz by default). */

export interface FrameGrid {
  /** Window length, samples. */
  win: number;
  /** Hop, samples. */
  hop: number;
}

export const gridFor = (sampleRate: number, winMs = 25, hopMs = 10): FrameGrid => ({
  win: Math.round((sampleRate * winMs) / 1000),
  hop: Math.round((sampleRate * hopMs) / 1000),
});

export const frameCount = (n: number, { win, hop }: FrameGrid) => (n < win ? (n > 0 ? 1 : 0) : 1 + Math.floor((n - win) / hop));

/** Root mean square of each frame. */
export function frameRms(x: Float32Array, grid: FrameGrid): Float64Array {
  const n = frameCount(x.length, grid);
  const out = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    const s = f * grid.hop;
    const end = Math.min(x.length, s + grid.win);
    for (let i = s; i < end; i++) e += x[i]! * x[i]!;
    out[f] = Math.sqrt(e / Math.max(1, end - s));
  }
  return out;
}
