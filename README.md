# speech-match

Did the learner say the word? `score(audio, target, { tolerance })` answers in the browser, with no model to download and a tolerance you tune. Optional model-backed scorers (`speech-match/model`) judge the phones themselves, independently of the speaker.

```ts
import { score } from 'speech-match';
import { listen, loadClip } from 'speech-match/browser';

const mic = await listen();
// ... the learner speaks ...
const attempt = await mic.stop();

const r = await score(attempt, {
  text: 'nǐ hǎo', lang: 'zh',                      // optional: gives per-syllable detail and tone checks
  reference: await loadClip('/clips/ni-hao.mp3'),  // the word said well
  competitors: [await loadClip('/clips/xie-xie.mp3')], // other words: what "wrong" sounds like
}, { tolerance: 0.5 });                           // 0 strict .. 1 anything close counts

r.score;  // 0..1
r.pass;   // score >= the pass mark for this tolerance
r.units;  // [{ label: 'nǐ', kind: 'syllable', score, expected: 'tone 3', heard: 'tone 2' }, ...]
```

`listen()` stops on its own: 2 s after the learner stops speaking, and at 20 s in any case. The silence clock starts only once speech has been heard (sound 12 dB above the room's noise floor for 0.15 s), so a slow start is never cut and a pause shorter than 2 s is kept. Silence is judged with the scorer's formula (`speechLevel`), from the floor learnt before speech. **A caller that shows "recording" must pass `onAutoStop(why)`** (`'silence'` or `'max'`; then `mic.stop()` returns the audio), since the recording now ends without a press. Tune with `listen({ autoStop: { silenceS: 3, maxS: 30 } })`; `{ silenceS: Infinity }` keeps only the cap, `autoStop: false` turns both off. `onState(state)` reports changes (`'waiting'`, `'speaking'`, `'pause'`). The pure watch, `speechWatch`, is exported from the package root for tests and other inputs.

## How the default scores

No model: MFCCs (mean/variance-normalised, deltas) of the attempt are aligned to the reference by DTW, trying a few vocal-tract warps so a different voice still matches. The distance is compared with the distances to the `competitors`, so the score says "closer to the target than to other words", which does not depend on the microphone or the speaker. Units (syllables, morae) are cut in the reference at energy valleys with a prior of similar lengths and carried over to the attempt by the alignment; each unit is scored by how much better the target explains its stretch of the attempt than the other words do, length morae (ッ, ン, ー) also by their duration, and one clearly wrong unit caps the word's score (the cap is what rejects most near misses; it also makes the strict end stricter, see [docs/evaluation.md](docs/evaluation.md)). Noise is not a word: an attempt whose sounding frames are under 30% voiced (a voice-like periodicity: white, pink or brown noise, a breath, a tap have none) scores 0 with `why: 'no voice heard'` (`minVoiced`). Japanese whose every mora may be devoiced (ス, ツ, ふく) is exempt, since said alone it can be voiceless; whispering is rejected, and a tone in the voice range is not caught. For Mandarin, F0 contours (YIN, in semitones from the speaker's own median) are compared syllable by syllable with the reference recording (which already carries tone sandhi), or with textbook tone shapes when there is none. Japanese targets are split into morae (ッ, ン and ー count as their own). Tones are compared by `toneMethod`: by default (`auto`) the attempt's contour against the reference's over the same syllable, and, with no reference, a small tone classifier trained on synthetic voices (`learned`; on held-out syllables, by the same two synthetic voices, it names the tone 70% of the time where textbook shapes manage 52%). Neutral-tone syllables are compared with the reference too, or, without one, checked for being short and stepping the right way from the syllable before; 3-3, 一 and 不 sandhi set the expected tone.

## How well it works

