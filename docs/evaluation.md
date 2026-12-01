# Evaluation

`speech-match evaluate <set-dir>` scores every attempt in a labelled set against its own word and against every other word, and reports how well the scorer separates them. A set is a folder with `set.json` (the clips and their labels) and the WAV files it names; `speech-match/node` reads and writes it (`loadSet`, `saveSet`), and `evaluate()` is pure, so a browser page can run the same evaluation.

## What is measured

- **Positive**: an attempt saying its word correctly, scored against that word.
- **Other word**: the same attempt scored against each other word of the set (the competitors are the other words' references, as an app passes them).
- **Near miss**: an attempt at the word with ONE unit (syllable, mora) replaced by another, scored against the word. The hardest case, and the one a learner most often produces.
- **AUC**: the probability that a positive outscores an other-word trial (for near misses: a positive made the same way, i.e. spliced, outscores a near miss); 1 is perfect separation, 0.5 is chance. **EER**: the error rate where misses equal false passes. **Top-1**: how often the right word scores highest of all words.
- **Pass rates** per tolerance: the scorer's own `pass`, for positives / other words / near misses. You want the first high and the other two low.
- **Wrong unit found**: for near misses, how often the lowest-scoring unit in `units` is the replaced one (against chance).

## The macOS TTS set

`speech-match make-tts-set <dir>` builds a reproducible set from the system voices on a Mac (nothing downloaded; the audio is regenerated, never committed).

- **Reference** (the "teacher"): one voice per language, normal speaking rate.
- **Attempt speakers**: every OTHER installed voice of the language's locales, and every voice (the reference's included) in other speaking styles: slow (`say -r 120`) and fast (`-r 230`). `say -v '?'` also lists voices that are not installed (the novelty voices, most enhanced ones), and `say` then speaks them with the default voice, byte for byte; the builder detects this with a probe phrase and drops them by name. On a stock Mac this leaves, for Mandarin, Tingting (reference) and Meijia (Taiwan Mandarin: the one real second speaker), and for Japanese Kyoko alone, so Japanese "speakers" are one voice in three styles. Install more voices (System Settings > Accessibility > Spoken Content > Manage Voices) and the next build uses them.
- **Conditions** on every natural attempt: `clean`; `voice-down` / `voice-up` (pitch and formants scaled by 0.9 / 1.1, a different vocal tract); `noise` (white noise at 15 dB SNR, seeded from the clip id).
- **Spliced attempts** (`spliced`): the word's units synthesised one by one and joined, so their boundaries are known (the ground truth for unit boundaries), plus one near miss per unit with that unit swapped for another.
- **Natural near misses** (under `clean`): Mandarin words said with one tone changed (劳师 for 老师), Japanese words with a length mora dropped (ノト for ノート, サカー for サッカー, メロ for メロン).
- Words: 14 everyday two-syllable Mandarin words; 12 Japanese loanwords (with ー, ッ, ン) and 4 single kana. 720 clips, about 6 minutes to build.

```bash
speech-match make-tts-set ~/.local/share/speech-match/sets/tts-macos
speech-match evaluate ~/.local/share/speech-match/sets/tts-macos --json report.json
```

Versions of the set before 0.3 claimed eight attempt voices per language: they were all the default voice (the fallback above), so their numbers measured one speaker against itself.

## Results (v0.3 default scorer, macOS 15.7)

Synthetic voices are far more consistent than people: read these as an upper bound and as a regression check, not as accuracy on learners. The defaults were tuned on this same set, which flatters them further. Each group prints two lines: the headline numbers, then the pass rates (positive / other word / near miss) at each tolerance.

**What 0.3 changed, against 0.2 on the same set, and which part did it:**

