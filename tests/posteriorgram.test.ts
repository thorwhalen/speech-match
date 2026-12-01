/** The posteriorgram scorer (the template method on phone posteriors) and the template's two seams, with a fake phone model. */
import { describe, expect, it, vi } from 'vitest';
import { createTemplateScorer, score } from '../src';
import { createPosteriorgramScorer } from '../src/model';
import { clip, fakeModel, heardMap } from './fake-model';

describe('createPosteriorgramScorer (fake model)', () => {
  const scorer = createPosteriorgramScorer({ models: { '*': fakeModel(heardMap, undefined, 'fake-pg@0') } });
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
