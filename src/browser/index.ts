/**
 * Browser helpers: decode a Blob/URL to mono `Audio` with Web Audio, and record from the microphone.
 * Kept apart from the core so the core stays DOM-free.
 */
import type { Audio } from '../types';
import { speechWatch, type AutoStopOptions, type WatchState } from '../dsp/vad';

export { AUTO_STOP, type AutoStopOptions, type WatchState } from '../dsp/vad';

let ctx: AudioContext | undefined;

/** Mono `Audio` from encoded bytes (wav, mp3, m4a, webm...), whatever the browser can decode. */
export async function decodeAudio(data: ArrayBuffer | Blob): Promise<Audio> {
  const bytes = data instanceof Blob ? await data.arrayBuffer() : data;
  ctx ??= new AudioContext();
  const buf = await ctx.decodeAudioData(bytes.slice(0));
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < out.length; i++) out[i]! += ch[i]! / buf.numberOfChannels;
  }
  return { samples: out, sampleRate: buf.sampleRate };
}

/** Fetch and decode a clip; decoded clips are cached by URL (cards reuse their references). */
const clips = new Map<string, Promise<Audio>>();
export function loadClip(url: string): Promise<Audio> {
  let p = clips.get(url);
  if (!p) {
    p = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`clip ${url}: ${r.status}`);
      return r.arrayBuffer();
    }).then(decodeAudio);
    p.catch(() => clips.delete(url));
    clips.set(url, p);
  }
  return p;
}

export interface Listening {
  /** Stop (if not already stopped on its own) and return what was said. Safe to call more than once. */
  stop(): Promise<Audio>;
  cancel(): void;
}

/** Why a recording stopped on its own. */
export type AutoStopReason = 'silence' | 'max';

export interface ListenOptions {
  constraints?: MediaTrackConstraints;
  /**
   * Stop on its own: after `silenceS` of silence once speech has started, and at `maxS` in any case
   * (defaults `AUTO_STOP`: 2 s and 20 s). `false` turns both off (the recording runs until `stop()`);
   * `{ silenceS: Infinity }` keeps only the cap. Silence is judged with the scorer's formula (`speechLevel`).
   */
  autoStop?: AutoStopOptions | false;
  /**
   * Called once when the recording stops on its own: the recorder is stopping, and `stop()` returns
   * its audio. A caller that shows "recording" must listen to this, since the recording ends without it.
   */
  onAutoStop?: (why: AutoStopReason) => void;
  /** Called when the watch's state changes, e.g. to show "listening" / "heard you". */
  onState?: (state: WatchState) => void;
}

/** How often the level is read, in ms; the analyser's window is about as long (a power of two of samples). */
const POLL_MS = 20;

const windowFor = (sampleRate: number) => 2 ** Math.min(11, Math.max(8, Math.round(Math.log2((sampleRate * POLL_MS) / 1000))));

/** A caller's callback that throws must not stop the watch (the cap is a memory guard). */
const safely = <A extends unknown[]>(f: ((...a: A) => void) | undefined, ...a: A) => {
  try {
    f?.(...a);
  } catch (e) {
    console.error(e);
  }
};

/**
 * A recorder that is recording `stream`. When it cannot start (its constructor or `start()` throws), the
 * microphone is released before the error goes on: the caller gets no handle to release it with.
 */
function startRecorder(stream: MediaStream): MediaRecorder {
  try {
    const rec = new MediaRecorder(stream);
    rec.start();
    return rec;
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
}

/**
 * Listen on the microphone until `stop()`, or until it stops on its own (`autoStop`). Echo cancellation
 * and noise suppression are OFF by default: they distort exactly the features the scorer reads;
 * `constraints` overrides.
 */
export async function listen({ constraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true }, autoStop = {}, onAutoStop, onState }: ListenOptions = {}): Promise<Listening> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record here.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  const rec = startRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  let timer: ReturnType<typeof setInterval> | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  const unwatch = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const release = () => {
    unwatch();
    source?.disconnect();
    stream.getTracks().forEach((t) => t.stop());
  };
  rec.onstop = release; // the recorder may end by itself (an error, an unplugged microphone)
  let done: Promise<Audio> | undefined;
  const finish = (): Promise<Audio> =>
    (unwatch(), done ??= new Promise((resolve, reject) => {
      rec.onstop = () => {
        release();
        decodeAudio(new Blob(chunks, { type: rec.mimeType })).then(resolve, reject);
      };
      if (rec.state === 'inactive') rec.onstop(new Event('stop'));
      else rec.stop();
    }));
  const watching = autoStop === false ? undefined : autoStop;
  if (watching && (watching.silenceS !== Infinity || watching.maxS !== Infinity)) {
    try {
      ctx ??= new AudioContext();
      void ctx.resume().catch(() => undefined);
      source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = windowFor(ctx.sampleRate);
      const frameS = analyser.fftSize / ctx.sampleRate;
      source.connect(analyser);
      const buf = new Float32Array(analyser.fftSize);
      const watch = speechWatch(watching);
      let last = performance.now();
      let shown: WatchState | undefined;
      timer = setInterval(() => {
        const now = performance.now();
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
        const state = watch.push(Math.sqrt(sum / buf.length), (now - last) / 1000, frameS);
        last = now;
        if (state === 'silence' || state === 'max') {
          void finish().catch(() => undefined);
          safely(onAutoStop, state);
        }
        if (state !== shown) safely(onState, (shown = state));
      }, POLL_MS);
    } catch (e) {
      // No watch (an old browser, a closed context): the recording still works, stopped by hand.
      unwatch();
      source?.disconnect();
      console.warn('speech-match: no auto-stop here', e);
    }
  }
  return {
    stop: finish,
    cancel() {
      unwatch();
      if (done) return;
      done = Promise.reject(new Error('cancelled'));
      done.catch(() => undefined);
      rec.onstop = release;
      if (rec.state !== 'inactive') rec.stop();
      else release();
    },
  };
}
