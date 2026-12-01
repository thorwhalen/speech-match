/**
 * Node side of the model seam: a folder cache for model files (default `$XDG_CACHE_HOME/speech-match/models`,
 * else `~/.cache/speech-match/models`) and onnxruntime-node as the runtime when it is installed
 * (falling back to onnxruntime-web, which also runs in Node).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadPhoneModel, readBody, type LoadOptions } from '../model/onnx';
import { createModelScorer, type ModelScorerOptions } from '../model/scorer';
import { createPosteriorgramScorer, type PosteriorgramOptions } from '../model/posteriorgram';
import { createAccentScorer, type AccentOptions } from '../model/accent';
import type { FetchBytes, ModelSpec, OrtLike, PhoneModel } from '../model/types';

export const defaultModelCacheDir = () => join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'speech-match', 'models');

/** Model bytes from `dir/<name>/<revision>/<file>`, downloaded once. A partial download never lands under the final name. */
export function folderCache(dir: string = defaultModelCacheDir()): FetchBytes {
  return async (url, { spec, onProgress }) => {
    const path = join(dir, spec.name, spec.revision, spec.file);
    if (existsSync(path) && statSync(path).size === spec.bytes) return new Uint8Array(readFileSync(path));
    const bytes = await readBody(await fetch(url), spec.bytes, onProgress);
    if (bytes.length !== spec.bytes) throw new Error(`model download: got ${bytes.length} bytes, expected ${spec.bytes} (${url})`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.part`, bytes);
    renameSync(`${path}.part`, path);
    return bytes;
  };
}

/** onnxruntime-node if installed, else onnxruntime-web. */
export async function nodeOrt(): Promise<OrtLike> {
  try {
    return (await import('onnxruntime-node' as string)) as unknown as OrtLike;
  } catch {
    try {
      // The plain import: in Node it resolves to onnxruntime-web's Node build (its CPU-only browser build cannot run here).
      return (await import('onnxruntime-web' as string)) as unknown as OrtLike;
    } catch {
      throw new Error('a model scorer needs onnxruntime: npm install onnxruntime-node (or onnxruntime-web)');
    }
  }
}

/** `loadPhoneModel` with Node defaults: the folder cache and onnxruntime-node. */
export const loadPhoneModelNode = (spec: ModelSpec, opts: LoadOptions & { cacheDir?: string } = {}): Promise<PhoneModel> =>
  loadPhoneModel(spec, { ort: nodeOrt, fetchBytes: folderCache(opts.cacheDir), ...opts });

/** `createModelScorer` with Node defaults for loading the models (folder cache, onnxruntime-node). */
export const createModelScorerNode = (opts: ModelScorerOptions & { cacheDir?: string } = {}) => {
  const { cacheDir, load, ...rest } = opts;
  return createModelScorer({ ...rest, load: { ort: nodeOrt, fetchBytes: folderCache(cacheDir), ...load } });
};

/** `createPosteriorgramScorer` with Node defaults for loading the models (folder cache, onnxruntime-node). */
export const createPosteriorgramScorerNode = (opts: PosteriorgramOptions & { cacheDir?: string } = {}) => {
  const { cacheDir, load, ...rest } = opts;
  return createPosteriorgramScorer({ ...rest, load: { ort: nodeOrt, fetchBytes: folderCache(cacheDir), ...load } });
};

/** `createAccentScorer` with Node defaults for loading the models (folder cache, onnxruntime-node). */
export const createAccentScorerNode = (opts: AccentOptions & { cacheDir?: string } = {}) => {
  const { cacheDir, load, ...rest } = opts;
  return createAccentScorer({ ...rest, load: { ort: nodeOrt, fetchBytes: folderCache(cacheDir), ...load } });
};
