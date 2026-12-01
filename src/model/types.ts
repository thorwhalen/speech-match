/**
 * The model seam: a phone recogniser is anything that turns 16 kHz mono samples into per-frame
 * log-probabilities over a phone vocabulary with a CTC blank. ONNX models load through
 * `loadPhoneModel` (any runtime with onnxruntime's API, any byte source); a test or another
 * runtime can implement `PhoneModel` directly.
 */

export interface PhoneModel {
  /** Stable name, e.g. `japanese-hubert-phoneme-ctc@a36617c`. */
  readonly id: string;
  /** Token strings, indexed by token id. */
  readonly vocab: readonly string[];
  /** The CTC blank's token id. */
  readonly blank: number;
  /** Seconds per output frame. */
  readonly frameSeconds: number;
  /** Time of output frame 0 (seconds): what the model's front end and subsampling shift its frames by. */
  readonly frameOffset: number;
  /** Silence (seconds) the scorer adds on each side before running the model. */
  readonly padSeconds: number;
  /** Per-frame log-probabilities (frames x vocab), for 16 kHz mono samples in [-1, 1]. */
  logProbs(samples: Float32Array): Promise<Float32Array[]>;
}

/** How to fetch and run one ONNX phone recogniser. Plain data: a new model is a new spec. */
export interface ModelSpec {
  /** Short name used for the cache folder and `PhoneModel.id`. */
  name: string;
  /** Hugging Face repo and the exact revision (a commit), so the bytes never change under you. */
  repo: string;
  revision: string;
  /** Path of the ONNX file in the repo. */
  file: string;
  /** Download size in bytes, for a progress bar or a "this is a 63 MB download" note. */
  bytes: number;
  licence: string;
  /** Attribution to show when the licence asks for it (CC-BY). */
  attribution?: string;
  /** `waveform`: raw samples in, as wav2vec2/HuBERT take them; `fbank`: 80-bin Kaldi log-mel frames (k2/icefall models). */
  frontEnd: 'waveform' | 'fbank';
  /** Graph input names: the audio or features, and (fbank models) the frame-count input. */
  inputs: { audio: string; lengths?: string };
  /** `logits`: apply log-softmax; `log-probs`: already normalised. */
  output: 'logits' | 'log-probs';
  vocab: readonly string[];
  blank: number;
  frameSeconds: number;
  /** Time of output frame 0, seconds (e.g. ZIPA's subsampling emits (T-7)/2 frames: frame j sits at fbank frame 2j+3). */
  frameOffset: number;
  padSeconds: number;
}

/** The slice of onnxruntime's API this package uses (onnxruntime-web and onnxruntime-node both fit). */
export interface OrtLike {
  InferenceSession: { create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSession> };
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: readonly number[]) => unknown;
}
export interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: unknown; dims: readonly number[] }>>;
  readonly outputNames: readonly string[];
}

/** Returns a model file's bytes; where they come from (network, Cache API, a folder) is the caller's choice. */
export type FetchBytes = (url: string, info: { spec: ModelSpec; onProgress?: (loaded: number, total: number) => void }) => Promise<Uint8Array>;
