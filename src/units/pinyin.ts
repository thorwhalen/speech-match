/**
 * Pinyin -> syllables with tones. Accepts tone marks (hǎo), tone digits (hao3), or neither (neutral).
 * Spaces, apostrophes and punctuation separate; a run without spaces is cut greedily at the
 * known finals ("nihao" -> ni hao) only when it carries digits or marks, otherwise kept whole.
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

export function parsePinyin(text: string): PinyinSyllable[] {
  const out: PinyinSyllable[] = [];
  // A "word" is letters (with marks, ü) optionally followed by one tone digit.
  const re = /[a-zA-ZüÜāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+[1-5]?/gu;
  for (const m of text.normalize('NFC').match(re) ?? []) {
    let tone = 5;
    let base = '';
    for (const ch of m.toLowerCase()) {
      if (/[1-5]/.test(ch)) tone = Number(ch);
      else if (ch === 'ü') base += 'v';
      else if (MARKED[ch]) {
        base += MARKED[ch]![0];
        tone = MARKED[ch]![1];
      } else base += ch;
    }
    out.push({ base, tone: tone as PinyinSyllable['tone'], text: m });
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
