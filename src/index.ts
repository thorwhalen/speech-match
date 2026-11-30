/**
 * speech-match: score a spoken word or syllable against a target, in the browser, with tunable
 * tolerance. `score(audio, target, { tolerance })` -> `{ score, pass, units, detail }`.
 * Pure TypeScript core (no DOM, no download); `speech-match/browser` adds decoding and the microphone, `speech-match/eval`
 * evaluating a scorer on a labelled set, `speech-match/node` WAV files, sets on disk and the macOS TTS set builder.
 */
export { score, DEFAULT_TOLERANCE, type ScoreArgs } from './score';
export { adaptTolerance, type AdaptOptions, type AdaptRecord } from './adapt';
export { createTemplateScorer, TEMPLATE_DEFAULTS, type TemplateConfig } from './scorers';
export { unitsOf, parsePinyin, parseMorae, spokenTones } from './units';
export type { Audio, MatchResult, Scorer, ScoreOptions, Target, UnitScore } from './types';
