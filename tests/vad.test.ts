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
    const talking = run([...noise(0.5), ...voice(25)]);
    expect(talking.states.includes('speaking')).toBe(true); // it did hear the speech start
    expect(talking.stop).toBe('max');
    expect(talking.at!).toBeCloseTo(AUTO_STOP.maxS, 1);
    const quiet = run(noise(25));
    expect(quiet.stop).toBe('max');
    expect(quiet.states.includes('speaking')).toBe(false);
  });
  it('talking from the very first instant gives no floor to learn: the cap stops it', () => {
    expect(run(voice(25)).stop).toBe('max');
  });
  it('the microphone starting (zeros, a low reading) does not start the clock', () => {
    for (const lead of [[0], [0, 0, 0], [0.0003], noise(0.02, 0.0025)]) {
      const r = run([...lead, ...noise(3), ...voice(0.6), ...noise(3)]);
      expect(r.stop, String(lead)).toBe('silence');
      expect(r.at!, String(lead)).toBeGreaterThan(3.6);
    }
  });
  it('a long steady vowel is not cut mid-way once speech has started', () => {
    const steady = Array.from({ length: 200 }, () => 0.12 * (0.85 + 0.15 * rnd())); // 4 s, about 1.5 dB of swing
    const r = run([...noise(0.5), ...steady, ...noise(3)]);
    expect(r.stop).toBe('silence');
    expect(r.at!).toBeGreaterThan(0.5 + 4 + AUTO_STOP.silenceS - 0.1);
  });
  it('a tap or a breath shorter than minSpeechS does not start the clock, even when polls are slow', () => {
    const tap = [0.2, 0.2]; // two readings
    const r = run([...noise(0.5), ...tap, ...noise(2.5), ...voice(0.5), ...noise(3)]);
    expect(r.at!).toBeGreaterThan(3.5);
    const w = speechWatch();
    // polls 40 ms apart, but each reading saw only a 21 ms window: three readings are 64 ms of sound
    const states = [...noise(0.5), 0.2, 0.2, 0.2, ...noise(3)].map((x) => w.push(x, 0.04, 0.021));
    expect(states.includes('silence')).toBe(false);
  });
  it('defaults: the owner\'s 2 s of silence and 20 s cap, frozen', () => {
    expect(AUTO_STOP.silenceS).toBe(2);
    expect(AUTO_STOP.maxS).toBe(20);
    expect(Object.isFrozen(AUTO_STOP)).toBe(true);
  });
  it('costs the same per reading at 5 minutes as at the start', () => {
    const w = speechWatch({ maxS: Infinity });
    const lv = [...noise(0.5), ...voice(300)];
    const t0 = performance.now();
    lv.forEach((x) => w.push(x, DT));
    expect((performance.now() - t0) / lv.length).toBeLessThan(0.05); // ms per reading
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

describe('activity: a click away from the word is not part of it', () => {
  const sr = 16000;
  const grid = gridFor(sr);
  /** Tone bursts at [startS, lengthS] over faint noise. */
  const signal = (...parts: Array<[number, number]>) => {
    const r = seededRandom(3);
    const x = new Float32Array(3 * sr).map(() => 0.001 * (r() - 0.5));
    for (const [at, len] of parts) for (let i = 0; i < len * sr; i++) x[Math.round(at * sr) + i]! += 0.3 * Math.sin(i / 5);
    return x;
  };
  const seconds = (x: Float32Array, opts = {}) => {
    const a = activity(x, grid, { pad: 0, ...opts });
    return [(a.start * grid.hop) / sr, (a.end * grid.hop) / sr] as const;
  };

  it('drops a click long before or after the word', () => {
    const [start, end] = seconds(signal([0.2, 0.005], [1.5, 0.4], [2.7, 0.01]));
    expect(start).toBeCloseTo(1.5, 1);
    expect(end).toBeCloseTo(1.9, 1);
  });
  it('keeps both sides of a closure, and a short release after one', () => {
    const [start, end] = seconds(signal([1, 0.2], [1.45, 0.03]));
    expect(start).toBeCloseTo(1, 1);
    expect(end).toBeCloseTo(1.47, 1);
  });
  it('keeps two longer stretches however far apart', () => {
    expect(seconds(signal([0.3, 0.2], [2, 0.2]))[0]).toBeCloseTo(0.3, 1);
  });
  it('keeps everything when nothing is longer than a click, or with burst 0', () => {
    expect(seconds(signal([0.3, 0.01], [2, 0.01]))[0]).toBeCloseTo(0.3, 1);
    expect(seconds(signal([0.2, 0.005], [1.5, 0.4]), { burst: 0 })[0]).toBeCloseTo(0.2, 1);
  });
});
