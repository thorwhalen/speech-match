/** Print the written forms of the evaluation set's words for a language (dev tooling): what training data must leave out. usage: npx tsx scripts/eval-words.ts zh */
import { DEFAULT_TTS_LANGUAGES } from '../src/node/tts';

const lang = process.argv[2] ?? 'zh';
const l = DEFAULT_TTS_LANGUAGES[lang];
if (!l) throw new Error(`no evaluation words for "${lang}"`);
console.log(l.words.map((w) => w.text).join(' '));
