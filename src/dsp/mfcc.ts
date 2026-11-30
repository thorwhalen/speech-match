/**
 * MFCCs with deltas, normalised per utterance (mean and variance), on an optionally WARPED mel
 * filterbank. The warp (vocal-tract-length normalisation, VTLN, done the cheap way: scaling the
 * filter frequencies by `alpha`) is what lets a man's attempt match a woman's reference: the
 * template scorer tries a few warps and keeps the best.
 */
import { createFft, type Fft } from './fft';
import { frameCount, type FrameGrid } from './frames';

export interface MfccOptions {
  /** Mel filters. Default 26. */
  filters?: number;
  /** Cepstra kept AFTER dropping c0 (energy). Default 12. */
  coeffs?: number;
  /** Frequency range of the filterbank, Hz. Default 80..7000. */
  fmin?: number;
  fmax?: number;
  /** Frequency warp (VTLN). Default 1. */
  alpha?: number;
  /** Append first differences. Default true. */
  deltas?: boolean;
}

const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
const imel = (m: number) => 700 * (10 ** (m / 2595) - 1);

const plans = new Map<number, Fft>();
const fftOf = (n: number) => plans.get(n) ?? (plans.set(n, createFft(n)), plans.get(n)!);

/** Triangular filters, each a list of [bin, weight]. Centres are on the mel scale, then scaled by `alpha`. */
function filterbank(nfft: number, sampleRate: number, filters: number, fmin: number, fmax: number, alpha: number): Array<Array<[number, number]>> {
  const nyq = sampleRate / 2;
  const mmin = mel(fmin);
  const mmax = mel(fmax);
  const edges = Array.from({ length: filters + 2 }, (_, i) => Math.min(nyq, imel(mmin + ((mmax - mmin) * i) / (filters + 1)) * alpha));
  const binHz = sampleRate / nfft;
  const bank: Array<Array<[number, number]>> = [];
  for (let m = 1; m <= filters; m++) {
    const [lo, c, hi] = [edges[m - 1]!, edges[m]!, edges[m + 1]!];
    const row: Array<[number, number]> = [];
    for (let b = Math.floor(lo / binHz); b <= Math.ceil(hi / binHz) && b <= nfft / 2; b++) {
      const f = b * binHz;
      const w = f <= c ? (f - lo) / Math.max(1e-9, c - lo) : (hi - f) / Math.max(1e-9, hi - c);
      if (w > 0) row.push([b, w]);
    }
    bank.push(row);
  }
  return bank;
}

/** Feature matrix, one Float64Array per frame, for frames `from..to` (inclusive) of `x`. */
export function mfcc(x: Float32Array, sampleRate: number, grid: FrameGrid, opts: MfccOptions & { from?: number; to?: number } = {}): Float64Array[] {
  const { filters = 26, coeffs = 12, fmin = 80, fmax = 7000, alpha = 1, deltas = true } = opts;
  const total = frameCount(x.length, grid);
  const from = Math.max(0, opts.from ?? 0);
  const to = Math.min(total - 1, opts.to ?? total - 1);
  let nfft = 1;
  while (nfft < grid.win) nfft <<= 1;
  const fft = fftOf(nfft);
  const bank = filterbank(nfft, sampleRate, filters, fmin, fmax, alpha);
  const hamming = Float64Array.from({ length: grid.win }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (grid.win - 1)));
  // DCT-II rows 1..coeffs (c0 dropped: loudness is not identity).
  const dct = Array.from({ length: coeffs }, (_, k) => Float64Array.from({ length: filters }, (_, m) => Math.cos((Math.PI * (k + 1) * (m + 0.5)) / filters)));
  const lifter = Float64Array.from({ length: coeffs }, (_, k) => 1 + 11 * Math.sin((Math.PI * (k + 1)) / 22));
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  const logE = new Float64Array(filters);
  const rows: Float64Array[] = [];
  for (let f = from; f <= to; f++) {
    re.fill(0);
    im.fill(0);
    const s = f * grid.hop;
    let prev = s > 0 ? x[s - 1]! : 0;
    for (let i = 0; i < grid.win; i++) {
      const v = x[s + i] ?? 0;
      re[i] = (v - 0.97 * prev) * hamming[i]!; // pre-emphasis, then window
      prev = v;
    }
    fft.transform(re, im);
    for (let m = 0; m < filters; m++) {
      let e = 0;
      for (const [b, w] of bank[m]!) e += w * (re[b]! * re[b]! + im[b]! * im[b]!);
      logE[m] = Math.log(e + 1e-10);
    }
    const row = new Float64Array(coeffs);
    for (let k = 0; k < coeffs; k++) {
      let c = 0;
      for (let m = 0; m < filters; m++) c += dct[k]![m]! * logE[m]!;
      row[k] = c * lifter[k]!;
    }
    rows.push(row);
  }
  const out = deltas ? withDeltas(rows) : rows;
  return cmvn(out);
}

/** Append the regression delta over +-2 frames. */
function withDeltas(rows: Float64Array[]): Float64Array[] {
  const n = rows.length;
  const d = rows[0]?.length ?? 0;
  return rows.map((r, t) => {
    const out = new Float64Array(2 * d);
    out.set(r, 0);
    for (let k = 0; k < d; k++) {
      let num = 0;
      for (let j = 1; j <= 2; j++) num += j * ((rows[Math.min(n - 1, t + j)]![k]!) - (rows[Math.max(0, t - j)]![k]!));
      out[d + k] = num / 10;
    }
    return out;
  });
}

/** Mean and variance normalisation over the utterance: removes the channel (microphone, room) and most of the speaker's level. */
export function cmvn(rows: Float64Array[]): Float64Array[] {
  const n = rows.length;
  if (!n) return rows;
  const d = rows[0]!.length;
  const mean = new Float64Array(d);
  const sd = new Float64Array(d);
  for (const r of rows) for (let k = 0; k < d; k++) mean[k] = mean[k]! + r[k]! / n;
  for (const r of rows) for (let k = 0; k < d; k++) sd[k] = sd[k]! + (r[k]! - mean[k]!) ** 2 / n;
  for (let k = 0; k < d; k++) sd[k] = Math.sqrt(sd[k]!) + 1e-6;
  return rows.map((r) => r.map((v, k) => (v - mean[k]!) / sd[k]!));
}