On a reproducible set built from the macOS voices (Mandarin: one voice as the teacher; as learners, a Taiwan Mandarin voice at three speaking rates and the teacher's own voice at two other rates; Japanese: only the teacher's voice at two other rates, since a stock Mac has one Japanese voice; clean, voice-shifted, noisy, spliced, with near misses: one syllable or mora swapped, one tone changed, a long mora dropped; [docs/evaluation.md](docs/evaluation.md)):

| at tolerance | right word passes | other word passes | one unit wrong passes |
|---|---|---|---|
| 0.25 | 74% | 0% | 10% |
| 0.5 (default) | 98% | 3% | 60% |
| 0.75 | 100% | 21% | 89% |

The right word outscores every other word 96% of the time (ROC area 0.998); between a right word and one with a unit wrong, made the same way, the ROC area is 0.902. Each unit in `units` carries its `span` in the attempt (on spliced clips with known boundaries, 17 ms from the truth on average), and the lowest-scoring unit is the wrong one in 87% of near misses (chance: 45%). Synthetic voices are easier than learners: treat this as an upper bound. A spoken kana against the same kana SUNG in a song is much harder (sung references are a weak match for speech; the model-backed scorer below judges the attempt's phones without the reference's sound, though how it hears sung input is untested).

## Adaptive tolerance

`adaptTolerance(history)` picks the next tolerance from the learner's own passes and fails, so a word a learner has mastered is judged more strictly and one they keep missing more broadly:

```ts
import { adaptTolerance, score } from 'speech-match';

const history = attemptsAt(word);                 // [{ pass: true }, { pass: false }, ...] oldest first, kept by your app
const r = await score(attempt, target, { tolerance: adaptTolerance(history) });
history.push({ pass: r.pass });
```

It replays the history as a 2-down 1-up staircase: two passes in a row tighten by a step, a fail loosens by a step, the step halves at each reversal and doubles again after three moves the same way (so it follows a learner who improves). It settles where this learner passes about 71% of the time: even a "broad" app will then fail roughly one attempt in three, which is what keeps it informative. For a gentler target raise `down` (`down: 3` settles at about 79% passes; `down: 1` at 50%). Defaults: `start` 0.5, `min` 0.15, `max` 0.85, `step` 0.1, `minStep` 0.025, `down` 2, `up` 1, `growAfter` 3.

It is pure: the app stores the passes it already has, and chooses the scope (one word's history, a lesson's, everything). A record may carry the `tolerance` it was scored at: if the learner picked a tolerance by hand, the staircase restarts from there.

## Did they say the right thing?

`score` judges how an attempt sounds. When only the words matter, transcribe it and compare text:

```ts
import { recognize } from 'speech-match/browser';
import { judgeAnswer } from 'speech-match/answer';
import { chinese } from 'speech-match/answer/zh'; // needs `npm i pinyin-pro`

const { transcripts } = await recognize({ lang: 'zh-CN' });
const { pass, score, heard } = judgeAnswer(transcripts, '再见', { language: chinese() });
```

- `recognize` uses the browser's Web Speech API by default. The platform may send the audio to its maker (Apple, Google) to transcribe it, so tell your users. It rejects with `RecognitionUnavailable` (`unsupported`, `not-allowed`, `network`, `other`); hearing nothing is an empty list. Pass your own `Recognizer` as the second argument to use something else.
- `judgeAnswer` takes a `language` (`plainWords` by default, `french`, `chinese()`) and a `leniency`, the share of the answer that must match (0.6). Words around the answer cost nothing.

## The seam

