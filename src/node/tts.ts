/**
 * Build an evaluation set from the macOS voices (`say`): one reference voice per language (the
 * "teacher"); as attempts, every OTHER installed voice of the language's locales and every voice
 * in other speaking styles (slow, fast), under several conditions; spliced attempts whose units are
 * synthesised one by one, so their boundaries are known and one unit can be swapped for a wrong one
 * (a near miss with a known wrong unit); and natural near misses. macOS only; nothing is downloaded.
 *
 * `say -v '?'` lists voices that are not installed (the novelty voices, most "enhanced" ones), and
 * `say` then silently speaks with the language's default voice. So voices are checked by ear, so to
 * speak: each speaks a probe and voices whose audio is identical to another's are dropped and named.
 * The audio is the machine's to regenerate, never committed: `provenance` records what is needed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { platform, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONDITIONS, splice, trimSilence } from '../eval/degrade';
import type { EvalClip } from '../eval/evaluate';
import type { Audio } from '../types';
import { parseMorae, parsePinyin } from '../units';
import { saveSet } from './set';
import { readWav } from './wav';

export interface TtsWord {
  /** Id, ASCII: `nihao`, `kamera`. */
  word: string;
  /** Pinyin with tone marks for zh, kana for ja. */
  text: string;
  /** Characters (zh): one per syllable, synthesised alone for splicing. */
  hanzi?: string;
  /** Make spliced attempts from its units (false where a unit cannot be said alone: ー, ッ, neutral tones). */
  splice?: boolean;
  /**
   * Natural near misses: what to say instead (characters or kana), and the index of the unit of the
   * TARGET that is then wrong. Japanese: a length mora dropped (ノト for ノート); Mandarin: one tone
   * changed (劳师 for 老师). Built under the `clean` condition, so they compare with natural positives.
   */
  nearMisses?: Array<{ say: string; wrongUnit: number }>;
}

export interface TtsLanguage {
  /** The "teacher": the reference clips are said by this voice, in its normal style. */
  reference: string;
  /** Locales whose installed voices become attempt speakers (`zh_CN`, `zh_TW`...). */
  locales: string[];
  /** Explicit attempt voices instead of discovering them from `locales`. */
  attempts?: string[];
  words: TtsWord[];
}

/** Speaking styles, as extra `say` arguments: every distinct voice speaks in each (the reference voice's normal style is the reference itself). */
export const DEFAULT_TTS_STYLES: Record<string, string[]> = { normal: [], slow: ['-r', '120'], fast: ['-r', '230'] };

