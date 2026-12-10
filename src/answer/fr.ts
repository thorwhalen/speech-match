/**
 * French answers: case, accents, punctuation and articles ignored; number words read as digits; any one
 * alternative of a gloss ("quoi ; quel") enough, its notes in parentheses dropped; long words one letter
 * apart are equal (a recogniser's spelling).
 */
import { distance, words, type AnswerLanguage } from './judge';

const UNITS = ['zero', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
const TENS: Record<string, number> = { vingt: 20, trente: 30, quarante: 40, cinquante: 50, soixante: 60 };
const TENS_RE = new RegExp(`\\b(${Object.keys(TENS).join('|')})(?:([- ]et[- ]un)|-(${UNITS.slice(1).join('|')}))?\\b`, 'g');
// "un" alone is the article, so it is left as a word.
const SMALL_RE = new RegExp(`\\b(dix-(?:sept|huit|neuf)|zero|${UNITS.slice(2).join('|')})\\b`, 'g');

/** French number words up to 69 as digits, in unaccented lower-case text: "quarante-cinq" -> "45", "vingt et un" -> "21". */
export function frDigits(text: string): string {
  return text
    .replace(TENS_RE, (_, ten: string, etUn?: string, unit?: string) => String(TENS[ten]! + (etUn ? 1 : unit ? UNITS.indexOf(unit) : 0)))
    .replace(SMALL_RE, (w) => String(w.startsWith('dix-') ? 10 + UNITS.indexOf(w.slice(4)) : UNITS.indexOf(w)));
}

const ARTICLES = new Set(['le', 'la', 'les', 'l', 'un', 'une', 'des', 'du', 'de', 'd']);

export const french: AnswerLanguage = {
  tokens(text) {
    const plain = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const all = words(frDigits(plain));
    const content = all.filter((w) => !ARTICLES.has(w));
    return content.length ? content : all;
  },
  readings(gloss) {
    const bare = gloss.replace(/\s*[(（][^)）]*[)）]/g, '').trim();
    return [...new Set([bare, ...bare.split(/\s*[;/,]\s*/)].map((s) => s.trim()).filter(Boolean))];
  },
  same: (a, b) => a === b || (a.length >= 5 && b.length >= 5 && distance(a, b) <= 1),
  anyOrder: true,
};
