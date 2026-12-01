/**
 * CLI.
 *   speech-match score <attempt.wav> [<reference.wav>] [--text T] [--lang zh|ja] [--tolerance 0..1] [--against other.wav ...] [--scorer template|model|posteriorgram]
 *   speech-match evaluate <set-dir> [--tolerance 0..1] [--json report.json] [--scorer template|model|posteriorgram]
 *   speech-match make-tts-set <out-dir> [--conditions clean,noise,...]     (macOS: builds a set from the system voices)
 * `score` is also what a bare `speech-match a.wav b.wav` runs. WAV files are 16-bit PCM.
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { evaluate } from '../eval';
import { formatReport } from './report';
import { createModelScorerNode, createPosteriorgramScorerNode, loadSet, makeTtsSet, readWav } from '../node';
import type { Scorer } from '../types';
import { score } from '../score';

const USAGE = `usage:
  speech-match score <attempt.wav> [<reference.wav>] [--text T] [--lang zh|ja] [--tolerance 0..1] [--against other.wav ...] [--scorer template|model|posteriorgram]
  speech-match evaluate <set-dir> [--tolerance 0..1] [--json report.json] [--scorer template|model|posteriorgram]

  --scorer model: phone recognisers (Japanese HuBERT, ZIPA for Mandarin) scoring the target's phones
    (no reference needed: give --text and --lang; posteriorgram without one falls back to it);
  --scorer posteriorgram: the default's DTW against the reference, on the same models' phone posteriors.
  Both download the models once into ~/.cache/speech-match/models (63 + 71 MB); need onnxruntime-node.
  speech-match make-tts-set <out-dir> [--conditions clean,voice-down,voice-up,noise]`;

/** A usage or input error: exit code 2, message on stderr. */
export class CliError extends Error {}
const fail = (msg: string): never => {
  throw new CliError(msg);
};

const SCORERS: Record<string, () => Scorer | undefined> = { template: () => undefined, model: () => createModelScorerNode(), posteriorgram: () => createPosteriorgramScorerNode() };
const scorerOf = (name = 'template'): Scorer | undefined => (SCORERS[name] ?? fail(`unknown scorer "${name}" (one of: ${Object.keys(SCORERS).join(', ')})`))();
/** Only the template needs a reference: the model scorer listens for the target's phones, and the posteriorgram scorer falls back to it. */
const needsReference = (name = 'template') => name === 'template';

async function cmdScore(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { text: { type: 'string' }, lang: { type: 'string' }, tolerance: { type: 'string' }, against: { type: 'string', multiple: true }, scorer: { type: 'string' } } });
  const [attempt, reference] = positionals;
  const scorer = scorerOf(values.scorer);
  if (!attempt || (!reference && needsReference(values.scorer))) fail(USAGE);
  const result = await score(readWav(attempt!), { text: values.text, lang: values.lang, ...(reference ? { reference: readWav(reference) } : {}), competitors: (values.against ?? []).map(readWav) }, { ...(values.tolerance ? { tolerance: Number(values.tolerance) } : {}), scorer });
  console.log(JSON.stringify(result, null, 2));
}

async function cmdEvaluate(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { tolerance: { type: 'string' }, json: { type: 'string' }, scorer: { type: 'string' } } });
  const [dir] = positionals;
  if (!dir) fail(USAGE);
  const scorer = scorerOf(values.scorer); // an unknown scorer fails before the set is loaded
  const { meta, clips } = loadSet(dir!);
  console.error(`${meta.name}: ${clips.length} clips`);
  const report = await evaluate(clips, {
    tolerance: values.tolerance ? Number(values.tolerance) : undefined,
    scorer,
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

const COMMANDS: Record<string, (args: string[]) => unknown> = { score: cmdScore, evaluate: cmdEvaluate, 'make-tts-set': cmdMakeTtsSet };

/** Run the CLI on `argv` (without node and the script). Anything that is not a command name is `score`'s arguments, as before 0.2. */
export async function run(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help') {
    console.log(USAGE);
    return;
  }
  const command = COMMANDS[cmd];
  await (command ? command(rest) : cmdScore(argv));
}

