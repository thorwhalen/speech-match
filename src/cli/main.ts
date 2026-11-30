#!/usr/bin/env node
/** The `speech-match` executable: `run` (in ./cli) does the work; this file only maps errors to exit codes. */
import { CliError, run } from './cli';

try {
  await run(process.argv.slice(2));
} catch (e) {
  console.error(e instanceof CliError ? e.message : `speech-match: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
