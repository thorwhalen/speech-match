# Did the learner say it? Browser-side speech matching for word and syllable cards

Research for a small public TypeScript package exposing `score(audio, target, {tolerance, scorer})` → `{score 0..1, per-unit detail}`, consumed by a Mandarin vocabulary card app (teacher reference recording + pinyin with tones + characters per card) and a Japanese kana game (target = one kana/mora or a short katakana word; reference clips are sung syllables cut from songs). Date of research: 2026-11-26. Sizes were read from the Hugging Face file listings on that date; nothing was downloaded.

## Summary and recommendation

**Keep the planned zero-download default, with three corrections.** MFCC + cepstral mean normalisation + DTW against the reference, normalised against competitor clips (a cohort ratio, the template analogue of Goodness of Pronunciation [1]), plus a YIN F0 contour in speaker-normalised semitones for Mandarin tones, is the right default: it needs no model, no network, no licence review, and the cohort ratio is exactly the trick that makes template distances usable across speakers. The evidence supports semitones over Hz for tone shapes (97% vs 86% in an F0-only SVM study [2]) and per-speaker normalisation is standard in CAPT tone work [3]. The corrections:

1. **Score tone against the reference recording's contour first, and the canonical tone template second.** The teacher's recording already contains the sandhi (3-3 → 2-3, 不/一 changes) and the neutral tone as realised in that word [4]; a canonical tone-by-tone template has to re-derive sandhi from pinyin context and will mark correct speech wrong. Use the canonical template only when there is no reference, or as a tie-breaker.
2. **For the kana game, do not let sung references be the only template.** Single-mora clips are 10-30 analysis frames; the consonant that distinguishes か from た lives in a few frames, so MFCC-DTW over a vowel-dominated clip mostly measures the vowel (an assessment from first principles, not a measured result). Sung clips add a second mismatch (pitch, vowel colouring, accompaniment bleed, elongated vowels). The cohort ratio will expose this as low margins between same-vowel kana, but it cannot fix it. Plan for spoken reference clips (recorded, or TTS-generated at build time), and treat consonant identity as the job of the optional model scorer.
3. **Template matching against one teacher is speaker-dependent by construction.** Classic isolated-word results dropped from 99% (speaker-trained) to 88% (speaker-independent) on a 20-word vocabulary [5]. Cohort normalisation, per-utterance mean and variance normalisation, dropping c0, and a cheap vocal-tract-length warp search (try 3-5 mel warp factors, keep the best) are the affordable mitigations. Expect the default to be good at "said this word rather than another card's word" and weak at fine phonetic judgement.

**Optional scorer to add next: a CTC phone recogniser, used GOP-style, not as a transcriber.** Run the model, then score the target phone sequence with the CTC forward algorithm against the competitors' phone sequences (a segmentation-free GOP [6][7]). That gives speaker-independent, per-phone detail and works the same for both apps.

- **Japanese: `air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX`** [8]: a 63 MB 4-bit ONNX export, Apache-2.0, ready for transformers.js, OpenJTalk phoneme vocabulary (`a i u e o N cl ky sh ch ts …`), so kana → target phones is a 100-row table. It needs about 150 ms of silence padding around a lone syllable. It is trained on speech, so how it behaves on sung learner input is untested.
- **Mandarin and multilingual: ZIPA-CR small (64M parameters)** [9][10]: an official ONNX export exists (int8 70.7 MB, fp16 132 MB), CC-BY-4.0 (the "ns" noisy-student variants are CC-BY-NC-SA: avoid them). The paper reports the 64M models beat earlier ~300M phone recognisers [9]. Two costs: the front end (80-dim filterbank, lhotse/Kaldi style) is not in the graph and must be reimplemented in TS to match, and its vocabulary has no tone symbols, so tones stay with the F0 path. The int8 build's accuracy is unverified; dynamic int8 quantisation badly hurt non-English accuracy for a wav2vec2 phone model [11], so benchmark fp16 against int8 before choosing.
- **Fallback if ZIPA's front end is too much work: `qnighy/wav2vec2-xlsr-53-espeak-cv-ft-ONNX` q4** [11]: 230 MB, Apache-2.0, raw waveform input (no front end to write), transformers.js-ready. Too big for a default, acceptable as an opt-in.

