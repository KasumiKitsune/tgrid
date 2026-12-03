import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_PLAYBACK_RATE,
  MIN_PLAYBACK_RATE,
  PLAYBACK_RATES,
  clampPlaybackRate,
  formatPlaybackRate,
  stepPlaybackRate
} from '../src/audio/playbackRates.ts';
import {
  resolveFullPlaybackBounds,
  resolvePlaybackSpan,
  resolveSeekPlaybackSpan
} from '../src/audio/playbackRange.ts';
import {
  WSOLA_PROCESSOR_NAME,
  WsolaStream,
  buildWsolaWorkletSource,
  computeWsolaParams,
  createHannWindow,
  resampleFloat32,
  wsolaTimeStretch,
  wsolaTimeStretchMono
} from '../src/audio/wsola.ts';
import { AudioPlayer } from '../src/audio/AudioPlayer.ts';

/**
 * Synthesize a speech-like harmonic vowel signal with fundamental f0 and rich overtones.
 */
function synthesizeHarmonicSpeech(f0Hz, durationSec, sampleRate) {
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  const twoPi = 2 * Math.PI;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    // Fundamental + 2nd..5th harmonics with realistic speech spectral tilt
    const s =
      0.50 * Math.sin(twoPi * f0Hz * t) +
      0.30 * Math.sin(twoPi * 2 * f0Hz * t + 0.3) +
      0.16 * Math.sin(twoPi * 3 * f0Hz * t + 0.7) +
      0.09 * Math.sin(twoPi * 4 * f0Hz * t + 1.1) +
      0.05 * Math.sin(twoPi * 5 * f0Hz * t + 1.5);
    // Gentle fade-in/out (10 ms) to avoid edge impulses
    const fadeSamples = Math.min(Math.round(0.01 * sampleRate), Math.floor(n / 4));
    let env = 1;
    if (i < fadeSamples) env = i / fadeSamples;
    else if (i >= n - fadeSamples) env = (n - 1 - i) / fadeSamples;
    out[i] = s * env;
  }
  return out;
}

/**
 * Estimate dominant fundamental frequency via normalized autocorrelation
 * on the steady interior portion of a signal (searching 70 Hz – 700 Hz).
 */
function estimateFundamentalHz(signal, sampleRate, minHz = 70, maxHz = 700) {
  // Trim 10% from each end to measure steady-state interior pitch
  const margin = Math.floor(signal.length * 0.1);
  const start = margin;
  const end = signal.length - margin;
  const len = end - start;
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(Math.floor(len / 2), Math.ceil(sampleRate / minHz));

  let bestLag = minLag;
  let bestCorr = -Infinity;
  const corrs = new Float64Array(maxLag + 1);

  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    let e0 = 0;
    let e1 = 0;
    const count = len - lag;
    for (let i = 0; i < count; i++) {
      const a = signal[start + i];
      const b = signal[start + i + lag];
      dot += a * b;
      e0 += a * a;
      e1 += b * b;
    }
    const r = dot / (Math.sqrt(e0 * e1) + 1e-12);
    corrs[lag] = r;
    if (r > bestCorr) {
      bestCorr = r;
      bestLag = lag;
    }
  }

  // Prefer the shortest lag (fundamental rather than 2*T0 subharmonic) that achieves >= 92% of global peak
  let f0Lag = bestLag;
  const threshold = bestCorr * 0.92;
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (corrs[lag] >= threshold && corrs[lag] >= corrs[lag - 1] && corrs[lag] >= corrs[lag + 1]) {
      f0Lag = lag;
      break;
    }
  }

  // Parabolic interpolation around f0Lag for sub-sample frequency precision
  if (f0Lag > minLag && f0Lag < maxLag) {
    const y0 = corrs[f0Lag - 1];
    const y1 = corrs[f0Lag];
    const y2 = corrs[f0Lag + 1];
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) > 1e-12) {
      const shift = (y0 - y2) / denom;
      if (Math.abs(shift) <= 1) {
        return sampleRate / (f0Lag + shift);
      }
    }
  }
  return sampleRate / f0Lag;
}

// ============================================================================
// 1. Playback rates & clamping tests
// ============================================================================

