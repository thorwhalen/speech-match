/**
 * Evaluate a scorer on a labelled set: how well it accepts the right word, rejects other words,
 * rejects near misses (the right word with one unit wrong), says WHICH unit was wrong, and how the
 * pass rates move with tolerance. Pure: the clips arrive decoded; reading a set from disk is
 * `speech-match/node`'s job, so the same evaluation runs in a browser page.
 *
 * Trials, per language:
 * - references: the clips marked `role: 'reference'` (the "teacher"; several per word are all passed as `target.reference`);
 * - positive: an attempt clip that says its word correctly, scored against that word;
 * - other-word negative: the same attempt scored against every OTHER word;
 * - near-miss negative: an attempt marked `correct: false` (one unit replaced), scored against its word.
 * Competitors for a target are the references of the other words, as an app would pass them.
 */
import { DEFAULT_TOLERANCE } from '../score';
import { createTemplateScorer } from '../scorers';
import type { Audio, MatchResult, Scorer } from '../types';
import { auc, eer, r3 } from './metrics';

export interface EvalClip {
  id: string;
  lang: string;
  /** The word the clip is an attempt at (its target), or says (for a reference). */
  word: string;
  speaker: string;
  /** How the clip was made or altered: `clean`, `pitch-down`, `noise`, `spliced`... Reported separately. */
  condition: string;
  role: 'reference' | 'attempt';
  /** `false` for a near miss: the word with unit `wrongUnit` replaced by another unit. */
  correct: boolean;
  wrongUnit?: number;
  /** The word's written form and characters, passed to the scorer as `target.text` / `hanzi`. */
  text?: string;
  hanzi?: string;
  /** Known unit spans in this clip, seconds (spliced clips): ground truth for unit boundaries (read by the boundary evaluation of issue #3). */
  units?: Array<[number, number]>;
  audio: Audio;
}

export interface EvaluateOptions {
  /** Default: the template scorer with its defaults. */
  scorer?: Scorer;
  /** Pass rates are reported at each. Default 0, 0.25, 0.5, 0.75, 1. */
  tolerances?: number[];
  /** The tolerance the scores for ROC, identification and localisation are taken at. Default `DEFAULT_TOLERANCE`. */
  tolerance?: number;
  /** Called after each attempt clip, for progress output. */
  onProgress?: (done: number, total: number) => void;
}

export interface GroupReport {
  attempts: number;
  /** P(positive score > other-word negative score). */
  auc: number;
  /** P(positive score > near-miss score), positives taken from the same conditions as the near misses (spliced vs spliced). */
  aucNearMiss: number;
  eer: number;
  eerThreshold: number;
  /** Fraction of correct attempts whose own word scored strictly highest among all words (a tie counts as a miss). */
  top1: number;
  /** Per tolerance: pass rate of positives, other-word negatives and near misses. */
  passRates: Array<{ tolerance: number; positive: number; otherWord: number; nearMiss: number }>;
  /** Near misses whose lowest-scoring unit is the wrong one (multi-unit words; a tie for lowest counts 1/k), and the chance rate. */
  localisation: { trials: number; hit: number; chance: number };
  /** Correct attempts with known unit spans (`EvalClip.units`): mean distance, ms, of the scorer's internal unit boundaries (`UnitScore.span`) from the true ones. */
  boundaries: { trials: number; meanErrorMs: number };
}

export interface EvalReport {
  tolerance: number;
  /** One report per language, per condition within it, and `all`. */
  groups: Record<string, GroupReport>;
}

interface Trial {
  lang: string;
  condition: string;
  kind: 'positive' | 'otherWord' | 'nearMiss';
  /** The scorer's `pass` at each reported tolerance, in `tolerances` order. */
  passes: boolean[];
  /** The score at the main tolerance. */
  score: number;
  result: MatchResult;
  wrongUnit?: number;
  /** For positives: was the right word the top-scoring one. */
  top1?: boolean;
  /** Known unit spans of the attempt, seconds. */
  truth?: Array<[number, number]>;
}

