import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fbank } from '../src/dsp/fbank';

// Expected rows come from lhotse's own Wav2LogFilterBank (ZIPA's front end) on the same synthetic
// signal; see the fixture's `source` field.
const fixture = JSON.parse(readFileSync(new URL('./fbank-lhotse.json', import.meta.url), 'utf8')) as {
  cases: Array<{ samples: number; frames: number; rows: Record<string, number[]> }>;
};

function signal(n: number, sr = 16000): Float32Array {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    x[i] = 0.3 * Math.sin(2 * Math.PI * (150 * t + 400 * t * t)) + 0.2 * Math.sin(2 * Math.PI * 1800 * t) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t)) + 0.05 * Math.sin(2 * Math.PI * 5100 * t);
  }
  return x;
}

describe('fbank matches lhotse', () => {
  for (const c of fixture.cases) {
    it(`${c.samples} samples`, () => {
      const f = fbank(signal(c.samples));
      expect(f.length).toBe(c.frames);
      let worst = 0;
      for (const [r, want] of Object.entries(c.rows)) {
        const got = f[Number(r)]!;
        want.forEach((v, k) => (worst = Math.max(worst, Math.abs(got[k]! - v))));
      }
      // Log-energies; lhotse computes in float32, this in float64.
      expect(worst).toBeLessThan(2e-3);
    });
  }
});
