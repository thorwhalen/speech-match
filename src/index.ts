/**
 * speech-match: score a spoken word or syllable against a target, in the browser, with tunable
 * tolerance. `score(audio, target, { tolerance })` -> `{ score, pass, units, detail }`.
 * Pure TypeScript core (no DOM, no download); `speech-match/browser` adds decoding and the microphone, `speech-match/node`
 * WAV files, evaluation sets and the macOS TTS set builder.
 */
export { score, DEFAULT_TOLERANCE, type ScoreArgs } from './score';
export { createTemplateScorer, TEMPLATE_DEFAULTS, type TemplateConfig } from './scorers';
export { unitsOf, parsePinyin, parseMorae, spokenTones } from './units';
export { evaluate, auc, eer, addNoise, CONDITIONS, seededRandom, shiftVoice, splice, trimSilence, type EvalClip, type EvalReport, type EvaluateOptions, type GroupReport } from './eval';
export type { Audio, MatchResult, Scorer, ScoreOptions, Target, UnitScore } from './types';