test('PLAYBACK_RATES covers 0.25x through 3.0x and clampPlaybackRate enforces bounds', () => {
  assert.deepEqual([...PLAYBACK_RATES], [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0]);
  assert.equal(MIN_PLAYBACK_RATE, 0.25);
  assert.equal(MAX_PLAYBACK_RATE, 3.0);

  assert.equal(clampPlaybackRate(0.1), 0.25);
  assert.equal(clampPlaybackRate(0.25), 0.25);
  assert.equal(clampPlaybackRate(1.0), 1.0);
  assert.equal(clampPlaybackRate(2.5), 2.5);
  assert.equal(clampPlaybackRate(3.0), 3.0);
  assert.equal(clampPlaybackRate(5.0), 3.0);
  assert.equal(clampPlaybackRate(0), 1.0);
  assert.equal(clampPlaybackRate(-2), 1.0);
  assert.equal(clampPlaybackRate(Number.NaN), 1.0);
  assert.equal(clampPlaybackRate(Number.POSITIVE_INFINITY), 1.0);

  assert.equal(formatPlaybackRate(0.25), '0.25×');
  assert.equal(formatPlaybackRate(0.5), '0.5×');
  assert.equal(formatPlaybackRate(0.75), '0.75×');
  assert.equal(formatPlaybackRate(1.0), '1.0×');
  assert.equal(formatPlaybackRate(1.25), '1.25×');
  assert.equal(formatPlaybackRate(1.5), '1.5×');
  assert.equal(formatPlaybackRate(2.0), '2.0×');
  assert.equal(formatPlaybackRate(2.5), '2.5×');
  assert.equal(formatPlaybackRate(3.0), '3.0×');

  assert.equal(stepPlaybackRate(1.0, 1), 1.25);
  assert.equal(stepPlaybackRate(2.5, 1), 3.0);
  assert.equal(stepPlaybackRate(3.0, 1), 3.0);
  assert.equal(stepPlaybackRate(0.5, -1), 0.25);
  assert.equal(stepPlaybackRate(0.25, -1), 0.25);
});

// ============================================================================
// 2. WSOLA pitch-preserving time-stretching tests
// ============================================================================

test('Hann window satisfies exact 50% COLA and WSOLA params adapt to sample rate', () => {
  for (const sr of [8000, 16000, 44100, 48000]) {
    const p = computeWsolaParams(sr);
    assert.equal(p.winSize % 2, 0);
    assert.equal(p.synthesisHop, p.winSize / 2);
    const winMs = (p.winSize / sr) * 1000;
    assert.ok(winMs >= 24 && winMs <= 28, `winMs ${winMs} out of 24-28ms for sr=${sr}`);
    // Search span covers at least one 80 Hz period (12.5 ms) on each side
    const searchMs = (p.searchRadius / sr) * 1000;
    assert.ok(searchMs >= 12.0, `searchRadius ${searchMs}ms too narrow for 80Hz F0`);

    const win = createHannWindow(p.winSize);
    for (let i = 0; i < p.synthesisHop; i++) {
      const sum = win[i] + win[i + p.synthesisHop];
      assert.ok(Math.abs(sum - 1.0) < 1e-6, `COLA violated at i=${i}: ${sum}`);
    }
  }
});

test('WSOLA preserves ~200 Hz pitch and accurate duration across 0.25x, 0.5x, 1.5x, 2.0x, 3.0x', () => {
  const sr = 24000;
  const f0 = 200;
  const durationSec = 0.9;
  const input = synthesizeHarmonicSpeech(f0, durationSec, sr);

  const origF0 = estimateFundamentalHz(input, sr);
  assert.ok(Math.abs(origF0 - f0) < 2.0, `baseline F0 expected ~200Hz, got ${origF0}`);

  for (const rate of [0.25, 0.5, 1.5, 2.0, 3.0]) {
    const stretched = wsolaTimeStretchMono(input, sr, rate);
    const expectedLen = Math.round(input.length / rate);
    const lenErrRatio = Math.abs(stretched.length - expectedLen) / expectedLen;
    assert.ok(
      lenErrRatio < 0.02,
      `rate=${rate}x duration mismatch: got ${stretched.length}, expected ${expectedLen} (err=${(lenErrRatio * 100).toFixed(2)}%)`
    );

    const estF0 = estimateFundamentalHz(stretched, sr);
    assert.ok(
      Math.abs(estF0 - f0) < 6.0,
      `rate=${rate}x pitch drifted! expected ~${f0}Hz, got ${estF0.toFixed(2)}Hz`
    );

    // Ensure no NaN/Inf or clipping explosion
    let peak = 0;
    for (let i = 0; i < stretched.length; i++) {
      const v = Math.abs(stretched[i]);
      assert.ok(Number.isFinite(v), `non-finite sample at rate=${rate}x idx=${i}`);
      if (v > peak) peak = v;
    }
    assert.ok(peak > 0.3 && peak < 1.5, `unexpected peak ${peak} at rate=${rate}x`);
  }
});

