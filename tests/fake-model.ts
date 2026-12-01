/** A fake phone model for tests: each test clip "is heard" as a scripted phone sequence. */
import { JA_HUBERT, type PhoneModel } from '../src/model';
import type { Audio } from '../src/types';

/** A phone model that hears, for each audio, a scripted phone sequence (3 frames per phone, blanks between). */
export function fakeModel(heard: WeakMap<Audio, string>, VOCAB: readonly string[] = JA_HUBERT.vocab, id = 'fake@0', { padSeconds = 0, frameOffset = 0 } = {}): PhoneModel {
  const padSamples = Math.round(padSeconds * 16000);
  const tok = (name: string) => VOCAB.indexOf(name);
  return {
    id,
    vocab: VOCAB,
    blank: 0,
    frameSeconds: 0.02,
    frameOffset,
    padSeconds,
    logProbs: async (samples) => {
      const entry = [...registry].find(([a]) => a.samples.length + 2 * padSamples === samples.length);
      const script = (entry ? heard.get(entry[0]) : '')!.split(' ').filter(Boolean);
      const frames: number[] = [0, 0];
      for (const p of script) frames.push(tok(p), tok(p), tok(p), 0, 0);
      return frames.map((k) => Float32Array.from(VOCAB, (_, v) => Math.log(v === k ? 0.9 : 0.1 / (VOCAB.length - 1))));
    },
  };
}
const registry = new Set<[Audio, string]>();
export const heardMap = new WeakMap<Audio, string>();
let len = 16000;
export function clip(heard: string): Audio {
  // Distinct lengths let the fake model find which clip it was given (the scorer resamples and normalises).
  const a: Audio = { samples: Float32Array.from({ length: len++ }, (_, i) => 0.3 * Math.sin(i / 10)), sampleRate: 16000 };
  heardMap.set(a, heard);
  registry.add([a, heard]);
  return a;
}

