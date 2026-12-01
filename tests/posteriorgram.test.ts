/** The posteriorgram scorer (the template method on phone posteriors) and the template's two seams, with a fake phone model. */
import { describe, expect, it, vi } from 'vitest';
import { createTemplateScorer, score } from '../src';
import { createPosteriorgramScorer, posteriorFrameIndex } from '../src/model';
import { clip, fakeModel, heardMap } from './fake-model';

describe('createPosteriorgramScorer (fake model)', () => {
  // Real padding and frame offset, so the 10 ms -> model frame mapping is exercised.
  const scorer = createPosteriorgramScorer({ models: { '*': fakeModel(heardMap, undefined, 'fake-pg@0', { padSeconds: 0.15, frameOffset: 0.03 }) } });
  const target = () => ({ reference: clip('k a m e r a'), competitors: [clip('t o m a t o'), clip('b a n a n a'), clip('p i a n o')] });

  it('passes the same phones and fails another word, without any target text', async () => {
    const t = target();
    const right = await score(clip('k a m e r a'), t, { scorer });
    const other = await score(clip('b a n a n a'), t, { scorer });
    expect(right.detail.scorer).toBe('posteriorgram:fake-pg@0');
    expect(right.pass).toBe(true);
    expect(other.pass).toBe(false);
    expect(right.score).toBeGreaterThan(other.score);
  });

  it('carries units over from the reference when there is text', async () => {
    const t = { ...target(), text: 'カメラ', lang: 'ja' };
    const r = await score(clip('k a m e r a'), t, { scorer });
    expect(r.units.map((u) => u.label)).toEqual(['カ', 'メ', 'ラ']);
    expect(r.units.every((u) => u.span)).toBe(true);
  });

  it('without a reference, falls back to the GOP scorer on the same model', async () => {
    const r = await score(clip('k a m e r a'), { text: 'カメラ', lang: 'ja' }, { scorer });
    expect(r.detail.scorer).toBe('fake-pg@0');
    expect(r.pass).toBe(true);
  });
});

describe('posteriorFrameIndex', () => {
  const grid = { hop: 160, win: 400 };
  const model = { frameOffset: 0.03, frameSeconds: 0.02 };
  it('maps a 10 ms frame centre onto the padded, offset model clock', () => {
    // Frame 0's centre is at 12.5 ms; +150 ms of padding, -30 ms of offset: 132.5 ms / 20 ms = 6.6 -> 7.
    expect(posteriorFrameIndex(0, grid, 16000, model, 0.15, 100)).toBe(7);
    expect(posteriorFrameIndex(10, grid, 16000, model, 0.15, 100)).toBe(12);
    expect(posteriorFrameIndex(10, grid, 16000, { frameOffset: 0, frameSeconds: 0.02 }, 0, 100)).toBe(6);
  });
  it('clamps to the frames the model produced', () => {
    expect(posteriorFrameIndex(500, grid, 16000, model, 0.15, 40)).toBe(39);
    expect(posteriorFrameIndex(0, grid, 16000, { frameOffset: 0.5, frameSeconds: 0.02 }, 0, 40)).toBe(0);
  });
});

describe('template seams', () => {
  it('uses the given features and frame distance', async () => {
    const distance = vi.fn(() => 0.5);
    const features = vi.fn((_clip: unknown, { from, to }: { from: number; to: number }) => Array.from({ length: to - from + 1 }, () => Float64Array.of(1, 2)));
    const scorer = createTemplateScorer({ warps: [1] }, { features, distance });
    const r = await score(clip(''), { reference: clip(''), competitors: [clip('')] }, { scorer });
    expect(features).toHaveBeenCalled();
    expect(distance).toHaveBeenCalled();
    expect(r.detail.cost).toBeCloseTo(0.5, 9);
  });
});
