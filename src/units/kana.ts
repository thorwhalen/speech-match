/**
 * Kana -> morae. A mora is one kana, except that a small ゃゅょ(ャュョ) and small vowels (ァィゥェォ)
 * join the kana before them (キャ), while ッ, ン/ん and ー are morae of their own: they take a
 * beat each in Japanese, which is exactly what a duration check wants to see.
 */

export interface Mora {
  text: string;
  /** `plain`, or `geminate` (ッ), `moraic-n` (ン), `long` (ー). */
  kind: 'plain' | 'geminate' | 'moraic-n' | 'long';
}

const JOIN = new Set([...'ゃゅょゎァィゥェォャュョヮぁぃぅぇぉ']);

export function parseMorae(text: string): Mora[] {
  const out: Mora[] = [];
  for (const ch of [...text.normalize('NFC')]) {
    if (/\s/.test(ch)) continue;
    if (JOIN.has(ch) && out.length && out[out.length - 1]!.kind === 'plain') out[out.length - 1]!.text += ch;
    else if (ch === 'っ' || ch === 'ッ') out.push({ text: ch, kind: 'geminate' });
    else if (ch === 'ん' || ch === 'ン') out.push({ text: ch, kind: 'moraic-n' });
    else if (ch === 'ー') out.push({ text: ch, kind: 'long' });
    else out.push({ text: ch, kind: 'plain' });
  }
  return out;
}
