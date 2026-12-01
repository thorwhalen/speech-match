/**
 * `loadPhoneModel(spec)`: fetch an ONNX phone recogniser (through a cache), open it with
 * onnxruntime, and wrap it as a `PhoneModel`. The runtime and the byte source are arguments:
 * by default onnxruntime-web's CPU-only build (an optional peer dependency) and the browser's Cache API, so the
 * 60-70 MB download happens once per browser; Node passes onnxruntime-node and a folder cache
 * (`speech-match/node`).
 */
import { fbank } from '../dsp/fbank';
import { modelUrl } from './specs';
import type { FetchBytes, ModelSpec, OrtLike, PhoneModel } from './types';

export interface LoadOptions {
  /** onnxruntime module; default `import('onnxruntime-web/wasm')` (the CPU-only build). */
  ort?: OrtLike | (() => Promise<OrtLike>);
  /** Where the bytes come from; default `cachedFetch()` (Cache API when present, else plain fetch). */
  fetchBytes?: FetchBytes;
  /** Model host; a mirror or your own server can serve the same paths. */
  host?: string;
  onProgress?: (loaded: number, total: number) => void;
  /** Passed to `InferenceSession.create` (execution providers, threads). */
  sessionOptions?: Record<string, unknown>;
}

const CACHE_NAME = 'speech-match-models';

/** Node (not a browser, and not a web worker): checked before anything is downloaded. */
const isNode = () => typeof (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node === 'string' && typeof (globalThis as { window?: unknown }).window === 'undefined' && typeof (globalThis as { importScripts?: unknown }).importScripts === 'undefined';

/** Reads a response body, reporting progress as it arrives (shared by the browser and Node byte sources). */
export async function readBody(res: Response, total: number, onProgress?: (l: number, t: number) => void): Promise<Uint8Array> {
  if (!res.ok) throw new Error(`model download failed: HTTP ${res.status} ${res.statusText} for ${res.url}`);
  if (!res.body || !onProgress) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) (out.set(c, o), (o += c.length));
  return out;
}

/** Fetch with the browser Cache API when there is one (the URL pins a revision, so a hit is always valid). */
export function cachedFetch({ cacheName = CACHE_NAME }: { cacheName?: string } = {}): FetchBytes {
  return async (url, { spec, onProgress }) => {
    const caches = (globalThis as { caches?: CacheStorage }).caches;
    const cache = caches ? await caches.open(cacheName).catch(() => undefined) : undefined;
    const hit = await cache?.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
    const bytes = await readBody(await fetch(url), spec.bytes, onProgress);
    if (bytes.length !== spec.bytes) throw new Error(`model download: got ${bytes.length} bytes, expected ${spec.bytes} (${url})`);
    await cache?.put(url, new Response(bytes as BodyInit)).catch(() => undefined);
    return bytes;
  };
}

function logSoftmaxRows(data: Float32Array, frames: number, v: number, alreadyLog: boolean): Float32Array[] {
  const rows: Float32Array[] = [];
  for (let t = 0; t < frames; t++) {
    const row = data.slice(t * v, (t + 1) * v);
    if (!alreadyLog) {
      let m = -Infinity;
      for (let k = 0; k < v; k++) m = Math.max(m, row[k]!);
      let s = 0;
      for (let k = 0; k < v; k++) s += Math.exp(row[k]! - m);
      const lse = m + Math.log(s);
      for (let k = 0; k < v; k++) row[k]! -= lse;
    }
    rows.push(row);
  }
  return rows;
}

export async function loadPhoneModel(spec: ModelSpec, opts: LoadOptions = {}): Promise<PhoneModel> {
  // The CPU-only build: its WebAssembly is 14.8 MB where the default build's (WebGPU-capable) is 29.5 MB,
  // and the scorers only run on the CPU. Pass `ort` for another build (e.g. WebGPU).
  if (!opts.ort && isNode()) throw new Error(`${spec.name}: the default runtime is onnxruntime-web's browser build, which cannot run in Node; use speech-match/node (loadPhoneModelNode, createModelScorerNode) or pass \`ort\``);
  const ortArg = opts.ort ?? (() => import('onnxruntime-web/wasm') as unknown as Promise<OrtLike>);
  const ort = typeof ortArg === 'function' ? await ortArg() : ortArg;
  const fetchBytes = opts.fetchBytes ?? cachedFetch();
  const bytes = await fetchBytes(modelUrl(spec, opts.host), { spec, onProgress: opts.onProgress });
  const session = await ort.InferenceSession.create(bytes, opts.sessionOptions);
  const outName = session.outputNames[0]!;
  const v = spec.vocab.length;
  return {
    id: `${spec.name}@${spec.revision.slice(0, 7)}`,
    vocab: spec.vocab,
    blank: spec.blank,
    frameSeconds: spec.frameSeconds,
    frameOffset: spec.frameOffset,
    padSeconds: spec.padSeconds,
    async logProbs(samples) {
      const feeds: Record<string, unknown> = {};
      if (spec.frontEnd === 'waveform') feeds[spec.inputs.audio] = new ort.Tensor('float32', samples, [1, samples.length]);
      else {
        const f = fbank(samples);
        const dim = f[0]?.length ?? 80;
        const flat = new Float32Array(f.length * dim);
        f.forEach((row, i) => flat.set(row, i * dim));
        feeds[spec.inputs.audio] = new ort.Tensor('float32', flat, [1, f.length, dim]);
        if (spec.inputs.lengths) feeds[spec.inputs.lengths] = new ort.Tensor('int64', BigInt64Array.from([BigInt(f.length)]), [1]);
      }
      const out = (await session.run(feeds))[outName]!;
      const dims = out.dims;
      if (dims[dims.length - 1] !== v) throw new Error(`${spec.name}: model emits ${dims[dims.length - 1]} classes, the spec lists ${v}`);
      return logSoftmaxRows(out.data as Float32Array, dims[dims.length - 2]!, v, spec.output === 'log-probs');
    },
  };
}