/** The default vocabulary: everyday two-syllable Mandarin words; Japanese loanwords and single kana. */
export const DEFAULT_TTS_LANGUAGES: Record<string, TtsLanguage> = {
  zh: {
    reference: 'Tingting',
    locales: ['zh_CN', 'zh_TW'],
    words: [
      { word: 'nihao', text: 'nǐ hǎo', hanzi: '你好', splice: true },
      { word: 'zaijian', text: 'zài jiàn', hanzi: '再见', splice: true },
      { word: 'laoshi', text: 'lǎo shī', hanzi: '老师', splice: true, nearMisses: [{ say: '劳师', wrongUnit: 0 }] },
      { word: 'pingguo', text: 'píng guǒ', hanzi: '苹果', splice: true },
      { word: 'zhongguo', text: 'zhōng guó', hanzi: '中国', splice: true },
      { word: 'heshui', text: 'hē shuǐ', hanzi: '喝水', splice: true, nearMisses: [{ say: '喝睡', wrongUnit: 1 }] },
      { word: 'chifan', text: 'chī fàn', hanzi: '吃饭', splice: true, nearMisses: [{ say: '迟饭', wrongUnit: 0 }] },
      { word: 'mifan', text: 'mǐ fàn', hanzi: '米饭', splice: true },
      { word: 'dianhua', text: 'diàn huà', hanzi: '电话', splice: true, nearMisses: [{ say: '电花', wrongUnit: 1 }] },
      { word: 'gongzuo', text: 'gōng zuò', hanzi: '工作', splice: true },
      { word: 'tianqi', text: 'tiān qì', hanzi: '天气', splice: true, nearMisses: [{ say: '天骑', wrongUnit: 1 }] },
      { word: 'shouji', text: 'shǒu jī', hanzi: '手机', splice: true, nearMisses: [{ say: '手挤', wrongUnit: 1 }] },
      { word: 'xuesheng', text: 'xué sheng', hanzi: '学生' },
      { word: 'pengyou', text: 'péng you', hanzi: '朋友' },
    ],
  },
  ja: {
    reference: 'Kyoko',
    locales: ['ja_JP'],
    words: [
      { word: 'kamera', text: 'カメラ', splice: true },
      { word: 'terebi', text: 'テレビ', splice: true },
      { word: 'hoteru', text: 'ホテル', splice: true },
      { word: 'rajio', text: 'ラジオ', splice: true },
      { word: 'piano', text: 'ピアノ', splice: true },
      { word: 'banana', text: 'バナナ', splice: true },
      { word: 'tomato', text: 'トマト', splice: true },
      { word: 'meron', text: 'メロン', splice: true, nearMisses: [{ say: 'メロ', wrongUnit: 2 }] },
      { word: 'pan', text: 'パン' },
      { word: 'noto', text: 'ノート', nearMisses: [{ say: 'ノト', wrongUnit: 1 }] },
      { word: 'kohi', text: 'コーヒー', nearMisses: [{ say: 'コヒー', wrongUnit: 1 }] },
      { word: 'sakka', text: 'サッカー', nearMisses: [{ say: 'サカー', wrongUnit: 1 }] },
      { word: 'ka', text: 'カ' },
      { word: 'su', text: 'ス' },
      { word: 'ta', text: 'タ' },
      { word: 'ha', text: 'ハ' },
    ],
  },
};

export interface MakeTtsSetOptions {
  languages?: Record<string, TtsLanguage>;
  /** Speaking styles (name -> extra `say` arguments). Default `DEFAULT_TTS_STYLES`. */
  styles?: Record<string, string[]>;
  /** Conditions applied to the natural attempts (names in `CONDITIONS`). Default: all. */
  conditions?: string[];
  sampleRate?: number;
  onProgress?: (line: string) => void;
}

/** Installed voice names per locale, from `say -v '?'` output. */
export function parseVoiceList(listing: string): Array<{ name: string; locale: string }> {
  return listing.split('\n').flatMap((line) => {
    const m = /^(.+?)\s+([a-z]{2,3}_[A-Z]{2})\s+#/.exec(line);
    return m ? [{ name: m[1]!.trim(), locale: m[2]! }] : [];
  });
}

/** Keep the first item of each group of items with the same key; name the dropped ones and what they duplicate. */
export function firstOfEachKey<T>(items: readonly T[], key: (t: T) => string): { kept: T[]; dropped: Array<{ item: T; sameAs: T }> } {
  const seen = new Map<string, T>();
  const kept: T[] = [];
  const dropped: Array<{ item: T; sameAs: T }> = [];
  for (const it of items) {
    const k = key(it);
    const first = seen.get(k);
    if (first === undefined) {
      seen.set(k, it);
      kept.push(it);
    } else dropped.push({ item: it, sameAs: first });
  }
  return { kept, dropped };
}

/** Fail early, with what to do, when this machine cannot build the set. */
export function checkTtsRequirements(langs: Record<string, TtsLanguage>): void {
  if (platform() !== 'darwin') throw new Error('make-tts-set needs macOS (it uses the `say` voices). Build the set on a Mac and copy the folder.');
  const installed = new Set(parseVoiceList(execFileSync('say', ['-v', '?'], { encoding: 'utf8' })).map((v) => v.name));
  const missing = Object.values(langs).flatMap((l) => [l.reference, ...(l.attempts ?? [])]).filter((v) => !installed.has(v));
  if (missing.length) throw new Error(`voices not listed by \`say -v '?'\`: ${missing.join(', ')}. Add them in System Settings > Accessibility > Spoken Content > System voice > Manage Voices.`);
}