- **Word decisions: the worst-unit cap, alone.** With the cap turned off (`unitSlack: 10`) the 0.3 scorer passes exactly what 0.2 passes. With it, at the default tolerance 0.5, near misses pass 60% instead of 69% (Japanese 52% instead of 82%) for 98% of right words instead of 99%, and the near-miss ROC area rises from 0.845 to 0.902. It costs right words at strict settings, most in Japanese: at 0.25 Japanese right words pass 83% instead of 97% (noisy ones 50% instead of 91%, spliced ones 50% instead of 94%), Mandarin 71% instead of 74%.
- **Which unit is wrong: the cohort unit scores.** The lowest-scoring unit is the wrong one in 87% of near misses (0.2: 73%; chance 45%), and for a dropped length mora (ノト for ノート, サカー for サッカー, メロ for メロン) the duration check now marks that mora.
- **Where the units are: the segmentation.** Each unit carries its `span` in the attempt. On the spliced clips (the only ones with known boundaries; n=92) internal boundaries land 17 ms from the truth on average, against 25 ms with equal parts (Mandarin 18 against 29 ms; Japanese 16 against 17 ms, where morae are near-isochronous and equal parts were already good).
- **Not changed: tones.** At the default tolerance a wrong tone alone does not fail a word (Mandarin natural tone near misses pass as before). Taking the tone as a hard minimum rejected them here but failed right words on real recordings, whose contours are noisy; see issue #4.

```
scores at tolerance 0.5; pass rates: positive / other word / near miss
all              n=690  AUC 0.998  AUC near-miss 0.902  EER 2%  top-1 96%  wrong unit found 87% (chance 45%, n=206)  boundary error 17 ms (n=92)
                 t=0: 37%/0%/2%  t=0.25: 74%/0%/10%  t=0.5: 98%/3%/60%  t=0.75: 100%/21%/89%  t=1: 100%/66%/100%
ja               n=200  AUC 0.998  AUC near-miss 0.947  EER 4%  top-1 96%  wrong unit found 86% (chance 33%, n=56)  boundary error 16 ms (n=32)
                 t=0: 65%/0%/2%  t=0.25: 83%/0%/7%  t=0.5: 97%/3%/52%  t=0.75: 100%/17%/88%  t=1: 100%/43%/98%
ja/clean         n=40  AUC 1  AUC near-miss 1  EER 0%  top-1 100%  wrong unit found 100% (chance 29%, n=8)
                 t=0: 97%/0%/0%  t=0.25: 100%/0%/13%  t=0.5: 100%/2%/63%  t=0.75: 100%/13%/75%  t=1: 100%/39%/100%
ja/noise         n=32  AUC 0.986  AUC near-miss NaN  EER 6%  top-1 84%
                 t=0: 0%/0%/-  t=0.25: 47%/1%/-  t=0.5: 88%/5%/-  t=0.75: 100%/20%/-  t=1: 100%/48%/-
ja/spliced       n=64  AUC 0.995  AUC near-miss 0.858  EER 6%  top-1 94%  wrong unit found 83% (chance 33%, n=48)  boundary error 16 ms (n=32)
                 t=0: 0%/0%/2%  t=0.25: 50%/0%/6%  t=0.5: 94%/5%/50%  t=0.75: 100%/19%/90%  t=1: 100%/48%/98%
ja/voice-down    n=32  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/3%/-  t=0.75: 100%/16%/-  t=1: 100%/40%/-
ja/voice-up      n=32  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 97%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/2%/-  t=0.75: 100%/15%/-  t=1: 100%/41%/-
zh               n=490  AUC 0.999  AUC near-miss 0.893  EER 2%  top-1 96%  wrong unit found 87% (chance 50%, n=150)  boundary error 18 ms (n=60)
                 t=0: 25%/0%/3%  t=0.25: 71%/0%/11%  t=0.5: 99%/4%/63%  t=0.75: 100%/24%/90%  t=1: 100%/78%/100%
zh/clean         n=100  AUC 1  AUC near-miss 0.757  EER 0%  top-1 100%  wrong unit found 70% (chance 50%, n=30)
                 t=0: 37%/0%/13%  t=0.25: 87%/0%/53%  t=0.5: 100%/3%/100%  t=0.75: 100%/21%/100%  t=1: 100%/70%/100%
zh/noise         n=70  AUC 0.992  AUC near-miss NaN  EER 4%  top-1 86%
                 t=0: 10%/0%/-  t=0.25: 54%/0%/-  t=0.5: 96%/5%/-  t=0.75: 100%/28%/-  t=1: 100%/90%/-
zh/spliced       n=180  AUC 0.998  AUC near-miss 0.926  EER 2%  top-1 97%  wrong unit found 92% (chance 50%, n=120)  boundary error 18 ms (n=60)
                 t=0: 2%/0%/0%  t=0.25: 48%/0%/0%  t=0.5: 100%/3%/54%  t=0.75: 100%/25%/88%  t=1: 100%/87%/100%
zh/voice-down    n=70  AUC 1  AUC near-miss NaN  EER 1%  top-1 99%
                 t=0: 37%/0%/-  t=0.25: 81%/0%/-  t=0.5: 100%/3%/-  t=0.75: 100%/23%/-  t=1: 100%/72%/-
zh/voice-up      n=70  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 34%/0%/-  t=0.25: 79%/0%/-  t=0.5: 100%/4%/-  t=0.75: 100%/23%/-  t=1: 100%/73%/-
```

