# Changelog

## 0.12.0

- A second, lighter judgment: did the speaker say the right thing, whatever their accent? `recognize` (in `speech-match/browser`, through the Web Speech API or any `Recognizer`) and `judgeAnswer` (in `speech-match/answer`), with French in the same entry and Chinese in `speech-match/answer/zh` (needs `pinyin-pro`).

## 0.11.1

- A click or a tap well before (or after) a word is no longer part of the speech span. Right answers with a click 1.75 s before them passed 31% of the time with the template scorer; they now pass as without it. `activity` has two new options, `gap` (300 ms) and `burst` (80 ms).

## 0.11.0

- **Behaviour change:** `listen()` now stops on its own (`autoStop`, on by default). A caller that shows "recording" must pass `onAutoStop` and call `stop()` there. Otherwise its recording ends while its UI still says recording.
- When it stops:
  - after `silenceS` (2 s) of silence once speech has started;
  - at `maxS` (20 s) in any case.
- Defaults are in `AUTO_STOP`, which is frozen.
- `{ silenceS: Infinity }` keeps only the cap; `autoStop: false` turns both off.
- How it decides:
  - Speech starts after `minSpeechS` (0.15 s) of sound `contrastDb` (12 dB) above the noise floor. That time is counted by what the analyser saw, not by the gaps between polls, so a tap does not start it.
  - The floor is learnt from the readings before speech: after a `warmupS` of 0.2 s, without the microphone's start-up zeros. It is frozen once speech starts, so a long steady vowel is not cut.
  - After the start, silence uses `speechLevel`'s formula, which the scorer's trimming (`activity`) now shares.
  - Each reading costs constant time: a dB histogram, not a sort.
- `onAutoStop(why)` fires once. `onState(state)` fires on each change, and a callback that throws does not stop the watch.
- If the watch cannot be set up, recording still works without it.
- The analyser window follows the sample rate.
- `speechWatch`, `speechLevel`, `AUTO_STOP`, `AutoStopOptions` and `WatchState` are exported from the package root.

## 0.10.1

- `minVoiced` (template scorer) 0.1 → 0.3. A quiet room's noise (what a mic hears when no one speaks, filtered and amplified by the scorer's normalisation) reached a voiced share of up to 0.151, so about 1 in 9 such silences passed the 0.1 floor, and with `passIfNearest` some could pass as "nearest". Measured with the gate's definition: 674 right answers (evaluation set and real recordings of a teacher) 0.625 and up, the same with white noise at 6-12% of the peak added 0.619 and up, 200 quiet-room noises 0.151 at most. For Japanese the floor is scaled by the share of morae that cannot be devoiced (ひとつ: a third; ス, ツ, ふく: none), replacing the all-or-nothing exemption. The model scorer's separate floor for single Mandarin syllables stays 0.25 (measured on single syllables cut from words: 0.50 and up).

## 0.10.0

- `passIfNearest` (template scorer, off by default): also pass an attempt that is closer to the target than to every competitor (`detail.nearest`), whatever its score, given at least `passIfNearestMin` (3) competitors. An encouraging rule for learner apps: a rough but recognisable try passes, another word does not when the app's other words are the competitors; silence and unvoiced noise are still rejected first. It overrides the worst-unit cap and the tone gate (a try with one syllable or tone wrong passes if still nearest), and a word outside the competitors can come out nearest by chance (about 1 in N+1), so give it every candidate word. Measured privately on a lesson of real recordings of a teacher (34 words, every other word as a competitor): the teacher's own clip played through a phone-quality channel passes 100%, another phrase 0%, silence 0%.

## 0.9.3

