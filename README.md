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

No model: MFCCs (mean/variance-normalised, deltas) of the attempt are aligned to the reference by DTW, trying a few vocal-tract warps so a different voice still matches. The distance is compared with the distances to the `competitors`, so the score says "closer to the target than to other words", which does not depend on the microphone or the speaker. Units (syllables, morae) are cut in the reference at energy valleys with a prior of similar lengths and carried over to the attempt by the alignment; each unit is scored by how much better the target explains its stretch of the attempt than the other words do, length morae (ッ, ン, ー) also by their duration, and one clearly wrong unit caps the word's score (the cap is what rejects most near misses; it also makes the strict end stricter, see [docs/evaluation.md](docs/evaluation.md)). For Mandarin, F0 contours (YIN, in semitones from the speaker's own median) are compared syllable by syllable with the reference recording (which already carries tone sandhi), or with textbook tone shapes when there is none. Japanese targets are split into morae (ッ, ン and ー count as their own).

## How well it works

On a reproducible set built from the macOS voices (Mandarin: one voice as the teacher; as learners, a Taiwan Mandarin voice at three speaking rates and the teacher's own voice at two other rates; Japanese: only the teacher's voice at two other rates, since a stock Mac has one Japanese voice; clean, voice-shifted, noisy, spliced, with near misses: one syllable or mora swapped, one tone changed, a long mora dropped; [docs/evaluation.md](docs/evaluation.md)):

| at tolerance | right word passes | other word passes | one unit wrong passes |
|---|---|---|---|
| 0.25 | 74% | 0% | 10% |
| 0.5 (default) | 98% | 3% | 60% |
| 0.75 | 100% | 21% | 89% |

The right word outscores every other word 96% of the time (ROC area 0.998); between a right word and one with a unit wrong, made the same way, the ROC area is 0.902. Each unit in `units` carries its `span` in the attempt (on spliced clips with known boundaries, 17 ms from the truth on average), and the lowest-scoring unit is the wrong one in 87% of near misses (chance: 45%). Synthetic voices are easier than learners: treat this as an upper bound. A spoken kana against the same kana SUNG in a song is much harder (sung references are a weak match for speech; see [issue #1](https://github.com/thorwhalen/speech-match/issues/1)).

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
