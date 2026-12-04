/**
 * Browser helpers: decode a Blob/URL to mono `Audio` with Web Audio, and record from the microphone.
 * Kept apart from the core so the core stays DOM-free.
 */
import type { Audio } from '../types';
import { speechWatch, type AutoStopOptions, type WatchState } from '../dsp/vad';

export { AUTO_STOP, type AutoStopOptions } from '../dsp/vad';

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
   * (defaults `AUTO_STOP`: 1.5 s and 15 s). `false` turns the silence stop off; `maxS` still applies
   * unless it is `Infinity`. Silence is judged with the scorer's own speech level (`speechLevel`).
   */
  autoStop?: AutoStopOptions | false;
  /** Called once when the recording stops on its own (the microphone is already off): call `stop()` for the audio. */
  onAutoStop?: (why: AutoStopReason) => void;
  /** Called on every reading (about every 20 ms) with the watch's state, e.g. to show "listening" / "heard you". */
  onState?: (state: WatchState) => void;
}

/** How often the level is read, in ms. */
const POLL_MS = 20;

/**
 * Listen on the microphone until `stop()`, or until it stops on its own (`autoStop`). Echo cancellation
 * and noise suppression are OFF by default: they distort exactly the features the scorer reads;
 * `constraints` overrides.
 */
export async function listen({ constraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true }, autoStop = {}, onAutoStop, onState }: ListenOptions = {}): Promise<Listening> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record here.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  let timer: ReturnType<typeof setInterval> | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  const release = () => {
    if (timer !== undefined) clearInterval(timer);
    source?.disconnect();
    stream.getTracks().forEach((t) => t.stop());
  };
  let done: Promise<Audio> | undefined;
  const finish = (): Promise<Audio> =>
    (done ??= new Promise((resolve, reject) => {
      rec.onstop = () => {
        release();
        decodeAudio(new Blob(chunks, { type: rec.mimeType })).then(resolve, reject);
      };
      if (rec.state === 'inactive') rec.onstop(new Event('stop'));
      else rec.stop();
    }));
  rec.start();
  const watching = autoStop === false ? { silenceS: Infinity } : autoStop;
  if (watching.silenceS !== Infinity || watching.maxS !== Infinity) {
    ctx ??= new AudioContext();
    void ctx.resume().catch(() => undefined);
    source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const watch = speechWatch(watching);
    let last = performance.now();
    timer = setInterval(() => {
      const now = performance.now();
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
      const state = watch.push(Math.sqrt(sum / buf.length), (now - last) / 1000);
      last = now;
      onState?.(state);
      if (state === 'silence' || state === 'max') {
        clearInterval(timer);
        void finish().catch(() => undefined);
        onAutoStop?.(state);
      }
    }, POLL_MS);
  }
  return {
    stop: finish,
    cancel() {
      if (done) return;
      done = Promise.reject(new Error('cancelled'));
      done.catch(() => undefined);
      rec.onstop = release;
      if (rec.state !== 'inactive') rec.stop();
      else release();
    },
  };
}
