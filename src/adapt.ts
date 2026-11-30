/**
 * Learner-adaptive tolerance: the next `tolerance` to score with, from the learner's own history of
 * passes and fails. `tolerance` stays the only knob of `score`; this helper only chooses its value,
 * and the host decides the scope of the history (one word, one lesson, every word).
 *
 * The rule is a transformed up-down staircase (Levitt, 1971, "Transformed up-down methods in
 * psychoacoustics", J. Acoust. Soc. Am. 49: 467-477): after `down` passes in a row the tolerance
 * tightens by one step, after `up` fails in a row it loosens by one step, and the step halves at
 * each reversal of direction until `minStep`. With the defaults (2 down, 1 up) it settles where the
 * learner passes about 71% of the time (the 70.7% point of the 2-down 1-up rule; 3 down gives about
 * 79%, 1 down 50%): strict enough to mean something, loose enough to keep a learner going.
 * Because a learner improves, the threshold moves: after `growAfter` moves in the same direction
 * the step doubles again (up to `step`), as in PEST (Taylor and Creelman, 1967), so a word being
 * mastered drifts strict in a few attempts rather than dozens.
 *
 * It is a pure replay of the history, so the host stores nothing but the passes it already has.
 * Each record may say the `tolerance` it was scored at: when that differs from where the staircase
 * would be (the learner picked a tolerance by hand), the staircase restarts from it.
 */
import { DEFAULT_TOLERANCE } from './score';

export interface AdaptOptions {
  /** Tolerance before any attempt. Default `DEFAULT_TOLERANCE` (0.5). */
  start?: number;
  /** Bounds the tolerance never leaves. Default 0.15 .. 0.85. */
  min?: number;
  max?: number;
  /** First step size. Default 0.1. */
  step?: number;
  /** Smallest step, reached by halving at each reversal. Default 0.025. */
  minStep?: number;
  /** Passes in a row that tighten. Default 2. */
  down?: number;
  /** Fails in a row that loosen. Default 1. */
  up?: number;
  /** Moves in the same direction after which the step doubles again (up to `step`). Default 3. */
  growAfter?: number;
}

/** One past attempt: did it pass, and (optionally) at what tolerance was it scored. */
export interface AdaptRecord {
  pass: boolean;
  tolerance?: number;
}

/** The tolerance for the next attempt, given the learner's attempts so far (oldest first). */
export function adaptTolerance(history: ReadonlyArray<AdaptRecord>, opts: AdaptOptions = {}): number {
  const { start = DEFAULT_TOLERANCE, min = 0.15, max = 0.85, step = 0.1, minStep = 0.025, down = 2, up = 1, growAfter = 3 } = opts;
  if (!Number.isFinite(start)) throw new Error(`adaptTolerance: start must be a number, got ${start}`);
  if (!(Number.isInteger(growAfter) && growAfter >= 1)) throw new Error(`adaptTolerance: growAfter must be a positive integer, got ${growAfter}`);
  if (!(min >= 0 && max <= 1 && min <= max)) throw new Error(`adaptTolerance: need 0 <= min <= max <= 1, got ${min}..${max}`);
  if (!(step > 0 && minStep > 0 && minStep <= step)) throw new Error(`adaptTolerance: need 0 < minStep <= step, got ${minStep}, ${step}`);
  if (!(Number.isInteger(down) && down >= 1 && Number.isInteger(up) && up >= 1)) throw new Error(`adaptTolerance: down and up must be positive integers, got ${down}, ${up}`);
  const clamp = (t: number) => Math.min(max, Math.max(min, t));
  let t = clamp(start);
  let size = step;
  let passes = 0;
  let fails = 0;
  let last: -1 | 1 | 0 = 0; // direction of the last move: -1 tighter, +1 looser
  let run = 0; // moves in a row in direction `last`
  const move = (dir: -1 | 1) => {
    if (last && dir !== last) {
      size = Math.max(minStep, size / 2); // a reversal: home in with smaller steps
      run = 0;
    }
    if (++run > growAfter) size = Math.min(step, size * 2); // still going the same way: the target moved
    last = dir;
    t = clamp(t + dir * size);
  };
  history.forEach((a, i) => {
    if (typeof a?.pass !== 'boolean') throw new Error(`adaptTolerance: history[${i}].pass must be true or false, got ${JSON.stringify(a?.pass)}`);
    if (a.tolerance !== undefined && Math.abs(a.tolerance - t) > 1e-9) {
      // Scored at a tolerance the staircase did not choose: start over from there.
      t = clamp(a.tolerance);
      size = step;
      passes = fails = run = 0;
      last = 0;
    }
    if (a.pass) {
      fails = 0;
      if (++passes >= down) {
        passes = 0;
        move(-1);
      }
    } else {
      passes = 0;
      if (++fails >= up) {
        fails = 0;
        move(1);
      }
    }
  });
  return t;
}