export async function evaluate(clips: readonly EvalClip[], opts: EvaluateOptions = {}): Promise<EvalReport> {
  const scorer = opts.scorer ?? createTemplateScorer();
  const tolerances = opts.tolerances ?? [0, 0.25, 0.5, 0.75, 1];
  const tolerance = opts.tolerance ?? DEFAULT_TOLERANCE;
  for (const t of [...tolerances, tolerance]) if (!(t >= 0 && t <= 1)) throw new Error(`evaluate: tolerances must be in 0..1, got ${t}`);
  const refs = new Map<string, EvalClip[]>(); // `${lang}/${word}` -> its reference clips
  for (const c of clips) if (c.role === 'reference') refs.set(`${c.lang}/${c.word}`, [...(refs.get(`${c.lang}/${c.word}`) ?? []), c]);
  const attempts = clips.filter((c) => c.role === 'attempt');
  const orphans = attempts.filter((c) => !refs.has(`${c.lang}/${c.word}`));
  if (orphans.length) throw new Error(`evaluate: ${orphans.length} attempt(s) have no reference clip for their word, e.g. ${orphans[0]!.id} (${orphans[0]!.lang}/${orphans[0]!.word})`);
  const trials: Trial[] = [];
  let done = 0;
  for (const a of attempts) {
    const words = [...refs.entries()].filter(([k]) => k.startsWith(`${a.lang}/`)).map(([, rs]) => rs);
    const targetOf = (w: EvalClip[]) => ({
      text: w[0]!.text,
      lang: w[0]!.lang,
      hanzi: w[0]!.hanzi,
      reference: w.map((r) => r.audio),
      competitors: words.filter((o) => o[0]!.word !== w[0]!.word).flatMap((o) => o.map((r) => r.audio)),
    });
    const run = async (w: EvalClip[]) => {
      const at = new Map<number, MatchResult>();
      for (const t of new Set([...tolerances, tolerance])) at.set(t, await scorer(a.audio, targetOf(w), { tolerance: t }));
      return { passes: tolerances.map((t) => at.get(t)!.pass), result: at.get(tolerance)! };
    };
    const own = refs.get(`${a.lang}/${a.word}`)!;
    if (a.correct) {
      const mine = await run(own);
      let top1 = true;
      for (const w of words) {
        if (w[0]!.word === a.word) continue;
        const other = await run(w);
        if (other.result.score >= mine.result.score) top1 = false;
        trials.push({ lang: a.lang, condition: a.condition, kind: 'otherWord', passes: other.passes, score: other.result.score, result: other.result });
      }
      trials.push({ lang: a.lang, condition: a.condition, kind: 'positive', passes: mine.passes, score: mine.result.score, result: mine.result, top1, truth: a.units });
    } else {
      const r = await run(own);
      trials.push({ lang: a.lang, condition: a.condition, kind: 'nearMiss', passes: r.passes, score: r.result.score, result: r.result, wrongUnit: a.wrongUnit });
    }
    opts.onProgress?.(++done, attempts.length);
  }
  const groups: Record<string, GroupReport> = {};
  const keys = new Set<string>(['all']);
  for (const t of trials) {
    keys.add(t.lang);
    keys.add(`${t.lang}/${t.condition}`);
  }
  for (const k of [...keys].sort()) {
    const sel = trials.filter((t) => k === 'all' || t.lang === k || `${t.lang}/${t.condition}` === k);
    groups[k] = report(sel, tolerances);
  }
  return { tolerance, groups };
}

function report(trials: Trial[], tolerances: number[]): GroupReport {
  const pos = trials.filter((t) => t.kind === 'positive');
  const neg = trials.filter((t) => t.kind === 'otherWord');
  const near = trials.filter((t) => t.kind === 'nearMiss');
  // Near misses are compared with positives made the same way (spliced with spliced), not with natural speech.
  const nearConditions = new Set(near.map((t) => t.condition));
  const e = eer(pos.map((t) => t.score), neg.map((t) => t.score));
  // The pass mark is the scorer's own (`MatchResult.pass`), read per tolerance.
  const passRates = tolerances.map((tol, i) => {
    const at = (ts: Trial[]) => r3(ts.length ? ts.filter((t) => t.passes[i]).length / ts.length : NaN);
    return { tolerance: tol, positive: at(pos), otherWord: at(neg), nearMiss: at(near) };
  });
  const loc = near.filter((t) => t.wrongUnit !== undefined && t.result.units.length > 1);
  const hit = loc.reduce((sum, t) => {
    const scores = t.result.units.map((u) => u.score);
    const low = Math.min(...scores);
    const lowest = scores.flatMap((v, i) => (v === low ? [i] : []));
    return sum + (lowest.includes(t.wrongUnit!) ? 1 / lowest.length : 0);
  }, 0);
  // Internal boundaries only (the end of each unit but the last): the outer ones are the speech span, not unit cutting.
  const errors = pos.flatMap((t) => {
    const us = t.result.units;
    if (!t.truth || us.length !== t.truth.length || us.some((u) => !u.span)) return [];
    return t.truth.slice(0, -1).map(([, end], k) => Math.abs(us[k]!.span![1] - end) * 1000);
  });
  const chance = loc.length ? loc.reduce((s, t) => s + 1 / t.result.units.length, 0) / loc.length : NaN;
  return {
    attempts: pos.length + near.length,
    auc: r3(auc(pos.map((t) => t.score), neg.map((t) => t.score))),
    aucNearMiss: r3(auc(pos.filter((t) => nearConditions.has(t.condition)).map((t) => t.score), near.map((t) => t.score))),
    eer: r3(e.rate),
    eerThreshold: r3(e.threshold),
    top1: r3(pos.length ? pos.filter((t) => t.top1).length / pos.length : NaN),
    passRates,
    localisation: { trials: loc.length, hit: r3(loc.length ? hit / loc.length : NaN), chance: r3(chance) },
    boundaries: { trials: errors.length, meanErrorMs: errors.length ? Math.round(errors.reduce((x, y) => x + y, 0) / errors.length) : NaN },
  };
}
