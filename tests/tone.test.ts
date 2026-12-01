/** The learned tone classifier's trainer and features, and the shared syllable tone score. */
import { describe, expect, it } from 'vitest';
import { TONE_SHAPES } from '../src/dsp/tone';
import { fitToneModel, sameToneProb, toneFeatures, toneProbs } from '../src/dsp/tone-learned';
import { TONE_MODEL } from '../src/dsp/tone-model';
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

  it('the shipped model: consistent dimensions, a symmetric pair comparison that prefers the same tone', () => {
    expect(TONE_MODEL.weights).toHaveLength(4);
    expect(TONE_MODEL.weights.every((w) => w.length === TONE_MODEL.mean.length + 1)).toBe(true);
    expect(TONE_MODEL.pair!.weights.length).toBe(TONE_MODEL.pair!.mean.length + 1);
    const [a, b] = [TONE_SHAPES[4]!, TONE_SHAPES[2]!];
    expect(sameToneProb(a, b)).toBeCloseTo(sameToneProb(b, a)!, 12);
    expect(sameToneProb(a, a)!).toBeGreaterThan(sameToneProb(a, b)!);
    const learned = scoreTone({ attempt: a, reference: a, expected: 4 }, { ...opts, method: 'learned' })!;
    expect(learned.score).toBeCloseTo(Math.pow(sameToneProb(a, a)!, 1 / 2), 9); // the pair comparison, flattened by tolerance 0.5
    const p = toneProbs(TONE_SHAPES[4]!);
    expect(p.indexOf(Math.max(...p)) + 1).toBe(4);
  });

  it('a neutral syllable matching the reference is reported as heard neutral', () => {
    const t = scoreTone({ attempt: [-1, -1.2, -1.4, -1.5, -1.6, -1.7], reference: [-1, -1.2, -1.4, -1.5, -1.6, -1.7], expected: 5 }, { ...opts, method: 'contour' })!;
    expect(t.heard).toBe(5);
  });

  it('neutral tone without a reference: the step direction depends on the previous tone', () => {
    const level = [-4, -4, -4, -4, -4, -4];
    const prev = (tone: number) => ({ contour: [0, 0, 0, 0, 0, -3.5], tone }); // ends at -3.5: the neutral steps down 0.5
    const down = (tone: number) => scoreTone({ attempt: level, expected: 5, previous: prev(tone), relativeDuration: 0.6 }, { ...opts, tolerance: 0, method: 'contour' })!.score;
    expect(down(1)).toBeCloseTo(1, 9); // lower after tone 1: right
    expect(down(4)).toBeCloseTo(1, 9); // not higher after tone 4: right
    expect(down(3)).toBeLessThan(0.6); // after a third tone it should go up
    // A small rise after a fourth tone is still "not higher" (level); after a first tone it is the wrong way.
    const rise = (tone: number) => scoreTone({ attempt: [-3.2, -3.2, -3.2, -3.2, -3.2, -3.2], expected: 5, previous: prev(tone), relativeDuration: 0.6 }, { ...opts, tolerance: 0, method: 'contour' })!.score;
    expect(rise(4)).toBeCloseTo(1, 9);
    expect(rise(1)).toBeLessThan(0.8);
  });

  it('neutral tone without a reference: short and stepping the right way', () => {
    const afterFourth = { contour: TONE_SHAPES[4]!, tone: 4 }; // ends low: a neutral after it should not be higher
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
