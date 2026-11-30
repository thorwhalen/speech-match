/**
 * The facade: `score(audio, target, { tolerance, scorer })`. Tolerance runs 0 (strict) to 1
 * (anything close counts); the default 0.5 is broad on purpose, for learners. The scorer is the
 * one seam: the default needs no download, a model-backed one can replace it.
 */
import { createTemplateScorer } from './scorers';
import type { Audio, MatchResult, Scorer, ScoreOptions, Target } from './types';

export const DEFAULT_TOLERANCE = 0.5;

const defaultScorer = createTemplateScorer();

export interface ScoreArgs extends ScoreOptions {
  /** Default: the template scorer (MFCC + DTW against the reference, cohort-normalised, plus tone contours). */
  scorer?: Scorer;
}

export async function score(audio: Audio, target: Target, { tolerance = DEFAULT_TOLERANCE, scorer = defaultScorer }: ScoreArgs = {}): Promise<MatchResult> {
  if (!(tolerance >= 0 && tolerance <= 1)) throw new Error(`tolerance must be in 0..1, got ${tolerance}`);
  if (!audio.samples.length) throw new Error('score: empty audio');
  return scorer(audio, target, { tolerance });
}
