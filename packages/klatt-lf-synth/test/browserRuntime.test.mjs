import test from 'node:test';
import assert from 'node:assert/strict';

import {
  activateAudioRuntime,
  disposeAudioRuntime,
  getPlayGeneration,
  isPlaying,
  playPcm,
  stop,
} from 'klatt-lf-synth/browser';

test('browser WebAudio runtime lifecycle: natural playback, mid-stream stop fade-out, dispose guard, and reactivation', async () => {
  /** @type {{ onended: null | (() => void); stopped: boolean }} */
  let lastSource = { onended: null, stopped: false };

  class MockAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 0.5;
      this.destination = {};
    }
    async resume() {
      this.state = 'running';
    }
    async close() {
      this.state = 'closed';
    }
    /**
     * @param {number} _channels
     * @param {number} length
     * @param {number} sampleRate
     */
    createBuffer(_channels, length, sampleRate) {
      const data = new Float32Array(length);
      return {
        length,
        sampleRate,
        /** @param {number} _ch */
        getChannelData(_ch) {
          return data;
        },
      };
    }
    createBufferSource() {
      const src = {
        /** @type {unknown} */
        buffer: null,
        /** @type {null | (() => void)} */
        onended: null,
        stopped: false,
        connect() {},
        disconnect() {},
        start() {},
        stop() {
          src.stopped = true;
          if (typeof src.onended === 'function') {
            src.onended();
          }
        },
      };
      lastSource = src;
      return src;
    }
    createGain() {
      return {
        gain: {
          value: 1.0,
          cancelScheduledValues() {},
          setValueAtTime() {},
          linearRampToValueAtTime() {},
        },
        connect() {},
        disconnect() {},
      };
    }
  }

  const g = /** @type {Record<string, unknown>} */ (globalThis);
  const prevAudioCtx = g.AudioContext;
  g.AudioContext = MockAudioContext;

  try {
    activateAudioRuntime();
    assert.equal(isPlaying(), false);
    const gen0 = getPlayGeneration();

    /** @type {boolean[]} */
    const states = [];
    const pcm = new Float32Array(480);
    pcm[0] = 0.25;

    const p1 = playPcm(pcm, 24000, (st) => states.push(st));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(isPlaying(), true);
    assert.ok(getPlayGeneration() > gen0);

    if (lastSource.onended) lastSource.onended();
    const finishedNaturally = await p1;
    assert.equal(finishedNaturally, true);
    assert.equal(isPlaying(), false);
    assert.deepEqual(states, [true, false]);

    // Interrupted playback via stop() resolves to false
    const p2 = playPcm(pcm, 24000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(isPlaying(), true);
    stop();
    assert.equal(await p2, false);
    assert.equal(isPlaying(), false);

    // Disposed runtime rejects playback cleanly until reactivated
    disposeAudioRuntime();
    assert.equal(await playPcm(pcm, 24000), false);

    activateAudioRuntime();
    const p3 = playPcm(pcm, 24000);
    await Promise.resolve();
    await Promise.resolve();
    if (lastSource.onended) lastSource.onended();
    assert.equal(await p3, true);
    disposeAudioRuntime();
  } finally {
    if (prevAudioCtx === undefined) {
      delete g.AudioContext;
    } else {
      g.AudioContext = prevAudioCtx;
    }
  }
});