The scorer is a keyword argument: `score(audio, target, { scorer })`, a function `(audio, target, { tolerance }) => MatchResult | Promise<MatchResult>`. `createTemplateScorer({...})` exposes every tunable of the default; for a learner app, `createTemplateScorer({ passIfNearest: true })` also passes any attempt closer to the target than to every competitor (give it the app's other words as competitors), which is encouraging without accepting another word of the list (it also lets a try with one tone or syllable wrong pass, and a word outside the list can come out nearest by chance: pass every candidate word).

## The model-backed scorer

```ts
import { score } from 'speech-match';
import { createModelScorer } from 'speech-match/model';   // npm install onnxruntime-web (Node: speech-match/node's createModelScorerNode)

const scorer = createModelScorer();   // Japanese and Mandarin phone recognisers, fetched on first use
const r = await score(attempt, { text: 'メロン', lang: 'ja' }, { scorer });
r.units;  // [{ label: 'メ', expected: 'm e', heard: 'm e', phones: { expected: 'm e', heard: 'm e' }, span, score }, ..., { label: 'ン', expected: 'N', heard: '', ... }]  (a dropped ン scores low; for Mandarin expected/heard are tones and `phones` the sounds)
```

A phone recogniser (CTC) hears the attempt, and each unit is scored by how much likelihood the attempt loses when that unit must be its expected phones rather than anything at all, nothing included (segmentation-free goodness of pronunciation), so a dropped ン or ッ counts as wrong. It needs no reference and no competitors, so the learner's voice does not have to resemble the teacher's. Unit spans come from the alignment. Mandarin tones still come from the pitch, against the reference's contour over the same syllable when there is a reference (the phone model has no tones). Silence, a blip, or noise is not a word: under 40 ms of speech scores 0 (`detail.why: 'no speech heard'`), and so does audio where the model is barely sure of the target's phones anywhere (`"the target's phones were not heard"`; `minConfidence`, per language; a single-unit target is exempt, since one devoiced mora is as faint as noise, and has a target-free floor instead: in Japanese, how much the model hears any phone at all over the frames that hold sound, `minSpeechMass`, `why: 'nothing like speech heard'`; in Mandarin, where the model hears phones even in noise, a voice, `minVoiced`, `why: 'no voice heard'`), since goodness of pronunciation alone is relative and would let silence pass. Languages without a model, text that is not kana or pinyin, and phones a model cannot spell go to the default scorer (`fallback`, which needs a reference); the result says why in `detail.fallbackReason`, and if the fallback fails too its error says why it was called.

The models are fetched at runtime from the Hugging Face Hub, pinned to a revision, and cached (the browser's Cache API; in Node a folder, `~/.cache/speech-match/models`), never bundled:

- Japanese: [japanese-hubert-base-phoneme-ctc-v4](https://huggingface.co/air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX), 63 MB, Apache-2.0, OpenJTalk phonemes.
- Mandarin: [ZIPA-CR small](https://huggingface.co/anyspeech/zipa-small-crctc-500k) (Zhu et al., ACL 2025), 71 MB, **CC-BY-4.0: show its attribution** (`ZIPA_SMALL.attribution`) where scores are shown. Its 80-bin filterbank front end is ported to TypeScript and tested against lhotse's.

Any phone model fits through `models: { ja: myModel }` (a `PhoneModel`, or `loadPhoneModel(spec)` for another ONNX CTC model); `load: { ort, fetchBytes, onProgress }` chooses the runtime, where the bytes come from, and a progress callback. On onnxruntime-web's WASM backend (measured in Node, one thread) a one-second clip takes about 0.2-0.35 s.

On the same TTS set, against the default (Mandarin and Japanese together):

| at tolerance | right word passes | other word passes | one unit wrong passes |
|---|---|---|---|
| 0.25 | 79% (default 74%) | 0% (0%) | 16% (10%) |
| 0.5 | 93% (98%) | 2% (3%) | 44% (60%) |
| 0.75 | 97% (100%) | 10% (21%) | 86% (89%) |

On this set the default has an advantage it will not have with learners: most attempts are the reference's own voice, resampled or sped up. On the one other voice (Mandarin, Taiwan) the model scorer is ahead: ROC area 0.999 against 0.997, near-miss ROC area 0.920 against 0.881, the right word top-scoring 98% against 94%, and at tolerance 0.25 it passes 83% of right words against 56%. It finds the wrong unit in 91% of near misses (default 87%), and unit boundaries land 24 ms from the truth (default 17 ms; Japanese 14 ms, better than the default's 16). Its weak spot is very fast speech, where the recogniser mishears (Japanese right words pass 85% at 0.5). Details and per-condition numbers: [docs/evaluation.md](docs/evaluation.md).

### In a web page

`speech-match/model` runs in the page: `npm install onnxruntime-web` and import the scorer. Vite emits the runtime's WebAssembly file next to the chunk that loads it; esbuild does not (it leaves the runtime's `new URL('ort-wasm-simd-threaded.wasm', import.meta.url)` alone), so with esbuild copy `node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm` next to your chunks, or point `ort.env.wasm.wasmPaths` at where you serve it. Nothing of it is fetched until a model scorer is first used. What a page pays, measured by `npm run smoke:browser` (below) on a laptop:

- **Downloads, once:** the model (63 MB Japanese, 71 MB ZIPA), kept in the browser's Cache API under `speech-match-models`, so a reload or a later visit loads it from disk (about 0.3 s instead of 0.5-1 s); and onnxruntime's WebAssembly (14.8 MB, cached by the browser like any static file). The default runtime is onnxruntime-web's CPU-only build (`onnxruntime-web/wasm`); its full build would bring a 29.5 MB WebAssembly file for WebGPU, which the scorers do not use. Pass `load: { ort }` to choose another build.
- **Scoring a word:** about 0.5 s on one thread. Serve the page cross-origin isolated (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`) and onnxruntime uses threads: about 0.15-0.2 s. Isolation also blocks cross-origin resources that do not opt in, so check embeds and the model host (`load: { host }` serves the model from your own server under the Hub's paths).
- **Browsers:** Chromium, WebKit (Safari's engine) and Firefox all load the model, score, and reuse the cached model on reload. In a private window WebKit keeps the Cache API only in memory, so there the model downloads on every visit. In Node the browser default refuses to load before downloading anything: use `speech-match/node`.
- **Progress:** `load: { onProgress(loaded, total) }` reports the model download, for a progress bar on first use.

`npm run smoke:browser` (it needs the model files from any `--scorer model` run in `~/.cache/speech-match/models`, or `--fetch-models` to download them; the `browser-smoke` workflow runs it in CI weekly and on pull requests that touch the library; with no speech clip, as on Linux, or with `--no-verdict`, it runs every check but whether the right word passed) bundles a page that imports `speech-match/model` as a consumer would, serves it and the cached model from localhost, and drives a headless browser (Playwright's, from its cache: `BROWSER=webkit|firefox`, `--isolated`, `EPHEMERAL=1` for a private-window profile): load the model, score a clip, reload, and check the model came from the Cache API.

### Posteriorgram DTW

```ts
import { score } from 'speech-match';
import { createPosteriorgramScorer } from 'speech-match/model';

const scorer = createPosteriorgramScorer();   // same models, same cache
const r = await score(attempt, { reference, competitors, text, lang }, { scorer });
```

The default's method (DTW against the reference, compared with the competitors, units carried over from the reference, tones from pitch) on the phone models' per-frame posteriors instead of MFCCs (the CTC blank left out and each frame renormalised over the phones). Two voices saying the same word differ in spectrum but much less in phone posteriors. It needs a reference, works in any language (ZIPA is a universal phone recogniser) and needs no target text. Without a reference it falls back to the model-backed scorer above. The template's two seams it uses are public: `createTemplateScorer(config, { features, distance })`.

On the same set it is strictest on near misses for the right words it passes, and the best of the three on a voice unlike the reference's; it is weaker than the default at telling Japanese words apart. Overall: near-miss ROC area 0.909 (default 0.902), the wrong unit found in 90% of near misses (87%), and at tolerance 0.25 it passes 91% of right words against the default's 74% with no more wrong words passing (0% at 0.25, 3% at 0.5); ROC area 0.997 (0.998), top-1 95% (96%), boundaries 24 ms (17 ms). Japanese: near misses pass 34% at 0.5 (default 52%), but the right word is top-scoring only 86% of the time (96%) and the near-miss ROC area is 0.902 (0.947). On the voice that is not the reference's: ROC area 1.000, near-miss ROC area 0.936 (default 0.881), top-1 99% (94%), and 92% of right words pass at 0.25 (56%). Give it competitors where you can: that is how it was measured; without them it falls back on an absolute cost curve calibrated for its own distance.

### Accent

```ts
import { createAccentScorer, buildNativeTable, NATIVE_GOP, loadPhoneModel, ZIPA_SMALL } from 'speech-match/model';

const accent = createAccentScorer();   // Node: speech-match/node's createAccentScorerNode
const a = await accent(attempt, { text: 'chī fàn', lang: 'zh' });
a.detail.why;  // set when it could not score (score NaN), or heard no speech / nothing like the target (score 0)
a.score;    // 0..1: 1 = as good as the median native speaker, phone by phone
a.phones;   // [{ phone, unit, heard, gop, percentile, score, deviates, span }, ...], then one { phone: 'tone 1', ... } per syllable
a.units;    // per syllable or mora
```

Beyond right or wrong: each expected phone's goodness of pronunciation (as in the model-backed scorer) is placed among the same phone's goodness in native renditions, its native percentile; a phone below 5% of natives is flagged (`deviates`). Mandarin syllables also get a tone entry: the learned tone classifier's log-probability of the expected tone, placed among natives the same way. The shipped native statistics (`NATIVE_GOP`) come from synthetic voices saying words the evaluation set does not use. On real recordings of a native speaker they flag many more phones than on synthetic ones: build them from your teacher's own recordings, in the browser, so they never leave it:

```ts
const model = await loadPhoneModel(ZIPA_SMALL);   // the model the accent scorer uses for zh (Node: loadPhoneModelNode)
const table = await buildNativeTable(teacherClips.map((c) => ({ audio: c.audio, target: c.target })), model, { base: NATIVE_GOP[ZIPA_SMALL.name] });
const accent = createAccentScorer({ models: { zh: model }, native: { [ZIPA_SMALL.name]: table } });
```

On the evaluation set, right words score 0.82 on average (Mandarin 0.87, Japanese 0.68: its native statistics come from a single voice) with 1% of phones flagged; the score separates right words from near misses at ROC area 0.82 (Mandarin 0.87), the lowest-scoring unit is the wrong one in 88% of near misses, and a phone of the wrong unit is flagged in 77%. The native statistics come from the same synthetic voices as that set (other words), so these are best cases. It is a phone-level judgement from a model trained on native speech, not a rating of accent by people: checking it against people's ratings of learners is still to do.

## CLI

```bash
speech-match score attempt.wav reference.wav --text "ma1" --lang zh --against other.wav   # the result as JSON (16-bit wav)
speech-match make-tts-set ~/.local/share/speech-match/sets/tts-macos                     # macOS: an evaluation set from the system voices
speech-match evaluate ~/.local/share/speech-match/sets/tts-macos                         # ROC, pass rates per tolerance, wrong-unit localisation
speech-match evaluate ~/.local/share/speech-match/sets/tts-macos --scorer model           # the same with the model-backed scorer (needs onnxruntime-node)
speech-match evaluate ~/.local/share/speech-match/sets/tts-macos --scorer posteriorgram   # or posteriorgram DTW
```

`evaluate` works on any set folder (`set.json` + WAVs), e.g. your own recordings; `speech-match/node` has `loadSet`, `saveSet`, `readWav`, `writeWav`, and `evaluate()` itself is in the core.

## Develop

```bash
npm install && npm test        # SPEECH_MATCH_SET=<set folder> also runs the evaluation-set check
```
