import { describe, expect, it } from 'vitest';
import { adaptTolerance, DEFAULT_TOLERANCE } from '../src';
import { seededRandom } from '../src/eval';

const P = { pass: true };
const F = { pass: false };

describe('adaptTolerance', () => {
  it('starts at the default and stays in bounds', () => {
    expect(adaptTolerance([])).toBe(DEFAULT_TOLERANCE);
    expect(adaptTolerance(Array(50).fill(P))).toBeCloseTo(0.15);
    expect(adaptTolerance(Array(50).fill(F))).toBeCloseTo(0.85);
  });
  it('tightens after two passes in a row and loosens after a fail', () => {
    expect(adaptTolerance([P])).toBe(0.5);
    expect(adaptTolerance([P, P])).toBeCloseTo(0.4);
    expect(adaptTolerance([P, P, F])).toBeCloseTo(0.45); // a reversal halves the step
    expect(adaptTolerance([P, F, P])).toBeCloseTo(0.6); // the fail broke the streak
  });
  it('settles where a simulated learner passes about 71% of the time', () => {
    // A learner whose chance of passing rises with tolerance (a logistic around 0.45).
    const pPass = (t: number) => 1 / (1 + Math.exp(-(t - 0.45) / 0.06));
    const rand = seededRandom(7);
    const history: Array<{ pass: boolean }> = [];
    const visited: number[] = [];
    for (let i = 0; i < 600; i++) {
      const t = adaptTolerance(history);
      visited.push(t);
      history.push({ pass: rand() < pPass(t) });
    }
    const settled = visited.slice(200);
    const mean = settled.reduce((s, v) => s + v, 0) / settled.length;
    // The 70.7% point of this learner: 0.45 + 0.06 * ln(0.707 / 0.293) ~ 0.503.
    expect(Math.abs(pPass(mean) - 0.707)).toBeLessThan(0.08);
  });
  it('rejects nonsense options', () => {
    expect(() => adaptTolerance([], { min: 0.9, max: 0.1 })).toThrow(/min/);
    expect(() => adaptTolerance([], { step: 0 })).toThrow(/step/);
    expect(() => adaptTolerance([], { down: 0 })).toThrow(/positive integers/);
  });
});