**What contradicts the planned default.** (a) Sung kana references, as above. (b) MFCC alone is not tone-blind in principle: a DNN on 40 MFCCs classified Mandarin tones better than one on explicit F0 [12]; but that needs a trained classifier, and 13-coefficient MFCC + CMN + DTW against one template will be close to tone-insensitive, so the separate F0 path is necessary, not optional. (c) The Web Speech API is not a privacy-neutral zero-download alternative: Chrome sends audio to a server unless `processLocally` is set and a ~60 MB language pack is installed [13][14]. (d) Whisper-class ASR is the wrong tool for isolated syllables: it hallucinates on very short inputs [15][16] and returns characters, not phones or tones.

## 1. Phone recognisers usable in the browser

All of these are CTC models, so the browser path is: 16 kHz mono → (front end) → ONNX Runtime Web (WASM or WebGPU) [17] → per-frame log-probabilities → either greedy decoding (transcription) or a forward-algorithm score of a given phone sequence (GOP). For scoring, the second use is the valuable one: it never has to "guess" the phones, it only has to say how much more likely the target sequence is than each competitor's.

**facebook/wav2vec2-xlsr-53-espeak-cv-ft** [18] (Apache-2.0, ~300M parameters, eSpeak-style IPA output, trained on multilingual Common Voice; method in [19]). ONNX conversions exist: [11] provides fp32 1205 MB, fp16 603 MB, q4 230 MB and q4f16 188 MB, and reports that int8/q8 variants were several times worse on non-English audio than the q4 ones (two-clip test, an illustration not a benchmark), and that transformers.js defaults to q8 on WASM, so `dtype` must be set explicitly. It also notes the checkpoint's tokenizer class is not implemented in transformers.js, so decoding is a hand-written vocab lookup. The original paper's PER figures could not be extracted in this research (abstract only).

**facebook/wav2vec2-lv-60-espeak-cv-ft** [20] (Apache-2.0, ~300M, same output space). `onnx-community/wav2vec2-lv-60-espeak-cv-ft-ONNX` [21] has q4f16 197 MB, bnb4 223 MB, q4 242 MB, int8 318 MB. Same size class as xlsr-53; no advantage for Mandarin or Japanese was found.

**Allophant** [22][23] (Apache-2.0, built on XLS-R 300M, 34 training languages; Common Voice PER 34.3%, UCLA Phonetic Corpus PER 45.6% for the multitask model). Its distinguishing feature is decoding to an arbitrary phoneme inventory through articulatory features, which suits "score against this language's inventory". A community int8 ONNX [24] is 357 MB with a fixed 136-phoneme, 16-language inventory that includes Mandarin and Japanese, and reports PER 73.0 / PFER 23.2 on VoxAngeles. Too big for an optional browser download.

**ZIPA** [9][10] (ACL 2025; code MIT, models CC-BY-4.0 except the noisy-student "ns" models, CC-BY-NC-SA-4.0). Zipformer encoders, CR-CTC (64M / 300M) and transducer (65M / 302M) variants, trained from scratch on IPAPack++ (17,132 h, 88 languages, including Aishell-1 Mandarin). Official ONNX exports on the Hub: `anyspeech/zipa-small-crctc-500k` [25] has `model.int8.onnx` 70.7 MB, `model.fp16.onnx` 132 MB, `model.onnx` 260 MB; the large CR-CTC int8 is 310 MB. The tokens file is 127 IPA symbols and diacritics with **no tone letters**, and the paper notes the models regress toward dictionary pronunciations (they smooth over sociophonetic variation), which for pronunciation scoring means they may forgive accented realisations. Inputs are 80-dim filterbank-type features computed outside the graph (the paper calls them "80-dimensional MFCCs"), so a matching TS front end is required. No browser or sherpa-onnx demo for ZIPA was found. PFER tables are images in the paper and could not be read here.

**POWSM / POWSM-CTC** [26][27] (CC-BY-4.0; ESPnet; the CTC variant has a ~1.7 GB checkpoint, so an estimated ~400M parameters). A community encoder+CTC int8 ONNX [28] is 214 MB, takes 80-bin log-mel input with a `frontend.json` describing the front end, and has a 40k-token output of which 6,405 are phones. The model card asks for 20 s padded input, which wastes compute on a 1 s clip. Study only.

**Japanese HuBERT phoneme CTC** [8][29] (Apache-2.0; rinna japanese-hubert-base fine-tuned on ReazonSpeech for OpenJTalk phonemes; ~95M parameters, estimated from the base architecture). The q4 ONNX is 63 MB and runs through transformers.js `AutoModelForCTC`. This is the only sub-100 MB recogniser found whose phone set matches one of the two target languages exactly. The ReazonSpeech data is licensed under Japanese Copyright Act Article 30-4; the model itself is Apache-2.0 [8].

