import { describe, expect, it } from 'vitest';
import { createTemplateScorer, DEFAULT_TOLERANCE, score, TEMPLATE_DEFAULTS } from '../src';
import { classifyTone, contour, semitoneTrack } from '../src/dsp/tone';
import { pitchTrack } from '../src/dsp/yin';
import { seededRandom } from '../src/eval/degrade';
import { synth } from './synth';

const A = { from: [700, 1200], to: [700, 1200], f0: [140, 140] } as const;
const B = { from: [300, 2300], to: [300, 2300], f0: [140, 140] } as const;
const C = { from: [700, 1200], to: [300, 2300], f0: [140, 140] } as const;
const mk = (v: typeof A | typeof B | typeof C, f0?: [number, number]) => synth({ from: [...v.from], to: [...v.to], f0: f0 ?? [...v.f0] });

describe('score', () => {
  const competitors = [mk(B), mk(C)];
  it('scores the same word (another voice) high and another word low', async () => {
    const attempt = synth({ from: [750, 1300], to: [750, 1300], f0: [210, 210] }); // a higher voice saying A
    const right = await score(attempt, { reference: mk(A), competitors });
    const wrong = await score(attempt, { reference: mk(B), competitors: [mk(A), mk(C)] });
    expect(right.score).toBeGreaterThan(0.7);
    expect(wrong.score).toBeLessThan(0.3);
    expect(right.pass).toBe(true);
  });
  it('is more forgiving as tolerance rises', async () => {
    const attempt = mk(C);
    const strict = await score(attempt, { reference: mk(A), competitors: [mk(B)] }, { tolerance: 0 });
    const loose = await score(attempt, { reference: mk(A), competitors: [mk(B)] }, { tolerance: 1 });
    expect(loose.score).toBeGreaterThanOrEqual(strict.score);
  });
  it('gives 0 for silence and rejects bad arguments', async () => {
    const silence = { samples: new Float32Array(16000), sampleRate: 16000 };
    expect((await score(silence, { reference: mk(A) })).score).toBe(0);
    await expect(score(mk(A), { reference: mk(A) }, { tolerance: 2 })).rejects.toThrow(/tolerance/);
    await expect(score(mk(A), {})).rejects.toThrow(/reference/);
  });
  it('noise with energy but no voice scores 0 (no voice heard), unless the target may be voiceless', async () => {
    const rnd = seededRandom(5);
    const noise = { samples: Float32Array.from({ length: 16000 }, () => (rnd() - 0.5) * 0.4), sampleRate: 16000 };
    const target = { reference: mk(A), competitors: [mk(B)] };
    const r = await score(noise, { ...target, text: 'カ', lang: 'ja' });
    expect([r.score, r.pass, r.detail.why]).toEqual([0, false, 'no voice heard']);
    // ス said alone may be fully devoiced: no voice is no reason to reject it.
    expect((await score(noise, { ...target, text: 'ス', lang: 'ja' })).detail.why).not.toBe('no voice heard');
    // A voice passes the gate.
    expect((await score(mk(A), { ...target, text: 'カ', lang: 'ja' })).detail.why).toBeUndefined();
    // A quiet room (low, filtered noise, as a mic hears when no one speaks) is no voice either, at every pole.
    // Some of it sits above the old floor of 0.1: the new one (0.3) is what rejects it.
    const shares: number[] = [];
    for (let k = 0; k < 24; k++) {
      let p = 0;
      const pole = [0.9, 0.97, 0.99][k % 3]!;
      const room = { samples: Float32Array.from({ length: 16000 }, () => (p = pole * p + 0.006 * (rnd() - 0.5))), sampleRate: 16000 };
      const r = await score(room, target);
      expect(r.detail.why).toBe('no voice heard');
      shares.push(r.detail.voiced as number);
    }
    expect(Math.max(...shares)).toBeGreaterThan(0.1);
    // A word whose morae are mostly devoiceable (ひとつ) gets a scaled floor, not an exemption.
    expect((await score(noise, { ...target, text: 'ひとつ', lang: 'ja' })).detail.why).toBe('no voice heard');
    // A word all of whose morae may be devoiced is exempt too.
    expect((await score(noise, { ...target, text: 'ふく', lang: 'ja' })).detail.why).not.toBe('no voice heard');
    // A click far from a short voiced word does not dilute the voicing (only sounding frames count): over the
    // whole span from the click, the voiced share would be about 0.07, under the floor.
    const v = synth({ from: [700, 1200], to: [700, 1200], f0: [140, 140], seconds: 0.2 }).samples;
    const clicked = new Float32Array(v.length + 44000);
    for (let i = 0; i < 80; i++) clicked[800 + i] = i % 2 ? 0.9 : -0.9;
    clicked.set(v, 44000);
    expect((await score({ samples: clicked, sampleRate: 16000 }, { ...target, text: 'カ', lang: 'ja' })).detail.why).not.toBe('no voice heard');
    // A word with a mora that cannot devoice (と) is not exempt.
    expect((await score(noise, { ...target, text: 'ひと', lang: 'ja' })).detail.why).toBe('no voice heard');
    // Mains hum (60 Hz, below the 70 Hz floor) has no period in range: no voice.
    const hum = { samples: Float32Array.from({ length: 16000 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 60 * i) / 16000) + 0.1 * Math.sin((2 * Math.PI * 120 * i) / 16000)), sampleRate: 16000 };
    expect((await score(hum, { ...target, text: 'カ', lang: 'ja' })).detail.why).toBe('no voice heard');
  });
  it('passIfNearest passes a try closer to the target than to every competitor, and not another word', async () => {
    const voice = (f1: number, f2: number, f0 = 140) => synth({ from: [f1, f2], to: [f1, f2], f0: [f0, f0] });
    const target = { reference: mk(A), competitors: [mk(B), voice(500, 900), voice(400, 2000)] };
    // A rough try at A (formants off), still nearer A than anything else.
    const rough = voice(650, 1350, 180);
    const strict = createTemplateScorer({ passBase: 2 }); // a pass mark nothing reaches
    const kind = createTemplateScorer({ passBase: 2, passIfNearest: true });
    expect((await score(rough, target, { scorer: strict })).pass).toBe(false);
    const r = await score(rough, target, { scorer: kind });
    expect(r.pass).toBe(true);
    expect(r.detail.nearest).toBe(true);
    // Another word (one of the competitors) is not nearest the target: it does not pass.
    expect((await score(mk(B), target, { scorer: kind })).pass).toBe(false);
    // Silence still fails first.
    expect((await score({ samples: new Float32Array(16000), sampleRate: 16000 }, target, { scorer: kind })).pass).toBe(false);
    // Too few competitors to judge "nearest": the pass mark alone.
    expect((await score(rough, { reference: mk(A), competitors: [mk(B)] }, { scorer: kind })).pass).toBe(false);
  });
  it('accepts an injected scorer', async () => {
    const r = await score(mk(A), {}, { scorer: () => ({ score: 0.42, pass: false, units: [], detail: {} }) });
    expect(r.score).toBe(0.42);
  });
  it('splits a two-syllable target into units and reads the tones', async () => {
    const ref = synth({ from: [700, 1200], to: [700, 1200], f0: [120, 120], seconds: 0.5 });
    const r = await score(ref, { text: 'ma1 ma1', lang: 'zh', reference: ref, competitors: [mk(B)] });
    expect(r.units).toHaveLength(2);
    expect(r.units[0]).toMatchObject({ label: 'ma1', kind: 'syllable' });
    // Each unit says where it is in the attempt: in order, inside the clip.
    const [a, b] = r.units.map((u) => u.span!);
    expect(a![0]).toBeLessThan(a![1]);
    expect(a![1]).toBeLessThanOrEqual(b![0] + 0.011);
    expect(b![1]).toBeLessThanOrEqual(ref.samples.length / ref.sampleRate + 0.011);
  });

  it('caps the word score when one unit is clearly wrong', async () => {
    const twoPart = (second: [number, number]) => {
      const p1 = synth({ from: [700, 1200], to: [700, 1200], f0: [140, 140], seconds: 0.35 }, 16000, 0);
      const p2 = synth({ from: second, to: second, f0: [140, 140], seconds: 0.35 }, 16000, 0);
      const pad = new Float32Array(3200);
      return { samples: Float32Array.from([...pad, ...p1.samples, ...p2.samples, ...pad]), sampleRate: 16000 };
    };
    // The competitors share neither half, so the whole-word comparison still prefers the target:
    // only the unit check can see that the second half is wrong.
    const target = { text: 'カメ', lang: 'ja', reference: twoPart([300, 2300]), competitors: [mk(B), mk(C), synth({ from: [450, 800], to: [450, 800], f0: [140, 140] })] };
    const wrongAttempt = twoPart([500, 900]);
    const capped = await score(wrongAttempt, target);
    const uncapped = await score(wrongAttempt, target, { scorer: createTemplateScorer({ unitSlack: 10 }) });
    const { unitSlack, unitSlackSpan } = TEMPLATE_DEFAULTS;
    expect(capped.score).toBeLessThan(uncapped.score);
    expect(capped.score).toBeCloseTo((capped.detail.worstUnit as number) + unitSlack + unitSlackSpan * DEFAULT_TOLERANCE, 6);
    expect(capped.units[1]!.score).toBeLessThan(capped.units[0]!.score);
    const right = await score(twoPart([310, 2250]), target);
    expect(right.score).toBeGreaterThan(capped.score);
  });
});

describe('tone contours', () => {
  it('classifies a rising and a falling glide', () => {
    const sr = 16000;
    const rising = synth({ from: [700, 1200], to: [700, 1200], f0: [110, 165] });
    const falling = synth({ from: [700, 1200], to: [700, 1200], f0: [165, 100] });
    const tone = (a: typeof rising) => {
      const st = semitoneTrack(pitchTrack(a.samples, sr, 160, Math.floor(a.samples.length / 160) - 6));
      const c = contour(st, 0, st.length)!;
      return classifyTone(c).tone;
    };
    expect(tone(rising)).toBe(2);
    expect(tone(falling)).toBe(4);
  });
});
