import { describe, expect, it } from 'vitest';
import { adaptTolerance, DEFAULT_TOLERANCE, type AdaptOptions, type AdaptRecord } from '../src';
import { seededRandom } from '../src/eval';

const P = { pass: true };
const F = { pass: false };

/** A simulated learner: P(pass) is a logistic in the tolerance around `centre`, which may move over time. */
function simulate(trials: number, centre: (i: number) => number, seed: number, opts: AdaptOptions = {}) {
  const pPass = (t: number, i: number) => 1 / (1 + Math.exp(-(t - centre(i)) / 0.06));
  const rand = seededRandom(seed);
  const history: AdaptRecord[] = [];
  const visited: number[] = [];
  for (let i = 0; i < trials; i++) {
    const t = adaptTolerance(history, opts);
    visited.push(t);
    history.push({ pass: rand() < pPass(t, i) });
  }
  return { visited, pPass };
}
const mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length;
/** The tolerance where this learner passes with probability p. */
const pointOf = (centre: number, p: number) => centre + 0.06 * Math.log(p / (1 - p));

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
  it('settles at the 70.7% point from far away (2 down, 1 up), and a 1-down rule does not', () => {
    const centre = 0.3; // the 70.7% point is ~0.353, far from the start at 0.85
    const settledAt = (opts: AdaptOptions) =>
      mean(Array.from({ length: 20 }, (_, s) => mean(simulate(400, () => centre, s + 1, { start: 0.85, ...opts }).visited.slice(150))));
    expect(Math.abs(settledAt({}) - pointOf(centre, 0.707))).toBeLessThan(0.03);
    expect(Math.abs(settledAt({ down: 1 }) - pointOf(centre, 0.5))).toBeLessThan(0.03);
    expect(Math.abs(settledAt({ down: 1 }) - pointOf(centre, 0.707))).toBeGreaterThan(0.03);
  });
  it('follows a learner who improves (the threshold moves) within a few dozen attempts', () => {
    // The learner's threshold drops from 0.7 to 0.25 at attempt 150.
    const centre = (i: number) => (i < 150 ? 0.7 : 0.25);
    const target = pointOf(0.25, 0.707);
    const lag = Array.from({ length: 20 }, (_, s) => {
      const { visited } = simulate(300, centre, s + 1);
      return visited.slice(150).findIndex((t) => Math.abs(t - target) < 0.05);
    });
    expect(lag.every((l) => l >= 0)).toBe(true);
    expect(mean(lag)).toBeLessThan(20); // about 14 here; about 34 without step growth (growAfter: Infinity)
  });
  it('restarts from a tolerance the learner chose by hand', () => {
    expect(adaptTolerance([P, P, { pass: false, tolerance: 0.25 }])).toBeCloseTo(0.35);
    // Records that carry the tolerance the helper returned do not restart anything.
    const h: AdaptRecord[] = [];
    for (const pass of [true, true, false, true]) h.push({ pass, tolerance: adaptTolerance(h) });
    expect(adaptTolerance(h)).toBeCloseTo(adaptTolerance(h.map(({ pass }) => ({ pass }))));
  });
  it('rejects nonsense', () => {
    expect(() => adaptTolerance([], { min: 0.9, max: 0.1 })).toThrow(/min/);
    expect(() => adaptTolerance([], { step: 0 })).toThrow(/step/);
    expect(() => adaptTolerance([], { down: 0 })).toThrow(/positive integers/);
    expect(() => adaptTolerance([], { start: NaN })).toThrow(/start/);
    expect(() => adaptTolerance([{} as AdaptRecord])).toThrow(/history\[0\]\.pass/);
  });
});