- Single Mandarin syllables are gated against noise (#21): the model scorer (and the accent scorer) require a voice on single-unit targets, `minVoiced` (`{ zh: 0.25 }`), the voiced share of the sounding frames, now shared with the template scorer's gate (`src/dsp/voicing.ts`). Every Mandarin syllable has a voiced vowel; measured on 120 single syllables cut from the evaluation set (0.50 and up) against white, brown, pink, breath-like noise and 60 Hz hum (0.089 at most): all 50 noise cases are rejected and no right syllable is gated. ZIPA hears phones in noise, which is why the Japanese floor (`minSpeechMass`) cannot serve here. Not Japanese, where one kana may be fully devoiced (a bare number for `minVoiced` would apply to every language). The share is measured only when a floor asks for it, and reported in `detail.voiced` then.

## 0.9.2

- The template scorer (the default, and under the posteriorgram scorer) rejects noise beyond energy: an attempt whose sounding frames are under 10% voiced (YIN clarity 0.5 or more at a real dip, 70-1100 Hz, from its own pitch track; YIN now reports no clarity when its lowest point is the edge of the range, as for 60 Hz hum, rather than a false one) scores 0 with `why: 'no voice heard'` (`minVoiced`). Measured on the evaluation set, each word against its reference with every other word as competitors: noise that used to pass 11-14% of the time (white, brown, pink, breath-like, clicks, a burst, 50 Hz hum; template and posteriorgram, Japanese and Mandarin) now passes 0%, as do 60 Hz mains hum and low rumble; right answers pass as before (Japanese 94%, Mandarin 99-100%; TTS set 98/3/60 at 0.5; real recordings of a teacher unchanged), and so do breathy ones (right answers with in-band noise added: 97-100%). Japanese whose every mora may be devoiced (ス, ツ, ふく) is exempt.
  Not caught or not covered: a tone in the voice range (a 150 Hz hum or a vibrato tone passed 13-14%); whispering and a voice only below 70 Hz count as unvoiced; the exempt devoiceable Japanese has no other noise gate in the template and posteriorgram scorers, and the posteriorgram scorer's fallback without a reference is the model scorer with its own gates (#23).

## 0.9.1

- Single-unit targets (one kana) get their own floor, `minSpeechMass`: the model's mean non-blank probability over the frames that hold sound (energy), target-free, so a faint devoiced ス clears it while noise does not; below it, score 0 with `why: 'nothing like speech heard'`. Japanese only, measured on the evaluation set's single kana against white, brown, pink, breath-like, hum and click noises: right single kana 0.052 and up (0.131 with 2 s of silence around them, 0.112 with a click a second before), noises 0.030 at most; floor 0.04. No right single kana is gated, and the Japanese evaluation is unchanged (85/2/41 at 0.5). Mandarin has none: ZIPA hears phones in noise (non-blank mass about 0.84, above real syllables), so single Mandarin syllables stay ungated against noise (#21). Both the model and the accent scorer.
- Tests: the synthetic test voices are seeded (unseeded noise made a default-scorer test fail now and then).

## 0.9.0

From an adversarial review of 0.5-0.8.1 as a consumer meets it:

- The model scorer no longer passes silence, a blip or noise (Mandarin passed all three): under 40 ms of speech scores 0 with `why: 'no speech heard'`, and a word whose own phones the model is barely sure of anywhere scores 0 with `why: "the target's phones were not heard"` (`minSpeechFrames` counts frames of sound; `minConfidence` is per language, a map you pass overrides only the languages it names, and single-unit targets are exempt). On the evaluation set right words pass as before (Japanese 85%, Mandarin 97% at 0.5).
- **Changed:** `createAccentScorer()` always returns a result: `score` NaN and `detail.why` when it cannot score (language, text, a phone the model cannot spell, no native statistics), 0 with a `why` for no speech or nothing like the target; it no longer returns `null`. Its `units` carry `kind` and `span` like `score()` units. `createAccentScorerNode()` in `speech-match/node`.
- When the model scorer hands a target to its fallback it says why (`detail.fallbackReason`), and if the fallback fails, the error names the reason instead of only "needs a reference recording".
- Units from the model scorer carry `phones: { expected, heard }` (for Mandarin, `expected`/`heard` stay the tones).
- `toneGate` is off by default as `Infinity` (was 2; a non-number, such as Infinity after JSON, is off too); an unknown `toneMethod` throws.
- Types exported: `TemplateSeams`, `Featurizer`, `FrameDistance`, `ToneMethod` (root); `ModelSource`, `AccentScorer` (model).
- CLI: `score --scorer model` (and `posteriorgram`, which falls back to it) needs no reference file; an unknown `--scorer` fails before the set is loaded.
- Node model downloads report progress as they arrive (they reported once, at the end).
- README examples now run as written (imports, `await`).
- CI: a `browser-smoke` workflow runs the browser smoke test in headless Chromium weekly, by hand, and on pull requests that touch the library or the smoke test (model and browser cached). The smoke script gains `--fetch-models` and `--no-verdict`; without a speech clip (Linux) it runs every check but the right/wrong verdict on a synthesised stand-in.

## 0.8.1

- The model loader's default runtime is onnxruntime-web's CPU-only build (`onnxruntime-web/wasm`): a page now ships a 14.8 MB WebAssembly file instead of the 29.5 MB WebGPU-capable one, with the same scores. In Node, `speech-match/node` keeps the plain import (its Node build); loading with the browser default in Node now fails with a message saying so.
- `npm run smoke:browser`: a headless-browser smoke test of `speech-match/model` (bundle, serve, load, score, Cache API reuse on reload), measured in Chromium, WebKit and Firefox; findings in the README ("In a web page").

## 0.8.0

- Accent scoring in `speech-match/model`: `createAccentScorer()` returns per-phone goodness of pronunciation placed among native renditions (native percentile, `deviates` below the 5th), per-unit and utterance scores, and for Mandarin a tone entry per syllable. Native statistics ship per model (`NATIVE_GOP`, from synthetic voices; `scripts/` rebuilds them); `buildNativeTable()` measures them from your own native recordings (recommended: a teacher's; one speaker per table, the base only where your renditions are too few to pool), `nativeSamples()` gives one rendition's values. Passing `native` for one model leaves the shipped statistics in place for the others.

## 0.7.0

- Tones: `toneMethod` (`auto` default, `contour`, `learned`) in both the template and the model scorer, through one shared `scoreTone`. `learned` uses a tone classifier and a pair comparison ("same tone?") trained on the macOS Mandarin voices (`scripts/` builds the data and trains; weights in `src/dsp/tone-model.ts`). `auto` compares with the reference's contour when there is one and uses the classifier without one, which is what measured best on the evaluation set (docs/evaluation.md).
- Neutral tones are scored: against the reference's contour, or without one by duration and pitch step from the previous syllable.
- `toneGate` / `toneGateSlack`: optionally let a confident tone mismatch cap the syllable (off by default; measured).
- The model scorer's `detail.units[]` carries `tone`, `toneHeard`, `toneConfidence`.
- The model scorer's last unit runs to the end of the speech (its span, contour and duration), not to its last phone spike. The heard tone is the expected one when it matches, else the learned classifier's guess.

## 0.6.0

- `createPosteriorgramScorer()` in `speech-match/model`: the default's DTW method on the phone models' posteriors (blank dropped, renormalised) instead of MFCCs; needs a reference, any language, no text needed; falls back to the model-backed scorer without a reference. On the evaluation set: best of the three on a voice unlike the reference's, and strictest on near misses at a given pass rate; weaker than the default at telling Japanese words apart (top-1 86% against 96%). Its no-competitor cost curve is recalibrated for the posterior distance (`POSTERIORGRAM_DEFAULTS`).
- `createTemplateScorer(config, { features, distance })`: the template's frame features and DTW frame distance are now seams (defaults unchanged: MFCCs, Euclidean); `dtw()` takes a `distance`.
- `createModelScorer`'s `models` accepts `*`, the model for a language without its own entry (only languages with a phone table, ja and zh, can be scored this way; the posteriorgram scorer, which needs no text, uses `*` for any language); CLI `--scorer posteriorgram`; `speech-match/node` adds `createPosteriorgramScorerNode`.

## 0.5.0

- `speech-match/model`: a model-backed scorer, `createModelScorer()`, for the `scorer` argument. Phone recognisers (Japanese HuBERT phoneme CTC, Apache-2.0; ZIPA-CR small for Mandarin, CC-BY-4.0) score each unit goodness-of-pronunciation style from a CTC alignment of the expected phones: no reference or competitors needed, so it does not depend on the learner sounding like the teacher. Mandarin tones still from pitch. Models are fetched at runtime (pinned revisions) and cached, never bundled; onnxruntime-web (browser) or onnxruntime-node are optional peer dependencies. Parts are exported: `loadPhoneModel`, the model specs, `ctcForward` / `ctcAlign`, the kana and pinyin phone tables, and a Kaldi-style filterbank matching lhotse.
- `speech-match/node`: `createModelScorerNode`, `loadPhoneModelNode`, `folderCache`; CLI `score` and `evaluate` take `--scorer model`.
- Fixed: joined pinyin (`zúqiú`, `Zhōngguó`) was one syllable; a run with tone marks is now cut into syllables (an apostrophe marks a cut before a vowel). This changes the default scorer's units and tones on such targets.

## 0.4.0

- `adaptTolerance(history, options)`: the next tolerance from the learner's own passes and fails (a 2-down 1-up staircase, Levitt 1971, with PEST-style step growth to follow a learner who improves), settling where the learner passes about 71% of the time. Records may carry the tolerance they were scored at (a hand-picked tolerance restarts the staircase). Pure; `tolerance` stays the only knob of `score`.

## 0.3.0

- Per-unit detail from real boundaries: the reference is cut into syllables or morae at energy valleys with an equal-length prior, each unit carries its `span` (seconds) in the attempt, units are scored against the competitors over the same stretch of the attempt, and length morae (ッ, ン, ー) are checked by duration.
- One clearly wrong unit caps the word's score (`unitSlack`, `unitSlackSpan`): most near misses (one unit wrong) now fail at the default tolerance. Stricter than 0.2 at low tolerance, especially for Japanese.
- `evaluate` reports unit-boundary error (ms) against known spans.
- `make-tts-set` uses only voices that really differ: `say` lists voices that are not installed and silently speaks them with the default voice. It discovers voices per locale (`TtsLanguage.locales`, now required; `attempts` is optional), drops duplicates by name, refuses a reference that sounds like another plain-named voice, adds speaking-rate styles, and adds natural near misses (one tone changed, a length mora dropped). Numbers from 0.2's set measured one speaker against itself; they are replaced.
- New `TemplateConfig` fields: `segChange`, `segLengthPrior`, `segLengthPriorMora`, `unitLo`, `unitHi`, `unitSpan`, `durOk`, `durMin`, `unitSlack`, `unitSlackSpan`, `toneInUnit`.

## 0.2.0

- Evaluation: `speech-match/eval` (`evaluate`, metrics, degradations), `speech-match/node` (WAV, sets on disk, macOS TTS set builder), CLI `evaluate` and `make-tts-set`.

## 0.1.x

- `score(audio, target, { tolerance, scorer })` with the template scorer (MFCC + DTW against the reference, cohort-normalised, Mandarin tone contours); `speech-match/browser` (decode, microphone).
