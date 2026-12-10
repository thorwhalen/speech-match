/**
 * Speech to text through a `Recognizer` seam. The default is the browser's own Web Speech API (on an
 * iPhone or iPad, Apple's dictation; in Chrome, Google's): no model is downloaded, and the platform may
 * send the audio to its maker to transcribe. An in-browser model would be a second `Recognizer`.
 * What was heard is judged by `speech-match/answer`.
 */

/** One hearing: the recogniser's distinct guesses, best first. Empty when nothing was heard. */
export interface Heard {
  transcripts: string[];
}

export interface RecognizeOptions {
  /** BCP 47: 'zh-CN', 'fr-FR'. */
  lang: string;
  /** How many guesses to ask for (more guesses: more lenient matching). */
  alternatives?: number;
  /** Stops listening (the learner pressed stop): the guesses so far are returned. */
  signal?: AbortSignal;
  /** Stops listening after this long. */
  timeoutMs?: number;
  /** Called when listening starts, then when speech is heard. */
  onState?: (s: 'listening' | 'hearing') => void;
}

export type Recognizer = (opts: RecognizeOptions) => Promise<Heard>;

/** Speech recognition cannot be used here (no Web Speech API, dictation turned off, no network). */
export class RecognitionUnavailable extends Error {
  override readonly name = 'RecognitionUnavailable';
  constructor(readonly reason: 'unsupported' | 'not-allowed' | 'network' | 'other', detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
  }
}

/* The Web Speech API's types are not in TypeScript's DOM lib everywhere: the few members used. */
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  start(): void;
  stop(): void;
}
type Ctor = new () => SpeechRecognitionLike;

const ctor = (): Ctor | undefined => {
  const w = globalThis as unknown as { SpeechRecognition?: Ctor; webkitSpeechRecognition?: Ctor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Whether this browser offers speech recognition at all (it may still be refused when asked). */
export const recognitionAvailable = (): boolean => !!ctor();

export const RECOGNIZE_DEFAULTS = Object.freeze({ alternatives: 5, timeoutMs: 12000 });

const REASONS: Record<string, RecognitionUnavailable['reason']> = { 'not-allowed': 'not-allowed', 'service-not-allowed': 'not-allowed', network: 'network' };

/** The Web Speech recogniser: listens once, until the speaker stops (or `signal`, or `timeoutMs`). */
export const webSpeech: Recognizer = ({ lang, alternatives = RECOGNIZE_DEFAULTS.alternatives, signal, timeoutMs = RECOGNIZE_DEFAULTS.timeoutMs, onState }) =>
  new Promise<Heard>((resolve, reject) => {
    const C = ctor();
    if (!C) return reject(new RecognitionUnavailable('unsupported'));
    if (signal?.aborted) return resolve({ transcripts: [] });
    const r = new C();
    r.lang = lang;
    r.interimResults = false;
    r.continuous = false;
    r.maxAlternatives = alternatives;
    const guesses: string[] = [];
    let failed: RecognitionUnavailable | undefined;
    r.onresult = (e) => {
      for (const result of Array.from(e.results)) for (const alt of Array.from(result)) if (alt.transcript.trim()) guesses.push(alt.transcript.trim());
    };
    r.onerror = (e) => {
      // 'no-speech' and 'aborted' are not failures: nothing (more) was heard.
      if (e.error !== 'no-speech' && e.error !== 'aborted') failed = new RecognitionUnavailable(REASONS[e.error] ?? 'other', e.message || e.error);
    };
    r.onspeechstart = () => onState?.('hearing');
    const stop = () => r.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    r.onend = () => {
      done();
      if (failed && !guesses.length) reject(failed);
      else resolve({ transcripts: [...new Set(guesses)] });
    };
    try {
      r.start();
    } catch (e) {
      return reject(new RecognitionUnavailable('other', String(e)));
    }
    timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    onState?.('listening');
  });

/** Hear the speaker once with `recognizer` (default: the device's own). */
export const recognize = (opts: RecognizeOptions, recognizer: Recognizer = webSpeech): Promise<Heard> => recognizer(opts);
