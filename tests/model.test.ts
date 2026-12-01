/**
 * The model-backed scorer without a model download: CTC math against brute force, the phone tables,
 * and the scorer driven by a fake phone model that "hears" a scripted token sequence.
 */
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseMorae, score } from '../src';
import { ctcAlign, ctcForward, greedyDecode, japanesePhones, mandarinPhones, createModelScorer, cachedFetch, type Slot, JA_HUBERT, ZIPA_SMALL } from '../src/model';
import { folderCache } from '../src/node';
import type { Scorer } from '../src/types';
import { clip, fakeModel, heardMap } from './fake-model';

const lse = (xs: number[]) => {
  const m = Math.max(...xs);
  return m === -Infinity ? m : m + Math.log(xs.reduce((s, x) => s + Math.exp(x - m), 0));
};

/** Every frame path, collapsed CTC-style, kept when it spells the slots (alternatives, optional slots). */
function bruteForce(logp: Float32Array[], slots: Slot[], blank: number): number {
  const V = logp[0]!.length;
  const T = logp.length;
  const matches = (seq: number[], k = 0, i = 0): boolean => {
    if (k === slots.length) return i === seq.length;
    const s = slots[k]!;
    const ok = i < seq.length && (s.tokens === 'any' ? seq[i] !== blank : s.tokens.includes(seq[i]!));
    return (ok && matches(seq, k + 1, i + 1)) || (!!s.optional && matches(seq, k + 1, i));
  };
  const terms: number[] = [];
  for (let code = 0; code < V ** T; code++) {
    const path: number[] = [];
    let c = code;
    for (let t = 0; t < T; t++) (path.push(c % V), (c = Math.floor(c / V)));
    const seq = path.filter((v, t) => v !== blank && (t === 0 || v !== path[t - 1]));
    if (matches(seq)) terms.push(path.reduce((s, v, t) => s + logp[t]![v]!, 0));
  }
  return lse(terms);
}

function randomLogp(T: number, V: number, seed: number): Float32Array[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31), s / 2 ** 31);
  return Array.from({ length: T }, () => {
    const raw = Array.from({ length: V }, () => rnd() * 3);
    const z = lse(raw);
    return Float32Array.from(raw, (v) => v - z);
  });
}

describe('ctcForward / ctcAlign', () => {
  const cases: Array<[string, Slot[]]> = [
    ['a b', [{ tokens: [1] }, { tokens: [2] }]],
    ['a a (needs a blank)', [{ tokens: [1] }, { tokens: [1] }]],
    ['a [b] optional', [{ tokens: [1] }, { tokens: [2], optional: true }]],
    ['[a] b optional first', [{ tokens: [1], optional: true }, { tokens: [2] }]],
    ['a|b then c', [{ tokens: [1, 2] }, { tokens: [3] }]],
    ['a [b] [c] all but one optional', [{ tokens: [1] }, { tokens: [2], optional: true }, { tokens: [3], optional: true }]],
    ['a|b then b|c (overlapping alternatives)', [{ tokens: [1, 2] }, { tokens: [2, 3] }]],
    ['a [b] a (a skip that repeats a token)', [{ tokens: [1] }, { tokens: [2], optional: true }, { tokens: [1] }]],
  ];
  for (const [name, slots] of cases) {
    it(`matches brute force: ${name}`, () => {
      for (const seed of [1, 2, 3]) {
        const logp = randomLogp(5, 4, seed);
        expect(ctcForward(logp, slots, 0)).toBeCloseTo(bruteForce(logp, slots, 0), 6);
      }
    });
  }

  it('is -Infinity when the frames cannot hold the phones', () => {
    expect(ctcForward(randomLogp(2, 3, 1), [{ tokens: [1] }, { tokens: [1] }], 0)).toBe(-Infinity);
  });

  it('aligns each slot to the frames that carry it', () => {
    // Frames: blank, a, a, blank, b, blank.
    const script = [0, 1, 1, 0, 2, 0];
    const logp = script.map((k) => Float32Array.from([0, 1, 2], (v) => (v === k ? Math.log(0.9) : Math.log(0.05))));
    const al = ctcAlign(logp, [{ tokens: [1] }, { tokens: [2] }], 0);
    expect(al.spans).toEqual([[1, 3], [4, 5]]);
    expect(greedyDecode(logp, 0)).toEqual([1, 2]);
    // A skipped optional slot has no span.
    expect(ctcAlign(logp, [{ tokens: [1] }, { tokens: [2] }, { tokens: [1], optional: true }], 0).spans[2]).toBeNull();
  });
});