## Results (v0.5 model-backed scorer)

`speech-match evaluate <set> --scorer model`, same set, defaults `unitScale` 1, `unitSpan` 3.5, `unitSlack` 0.2 (chosen on this set from a small grid; the per-phone loss of right words has a median of 0 nats, other words about 7).

- **Against the default, overall** (pass rates right / other / near miss at 0.5): 93/2/43 against 98/3/60; ROC area 0.990 against 0.998, near-miss ROC area 0.896 against 0.902. Most attempts here are the reference's own voice, which the default matches almost to itself; the model scorer never looks at the reference's sound.
- **On the other voice** (Mandarin, the Taiwan voice, against the mainland reference): ROC area 0.999 against 0.997, near-miss ROC area 0.920 against 0.881, top-1 98% against 94%; pass rates at 0.25: 83/0/19 against 56/0/7; at 0.5: 97/2/46 against 99/4/57. This is the case the model scorer is for: a learner who does not sound like the teacher.
- **Where it is weak:** very fast synthetic speech, where the recogniser mishears (Japanese right words pass 85% at 0.5; パン said in 164 ms is heard as ン alone). Discounting what the model already mishears in the reference (`referenceRelief`) helped little here (85% to 88%) and would forgive everything against a reference the model cannot hear (a sung one), so it is off by default.
- **Units:** the wrong unit is the lowest in 89% of near misses (default 87%). Boundaries: 24 ms from the truth (Japanese 14 ms, Mandarin 29 ms); ZIPA's frames are shifted by its subsampling (frame j sits on filterbank frame 2j+3), which `frameOffset` corrects (Mandarin was 47 ms without it).
- **Tones** are scored as in the default (pitch contours), so tone-only near misses are judged by the same means; the phone scores only make the rest of the word stricter.

