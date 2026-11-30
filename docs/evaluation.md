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

Synthetic voices are far more consistent than people: read these as an upper bound and as a regression check, not as accuracy on learners. Each group prints two lines: the headline numbers, then the pass rates (positive / other word / near miss) at each tolerance.

Compared with v0.2 on the same set, at the default tolerance 0.5: right words pass 98% (v0.2: 99%), other words 3% (4%), near misses 60% (69%); at 0.25: 74% / 0% / 11% (v0.2: 81% / 0% / 26%). Near-miss ROC area 0.896 (0.845); the wrong unit is the lowest-scoring one in 86% of near misses (73%; chance 45%); unit boundaries land 17 ms from the truth on average. The default stays broad: at 0.5 most near misses still pass, and a wrong tone alone does not fail a word (taking the tone as a hard minimum rejected tone errors on this set but failed right words on real recordings, whose contours are noisy).

```
scores at tolerance 0.5; pass rates: positive / other word / near miss
all              n=690  AUC 0.998  AUC near-miss 0.896  EER 2%  top-1 96%  wrong unit found 86% (chance 45%, n=206)  boundary error 17 ms (n=92)
                 t=0: 37%/0%/3%  t=0.25: 74%/0%/11%  t=0.5: 98%/3%/60%  t=0.75: 100%/22%/90%  t=1: 100%/66%/100%
ja               n=200  AUC 0.998  AUC near-miss 0.938  EER 4%  top-1 95%  wrong unit found 84% (chance 33%, n=56)  boundary error 16 ms (n=32)
                 t=0: 66%/0%/5%  t=0.25: 83%/0%/13%  t=0.5: 97%/3%/52%  t=0.75: 100%/17%/91%  t=1: 100%/43%/98%
ja/clean         n=40  AUC 1  AUC near-miss 0.988  EER 0%  top-1 100%  wrong unit found 88% (chance 29%, n=8)
                 t=0: 97%/0%/25%  t=0.25: 100%/0%/50%  t=0.5: 100%/2%/63%  t=0.75: 100%/13%/100%  t=1: 100%/39%/100%
ja/noise         n=32  AUC 0.986  AUC near-miss NaN  EER 6%  top-1 81%
                 t=0: 0%/0%/-  t=0.25: 50%/1%/-  t=0.5: 88%/5%/-  t=0.75: 100%/21%/-  t=1: 100%/48%/-
ja/spliced       n=64  AUC 0.995  AUC near-miss 0.862  EER 6%  top-1 94%  wrong unit found 83% (chance 33%, n=48)  boundary error 16 ms (n=32)
                 t=0: 0%/0%/2%  t=0.25: 50%/0%/6%  t=0.5: 94%/5%/50%  t=0.75: 100%/19%/90%  t=1: 100%/48%/98%
ja/voice-down    n=32  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/3%/-  t=0.75: 100%/16%/-  t=1: 100%/40%/-
ja/voice-up      n=32  AUC 1  AUC near-miss NaN  EER 0%  top-1 100%
                 t=0: 100%/0%/-  t=0.25: 100%/0%/-  t=0.5: 100%/2%/-  t=0.75: 100%/15%/-  t=1: 100%/41%/-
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
