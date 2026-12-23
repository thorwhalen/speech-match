/** `listen()` on a fake microphone and recorder: who holds the microphone, and when it is let go. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listen } from '../src/browser';

/** A microphone with one track, and a recorder that behaves as told. */
function fakeBrowser({ constructorFails = false, startFails = false } = {}) {
  const track = { live: true, stop: () => void (track.live = false) };
  const recorders: FakeRecorder[] = [];
  class FakeRecorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable?: (e: { data: Blob }) => void;
    onstop?: () => void;
    constructor() {
      if (constructorFails) throw new Error('NotSupportedError');
      recorders.push(this);
    }
    start() {
      if (startFails) throw new Error('InvalidStateError');
      this.state = 'recording';
    }
    /** Also what happens when the device is unplugged. */
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['sound']) });
        this.onstop?.();
      });
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
  vi.stubGlobal(
    'AudioContext',
    class {
      decodeAudioData = async (bytes: ArrayBuffer) => ({ length: bytes.byteLength, sampleRate: 16000, numberOfChannels: 1, getChannelData: () => new Float32Array(bytes.byteLength) });
    },
  );
  return { track, recorders };
}
afterEach(() => vi.unstubAllGlobals());

describe('listen', () => {
  it.each([{ constructorFails: true, startFails: false }, { constructorFails: false, startFails: true }])('releases the microphone and throws when the recorder cannot start: %o', async (fault) => {
    const { track } = fakeBrowser(fault);
    await expect(listen({ autoStop: false })).rejects.toThrow(fault.startFails ? 'InvalidStateError' : 'NotSupportedError');
    expect(track.live).toBe(false);
  });

  it('holds the microphone while recording, and returns what was said', async () => {
    const { track } = fakeBrowser();
    const listening = await listen({ autoStop: false });
    expect(track.live).toBe(true);
    expect((await listening.stop()).samples).toHaveLength('sound'.length);
    expect(track.live).toBe(false);
  });

  it('a recorder that ends by itself releases the microphone, and stop() still returns what was said', async () => {
    const { track, recorders } = fakeBrowser();
    const listening = await listen({ autoStop: false });
    recorders[0]!.stop();
    await Promise.resolve();
    expect(track.live).toBe(false);
    expect((await listening.stop()).samples).toHaveLength('sound'.length);
    expect(track.live).toBe(false);
  });

  it('cancel() releases the microphone', async () => {
    const { track } = fakeBrowser();
    (await listen({ autoStop: false })).cancel();
    await new Promise((r) => setTimeout(r));
    expect(track.live).toBe(false);
  });
});
