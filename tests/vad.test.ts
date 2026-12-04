import { describe, expect, it } from 'vitest';
import { AUTO_STOP, activity, speechLevel, speechWatch } from '../src/dsp/vad';
import { frameRms, gridFor } from '../src/dsp/frames';
import { seededRandom } from '../src/eval/degrade';
import { synth } from './synth';

const DT = 0.02;
/** Feed RMS values one reading at a time; the states seen, and when it said stop. */
function run(levels: number[], opts = {}) {
  const w = speechWatch(opts);
  const states = levels.map((r) => w.push(r, DT));
  const stopAt = states.findIndex((s) => s === 'silence' || s === 'max');
  return { states, stop: stopAt < 0 ? undefined : states[stopAt], at: stopAt < 0 ? undefined : (stopAt + 1) * DT };
}
const rnd = seededRandom(7);
const noise = (s: number, level = 0.003) => Array.from({ length: Math.round(s / DT) }, () => level * (0.7 + 0.6 * rnd()));
const voice = (s: number, level = 0.12) => Array.from({ length: Math.round(s / DT) }, (_, i) => level * (0.6 + 0.4 * Math.abs(Math.sin(i / 3))));

describe('speechWatch: when a recording stops on its own', () => {
  it('stops after the silence that follows speech, not before', () => {
    const r = run([...noise(0.5), ...voice(0.6), ...noise(3)]);
    expect(r.stop).toBe('silence');
    expect(r.at!).toBeCloseTo(0.5 + 0.6 + AUTO_STOP.silenceS, 1);
  });
  it('never cuts a slow start: the silence clock waits for speech', () => {
    const r = run([...noise(6), ...voice(0.5), ...noise(2)]);
    expect(r.stop).toBe('silence');
    expect(r.at!).toBeGreaterThan(6.5);
  });
  it('keeps a pause shorter than the silence between two syllables', () => {
    const r = run([...noise(0.3), ...voice(0.3), ...noise(1.0), ...voice(0.3), ...noise(2)]);
    expect(r.at!).toBeGreaterThan(0.3 + 0.3 + 1.0 + 0.3 + 1);
  });
  it('stops at the cap whatever it hears: talking on, or nobody talking', () => {
    expect(run(voice(20)).stop).toBe('max');
    expect(run(voice(20)).at!).toBeCloseTo(AUTO_STOP.maxS, 1);
    const quiet = run(noise(20));
    expect(quiet.stop).toBe('max');
    expect(quiet.states.includes('speaking')).toBe(false);
  });
  it('a steady noise never counts as speech (no contrast with its own floor)', () => {
    const fan = Array.from({ length: 300 }, () => 0.05 * (0.95 + 0.1 * rnd()));
    expect(run(fan).states.every((s) => s === 'waiting' || s === 'max')).toBe(true);
  });
  it('tunable: a longer silence, a shorter cap', () => {
    expect(run([...noise(0.3), ...voice(0.5), ...noise(5)], { silenceS: 3 }).at!).toBeCloseTo(0.8 + 3, 1);
    expect(run(noise(20), { maxS: 5 }).at!).toBeCloseTo(5, 1);
  });
});

describe('the watch and the scorer agree on what speech is', () => {
  const word = synth({ from: [700, 1200], to: [400, 2200], f0: [180, 220], seconds: 0.5 }, 16000, 0.6);
  const grid = gridFor(word.sampleRate);
  const rms = [...frameRms(word.samples, grid)];

  it('one level for both: activity() trims with speechLevel', () => {
    const act = activity(word.samples, grid);
    expect(act.threshold).toBe(speechLevel(rms).threshold);
    expect(act.end - act.start).toBeGreaterThan(30); // the scorer hears the word
  });
  it('a word the scorer hears starts the watch, and its trailing silence stops it', () => {
    const tail = Array.from({ length: Math.round(2 / 0.01) }, () => 0.001);
    const w = speechWatch();
    const states = [...rms, ...tail].map((r) => w.push(r, 0.01));
    expect(w.started).toBe(true);
    expect(states.at(-1)).toBe('silence');
  });
});
