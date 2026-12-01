/**
 * The phone recognisers this package knows, as data. Each is pinned to a Hub revision and fetched
 * at runtime (never bundled). Japanese: a HuBERT phoneme CTC on OpenJTalk's phone set (Apache-2.0).
 * Mandarin (and any language, coarser): ZIPA-CR small, a universal IPA phone recogniser (CC-BY-4.0:
 * show `attribution` where the scores are shown).
 */
import type { ModelSpec } from './types';

const HUBERT_VOCAB: Record<string, number> = {
  PAD: 0, UNK: 1, SOS: 2, EOS: 3, a: 4, i: 5, u: 6, e: 7, o: 8, I: 9, U: 10, k: 11, g: 12, s: 13, z: 14, t: 15, d: 16, n: 17, h: 18, b: 19, p: 20,
  m: 21, y: 22, r: 23, w: 24, f: 25, j: 26, v: 27, N: 28, cl: 29, sh: 30, ch: 31, ts: 32, ky: 33, gy: 34, hy: 35, by: 36, py: 37, my: 38, ny: 39,
  ry: 40, fy: 41, ty: 42, dy: 43, kw: 44, gw: 45, pau: 46, sil: 47,
};
const byId = (m: Record<string, number>) => Object.entries(m).sort((a, b) => a[1] - b[1]).map(([k]) => k);

/** `air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX`: 63 MB (4-bit), Apache-2.0, OpenJTalk phonemes, 20 ms frames. */
export const JA_HUBERT: ModelSpec = {
  name: 'japanese-hubert-phoneme-ctc',
  repo: 'air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX',
  revision: 'a36617c5fbf7cfde02caa067716961c03cf4d87e',
  file: 'onnx/model_q4.onnx',
  bytes: 63_010_793,
  licence: 'Apache-2.0',
  attribution: 'Japanese phone recogniser: prj-beatrice/japanese-hubert-base-phoneme-ctc-v4 (Apache-2.0), from rinna/japanese-hubert-base',
  frontEnd: 'waveform',
  inputs: { audio: 'input_values' },
  output: 'logits',
  vocab: byId(HUBERT_VOCAB),
  blank: 0,
  frameSeconds: 0.02,
  frameOffset: 0,
  padSeconds: 0.15,
};

const ZIPA_TOKENS = '<blk> <sos/eos> <unk> ▁ a b c d e f g h i j k l m n o p q r s t u v w x y z æ ç ð ø ħ ŋ œ ǀ ǁ ǂ ǃ ɐ ɑ ɒ ɓ ɔ ɕ ɖ ɗ ɘ ə ɛ ɜ ɞ ɟ ɠ ɢ ɣ ɤ ɥ ɦ ɧ ɨ ɪ ɬ ɭ ɮ ɯ ɰ ɱ ɲ ɳ ɴ ɵ ɶ ɸ ɹ ɺ ɻ ɽ ɾ ʀ ʁ ʂ ʃ ʄ ʈ ʉ ʊ ʋ ʌ ʍ ʎ ʏ ʐ ʑ ʒ ʔ ʕ ʘ ʙ ʛ ʜ ʝ ʟ ʡ ʢ ʰ ʲ ʷ ʼ ː ˞ ˠ ˤ ̃ ̚ ̥ ̩ ̪ ̴ ̺ β θ χ ᶑ ⱱ'.split(' ');

/** `anyspeech/zipa-small-crctc-500k` int8: 71 MB, CC-BY-4.0, 127 IPA tokens (no tones), fbank front end. */
export const ZIPA_SMALL: ModelSpec = {
  name: 'zipa-small-crctc',
  repo: 'anyspeech/zipa-small-crctc-500k',
  revision: 'dfe87c97662606fa6db90ad06f627d4363314744',
  file: 'model.int8.onnx',
  bytes: 70_677_672,
  licence: 'CC-BY-4.0',
  attribution: 'Phone recogniser: ZIPA (Zhu et al., ACL 2025), anyspeech/zipa-small-crctc-500k, CC-BY-4.0',
  frontEnd: 'fbank',
  inputs: { audio: 'x', lengths: 'x_lens' },
  output: 'log-probs',
  vocab: ZIPA_TOKENS,
  blank: 0,
  frameSeconds: 0.02,
  frameOffset: 0.03,
  padSeconds: 0.15,
};

/** The file's download URL at the pinned revision. */
export const modelUrl = (spec: ModelSpec, host = 'https://huggingface.co') => `${host}/${spec.repo}/resolve/${spec.revision}/${spec.file}`;
