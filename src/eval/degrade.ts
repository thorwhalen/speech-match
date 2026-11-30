/**
 * Deterministic ways to make an evaluation clip harder or to build one from parts: a different
 * voice (pitch and formants scaled together, as a resampled recording), background noise at a
 * signal-to-noise ratio (seeded, so a set rebuilds bit for bit), trimming silence, and splicing
 * units together with known boundaries (the ground truth for per-unit scores).
 */
import { resample } from '../dsp/resample';
import type { Audio } from '../types';

/** A small seeded PRNG (mulberry32), so noise is the same on every build. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pitch AND formants times `factor` (duration divided by it): a recording played faster or slower. */
export function shiftVoice(audio: Audio, factor: number): Audio {
  if (!(factor > 0)) throw new Error(`shiftVoice: factor must be positive, got ${factor}`);
  return resample({ samples: audio.samples, sampleRate: audio.sampleRate * factor }, audio.sampleRate);
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length));

/** White noise at `snrDb` below the clip's level (RMS over the clip's louder half, so silence does not dilute it). */
export function addNoise(audio: Audio, snrDb: number, seed = 1): Audio {
  const sorted = Float32Array.from(audio.samples, Math.abs).sort();
  const loud = rms(sorted.subarray(Math.floor(sorted.length / 2)));
  const level = loud / 10 ** (snrDb / 20);
  const rand = seededRandom(seed);
  // Uniform noise of RMS `level`: amplitude level * sqrt(3).
  const amp = level * Math.sqrt(3);
  return { samples: audio.samples.map((v) => v + (rand() * 2 - 1) * amp), sampleRate: audio.sampleRate };
}

/** Cut leading and trailing silence: keep from the first to the last 10 ms frame above `relative` x the loudest frame, plus `padMs`. */
export function trimSilence(audio: Audio, { relative = 0.05, padMs = 15 }: { relative?: number; padMs?: number } = {}): Audio {
  const hop = Math.max(1, Math.round(audio.sampleRate / 100));
  const frames: number[] = [];
  for (let s = 0; s < audio.samples.length; s += hop) frames.push(rms(audio.samples.subarray(s, s + hop)));
  const peak = Math.max(0, ...frames);
  if (peak === 0) return audio;
  const on = frames.map((f) => f >= relative * peak);
  const first = on.indexOf(true);
  const last = on.lastIndexOf(true);
  const pad = Math.round((audio.sampleRate * padMs) / 1000);
  const from = Math.max(0, first * hop - pad);
  const to = Math.min(audio.samples.length, (last + 1) * hop + pad);
  return { samples: audio.samples.slice(from, to), sampleRate: audio.sampleRate };
}

/** Join clips (same sample rate) with short linear fades; returns the audio and each part's span in seconds. */
export function splice(parts: readonly Audio[], { fadeMs = 5, leadMs = 150 }: { fadeMs?: number; leadMs?: number } = {}): { audio: Audio; spans: Array<[number, number]> } {
  if (!parts.length) throw new Error('splice: no parts');
  const sr = parts[0]!.sampleRate;
  if (parts.some((p) => p.sampleRate !== sr)) throw new Error('splice: parts differ in sample rate');
  const lead = Math.round((sr * leadMs) / 1000);
  const total = parts.reduce((s, p) => s + p.samples.length, 0) + 2 * lead;
  const out = new Float32Array(total);
  const fade = Math.round((sr * fadeMs) / 1000);
  const spans: Array<[number, number]> = [];
  let at = lead;
  for (const p of parts) {
    const n = p.samples.length;
    for (let i = 0; i < n; i++) {
      const g = Math.min(1, (i + 1) / Math.max(1, fade), (n - i) / Math.max(1, fade));
      out[at + i] = p.samples[i]! * g;
    }
    spans.push([at / sr, (at + n) / sr]);
    at += n;
  }
  return { audio: { samples: out, sampleRate: sr }, spans };
}

/** The conditions an attempt is evaluated under, by name. */
export const CONDITIONS: Readonly<Record<string, (a: Audio, seed: number) => Audio>> = Object.freeze({
  clean: (a) => a,
  'voice-down': (a) => shiftVoice(a, 0.9),
  'voice-up': (a) => shiftVoice(a, 1.1),
  noise: (a, seed) => addNoise(a, 15, seed),
});
