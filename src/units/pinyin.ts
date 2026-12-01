/**
 * Pinyin -> syllables with tones. Accepts tone marks (hǎo), tone digits (hao3), or neither (neutral).
 * Spaces, apostrophes, digits and punctuation separate. A run that carries a tone mark
 * (standard spelling joins a word's syllables: zúqiú, Zhōngguó) is cut into syllables; a run
 * without marks is kept whole, since nothing says it is pinyin.
 */

export interface PinyinSyllable {
  /** Toneless, lower-case, ü written `v`: `lv`, `hao`. */
  base: string;
  /** 1..4, or 5 for the neutral tone. */
  tone: 1 | 2 | 3 | 4 | 5;
  /** As written. */
  text: string;
}

const MARKED: Record<string, [string, number]> = {};
for (const [plain, marks] of Object.entries({ a: 'āáǎà', e: 'ēéěè', i: 'īíǐì', o: 'ōóǒò', u: 'ūúǔù', v: 'ǖǘǚǜ' })) {
  [...marks].forEach((m, i) => (MARKED[m] = [plain, i + 1]));
}
// Syllabic nasals in interjections (ńg, ň, ḿ): no first-tone form in common use.
Object.assign(MARKED, { ń: ['n', 2], ň: ['n', 3], ǹ: ['n', 4], ḿ: ['m', 2] });

// The syllable inventory, built from rules (which finals each class of initial takes), not listed by hand.
// It may admit a few syllables Mandarin lacks; it only has to cut real words where they are cut.
const OPEN = ['a', 'o', 'e', 'ai', 'ei', 'ao', 'ou', 'an', 'en', 'ang', 'eng', 'ong'];
const I_ROW = ['i', 'ia', 'iao', 'ie', 'iu', 'ian', 'in', 'iang', 'ing', 'iong'];
const U_ROW = ['u', 'ua', 'uo', 'uai', 'ui', 'uan', 'un', 'uang'];
const SYLLABLES = new Set<string>();
const addAll = (initials: string[], finals: string[]) => initials.forEach((i) => finals.forEach((f) => SYLLABLES.add(i + f)));
addAll(['b', 'p', 'm'], [...OPEN.filter((f) => f !== 'ong'), 'i', 'iao', 'ie', 'iu', 'ian', 'in', 'ing', 'u']);
addAll(['f'], [...OPEN.filter((f) => f !== 'ong'), 'u']);
addAll(['d', 't', 'n', 'l'], [...OPEN, 'i', 'iao', 'ie', 'ian', 'ing', 'u', 'uo', 'ui', 'uan', 'un']);
addAll(['d', 'l'], ['ia']);
addAll(['d', 'n', 'l'], ['iu']);
addAll(['n', 'l'], ['in', 'iang']);
addAll(['n', 'l'], ['v', 've', 'ue']);
addAll(['g', 'k', 'h'], [...OPEN, ...U_ROW]);
addAll(['j', 'q', 'x'], [...I_ROW, 'u', 'ue', 'uan', 'un']);
addAll(['zh', 'ch', 'sh', 'r', 'z', 'c', 's'], [...OPEN, 'i', ...U_ROW]);
addAll([''], [...OPEN.filter((f) => f !== 'ong'), 'er']);
addAll(['y'], ['i', 'a', 'e', 'o', 'ao', 'ou', 'an', 'in', 'ang', 'ing', 'ong', 'u', 'ue', 'uan', 'un']);
addAll(['w'], ['u', 'a', 'o', 'ai', 'ei', 'an', 'en', 'ang', 'eng']);
const LONGEST = Math.max(...[...SYLLABLES].map((x) => x.length));

/**
 * Cut a toneless run into syllables, longest first with backtracking. A syllable that starts with a
 * vowel may only open a run (standard spelling writes an apostrophe before it otherwise: xī'ān, not
 * xian, so `xian` stays one syllable), unless nothing else fits (`vowelInside: 'never'` forbids even that). `marks` (the tone mark on each
 * character, 0 for none) forbids a syllable with two marks. Null when the run cannot be cut.
 */
