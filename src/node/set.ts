/**
 * An evaluation set on disk: a folder with `set.json` (the labelled clips, see `EvalClip`) and the
 * WAV files it names. Nothing about how the clips were made: a TTS build, degraded copies of a
 * teacher's recordings, or a learner's own takes all load the same way.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { EvalClip } from '../eval/evaluate';
import { readWav, writeWav } from './wav';

export type SetClip = Omit<EvalClip, 'audio'> & { file: string };

export interface SetFile {
  name: string;
  /** ISO date the set was built. */
  created: string;
  /** How it was made (tool, voices, OS version): enough to rebuild it. */
  provenance?: Record<string, unknown>;
  clips: SetClip[];
}

/** Read `<dir>/set.json` and decode every clip it names. */
export function loadSet(dir: string): { meta: Omit<SetFile, 'clips'>; clips: EvalClip[] } {
  const raw = JSON.parse(readFileSync(join(dir, 'set.json'), 'utf8')) as SetFile;
  if (!Array.isArray(raw.clips)) throw new Error(`${dir}/set.json: no "clips" array`);
  const { clips, ...meta } = raw;
  return { meta, clips: clips.map(({ file, ...c }) => ({ ...c, audio: readWav(join(dir, file)) })) };
}

/** Write clips as WAV files plus `set.json`. `clips[i].file` is relative to `dir`. */
export function saveSet(dir: string, meta: Omit<SetFile, 'clips'>, clips: Array<EvalClip & { file: string }>): void {
  for (const c of clips) {
    mkdirSync(dirname(join(dir, c.file)), { recursive: true });
    writeWav(join(dir, c.file), c.audio);
  }
  const out: SetFile = { ...meta, clips: clips.map(({ audio: _a, ...c }) => c) };
  writeFileSync(join(dir, 'set.json'), JSON.stringify(out, null, 1));
}
