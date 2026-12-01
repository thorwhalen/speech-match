import { describe, expect, it } from 'vitest';
import { parseMorae, parsePinyin, spokenTones, unitsOf } from '../src';

describe('pinyin', () => {
  it('reads tone marks and digits', () => {
    expect(parsePinyin('nǐ hǎo').map((s) => [s.base, s.tone])).toEqual([['ni', 3], ['hao', 3]]);
    expect(parsePinyin('xie4 xie5').map((s) => [s.base, s.tone])).toEqual([['xie', 4], ['xie', 5]]);
    expect(parsePinyin('nǚ')[0]).toMatchObject({ base: 'nv', tone: 3 });
  });

  it('cuts joined syllables, as standard spelling writes words', () => {
    const bt = (t: string) => parsePinyin(t).map((s) => s.base + s.tone);
    expect(bt('tī zúqiú')).toEqual(['ti1', 'zu2', 'qiu2']);
    expect(bt('Zhōngguó')).toEqual(['zhong1', 'guo2']);
    expect(bt('gōngfu')).toEqual(['gong1', 'fu5']); // a neutral syllable inside a word
    expect(bt('xiān')).toEqual(['xian1']); // one syllable, not xi + an
    expect(bt("xī'ān")).toEqual(['xi1', 'an1']); // the apostrophe marks the cut
    expect(bt('yǔmáoqiú')).toEqual(['yu3', 'mao2', 'qiu2']);
    expect(parsePinyin('zúqiú').map((s) => s.text)).toEqual(['zú', 'qiú']);
    expect(bt('nihao')).toEqual(['nihao5']); // no marks: not known to be pinyin, kept whole
    expect(bt('Ōuzhōu')).toEqual(['ou1', 'zhou1']); // capital marked vowels
    expect(bt('Àomén')).toEqual(['ao4', 'men2']);
    expect(bt('yìdiǎnr')).toEqual(['yi4', 'dian3']); // erhua: the r stays in the text
    expect(parsePinyin('yìdiǎnr').map((s) => s.text)).toEqual(['yì', 'diǎnr']);
    expect(bt('Xīān')).toEqual(['xi1', 'an1']); // two marks are two syllables, even without the apostrophe
    expect(bt('jiěr')).toEqual(['jie3']); // erhua on -ie stays one syllable, not ji + er
    expect(bt('yuèr')).toEqual(['yue4']);
    expect(bt('shíèr')).toEqual(['shi2', 'er4']); // the vowel-initial cut, when nothing else fits
    expect(bt('Tiānānmén')).toEqual(['tian1', 'an1', 'men2']);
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
