/**
 * Monophonic pitch by YIN (de Cheveigné and Kawahara, 2002). Ported from @thoremin/sdk's
 * `audio/pitch.ts` (same author; not consumable from here: it is a private workspace package).
 * The cumulative-mean-normalised difference d'(tau), the FIRST dip under the threshold (keeps it
 * off the octave below), refined by a parabola. Clarity = 1 - d'(tau).
 */

export interface PitchEstimate {
  f0: number | null;
  clarity: number;
  rms: number;
}

export interface YinOptions {
  threshold?: number;
  minHz?: number;
  maxHz?: number;
  minRms?: number;
}

export function yin(x: ArrayLike<number>, sampleRate: number, opts: YinOptions = {}, scratch?: Float64Array): PitchEstimate {
  const { threshold = 0.15, minHz = 70, maxHz = 600, minRms = 0.003 } = opts;
  const n = x.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += x[i]! * x[i]!;
  const rms = Math.sqrt(energy / Math.max(1, n));
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz));
  const tauMax = Math.min(Math.floor(sampleRate / minHz), Math.floor(n / 2));
  if (rms < minRms || tauMax <= tauMin + 2) return { f0: null, clarity: 0, rms };
  const w = n - tauMax;
  const dp = scratch && scratch.length >= tauMax + 1 ? scratch : new Float64Array(tauMax + 1);
  dp[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let d = 0;
    for (let j = 0; j < w; j++) {
      const diff = x[j]! - x[j + tau]!;
      d += diff * diff;
    }
    running += d;
    dp[tau] = running > 0 ? (d * tau) / running : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (dp[t]! < threshold) {
      while (t + 1 <= tauMax && dp[t + 1]! < dp[t]!) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    // No dip under the threshold: report the clarity of the deepest INTERIOR local minimum. The lowest d'
    // can sit at the edge of the range (a period longer than tauMax, as 60 Hz hum below minHz), which is
    // no evidence of a period inside it: no interior minimum, clarity 0.
    let best = -1;
    for (let t = tauMin + 1; t < tauMax; t++) if (dp[t]! < dp[t - 1]! && dp[t]! <= dp[t + 1]! && (best < 0 || dp[t]! < dp[best]!)) best = t;
    return { f0: null, clarity: best < 0 ? 0 : Math.max(0, 1 - dp[best]!), rms };
  }
  const clarity = Math.max(0, Math.min(1, 1 - dp[tau]!));
  let refined = tau;
  if (tau > 1 && tau < tauMax) {
    const a = dp[tau - 1]!;
    const b = dp[tau]!;
    const c = dp[tau + 1]!;
    const den = a - 2 * b + c;
    if (den > 0) refined = tau + (a - c) / (2 * den);
  }
  return { f0: sampleRate / refined, clarity, rms };
}

/** F0 per frame on the shared grid (frame f is centred at f*hop + win/2), window long enough for `minHz`. */
export function pitchTrack(x: Float32Array, sampleRate: number, hop: number, frames: number, opts: YinOptions = {}): PitchEstimate[] {
  const minHz = opts.minHz ?? 70;
  const win = Math.ceil((2 * sampleRate) / minHz);
  const scratch = new Float64Array(Math.ceil(sampleRate / minHz) + 2);
  const half = Math.round(hop * 1.25); // centre of a 25 ms window at a 10 ms hop
  const out: PitchEstimate[] = [];
  for (let f = 0; f < frames; f++) {
    const c = f * hop + half;
    const s = Math.max(0, Math.min(x.length - win, c - Math.floor(win / 2)));
    out.push(s < 0 ? { f0: null, clarity: 0, rms: 0 } : yin(x.subarray(s, s + win), sampleRate, opts, scratch));
  }
  return out;
}
