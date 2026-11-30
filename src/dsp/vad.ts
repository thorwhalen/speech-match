/**
 * Where the speech is: an energy detector with a threshold set between the clip's own noise floor
 * and its loud frames (no fixed level, so a quiet phone recording and a loud studio clip both trim).
 */
import { frameRms, type FrameGrid } from './frames';

export interface ActivityOptions {
  /** Where the threshold sits between floor and peak, in dB, 0..1. Default 0.35. */
  between?: number;
  /** Frames kept on each side of the detected span. Default 3 (30 ms at a 10 ms hop). */
  pad?: number;
  /** Absolute floor below which nothing is speech (RMS). Default 0.002 (about -54 dBFS). */
  minRms?: number;
}

export interface Activity {
  /** Per frame: above the threshold. */
  active: Uint8Array;
  /** First and last frame of the speech span (inclusive, padded); `[0, -1]` when there is none. */
  start: number;
  end: number;
  rms: Float64Array;
  threshold: number;
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!;
};

export function activity(x: Float32Array, grid: FrameGrid, opts: ActivityOptions = {}): Activity {
  const { between = 0.35, pad = 3, minRms = 0.002 } = opts;
  const rms = frameRms(x, grid);
  const db = [...rms].map((r) => 20 * Math.log10(r + 1e-9));
  const floor = quantile(db, 0.1);
  const peak = quantile(db, 0.95);
  const thrDb = floor + between * (peak - floor);
  const threshold = Math.max(minRms, 10 ** (thrDb / 20));
  const active = new Uint8Array(rms.length);
  let start = -1;
  let end = -1;
  for (let i = 0; i < rms.length; i++) {
    if (rms[i]! >= threshold) {
      active[i] = 1;
      if (start < 0) start = i;
      end = i;
    }
  }
  if (start < 0) return { active, start: 0, end: -1, rms, threshold };
  return { active, start: Math.max(0, start - pad), end: Math.min(rms.length - 1, end + pad), rms, threshold };
}
