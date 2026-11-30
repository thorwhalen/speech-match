/**
 * Mandarin tone contours: F0 in semitones relative to the speaker's own median (so a child, a
 * woman and a man compare), a fixed-length contour per syllable, a distance between contours,
 * and a textbook-shape classifier for when there is no recording of the teacher to compare with.
 */
import type { PitchEstimate } from './yin';

export const CONTOUR_POINTS = 6;

/** Semitones above the median voiced pitch; `null` where unvoiced. Voiced = pitch found and clear enough. */
export function semitoneTrack(track: PitchEstimate[], { minClarity = 0.6 }: { minClarity?: number } = {}): Array<number | null> {
  const hz = track.filter((p) => p.f0 !== null && p.clarity >= minClarity).map((p) => p.f0!).sort((a, b) => a - b);
  if (!hz.length) return track.map(() => null);
  const med = hz[Math.floor(hz.length / 2)]!;
  return track.map((p) => (p.f0 !== null && p.clarity >= minClarity ? 12 * Math.log2(p.f0 / med) : null));
}

/** `CONTOUR_POINTS` samples of the voiced part of `st[from..to)` (linear interpolation across gaps); null when under 3 voiced frames. */
export function contour(st: Array<number | null>, from: number, to: number): number[] | null {
  const pts: Array<[number, number]> = [];
  for (let i = Math.max(0, from); i < Math.min(st.length, to); i++) if (st[i] !== null) pts.push([i, st[i]!]);
  if (pts.length < 3) return null;
  const out: number[] = [];
  for (let k = 0; k < CONTOUR_POINTS; k++) {
    const x = pts[0]![0] + ((pts[pts.length - 1]![0] - pts[0]![0]) * k) / (CONTOUR_POINTS - 1);
    let j = 0;
    while (j < pts.length - 2 && pts[j + 1]![0] < x) j++;
    const [x0, y0] = pts[j]!;
    const [x1, y1] = pts[j + 1]!;
    out.push(x1 === x0 ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0));
  }
  return out;
}

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const centred = (a: number[]) => {
  const m = mean(a);
  return a.map((v) => v - m);
};

/** Mean absolute difference in semitones: the SHAPE (mean removed) plus half the difference of level. */
export function contourDistance(a: number[], b: number[]): number {
  const ca = centred(a);
  const cb = centred(b);
  const shape = mean(ca.map((v, i) => Math.abs(v - cb[i]!)));
  return shape + 0.5 * Math.abs(mean(a) - mean(b));
}

/** Textbook shapes (semitones, mean removed; a pitch range of about 6 st for a spoken tone). */
export const TONE_SHAPES: Record<number, number[]> = {
  1: [0, 0, 0, 0, 0, 0],
  2: [-2.5, -1.7, -0.6, 0.7, 1.7, 2.5],
  3: [0.8, -0.6, -1.6, -1.6, -0.4, 1.4],
  4: [3, 2.4, 1.2, -0.5, -2.4, -3.7],
};

/** The tone (1..4) whose textbook shape is nearest the contour's shape, and its distance. */
export function classifyTone(c: number[]): { tone: number; distance: number } {
  const cc = centred(c);
  let best = { tone: 1, distance: Infinity };
  for (const [t, shape] of Object.entries(TONE_SHAPES)) {
    const d = mean(cc.map((v, i) => Math.abs(v - shape[i]!)));
    if (d < best.distance) best = { tone: Number(t), distance: d };
  }
  return best;
}
