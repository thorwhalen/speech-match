/**
 * Target units -> expected phones, in the token names of the model that will score them.
 * Japanese: kana -> OpenJTalk phonemes (the HuBERT model's vocabulary): one mora per unit, ン -> N,
 * ッ -> cl, ー -> the previous vowel again (how OpenJTalk writes a long vowel), devoiceable i/u
 * accept the devoiced I/U and may vanish at the end of a word or before a voiceless consonant.
 * Mandarin: pinyin -> IPA as ZIPA writes it (read off its output on clear speech: hao -> x ɑ ʊ,
 * chi -> ʈ ʂ ʰ ɨ, xue -> ɕ ɥ œ), one syllable per unit, one IPA symbol per slot; close vowel
 * variants are accepted as alternatives, aspiration is not optional (it is phonemic). No tones:
 * ZIPA has none, the scorer takes tones from the pitch.
 */

/** One expected phone: any of `alts`, possibly skippable. */
export interface PhoneSlot {
  alts: string[];
  optional?: boolean;
}

// ---------------------------------------------------------------- Japanese

const KANA: Record<string, string> = {};
const rows: Array<[string, string, string]> = [
  ['', 'あいうえお', 'a i u e o'],
  ['k', 'かきくけこ', 'a i u e o'],
  ['g', 'がぎぐげご', 'a i u e o'],
  ['s', 'さしすせそ', 'a sh:i u e o'],
  ['z', 'ざじずぜぞ', 'a j:i u e o'],
  ['t', 'たちつてと', 'a ch:i ts:u e o'],
  ['d', 'だぢづでど', 'a j:i z:u e o'],
  ['n', 'なにぬねの', 'a i u e o'],
  ['h', 'はひふへほ', 'a i f:u e o'],
  ['b', 'ばびぶべぼ', 'a i u e o'],
  ['p', 'ぱぴぷぺぽ', 'a i u e o'],
  ['m', 'まみむめも', 'a i u e o'],
  ['r', 'らりるれろ', 'a i u e o'],
];
for (const [c, kana, vs] of rows) {
  const v = vs.split(' ');
  [...kana].forEach((k, i) => {
    const [cons, vowel] = v[i]!.includes(':') ? v[i]!.split(':') : [c, v[i]!];
    KANA[k] = [cons, vowel].filter(Boolean).join(' ');
  });
}
Object.assign(KANA, { や: 'y a', ゆ: 'y u', よ: 'y o', わ: 'w a', を: 'o', ゐ: 'i', ゑ: 'e', ゔ: 'v u', ゎ: 'w a', ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', ゃ: 'y a', ゅ: 'y u', ょ: 'y o' });
const SMALL_Y: Record<string, string> = { ゃ: 'a', ゅ: 'u', ょ: 'o' };
const SMALL_V: Record<string, string> = { ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o' };
const SPECIAL: Record<string, string> = { うぃ: 'w i', うぇ: 'w e', うぉ: 'w o', いぇ: 'y e', くぁ: 'kw a', ぐぁ: 'gw a', てゅ: 'ty u', でゅ: 'dy u', ふゅ: 'fy u' };
const VOWELS = new Set(['a', 'i', 'u', 'e', 'o', 'I', 'U', 'N']);
const VOICELESS = new Set(['k', 's', 'sh', 't', 'ch', 'ts', 'h', 'f', 'p', 'ky', 'hy', 'py', 'cl']);

const toHiragana = (s: string) => [...s].map((ch) => {
  const c = ch.codePointAt(0)!;
  return c >= 0x30a1 && c <= 0x30f6 ? String.fromCodePoint(c - 0x60) : ch;
}).join('');

/** Phones of one mora (kana), OpenJTalk spelling, without context. */
function moraPhones(mora: string): string[] | null {
  const h = toHiragana(mora);
  if (h === 'ん') return ['N'];
  if (h === 'っ') return ['cl'];
  if (SPECIAL[h]) return SPECIAL[h]!.split(' ');
  const [head, tail] = [[...h][0]!, [...h].slice(1).join('')];
  const base = KANA[head]?.split(' ');
  if (!base) return null;
  if (!tail) return base;
  const cons = base.length > 1 ? base[0]! : '';
  if (SMALL_Y[tail]) return [['sh', 'ch', 'j'].includes(cons) ? cons : `${cons}y`, SMALL_Y[tail]!];
  if (SMALL_V[tail]) return cons ? [cons === 'h' ? 'f' : cons, SMALL_V[tail]!] : ['w', SMALL_V[tail]!];
  return null;
}

/**
 * Per mora (in order): its phone slots. `null` for a mora the table does not know (the scorer then
 * falls back). `long` (ー) repeats the previous vowel; う after o and い after e accept the long-vowel reading.
 */
export function japanesePhones(morae: readonly string[]): Array<PhoneSlot[] | null> {
  const plain = morae.map((m) => (m === 'ー' ? null : moraPhones(m)));
  const out: Array<PhoneSlot[] | null> = [];
  let prevVowel = '';
  morae.forEach((m, u) => {
    if (m === 'ー') {
      out.push(prevVowel ? [{ alts: [prevVowel] }] : null);
      return;
    }
    const ph = plain[u];
    if (!ph) {
      out.push(null);
      return;
    }
    const next = plain[u + 1]?.[0];
    const slots: PhoneSlot[] = ph.map((p, i) => {
      const isLast = i === ph.length - 1;
      const cons = i > 0 ? ph[i - 1]! : '';
      if (isLast && (p === 'i' || p === 'u') && VOICELESS.has(cons)) {
        const atEdge = u === morae.length - 1 || (next !== undefined && VOICELESS.has(next));
        return { alts: [p, p.toUpperCase()], optional: atEdge };
      }
      if (ph.length === 1 && p === 'u' && prevVowel === 'o') return { alts: ['u', 'o'] };
      if (ph.length === 1 && p === 'i' && prevVowel === 'e') return { alts: ['i', 'e'] };
      return { alts: [p] };
    });
    out.push(slots);
    const last = ph[ph.length - 1]!;
    if (VOWELS.has(last) && last !== 'N') prevVowel = last.toLowerCase();
  });
  return out;
}

// ---------------------------------------------------------------- Mandarin

const INITIALS: Record<string, string> = {
  b: 'p', p: 'p ʰ', m: 'm', f: 'f', d: 't', t: 't ʰ', n: 'n', l: 'l', g: 'k', k: 'k ʰ', h: 'x',
  j: 't ɕ', q: 't ɕ ʰ', x: 'ɕ', zh: 'ʈ ʂ', ch: 'ʈ ʂ ʰ', sh: 'ʂ', r: 'ʐ', z: 't s', c: 't s ʰ', s: 's',
};
const FINALS: Record<string, string> = {
  a: 'a', o: 'w ɔ', e: 'ɤ', ai: 'a ɪ', ei: 'e ɪ', ao: 'ɑ ʊ', ou: 'o ʊ', an: 'a n', en: 'ə n', ang: 'ɑ ŋ', eng: 'ɤ ŋ', ong: 'ʊ ŋ', er: 'a ɻ',
  i: 'i', ia: 'j a', iao: 'j ɑ ʊ', ie: 'j ɛ', iu: 'j o ʊ', ian: 'j ɛ n', in: 'i n', iang: 'j ɑ ŋ', ing: 'i ŋ', iong: 'j ʊ ŋ',
  u: 'u', ua: 'w a', uo: 'w ɔ', uai: 'w a ɪ', ui: 'w e ɪ', uan: 'w a n', un: 'w ə n', uang: 'w ɑ ŋ',
  v: 'y', ve: 'ɥ œ', van: 'ɥ ɛ n', vn: 'y n',
};
/** Zero-initial spellings (y-, w-) -> the final they write. */
const ZERO: Record<string, string> = {
  yi: 'i', ya: 'ia', ye: 'ie', yao: 'iao', you: 'iu', yan: 'ian', yin: 'in', yang: 'iang', ying: 'ing', yong: 'iong', yu: 'v', yue: 've', yuan: 'van', yun: 'vn',
  wu: 'u', wa: 'ua', wo: 'uo', wai: 'uai', wei: 'ui', wan: 'uan', wen: 'un', wang: 'uang', weng: 'ueng',
};
FINALS.ueng = 'w ɤ ŋ';
/** Close variants ZIPA may write for the same phoneme. */
const VARIANTS: Record<string, string[]> = {
  a: ['a', 'ɑ', 'ɐ'], ɑ: ['ɑ', 'a'], ɤ: ['ɤ', 'ə', 'ɯ'], ə: ['ə', 'ɤ', 'ɛ'], ɛ: ['ɛ', 'e'], e: ['e', 'ɛ'], ʊ: ['ʊ', 'u', 'o'], ɪ: ['ɪ', 'i', 'e'],
  o: ['o', 'ɔ', 'ʊ'], ɔ: ['ɔ', 'o'], ɨ: ['ɨ', 'ɯ', 'ə', 'ɻ', 'ʐ'], y: ['y', 'ʏ'], œ: ['œ', 'ɛ', 'e'], j: ['j', 'y', 'i'], w: ['w', 'u'], ɥ: ['ɥ', 'y'],
  ʐ: ['ʐ', 'ɻ', 'ʒ'], ɻ: ['ɻ', 'ɹ', 'ʐ'], i: ['i', 'ɪ'], u: ['u', 'ʊ'],
};

/** IPA slots of one toneless pinyin syllable (`base` as `parsePinyin` gives it: `hao`, `lv`), or null if not Mandarin. */
export function mandarinPhones(base: string): PhoneSlot[] | null {
  let s = base.toLowerCase().replace(/ü/g, 'v');
  if (ZERO[s]) return finalPhones('', ZERO[s]!);
  const ini = Object.keys(INITIALS).filter((i) => s.startsWith(i)).sort((a, b) => b.length - a.length)[0];
  if (ini === undefined) return FINALS[s] ? finalPhones('', s) : null;
  s = s.slice(ini.length);
  // After j q x, written u is ü.
  if (['j', 'q', 'x'].includes(ini) && s.startsWith('u')) s = `v${s.slice(1)}`;
  if (!FINALS[s]) return null;
  return finalPhones(ini, s);
}

function finalPhones(ini: string, fin: string): PhoneSlot[] {
  // The apical vowel after z c s zh ch sh r.
  const apical = fin === 'i' && ['z', 'c', 's', 'zh', 'ch', 'sh', 'r'].includes(ini);
  const phones = [...(ini ? INITIALS[ini]!.split(' ') : []), ...(apical ? ['ɨ'] : FINALS[fin]!.split(' '))];
  return phones.map((p) => ({ alts: VARIANTS[p] ?? [p] }));
}
