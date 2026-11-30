import { describe, expect, it } from 'vitest';
import { parseMorae, parsePinyin, spokenTones, unitsOf } from '../src';

describe('pinyin', () => {
  it('reads tone marks and digits', () => {
    expect(parsePinyin('nǐ hǎo').map((s) => [s.base, s.tone])).toEqual([['ni', 3], ['hao', 3]]);
    expect(parsePinyin('xie4 xie5').map((s) => [s.base, s.tone])).toEqual([['xie', 4], ['xie', 5]]);
    expect(parsePinyin('nǚ')[0]).toMatchObject({ base: 'nv', tone: 3 });
  });
  it('applies third-tone sandhi and 不/一', () => {
    expect(spokenTones(parsePinyin('nǐ hǎo'))).toEqual([2, 3]);
    expect(spokenTones(parsePinyin('bù shì'), '不是')).toEqual([2, 4]);
    expect(spokenTones(parsePinyin('yī bēi'), '一杯')).toEqual([4, 1]);
  });
});

describe('kana', () => {
  it('keeps small kana with their base and makes ッ ン ー morae', () => {
    expect(parseMorae('キャッター').map((m) => m.text)).toEqual(['キャ', 'ッ', 'タ', 'ー']);
    expect(parseMorae('ンカ').map((m) => m.kind)).toEqual(['moraic-n', 'plain']);
  });
  it('splits a target by language', () => {
    expect(unitsOf({ text: 'ni3 hao3', lang: 'zh' }).map((u) => u.tone)).toEqual([3, 3]);
    expect(unitsOf({ text: 'カタ', lang: 'ja' }).map((u) => u.kind)).toEqual(['mora', 'mora']);
    expect(unitsOf({ text: 'bonjour' })).toHaveLength(1);
  });
});
