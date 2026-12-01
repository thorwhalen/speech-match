/**
 * Posteriorgram DTW: the default template method (DTW against the reference, cohort-normalised
 * against the competitors, units carried over from the reference, Mandarin tones from pitch) run
 * on a phone model's per-frame posteriors instead of MFCCs. Two renditions of a word by different
 * voices have different spectra but similar phone posteriors, which is why query-by-example search
 * finds posteriorgrams markedly more speaker-independent than spectral features. Needs a reference;
 * any language works (ZIPA is a universal phone recogniser), and no target text is required.
 */
import { createTemplateScorer, TEMPLATE_DEFAULTS, type Featurizer, type TemplateConfig } from '../scorers/template';
import type { Audio, Scorer } from '../types';
import { loadPhoneModel, type LoadOptions } from './onnx';
import { createModelScorer, prepare, type Prepared } from './scorer';
import { JA_HUBERT, ZIPA_SMALL } from './specs';
import type { PhoneModel } from './types';

type ModelSource = PhoneModel | (() => Promise<PhoneModel>);

export interface PosteriorgramOptions extends Partial<TemplateConfig> {
  /** Phone model per language, `*` for any other. Default: Japanese HuBERT for `ja`, ZIPA for everything else. */
  models?: Record<string, ModelSource>;
  load?: LoadOptions;
  /** When there is no reference to compare with. Default: the model-backed (GOP) scorer on the same models. */
  fallback?: Scorer;
  /** `drop`: renormalise each frame over the phones, ignoring the CTC blank (which dominates CTC frames and says little about which phone); `keep`: the raw posteriors. */
  blank?: 'drop' | 'keep';
  /** Floor on the frame similarity, so one mismatched frame costs at most -log(floor). */
  floor?: number;
}

/**
 * Template settings for posterior frames: no vocal-tract warps (posteriors do not need them), and the
 * no-competitor cost curve recalibrated for this distance (on the evaluation set, right words' DTW
 * cost has a median of 1.05 and a 95th percentile of 2.1; other words' 5th percentile is 2.1). With
 * competitors, the template's ratio-based defaults stand: a small grid moved nothing by more than a few points.
 */
export const POSTERIORGRAM_DEFAULTS: Partial<TemplateConfig> = {
  warps: [1],
  costLo: 1.2,
  costHi: 2.4,
  costSpan: 1.2,
};

/** -log of the frame similarity (the inner product of two posterior vectors), floored. */
const posteriorDistance = (floor: number) => (a: Float64Array, b: Float64Array) => {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += a[k]! * b[k]!;
  return -Math.log(Math.max(s, floor));
};

/** Which model frame a 10 ms analysis frame reads: the one nearest its centre, on the model's clock (padding and frame offset included), clamped. */
export function posteriorFrameIndex(frame: number, grid: { hop: number; win: number }, sampleRate: number, model: Pick<PhoneModel, 'frameOffset' | 'frameSeconds'>, pad: number, frames: number): number {
  const t = (frame * grid.hop + grid.win / 2) / sampleRate;
  return Math.max(0, Math.min(frames - 1, Math.round((t + pad - model.frameOffset) / model.frameSeconds)));
}

// Model outputs per clip, resolved before the (synchronous) template runs; one featurizer per model
// object and blank handling, so the template's per-featurizer cache is shared across scorers.
const resolved = new WeakMap<Audio, Map<PhoneModel, Prepared>>();
const featurizers = new WeakMap<PhoneModel, Map<string, Featurizer>>();
function featurizerFor(model: PhoneModel, blank: 'drop' | 'keep'): Featurizer {
  let byBlank = featurizers.get(model);
  if (!byBlank) featurizers.set(model, (byBlank = new Map()));
  if (!byBlank.has(blank)) {
    byBlank.set(blank, ({ audio, sampleRate, grid }, { from, to }) => {
      const p = resolved.get(audio)?.get(model);
      if (!p) throw new Error(`posteriorgram: no model output for this clip (${model.id})`);
      const out: Float64Array[] = [];
      for (let f = from; f <= to; f++) {
        const row = p.logp[posteriorFrameIndex(f, grid, sampleRate, model, p.pad, p.logp.length)]!;
        const v = Float64Array.from(row, (lp, k) => (blank === 'drop' && k === model.blank ? 0 : Math.exp(lp)));
        if (blank === 'drop') {
          const z = v.reduce((s, x) => s + x, 0) || 1;
          for (let k = 0; k < v.length; k++) v[k]! /= z;
        }
        out.push(v);
      }
      return out;
    });
  }
  return byBlank.get(blank)!;
}

export function createPosteriorgramScorer(opts: PosteriorgramOptions = {}): Scorer {
  const { models: given, load, fallback: givenFallback, blank = 'drop', floor = 1e-4, ...overrides } = opts;
  const sources: Record<string, ModelSource> = given ?? { ja: () => loadPhoneModel(JA_HUBERT, load), '*': () => loadPhoneModel(ZIPA_SMALL, load) };
  const loaded = new Map<string, Promise<PhoneModel>>();
  const modelFor = (lang: string) => {
    const key = sources[lang] ? lang : '*';
    const src = sources[key];
    if (!src) return null;
    if (!loaded.has(key)) {
      const p = typeof src === 'function' ? src() : Promise.resolve(src);
      p.catch(() => loaded.delete(key));
      loaded.set(key, p);
    }
    return loaded.get(key)!;
  };
  // The GOP scorer shares the same model promises, so a fallback never loads a model twice.
  const shared = Object.fromEntries(Object.keys(sources).map((k) => [k, () => modelFor(k)!]));
  const fallback = givenFallback ?? createModelScorer({ models: shared, load });
  const cfg = { ...TEMPLATE_DEFAULTS, ...POSTERIORGRAM_DEFAULTS, ...overrides };
  const templates = new Map<PhoneModel, Scorer>();

  return async (audio, target, { tolerance }) => {
    const refs = target.reference === undefined ? [] : Array.isArray(target.reference) ? target.reference : [target.reference];
    const lang = (target.lang ?? '').toLowerCase().split('-')[0]!;
    const modelP = refs.length ? modelFor(lang) : null;
    if (!modelP) {
      const r = await fallback(audio, target, { tolerance });
      return { ...r, detail: { ...r.detail, scorer: r.detail.scorer ?? 'fallback' } };
    }
    const model = await modelP;
    const clips = [audio, ...refs, ...(target.competitors ?? [])];
    await Promise.all(
      clips.map(async (c) => {
        let m = resolved.get(c);
        if (!m) resolved.set(c, (m = new Map()));
        if (!m.has(model)) m.set(model, await prepare(c, model));
      }),
    );
    let template = templates.get(model);
    if (!template) templates.set(model, (template = createTemplateScorer(cfg, { features: featurizerFor(model, blank), distance: posteriorDistance(floor) })));
    const r = await template(audio, target, { tolerance });
    return { ...r, detail: { ...r.detail, scorer: `posteriorgram:${model.id}` } };
  };
}