```
scores at tolerance 0.5; pass rates: positive / other word / near miss
all              n=690  AUC 0.99  AUC near-miss 0.896  EER 4%  top-1 94%  wrong unit found 89% (chance 45%, n=206)  boundary error 24 ms (n=92)
                 t=0: 47%/0%/4%  t=0.25: 79%/0%/16%  t=0.5: 93%/2%/43%  t=0.75: 98%/13%/85%  t=1: 100%/58%/97%
ja               n=200  AUC 0.985  AUC near-miss 0.852  EER 7%  top-1 88%  wrong unit found 90% (chance 33%, n=56)  boundary error 14 ms (n=32)
                 t=0: 51%/0%/4%  t=0.25: 65%/1%/7%  t=0.5: 85%/2%/41%  t=0.75: 94%/9%/96%  t=1: 100%/38%/100%
ja/clean         n=40  AUC 0.993  AUC near-miss 0.871  EER 3%  top-1 94%  wrong unit found 75% (chance 29%, n=8)
                 t=0: 63%/0%/0%  t=0.25: 72%/0%/13%  t=0.5: 88%/1%/38%  t=0.75: 97%/6%/88%  t=1: 100%/33%/100%
ja/noise         n=32  AUC 0.953  AUC near-miss NaN  EER 13%  top-1 75%
                 t=0: 25%/0%/-  t=0.25: 44%/1%/-  t=0.5: 72%/3%/-  t=0.75: 88%/13%/-  t=1: 100%/47%/-
ja/spliced       n=64  AUC 0.992  AUC near-miss 0.842  EER 6%  top-1 94%  wrong unit found 92% (chance 33%, n=48)  boundary error 14 ms (n=32)
                 t=0: 44%/0%/4%  t=0.25: 63%/0%/6%  t=0.5: 94%/2%/42%  t=0.75: 94%/14%/98%  t=1: 100%/53%/100%
ja/voice-down    n=32  AUC 0.992  AUC near-miss NaN  EER 6%  top-1 91%
                 t=0: 59%/0%/-  t=0.25: 72%/1%/-  t=0.5: 91%/2%/-  t=0.75: 97%/7%/-  t=1: 100%/33%/-
ja/voice-up      n=32  AUC 0.99  AUC near-miss NaN  EER 6%  top-1 88%
                 t=0: 63%/0%/-  t=0.25: 72%/1%/-  t=0.5: 88%/2%/-  t=0.75: 97%/7%/-  t=1: 100%/32%/-
zh               n=490  AUC 0.997  AUC near-miss 0.911  EER 2%  top-1 97%  wrong unit found 89% (chance 50%, n=150)  boundary error 29 ms (n=60)
                 t=0: 46%/0%/5%  t=0.25: 85%/0%/19%  t=0.5: 97%/2%/43%  t=0.75: 99%/14%/81%  t=1: 100%/68%/96%
zh/clean         n=100  AUC 1  AUC near-miss 0.752  EER 1%  top-1 100%  wrong unit found 67% (chance 50%, n=30)
                 t=0: 59%/0%/23%  t=0.25: 93%/0%/97%  t=0.5: 99%/0%/100%  t=0.75: 100%/9%/100%  t=1: 100%/60%/100%
zh/noise         n=70  AUC 0.988  AUC near-miss NaN  EER 6%  top-1 91%
                 t=0: 29%/0%/-  t=0.25: 71%/0%/-  t=0.5: 91%/5%/-  t=0.75: 99%/32%/-  t=1: 100%/85%/-
zh/spliced       n=180  AUC 0.991  AUC near-miss 0.965  EER 2%  top-1 98%  wrong unit found 94% (chance 50%, n=120)  boundary error 29 ms (n=60)
                 t=0: 23%/0%/0%  t=0.25: 80%/0%/0%  t=0.5: 98%/1%/29%  t=0.75: 98%/13%/77%  t=1: 100%/68%/95%
zh/voice-down    n=70  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 57%/0%/-  t=0.25: 99%/0%/-  t=0.5: 100%/1%/-  t=0.75: 100%/8%/-  t=1: 100%/60%/-
zh/voice-up      n=70  AUC 0.998  AUC near-miss NaN  EER 3%  top-1 97%
                 t=0: 57%/0%/-  t=0.25: 80%/0%/-  t=0.5: 96%/1%/-  t=0.75: 100%/11%/-  t=1: 100%/65%/-
```

Joined pinyin (`zúqiú`, standard spelling for a word) was read as one syllable before 0.5, by both scorers; it is now cut into syllables, which gives the default per-syllable tones and units on such targets and makes it stricter on long words (the worst-unit cap now applies to them).

## Results (v0.6 posteriorgram DTW)

`speech-match evaluate <set> --scorer posteriorgram`: the template scorer with its default settings except `warps: [1]` (no vocal-tract warps) and the no-competitor cost curve (`costLo` 1.2, `costHi` 2.4, `costSpan` 1.2: right words' DTW cost has a median of 1.05 and a 95th percentile of 2.1, other words' 5th percentile is 2.1; not exercised by this evaluation, which always has competitors), on phone posteriors with the blank dropped and each frame renormalised, distance -log of the frames' inner product (floor 1e-4). A small grid (the floor, `rankWeight`, `ratioHi`, `unitHi`) moved nothing by more than a few points either way, so the template's defaults stand. Keeping the blank was clearly worse (Japanese top-1 71% against 86%): CTC frames are mostly blank, and the blank says nothing about which phone it is.

- **Overall**, against the default: pass rates at 0.25 91/0/26 against 74/0/10, at 0.5 98/3/61 against 98/3/60; ROC area 0.997 against 0.998, near-miss ROC area 0.909 against 0.902; the wrong unit found in 90% of near misses (87%); boundaries 24 ms (17 ms).
- **Japanese**: near misses pass 34% at 0.5 against 52%, for 96% of right words against 97%; but it tells Japanese words apart less well: top-1 86% against 96%, near-miss ROC area 0.902 against 0.947.
- **On the other voice** (Mandarin, Taiwan voice against the mainland reference): ROC area 1.000 (default 0.997, model scorer 0.999), near-miss ROC area 0.936 (0.881, 0.920), top-1 99% (94%, 98%); at 0.25 92/0/27 (56/0/7, 83/0/19); at 0.5 100/3/71 (99/4/57, 97/2/46).

