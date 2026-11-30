# speech-match

Did the learner say the word? `score(audio, target, { tolerance })` answers in the browser, with no model to download and a tolerance you tune.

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

## How the default scores

No model: MFCCs (mean/variance-normalised, deltas) of the attempt are aligned to the reference by DTW, trying a few vocal-tract warps so a different voice still matches. The distance is compared with the distances to the `competitors`, so the score says "closer to the target than to other words", which does not depend on the microphone or the speaker. For Mandarin, F0 contours (YIN, in semitones from the speaker's own median) are compared syllable by syllable with the reference recording (which already carries tone sandhi), or with textbook tone shapes when there is none. Japanese targets are split into morae (ッ, ン and ー count as their own).

## How well it works

On a reproducible set built from the macOS voices (eight voices as learners against a ninth as the teacher, 14 Mandarin words and 16 Japanese words or kana, clean, voice-shifted, noisy and spliced; [docs/evaluation.md](docs/evaluation.md)):

| at tolerance | right word passes | other word passes | one unit wrong passes |
|---|---|---|---|
| 0.25 | 98% | 0% | 31% |
| 0.5 (default) | 100% | 2% | 81% |
| 0.75 | 100% | 16% | 92% |

The right word outscores every other word 99% of the time (ROC area 1 against other words; 0.849 between right and one-unit-wrong words made the same way), and the lowest-scoring unit is the wrong one in 77% of near misses (chance: 42%). Synthetic voices are easier than learners: treat this as an upper bound. A spoken kana against the same kana SUNG in a song is much harder (sung references are a weak match for speech; see [issue #1](https://github.com/thorwhalen/speech-match/issues/1)).

## The seam

The scorer is a keyword argument: `score(audio, target, { scorer })`, a function `(audio, target, { tolerance }) => MatchResult | Promise<MatchResult>`. `createTemplateScorer({...})` exposes every tunable of the default. A model-backed scorer (a CTC phone recogniser used GOP-style) is the planned second one: see [docs/research.md](docs/research.md) and the issues.

## CLI

```bash
speech-match score attempt.wav reference.wav --text "ma1" --lang zh --against other.wav   # the result as JSON (16-bit wav)
speech-match make-tts-set ~/.local/share/speech-match/sets/tts-macos                     # macOS: an evaluation set from the system voices
speech-match evaluate ~/.local/share/speech-match/sets/tts-macos                         # ROC, pass rates per tolerance, wrong-unit localisation
```

`evaluate` works on any set folder (`set.json` + WAVs), e.g. your own recordings; `speech-match/node` has `loadSet`, `saveSet`, `readWav`, `writeWav`, and `evaluate()` itself is in the core.

## Develop

```bash
npm install && npm test        # SPEECH_MATCH_SET=<set folder> also runs the evaluation-set check
```
