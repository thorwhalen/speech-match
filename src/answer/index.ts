/**
 * Did the speaker say the right thing, whatever their accent? A lenient judge of text: the guesses of a
 * speech recogniser (`recognize` in `speech-match/browser`) against the expected answer. Pure, no DOM.
 *
 * `judgeAnswer(guesses, expected, { language, leniency })`. The language is a value that says how to
 * read text: `plainWords` (default), `french`, or `chinese()` from `speech-match/answer/zh`.
 */
export * from './judge';
export { french, frDigits } from './fr';
