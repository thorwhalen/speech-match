/**
 * Real speech, when available: set SPEECH_MATCH_FIXTURES to a folder of `<lang>_<voice>_<word>.wav`
 * (mono 16 kHz; made locally with a TTS, never committed). The reference is the first voice
 * alphabetically; the attempts are the other voices; the competitors are the reference voice's
 * other words. Passes when the right word outscores a wrong word, and prints the table.
 */
import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { score } from '../src';
import { readWav } from './wav';

const dir = process.env.SPEECH_MATCH_FIXTURES;

describe.skipIf(!dir || !existsSync(dir))('real speech (speaker-independent)', () => {
  it('ranks the right word above a wrong one for other voices', async () => {
    const files = readdirSync(dir!).filter((f) => f.endsWith('.wav')).sort();
    const by = new Map<string, Map<string, ReturnType<typeof readWav>>>();
    for (const f of files) {
      const [lang, voice, word] = f.replace('.wav', '').split('_') as [string, string, string];
      const k = `${lang}`;
      if (!by.has(k)) by.set(k, new Map());
      by.get(k)!.set(`${voice}_${word}`, readWav(`${dir}/${f}`));
    }
    for (const [lang, clips] of by) {
      const voices = [...new Set([...clips.keys()].map((k) => k.split('_')[0]!))];
      const words = [...new Set([...clips.keys()].map((k) => k.split('_')[1]!))];
      const [refV, ...others] = voices;
      let right = 0;
      let wrong = 0;
      let wins = 0;
      let n = 0;
      let passRight = 0;
      let passWrong = 0;
      for (const v of others) for (const w of words) {
        const wrongW = words[(words.indexOf(w) + 1) % words.length]!;
        const mk = (x: string) => ({ lang, reference: clips.get(`${refV}_${x}`)!, competitors: words.filter((o) => o !== x).map((o) => clips.get(`${refV}_${o}`)!) });
        const a = await score(clips.get(`${v}_${w}`)!, mk(w));
        const b = await score(clips.get(`${v}_${w}`)!, mk(wrongW));
        right += a.score;
        wrong += b.score;
        wins += a.score > b.score ? 1 : 0;
        passRight += a.pass ? 1 : 0;
        passWrong += b.pass ? 1 : 0;
        n++;
      }
      console.log(`${lang}: ref=${refV} mean right=${(right / n).toFixed(2)} wrong=${(wrong / n).toFixed(2)} wins=${wins}/${n} pass right=${passRight}/${n} pass wrong=${passWrong}/${n}`);
      expect(wins / n).toBeGreaterThan(0.85);
    }
  });
});
