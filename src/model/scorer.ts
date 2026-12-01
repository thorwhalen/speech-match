/**
 * The model-backed scorer: a phone recogniser (CTC) scores the target's own phone sequence, unit by
 * unit, in the manner of segmentation-free goodness of pronunciation: a unit's score is how much
 * likelihood the attempt loses when that unit must be the expected phones rather than anything at
 * all (including nothing, so a dropped ン or ッ costs as much as a wrong one). It needs no
 * reference recording and no competitors, so it is speaker-independent; the units' spans come from
 * the best CTC alignment. Mandarin tones come from the pitch (the phone model has no tones),
 * against the reference's contour over the same syllable when a reference is given, else against
 * textbook shapes. Targets without a model for their language (or without text) go to `fallback`,
 * the template scorer by default.
 */
import { resample, normalise } from '../dsp/resample';
import { gridFor, frameCount } from '../dsp/frames';
import { activity } from '../dsp/vad';
import { voicedShare } from '../dsp/voicing';
import { pitchTrack } from '../dsp/yin';
import { contour, semitoneTrack } from '../dsp/tone';
import { scoreTone, type ToneMethod } from '../dsp/tone-score';
import { checkToneMethod, gateOn, toneOptions } from '../scorers/template';
import { createTemplateScorer } from '../scorers/template';
import { parsePinyin, spokenTones, unitsOf } from '../units';
import type { Audio, MatchResult, Scorer, Target, UnitScore } from '../types';
import { ctcAlign, ctcForward, greedyDecode, type Slot } from './ctc';
import { loadPhoneModel, type LoadOptions } from './onnx';
import { japanesePhones, mandarinPhones, type PhoneSlot } from './phones';
import { JA_HUBERT, ZIPA_SMALL } from './specs';
import type { PhoneModel } from './types';

export interface ModelScorerConfig {
  /** Nats lost per phone that give a unit score of 1/e, at tolerance 0 ... */
  unitScale: number;
  /** ... and added per unit of tolerance. */
  unitSpan: number;
  /** A word is capped at its worst unit + slack (+ slackSpan * tolerance): one wrong unit fails it. */
  unitSlack: number;
  unitSlackSpan: number;
  /** Mandarin: weight of the tone score in a syllable's score and in the word's. */
  toneInUnit: number;
  toneWeight: number;
  /** Tone distance (semitones) giving a tone score of 1/e at tolerance 0, and added per unit of tolerance. */
  toneScale: number;
  toneSpan: number;
  /** As in the template scorer: the tone comparison (`auto`, `contour`, `learned`), and the confidence above which a tone mismatch caps the syllable (default `Infinity`: never). */
  toneMethod: ToneMethod;
  toneGate: number;
  toneGateSlack: number;
  /** Pass mark = passBase - passSpan * tolerance. */
  passBase: number;
  passSpan: number;
  /**
   * 0..1: how much of what the model loses on the REFERENCE (a correct rendition it partly mishears)
   * is forgiven in the attempt, unit by unit. 0 ignores the reference for phones.
   */
  referenceRelief: number;
  /** Speech (by energy) shorter than this many 10 ms frames is "no speech heard": score 0. Short, since a quick devoiced kana (ス) holds little energy; the confidence floor catches what this lets through. */
  minSpeechFrames: number;
  /**
   * The model's mean confidence in the target's own phones (0..1) below which nothing like the target was
   * heard: score 0. Goodness of pronunciation alone is relative, so silence or noise, where the model is
   * unsure of everything, would otherwise pass. Per language (`*` for the rest; a map you pass overrides only
   * the languages it names): the Japanese model is less sure of fast speech, and much less of noise, than
   * ZIPA is. Targets of a single unit are exempt (one devoiced mora is as faint as noise): see `minSpeechMass`.
   */
  minConfidence: number | Record<string, number>;
  /**
   * For single-unit targets (one kana), which the confidence floor exempts: the model's mean non-blank
   * probability over the frames that hold sound, below which it heard nothing like speech: score 0
   * (`why: 'nothing like speech heard'`).
   * Target-free, so a faint devoiced ス still clears it while noise does not. Per language; measured for
   * Japanese only (right single kana 0.049 and up, noises 0.030 at most); ZIPA hallucinates phones on
   * noise, so Mandarin has none.
   */
  minSpeechMass: number | Record<string, number>;
  /**
   * For single-unit targets: the voiced share of the sounding frames (`voicedShare`) below which no voice
   * was heard: score 0 with `why: 'no voice heard'`. Per language; Mandarin only, where every syllable has
   * a voiced vowel: measured on single syllables cut from the evaluation set, 0.50 and up, against noises
   * at 0.089 at most (ZIPA hears phones in noise, so `minSpeechMass` cannot serve there). Not Japanese,
   * where one kana may be fully devoiced. A bare number applies to every language, Japanese included.
   */
  minVoiced: number | Record<string, number>;
}

