import { describe, expect, it } from 'vitest';
import { french, frDigits, judgeAnswer } from '../src/answer';
import { chinese, syllables, zhNumber } from '../src/answer/zh';

const zh = (guesses: string[], expected: string, leniency?: number) => judgeAnswer(guesses, expected, { language: chinese(), leniency });
const fr = (guesses: string[], expected: string) => judgeAnswer(guesses, expected, { language: french });

describe('a spoken Chinese answer', () => {
  it('passes whatever characters the recogniser picked for the same sounds', () => {
    expect(zh(['他叫什么'], '她叫什么').pass).toBe(true);
    expect(zh(['你好嘛'], '你好吗').pass).toBe(true);
  });
  it('passes inside a longer sentence, and reads digits as numerals', () => {
    expect(zh(['嗯我觉得是老师'], '老师').pass).toBe(true);
    expect(zh(['5点'], '五点').pass).toBe(true);
    expect(syllables('5点')).toEqual(['wu', 'dian']);
    expect([zhNumber(10), zhNumber(45), zhNumber(2026)]).toEqual(['十', '四十五', '二零二六']);
  });
  it('merges zh/z but not another word, nor n and l', () => {
    expect(zh(['自己'], '知己').pass).toBe(true);
    expect(judgeAnswer(['自己'], '知己', { language: chinese({ merge: false }), leniency: 1 }).pass).toBe(false);
    expect(zh(['再见'], '你好').pass).toBe(false);
    expect(zh(['你'], '李').pass).toBe(false);
  });
  it('takes pinyin as the expected answer, tone marks and ü included', () => {
    expect(zh(['旅行'], 'lǚ xíng', 1).pass).toBe(true);
    expect(judgeAnswer(['路'], 'lǜ', { language: chinese({ merge: false }) }).pass).toBe(false);
  });
  it('takes the best guess, and is stricter when asked', () => {
    expect(zh(['在家', '再见'], '再见')).toMatchObject({ pass: true, heard: '再见' });
    expect(zh(['我叫星'], '我叫星星').pass).toBe(true);
    expect(zh(['我叫星'], '我叫星星', 1).pass).toBe(false);
  });
});

describe('a spoken French answer', () => {
  it('ignores case, accents, punctuation and articles', () => {
    expect(fr(['le professeur'], 'professeur').pass).toBe(true);
    expect(fr(['tres'], 'Très !').score).toBe(1);
  });
  it('accepts one alternative of a gloss and drops its notes', () => {
    expect(french.readings!('Li (nom de famille)')).toEqual(['Li']);
    expect(fr(['quel'], 'quoi ; quel').pass).toBe(true);
    expect(fr(['heureux'], 'content, heureux').pass).toBe(true);
  });
  it('reads number words as digits', () => {
    expect(['quarante-cinq', 'vingt et un', 'soixante', 'dix-sept'].map(frDigits)).toEqual(['45', '21', '60', '17']);
    expect(fr(['3 heures moins le quart'], 'trois heures moins le quart').score).toBe(1);
  });
  it('accepts most of a sentence, not another meaning', () => {
    expect(fr(['je m appelle Li Fang'], 'Je m’appelle Li Fang, et toi ?').pass).toBe(true);
    expect(fr(['au revoir'], 'Bonjour !').pass).toBe(false);
  });
});

describe('the default language', () => {
  it('compares plain words, in any script', () => {
    expect(judgeAnswer(['Well, GOOD morning'], 'good morning!').score).toBe(1);
    expect(judgeAnswer(['привет'], 'Привет').pass).toBe(true);
  });
  it('never passes on nothing heard or nothing expected', () => {
    expect(judgeAnswer([], 'yes', { leniency: 0 }).pass).toBe(false);
    expect(judgeAnswer(['yes'], '', { leniency: 0 }).pass).toBe(false);
  });
});
