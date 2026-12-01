/**
 * `speech-match/model`: the model-backed scorer and its parts. `createModelScorer()` is a drop-in
 * `scorer` for `score()`; the phone models (Japanese HuBERT, ZIPA) are fetched on first use and
 * cached, never bundled. Needs onnxruntime-web in the browser (an optional peer dependency).
 */
export { createModelScorer, MODEL_DEFAULTS, type ModelScorerConfig, type ModelScorerOptions, type ModelSource } from './scorer';
export { loadPhoneModel, cachedFetch, type LoadOptions } from './onnx';
export { JA_HUBERT, ZIPA_SMALL, modelUrl } from './specs';
export { ctcForward, ctcAlign, greedyDecode, type Slot, type Alignment } from './ctc';
export { japanesePhones, mandarinPhones, type PhoneSlot } from './phones';
export type { PhoneModel, ModelSpec, OrtLike, OrtSession, FetchBytes } from './types';
export { createPosteriorgramScorer, POSTERIORGRAM_DEFAULTS, posteriorFrameIndex, type PosteriorgramOptions } from './posteriorgram';
export { createAccentScorer, type AccentScorer, buildNativeTable, nativeSamples, nativePercentile, phoneGops, deciles, toneValue, type AccentResult, type AccentOptions, type PhoneAccent, type NativeTable, type NativePhoneStats, type BuildNativeOptions } from './accent';
export { NATIVE_GOP } from './native-gop';