/** Unit texts of a word, for splicing: one character per syllable (zh), morae (ja). */
function unitsFor(lang: string, w: TtsWord): Array<{ say: string; key: string }> {
  if (lang === 'zh') {
    const chars = [...(w.hanzi ?? '')];
    const syl = parsePinyin(w.text);
    if (chars.length !== syl.length) throw new Error(`${w.word}: ${chars.length} characters for ${syl.length} syllables`);
    // Two units are the same when their toneless syllable and tone are (是/事 would count as one).
    return chars.map((c, i) => ({ say: c, key: `${syl[i]!.base}${syl[i]!.tone}` }));
  }
  return parseMorae(w.text).map((m) => ({ say: m.text, key: m.text }));
}

const slug = (voice: string) => voice.split(' ')[0]!.toLowerCase();

/**
 * The unit that replaces unit `k` of a word in a near miss: walk the language's unit pool from a
 * position that depends on the word and the unit (so substitutes vary), and take the first unit that
 * is not already in the word. Throws when the pool has none, rather than labelling an unchanged word wrong.
 */
export function pickSubstitute<U extends { key: string }>(pool: readonly U[], word: readonly U[], k: number, wordIndex: number): U {
  if (!pool.length) throw new Error('pickSubstitute: empty pool');
  const start = (wordIndex * 7 + k * 3) % pool.length;
  for (let j = 0; j < pool.length; j++) {
    const cand = pool[(start + j) % pool.length]!;
    if (!word.some((u) => u.key === cand.key)) return cand;
  }
  throw new Error(`pickSubstitute: every unit in the pool is already in the word (${word.map((u) => u.key).join(' ')})`);
}