test('WSOLA multi-channel preserves stereo phase alignment and supports seamless loop & live setRate', () => {
  const sr = 16000;
  const mono = synthesizeHarmonicSpeech(180, 0.5, sr);
  const right = mono.slice();
  const [outL, outR] = wsolaTimeStretch([mono, right], sr, 1.5);
  assert.equal(outL.length, outR.length);
  let maxDiff = 0;
  for (let i = 0; i < outL.length; i++) {
    const d = Math.abs(outL[i] - outR[i]);
    if (d > maxDiff) maxDiff = d;
  }
  assert.ok(maxDiff < 1e-6, `stereo channels diverged: maxDiff=${maxDiff}`);

  // Streaming loop: start mid-way (0.3s) to end (0.5s), wrap to loopStart (0.0s), then live rate switch
  const stream = new WsolaStream({
    channels: [mono, right],
    sampleRate: sr,
    startFrame: Math.round(0.3 * sr),
    endFrame: Math.round(0.5 * sr),
    loopStartFrame: 0,
    loop: true,
    rate: 2.0
  });
  const block = [new Float32Array(128), new Float32Array(128)];
  let sawLoop = false;
  let totalRendered = 0;
  for (let iter = 0; iter < 60; iter++) {
    const res = stream.render(block, 0, 128);
    totalRendered += res.framesWritten;
    assert.equal(res.ended, false);
    if (res.looped) {
      sawLoop = true;
      stream.setRate(0.75);
    }
  }
  assert.equal(sawLoop, true, 'expected WsolaStream to loop seamlessly back to loopStartFrame');
  assert.equal(totalRendered, 60 * 128);

  // Inline AudioWorklet source sanity check (no external imports, no SharedArrayBuffer)
  const workletCode = buildWsolaWorkletSource();
  assert.ok(workletCode.includes(`registerProcessor("${WSOLA_PROCESSOR_NAME}"`));
  assert.ok(!workletCode.includes('SharedArrayBuffer'));

  // Resampler sanity check (16kHz -> 48kHz preserves duration & 200Hz pitch)
  const sig16k = synthesizeHarmonicSpeech(200, 0.4, 16000);
  const sig48k = resampleFloat32(sig16k, 16000, 48000);
  assert.equal(sig48k.length, Math.round(0.4 * 48000));
  const resampledF0 = estimateFundamentalHz(sig48k, 48000);
  assert.ok(Math.abs(resampledF0 - 200) < 3.0, `resampled F0 drifted: ${resampledF0}`);
});

// ============================================================================
// 3. Playback range resolution tests (no viewDomain truncation)
// ============================================================================

test('resolvePlaybackSpan ignores viewDomain zoom when no explicit playRange is set', () => {
  // Zoomed viewDomain [2.0, 4.0] inside a [0.0, 10.0] document with NO playRange
  const span = resolvePlaybackSpan({
    tgXmin: 0,
    tgXmax: 10,
    audioOffset: 0,
    audioDuration: 10,
    playRange: null,
    viewDomain: { min: 2.0, max: 4.0 },
    currentTime: 2.5
  });
  assert.ok(span);
  assert.equal(span.isExplicitRange, false);
  assert.equal(span.startT, 2.5);
  assert.equal(span.endT, 10);
  assert.equal(span.loopStartT, 0);

  // Audio extending beyond TextGrid domain [0, 8] -> audio [0, 12]
  const extended = resolveFullPlaybackBounds(0, 8, 0, 12);
  assert.deepEqual(extended, { min: 0, max: 12 });

  const spanAudioExtended = resolvePlaybackSpan({
    tgXmin: 0,
    tgXmax: 8,
    audioOffset: 0,
    audioDuration: 12,
    playRange: null,
    viewDomain: { min: 1.0, max: 3.0 },
    currentTime: 0
  });
  assert.ok(spanAudioExtended);
  assert.equal(spanAudioExtended.startT, 0);
  assert.equal(spanAudioExtended.endT, 12);
  assert.equal(spanAudioExtended.loopStartT, 0);
});

