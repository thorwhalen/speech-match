/**
 * Real speech, when available: SPEECH_MATCH_SET names an evaluation set folder (`set.json` + WAVs,
 * e.g. one built by `speech-match make-tts-set`; never committed). Checks the default scorer still
 * separates right words from wrong ones there, and prints the report.
 */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/eval';
import { formatReport } from '../src/cli/report';
import { loadSet } from '../src/node';

const dir = process.env.SPEECH_MATCH_SET;

describe.skipIf(!dir || !existsSync(`${dir}/set.json`))('evaluation set (SPEECH_MATCH_SET)', () => {
  it('separates the right word from other words', async () => {
    const report = await evaluate(loadSet(dir!).clips);
    console.log(formatReport(report));
    expect(report.groups.all!.auc).toBeGreaterThan(0.9);
  }, 900_000);
});
