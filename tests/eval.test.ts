import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addNoise, auc, eer, evaluate, seededRandom, shiftVoice, splice, trimSilence, type EvalClip } from '../src/eval';
import { loadSet, readWav, saveSet, writeWav } from '../src/node';
import { synth } from './synth';

describe('metrics', () => {
  it('computes ROC area with ties', () => {
    expect(auc([0.9, 0.8], [0.1, 0.2])).toBe(1);
    expect(auc([0.1], [0.9])).toBe(0);
    expect(auc([0.5], [0.5])).toBe(0.5);
    expect(auc([], [1])).toBeNaN();
  });
  it('finds the equal error rate', () => {
    expect(eer([0.9, 0.8, 0.7], [0.1, 0.2, 0.3]).rate).toBe(0);
    const e = eer([0.6, 0.4], [0.5, 0.3]);
    expect(e.rate).toBeCloseTo(0.5);
  });
});

describe('degradations', () => {
  const a = synth({ from: [700, 1200], to: [700, 1200], f0: [140, 140] });
  it('is deterministic', () => {
    expect(addNoise(a, 15, 3).samples).toEqual(addNoise(a, 15, 3).samples);
    expect(seededRandom(1)()).toBe(seededRandom(1)());
  });
  it('shifts the voice by resampling (shorter when higher)', () => {
    expect(shiftVoice(a, 1.1).samples.length).toBeLessThan(a.samples.length);
    expect(() => shiftVoice(a, 0)).toThrow(/positive/);
  });
  it('trims silence and splices with known spans', () => {
    const t = trimSilence(a);
    expect(t.samples.length).toBeLessThan(a.samples.length);
    const s = splice([t, t]);
    expect(s.spans).toHaveLength(2);
    expect(s.spans[1]![0]).toBeCloseTo(s.spans[0]![1], 6);
    expect(s.audio.samples.length / s.audio.sampleRate).toBeGreaterThan(s.spans[1]![1]);
  });
});

describe('sets on disk', () => {
  it('round-trips WAV and set.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sm-set-'));
    const audio = { samples: Float32Array.from([0, 0.5, -0.5, 0.25]), sampleRate: 16000 };
    writeWav(join(dir, 'x.wav'), audio);
    const back = readWav(join(dir, 'x.wav'));
    expect(back.sampleRate).toBe(16000);
    expect(back.samples[1]).toBeCloseTo(0.5, 3);
    saveSet(dir, { name: 't', created: '2026-01-01' }, [{ id: 'a', file: 'zh/a.wav', lang: 'zh', word: 'w', speaker: 's', condition: 'clean', role: 'reference', correct: true, audio }]);
    const { meta, clips } = loadSet(dir);
    expect(meta.name).toBe('t');
    expect(clips[0]).toMatchObject({ id: 'a', word: 'w', role: 'reference' });
    expect(clips[0]!.audio.samples.length).toBe(4);
  });
});

describe('evaluate', () => {
  // Three synthetic "words", a reference voice and an attempt voice (higher pitch, shifted formants).
  const words = {
    a: { from: [700, 1200], to: [700, 1200] },
    i: { from: [300, 2300], to: [300, 2300] },
    ai: { from: [700, 1200], to: [300, 2300] },
  } as const;
  const clip = (word: keyof typeof words, role: EvalClip['role'], f0: number, scale = 1, extra: Partial<EvalClip> = {}): EvalClip => ({
    id: `${role}/${word}/${f0}`,
    lang: 'x',
    word,
    speaker: role === 'reference' ? 'ref' : `v${f0}`,
    condition: 'clean',
    role,
    correct: true,
    audio: synth({ from: words[word].from.map((f) => f * scale) as [number, number], to: words[word].to.map((f) => f * scale) as [number, number], f0: [f0, f0] }),
    ...extra,
  });
  it('reports a separable set as separable, per group', async () => {
    const clips = [clip('a', 'reference', 120), clip('i', 'reference', 120), clip('ai', 'reference', 120), clip('a', 'attempt', 200, 1.08), clip('i', 'attempt', 200, 1.08), clip('ai', 'attempt', 200, 1.08)];
    const r = await evaluate(clips, { tolerances: [0.5] });
    expect(Object.keys(r.groups)).toEqual(['all', 'x', 'x/clean']);
    expect(r.groups.all!.auc).toBeGreaterThan(0.9);
    expect(r.groups.all!.top1).toBeGreaterThan(0.6);
    expect(r.groups.all!.passRates[0]!.positive).toBeGreaterThan(r.groups.all!.passRates[0]!.otherWord);
  });
  it('counts near misses and localisation trials', async () => {
    const zh = { lang: 'zh', text: 'ma1 ma1' };
    const clips = [clip('a', 'reference', 120, 1, zh), clip('i', 'reference', 120, 1, { lang: 'zh' }), clip('a', 'attempt', 200, 1, { ...zh, correct: false, wrongUnit: 1 })];
    const r = await evaluate(clips, { tolerances: [0.5] });
    expect(r.groups.all!.attempts).toBe(1);
    expect(r.groups.all!.localisation.trials).toBe(1);
    expect(r.groups.all!.localisation.chance).toBe(0.5);
    expect([0, 0.5, 1]).toContain(r.groups.all!.localisation.hit);
  });
});

describe('evaluate: validation and groups', () => {
  const ref = (lang: string, word: string, f1: number): EvalClip => ({ id: `r/${lang}/${word}`, lang, word, speaker: 'r', condition: 'clean', role: 'reference', correct: true, audio: synth({ from: [f1, 1200], to: [f1, 1200], f0: [120, 120] }) });
  const att = (lang: string, word: string, f1: number, condition = 'clean'): EvalClip => ({ ...ref(lang, word, f1), id: `a/${lang}/${word}/${condition}`, role: 'attempt', speaker: 'a', condition, audio: synth({ from: [f1 * 1.05, 1250], to: [f1 * 1.05, 1250], f0: [190, 190] }) });
  it('rejects tolerances out of range and attempts without a reference', async () => {
    await expect(evaluate([ref('x', 'a', 700)], { tolerance: Number('abc') })).rejects.toThrow(/0\.\.1/);
    await expect(evaluate([ref('x', 'a', 700), att('x', 'b', 300)])).rejects.toThrow(/no reference/);
  });
  it('groups by language and condition', async () => {
    const clips = [ref('x', 'a', 700), ref('x', 'b', 300), ref('y', 'a', 700), ref('y', 'b', 300), att('x', 'a', 700), att('y', 'b', 300, 'noise')];
    const r = await evaluate(clips, { tolerances: [0.5] });
    expect(Object.keys(r.groups).sort()).toEqual(['all', 'x', 'x/clean', 'y', 'y/noise']);
    expect(r.groups.x!.attempts).toBe(1);
    expect(r.groups.all!.attempts).toBe(2);
  });
});
