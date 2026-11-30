/**
 * Evaluate a scorer on a labelled set: how well it accepts the right word, rejects other words,
 * rejects near misses (the right word with one unit wrong), says WHICH unit was wrong, and how the
 * pass rates move with tolerance. Pure: the clips arrive decoded; reading a set from disk is
 * `speech-match/node`'s job, so the same evaluation runs in a browser page.
 *
 * Trials, per language:
 * - references: the clips marked `role: 'reference'`, one per word (the "teacher");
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
  /** Known unit spans in this clip, seconds (spliced clips): ground truth for unit boundaries. */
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
  /** P(positive score > near-miss score), when the set has near misses. */
  aucNearMiss: number;
  eer: number;
  eerThreshold: number;
  /** Fraction of correct attempts whose own word scored highest among all words. */
  top1: number;
  /** Per tolerance: pass rate of positives, other-word negatives and near misses. */
  passRates: Array<{ tolerance: number; positive: number; otherWord: number; nearMiss: number }>;
  /** Near misses whose lowest-scoring unit is the wrong one (multi-unit words), and the chance rate. */
  localisation: { trials: number; hit: number; chance: number };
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
}

export async function evaluate(clips: readonly EvalClip[], opts: EvaluateOptions = {}): Promise<EvalReport> {
  const scorer = opts.scorer ?? createTemplateScorer();
  const tolerances = opts.tolerances ?? [0, 0.25, 0.5, 0.75, 1];
  const tolerance = opts.tolerance ?? DEFAULT_TOLERANCE;
  const refs = new Map<string, EvalClip>(); // `${lang}/${word}` -> reference
  for (const c of clips) if (c.role === 'reference') refs.set(`${c.lang}/${c.word}`, c);
  const attempts = clips.filter((c) => c.role === 'attempt' && refs.has(`${c.lang}/${c.word}`));
  const trials: Trial[] = [];
  let done = 0;
  for (const a of attempts) {
    const words = [...refs.values()].filter((r) => r.lang === a.lang);
    const targetOf = (w: EvalClip) => ({
      text: w.text,
      lang: w.lang,
      hanzi: w.hanzi,
      reference: w.audio,
      competitors: words.filter((o) => o.word !== w.word).map((o) => o.audio),
    });
    const run = async (w: EvalClip) => {
      const at = new Map<number, MatchResult>();
      for (const t of new Set([...tolerances, tolerance])) at.set(t, await scorer(a.audio, targetOf(w), { tolerance: t }));
      return { passes: tolerances.map((t) => at.get(t)!.pass), result: at.get(tolerance)! };
    };
    if (a.correct) {
      const own = refs.get(`${a.lang}/${a.word}`)!;
      const mine = await run(own);
      let top1 = true;
      for (const w of words) {
        if (w.word === a.word) continue;
        const other = await run(w);
        if (other.result.score >= mine.result.score) top1 = false;
        trials.push({ lang: a.lang, condition: a.condition, kind: 'otherWord', passes: other.passes, score: other.result.score, result: other.result });
      }
      trials.push({ lang: a.lang, condition: a.condition, kind: 'positive', passes: mine.passes, score: mine.result.score, result: mine.result, top1 });
    } else {
      const own = refs.get(`${a.lang}/${a.word}`)!;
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
  const e = eer(pos.map((t) => t.score), neg.map((t) => t.score));
  // The pass mark is the scorer's own (`MatchResult.pass`), read per tolerance.
  const passRates = tolerances.map((tol, i) => {
    const at = (ts: Trial[]) => r3(ts.length ? ts.filter((t) => t.passes[i]).length / ts.length : NaN);
    return { tolerance: tol, positive: at(pos), otherWord: at(neg), nearMiss: at(near) };
  });
  const loc = near.filter((t) => t.wrongUnit !== undefined && t.result.units.length > 1);
  const hit = loc.filter((t) => {
    const us = t.result.units;
    let worst = 0;
    for (let i = 1; i < us.length; i++) if (us[i]!.score < us[worst]!.score) worst = i;
    return worst === t.wrongUnit;
  }).length;
  const chance = loc.length ? loc.reduce((s, t) => s + 1 / t.result.units.length, 0) / loc.length : NaN;
  return {
    attempts: pos.length + near.length,
    auc: r3(auc(pos.map((t) => t.score), neg.map((t) => t.score))),
    aucNearMiss: r3(auc(pos.map((t) => t.score), near.map((t) => t.score))),
    eer: r3(e.rate),
    eerThreshold: r3(e.threshold),
    top1: r3(pos.length ? pos.filter((t) => t.top1).length / pos.length : NaN),
    passRates,
    localisation: { trials: loc.length, hit: r3(loc.length ? hit / loc.length : NaN), chance: r3(chance) },
  };
}
