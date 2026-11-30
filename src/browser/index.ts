/**
 * Browser helpers: decode a Blob/URL to mono `Audio` with Web Audio, and record from the microphone.
 * Kept apart from the core so the core stays DOM-free.
 */
import type { Audio } from '../types';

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
  /** Stop and return what was said. */
  stop(): Promise<Audio>;
  cancel(): void;
}

/**
 * Listen on the microphone until `stop()`. Echo cancellation and noise suppression are OFF by
 * default: they distort exactly the features the scorer reads; `constraints` overrides.
 */
export async function listen({ constraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }: { constraints?: MediaTrackConstraints } = {}): Promise<Listening> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record here.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints });
  const rec = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const release = () => stream.getTracks().forEach((t) => t.stop());
  rec.start();
  return {
    stop: () => new Promise((resolve, reject) => {
      rec.onstop = () => {
        release();
        decodeAudio(new Blob(chunks, { type: rec.mimeType })).then(resolve, reject);
      };
      rec.stop();
    }),
    cancel() {
      rec.onstop = release;
      rec.stop();
    },
  };
}
