/**
 * Learner-adaptive tolerance: the next `tolerance` to score with, from the learner's own history of
 * passes and fails. `tolerance` stays the only knob of `score`; this helper only chooses its value,
 * and the host decides the scope of the history (one word, one lesson, every word).
 *
 * The rule is a transformed up-down staircase (Levitt, 1971, "Transformed up-down methods in
 * psychoacoustics", J. Acoust. Soc. Am. 49: 467-477): after `down` passes in a row the tolerance
 * tightens by one step, after `up` fails in a row it loosens by one step, and the step halves at
 * each reversal of direction until `minStep`. With the defaults (2 down, 1 up) it settles where the
 * learner passes about 71% of the time (the 70.7% point of the 2-down 1-up rule): strict enough to
 * mean something, loose enough to keep a learner going. Mastered words drift strict; words a
 * learner keeps missing drift broad.
 *
 * It is a pure replay of the history, so the host stores nothing but the passes it already has. The
 * replay assumes each attempt was scored at the tolerance this function returned before it; a
 * history scored at other tolerances still gives a sensible value, just not the staircase's.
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
}

/** The tolerance for the next attempt, given the learner's attempts so far (oldest first). */
export function adaptTolerance(history: ReadonlyArray<{ pass: boolean }>, opts: AdaptOptions = {}): number {
  const { start = DEFAULT_TOLERANCE, min = 0.15, max = 0.85, step = 0.1, minStep = 0.025, down = 2, up = 1 } = opts;
  if (!(min >= 0 && max <= 1 && min <= max)) throw new Error(`adaptTolerance: need 0 <= min <= max <= 1, got ${min}..${max}`);
  if (!(step > 0 && minStep > 0 && minStep <= step)) throw new Error(`adaptTolerance: need 0 < minStep <= step, got ${minStep}, ${step}`);
  if (!(Number.isInteger(down) && down >= 1 && Number.isInteger(up) && up >= 1)) throw new Error(`adaptTolerance: down and up must be positive integers, got ${down}, ${up}`);
  const clamp = (t: number) => Math.min(max, Math.max(min, t));
  let t = clamp(start);
  let size = step;
  let passes = 0;
  let fails = 0;
  let last: -1 | 1 | 0 = 0; // direction of the last move: -1 tighter, +1 looser
  const move = (dir: -1 | 1) => {
    if (last && dir !== last) size = Math.max(minStep, size / 2); // a reversal: smaller steps from now on
    last = dir;
    t = clamp(t + dir * size);
  };
  for (const a of history) {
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
  }
  return t;
}