export const MODEL_DEFAULTS: ModelScorerConfig = {
  unitScale: 1,
  unitSpan: 3.5,
  unitSlack: 0.2,
  unitSlackSpan: 0.2,
  toneInUnit: 0.4,
  toneWeight: 0.35,
  toneScale: 1.6,
  toneSpan: 3,
  toneMethod: 'auto',
  toneGate: Infinity,
  toneGateSlack: 0.2,
  passBase: 0.75,
  passSpan: 0.5,
  referenceRelief: 0,
  minSpeechFrames: 4,
  minConfidence: { ja: 0.04, zh: 0.12, '*': 0.12 },
  minSpeechMass: { ja: 0.04 },
  minVoiced: { zh: 0.25 },
};

/** A phone model, or a function that loads it (called once, on first use). */
export type ModelSource = PhoneModel | (() => Promise<PhoneModel>);

export interface ModelScorerOptions extends Partial<ModelScorerConfig> {
  /** Phone model per language, `*` for any other (used when the language's phone table can be spelled in its vocabulary). Default: Japanese HuBERT for `ja`, ZIPA for `zh`, loaded on first use. */
  models?: Record<string, ModelSource>;
  /** How the default models load (runtime, byte source, progress). */
  load?: LoadOptions;
  /** For targets no model covers (another language, text that is not kana or pinyin, a phone the model cannot spell). Default: the template scorer, which needs a reference. Its result says why in `detail.fallbackReason`; if it fails too, the error says why it was called. */
  fallback?: Scorer;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const SR = 16000;

/** Why `unitPhones` gives nothing for a target (null when it does): what a consumer should be told. */
export function unitPhonesWhy(target: Target, lang: string): string | null {
  if (!target.text?.trim()) return 'the target has no text (the model scorers score the expected phones of target.text)';
  if (lang !== 'ja' && lang !== 'zh') return `no phone table for language "${target.lang ?? ''}" (the model scorers know ja and zh)`;
  const specs = unitsOf(target);
  const notKana = lang === 'ja' && !/^[\u3041-\u30ff\s]+$/u.test(target.text);
  if (notKana || specs.some((x) => x.kind === 'word')) return `"${target.text}" is not ${lang === 'ja' ? 'kana' : 'pinyin with tone marks or digits'}`;
  if (!unitPhones(target, lang)) return `no phones known for some unit of "${target.text}"`;
  return null;
}

/** Expected phone slots per unit, or null when the language or a unit is not covered. */
export function unitPhones(target: Target, lang: string): PhoneSlot[][] | null {
  const specs = unitsOf(target);
  if (!specs.length || specs.some((s) => s.kind === 'word')) return null;
  const per = lang === 'ja' ? japanesePhones(specs.map((s) => s.label)) : lang === 'zh' ? parsePinyin(target.text ?? '').map((s) => mandarinPhones(s.base)) : null;
  if (!per || per.length !== specs.length || per.some((p) => !p || !p.length)) return null;
  return per as PhoneSlot[][];
}

export function createModelScorer(opts: ModelScorerOptions = {}): Scorer {
  const { models: given, load, fallback = createTemplateScorer(), ...overrides } = opts;
  const cfg: ModelScorerConfig = {
    ...MODEL_DEFAULTS,
    ...overrides,
    minConfidence: mergeFloors(MODEL_DEFAULTS.minConfidence, overrides.minConfidence),
    minSpeechMass: mergeFloors(MODEL_DEFAULTS.minSpeechMass, overrides.minSpeechMass),
    minVoiced: mergeFloors(MODEL_DEFAULTS.minVoiced, overrides.minVoiced),
  };
  checkToneMethod(cfg.toneMethod);
  const sources: Record<string, ModelSource> = given ?? { ja: () => loadPhoneModel(JA_HUBERT, load), zh: () => loadPhoneModel(ZIPA_SMALL, load) };
  const loaded = new Map<string, Promise<PhoneModel>>();
  const modelFor = (lang: string) => {
    const key = sources[lang] ? lang : '*';
    const src = sources[key];
    if (!src) return null;
    if (!loaded.has(key)) {
      const p = typeof src === 'function' ? src() : Promise.resolve(src);
      p.catch(() => loaded.delete(key)); // a failed download can be retried
      loaded.set(key, p);
    }
    return loaded.get(key)!;
  };

  return async (audio, target, { tolerance }) => {
    const lang = (target.lang ?? '').toLowerCase().split('-')[0]!;
    const phones = unitPhones(target, lang);
    const modelP = phones ? modelFor(lang) : null;
    // Not ours to score: hand over to the fallback, and say why (in the result, or in its error).
    const handOver = async (reason: string) => {
      try {
        const r = await fallback(audio, target, { tolerance });
        return { ...r, detail: { ...r.detail, scorer: 'fallback', fallbackReason: reason } };
      } catch (e) {
        throw new Error(`model scorer: ${reason}; the fallback scorer could not score it either: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    if (!phones) return handOver(unitPhonesWhy(target, lang) ?? 'no phones for the target');
    if (!modelP) return handOver(`no phone model for language "${lang}"`);
    const model = await modelP;
    const flat = toSlots(phones, model);
    if (!flat) return handOver(`${model.id} cannot spell every phone of the target`);
    const { slots, unitOf } = flat;
    const clip = await prepare(audio, model);
    const specs = unitsOf(target);
    const empty = (why: string): MatchResult => ({ score: 0, pass: false, units: [], detail: { why, scorer: model.id } });
    if (clip.speechFrames < cfg.minSpeechFrames) return empty('no speech heard');
    const ll = ctcForward(clip.logp, slots, model.blank);
    if (!Number.isFinite(ll)) return empty('too short for the expected phones');
    const al = ctcAlign(clip.logp, slots, model.blank);
    const heardTokens = greedyDecode(clip.logp, model.blank);
    // CTC puts each phone on a spike, often early, with blanks after it; a unit therefore runs from its
    // first phone's spike to the next unit's first spike (the last one to its own last frame).
    const own = specs.map((_, u) => framesOf(al.spans, unitOf, u));
    const spanFrames = own.map((f, u) => {
      if (!f) return null;
      const next = own.slice(u + 1).find((g) => g);
      return [f[0], next ? next[0] : f[1]] as [number, number];
    });

    // Tones (Mandarin): expected tones with sandhi; the reference's contour over the same syllable when there is one.
    const isZh = lang === 'zh';
    const syls = isZh ? parsePinyin(target.text ?? '') : [];
    const expectedTones = isZh ? spokenTones(syls, target.hanzi) : [];
    const refs = target.reference === undefined ? [] : Array.isArray(target.reference) ? target.reference : [target.reference];
    const ref = refs.length ? await prepare(refs[0]!, model) : null;
    const refContours = isZh && ref ? referenceContours(ref, slots, unitOf, specs.length, model) : [];
    const refGops = ref && cfg.referenceRelief > 0 ? unitGops(ref.logp, slots, unitOf, specs.length, model) : null;

    // Attempt contours and durations per syllable, from the alignment's spans.
    const secs = spanFrames.map((f) => (f ? ([Math.max(0, Math.min(clip.duration, model.frameOffset + f[0] * model.frameSeconds - clip.pad)), Math.max(0, Math.min(clip.duration, model.frameOffset + f[1] * model.frameSeconds - clip.pad))] as [number, number]) : null));
    // The last unit's span stops at its last phone spike: it runs on to the end of the speech (for its span, contour and duration).
    const lastSpanned = secs.map((sp, i) => (sp ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    if (lastSpanned >= 0) secs[lastSpanned] = [secs[lastSpanned]![0], Math.max(secs[lastSpanned]![1], Math.min(clip.duration, clip.speechEnd))];
    const attContours = secs.map((sp) => (isZh && sp ? contour(clip.st, Math.floor(sp[0] / clip.hopS), Math.ceil(sp[1] / clip.hopS)) : null));
    const durs = secs.map((sp) => (sp ? sp[1] - sp[0] : null));
    const spanned = durs.filter((d): d is number => d !== null);
    const meanDur = spanned.reduce((a, v) => a + v, 0) / Math.max(1, spanned.length);
    const relDur = durs.map((d) => (d !== null && meanDur > 0 ? d / meanDur : undefined));

    const unitScale = cfg.unitScale + cfg.unitSpan * tolerance;
    const gops = unitGops(clip.logp, slots, unitOf, specs.length, model, al.score);
    if (!gops) return empty('too short for the expected phones');
    const unitDetail: Array<Record<string, unknown>> = [];
    const units: Array<UnitScore & { tone?: number; acoustic: number }> = specs.map((s, u) => {
      const nOwn = unitOf.filter((x) => x === u).length;
      const raw = gops[u]!;
      const gop = Math.min(0, raw - cfg.referenceRelief * (refGops?.[u] ?? 0));
      const acoustic = clamp01(Math.exp(gop / (nOwn * unitScale)));
      const f = spanFrames[u];
      const out: UnitScore & { tone?: number; acoustic: number } = { label: s.label, kind: s.kind, score: acoustic, acoustic };
      if (secs[u]) out.span = secs[u]!;
      const expected = phones[u]!.map((p) => p.alts[0]).join(' ');
      const heard = f ? tokensIn(clip.logp, f, model) : '';
      unitDetail.push({ confidence: phoneConfidence(clip.logp, al.spans, slots, unitOf, u), gop: raw, ...(refGops ? { referenceGop: refGops[u] } : {}), expected, heard });
      out.phones = { expected, heard };
      if (!isZh) {
        out.expected = expected;
        out.heard = heard;
      }
      if (isZh && s.tone && attContours[u]) {
        const expectedTone = expectedTones[u] ?? s.tone;
        const prev = u > 0 ? { contour: attContours[u - 1]!, tone: expectedTones[u - 1] ?? syls[u - 1]?.tone ?? 0 } : null;
        const t = scoreTone({ attempt: attContours[u]!, reference: refContours[u], expected: expectedTone, previous: prev, relativeDuration: relDur[u] }, toneOptions(cfg, tolerance));
        if (t) {
          Object.assign(unitDetail[u]!, { tone: t.score, toneHeard: t.heard, toneConfidence: t.confidence });
          out.tone = t.score;
          out.expected = `tone ${expectedTone}`;
          out.heard = `tone ${t.heard}`;
          out.score = clamp01((1 - cfg.toneInUnit) * acoustic + cfg.toneInUnit * t.score);
          if (t.heard !== (expectedTones[u] ?? s.tone) && gateOn(cfg.toneGate) && t.confidence >= cfg.toneGate) out.score = Math.min(out.score, t.score + cfg.toneGateSlack);
        }
      }
      return out;
    });
    const acoustic = units.reduce((a, u) => a + u.acoustic, 0) / units.length;
    const tones = units.filter((u) => u.tone !== undefined).map((u) => u.tone!);
    const tone = tones.length ? tones.reduce((a, v) => a + v, 0) / tones.length : null;
    let total = tone === null ? acoustic : (1 - cfg.toneWeight) * acoustic + cfg.toneWeight * tone;
    const detail: Record<string, unknown> = { scorer: model.id, logLikelihood: ll, acoustic, heard: heardTokens.map((t) => model.vocab[t]).join(' '), units: unitDetail };
    if (tone !== null) detail.tone = tone;
    if (units.length > 1) {
      const worst = Math.min(...units.map((u) => u.score));
      detail.worstUnit = worst;
      total = Math.min(total, worst + cfg.unitSlack + cfg.unitSlackSpan * tolerance);
    }
    // Relative goodness cannot tell silence or noise from speech (the model is unsure of every phone there):
    // a word whose own phones the model is barely sure of anywhere was not heard at all.
    const confidence = unitDetail.reduce((a, d) => a + (d.confidence as number), 0) / Math.max(1, unitDetail.length);
    detail.confidence = confidence;
    // A single unit is exempt from the confidence floor (one devoiced mora, ス said fast, is as faint to the
    // model as noise is); it has its own, target-free floor instead.
    detail.speechMass = clip.speechMass;
    const unheard =
      units.length > 1
        ? confidence < confidenceFloor(cfg.minConfidence, lang) && "the target's phones were not heard"
        : (clip.speechMass < confidenceFloor(cfg.minSpeechMass, lang) && 'nothing like speech heard') || voiceMissing(clip, confidenceFloor(cfg.minVoiced, lang), detail);
    if (unheard) {
      detail.why = unheard;
      total = 0;
    }
    const score = clamp01(total);
    return { score, pass: score >= cfg.passBase - cfg.passSpan * tolerance, units: units.map(({ tone: _t, acoustic: _a, ...u }) => u), detail };
  };
}

// Per audio clip and model: its log-probs and pitch, computed once (references and attempts recur, and
// two scorers with different settings on the same model share the work).
const prepared = new WeakMap<Audio, Map<string, Promise<Prepared>>>();
/** A clip's model log-probabilities and pitch, computed once per clip and model (shared with the posteriorgram scorer). */
export function prepare(audio: Audio, model: PhoneModel): Promise<Prepared> {
  let m = prepared.get(audio);
  if (!m) prepared.set(audio, (m = new Map()));
  if (!m.has(model.id)) {
    const p = prepareClip(audio, model);
    p.catch(() => m!.delete(model.id));
    m.set(model.id, p);
  }
  return m.get(model.id)!;
}

export interface Prepared {
  logp: Float32Array[];
  /** Seconds of silence added before the clip. */
  pad: number;
  duration: number;
  /** Semitone track (relative to the speaker's median) on a 10 ms grid over the unpadded clip. */
  st: Array<number | null>;
  hopS: number;
  /** End of the speech (energy, no padding), seconds: where the last unit ends (CTC stops it at its last phone spike). */
  speechEnd: number;
  /** How many 10 ms frames hold speech (by energy): counted, not the span from the first to the last. */
  speechFrames: number;
  /** The model's mean non-blank probability over the frames that hold sound (energy). */
  speechMass: number;
  /** The clip (16 kHz, peak-normalised) and its sounding frames, for measures taken only when needed (voicing). */
  x: Float32Array;
  active: Uint8Array;
}

async function prepareClip(audio: Audio, model: PhoneModel): Promise<Prepared> {
  const x = normalise(resample(audio, SR).samples);
  const p = Math.round(model.padSeconds * SR);
  const padded = new Float32Array(x.length + 2 * p);
  padded.set(x, p);
  const logp = await model.logProbs(padded);
  const grid = gridFor(SR);
  const st = semitoneTrack(pitchTrack(x, SR, grid.hop, frameCount(x.length, grid)));
  const act = activity(x, grid, { pad: 0 });
  // Only frames that hold sound count: a breath or click away from a short kana must not dilute it.
  const frames = act.active.length;
  let mass = 0;
  let n = 0;
  logp.forEach((row, t) => {
    const sec = model.frameOffset + t * model.frameSeconds - p / SR;
    if (sec < 0 || sec > x.length / SR) return; // the silence the scorer padded on
    const f = Math.round((sec * SR - grid.win / 2) / grid.hop);
    if (f >= 0 && f < frames && act.active[f]) (mass += 1 - Math.exp(row[model.blank]!)), n++;
  });
  const speechMass = n ? mass / n : 0;
  return { speechMass, x, active: act.active, logp, pad: p / SR, duration: x.length / SR, st, hopS: grid.hop / SR, speechEnd: act.end >= act.start ? Math.min(x.length / SR, (act.end * grid.hop + grid.win) / SR) : x.length / SR, speechFrames: act.active.reduce((n, on) => n + (on ? 1 : 0), 0) };
}

/**
 * Flatten unit phones into CTC slots (token ids), with optional word-boundary slots for models that
 * have one. Null when a phone has no spelling in the model's vocabulary (the scorer then falls back).
 */
export function toSlots(phones: PhoneSlot[][], model: PhoneModel): { slots: Slot[]; unitOf: number[] } | null {
  const boundary = model.vocab.indexOf('▁');
  const slots: Slot[] = [];
  const unitOf: number[] = [];
  const edge = () => {
    if (boundary >= 0) (slots.push({ tokens: [boundary], optional: true }), unitOf.push(-1));
  };
  edge();
  for (const [u, unit] of phones.entries()) {
    if (u > 0) edge();
    for (const p of unit) {
      const ids = p.alts.map((a) => model.vocab.indexOf(a)).filter((i) => i >= 0);
      if (!ids.length) return null;
      slots.push({ tokens: ids, optional: p.optional });
      unitOf.push(u);
    }
  }
  edge();
  return { slots, unitOf };
}

function framesOf(spans: Array<[number, number] | null>, unitOf: number[], u: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  spans.forEach((s, i) => {
    if (s && unitOf[i] === u) (lo = Math.min(lo, s[0])), (hi = Math.max(hi, s[1]));
  });
  return Number.isFinite(lo) ? [lo, hi] : null;
}

function tokensIn(logp: Float32Array[], [a, b]: [number, number], model: PhoneModel): string {
  return greedyDecode(logp.slice(a, b), model.blank).map((t) => model.vocab[t]).filter((t) => t !== '▁').join(' ');
}

/**
 * Per unit: best-path log-probability with the unit's own phones, minus that with the unit free (any
 * phones or none). 0 when the expected phones are what the model hears best; very negative when it hears
 * something else there, or nothing.
 */
function unitGops(logp: Float32Array[], slots: Slot[], unitOf: number[], n: number, model: PhoneModel, best = ctcAlign(logp, slots, model.blank).score): number[] | null {
  if (!Number.isFinite(best)) return null; // the phones do not fit these frames: no information
  return Array.from({ length: n }, (_, u) => {
    const wild = slots.map((sl, i) => (unitOf[i] === u ? { tokens: 'any' as const, optional: true } : sl));
    return Math.min(0, best - ctcAlign(logp, wild, model.blank).score);
  });
}

/** The reference's pitch contour over each syllable, located by aligning the target's phones to it. */
function referenceContours(ref: Prepared, slots: Slot[], unitOf: number[], n: number, model: PhoneModel): Array<number[] | null> {
  const al = ctcAlign(ref.logp, slots, model.blank);
  return Array.from({ length: n }, (_, u) => {
    const f = framesOf(al.spans, unitOf, u);
    if (!f) return null;
    const from = Math.max(0, model.frameOffset + f[0] * model.frameSeconds - ref.pad);
    const to = model.frameOffset + f[1] * model.frameSeconds - ref.pad;
    return contour(ref.st, Math.floor(from / ref.hopS), Math.ceil(to / ref.hopS));
  });
}

/** How sure the model is of the unit's own phones where the alignment put them: the mean probability of the expected token over those frames (0..1). */
function phoneConfidence(logp: Float32Array[], spans: Array<[number, number] | null>, slots: Slot[], unitOf: number[], u: number): number {
  let sum = 0;
  let n = 0;
  slots.forEach((sl, i) => {
    const sp = spans[i];
    if (unitOf[i] !== u || !sp || sl.tokens === 'any') return;
    for (let t = sp[0]; t < sp[1]; t++) {
      let best = 0;
      for (const tok of sl.tokens) best = Math.max(best, Math.exp(logp[t]![tok]!));
      sum += best;
      n++;
    }
  });
  return n ? sum / n : 0;
}

/** Override floors on top of the defaults: a number replaces them all, a map only the languages it names. */
export function mergeFloors(base: number | Record<string, number>, over: number | Record<string, number> | undefined): number | Record<string, number> {
  if (over === undefined) return base;
  if (typeof over === 'number' || typeof base === 'number') return over;
  return { ...base, ...over };
}

/** The confidence floor for a language from a number or a per-language map (`*` for the rest; 0 when neither). */
export function confidenceFloor(min: number | Record<string, number>, lang: string): number {
  return typeof min === 'number' ? min : (min[lang] ?? min['*'] ?? 0);
}

const voicedCache = new WeakMap<Prepared, number>();
/** The clip's voiced share (`voicedShare`), computed once and only when a floor asks for it. */
export function clipVoiced(clip: Prepared): number {
  if (!voicedCache.has(clip)) voicedCache.set(clip, voicedShare(clip.x, SR, clip.active));
  return voicedCache.get(clip)!;
}

/** 'no voice heard' when there is a voice floor and the clip falls under it (its share goes in `detail.voiced`). */
function voiceMissing(clip: Prepared, floor: number, detail: Record<string, unknown>): string | false {
  if (floor <= 0) return false;
  const voiced = clipVoiced(clip);
  detail.voiced = voiced;
  return voiced < floor && 'no voice heard';
}
