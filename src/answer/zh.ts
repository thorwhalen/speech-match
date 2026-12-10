/**
 * Chinese answers (`speech-match/answer/zh`): both sides as toneless pinyin syllables, so the
 * recogniser's homophones match; digits read as numerals; by default the initials and finals that many
 * learners confuse are merged (zh/z, ch/c, sh/s, -ng/-n, ü/u). n and l stay apart: it changes words.
 * Needs the optional peer dependency `pinyin-pro`.
 */
import { pinyin } from 'pinyin-pro';
import type { AnswerLanguage } from './judge';

const DIGITS = '零一二三四五六七八九';

/** 0..99 as a Chinese number; longer ones digit by digit, as years and phone numbers are read. */
export function zhNumber(n: number): string {
  if (n < 10) return DIGITS[n]!;
  if (n < 100) return `${n < 20 ? '' : DIGITS[Math.floor(n / 10)]}十${n % 10 ? DIGITS[n % 10] : ''}`;
  return [...String(n)].map((d) => DIGITS[Number(d)]).join('');
}

/** A toneless syllable with the usual confusions merged. */
export const mergeSyllable = (s: string): string => s.replace(/^([zcs])h/, '$1').replace(/ng$/, 'n').replace(/v/g, 'u');

const HAN = /\p{Script=Han}/u;

/** Toneless syllables (ü written v) of Chinese characters, or of space-separated pinyin. */
export function syllables(text: string): string[] {
  const parts = HAN.test(text)
    ? (pinyin(text.replace(/\d+/g, (d) => zhNumber(Number(d))), { toneType: 'none', type: 'array', nonZh: 'removed', v: true }) as string[])
    : text.normalize('NFD').replace(/u\u0308/gi, 'v').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z]+/);
  return parts.map((s) => s.toLowerCase().trim()).filter((s) => /^[a-z]+$/.test(s));
}

const written = (s: string) => s.replace(/[\s\p{P}]/gu, '');

export interface ChineseOptions {
  /** Merge the confusable initials and finals. Default true. */
  merge?: boolean;
}

/** The expected answer is characters, or space-separated pinyin. */
export function chinese({ merge = true }: ChineseOptions = {}): AnswerLanguage {
  return {
    tokens: (text) => (merge ? syllables(text).map(mergeSyllable) : syllables(text)),
    verbatim: (guess, answer) => HAN.test(answer) && written(guess).includes(written(answer)),
  };
}
