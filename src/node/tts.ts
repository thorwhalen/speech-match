/**
 * Build an evaluation set from the macOS voices (`say`): one reference voice per language (the
 * "teacher"), other voices as attempts under several conditions, and spliced attempts whose units
 * are synthesised one by one, so their boundaries are known and one unit can be swapped for a
 * wrong one (a near miss with a known wrong unit). macOS only; nothing is downloaded. The audio is
 * the machine's to regenerate, never committed: `provenance` records what is needed to rebuild it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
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
}

export interface TtsLanguage {
  reference: string;
  attempts: string[];
  words: TtsWord[];
}

const ZH_VOICES = ['Eddy', 'Flo', 'Grandma', 'Grandpa', 'Reed', 'Rocko', 'Sandy', 'Shelley'].map((v) => `${v} (Chinese (China mainland))`);
const JA_VOICES = ['Eddy', 'Flo', 'Grandma', 'Grandpa', 'Reed', 'Rocko', 'Sandy', 'Shelley'].map((v) => `${v} (Japanese (Japan))`);

/** The default vocabulary: everyday two-syllable Mandarin words; Japanese loanwords and single kana. */
export const DEFAULT_TTS_LANGUAGES: Record<string, TtsLanguage> = {
  zh: {
    reference: 'Tingting',
    attempts: ZH_VOICES,
    words: [
      { word: 'nihao', text: 'nǐ hǎo', hanzi: '你好', splice: true },
      { word: 'zaijian', text: 'zài jiàn', hanzi: '再见', splice: true },
      { word: 'laoshi', text: 'lǎo shī', hanzi: '老师', splice: true },
      { word: 'pingguo', text: 'píng guǒ', hanzi: '苹果', splice: true },
      { word: 'zhongguo', text: 'zhōng guó', hanzi: '中国', splice: true },
      { word: 'heshui', text: 'hē shuǐ', hanzi: '喝水', splice: true },
      { word: 'chifan', text: 'chī fàn', hanzi: '吃饭', splice: true },
      { word: 'mifan', text: 'mǐ fàn', hanzi: '米饭', splice: true },
      { word: 'dianhua', text: 'diàn huà', hanzi: '电话', splice: true },
      { word: 'gongzuo', text: 'gōng zuò', hanzi: '工作', splice: true },
      { word: 'tianqi', text: 'tiān qì', hanzi: '天气', splice: true },
      { word: 'shouji', text: 'shǒu jī', hanzi: '手机', splice: true },
      { word: 'xuesheng', text: 'xué sheng', hanzi: '学生' },
      { word: 'pengyou', text: 'péng you', hanzi: '朋友' },
    ],
  },
  ja: {
    reference: 'Kyoko',
    attempts: JA_VOICES,
    words: [
      { word: 'kamera', text: 'カメラ', splice: true },
      { word: 'terebi', text: 'テレビ', splice: true },
      { word: 'hoteru', text: 'ホテル', splice: true },
      { word: 'rajio', text: 'ラジオ', splice: true },
      { word: 'piano', text: 'ピアノ', splice: true },
      { word: 'banana', text: 'バナナ', splice: true },
      { word: 'tomato', text: 'トマト', splice: true },
      { word: 'meron', text: 'メロン', splice: true },
      { word: 'pan', text: 'パン' },
      { word: 'noto', text: 'ノート' },
      { word: 'kohi', text: 'コーヒー' },
      { word: 'sakka', text: 'サッカー' },
      { word: 'ka', text: 'カ' },
      { word: 'su', text: 'ス' },
      { word: 'ta', text: 'タ' },
      { word: 'ha', text: 'ハ' },
    ],
  },
};

export interface MakeTtsSetOptions {
  languages?: Record<string, TtsLanguage>;
  /** Conditions applied to the natural attempts (names in `CONDITIONS`). Default: all. */
  conditions?: string[];
  sampleRate?: number;
  onProgress?: (line: string) => void;
}

