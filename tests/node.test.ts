import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliError, run } from '../src/cli/cli';
import { firstOfEachKey, parseVoiceList, pickSubstitute, saveSet, seedOf, writeWav } from '../src/node';
import { synth } from './synth';

describe('TTS set helpers', () => {
  const u = (key: string) => ({ key });
  it('picks a substitute not already in the word, deterministically', () => {
    const pool = ['a', 'b', 'c', 'd'].map(u);
    const word = [u('a'), u('b')];
    for (let k = 0; k < 2; k++) for (let w = 0; w < 5; w++) {
      const s = pickSubstitute(pool, word, k, w);
      expect(['c', 'd']).toContain(s.key);
      expect(pickSubstitute(pool, word, k, w)).toBe(s);
    }
  });
  it('throws when every pool unit is in the word', () => {
    expect(() => pickSubstitute([u('a'), u('b')], [u('a'), u('b')], 0, 0)).toThrow(/already in the word/);
    expect(() => pickSubstitute([], [u('a')], 0, 0)).toThrow(/empty pool/);
  });
  it('parses the say voice list, names with spaces and parentheses included', () => {
    const listing = 'Kyoko               ja_JP    # こんにちは! 私の名前はKyokoです。\nEddy (Chinese (China mainland)) zh_CN    # 你好！我叫Eddy。\nnot a voice line\n';
    expect(parseVoiceList(listing)).toEqual([{ name: 'Kyoko', locale: 'ja_JP' }, { name: 'Eddy (Chinese (China mainland))', locale: 'zh_CN' }]);
    const wide = 'Eddy (Chinese (China mainland))  zh_CN    # 你好！\n';
    expect(parseVoiceList(wide)).toEqual([{ name: 'Eddy (Chinese (China mainland))', locale: 'zh_CN' }]);
  });
  it('keeps the first of each key and names the duplicates (voices that fall back to the default)', () => {
    const r = firstOfEachKey(['Tingting', 'Eddy', 'Meijia', 'Flo'], (v) => (v === 'Meijia' ? 'b' : 'a'));
    expect(r.kept).toEqual(['Tingting', 'Meijia']);
    expect(r.dropped).toEqual([{ item: 'Eddy', sameAs: 'Tingting' }, { item: 'Flo', sameAs: 'Tingting' }]);
  });
  it('seeds from the clip id alone', () => {
    expect(seedOf('zh/eddy/nihao/noise')).toBe(seedOf('zh/eddy/nihao/noise'));
    expect(seedOf('zh/eddy/nihao/noise')).not.toBe(seedOf('zh/flo/nihao/noise'));
  });
});

describe('CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-cli-'));
  const a = join(dir, 'a.wav');
  const b = join(dir, 'b.wav');
  writeWav(a, synth({ from: [700, 1200], to: [700, 1200], f0: [140, 140] }));
  writeWav(b, synth({ from: [700, 1200], to: [700, 1200], f0: [200, 200] }));
  const out = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  afterEach(() => out.mockClear());
  const printed = () => out.mock.calls.map((c) => String(c[0])).join('\n');

  it('scores with the bare form, with options first or last', async () => {
    await run([a, b]);
    expect(JSON.parse(printed()).score).toBeGreaterThan(0.5);
    out.mockClear();
    await run(['--lang', 'ja', a, b]);
    expect(JSON.parse(printed())).toHaveProperty('units');
    out.mockClear();
    await run(['score', a, b, '--tolerance', '0.2']);
    expect(JSON.parse(printed())).toHaveProperty('pass');
  });
  it('reports usage errors as CliError', async () => {
    await expect(run(['score', a])).rejects.toBeInstanceOf(CliError);
    await expect(run(['evaluate'])).rejects.toBeInstanceOf(CliError);
  });
  it('evaluates a set folder', async () => {
    const set = mkdtempSync(join(tmpdir(), 'sm-set-'));
    const clip = (id: string, word: string, role: 'reference' | 'attempt', f1: number, f0: number) => ({ id, file: `${id}.wav`, lang: 'x', word, speaker: role, condition: 'clean', role, correct: true, audio: synth({ from: [f1, 1200], to: [f1, 1200], f0: [f0, f0] }) });
    saveSet(set, { name: 'tiny', created: '2026-01-01' }, [clip('ra', 'a', 'reference', 700, 120), clip('rb', 'b', 'reference', 300, 120), clip('aa', 'a', 'attempt', 720, 190)]);
    await run(['evaluate', set]);
    expect(printed()).toMatch(/^all +n=1 +AUC 1/m);
  });
});
