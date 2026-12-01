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
  it('mid-rank for ties (within a small tolerance), the top of the lower block below them', () => {
    const peaked = { n: 11, quantiles: [-6, -2, -1, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(nativePercentile(0, peaked)).toBeCloseTo(0.65, 9); // deciles 3..10 tied: mid-rank 6.5 / 10
    expect(nativePercentile(-1e-4, peaked)).toBeCloseTo(0.65, 9); // within the tolerance
    expect(nativePercentile(-0.5, peaked)).toBeCloseTo(0.25, 9); // halfway from rank 0.2 (-1) to rank 0.3 (where the tie starts)
    expect(nativePercentile(-1.5, peaked)).toBeCloseTo(0.15, 9);
    const mostlyZero = { n: 11, quantiles: [-4.959, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    expect(nativePercentile(-2.5, mostlyZero)).toBeLessThan(0.06); // below 90% of natives: near the bottom, not mid-table
    expect(nativePercentile(NaN, peaked)).toBeNaN();
    expect(nativePercentile(0, { n: 0, quantiles: [] })).toBeNaN();
    expect(nativePercentile(0, { n: 5, quantiles: new Array(11).fill(0) })).toBe(0.5);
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
    expect(r.detail.native).toBe('given'); // the table passed for this model (keyed by its id before '@')
  });

  it('flags the phone that is off, in the unit it belongs to', async () => {
    const r = (await accent(clip('m e r a N'), melon))!;
    const off = r.phones.filter((p) => p.deviates);
    expect(off.map((p) => [p.phone, p.unit])).toEqual([['o', 1]]);
    expect(off[0]!.heard).toBe('a');
    expect(r.units[1]!.score).toBeLessThan(r.units[0]!.score);
    expect(r.score).toBeLessThan(1);
  });

  it('a devoiced vowel left out counts as native', async () => {
    const r = (await accent(clip('s'), { text: 'ス', lang: 'ja' }))!;
    const u = r.phones.find((p) => p.phone === 'u')!;
    expect(u.span).toBeUndefined();
    expect([u.percentile, u.deviates]).toEqual([1, false]);
  });

  it('Mandarin syllables get a tone entry', async () => {
    const zh = fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-accent-zh@0');
    const a = createAccentScorer({ models: { zh }, native: { 'fake-accent-zh': { ...nativeStats, 'tone *': { n: 100, quantiles: [-9, -4, -3, -2, -1.5, -1, -0.8, -0.5, -0.3, -0.1, 0] } } } });
    const r = (await a(clip('▁ n i x ɑ ʊ'), { text: 'nǐ hǎo', lang: 'zh' }))!;
    expect(r.phones.filter((p) => p.phone.startsWith('tone')).map((p) => [p.phone, p.unit])).toEqual([['tone 2', 0], ['tone 3', 1]]); // 3-3 sandhi
    expect(r.phones.every((p) => Number.isFinite(p.percentile))).toBe(true);
  });

  it('an empty table for a model falls back on the shipped statistics', async () => {
    const shippedModel = { ...model, id: 'japanese-hubert-phoneme-ctc@x' };
    const a = createAccentScorer({ models: { ja: shippedModel }, native: { 'japanese-hubert-phoneme-ctc': {} } });
    const r = (await a(clip('m e r o N'), melon))!;
    expect(r.detail.native).toBe('shipped');
    expect(r.phones.every((p) => Number.isFinite(p.percentile))).toBe(true);
  });

  it('with no statistics for the model, there is nothing to place the phones among: unscored, with the reason', async () => {
    const a = createAccentScorer({ models: { ja: model }, native: { 'some-other-model': nativeStats } });
    const r = await a(clip('m e r o N'), melon);
    expect(r.score).toBeNaN();
    expect(r.detail.why).toMatch('no native statistics');
  });

  it('says why when the language or a phone cannot be scored', async () => {
    const why = async (text: string, lang: string) => (await accent(clip('r e'), { text, lang })).detail.why;
    expect(await why('レヴュー', 'ja')).toMatch('cannot spell');
    expect(await why('nǐ', 'zh')).toMatch('no phone model for language "zh"');
    expect(await why('bonjour', 'fr')).toMatch('no phone table for language "fr"');
    expect(await why('kamera', 'ja')).toMatch('not kana');
  });

  it('silence or a sound unlike the target scores 0, with the reason', async () => {
    const silent = await accent({ samples: new Float32Array(16000), sampleRate: 16000 }, melon);
    expect([silent.score, silent.detail.why]).toEqual([0, 'no speech heard']);
    const unsure = createAccentScorer({ models: { ja: model }, native: { 'fake-accent': nativeStats }, minConfidence: 0.95 }); // the fake model is 0.9 sure
    expect((await unsure(clip('m e r o N'), melon)).detail.why).toBe("the target's phones were not heard");
  });

  it('a single-unit target with nothing like speech heard scores 0, with the reason', async () => {
    const strict = createAccentScorer({ models: { ja: model }, native: { 'fake-accent': nativeStats }, minSpeechMass: { ja: 0.99 } });
    const r = await strict(clip('k a'), { text: 'カ', lang: 'ja' });
    expect([r.score, r.detail.why]).toEqual([0, 'nothing like speech heard']);
  });

  it('a single Mandarin syllable on noise has no voice; Japanese single kana are never voice-gated; a 0 floor turns it off', async () => {
    const { seededRandom } = await import('../src/eval/degrade');
    const rnd = seededRandom(4);
    const noise = () => ({ samples: Float32Array.from({ length: 16000 + 777 }, () => (rnd() - 0.5) * 0.4), sampleRate: 16000 });
    const zhModel = fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-accent-zh-voice@0');
    const stats = { 'fake-accent-zh-voice': { ...nativeStats, 'tone *': nativeStats['*'] } };
    const zh = createAccentScorer({ models: { zh: zhModel }, native: stats, minSpeechFrames: 0 });
    const r = await zh(noise(), { text: 'mā', lang: 'zh' });
    expect([r.score, r.detail.why]).toEqual([0, 'no voice heard']);
    const off = createAccentScorer({ models: { zh: zhModel }, native: stats, minSpeechFrames: 0, minVoiced: { zh: 0 } });
    expect((await off(noise(), { text: 'mā', lang: 'zh' })).detail.why).not.toBe('no voice heard');
    const ja = createAccentScorer({ models: { ja: model }, native: { 'fake-accent': nativeStats }, minSpeechFrames: 0, minSpeechMass: { ja: 0 } });
    expect((await ja(noise(), { text: 'カ', lang: 'ja' })).detail.why).not.toBe('no voice heard');
  });

  it('units carry their kind and span, like score() units', async () => {
    const r = await accent(clip('m e r o N'), melon);
    expect(r.units.map((u) => u.kind)).toEqual(['mora', 'mora', 'mora']);
    expect(r.units.every((u) => u.span && u.span[1] > u.span[0])).toBe(true);
  });
});

describe('buildNativeTable', () => {
  const model = fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-native@0');
  const renditions = Array.from({ length: 4 }, () => ({ audio: clip('▁ n i x ɑ ʊ'), target: { text: 'nǐ hǎo', lang: 'zh' } }));
  const base = { x: { n: 999, quantiles: new Array(11).fill(-1) }, '*': { n: 999, quantiles: new Array(11).fill(-2) }, 'tone *': { n: 999, quantiles: new Array(11).fill(-3) } };

  it('enough renditions: own phones, own pools, nothing from the base (one speaker per table)', async () => {
    const t = await buildNativeTable(renditions, model, { minSamples: 3, base });
    expect(t.n!.n).toBe(4);
    expect(t['*']!.n).toBe(20); // 4 x 5 phones
    expect(t['tone *']!.n).toBe(8); // 4 x 2 syllables
    expect(t.x!.n).toBe(4); // its own, not the base's
  });

  it('too few to pool: the base stands in for that group', async () => {
    const t = await buildNativeTable(renditions, model, { minSamples: 25, base });
    expect(t['*']).toBe(base['*']);
    expect(t.x).toBe(base.x);
    expect(t.n).toBeUndefined();
    expect(t['tone *']).toBe(base['tone *']); // 8 tone samples < 25
  });
});
