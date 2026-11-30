/** Splitting a target's written form into the units a scorer reports on. */
import type { Target, UnitScore } from '../types';
import { parseMorae } from './kana';
import { parsePinyin } from './pinyin';

export { parseMorae, parsePinyin };
export { spokenTones } from './pinyin';

export interface UnitSpec {
  label: string;
  kind: UnitScore['kind'];
  /** Expected tone for Mandarin syllables. */
  tone?: number;
  /** For Japanese morae: plain, or the ones that are a beat of length (ッ, ン, ー). */
  mora?: 'plain' | 'geminate' | 'moraic-n' | 'long';
}

/** The units of `target.text` in `target.lang`; one `word` unit when nothing can be split. */
export function unitsOf(target: Target): UnitSpec[] {
  const text = target.text?.trim();
  if (!text) return [];
  const lang = (target.lang ?? '').toLowerCase().split('-')[0];
  if (lang === 'zh') {
    const s = parsePinyin(text);
    if (s.length) return s.map((x) => ({ label: x.text, kind: 'syllable' as const, tone: x.tone }));
  }
  if (lang === 'ja') {
    const m = parseMorae(text);
    if (m.length) return m.map((x) => ({ label: x.text, kind: 'mora' as const, mora: x.kind }));
  }
  return [{ label: text, kind: 'word' }];
}
