/**
 * How much of a clip sounds like a voice: the share of its sounding frames (energy) with a voice-like
 * periodicity, i.e. YIN clarity of 0.5 or more at a real dip, between 70 and 1100 Hz. Speech is voiced
 * on most of its frames; noise (white, pink, brown, a breath, a tap, mains hum, rumble) on almost none.
 * Over the sounding frames only, so silence or a click away from a short word does not dilute it; by
 * clarity, so a breathy or noisy voice keeps some. Whispering is unvoiced, and so is a voice only below
 * 70 Hz (deep creak); a steady tone in the voice range is voiced.
 */
import { gridFor } from './frames';
import { pitchTrack } from './yin';

/** YIN clarity (at a real dip) at or above which a frame counts as voiced. */
export const VOICED_CLARITY = 0.5;

/** Voiced share of the frames flagged in `active` (one flag per 10 ms frame of `samples`' grid). */
export function voicedShare(samples: Float32Array, sampleRate: number, active: ArrayLike<number>): number {
  const grid = gridFor(sampleRate);
  const track = pitchTrack(samples, sampleRate, grid.hop, active.length, { maxHz: 1100 });
  let on = 0;
  let voiced = 0;
  for (let i = 0; i < active.length; i++) {
    if (!active[i]) continue;
    on++;
    if ((track[i]?.clarity ?? 0) >= VOICED_CLARITY) voiced++;
  }
  return on ? voiced / on : 0;
}