```
scores at tolerance 0.5; pass rates: positive / other word / near miss
all              n=690  AUC 0.997  AUC near-miss 0.909  EER 2%  top-1 95%  wrong unit found 90% (chance 45%, n=206)  boundary error 24 ms (n=92)
                 t=0: 65%/0%/6%  t=0.25: 91%/0%/26%  t=0.5: 98%/3%/61%  t=0.75: 100%/14%/86%  t=1: 100%/39%/100%
ja               n=200  AUC 0.994  AUC near-miss 0.902  EER 4%  top-1 86%  wrong unit found 79% (chance 33%, n=56)  boundary error 20 ms (n=32)
                 t=0: 75%/1%/14%  t=0.25: 87%/1%/20%  t=0.5: 96%/3%/34%  t=0.75: 100%/10%/66%  t=1: 100%/29%/100%
ja/clean         n=40  AUC 0.996  AUC near-miss 0.895  EER 1%  top-1 88%  wrong unit found 88% (chance 29%, n=8)
                 t=0: 75%/1%/13%  t=0.25: 97%/1%/25%  t=0.5: 100%/4%/50%  t=0.75: 100%/11%/75%  t=1: 100%/28%/100%
ja/noise         n=32  AUC 0.989  AUC near-miss NaN  EER 6%  top-1 78%
                 t=0: 72%/1%/-  t=0.25: 75%/2%/-  t=0.5: 91%/4%/-  t=0.75: 100%/11%/-  t=1: 100%/30%/-
ja/spliced       n=64  AUC 0.992  AUC near-miss 0.872  EER 6%  top-1 88%  wrong unit found 77% (chance 33%, n=48)  boundary error 20 ms (n=32)
                 t=0: 69%/0%/15%  t=0.25: 75%/1%/19%  t=0.5: 88%/2%/31%  t=0.75: 100%/11%/65%  t=1: 100%/32%/100%
ja/voice-down    n=32  AUC 0.997  AUC near-miss NaN  EER 3%  top-1 94%
                 t=0: 84%/0%/-  t=0.25: 91%/0%/-  t=0.5: 100%/3%/-  t=0.75: 100%/10%/-  t=1: 100%/28%/-
ja/voice-up      n=32  AUC 0.993  AUC near-miss NaN  EER 3%  top-1 84%
                 t=0: 72%/1%/-  t=0.25: 91%/1%/-  t=0.5: 97%/4%/-  t=0.75: 100%/9%/-  t=1: 100%/28%/-
zh               n=490  AUC 1  AUC near-miss 0.936  EER 1%  top-1 99%  wrong unit found 95% (chance 50%, n=150)  boundary error 26 ms (n=60)
                 t=0: 60%/0%/3%  t=0.25: 92%/0%/29%  t=0.5: 99%/2%/71%  t=0.75: 100%/16%/94%  t=1: 100%/44%/100%
zh/clean         n=100  AUC 1  AUC near-miss 0.843  EER 0%  top-1 100%  wrong unit found 80% (chance 50%, n=30)
                 t=0: 73%/0%/17%  t=0.25: 94%/0%/100%  t=0.5: 100%/2%/100%  t=0.75: 100%/15%/100%  t=1: 100%/42%/100%
zh/noise         n=70  AUC 0.999  AUC near-miss NaN  EER 1%  top-1 97%
                 t=0: 50%/0%/-  t=0.25: 83%/0%/-  t=0.5: 99%/3%/-  t=0.75: 100%/18%/-  t=1: 100%/50%/-
zh/spliced       n=180  AUC 1  AUC near-miss 0.969  EER 0%  top-1 100%  wrong unit found 98% (chance 50%, n=120)  boundary error 26 ms (n=60)
                 t=0: 38%/0%/0%  t=0.25: 97%/0%/11%  t=0.5: 100%/3%/63%  t=0.75: 100%/16%/93%  t=1: 100%/45%/100%
zh/voice-down    n=70  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 69%/0%/-  t=0.25: 96%/0%/-  t=0.5: 100%/2%/-  t=0.75: 100%/15%/-  t=1: 100%/43%/-
zh/voice-up      n=70  AUC 0.999  AUC near-miss NaN  EER 2%  top-1 96%
                 t=0: 69%/0%/-  t=0.25: 93%/0%/-  t=0.5: 99%/2%/-  t=0.75: 100%/16%/-  t=1: 100%/43%/-
```