describe('phone tables', () => {
  const ja = (text: string) => japanesePhones(parseMorae(text).map((m) => m.text)).map((u) => u?.map((s) => s.alts[0] + (s.optional ? '?' : '')).join(' '));

  it('kana -> OpenJTalk phonemes', () => {
    expect(ja('カメラ')).toEqual(['k a', 'm e', 'r a']);
    expect(ja('サッカー')).toEqual(['s a', 'cl', 'k a', 'a']);
    expect(ja('メロン')).toEqual(['m e', 'r o', 'N']);
    expect(ja('コーヒー')).toEqual(['k o', 'o', 'h i', 'i']);
    expect(ja('シャツ')).toEqual(['sh a', 'ts u?']);
    expect(ja('ティ')).toEqual(['t i?']);
    expect(ja('ファン')).toEqual(['f a', 'N']);
    expect(ja('ス')).toEqual(['s u?']);
    expect(ja('チーズ')).toEqual(['ch i', 'i', 'z u']);
  });

  it('accepts devoiced vowels and long-vowel spellings', () => {
    expect(japanesePhones(['ス'])[0]![1]!.alts).toEqual(['u', 'U']);
    expect(japanesePhones(['と', 'う'])[1]![0]!.alts).toEqual(['u', 'o']);
  });

  it('pinyin -> ZIPA IPA', () => {
    const zh = (base: string) => mandarinPhones(base)?.map((s) => s.alts[0]).join(' ');
    expect(zh('ni')).toBe('n i');
    expect(zh('hao')).toBe('x ɑ ʊ');
    expect(zh('chi')).toBe('ʈ ʂ ʰ ɨ');
    expect(zh('xue')).toBe('ɕ ɥ œ');
    expect(zh('qu')).toBe('t ɕ ʰ y');
    expect(zh('you')).toBe('j o ʊ');
    expect(zh('shui')).toBe('ʂ w e ɪ');
    expect(zh('lv')).toBe('l y');
    expect(zh('xyz')).toBeUndefined();
  });
});

// ------------------------------------------------------------------ the scorer, with a fake model

