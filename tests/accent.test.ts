/** Accent scoring with a fake phone model: native percentiles, flagged phones, native tables built from renditions. */
import { describe, expect, it } from 'vitest';
import { buildNativeTable, createAccentScorer, deciles, nativePercentile } from '../src/model';
import { ZIPA_SMALL } from '../src/model';
import { clip, fakeModel, heardMap } from './fake-model';

describe('nativePercentile and deciles', () => {
  const stats = { n: 11, quantiles: deciles([-10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0]) };
  it('interpolates within the deciles and clamps outside', () => {
    expect(stats.quantiles).toEqual([-10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0]);
    expect(nativePercentile(0, stats)).toBe(1);
    expect(nativePercentile(-5, stats)).toBeCloseTo(0.5, 9);
    expect(nativePercentile(-5.5, stats)).toBeCloseTo(0.45, 9);
    expect(nativePercentile(-11, stats)).toBe(0);
  });
  it('a value tied with many deciles counts as at the top of them', () => {
    const peaked = { n: 11, quantiles: [-6, -2, -1, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(nativePercentile(0, peaked)).toBe(1);
    expect(nativePercentile(-1.5, peaked)).toBeCloseTo(0.15, 9);
  });
});

describe('createAccentScorer (fake model)', () => {
  // Natives: pooled goodness mostly 0, a tail to -6.
  const nativeStats = { '*': { n: 100, quantiles: [-6, -2, -1, 0, 0, 0, 0, 0, 0, 0, 0] } };
  const model = fakeModel(heardMap, undefined, 'fake-accent@0');
  const accent = createAccentScorer({ models: { ja: model }, native: { 'fake-accent': nativeStats } });
  const melon = { text: 'メロン', lang: 'ja' };

  it('scores every phone, unit and the utterance; a native rendition scores 1 with nothing flagged', async () => {
    const r = (await accent(clip('m e r o N'), melon))!;
    expect(r.phones.map((p) => p.phone)).toEqual(['m', 'e', 'r', 'o', 'N']);
    expect(r.units.map((u) => u.label)).toEqual(['メ', 'ロ', 'ン']);
    expect(r.score).toBe(1);
    expect(r.phones.some((p) => p.deviates)).toBe(false);
    expect(r.detail.native).toBe('fake-accent'); // the model's id before '@'
  });

  it('flags the phone that is off, in the unit it belongs to', async () => {
    const r = (await accent(clip('m e r a N'), melon))!;
    const off = r.phones.filter((p) => p.deviates);
    expect(off.map((p) => [p.phone, p.unit])).toEqual([['o', 1]]);
    expect(off[0]!.heard).toBe('a');
    expect(r.units[1]!.score).toBeLessThan(r.units[0]!.score);
    expect(r.score).toBeLessThan(1);
  });

  it('returns null when the language or a phone cannot be scored', async () => {
    expect(await accent(clip('r e'), { text: 'レヴュー', lang: 'ja' })).toBeNull();
    expect(await accent(clip('n i'), { text: 'nǐ', lang: 'zh' })).toBeNull();
  });
});

describe('buildNativeTable', () => {
  it('measures per-phone and pooled statistics from renditions, falling back to a base table for rare phones', async () => {
    const model = fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-native@0');
    const renditions = Array.from({ length: 4 }, () => ({ audio: clip('▁ n i x ɑ ʊ'), target: { text: 'nǐ hǎo', lang: 'zh' } }));
    const base = { x: { n: 999, quantiles: new Array(11).fill(-1) } };
    const t = await buildNativeTable(renditions, model, { minSamples: 3, base });
    expect(t.n!.n).toBe(4);
    expect(t['*']!.n).toBe(4 * 5);
    expect(t.x!.n).toBe(4); // enough samples: its own statistics replace the base
    const strict = await buildNativeTable(renditions, model, { minSamples: 10, base });
    expect(strict.x).toBe(base.x); // too few: the base stays
    expect(strict.n).toBeUndefined();
    expect(strict['*']!.n).toBe(20); // pooled kept, since the base has none
  });
});
