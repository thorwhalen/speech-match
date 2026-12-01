/**
 * The data that crosses the package boundary: mono audio, a target, a result. All plain, JSON-ready
 * except the sample arrays, so a CLI, a worker or a test can build them.
 */

/** Mono PCM. Any sample rate: the scorers resample to their own. */
export interface Audio {
  samples: Float32Array;
  sampleRate: number;
}

/**
 * What should have been said. Every field is optional; a scorer uses what it can:
 * `reference` clips for acoustic matching, `text` (+ `lang`) for units and Mandarin tones,
 * `competitors` (other words' clips) to turn a distance into a calibrated score.
 */
export interface Target {
  /** The written target: pinyin (tone marks or digits) for `zh`, kana for `ja`, anything otherwise. */
  text?: string;
  /** BCP-47-ish language: `zh`, `ja`, ... Decides how `text` is split into units. */
  lang?: string;
  /** Characters, when known (Mandarin: used for 一/不 tone sandhi). */
  hanzi?: string;
  /** One or more recordings of the target said well. */
  reference?: Audio | Audio[];
  /** Recordings of OTHER words (e.g. the other cards): the impostors a distance is compared with. */
  competitors?: Audio[];
}

/** One unit of the target (a syllable, a mora, a tone) and how well it was matched. */
export interface UnitScore {
  /** What the unit is, as written: `hǎo`, `カ`, `tone 3`. */
  label: string;
  kind: 'syllable' | 'mora' | 'tone' | 'word';
  /** 0..1. */
  score: number;
  /** What was expected and what was heard, when the scorer can say (e.g. tone numbers). */
  expected?: string;
  heard?: string;
  /** Where the unit is in the ATTEMPT, seconds from its start, when the scorer can align it. */
  span?: [number, number];
  /** The unit's phones, expected and heard, when the scorer listens for phones (the model scorer). For Mandarin, `expected`/`heard` above are the tones and these are the sounds. */
  phones?: { expected: string; heard: string };
}

export interface MatchResult {
  /** 0..1, higher is better. */
  score: number;
  /** `score >= passMark(tolerance)`. */
  pass: boolean;
  /** Per-unit detail (syllables, morae, tones), in order. */
  units: UnitScore[];
  /** Scorer-specific numbers (distances, ranks, sub-scores), for display or calibration. */
  detail: Record<string, unknown>;
}

export interface ScoreOptions {
  /**
   * 0 (strict) .. 1 (anything goes). Default 0.5: broad. Moves the pass mark and how forgiving
   * the distance-to-score curve is.
   */
  tolerance?: number;
}

/** A scorer: the one seam. Sync or async (a model-backed scorer loads and runs asynchronously). */
export type Scorer = (audio: Audio, target: Target, opts: Required<ScoreOptions>) => MatchResult | Promise<MatchResult>;