/** A stable 32-bit seed from a clip id (FNV-1a), so a clip's noise does not depend on what else is built. */
export function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export function makeTtsSet(outDir: string, opts: MakeTtsSetOptions = {}): { clips: number } {
  const langs = opts.languages ?? DEFAULT_TTS_LANGUAGES;
  const conditions = opts.conditions ?? Object.keys(CONDITIONS);
  for (const c of conditions) if (!CONDITIONS[c]) throw new Error(`unknown condition ${c}; known: ${Object.keys(CONDITIONS).join(', ')}`);
  const sr = opts.sampleRate ?? 16000;
  checkTtsRequirements(langs);
  const tmp = mkdtempSync(join(tmpdir(), 'speech-match-tts-'));
  const cache = new Map<string, Audio>();
  const say = (voice: string, text: string, args: readonly string[] = []): Audio => {
    const key = `${voice}\u0000${args.join(' ')}\u0000${text}`;
    if (!cache.has(key)) {
      const f = join(tmp, 'say.wav');
      execFileSync('say', ['-v', voice, ...args, `--file-format=WAVE`, `--data-format=LEI16@${sr}`, '-o', f, text]);
      cache.set(key, readWav(f));
    }
    return cache.get(key)!;
  };
  const listing = parseVoiceList(execFileSync('say', ['-v', '?'], { encoding: 'utf8' }));
  const styles = opts.styles ?? DEFAULT_TTS_STYLES;
  const voicesUsed: Record<string, { distinct: string[]; dropped: string[] }> = {};
  const clips: Array<EvalClip & { file: string }> = [];
  try {
  for (const [lang, L] of Object.entries(langs)) {
    for (const w of L.words) {
      clips.push({ id: `${lang}/ref/${w.word}`, file: `${lang}/${slug(L.reference)}/${w.word}.wav`, lang, word: w.word, speaker: slug(L.reference), condition: 'clean', role: 'reference', correct: true, text: w.text, hanzi: w.hanzi, audio: say(L.reference, w.hanzi ?? w.text) });
    }
    // Every spliceable unit of the language, for substitutions.
    const pool = L.words.filter((w) => w.splice).flatMap((w) => unitsFor(lang, w));
    const uniquePool = [...new Map(pool.map((u) => [u.key, u])).values()];
    // Voices that really differ: a listed voice that is not installed speaks with the default one.
    // Plain names before "Name (Language (Region))" ones, so a duplicate group keeps the voice's real name (Meijia, not a fallback alias).
    const listed = (L.attempts ?? listing.filter((v) => L.locales.includes(v.locale)).map((v) => v.name)).filter((v) => v !== L.reference);
    const candidates = [L.reference, ...listed.sort((p, q) => Number(p.includes('(')) - Number(q.includes('(')))];
    const probe = L.words[0]!.hanzi ?? L.words[0]!.text;
    const { kept, dropped } = firstOfEachKey(candidates, (v) => createHash('sha1').update(new Uint8Array(say(v, probe).samples.buffer)).digest('hex'));
    // A plain-named voice identical to the reference means one of the two is a fallback: if the reference is
    // the one not installed, the "teacher" is really the default voice and the real one was just dropped.
    const twin = dropped.find((d) => d.sameAs === L.reference && !d.item.includes('('));
    if (twin) throw new Error(`${lang}: the reference voice ${L.reference} speaks exactly like ${twin.item}; one of them is not installed. Install it (System Settings > Accessibility > Spoken Content > Manage Voices) or pick another reference.`);
    voicesUsed[lang] = { distinct: kept, dropped: dropped.map((d) => `${d.item} (= ${d.sameAs})`) };
    for (const d of dropped) opts.onProgress?.(`${lang}: dropped ${d.item}: it speaks exactly like ${d.sameAs} (not installed?)`);
    const speakers = kept.flatMap((voice) => Object.entries(styles).filter(([st]) => !(voice === L.reference && st === 'normal')).map(([st, args]) => ({ voice, args, name: `${slug(voice)}-${st}` })));
    if (!speakers.length) throw new Error(`${lang}: no attempt speaker (only ${L.reference}, and no styles besides normal)`);
    for (const { voice, args, name: sp } of speakers) {
      opts.onProgress?.(`${lang} ${sp}`);
      L.words.forEach((w, wi) => {
        const base = { lang, word: w.word, speaker: sp, role: 'attempt' as const, text: w.text, hanzi: w.hanzi };
        const natural = say(voice, w.hanzi ?? w.text, args);
        for (const c of conditions) {
          const id = `${lang}/${sp}/${w.word}/${c}`;
          clips.push({ ...base, id, file: `${lang}/${sp}/${w.word}-${c}.wav`, condition: c, correct: true, audio: CONDITIONS[c]!(natural, seedOf(id)) });
        }
        (w.nearMisses ?? []).forEach((m, i) => {
          clips.push({ ...base, id: `${lang}/${sp}/${w.word}/miss${i}`, file: `${lang}/${sp}/${w.word}-miss${i}.wav`, condition: 'clean', correct: false, wrongUnit: m.wrongUnit, audio: say(voice, m.say, args) });
        });
        if (!w.splice) return;
        const units = unitsFor(lang, w);
        const partOf = (u: { say: string }) => trimSilence(say(voice, u.say, args));
        const right = splice(units.map(partOf));
        clips.push({ ...base, id: `${lang}/${sp}/${w.word}/spliced`, file: `${lang}/${sp}/${w.word}-spliced.wav`, condition: 'spliced', correct: true, units: right.spans, audio: right.audio });
        units.forEach((_u, k) => {
          const sub = pickSubstitute(uniquePool, units, k, wi);
          const parts = units.map((x, i) => partOf(i === k ? sub : x));
          const wrong = splice(parts);
          clips.push({ ...base, id: `${lang}/${sp}/${w.word}/wrong${k}`, file: `${lang}/${sp}/${w.word}-wrong${k}.wav`, condition: 'spliced', correct: false, wrongUnit: k, units: wrong.spans, audio: wrong.audio });
        });
      });
    }
  }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const osVersion = (() => {
    try {
      return execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
    } catch {
      return release();
    }
  })();
  saveSet(outDir, {
    name: 'tts-macos',
    created: new Date().toISOString().slice(0, 10),
    provenance: { tool: 'speech-match make-tts-set', macos: osVersion, sampleRate: sr, conditions, styles, languages: Object.fromEntries(Object.entries(langs).map(([k, l]) => [k, { reference: l.reference, voices: voicesUsed[k], words: l.words.map((w) => w.word) }])) },
  }, clips);
  return { clips: clips.length };
}
