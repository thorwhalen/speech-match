/** Resampling and level helpers (pure; the browser module decodes and resamples with Web Audio instead when it can). */
import type { Audio } from '../types';

/** Linear-interpolation resampler with a crude box low-pass when downsampling. Good enough for speech features at 16 kHz. */
export function resample(audio: Audio, rate: number): Audio {
  const { samples, sampleRate } = audio;
  if (sampleRate === rate) return audio;
  const ratio = sampleRate / rate;
  let src = samples;
  if (ratio > 1) {
    // Box filter over `ratio` samples before decimating, so content above the new Nyquist is attenuated.
    const k = Math.max(1, Math.round(ratio));
    src = new Float32Array(samples.length);
    let acc = 0;
    for (let i = 0; i < samples.length; i++) {
      acc += samples[i]!;
      if (i >= k) acc -= samples[i - k]!;
      src[i] = acc / Math.min(k, i + 1);
    }
  }
  const n = Math.floor(samples.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = (src[j] ?? 0) * (1 - f) + (src[j + 1] ?? src[j] ?? 0) * f;
  }
  return { samples: out, sampleRate: rate };
}

/** Peak-normalise to `peak` (default 0.9); silence stays silence. */
export function normalise(samples: Float32Array, peak = 0.9): Float32Array {
  let m = 0;
  for (const s of samples) m = Math.max(m, Math.abs(s));
  if (m < 1e-9) return samples;
  const g = peak / m;
  return samples.map((s) => s * g);
}
