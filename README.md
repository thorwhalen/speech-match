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

Checked on macOS text-to-speech voices (not committed): another voice saying the right word outscored a wrong word 23/24 times for 8 Mandarin words and 30/30 for 10 single katakana; a spoken kana against the same kana SUNG in a song ranked right 20/24 but passes only 14/24 (and 6/24 of the wrong ones pass): sung references are a weak match for speech. Read these as smoke tests, not accuracy: real learners are harder.

## The seam

The scorer is a keyword argument: `score(audio, target, { scorer })`, a function `(audio, target, { tolerance }) => MatchResult | Promise<MatchResult>`. `createTemplateScorer({...})` exposes every tunable of the default. A model-backed scorer (a CTC phone recogniser used GOP-style) is the planned second one: see [docs/research.md](docs/research.md) and the issues.

## CLI

`speech-match attempt.wav reference.wav --text "ma1" --lang zh --against other.wav` prints the result as JSON (16-bit wav).

## Develop

```bash
npm install && npm test        # SPEECH_MATCH_FIXTURES=<folder of lang_voice_word.wav> also runs the real-speech check
```