test('resolvePlaybackSpan handles explicit playRange and preserves loopStartT on mid-range resume', () => {
  const inside = resolvePlaybackSpan({
    tgXmin: 0,
    tgXmax: 10,
    playRange: { start: 3.0, end: 6.0 },
    viewDomain: { min: 4.0, max: 5.0 },
    currentTime: 4.2
  });
  assert.ok(inside);
  assert.equal(inside.isExplicitRange, true);
  assert.equal(inside.startT, 4.2);
  assert.equal(inside.endT, 6.0);
  assert.equal(inside.loopStartT, 3.0);

  // Cursor outside playRange -> starts at playRange.start
  const outside = resolvePlaybackSpan({
    tgXmin: 0,
    tgXmax: 10,
    playRange: { start: 3.0, end: 6.0 },
    currentTime: 1.0
  });
  assert.ok(outside);
  assert.equal(outside.startT, 3.0);
  assert.equal(outside.endT, 6.0);
  assert.equal(outside.loopStartT, 3.0);

  // Seek playback continuation ignores viewDomain and preserves loopStartT
  const seekFull = resolveSeekPlaybackSpan({
    nextT: 3.5,
    tgXmin: 0,
    tgXmax: 10,
    audioOffset: 0,
    audioDuration: 10,
    playRange: null
  });
  assert.ok(seekFull);
  assert.equal(seekFull.startT, 3.5);
  assert.equal(seekFull.endT, 10);
  assert.equal(seekFull.loopStartT, 0);

  const seekInRange = resolveSeekPlaybackSpan({
    nextT: 4.5,
    tgXmin: 0,
    tgXmax: 10,
    playRange: { start: 3.0, end: 6.0 }
  });
  assert.ok(seekInRange);
  assert.equal(seekInRange.startT, 4.5);
  assert.equal(seekInRange.endT, 6.0);
  assert.equal(seekInRange.loopStartT, 3.0);
});

// ============================================================================
// 4. AudioPlayer wall-clock playback & loopStartT preservation tests
// ============================================================================

test('AudioPlayer wall-clock loops from startT -> endT -> loopStartT and preserves loopStartT across setRate', () => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origPerf = globalThis.performance;

  let fakeNowMs = 1000;
  let nextRafId = 1;
  const rafQueue = new Map();

  globalThis.performance = {
    ...origPerf,
    now: () => fakeNowMs
  };
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  const stepMs = (deltaMs) => {
    fakeNowMs += deltaMs;
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(fakeNowMs);
    }
  };

  try {
    const times = [];
    const playingStates = [];
    const player = new AudioPlayer({
      onTimeUpdate: (t) => times.push(Number(t.toFixed(4))),
      onPlayingChange: (p) => playingStates.push(p)
    });

    player.setLoop(true);
    // Start mid-way at 3.0s, end at 5.0s, loop back to 0.0s
    player.start(3.0, 5.0, 0.0);
    assert.equal(player.isPlaying(), true);
    assert.deepEqual(playingStates, [true]);
    assert.equal(times[times.length - 1], 3.0);

    // Advance 1.0s at 1.0x -> 4.0s
    stepMs(1000);
    assert.equal(times[times.length - 1], 4.0);

    // Change playback rate mid-pass to 2.0x -> remaining 1.0s takes 500ms wall time
    player.setRate(2.0);
    assert.equal(player.getRate(), 2.0);
    stepMs(250);
    assert.equal(times[times.length - 1], 4.5);

    // Advance 300ms at 2.0x (+0.6s -> past 5.0s) -> must wrap to loopStartT = 0.0 (NOT 3.0!)
    stepMs(300);
    assert.equal(times[times.length - 1], 0.0);
    assert.equal(player.isPlaying(), true);
    assert.deepEqual(playingStates, [true]);

    // Advance 500ms at 2.0x -> 1.0s
    stepMs(500);
    assert.equal(times[times.length - 1], 1.0);

    // Disable loop and advance to endT (5.0s) -> stops cleanly
    player.setLoop(false);
    stepMs(2100); // +4.2s >= 5.0s
    assert.equal(times[times.length - 1], 5.0);
    assert.equal(player.isPlaying(), false);
    assert.deepEqual(playingStates, [true, false]);

    // Verify setRate clamps out-of-range values
    player.setRate(9.5);
    assert.equal(player.getRate(), 3.0);
    player.setRate(0.05);
    assert.equal(player.getRate(), 0.25);
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.performance = origPerf;
  }
});