**No Mandarin-specific small phone recogniser with tones was found on the Hub** (searches for Mandarin/Chinese phoneme and pinyin CTC models returned only an untested SenseVoice-based pinyin CTC fine-tune). Mandarin tone scoring therefore stays with F0 regardless of which model is added.

| Model | Params | Smallest usable browser file | Licence | Languages | Ready ONNX | Verdict |
|---|---|---|---|---|---|---|
| Japanese HuBERT phoneme CTC v4 | ~95M (est.) | 63 MB (q4) | Apache-2.0 | ja | yes, transformers.js | **depend (optional, kana game)** |
| ZIPA-CR small 500k | 64M | 70.7 MB (int8), 132 MB (fp16) | CC-BY-4.0 | 88 trained, universal IPA | yes (official), needs TS fbank front end | **wrap (optional, Mandarin + Japanese)** |
| wav2vec2-xlsr-53-espeak-cv-ft | ~300M | 230 MB (q4) | Apache-2.0 | multilingual eSpeak IPA | yes (community) | wrap as heavy opt-in fallback |
| wav2vec2-lv-60-espeak-cv-ft | ~300M | 197 MB (q4f16, WebGPU) | Apache-2.0 | multilingual | yes (onnx-community) | study |
| Allophant | ~300M | 357 MB (int8) | Apache-2.0 | 34 trained, inventory-conditioned | community | study (inventory idea) |
| POWSM-CTC | ~400M (est.) | 214 MB (int8) | CC-BY-4.0 | multilingual | community | study |
| ZIPA "ns" variants | 64M / 300M | as above | CC-BY-NC-SA-4.0 | universal | yes | **avoid** (non-commercial) |

## 2. Whisper, Moonshine and SenseVoice in the browser

**Whisper tiny / base via transformers.js** [30][31]. File sizes on the Hub: whisper-tiny encoder int8 10 MB + merged decoder int8 31 MB, about 41 MB total (q4 encoder 9 MB, but the q4 decoder is 87 MB, larger than int8); whisper-base encoder int8 23 MB + merged decoder int8 54 MB, about 77 MB. whisper-base is Apache-2.0 per its card; the tiny card states no licence but derives from the MIT-licensed OpenAI release. Quality on single words: Whisper pads every input to a 30 s window [9], and a speech-translation study found it hallucinates when the input is 0.7 s or shorter and recommended not going below that [15]; Whisper also hallucinates heavily on non-speech audio (99.97% on UrbanSound8K for large-v3) [16], and a community report describes a tiny Chinese fine-tune emitting Chinese text on silence [32]. No measurement of Chinese or Japanese single-syllable accuracy was found. Output is characters, so a Mandarin syllable maps to many homophones, and tones are not recoverable from the transcript. Latency: no Whisper-specific WASM vs WebGPU benchmark was found; embedding-model benchmarks show WebGPU 4-40× faster than WASM at batch 1 [33]. Estimate (not measured): whisper-tiny on a laptop CPU via WASM takes on the order of 0.5-2 s per clip because the encoder always processes the 30 s window. Verdict: **avoid as a scorer**; at most a "heard as …" hint.

**Moonshine tiny-ja / tiny-zh** [34][35]: 27M-parameter monolingual models, reported 48% lower error than Whisper tiny on average; ONNX builds exist in onnx-community (tiny-ja: encoder int8 8 MB + decoder int8 20 MB, about 28 MB). Moonshine scales compute with input length, unlike Whisper. **Licence blocks it as a dependency of a public package**: non-English Moonshine models are under the Moonshine AI Community License [36][37], which the vendor's pages describe both as free under a $1M annual-revenue threshold and as non-commercial; the full agreement text was not retrieved. Verdict: study.

**SenseVoice-small** [38][39]: zh/en/ja/ko/yue, runs in the browser through sherpa-onnx WebAssembly [39][40]; the sherpa-onnx int8 export is 237 MB [41]. Licence is the FunASR model licence [42]: attribution required, "for reference and learning purposes" language that leaves commercial use unclear, auto-updating terms, and termination for "denigration". Verdict: **avoid** for a public package default; study for a private build.

## 3. The Web Speech API

Support: Chrome desktop and Android (partial), Safari 14.1+ / iOS 14.5+ (partial, `webkit` prefix), Edge listed as unsupported by caniuse, Firefox behind a flag [43]. Chrome's default recogniser is server-based: MDN says "some browsers" send the audio to a server and that recognition then fails offline [13]. Language tags such as `zh-CN` and `ja-JP` are accepted by Chrome's server recogniser (widely used, but no official language list was retrieved in this research).

