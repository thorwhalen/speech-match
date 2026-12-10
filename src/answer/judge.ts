/** The judge itself: tokens of the guess against tokens of the answer. Languages are values (`AnswerLanguage`). */

/** How one language's text is compared. */
export interface AnswerLanguage {
  /** The words (or syllables) that carry the meaning. */
  tokens(text: string): string[];
  /** The answers an expected text accepts. Default: itself. */
  readings?(expected: string): string[];
  /** Whether two tokens count as the same. Default: equal. */
  same?(a: string, b: string): boolean;
  /** Whether the guess holds the answer as written, before any normalising. */
  verbatim?(guess: string, answer: string): boolean;
  /** Expected tokens also count when found in another order. Default false. */
  anyOrder?: boolean;
}

export interface AnswerVerdict {
  pass: boolean;
  /** 0..1: how much of the expected answer was heard. */
  score: number;
  /** The guess that matched best (what to show as "I heard"). */
  heard: string;
}

export interface JudgeOptions {
  /** Default `plainWords`. */
  language?: AnswerLanguage;
  /** The share of the answer that must match, 0..1. Default `DEFAULT_LENIENCY`; 1 asks for all of it. */
  leniency?: number;
}

export const DEFAULT_LENIENCY = 0.6;

type Same = (a: string, b: string) => boolean;
const equal: Same = (a, b) => a === b;

/** Edit distance between two sequences. */
export function distance(a: ArrayLike<string>, b: ArrayLike<string>, same: Same = equal): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (same(a[i - 1]!, b[j - 1]!) ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/** How much of `want` is in `got`: all of `want` against the best window of `got`, so words around the answer cost nothing. */
export function coverage(want: readonly string[], got: readonly string[], same: Same = equal): number {
  if (!want.length || !got.length) return 0;
  let best = 1 - distance(want, got, same) / Math.max(want.length, got.length);
  for (let len = Math.max(1, want.length - 1); len <= Math.min(got.length, want.length + 1); len++)
    for (let i = 0; i + len <= got.length; i++) best = Math.max(best, 1 - distance(want, got.slice(i, i + len), same) / want.length);
  return Math.max(0, best);
}

/** Lower case, accents and punctuation removed, split into words. Letters of any script are kept. */
export const words = (text: string): string[] =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export const plainWords: AnswerLanguage = { tokens: words };

/** Judge the recogniser's guesses (best first) against the expected answer. */
export function judgeAnswer(guesses: readonly string[], expected: string, { language = plainWords, leniency = DEFAULT_LENIENCY }: JudgeOptions = {}): AnswerVerdict {
  const same = language.same?.bind(language) ?? equal;
  const answers = (language.readings?.(expected) ?? [expected]).map((text) => ({ text, want: language.tokens(text) })).filter((a) => a.want.length);
  let score = 0;
  let heard = guesses[0] ?? '';
  for (const guess of guesses) {
    const got = language.tokens(guess);
    for (const { text, want } of answers) {
      let s = language.verbatim?.(guess, text) ? 1 : coverage(want, got, same);
      if (language.anyOrder) s = Math.max(s, want.filter((w) => got.some((g) => same(w, g))).length / want.length);
      if (s > score) [score, heard] = [s, guess];
    }
  }
  return { pass: score > 0 && score >= leniency, score, heard };
}
