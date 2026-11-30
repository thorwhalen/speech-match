import { describe, expect, it } from 'vitest';
import { boundaryCost, segment } from '../src/dsp/segment';

describe('segment', () => {
  it('cuts at the energy valley, not at the middle', () => {
    // Two "syllables" of 30 and 50 frames with a dip at frame 30.
    const energy = Array.from({ length: 80 }, (_, f) => (Math.abs(f - 30) < 2 ? 0.001 : 0.1));
    const feats = Array.from({ length: 80 }, (_, f) => Float64Array.from({ length: 12 }, () => (f < 30 ? 1 : -1)));
    const edges = segment(boundaryCost(energy, feats), 2);
    expect(edges[0]).toBe(0);
    expect(edges[2]).toBe(80);
    expect(Math.abs(edges[1]! - 30)).toBeLessThanOrEqual(2);
  });
  it('falls back to equal parts on a flat stretch and handles edge cases', () => {
    const flat = new Array(60).fill(0);
    expect(segment(flat, 3)).toEqual([0, 20, 40, 60]);
    expect(segment(flat, 1)).toEqual([0, 60]);
    expect(segment([0, 0, 0], 2)).toEqual([0, 2, 3]);
    expect(segment([0, 0], 4)).toEqual([0, 1, 1, 2, 2]); // fewer frames than units: empty units, said in the docstring
  });
});