On-device: `recognition.processLocally = true` (default `false`) forces local processing; `SpeechRecognition.available({langs, processLocally})` returns `available | downloadable | downloading | unavailable`, and `install({langs})` fetches a language pack (about 60 MB per language on Windows, macOS and Linux) [13][44][14]. It shipped in Chrome 135 desktop [14]; a developer thread reports it working in Chrome 139 [45]. Which languages have on-device packs was **not verifiable**: no official list was found, so whether `zh-CN` and `ja-JP` work locally must be tested with `available()` at runtime. A W3C TAG review notes browsers may require explicit permission to install packs that do not match the user's preferred languages [46]. `maxAlternatives` returns several hypotheses ordered by confidence, and `SpeechRecognitionPhrase` lets a page boost expected phrases (boost 0-10) [13], which for a card app means biasing towards the target word and its competitors.

Isolated syllables: no study was found. The API is a word recogniser with a language model, so a lone Mandarin syllable returns some homophone character (tone not observable unless the character is unambiguous), and a lone kana tends to be mapped to a word. Assessment: usable as an optional, opt-in scorer for multi-syllable Mandarin words ("does the transcript or any alternative match the card's characters or pinyin?"), unreliable for single syllables and kana, and never a privacy-neutral default.

## 4. Goodness of Pronunciation, template matching, and speaker-robust features

**GOP** [1]: the log posterior of the intended phone given its aligned segment, normalised by duration, compared against the best competing phone; thresholded per phone for mispronunciation detection. Modern variants drop the forced alignment: GOP-SA and segmentation-free GOP compute the score from a CTC model by summing over all alignments of the canonical transcription, with a normalisation for model "peakiness", reaching state of the art on speechocean762 [6]; an end-to-end model on alignment-free CTC GOP features from wav2vec2 won the NOCASA 2025 challenge [7]; fine-tuned wav2vec2 reached F1 0.610 on L2-ARCTIC mispronunciation detection [47]. For this package the relevant point is that **GOP over a CTC model needs only the forward algorithm (about 40 lines) over the model's log-probabilities**, so any CTC recogniser in section 1 becomes a per-phone scorer with no decoder.

**The planned cohort ratio is template-GOP.** Comparing the DTW distance to the target reference against distances to the other cards' references is the same "target vs best competitor" normalisation, applied to whole templates instead of phones. It is the right instinct.

**Template matching accuracy.** MFCC + DTW isolated-word systems are a well-studied baseline [48]; the classic speaker-dependent vs speaker-independent gap on a 20-word vocabulary was 99% vs 88% [5]. Query-by-example work found that DTW over phonetic posteriorgrams (per-frame phone probabilities from a recogniser) is markedly more speaker-independent than DTW over spectral features, working even when the recogniser's phone error rate exceeded 40% [49][50]. Assessment: once a phone model is loaded, DTW between the learner's and the teacher's posteriorgrams is a cheap second use of the same model, and keeps the "compare to the teacher's recording" semantics.

**Cheap speaker-robust frame features for JS** (assessment, from standard practice): per-utterance cepstral mean and variance normalisation; drop c0 (loudness) or z-score it; deltas and delta-deltas; liftering; a small vocal-tract-length warp search (scale the mel filterbank by 0.88-1.12 and keep the best DTW cost), which addresses the adult-teacher vs child or cross-gender case; energy-based trimming so DTW does not align silence; a Sakoe-Chiba band to stop pathological warps. All are tens of lines.

## 5. Mandarin tones from F0

