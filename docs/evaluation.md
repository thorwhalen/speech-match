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

`speech-match make-tts-set <dir>` builds a reproducible set from the system voices on a Mac (nothing downloaded; the audio is regenerated, never committed): one reference voice per language (the "teacher"), eight other voices as learners, each word natural and under three conditions (`voice-down` / `voice-up`: pitch and formants scaled by 0.9 / 1.1; `noise`: white noise at 15 dB SNR, seeded), and spliced attempts whose units are synthesised one by one (so their boundaries are known) with one unit swapped for a wrong one. Mandarin: 14 two-syllable everyday words. Japanese: 12 loanwords (with ー, ッ, ン) and 4 single kana. 1534 clips, about 12 minutes to build, 32 MB.

```bash
speech-match make-tts-set ~/.local/share/speech-match/sets/tts-macos
speech-match evaluate ~/.local/share/speech-match/sets/tts-macos --json report.json
```

## Results (v0.2 default scorer, macOS 15.7)

Each group prints two lines: the headline numbers, then the pass rates (positive / other word / near miss) at each tolerance.

Synthetic voices are far more consistent than people: read these as an upper bound and as a regression check, not as accuracy on learners. They say the default scorer tells words apart almost perfectly, and that **at the default tolerance (0.5) it is broad: most near misses pass** (one wrong syllable is forgiven). Tolerance 0.25 rejects most near misses (31% pass) while still passing 98% of the right words on this set. Making the score use its per-unit detail, so that one clearly wrong unit fails the word, is [issue #3](https://github.com/thorwhalen/speech-match/issues/3).

```
scores at tolerance 0.5; pass rates: positive / other word / near miss
all              n=1504  AUC 1  AUC near-miss 0.849  EER 0%  top-1 99%  wrong unit found 77% (chance 42%, n=384)
                 t=0: 71%/0%/2%  t=0.25: 98%/0%/31%  t=0.5: 100%/2%/81%  t=0.75: 100%/16%/92%  t=1: 100%/47%/98%
ja               n=768  AUC 1  AUC near-miss 0.823  EER 1%  top-1 97%  wrong unit found 83% (chance 33%, n=192)
                 t=0: 70%/0%/4%  t=0.25: 97%/0%/63%  t=0.5: 100%/2%/92%  t=0.75: 100%/15%/92%  t=1: 100%/38%/96%
ja/clean         n=128  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/0%/-  t=0.75: 100%/7%/-  t=1: 100%/27%/-
ja/noise         n=128  AUC 0.998  AUC near-miss NaN  EER 2%  top-1 95%
                 t=0: 2%/0%/-  t=0.25: 95%/0%/-  t=0.5: 98%/7%/-  t=0.75: 100%/24%/-  t=1: 100%/48%/-
ja/spliced       n=256  AUC 0.998  AUC near-miss 0.823  EER 1%  top-1 88%  wrong unit found 83% (chance 33%, n=192)
                 t=0: 25%/0%/4%  t=0.25: 88%/0%/63%  t=0.5: 100%/7%/92%  t=0.75: 100%/22%/92%  t=1: 100%/48%/96%
ja/voice-down    n=128  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/0%/-  t=0.75: 100%/13%/-  t=1: 100%/35%/-
ja/voice-up      n=128  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/0%/-  t=0.75: 100%/13%/-  t=1: 100%/35%/-
zh               n=736  AUC 1  AUC near-miss 0.986  EER 0%  top-1 100%  wrong unit found 71% (chance 50%, n=192)
                 t=0: 73%/0%/0%  t=0.25: 98%/0%/0%  t=0.5: 100%/2%/71%  t=0.75: 100%/18%/92%  t=1: 100%/58%/100%
zh/clean         n=112  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/0%/-  t=0.75: 100%/11%/-  t=1: 100%/42%/-
zh/noise         n=112  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 40%/0%/-  t=0.25: 98%/0%/-  t=0.5: 100%/4%/-  t=0.75: 100%/27%/-  t=1: 100%/85%/-
zh/spliced       n=288  AUC 1  AUC near-miss 0.986  EER 0%  top-1 100%  wrong unit found 71% (chance 50%, n=192)
                 t=0: 17%/0%/0%  t=0.25: 92%/0%/0%  t=0.5: 100%/3%/71%  t=0.75: 100%/22%/92%  t=1: 100%/70%/100%
zh/voice-down    n=112  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/1%/-  t=0.75: 100%/15%/-  t=1: 100%/50%/-
zh/voice-up      n=112  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/1%/-  t=0.75: 100%/15%/-  t=1: 100%/47%/-
```
