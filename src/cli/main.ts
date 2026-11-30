#!/usr/bin/env node
/**
 * CLI.
 *   speech-match score <attempt.wav> <reference.wav> [--text T] [--lang zh|ja] [--tolerance 0..1] [--against other.wav ...]
 *   speech-match evaluate <set-dir> [--tolerance 0..1] [--json report.json]
 *   speech-match make-tts-set <out-dir> [--conditions clean,noise,...]     (macOS: builds a set from the system voices)
 * `score` is also what a bare `speech-match a.wav b.wav` runs. WAV files are 16-bit PCM.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { evaluate } from '../eval';
import { formatReport } from './report';
import { loadSet, makeTtsSet, readWav } from '../node';
import { score } from '../score';

const USAGE = `usage:
  speech-match score <attempt.wav> <reference.wav> [--text T] [--lang zh|ja] [--tolerance 0..1] [--against other.wav ...]
  speech-match evaluate <set-dir> [--tolerance 0..1] [--json report.json]
  speech-match make-tts-set <out-dir> [--conditions clean,voice-down,voice-up,noise]`;

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};

async function cmdScore(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { text: { type: 'string' }, lang: { type: 'string' }, tolerance: { type: 'string' }, against: { type: 'string', multiple: true } } });
  const [attempt, reference] = positionals;
  if (!attempt || !reference) fail(USAGE);
  const result = await score(readWav(attempt!), { text: values.text, lang: values.lang, reference: readWav(reference!), competitors: (values.against ?? []).map(readWav) }, values.tolerance ? { tolerance: Number(values.tolerance) } : {});
  console.log(JSON.stringify(result, null, 2));
}

async function cmdEvaluate(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { tolerance: { type: 'string' }, json: { type: 'string' } } });
  const [dir] = positionals;
  if (!dir) fail(USAGE);
  const { meta, clips } = loadSet(dir!);
  console.error(`${meta.name}: ${clips.length} clips`);
  const report = await evaluate(clips, {
    tolerance: values.tolerance ? Number(values.tolerance) : undefined,
    onProgress: (d, n) => d % 50 === 0 && console.error(`  ${d}/${n}`),
  });
  if (values.json) writeFileSync(values.json, JSON.stringify({ set: meta, report }, null, 1));
  console.log(formatReport(report));
}

function cmdMakeTtsSet(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { conditions: { type: 'string' } } });
  const [out] = positionals;
  if (!out) fail(USAGE);
  const { clips } = makeTtsSet(out!, { conditions: values.conditions?.split(','), onProgress: (l) => console.error(`  ${l}`) });
  console.log(`${clips} clips written to ${out}`);
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'evaluate') await cmdEvaluate(rest);
  else if (cmd === 'make-tts-set') cmdMakeTtsSet(rest);
  else if (cmd === 'score') await cmdScore(rest);
  else if (cmd?.endsWith('.wav')) await cmdScore([cmd, ...rest]);
  else fail(USAGE);
} catch (e) {
  fail(`speech-match: ${e instanceof Error ? e.message : String(e)}`);
}
