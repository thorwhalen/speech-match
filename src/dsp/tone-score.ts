/**
 * One syllable's tone score, shared by the scorers. Two methods:
 * `contour` (the hand-tuned comparison): distance of the attempt's contour to the reference's over
 * the same syllable, else to the textbook shape of the expected tone, through exp(-d / scale).
 * `learned`: against a reference, the learned pair comparison's P(same tone) (`sameToneProb`); without
 * one, the tone classifier's probability of the expected tone (`toneProbs`). Either way the heard tone is reported, and `confidence` says
 * how sure the classifier is (the scorers can let a confident mismatch weigh more).
 * Neutral tone (5): compared with the reference's contour when there is one; without a reference,
 * judged by being short and stepping the right way from the previous syllable (up after a third tone,
 * down after a first or second, not up after a fourth).
 * The heard tone: the expected one when the comparison says they match (score >= 0.5), else the
 * learned classifier's best guess (it names tones better than the textbook shapes do).
 */
import { classifyTone, contourDistance, TONE_SHAPES } from './tone';
import { sameToneProb, toneProbs, type ToneModel } from './tone-learned';

/** `auto` (default): `contour` against a reference, `learned` without one; on the evaluation set each won where it is used. */
export type ToneMethod = 'auto' | 'contour' | 'learned';

export interface ToneScoreInput {
  /** The attempt's contour over the syllable (semitones from the speaker's median). */
  attempt: number[];
  /** The reference's contour over the same syllable, when there is a reference. */
  reference?: number[] | null;
  /** The tone expected (after sandhi), 1..5. */
  expected: number;
  /** Neutral tone without a reference: the previous syllable's contour, and this syllable's duration over the word's mean syllable duration. */
  previous?: { contour: number[] | null; tone: number } | null;
  relativeDuration?: number;
}

export interface ToneScoreOptions {
  method: ToneMethod;
  tolerance: number;
  /** `contour`: the distance (semitones) giving 1/e at tolerance 0, and added per unit of tolerance. */
  scale: number;
  span: number;
  model?: ToneModel;
}

export interface ToneScore {
  score: number;
  heard: number;
  /** 0..1: the classifier's top probability (`learned`), or 1 - shape distance / 3 st (`contour`). */
  confidence: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

export function scoreTone(input: ToneScoreInput, opts: ToneScoreOptions): ToneScore | null {
  const { attempt, reference, expected } = input;
  if (expected === 5 && !reference) return neutralWithoutReference(input, opts);
  const t = compare(input, opts);
  if (!t) return null;
  // A syllable that matches was heard as expected (neutral included: the classifiers only know 1-4);
  // otherwise report the learned classifier's guess.
  if (t.score >= 0.5) return { ...t, heard: expected };
  const p = toneProbs(attempt, opts.model);
  return { ...t, heard: p.indexOf(Math.max(...p)) + 1 };
}

function compare({ attempt, reference, expected }: ToneScoreInput, opts: ToneScoreOptions): ToneScore | null {
  const method = opts.method === 'auto' ? (reference ? 'contour' : 'learned') : opts.method;
  if (method === 'learned') {
    const pa = toneProbs(attempt, opts.model);
    const heard = pa.indexOf(Math.max(...pa)) + 1;
    let agree: number;
    if (reference) {
      // The learned pair comparison when the model has one, else the overlap of the two tone distributions.
      const pr = toneProbs(reference, opts.model);
      agree = sameToneProb(attempt, reference, opts.model) ?? pa.reduce((s, p, k) => s + Math.sqrt(p * pr[k]!), 0);
    } else if (expected >= 1 && expected <= 4) agree = pa[expected - 1]!;
    else return null;
    // Tolerance flattens the curve: at 0 the agreement itself, at 1 its cube root.
    return { score: clamp01(Math.pow(agree, 1 / (1 + 2 * opts.tolerance))), heard, confidence: Math.max(...pa) };
  }
  const shape = TONE_SHAPES[expected];
  const dist = reference ? contourDistance(attempt, reference) : shape ? contourDistance(attempt.map((v) => v - mean(attempt)), shape) : null;
  if (dist === null) return null;
  const c = classifyTone(attempt);
  return { score: clamp01(Math.exp(-dist / (opts.scale + opts.span * opts.tolerance))), heard: c.tone, confidence: clamp01(1 - c.distance / 3) };
}

/**
 * Neutral tone with no reference: short, and pitched where the previous tone puts it (Chao: after
 * tones 1 and 2 it is lower than where they end, after a third tone higher, after a fourth about
 * level with its low end, so "not higher"). The step scores 1 when it goes at least half a semitone
 * the right way (for "not higher": when it rises less than half a semitone), and falls linearly to
 * 0 at (1 + 2 x tolerance) semitones the wrong way.
 */
function neutralWithoutReference({ attempt, previous, relativeDuration }: ToneScoreInput, { tolerance }: ToneScoreOptions): ToneScore | null {
  if (!previous?.contour || relativeDuration === undefined) return null;
  const step = mean(attempt) - previous.contour[previous.contour.length - 1]!;
  const wrongWay = previous.tone === 3 ? 0.5 - step : previous.tone === 4 ? step - 0.5 : step + 0.5; // > 0: short of / past the target
  const stepScore = clamp01(1 - wrongWay / (1 + 2 * tolerance));
  const short = clamp01((1.2 + 0.4 * tolerance - relativeDuration) / 0.5);
  return { score: clamp01(0.5 * stepScore + 0.5 * short), heard: stepScore >= 0.5 && short >= 0.5 ? 5 : classifyTone(attempt).tone, confidence: 0.5 };
}
