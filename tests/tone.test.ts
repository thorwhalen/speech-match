/** The learned tone classifier's trainer and features, and the shared syllable tone score. */
import { describe, expect, it } from 'vitest';
import { TONE_SHAPES } from '../src/dsp/tone';
import { fitToneModel, toneFeatures, toneProbs } from '../src/dsp/tone-learned';
import { scoreTone } from '../src/dsp/tone-score';

let s = 7;
const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31), s / 2 ** 31 - 0.5);
const noisy = (tone: number, level = 0) => TONE_SHAPES[tone]!.map((v) => v + level + rnd() * 1.2);

describe('toneFeatures', () => {
  it('reads level, slope and curvature', () => {
    const f = toneFeatures([0, 1, 2, 3, 4, 5]);
    expect(f.slice(0, 6)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(f[6]).toBeCloseTo(5, 6); // slope per contour length
    expect(f[7]).toBeCloseTo(0, 6); // a line has no curvature
    expect(f[8]).toBe(5); // range
    expect(f[10]).toBe(5); // net rise
    expect(toneFeatures([2, 0, -1, -1, 0, 2])[7]).toBeGreaterThan(0); // a dip curves up
    expect(() => toneFeatures([1, 2, 3])).toThrow('6 contour points');
  });
});

describe('fitToneModel', () => {
  it('learns noisy textbook tones well enough to tell them apart', () => {
    const X: number[][] = [];
    const y: number[] = [];
    for (let i = 0; i < 400; i++) {
      const t = 1 + (i % 4);
      X.push(noisy(t, t === 3 ? -1.5 : t === 1 ? 1 : 0));
      y.push(t);
    }
    const m = fitToneModel(X, y, { iterations: 800 });
    let right = 0;
    for (let i = 0; i < 200; i++) {
      const t = 1 + (i % 4);
      const p = toneProbs(noisy(t, t === 3 ? -1.5 : t === 1 ? 1 : 0), m);
      if (p.indexOf(Math.max(...p)) + 1 === t) right++;
    }
    expect(right / 200).toBeGreaterThan(0.9);
    const p = toneProbs(TONE_SHAPES[4]!, m);
    expect(p.reduce((a, v) => a + v, 0)).toBeCloseTo(1, 9);
  });
});

describe('scoreTone', () => {
  const opts = { scale: 1.6, span: 3, tolerance: 0.5 };
  it('contour: the same contour scores 1, another tone lower', () => {
    const same = scoreTone({ attempt: TONE_SHAPES[4]!, reference: TONE_SHAPES[4]!, expected: 4 }, { ...opts, method: 'contour' })!;
    const other = scoreTone({ attempt: TONE_SHAPES[2]!, reference: TONE_SHAPES[4]!, expected: 4 }, { ...opts, method: 'contour' })!;
    expect(same.score).toBeCloseTo(1, 9);
    expect(same.heard).toBe(4);
    expect(other.score).toBeLessThan(0.5);
    expect(other.heard).toBe(2);
  });

  it('learned: agreement with the reference, or the probability of the expected tone', () => {
    const m = fitToneModel([1, 2, 3, 4, 1, 2, 3, 4].map((t) => TONE_SHAPES[t]!), [1, 2, 3, 4, 1, 2, 3, 4], { iterations: 500 });
    const same = scoreTone({ attempt: TONE_SHAPES[2]!, reference: TONE_SHAPES[2]!, expected: 2 }, { ...opts, method: 'learned', model: m })!;
    const other = scoreTone({ attempt: TONE_SHAPES[4]!, reference: TONE_SHAPES[2]!, expected: 2 }, { ...opts, method: 'learned', model: m })!;
    expect(same.score).toBeGreaterThan(0.9);
    expect(other.score).toBeLessThan(same.score);
    expect(other.heard).toBe(4);
    const textbook = scoreTone({ attempt: TONE_SHAPES[3]!, expected: 3 }, { ...opts, method: 'learned', model: m })!;
    expect(textbook.score).toBeGreaterThan(0.8);
  });

  it('neutral tone without a reference: short and stepping the right way', () => {
    const afterFourth = { contour: TONE_SHAPES[4]!, tone: 4 }; // ends low: a neutral after it should be lower still
    const good = scoreTone({ attempt: [-5, -5.2, -5.4, -5.5, -5.6, -5.7], expected: 5, previous: afterFourth, relativeDuration: 0.6 }, { ...opts, method: 'contour' })!;
    const bad = scoreTone({ attempt: [1, 1.5, 2, 2.5, 3, 3.5], expected: 5, previous: afterFourth, relativeDuration: 1.5 }, { ...opts, method: 'contour' })!;
    expect(good.heard).toBe(5);
    expect(good.score).toBeGreaterThan(0.8);
    expect(bad.score).toBeLessThan(0.3);
    const afterThird = scoreTone({ attempt: [2, 2, 2, 2, 2, 2], expected: 5, previous: { contour: TONE_SHAPES[3]!, tone: 3 }, relativeDuration: 0.6 }, { ...opts, method: 'contour' })!;
    expect(afterThird.heard).toBe(5); // up after a third tone
    expect(scoreTone({ attempt: [0, 0, 0, 0, 0, 0], expected: 5 }, { ...opts, method: 'contour' })).toBeNull(); // nothing to judge it by
  });
});