/** Fail early, with what to do, when this machine cannot build the set. */
export function checkTtsRequirements(langs: Record<string, TtsLanguage>): void {
  if (platform() !== 'darwin') throw new Error('make-tts-set needs macOS (it uses the `say` voices). Build the set on a Mac and copy the folder.');
  const installed = execFileSync('say', ['-v', '?'], { encoding: 'utf8' });
  const missing = Object.values(langs).flatMap((l) => [l.reference, ...l.attempts]).filter((v) => !installed.includes(`${v} `));
  if (missing.length) throw new Error(`voices not installed: ${missing.join(', ')}. Add them in System Settings > Accessibility > Spoken Content > System voice > Manage Voices.`);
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

export function makeTtsSet(outDir: string, opts: MakeTtsSetOptions = {}): { clips: number } {
  const langs = opts.languages ?? DEFAULT_TTS_LANGUAGES;
  const conditions = opts.conditions ?? Object.keys(CONDITIONS);
  for (const c of conditions) if (!CONDITIONS[c]) throw new Error(`unknown condition ${c}; known: ${Object.keys(CONDITIONS).join(', ')}`);
  const sr = opts.sampleRate ?? 16000;
  checkTtsRequirements(langs);
  const tmp = mkdtempSync(join(tmpdir(), 'speech-match-tts-'));
  const cache = new Map<string, Audio>();
  const say = (voice: string, text: string): Audio => {
    const key = `${voice}\u0000${text}`;
    if (!cache.has(key)) {
      const f = join(tmp, 'say.wav');
      execFileSync('say', ['-v', voice, `--file-format=WAVE`, `--data-format=LEI16@${sr}`, '-o', f, text]);
      cache.set(key, readWav(f));
    }
    return cache.get(key)!;
  };
  const clips: Array<EvalClip & { file: string }> = [];
  let seed = 1;
  for (const [lang, L] of Object.entries(langs)) {
    for (const w of L.words) {
      clips.push({ id: `${lang}/ref/${w.word}`, file: `${lang}/${slug(L.reference)}/${w.word}.wav`, lang, word: w.word, speaker: slug(L.reference), condition: 'clean', role: 'reference', correct: true, text: w.text, hanzi: w.hanzi, audio: say(L.reference, w.hanzi ?? w.text) });
    }
    // Every spliceable unit of the language, for substitutions.
    const pool = L.words.filter((w) => w.splice).flatMap((w) => unitsFor(lang, w));
    const uniquePool = [...new Map(pool.map((u) => [u.key, u])).values()];
    for (const voice of L.attempts) {
      opts.onProgress?.(`${lang} ${voice}`);
      const sp = slug(voice);
      L.words.forEach((w, wi) => {
        const base = { lang, word: w.word, speaker: sp, role: 'attempt' as const, text: w.text, hanzi: w.hanzi };
        const natural = say(voice, w.hanzi ?? w.text);
        for (const c of conditions) {
          clips.push({ ...base, id: `${lang}/${sp}/${w.word}/${c}`, file: `${lang}/${sp}/${w.word}-${c}.wav`, condition: c, correct: true, audio: CONDITIONS[c]!(natural, seed++) });
        }
        if (!w.splice) return;
        const units = unitsFor(lang, w);
        const partOf = (u: { say: string }) => trimSilence(say(voice, u.say));
        const right = splice(units.map(partOf));
        clips.push({ ...base, id: `${lang}/${sp}/${w.word}/spliced`, file: `${lang}/${sp}/${w.word}-spliced.wav`, condition: 'spliced', correct: true, units: right.spans, audio: right.audio });
        units.forEach((u, k) => {
          // A deterministic substitute: walk the pool from a word- and unit-dependent start to the first different unit.
          const start = (wi * 7 + k * 3) % uniquePool.length;
          let sub = uniquePool[start]!;
          for (let j = 0; j < uniquePool.length && (sub.key === u.key || units.some((x) => x.key === sub.key)); j++) sub = uniquePool[(start + j) % uniquePool.length]!;
          const parts = units.map((x, i) => partOf(i === k ? sub : x));
          const wrong = splice(parts);
          clips.push({ ...base, id: `${lang}/${sp}/${w.word}/wrong${k}`, file: `${lang}/${sp}/${w.word}-wrong${k}.wav`, condition: 'spliced', correct: false, wrongUnit: k, units: wrong.spans, audio: wrong.audio });
        });
      });
    }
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
    provenance: { tool: 'speech-match make-tts-set', macos: osVersion, sampleRate: sr, conditions, languages: Object.fromEntries(Object.entries(langs).map(([k, l]) => [k, { reference: l.reference, attempts: l.attempts, words: l.words.map((w) => w.word) }])) },
  }, clips);
  return { clips: clips.length };
}
