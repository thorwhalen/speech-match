/**
 * The page the browser smoke test loads: `speech-match/model` exactly as a consumer imports it, with
 * the ONNX runtime either the package default (onnxruntime-web's CPU-only build) or onnxruntime-web's
 * full default build, and the model served from `host`.
 */
import { decodeAudio } from '../../src/browser';
import { createModelScorer, JA_HUBERT, loadPhoneModel, type OrtLike } from '../../src/model';

interface SmokeArgs {
  host: string;
  wavUrl: string;
  text: string;
  runtime: 'default' | 'all';
}

(window as unknown as { smoke: (a: SmokeArgs) => Promise<unknown> }).smoke = async ({ host, wavUrl, text, runtime }) => {
  const t0 = performance.now();
  // `default`: what the package loads on its own (the CPU-only build); `all`: onnxruntime-web's full default build, for comparison.
  const ort = runtime === 'all' ? () => import('onnxruntime-web') as unknown as Promise<OrtLike> : undefined;
  let progressEvents = 0;
  const model = await loadPhoneModel(JA_HUBERT, { host, ...(ort ? { ort } : {}), onProgress: () => progressEvents++ });
  const loadMs = performance.now() - t0;
  const audio = await decodeAudio(await (await fetch(wavUrl)).arrayBuffer());
  const scorer = createModelScorer({ models: { ja: model } });
  const t1 = performance.now();
  const r = await scorer(audio, { text, lang: 'ja' }, { tolerance: 0.5 });
  const scoreMs = performance.now() - t1;
  const caches = (globalThis as { caches?: CacheStorage }).caches;
  const cached = caches ? (await (await caches.open('speech-match-models')).keys()).length : -1;
  return { loadMs: Math.round(loadMs), scoreMs: Math.round(scoreMs), progressEvents, cachedEntries: cached, score: r.score, pass: r.pass, heard: r.detail.heard, units: r.units.map((u) => [u.label, u.expected, u.heard]), crossOriginIsolated: globalThis.crossOriginIsolated, threads: navigator.hardwareConcurrency };
};
