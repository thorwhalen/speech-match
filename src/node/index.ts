/**
 * Node-only helpers: WAV files, evaluation sets on disk, and the macOS TTS set builder.
 * Kept apart from the core (which runs in the browser) because they need `node:fs`.
 */
export { readWav, writeWav } from './wav';
export { loadSet, saveSet, type SetClip, type SetFile } from './set';
export { makeTtsSet, checkTtsRequirements, firstOfEachKey, parseVoiceList, pickSubstitute, seedOf, DEFAULT_TTS_LANGUAGES, DEFAULT_TTS_STYLES, type MakeTtsSetOptions, type TtsLanguage, type TtsWord } from './tts';
export { folderCache, nodeOrt, loadPhoneModelNode, createModelScorerNode, createPosteriorgramScorerNode, createAccentScorerNode, defaultModelCacheDir } from './models';
