/**
 * Kaldi-style log-mel filterbank, matching lhotse's `Fbank` (its `Wav2LogFilterBank`) with
 * `snip_edges=False`, the front end of k2/icefall models such as ZIPA: 25 ms Povey windows every
 * 10 ms, DC removal, pre-emphasis 0.97, a 512-point power spectrum, torchaudio's Kaldi mel banks
 * (20 Hz .. Nyquist-400 Hz), natural log floored at float32 epsilon. Input is the float waveform in
 * [-1, 1] (lhotse does not rescale to 16-bit). Tested against lhotse's output on fixture audio.
 */
import { createFft } from './fft';

export interface FbankOptions {
  sampleRate?: number;
  numFilters?: number;
  frameMs?: number;
  shiftMs?: number;
  preemph?: number;
  lowFreq?: number;
  /** Negative: offset from Nyquist (Kaldi convention). */
  highFreq?: number;
}

const FLOAT32_EPS = 1.1920928955078125e-7;
const mel = (f: number) => 1127 * Math.log(1 + f / 700);

/** Kaldi mel banks as torchaudio builds them: `numFilters` rows of `fftSize/2 + 1` weights. */
export function melBanks(numFilters: number, fftSize: number, sampleRate: number, lowFreq: number, highFreq: number): Float64Array[] {
  const nyquist = sampleRate / 2;
  const high = highFreq <= 0 ? nyquist + highFreq : highFreq;
  const binWidth = sampleRate / fftSize;
  const lo = mel(lowFreq);
  const delta = (mel(high) - lo) / (numFilters + 1);
  const banks: Float64Array[] = [];
  for (let b = 0; b < numFilters; b++) {
    const left = lo + b * delta;
    const center = left + delta;
    const right = center + delta;
    const row = new Float64Array(fftSize / 2 + 1); // the Nyquist bin keeps weight 0, as in torchaudio
    for (let k = 0; k < fftSize / 2; k++) {
      const m = mel(binWidth * k);
      row[k] = Math.max(0, Math.min((m - left) / (center - left), (right - m) / (right - center)));
    }
    banks.push(row);
  }
  return banks;
}

/** Frames x numFilters log-mel energies. */
export function fbank(x: Float32Array, opts: FbankOptions = {}): Float32Array[] {
  const { sampleRate = 16000, numFilters = 80, frameMs = 25, shiftMs = 10, preemph = 0.97, lowFreq = 20, highFreq = -400 } = opts;
  const len = Math.round((sampleRate * frameMs) / 1000);
  const shift = Math.round((sampleRate * shiftMs) / 1000);
  let fftSize = 1;
  while (fftSize < len) fftSize *= 2;
  const n = x.length;
  const frames = Math.floor((n + Math.floor(shift / 2)) / shift);
  if (frames < 1) return [];
  // snip_edges=False: mirror the edges (edge sample included), as lhotse does.
  const padLeft = Math.floor((len - shift) / 2);
  const at = (i: number) => {
    const j = i - padLeft;
    if (j < 0) return x[Math.min(-j - 1, n - 1)] ?? 0;
    if (j >= n) return x[Math.max(2 * n - 1 - j, 0)] ?? 0;
    return x[j]!;
  };
  const win = new Float64Array(len);
  for (let i = 0; i < len; i++) win[i] = Math.pow(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1)), 0.85);
  const banks = melBanks(numFilters, fftSize, sampleRate, lowFreq, highFreq);
  const firstBin = banks.map((row) => row.findIndex((w) => w > 0));
  const lastBin = banks.map((row) => row.length - 1 - [...row].reverse().findIndex((w) => w > 0));
  const fft = createFft(fftSize);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const frame = new Float64Array(len);
  const pow = new Float64Array(fftSize / 2 + 1);
  const out: Float32Array[] = [];
  for (let f = 0; f < frames; f++) {
    let mean = 0;
    for (let i = 0; i < len; i++) mean += frame[i] = at(f * shift + i);
    mean /= len;
    for (let i = 0; i < len; i++) frame[i]! -= mean;
    re.fill(0);
    im.fill(0);
    for (let i = len - 1; i >= 0; i--) re[i] = (frame[i]! - preemph * frame[i > 0 ? i - 1 : 0]!) * win[i]!;
    fft.transform(re, im);
    for (let k = 0; k <= fftSize / 2; k++) pow[k] = re[k]! * re[k]! + im[k]! * im[k]!;
    const row = new Float32Array(numFilters);
    for (let b = 0; b < numFilters; b++) {
      let e = 0;
      const w = banks[b]!;
      for (let k = firstBin[b]!; k <= lastBin[b]!; k++) e += w[k]! * pow[k]!;
      row[b] = Math.log(Math.max(e, FLOAT32_EPS));
    }
    out.push(row);
  }
  return out;
}