**Normalisation.** Convert F0 to semitones relative to a per-speaker reference (mean or median F0 over the speaker's voiced frames), or z-score log-F0 per speaker; an F0-only SVM recognised tones at 97% with semitones vs 86% with Hz, temporal resolution mattered little down to two points per syllable, and frequency resolution mattered a lot [2]. Direct contour recognition beat hand-designed intermediate features [51]. Listeners themselves use the speaker's F0 range to disambiguate tones 2 and 3 [52], which argues for a per-speaker range estimate rather than per-syllable normalisation (a single isolated syllable has no range of its own: estimate the learner's range from a short calibration or from earlier attempts, and fall back to population defaults).

**Templates.** Citation shapes in Chao numbers: T1 55 (high level), T2 35 (rising), T3 214 (dipping; in isolation often realised as low 21 or 211 with creak), T4 51 (falling); the neutral tone has no target of its own and depends on the preceding tone. Practical scoring: resample the voiced portion of each syllable to N points, compare shape (slope and curvature) more than absolute height, and widen the tolerance for T3. Creaky voice in T3 makes YIN drop out; treat unvoiced gaps at the low end of a T3 as consistent with T3 rather than as an error.

**Sandhi.** 3-3 → 2-3 is the canonical case and makes tone classification harder [4]; 不 becomes T2 before a T4; 一 becomes T2 before T4 and T4 before T1/2/3, but stays T1 in counting and ordinals. Because the cards carry the teacher's recording, the robust approach is to compare the learner's contour to the teacher's contour for that word (after per-speaker normalisation), and use the sandhi-aware canonical template only when no reference exists.

**Accuracies.** A systematic review reports mean tone classification accuracy of 88.8% for deep models vs 83.1% for traditional ones [53]; broadcast-news tone classification reached about 16% segment error with 40 MFCCs and a DNN, better than with explicit F0 [12]. Context matters in connected speech [54]. These are continuous-speech, native-speaker numbers; isolated citation syllables are easier, learner speech is harder.

**CAPT systems.** A learner-speech corpus with per-syllable tone-quality judgements and per-speaker F0 normalisation [3]; a Siamese network trained on pairs of syllables labelled "same tone or not", aimed at flagging L2 tone errors relative to standard Mandarin [55], which is structurally close to "compare learner to teacher" and a good long-term upgrade for the F0 path.

**F0 extraction in JS.** YIN [56] is about 60 lines and robust enough for speech; McLeod's pitch method in `pitchy` (MIT on npm, 0BSD in the repo, 33 kB, returns a clarity value usable as a voicing gate) [57] is a ready alternative. `pitchfinder` is GPL-3.0 [58]: avoid in a permissively licensed package.

## 6. Japanese: duration, pitch accent, kana tables

**Duration is the main contrast the kana game can test cheaply.** Long vowels (ー, おう, えい), the geminate ッ and moraic ん each occupy a mora, roughly constant in duration. Native singleton-to-geminate closure ratios are about 1:2.4-1:2.8, and vowels before geminates are about 11% longer [59]; L2 learners' perception of the contrast depends on proficiency and sonority, not on duration alone [60]. Practical cues: closure (silence) duration for ッ relative to the speaker's mora rate, vowel duration ratio for long vowels, nasal murmur duration for ん. These need a mora-rate estimate from the utterance itself, so they apply to multi-mora katakana words, not to a lone kana.

**Pitch accent** (assessment): irrelevant for a single kana; for short katakana loanwords it is lexical but rarely what a kana-reading game is testing, and sung references carry the melody, not the accent. Leave it out of v1; at most report it as detail for words with a known accent pattern.

**Sung references.** Singing lengthens vowels (DTW absorbs this), raises and fixes F0, shifts vowel formants at high pitch, and song clips may carry accompaniment. The phone-recogniser path compares the learner's audio to the kana's phone string, so it does not need the sung clip at all; this is the cleanest way around the mismatch.

**Kana → phones / IPA tables.** The Japanese HuBERT model's vocabulary is OpenJTalk's phoneme set [8], so the most useful table for the optional scorer is kana → OpenJTalk phonemes (about 100 rows, derivable from public phonology; no single openly licensed JSON file for it was found). For IPA: Wikipedia's Help:IPA/Japanese [61] (CC BY-SA, so the table can be used with attribution and share-alike on the table itself); `kana2mora` (CC0) splits kana into morae [62]; `wanakana` (MIT) converts kana ↔ romaji [63]; `jamorasep` documents a kana → "simple IPA" table, licence not stated on its docs [64].

## 7. Pinyin → IPA tables

`pinyin2ipa` on npm [65]: MIT, 79 kB, a BLCU-based default method and a "sophisticated" narrower method, tone output as numbers, Chao numerals or Chao letters, neutral tone unmarked by default, custom methods pluggable. `pinyin-to-ipa` (Python, MIT) [66] follows Duanmu (2007) and Lin (2007) with Chao tone letters; useful as a cross-check or to generate a static JSON table at build time. The AGPL `ipa-pek` package should be avoided for the same licence reason as essentia.js. ZIPA's output has no tone letters, so for model scoring strip tones from the target IPA and score tones from F0.

## 8. JS DSP: MFCC and friends

| Library | Licence | npm unpacked size | Notes |
|---|---|---|---|
| Meyda 5.6.3 [67] | MIT | 556 kB | per-frame MFCC, chroma, loudness; designed around Web Audio frames |
| essentia.js 0.1.3 [68] | **AGPL-3.0** | 10.1 MB (WASM) | full Essentia algorithm set; licence incompatible with a permissive package |
| pitchy 4.1.0 [57] | MIT (npm) / 0BSD (repo) | 33 kB | McLeod pitch method + clarity |
| pitchfinder 2.3.4 [58] | GPL-3.0 | 229 kB | YIN, AMDF, McLeod; avoid |
| onnxruntime-web 1.31.1 [17] | MIT | 151 MB unpacked (WASM variants; the browser fetches one) | runtime for every optional model |
| @huggingface/transformers 4.3.2 [69] | Apache-2.0 | 10 MB | wraps onnxruntime-web; feature extractors for wav2vec2/HuBERT |
| sherpa-onnx 2.0.3 [40] | Apache-2.0 | 16 MB | WASM ASR incl. SenseVoice and Kaldi-style fbank |

**Writing MFCC by hand is reasonable** (assessment): pre-emphasis, framing with a Hamming window, a radix-2 real FFT, a mel filterbank, log, DCT-II, liftering and CMN fit in about 150 lines of TS, and owning it has two concrete benefits here: the mel filterbank can be warped for the VTLN search, and the same code, configured as an 80-bin log-mel filterbank without the DCT, is the front end ZIPA or POWSM need. Test it against librosa/torchaudio output on fixture clips. Meyda is fine to depend on if speed of delivery matters more than the warp seam, but it does not save the fbank front end.

## Long-term ideas

1. **Per-phone feedback from CTC GOP.** Segmentation-free GOP [6] over the optional recogniser gives one score per target phone ("the k in か was fine, the vowel was too short"), with the NOCASA system [7] showing how GOP features feed a small trained scorer.
2. **Posteriorgram DTW against the teacher.** Same comparison as the default, but on phone posteriors instead of MFCCs, for speaker independence [49][50].
3. **Learned tone comparison.** A Siamese tone network [55], trained on teacher/learner syllable pairs, replacing the hand-tuned contour distance; an F0-only contour classifier in semitones is already strong [2][51].
4. **Inventory-conditioned recognition.** Allophant's articulatory-feature decoding [23] restricts output to the target language's inventory, which reduces "accented but acceptable" false alarms; the same idea can be applied post hoc to ZIPA's output by mapping IPA to the nearest inventory phone with PanPhon-style feature distances [9].
5. **Learner-adaptive tolerance** (assessment): keep per-learner score distributions per unit and set `tolerance` from the learner's own history (accept when the score is within the learner's recent percentile for that unit, tightening over time); the per-speaker F0 range in section 5 is the first instance.
6. **Accent and fluency scoring** on multi-syllable words: utterance-level scores like those in the speechocean762 benchmark used by [6], built from GOP features plus duration (mora timing for Japanese).

## REFERENCES

1. [Phone-level pronunciation scoring and assessment for interactive language learning. Speech Communication 30 (2000) 95-108](https://mi.eng.cam.ac.uk/~sjy/papers/wiyo00.pdf)
2. [Intermediate features are not useful for tone perception. Speech Prosody 2020](https://discovery-pp.ucl.ac.uk/10114793/1/Chen_Xu_SP2020.pdf)
3. [Annotation and features of non-native Mandarin tone quality. Interspeech 2009](https://www.isca-archive.org/interspeech_2009/peabody09_interspeech.pdf)
4. [Duke Kunshan University paper on Mandarin tone classification, sandhi and neutral tone, 2021 (descriptive title)](https://sites.duke.edu/dkusmiip/files/2023/03/20210712101017_653652_1054.pdf)
5. [Rabiner reprint 233: VQ-based preprocessor for isolated word recognition, 1985 (descriptive title)](https://www.ece.ucsb.edu/Faculty/Rabiner/ece259/Reprints/233_vq-based%20preprocessor.pdf)
6. [Segmentation-free Goodness of Pronunciation. arXiv 2507.16838 (accepted, IEEE TASLP)](https://arxiv.org/abs/2507.16838)
7. [Comparison of end-to-end speech assessment models for the NOCASA 2025 Challenge. arXiv 2509.03256](https://arxiv.org/abs/2509.03256)
8. [air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX (Hugging Face model card and files)](https://huggingface.co/air-air/japanese-hubert-base-phoneme-ctc-v4-ONNX)
9. [ZIPA: A family of efficient models for multilingual phone recognition. ACL 2025, arXiv 2505.23170](https://arxiv.org/abs/2505.23170)
10. [lingjzhu/zipa (GitHub: code, model list, licences)](https://github.com/lingjzhu/zipa)
11. [qnighy/wav2vec2-xlsr-53-espeak-cv-ft-ONNX (Hugging Face model card: sizes, quantisation comparison, decoding)](https://huggingface.co/qnighy/wav2vec2-xlsr-53-espeak-cv-ft-ONNX)
12. [Highly accurate Mandarin tone classification in the absence of pitch information. Speech Prosody 2014](https://www.ldc.upenn.edu/sites/www.ldc.upenn.edu/files/speechprosody2014-accurate-mandarin-tone-classification.pdf)
13. [MDN: Using the Web Speech API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API)
14. [blink-dev: Intent to Ship: On-device Web Speech API](https://groups.google.com/a/chromium.org/g/blink-dev/c/VNOok2dbmHM)
15. [What does it take to get state of the art in simultaneous speech-to-speech translation? arXiv 2409.00965](https://arxiv.org/html/2409.00965v1)
16. [Calm-Whisper: Reduce Whisper hallucination on non-speech by calming crazy heads down. arXiv 2505.12969](https://arxiv.org/abs/2505.12969)
17. [onnxruntime-web (npm)](https://www.npmjs.com/package/onnxruntime-web)
18. [facebook/wav2vec2-xlsr-53-espeak-cv-ft (Hugging Face)](https://huggingface.co/facebook/wav2vec2-xlsr-53-espeak-cv-ft)
19. [Simple and effective zero-shot cross-lingual phoneme recognition. arXiv 2109.11680](https://arxiv.org/abs/2109.11680)
20. [facebook/wav2vec2-lv-60-espeak-cv-ft (Hugging Face)](https://huggingface.co/facebook/wav2vec2-lv-60-espeak-cv-ft)
21. [onnx-community/wav2vec2-lv-60-espeak-cv-ft-ONNX (Hugging Face)](https://huggingface.co/onnx-community/wav2vec2-lv-60-espeak-cv-ft-ONNX)
22. [kgnlp/allophant (Hugging Face model card)](https://huggingface.co/kgnlp/allophant)
23. [Allophant: Cross-lingual phoneme recognition with articulatory attributes. arXiv 2306.04306](https://arxiv.org/abs/2306.04306)
24. [allan-valin/allophant-onnx (Hugging Face)](https://huggingface.co/allan-valin/allophant-onnx)
25. [anyspeech/zipa-small-crctc-500k (Hugging Face: ONNX files)](https://huggingface.co/anyspeech/zipa-small-crctc-500k)
26. [espnet/powsm_ctc (Hugging Face model card)](https://huggingface.co/espnet/powsm_ctc)
27. [PRiSM: Benchmarking phone realization in speech models. arXiv 2601.14046](https://arxiv.org/abs/2601.14046)
28. [allan-valin/powsm-ctc-onnx (Hugging Face)](https://huggingface.co/allan-valin/powsm-ctc-onnx)
29. [prj-beatrice/japanese-hubert-base-phoneme-ctc-v4 (Hugging Face, source model)](https://huggingface.co/prj-beatrice/japanese-hubert-base-phoneme-ctc-v4)
30. [onnx-community/whisper-tiny (Hugging Face: ONNX files)](https://huggingface.co/onnx-community/whisper-tiny)
31. [onnx-community/whisper-base (Hugging Face: ONNX files)](https://huggingface.co/onnx-community/whisper-base)
32. [xmzhu/whisper-tiny-zh discussion #3: recognises Chinese with no speech input (Hugging Face)](https://huggingface.co/xmzhu/whisper-tiny-zh/discussions/3)
33. [Transformers.js WebGPU embedding benchmark results (Hugging Face Space discussions)](https://huggingface.co/spaces/Xenova/webgpu-embedding-benchmark/discussions/1)
34. [Flavors of Moonshine: Tiny specialized ASR models for edge devices. arXiv 2509.02523](https://arxiv.org/abs/2509.02523)
35. [onnx-community/moonshine-tiny-ja-ONNX (Hugging Face: ONNX files)](https://huggingface.co/onnx-community/moonshine-tiny-ja-ONNX)
36. [Moonshine AI licence page](https://moonshine.ai/license)
37. [Moonshine Voice documentation: licence](https://moonshine-voice.readthedocs.io/en/latest/license/)
38. [FunAudioLLM/SenseVoiceSmall (Hugging Face model card)](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)
39. [sherpa-onnx documentation: SenseVoice](https://k2-fsa.github.io/sherpa/onnx/sense-voice)
40. [sherpa-onnx (npm)](https://www.npmjs.com/package/sherpa-onnx)
41. [csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09 (Hugging Face)](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09)
42. [FunASR MODEL_LICENSE](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE)
43. [Can I use: Speech Recognition API](https://caniuse.com/speech-recognition)
44. [MDN: SpeechRecognition.processLocally](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/processLocally)
45. [Chrome AI developer preview group: on-device speech recognition with the Web Speech API](https://groups.google.com/a/chromium.org/g/chrome-ai-dev-preview-discuss/c/Rlyc2uAsFCY)
46. [W3C TAG design review #1038: On-device Web Speech API](https://tag-github-bot.w3.org/gh/w3ctag/design-reviews/1038)
47. [Explore wav2vec 2.0 for mispronunciation detection. Interspeech 2021](https://www.isca-archive.org/interspeech_2021/xu21k_interspeech.pdf)
48. [Automatic speech recognition using template model for man-machine interface. arXiv 1305.2959](https://arxiv.org/abs/1305.2959)
49. [Query-by-example spoken term detection using phonetic posteriorgram templates. IEEE ASRU 2009](https://www.ll.mit.edu/r-d/publications/query-example-spoken-term-detection-using-phonetic-posteriorgram-templates)
50. [A comparison of query-by-example methods for spoken term detection. Interspeech 2009](https://www.isca-archive.org/interspeech_2009/shen09b_interspeech.html)
51. [Computational modelling of tone perception based on direct processing of f0 contours. Brain Sciences 12 (2022) 337](https://discovery.ucl.ac.uk/10144532/1/brainsci-12-00337.pdf)
52. [Speaker normalization in the perception of Mandarin Chinese tones. JASA 1997](https://kuscholarworks.ku.edu/bitstream/1808/13400/1/Moore%26Jongman%20JASA%201997.pdf)
53. [Systematic review of Mandarin tone recognition, deep learning vs traditional methods, Preprints.org 2025 (descriptive title)](https://www.preprints.org/frontend/manuscript/7613bfe7e50f0120e9e629e944e2247a/download_pub)
54. [End-to-end Mandarin tone classification with short term context information. arXiv 2104.05657](https://arxiv.org/abs/2104.05657)
55. [Siamese network for evaluating L2 Mandarin tones, PMC 2025 (descriptive title)](https://pmc.ncbi.nlm.nih.gov/articles/PMC12238616/)
56. [YIN, a fundamental frequency estimator for speech and music. JASA 111 (2002) 1917-1930](http://audition.ens.fr/adc/pdf/2002_JASA_YIN.pdf)
57. [pitchy (GitHub; npm licence field MIT)](https://github.com/ianprime0509/pitchy)
58. [pitchfinder (GitHub; npm licence field GNU v3)](https://github.com/peterkhayes/pitchfinder)
59. [Japanese geminate perception by L2 learners, ICPhS 2015 (descriptive title)](https://www.cuhk.edu.hk/lin/people/peggy/ICPHS2015LeeMok.pdf)
60. [Development of perception of second language Japanese geminates: role of duration, sonority, and segmentation strategy. Applied Psycholinguistics](https://www.cambridge.org/core/journals/applied-psycholinguistics/article/abs/development-of-perception-of-second-language-japanese-geminates-role-of-duration-sonority-and-segmentation-strategy/4283B936B72F84BB50378207083893A5)
61. [Wikipedia: Help:IPA/Japanese](https://en.wikipedia.org/wiki/Help:IPA/Japanese)
62. [otariidae/kana2mora (GitHub)](https://github.com/otariidae/kana2mora)
63. [wanakana (npm)](https://www.npmjs.com/package/wanakana)
64. [jamorasep documentation: kana mapping table](https://jamorasep.readthedocs.io)
65. [Connum/npm-pinyin2ipa (GitHub)](https://github.com/Connum/npm-pinyin2ipa)
66. [stefantaubert/pinyin-to-ipa (GitHub)](https://github.com/stefantaubert/pinyin-to-ipa)
67. [meyda (npm)](https://www.npmjs.com/package/meyda)
68. [MTG/essentia.js (GitHub)](https://github.com/MTG/essentia.js)
69. [@huggingface/transformers (npm)](https://www.npmjs.com/package/@huggingface/transformers)