## Tones (v0.7)

Issue #4 asked for a learned tone comparison. What was built and measured:

- **Training data**, regenerable and never committed (regenerating the clips and retraining reproduces `tone-model.ts` byte for byte): `scripts/tone-chars.py` picks, by code, 40 Mandarin syllables that have a common single-reading character in each of the four tones (GB2312 level 1, readings from pypinyin), leaving out every syllable of the evaluation words. `scripts/make-tone-clips.ts` has both Mac voices say each character alone and in 160 seeded random pairs (labels with 3-3 sandhi), at three rates: 1920 clips. `scripts/train-tones.ts` takes contours exactly as the scorers do, adds voice-shifted and noisy copies (11,290 syllables), and holds out a quarter of the syllables.
- **Same voices**: the training clips come from the same two Mac voices as the evaluation set (different syllables, none of the evaluation words'). The held-out figures below therefore say how the models do on new syllables by known voices, not on new voices; real learners are the test that remains.
- **A tone classifier** (multinomial logistic regression on the contour's six points, slope, curvature, range, minimum position, net rise): 70% right on held-out syllables, against 52% for the textbook shapes (`classifyTone`). Confusions are mostly 1/2 and 3/4.
- **A pair comparison** ("same tone?", logistic regression on shape, level, slope and curvature differences and the classifier's overlap), trained on same-syllable pairs across voices, rates and degradations: ROC area 0.798 on held-out pairs against 0.695 for the hand-tuned `contourDistance`.
- **On the evaluation set it did not carry over when there is a reference.** On the changed syllable of the natural tone near misses (劳师 for 老师 and the like; 11-18 syllables per cell, so read these as directions), the reference-contour distance separated right from wrong tones at ROC area 0.955 for the reference's own voice and 0.738 for the other voice, the pair comparison at 0.826 and 0.596. Most of this set's attempts share the reference's voice, where the raw distance is very precise.
- **Without a reference the learned classifier wins**: changed-syllable ROC area 0.697 / 0.651 against 0.644 / 0.580 for textbook shapes; and with the model scorer given no reference, near-miss ROC area 0.911 against 0.877 (tone-only near misses 0.702 against 0.502, which is chance), pass rates at 0.5 99/2/51 against 99/3/58.
- So `toneMethod` defaults to `auto`: the reference's contour when there is one, the classifier when there is not. `contour` and `learned` force one. The template scorer always has a reference, so its numbers do not depend on this.
- **Neutral tones** are now compared with the reference's contour (they were skipped), which moved the default's Mandarin numbers slightly (pass rates at 0.25 73/0/11 instead of 71/0/11; at 0.5 99/3/63 instead of 99/4/63). Without a reference a neutral syllable is checked for being short and for stepping up after a third tone, down after a first or second, and not up after a fourth.
- **A tone gate** (`toneGate`: a confident tone mismatch caps the syllable) is available but off: at 0.6 it takes near misses at 0.25 from 11% to 8% for right words from 73% to 71% here; on real recordings it changed nothing (77% and 98% of right words at 0.25 and 0.5 either way), nor anything at 0.5 here.
- **The last unit now runs to the end of the speech** in the model scorer (CTC stopped it at its last phone spike, cutting its contour and duration short). That alone moved the model scorer on this set from 93/2/43 to 94/2/44 at 0.5 (ROC area 0.991, near-miss 0.899, wrong unit found 91%); the v0.5 figures above are as they were then.
- **The heard tone** is now the expected one when the comparison says they match, else the learned classifier's guess (it was always the textbook shapes' guess, which named the right tone half the time, so a matching tone could be reported as another).

## Accent (v0.8)

Issue #5 asked for a graded accent score per phone and utterance, against native distributions. `createAccentScorer()` gives each expected phone its goodness of pronunciation (best path with it, minus with anything or nothing in its place) and places it among natives: its percentile in the native distribution of the same phone (deciles kept per model, the pooled `*` for phones with under 20 native samples; a mid-rank percentile: the share of natives below plus half of those equal, values within 0.05 nats counting as equal, since most native phones score exactly 0). Mandarin syllables add a tone entry (log P(expected tone) from the learned tone classifier). Phone score = min(1, 2 x percentile), utterance score = the mean; a phone under the native 5th percentile is flagged.

- **Native statistics** (`scripts/native-gop.ts`, through the same `nativeSamples` the library exports): Mandarin from the tone clips (both Mac voices, 40 syllables none of the evaluation words use, alone and in pairs, three rates), Japanese from `scripts/make-native-clips.ts` (the Mac voice saying 240 seeded random words of 69 kana, some with ン, ッ (only before a voiceless obstruent), ー, three rates). The tone values come from a classifier trained on the same clips, so the native tone range is, if anything, too narrow.
- **Same voices**: the native statistics come from the very voices the evaluation set is made of (Kyoko; Tingting and Meijia), on other words (no Mandarin syllable in common; 4 of the 16 Japanese words, short ones such as a single kana, occur inside the random native words). The numbers below are therefore a best case: the voices are known to the statistics.
- **On the evaluation set** (`npx tsx scripts/eval-accent.ts <set>`; below): right words 0.82 on average (Mandarin 0.87, Japanese 0.68), 1% of their phones flagged (Mandarin 1%, Japanese 4%; noise flags more, 9% in Japanese). Japanese scores lower because its native statistics are one voice at three rates: a phone a little short of how that voice says it already sits below most of them. Near misses with a syllable or mora swapped are found well (Mandarin spliced: ROC area 0.938, the lowest unit is the wrong one 98% of the time, a flagged phone in it 95%); tone-only near misses less so (ROC area 0.628, lowest unit right 70%, flagged 33%), and before the tone entries were added the phones alone could not see them at all (ROC area 0.43).
- **On real recordings of a native speaker** (voice-shifted and noisy copies of a teacher's clips; private, not shipped), the synthetic native statistics flagged many more phones than on the synthetic set and the speaker scored clearly below the synthetic natives. Statistics built from the same speaker's other words (`buildNativeTable`, `--own`: each word left out of its own statistics) flagged far fewer phones and closed part of the gap in score, not all of it. For an app, the teacher's recordings are the native reference to use.
- **What remains:** accent as people hear it. The real check is learners' recordings rated by a native speaker, which only the owner can provide (filed as a manual task, with the learner recordings for #7).

```
group | right words: mean accent, phones flagged | near misses: mean accent, AUC right vs near, lowest unit = wrong one, a flagged phone in the wrong unit
all                484 right: 0.82, flagged 1% | 206 near: 0.55, AUC 0.824, lowest=wrong 88%, flagged in wrong unit 77%
ja                 144 right: 0.68, flagged 4% | 56 near: 0.51, AUC 0.740, lowest=wrong 79%, flagged in wrong unit 63%
zh                 340 right: 0.87, flagged 1% | 150 near: 0.56, AUC 0.866, lowest=wrong 92%, flagged in wrong unit 83%
ja/clean           32 right: 0.71, flagged 3% | 8 near: 0.54, AUC 0.777, lowest=wrong 63%, flagged in wrong unit 13%
ja/voice-down      32 right: 0.72, flagged 1%
ja/voice-up        32 right: 0.74, flagged 5%
ja/noise           32 right: 0.57, flagged 9%
ja/spliced         16 right: 0.68, flagged 2% | 48 near: 0.51, AUC 0.776, lowest=wrong 81%, flagged in wrong unit 71%
zh/clean           70 right: 0.91, flagged 0% | 30 near: 0.90, AUC 0.628, lowest=wrong 70%, flagged in wrong unit 33%
zh/voice-down      70 right: 0.92, flagged 0%
zh/voice-up        70 right: 0.87, flagged 1%
zh/noise           70 right: 0.80, flagged 2%
zh/spliced         60 right: 0.86, flagged 1% | 120 near: 0.48, AUC 0.938, lowest=wrong 98%, flagged in wrong unit 95%
zh/voice tingting  28 right: 0.92, flagged 1% | 12 near: 0.89, AUC 0.683, lowest=wrong 67%, flagged in wrong unit 50%
zh/voice meijia    42 right: 0.91, flagged 0% | 18 near: 0.90, AUC 0.597, lowest=wrong 72%, flagged in wrong unit 22%
```
