import { describe, expect, it } from 'vitest';
import { score } from '../src';
import { classifyTone, contour, semitoneTrack } from '../src/dsp/tone';
import { pitchTrack } from '../src/dsp/yin';
import { synth } from './synth';

const A = { from: [700, 1200], to: [700, 1200], f0: [140, 140] } as const;
const B = { from: [300, 2300], to: [300, 2300], f0: [140, 140] } as const;
const C = { from: [700, 1200], to: [300, 2300], f0: [140, 140] } as const;
const mk = (v: typeof A | typeof B | typeof C, f0?: [number, number]) => synth({ from: [...v.from], to: [...v.to], f0: f0 ?? [...v.f0] });

describe('score', () => {
  const competitors = [mk(B), mk(C)];
  it('scores the same word (another voice) high and another word low', async () => {
    const attempt = synth({ from: [750, 1300], to: [750, 1300], f0: [210, 210] }); // a higher voice saying A
    const right = await score(attempt, { reference: mk(A), competitors });
    const wrong = await score(attempt, { reference: mk(B), competitors: [mk(A), mk(C)] });
    expect(right.score).toBeGreaterThan(0.7);
    expect(wrong.score).toBeLessThan(0.3);
    expect(right.pass).toBe(true);
  });
  it('is more forgiving as tolerance rises', async () => {
    const attempt = mk(C);
    const strict = await score(attempt, { reference: mk(A), competitors: [mk(B)] }, { tolerance: 0 });
    const loose = await score(attempt, { reference: mk(A), competitors: [mk(B)] }, { tolerance: 1 });
    expect(loose.score).toBeGreaterThanOrEqual(strict.score);
  });
  it('gives 0 for silence and rejects bad arguments', async () => {
    const silence = { samples: new Float32Array(16000), sampleRate: 16000 };
    expect((await score(silence, { reference: mk(A) })).score).toBe(0);
    await expect(score(mk(A), { reference: mk(A) }, { tolerance: 2 })).rejects.toThrow(/tolerance/);
    await expect(score(mk(A), {})).rejects.toThrow(/reference/);
  });
  it('accepts an injected scorer', async () => {
    const r = await score(mk(A), {}, { scorer: () => ({ score: 0.42, pass: false, units: [], detail: {} }) });
    expect(r.score).toBe(0.42);
  });
  it('splits a two-syllable target into units and reads the tones', async () => {
    const ref = synth({ from: [700, 1200], to: [700, 1200], f0: [120, 120], seconds: 0.5 });
    const r = await score(ref, { text: 'ma1 ma1', lang: 'zh', reference: ref, competitors: [mk(B)] });
    expect(r.units).toHaveLength(2);
    expect(r.units[0]).toMatchObject({ label: 'ma1', kind: 'syllable' });
  });
});

describe('tone contours', () => {
  it('classifies a rising and a falling glide', () => {
    const sr = 16000;
    const rising = synth({ from: [700, 1200], to: [700, 1200], f0: [110, 165] });
    const falling = synth({ from: [700, 1200], to: [700, 1200], f0: [165, 100] });
    const tone = (a: typeof rising) => {
      const st = semitoneTrack(pitchTrack(a.samples, sr, 160, Math.floor(a.samples.length / 160) - 6));
      const c = contour(st, 0, st.length)!;
      return classifyTone(c).tone;
    };
    expect(tone(rising)).toBe(2);
    expect(tone(falling)).toBe(4);
  });
});
