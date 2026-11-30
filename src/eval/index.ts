/** Evaluating a scorer on a labelled set (pure; runs in the browser too). */
export { evaluate, type EvalClip, type EvalReport, type EvaluateOptions, type GroupReport } from './evaluate';
export { auc, eer } from './metrics';
export { addNoise, CONDITIONS, seededRandom, shiftVoice, splice, trimSilence } from './degrade';
