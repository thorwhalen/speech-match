import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecognitionUnavailable, recognitionAvailable, recognize } from '../src/browser/recognize';

type Script = (r: any) => void;
function fake(script: Script) {
  class R {
    onresult?: (e: unknown) => void;
    onerror?: (e: unknown) => void;
    onend?: () => void;
    start() {
      queueMicrotask(() => script(this));
    }
    stop() {
      this.onend?.();
    }
  }
  vi.stubGlobal('webkitSpeechRecognition', R);
}
afterEach(() => vi.unstubAllGlobals());

describe('recognize', () => {
  it('returns the distinct guesses, best first', async () => {
    fake((r) => {
      r.onresult({ results: [[{ transcript: ' a ' }, { transcript: 'b' }, { transcript: 'a' }]] });
      r.onend();
    });
    expect(await recognize({ lang: 'fr-FR' })).toEqual({ transcripts: ['a', 'b'] });
  });
  it('hears nothing without failing', async () => {
    fake((r) => {
      r.onerror({ error: 'no-speech' });
      r.onend();
    });
    expect(await recognize({ lang: 'fr-FR' })).toEqual({ transcripts: [] });
  });
  it('says why it cannot be used', async () => {
    expect(recognitionAvailable()).toBe(false);
    await expect(recognize({ lang: 'fr-FR' })).rejects.toMatchObject({ reason: 'unsupported' });
    fake((r) => {
      r.onerror({ error: 'service-not-allowed' });
      r.onend();
    });
    const failure = recognize({ lang: 'fr-FR' });
    await expect(failure).rejects.toBeInstanceOf(RecognitionUnavailable);
    await expect(failure).rejects.toMatchObject({ reason: 'not-allowed' });
  });
  it('stops on the signal', async () => {
    fake(() => {});
    const stop = new AbortController();
    const heard = recognize({ lang: 'fr-FR', signal: stop.signal });
    stop.abort();
    expect(await heard).toEqual({ transcripts: [] });
  });
  it('takes another recogniser', async () => {
    expect(await recognize({ lang: 'x' }, async () => ({ transcripts: ['mine'] }))).toEqual({ transcripts: ['mine'] });
  });
});
