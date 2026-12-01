/** Test helper: synthetic "words": a harmonic source with a pitch contour through two formants that move over time. */
import { seededRandom } from '../src/eval/degrade';
import type { Audio } from '../src/types';

export interface Voice {
  /** Formant (F1,F2) at the start and end, Hz. */
  from: [number, number];
  to: [number, number];
  /** Pitch at the start and end, Hz (linear in semitones). */
  f0: [number, number];
  seconds?: number;
}

export function synth({ from, to, f0, seconds = 0.5 }: Voice, sampleRate = 16000, lead = 0.2): Audio {
  // Seeded: the same voice is the same audio on every run (unseeded noise made the scorer tests flaky).
  const rnd = seededRandom(Math.round(f0[0] * 1000 + f0[1] * 7 + from[0] * 3 + from[1] + to[0] * 5 + to[1] * 11 + seconds * 100));
  const n = Math.round(seconds * sampleRate);
  const pad = Math.round(lead * sampleRate);
  const out = new Float32Array(n + 2 * pad);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const f = f0[0] * 2 ** ((u * 12 * Math.log2(f0[1] / f0[0])) / 12);
    phase += (2 * Math.PI * f) / sampleRate;
    const f1 = from[0] + (to[0] - from[0]) * u;
    const f2 = from[1] + (to[1] - from[1]) * u;
    let s = 0;
    for (let h = 1; h * f < 5000; h++) {
      // amplitude of harmonic h: two resonance bumps (Gaussian in frequency) over a 1/h tilt
      const hz = h * f;
      s += (Math.exp(-(((hz - f1) / 120) ** 2)) + 0.6 * Math.exp(-(((hz - f2) / 200) ** 2)) + 0.02) / h * Math.sin(h * phase);
    }
    const env = Math.min(1, i / 400, (n - i) / 400);
    out[pad + i] = 0.2 * s * env + (rnd() - 0.5) * 0.002;
  }
  return { samples: out, sampleRate };
}