export function splitSyllables(run: string, { marks, vowelInside = 'fallback' }: { marks?: readonly number[]; vowelInside?: 'never' | 'fallback' } = {}): string[] | null {
  const marked = (i: number, n: number) => (marks ? marks.slice(i, i + n).filter(Boolean).length : 0);
  const cut = (vowelInside: boolean) => {
    const go = (i: number): string[] | null => {
      if (i === run.length) return [];
      for (let n = Math.min(LONGEST, run.length - i); n > 0; n--) {
        const syl = run.slice(i, i + n);
        if (!SYLLABLES.has(syl) || (!vowelInside && i > 0 && /^[aoe]/.test(syl)) || marked(i, n) > 1) continue;
        const rest = go(i + n);
        if (rest) return [syl, ...rest];
      }
      return null;
    };
    return go(0);
  };
  return cut(false) ?? (vowelInside === 'fallback' ? cut(true) : null);
}

export function parsePinyin(text: string): PinyinSyllable[] {
  const out: PinyinSyllable[] = [];
  // A run is Latin letters (marked vowels and ü included, any case) optionally followed by one tone digit.
  const re = /\p{Script=Latin}+[1-5]?/gu;
  for (const m of text.normalize('NFC').match(re) ?? []) {
    let digit = 0;
    let base = '';
    const tones: number[] = []; // the mark on each base character, 0 if none
    const chars: string[] = [];
    for (const ch of [...m]) {
      const lo = ch.toLowerCase();
      if (/[1-5]/.test(lo)) digit = Number(lo);
      else {
        const mk = MARKED[lo];
        base += mk ? mk[0] : lo === 'ü' ? 'v' : lo;
        tones.push(mk ? mk[1] : 0);
        chars.push(ch);
      }
    }
    // A marked run is pinyin: cut joined syllables (zúqiú, gōngfu). A final erhua r (yìdiǎnr) stays in
    // the last syllable's text and leaves its base. A bare run stays whole.
    let parts: string[] | null = null;
    if (tones.some(Boolean)) {
      // Strict cuts first (with and without an erhua r), then one that lets a vowel open a syllable mid-run.
      const strict = { marks: tones, vowelInside: 'never' as const };
      parts = splitSyllables(base, strict) ?? (base.length > 1 && base.endsWith('r') ? splitSyllables(base.slice(0, -1), strict) : null) ?? splitSyllables(base, { marks: tones });
    }
    if (!parts) {
      const tone = digit || tones.filter(Boolean).at(-1) || 5;
      out.push({ base, tone: tone as PinyinSyllable['tone'], text: m });
      continue;
    }
    let at = 0;
    parts.forEach((syl, k) => {
      const last = k === parts!.length - 1;
      const t = tones.slice(at, at + syl.length).find(Boolean) || (last && digit) || 5;
      const end = last ? chars.length : at + syl.length;
      out.push({ base: syl, tone: t as PinyinSyllable['tone'], text: chars.slice(at, end).join('') + (last && digit ? String(digit) : '') });
      at += syl.length;
    });
  }
  return out;
}

/**
 * Tone sandhi on the written tones, for what a speaker will actually say: 3-3 -> 2-3 (the first of
 * a run of thirds becomes second), 不 before a fourth -> 2, 一 before a fourth -> 2 and before
 * 1-3 -> 4. Needs the characters for 不/一; without them only 3-3 is applied. Returns the SPOKEN
 * tones; the reference-contour comparison does not need this (the teacher's recording already
 * has them), the textbook-template fallback does.
 */
export function spokenTones(syls: PinyinSyllable[], hanzi?: string): number[] {
  const t: number[] = syls.map((s) => s.tone);
  const chars = hanzi ? [...hanzi].filter((c) => /\p{Script=Han}/u.test(c)) : [];
  const aligned = chars.length === syls.length;
  for (let i = 0; i < t.length - 1; i++) {
    const c = aligned ? chars[i] : '';
    if (c === '不' && t[i + 1] === 4) t[i] = 2;
    if (c === '一') t[i] = t[i + 1] === 4 ? 2 : t[i + 1]! <= 3 ? 4 : t[i]!;
  }
  for (let i = t.length - 2; i >= 0; i--) if (t[i] === 3 && t[i + 1] === 3) t[i] = 2;
  return t;
}
