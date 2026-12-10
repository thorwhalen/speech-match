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
  /** Sounding runs at most this many frames apart belong to one stretch. Default 30 (300 ms): a stop closure or ッ stays inside its word. */
  gap?: number;
  /** A stretch with at most this many sounding frames is a click or a tap when it stands alone beside a longer one. Default 8 (80 ms); 0 keeps everything. */
  burst?: number;
}

export interface Activity {
  /** Per frame: above the threshold, and not part of an isolated burst. */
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

/**
 * Clear the flags of isolated short bursts (a mic button's click, a tap): they would stretch the speech
 * span over the silence between them and the word. Only when some other stretch is longer than `burst`,
 * so a signal made of short sounds alone is kept as it is.
 */
function dropBursts(active: Uint8Array, gap: number, burst: number): void {
  const stretches: number[][] = [];
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    const last = stretches[stretches.length - 1];
    if (last && i - last[last.length - 1]! - 1 <= gap) last.push(i);
    else stretches.push([i]);
  }
  if (!stretches.some((s) => s.length > burst)) return;
  for (const s of stretches) if (s.length <= burst) for (const i of s) active[i] = 0;
}

export function activity(x: Float32Array, grid: FrameGrid, opts: ActivityOptions = {}): Activity {
  const { between = 0.35, pad = 3, minRms = 0.002, gap = 30, burst = 8 } = opts;
  const rms = frameRms(x, grid);
  const { threshold } = speechLevel(rms, { between, minRms });
  const active = new Uint8Array(rms.length);
  for (let i = 0; i < rms.length; i++) if (rms[i]! >= threshold) active[i] = 1;
  dropBursts(active, gap, burst);
  const start = active.indexOf(1);
  const end = active.lastIndexOf(1);
  if (start < 0) return { active, start: 0, end: -1, rms, threshold };
  return { active, start: Math.max(0, start - pad), end: Math.min(rms.length - 1, end + pad), rms, threshold };
}


/** When a live recording stops on its own (see `speechWatch`). */
export interface AutoStopOptions extends Pick<ActivityOptions, 'between' | 'minRms'> {
  /** Seconds of silence, counted once speech has started, after which the recording stops. Default 2. */
  silenceS?: number;
  /** Seconds after which the recording stops whatever is heard (memory and upload stay small). Default 20. */
  maxS?: number;
  /** Seconds of speech-level sound (counted by what the analyser actually saw) before speech has "started". Default 0.15: a tap or a click does not start the clock. */
  minSpeechS?: number;
  /** How far (dB) above the room's noise floor a sound must be to count as speech. Default 12: a steady noise never starts the clock. */
  contrastDb?: number;
  /** Seconds at the start during which nothing is judged (the microphone and its gain settle). Default 0.2. */
  warmupS?: number;
}

/** The defaults: a word or a short phrase said by a learner, who may take a while to start and pause between syllables. */
export const AUTO_STOP: Readonly<Required<Omit<AutoStopOptions, 'between' | 'minRms'>>> = Object.freeze({ silenceS: 2, maxS: 20, minSpeechS: 0.15, contrastDb: 12, warmupS: 0.2 });

export type WatchState = 'waiting' | 'speaking' | 'pause' | 'silence' | 'max';

/** Readings below this (about -100 dBFS) carry no information: digital silence while the microphone starts. */
const SILENT_RMS = 1e-5;
/** Readings needed before the noise floor is trusted (about 0.2 s at the usual 20 ms). */
const MIN_FLOOR_READINGS = 10;

/** A 1 dB histogram of levels from -100 to 0 dBFS: constant time per reading, whatever the length. */
function dbHistogram() {
  const LO = -100;
  const bins = new Uint32Array(101);
  let n = 0;
  return {
    add(db: number) {
      bins[Math.min(100, Math.max(0, Math.round(db - LO)))]! += 1;
      n += 1;
    },
    get count() {
      return n;
    },
    quantile(q: number): number {
      let want = Math.round(q * (n - 1));
      for (let i = 0; i < bins.length; i++) {
        if (want < bins[i]!) return LO + i;
        want -= bins[i]!;
      }
      return 0;
    },
  };
}

/**
 * Follows a live signal, one RMS reading at a time, and says when to stop: `silence` once speech has
 * started and then `silenceS` passed below the speech level, `max` at `maxS`. A slow start is never cut
 * (the silence clock runs only after speech), and a pause shorter than `silenceS` is kept.
 *
 * The noise floor is learnt from the readings before speech (after `warmupS`, digital zeros left out)
 * and frozen when speech starts; speech starts after `minSpeechS` of sound `contrastDb` above it. Once
 * started, a reading is speech above `speechLevel`'s formula (the scorer's: `between` of the way from
 * the floor to the loud readings), and never less than half the contrast above the floor. Someone who
 * talks without a pause from the first instant gives no floor to learn: the watch then stops at `maxS`.
 */
export function speechWatch(opts: AutoStopOptions = {}) {
  const { silenceS, maxS, minSpeechS, contrastDb, warmupS } = { ...AUTO_STOP, ...opts };
  const between = opts.between ?? 0.35;
  const minDb = toDb(opts.minRms ?? 0.002);
  const floor = dbHistogram();
  const loudLevels = dbHistogram();
  let floorDb = 0;
  let t = 0;
  let run = 0;
  let runLevels: number[] = [];
  let quiet = 0;
  let started = false;
  return {
    /** One more reading: its RMS, `dt` seconds after the previous one, over a window of `frameS` seconds (default `dt`). */
    push(rms: number, dt: number, frameS: number = dt): WatchState {
      t += dt;
      const db = toDb(rms);
      const informative = rms >= SILENT_RMS && t > warmupS;
      if (!started) {
        if (informative) {
          const loud = floor.count >= MIN_FLOOR_READINGS && db >= Math.max(minDb, floor.quantile(0.1) + contrastDb);
          if (loud) {
            run += Math.min(dt, frameS);
            runLevels.push(db);
            if (run >= minSpeechS) {
              started = true;
              floorDb = floor.quantile(0.1);
              runLevels.forEach(loudLevels.add);
            }
          } else {
            run = 0;
            runLevels = [];
            floor.add(db);
          }
        }
      } else {
        if (db >= floorDb + contrastDb) loudLevels.add(db);
        const peakDb = loudLevels.quantile(0.95);
        const threshold = Math.max(minDb, floorDb + between * (peakDb - floorDb), floorDb + contrastDb / 2);
        if (informative && db >= threshold) quiet = 0;
        else quiet += dt;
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
