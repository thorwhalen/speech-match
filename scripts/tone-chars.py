"""Pick characters for a tone training set: for many toneless Mandarin syllables, one common character
per tone (1-4), each with a single reading, so a TTS voice saying it gives a labelled tone.

Common = GB2312 level 1 (its first 3755 characters, lead bytes 0xB0-0xD7); readings from pypinyin (MIT).
Syllables in --exclude-text (the evaluation words, as pinyin) are left out, so training never sees them.
Writes JSON {"meta": {...how it was made...}, "chars": {base: {"1": char, ..., "4": char}}} to stdout.
Nothing is listed by hand.

usage (from the repo root): python scripts/tone-chars.py --exclude-text "$(npx tsx -e \"import('./src/node/tts.ts').then(m => console.log(m.DEFAULT_TTS_LANGUAGES.zh.words.map(w => w.text).join(' ')))\")" > scripts/tone-chars.json
"""
import argparse
import json
import re
import unicodedata
from collections import defaultdict

from pypinyin import Style, pinyin


def common_chars():
    for lead in range(0xB0, 0xD8):
        for trail in range(0xA1, 0xFF):
            try:
                ch = bytes([lead, trail]).decode('gb2312')
            except UnicodeDecodeError:
                continue
            yield ch


def toneless(syllable: str) -> str:
    s = unicodedata.normalize('NFD', syllable)
    return ''.join(c for c in s if not unicodedata.combining(c)).replace('ü', 'v')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--exclude-text', default='')
    ap.add_argument('--bases', type=int, default=40)
    a = ap.parse_args()
    excluded = {toneless(w).lower() for w in re.findall(r'\w+', a.exclude_text)}
    by_base = defaultdict(dict)
    for ch in common_chars():
        readings = pinyin(ch, style=Style.TONE3, heteronym=True, neutral_tone_with_five=True)[0]
        if len(readings) != 1:
            continue
        m = re.fullmatch(r'([a-zv]+)([1-4])', readings[0].replace('ü', 'v'))
        if not m:
            continue
        base, tone = m.group(1), m.group(2)
        if base in excluded:
            continue
        by_base[base].setdefault(tone, ch)  # first (most common) character in GB2312 order
    full = sorted(b for b, t in by_base.items() if len(t) == 4)
    step = max(1, len(full) // a.bases)
    picked = full[::step][: a.bases]
    import sys
    import pypinyin
    meta = {'pypinyin': pypinyin.__version__, 'common': 'GB2312 level 1', 'excluded_syllables': len(excluded), 'exclude_text': a.exclude_text, 'bases_requested': a.bases}
    json.dump({'meta': meta, 'chars': {b: by_base[b] for b in picked}}, sys.stdout, ensure_ascii=False, indent=0, sort_keys=True)
    print(f'{len(full)} syllables have all four tones; picked {len(picked)}', file=sys.stderr)


if __name__ == '__main__':
    main()