describe('createModelScorer (fake model)', () => {
  const scorer = createModelScorer({ models: { ja: fakeModel(heardMap) }, fallback: (() => ({ score: 0.42, pass: false, units: [], detail: { mine: true } })) as Scorer });
  const melon = { text: 'メロン', lang: 'ja' };

  it('passes the right phones and fails another word', async () => {
    const right = await score(clip('m e r o N'), melon, { scorer });
    expect(right.pass).toBe(true);
    expect(right.score).toBeGreaterThan(0.9);
    expect(right.units.map((u) => u.label)).toEqual(['メ', 'ロ', 'ン']);
    expect(right.units.every((u) => u.span && u.span[1] > u.span[0])).toBe(true);
    expect(right.detail.scorer).toBe('fake@0');
    const other = await score(clip('k a m e r a'), melon, { scorer });
    expect(other.pass).toBe(false);
    expect(other.score).toBeLessThan(0.2);
  });

  it('a dropped ン is the lowest unit and fails the word', async () => {
    const r = await score(clip('m e r o'), melon, { scorer });
    expect(r.pass).toBe(false);
    const worst = r.units.reduce((w, u, i) => (u.score < r.units[w]!.score ? i : w), 0);
    expect(worst).toBe(2);
    expect(r.units[2]!.expected).toBe('N');
  });

  it('spans follow the phones in time', async () => {
    const r = await score(clip('m e r o N'), melon, { scorer });
    const starts = r.units.map((u) => u.span![0]);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    // 2 blank frames, then 5 frames per phone (3 phone + 2 blank), 20 ms each.
    expect(starts[0]).toBeCloseTo(0.04, 5);
    expect(starts[1]).toBeCloseTo(0.04 + 2 * 0.1, 5);
  });

  it('goes to the fallback when no model covers the language or there is no text', async () => {
    expect((await score(clip(''), { text: 'nǐ hǎo', lang: 'zh' }, { scorer })).detail).toMatchObject({ mine: true, scorer: 'fallback' });
    expect((await score(clip(''), { lang: 'ja' }, { scorer })).detail).toMatchObject({ mine: true, scorer: 'fallback' });
  });

  it('falls back on a mora the model cannot spell', async () => {
    const r = await score(clip('r e'), { text: 'レヴュー', lang: 'ja' }, { scorer });
    expect(r.detail).toMatchObject({ mine: true, scorer: 'fallback' });
  });

  it('Mandarin: phones from the model, tones from the pitch, against the reference', async () => {
    const zh = createModelScorer({ models: { zh: fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-zipa@0') }, referenceRelief: 0.5 });
    const target = { text: 'nǐ hǎo', lang: 'zh', reference: clip('▁ n i x ɑ ʊ') };
    const right = await score(clip('▁ n i x ɑ ʊ'), target, { scorer: zh });
    expect(right.pass).toBe(true);
    expect(right.units.map((u) => u.label)).toEqual(['nǐ', 'hǎo']);
    expect(right.units[0]!.expected).toBe('tone 2'); // 3-3 sandhi
    expect(right.units.every((u) => u.heard?.startsWith('tone '))).toBe(true);
    expect((right.detail.units as Array<{ heard: string }>).map((u) => u.heard)).toEqual(['n i', 'x ɑ ʊ']);
    const wrong = await score(clip('▁ t s a ɪ t ɕ j ɛ n'), target, { scorer: zh });
    expect(wrong.pass).toBe(false);
  });

  it('the tone gate caps a confidently wrong tone, and only a wrong one', async () => {
    // The test clips are a steady sine: a level contour, heard as tone 1.
    const model = fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-zipa@gate');
    const gated = createModelScorer({ models: { zh: model }, toneGate: 0, toneGateSlack: 0 });
    const open = createModelScorer({ models: { zh: model } });
    const wrong = { text: 'mà ma4', lang: 'zh' };
    const right = { text: 'mā ma1', lang: 'zh' };
    const a = clip('▁ m a m a');
    const [gw, ow, gr, or] = [await score(a, wrong, { scorer: gated }), await score(a, wrong, { scorer: open }), await score(a, right, { scorer: gated }), await score(a, right, { scorer: open })];
    expect(gw.units[0]!.heard).toBe('tone 1');
    expect(gw.units[0]!.score).toBeLessThan(ow.units[0]!.score);
    expect(gr.units.map((u) => u.score)).toEqual(or.units.map((u) => u.score));
  });

  it('a reference too short for the phones gives no relief, not NaN', async () => {
    const zh = createModelScorer({ models: { zh: fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-zipa@1') }, referenceRelief: 1 });
    const r = await score(clip('▁ t s a ɪ'), { text: 'nǐ hǎo', lang: 'zh', reference: clip('') }, { scorer: zh });
    expect(Number.isFinite(r.score)).toBe(true);
    expect(r.pass).toBe(false);
    expect((r.detail.units as Array<Record<string, unknown>>).every((u) => !('referenceGop' in u))).toBe(true);
  });

  it('silence and a 30 ms blip are no speech; a sound the model is unsure of is not the target', async () => {
    const silent = await score({ samples: new Float32Array(16000), sampleRate: 16000 }, melon, { scorer });
    expect([silent.score, silent.pass, silent.detail.why]).toEqual([0, false, 'no speech heard']);
    const blip = await score({ samples: Float32Array.from({ length: 480 }, (_, i) => 0.3 * Math.sin(i / 5)), sampleRate: 16000 }, melon, { scorer });
    expect(blip.detail.why).toBe('no speech heard');
    const unsure = createModelScorer({ models: { ja: fakeModel(heardMap) }, minConfidence: 0.95 }); // the fake model is 0.9 sure
    const r = await score(clip('m e r o N'), melon, { scorer: unsure });
    expect([r.score, r.detail.why]).toEqual([0, "the target's phones were not heard"]);
  });

  it('a single-unit target is exempt from the confidence floor (one devoiced mora is as faint as noise)', async () => {
    const unsure = createModelScorer({ models: { ja: fakeModel(heardMap) }, minConfidence: 0.95 });
    const r = await score(clip('k a'), { text: 'カ', lang: 'ja' }, { scorer: unsure });
    expect(r.detail.why).toBeUndefined();
    expect(r.pass).toBe(true);
  });

  it('a single-unit target has its own floor: the speech the model hears at all, whatever the target', async () => {
    const strict = createModelScorer({ models: { ja: fakeModel(heardMap) }, minSpeechMass: { ja: 0.5 } });
    // The fake model hears nothing but blanks here (non-blank mass 0.1 per frame): below the floor.
    const r = await score(clip(''), { text: 'カ', lang: 'ja' }, { scorer: strict });
    expect([r.score, r.detail.why]).toEqual([0, 'nothing like speech heard']);
    // Hearing the kana clears the default floor.
    const ok = await score(clip('k a'), { text: 'カ', lang: 'ja' }, { scorer });
    expect(ok.pass).toBe(true);
    expect(ok.detail.speechMass as number).toBeGreaterThan(0.04);
  });

  it('the speech floor reads only sounding frames, through padding and frame offset', async () => {
    // Real padding and offset. The fake emits its phones from its first frames on, which with 0.15 s of padding and
    // a 0.03 s offset puts 'k' in the padding (-0.08..-0.04 s) and 'a' at 0.02..0.06 s; the clip sounds for its
    // first 0.25 s only. Counted: the sounding frames 0..0.25 s (blank, 'a' x3, blanks), not the padding.
    const model = fakeModel(heardMap, undefined, 'fake-offset@0', { padSeconds: 0.15, frameOffset: 0.03 });
    const strict = createModelScorer({ models: { ja: model }, minSpeechMass: { ja: 0.3 } });
    const a = clip('k a');
    a.samples.fill(0, 4000); // silence after 0.25 s
    const r = await score(a, { text: 'カ', lang: 'ja' }, { scorer: strict });
    expect(r.detail.speechMass as number).toBeGreaterThan(0.4); // about (3 x 1 + 3 x 0.1) / 6 = 0.55
    expect(r.detail.why).not.toBe('nothing like speech heard');
  });

  it('only single-unit targets meet the speech floor; Mandarin has none', async () => {
    const strict = createModelScorer({ models: { ja: fakeModel(heardMap) }, minSpeechMass: { ja: 0.99 } });
    expect((await score(clip('m e r o N'), melon, { scorer: strict })).detail.why).toBeUndefined(); // multi-unit: confidence floor only
    const zh = createModelScorer({ models: { zh: fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-zipa@mass') } });
    const r = await score(clip('▁'), { text: 'mā', lang: 'zh' }, { scorer: zh });
    expect(r.detail.why).not.toBe('nothing like speech heard');
  });

  it('a single Mandarin syllable needs a voice: noise is rejected, a voiced syllable is not', async () => {
    const zh = createModelScorer({ models: { zh: fakeModel(heardMap, ZIPA_SMALL.vocab, 'fake-zipa@voice') } });
    const voiced = await score(clip('▁ m a'), { text: 'mā', lang: 'zh' }, { scorer: zh }); // the test clips are a steady sine: voiced
    expect(voiced.detail.why).toBeUndefined();
    const { seededRandom } = await import('../src/eval/degrade');
    const rnd = seededRandom(9);
    const noise = { samples: Float32Array.from({ length: 16000 + 333 }, () => (rnd() - 0.5) * 0.4), sampleRate: 16000 };
    // (the real model hears phones in noise; the voice floor does not depend on what it hears)
    const r = await score(noise, { text: 'mā', lang: 'zh' }, { scorer: zh });
    expect([r.score, r.detail.why]).toEqual([0, 'no voice heard']);
  });

  it('a floor passed for one language leaves the others at their defaults', async () => {
    const { mergeFloors, confidenceFloor, MODEL_DEFAULTS } = await import('../src/model/scorer');
    const merged = mergeFloors(MODEL_DEFAULTS.minConfidence, { ja: 0.05 });
    expect(confidenceFloor(merged, 'ja')).toBe(0.05);
    expect(confidenceFloor(merged, 'zh')).toBe(confidenceFloor(MODEL_DEFAULTS.minConfidence, 'zh'));
    expect(mergeFloors(MODEL_DEFAULTS.minConfidence, 0.2)).toBe(0.2);
  });

  it('a tone gate that went through JSON (Infinity becomes null) stays off', async () => {
    const { gateOn } = await import('../src/scorers/template');
    expect(gateOn(JSON.parse(JSON.stringify({ g: Infinity })).g)).toBe(false);
    expect(gateOn(0.6)).toBe(true);
  });

  it('units carry the phones expected and heard', async () => {
    const r = await score(clip('m e r a N'), melon, { scorer });
    expect(r.units.map((u) => u.phones)).toEqual([{ expected: 'm e', heard: 'm e' }, { expected: 'r o', heard: 'r a' }, { expected: 'N', heard: 'N' }]);
  });

  it('when the fallback cannot score either, the error says why the model scorer handed over', async () => {
    const strict = createModelScorer({ models: { ja: fakeModel(heardMap) } }); // default fallback: the template, which needs a reference
    await expect(score(clip('b o'), { text: 'bonjour', lang: 'fr' }, { scorer: strict })).rejects.toThrow(/no phone table for language "fr".*needs a reference/);
    const ok = await score(clip('b o'), { text: 'bonjour', lang: 'fr' }, { scorer });
    expect(ok.detail.fallbackReason).toMatch('no phone table for language "fr"');
  });

  it('retries a model that failed to load', async () => {
    let calls = 0;
    const flaky = createModelScorer({
      models: {
        ja: async () => {
          if (calls++ === 0) throw new Error('offline');
          return fakeModel(heardMap);
        },
      },
    });
    await expect(score(clip('m e r o N'), melon, { scorer: flaky })).rejects.toThrow('offline');
    expect((await score(clip('m e r o N'), melon, { scorer: flaky })).pass).toBe(true);
  });
});

describe('loadPhoneModel in Node', () => {
  it('refuses the browser runtime before downloading anything', async () => {
    const { loadPhoneModel } = await import('../src/model');
    const fetchBytes = vi.fn();
    await expect(loadPhoneModel(JA_HUBERT, { fetchBytes })).rejects.toThrow('speech-match/node');
    expect(fetchBytes).not.toHaveBeenCalled();
  });
});

describe('model byte sources', () => {
  afterEach(() => vi.unstubAllGlobals());
  const spec = { ...JA_HUBERT, bytes: 5 };

  it('folderCache downloads once, then reads the folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sm-models-'));
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4, 5])));
    vi.stubGlobal('fetch', fetchMock);
    const get = folderCache(dir);
    expect([...(await get('https://x/y', { spec }))]).toEqual([1, 2, 3, 4, 5]);
    expect([...(await get('https://x/y', { spec }))]).toEqual([1, 2, 3, 4, 5]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readdirSync(join(dir, spec.name, spec.revision, 'onnx'))).toEqual(['model_q4.onnx']);
  });

  it('rejects a truncated download', async () => {
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array([1, 2])));
    await expect(folderCache(mkdtempSync(join(tmpdir(), 'sm-models-')))('https://x/y', { spec })).rejects.toThrow('expected 5');
    await expect(cachedFetch()('https://x/y', { spec })).rejects.toThrow('expected 5');
  });
});
