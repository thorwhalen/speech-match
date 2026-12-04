/**
 * Where the speech is: an energy detector with a threshold set between the clip's own noise floor
 * and its loud frames (no fixed level, so a quiet phone recording and a loud studio clip both trim).
 */
import { frameRms, type FrameGrid } from './frames';

export interface ActivityOptions {
  /** Where the threshold sits between floor and peak, in dB, 0..1. Default 0.35. */
  between?: number;
  /** Frames kept on each side of the detected span. Default 3 (30 ms at a 10 ms hop). */
  pad?: number;
  /** Absolute floor below which nothing is speech (RMS). Default 0.002 (about -54 dBFS). */
  minRms?: number;
}

export interface Activity {
  /** Per frame: above the threshold. */
  active: Uint8Array;
  /** First and last frame of the speech span (inclusive, padded); `[0, -1]` when there is none. */
  start: number;
  end: number;
  rms: Float64Array;
  threshold: number;
}

const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!;
};

const toDb = (r: number) => 20 * Math.log10(r + 1e-9);

/**
 * The level above which a frame is speech, from the frames' own RMS: `between` (in dB) from their noise
 * floor (10th percentile) to their loud frames (95th), never under `minRms`. The one definition of
 * "speech" that the scorer's trimming (`activity`) and the live auto-stop (`speechWatch`) share, with
 * the floor and peak in dB so the caller can also ask how far the loud frames stand out.
 */
export function speechLevel(rms: ArrayLike<number>, { between = 0.35, minRms = 0.002 }: Pick<ActivityOptions, 'between' | 'minRms'> = {}): { threshold: number; floorDb: number; peakDb: number } {
  const db = Array.from(rms, toDb);
  const floorDb = quantile(db, 0.1);
  const peakDb = quantile(db, 0.95);
  return { threshold: Math.max(minRms, 10 ** ((floorDb + between * (peakDb - floorDb)) / 20)), floorDb, peakDb };
}

export function activity(x: Float32Array, grid: FrameGrid, opts: ActivityOptions = {}): Activity {
  const { between = 0.35, pad = 3, minRms = 0.002 } = opts;
  const rms = frameRms(x, grid);
  const { threshold } = speechLevel(rms, { between, minRms });
  const active = new Uint8Array(rms.length);
  let start = -1;
  let end = -1;
  for (let i = 0; i < rms.length; i++) {
    if (rms[i]! >= threshold) {
      active[i] = 1;
      if (start < 0) start = i;
      end = i;
    }
  }
  if (start < 0) return { active, start: 0, end: -1, rms, threshold };
  return { active, start: Math.max(0, start - pad), end: Math.min(rms.length - 1, end + pad), rms, threshold };
}


/** When a live recording stops on its own (see `speechWatch`). */
export interface AutoStopOptions extends Pick<ActivityOptions, 'between' | 'minRms'> {
  /** Seconds of silence, counted once speech has started, after which the recording stops. Default 1.5. */
  silenceS?: number;
  /** Seconds after which the recording stops whatever is heard (memory and upload stay small). Default 15. */
  maxS?: number;
  /** Seconds of continuous speech-level sound that count as "speech has started". Default 0.08 (the template scorer's `minSpeechFrames`, 8 frames of 10 ms). */
  minSpeechS?: number;
  /** How far (dB) the loud frames must stand above the noise floor for anything to count as speech: a steady noise never starts the clock. Default 12. */
  contrastDb?: number;
}

/** The defaults: a word or a short phrase said by a learner, who may take a while to start. */
export const AUTO_STOP: Required<Omit<AutoStopOptions, 'between' | 'minRms'>> = { silenceS: 1.5, maxS: 15, minSpeechS: 0.08, contrastDb: 12 };

export type WatchState = 'waiting' | 'speaking' | 'pause' | 'silence' | 'max';

/**
 * Follows a live signal, one RMS value at a time, and says when to stop: `silence` once speech has
 * started and then `silenceS` passed below the speech level, `max` at `maxS`. A slow start is never cut
 * (the silence clock runs only after speech), and a pause shorter than `silenceS` is kept. "Speech" is
 * `speechLevel` over everything heard so far, the same rule the scorer trims an attempt with.
 */
export function speechWatch(opts: AutoStopOptions = {}) {
  const { silenceS, maxS, minSpeechS, contrastDb } = { ...AUTO_STOP, ...opts };
  const level = { between: opts.between, minRms: opts.minRms };
  const heard: number[] = [];
  let t = 0;
  let run = 0;
  let quiet = 0;
  let started = false;
  return {
    /** One more RMS value, `dt` seconds after the previous one. */
    push(rms: number, dt: number): WatchState {
      t += dt;
      heard.push(rms);
      const { threshold, floorDb, peakDb } = speechLevel(heard, level);
      const loud = rms >= threshold && peakDb - floorDb >= contrastDb;
      if (loud) {
        run += dt;
        quiet = 0;
        if (run >= minSpeechS) started = true;
      } else {
        run = 0;
        if (started) quiet += dt;
      }
      if (t >= maxS) return 'max';
      if (!started) return 'waiting';
      if (quiet >= silenceS) return 'silence';
      return quiet > 0 ? 'pause' : 'speaking';
    },
    get started() {
      return started;
    },
    get elapsed() {
      return t;
    },
  };
}
