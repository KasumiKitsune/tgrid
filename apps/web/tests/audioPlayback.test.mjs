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
import {
  AudioPlayer,
  MAX_FALLBACK_CHUNK_SEC,
  MAX_WORKLET_CHUNK_SEC,
  MAX_WORKLET_RESAMPLE_CHUNK_SEC
} from '../src/audio/AudioPlayer.ts';
import {
  clearAllTabAudioBuffers,
  deleteTabAudioBuffer,
  getTabAudioBuffer,
  setTabAudioBuffer
} from '../src/audio/tabAudioStore.ts';

/**
 * Synthesize a speech-like harmonic vowel signal with fundamental f0 and rich overtones.
 */
function synthesizeHarmonicSpeech(f0Hz, durationSec, sampleRate) {
  const n = Math.round(durationSec * sampleRate);
  const out = new Float32Array(n);
  const twoPi = 2 * Math.PI;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const s =
      0.50 * Math.sin(twoPi * f0Hz * t) +
      0.30 * Math.sin(twoPi * 2 * f0Hz * t + 0.3) +
      0.16 * Math.sin(twoPi * 3 * f0Hz * t + 0.7) +
      0.09 * Math.sin(twoPi * 4 * f0Hz * t + 1.1) +
      0.05 * Math.sin(twoPi * 5 * f0Hz * t + 1.5);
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

  let f0Lag = bestLag;
  const threshold = bestCorr * 0.92;
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (corrs[lag] >= threshold && corrs[lag] >= corrs[lag - 1] && corrs[lag] >= corrs[lag + 1]) {
      f0Lag = lag;
      break;
    }
  }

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

function createFakeAudioBuffer(numberOfChannels, length, sampleRate) {
  const chData = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  return {
    numberOfChannels,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData(c) {
      if (c < 0 || c >= chData.length) throw new RangeError('channel out of bounds');
      return chData[c];
    }
  };
}

// ============================================================================
// 1. Playback rates & clamping tests (incl. non-standard rate stepping P2-2)
// ============================================================================

test('PLAYBACK_RATES covers 0.25x through 3.0x and stepPlaybackRate aligns non-standard rates monotonically', () => {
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

  // Non-standard intermediate rates must snap to immediate adjacent preset without skipping
  assert.equal(stepPlaybackRate(1.8, 1), 2.0);
  assert.equal(stepPlaybackRate(1.8, -1), 1.5);
  assert.equal(stepPlaybackRate(1.6, 1), 2.0);
  assert.equal(stepPlaybackRate(1.6, -1), 1.5);
  assert.equal(stepPlaybackRate(1.1, 1), 1.25);
  assert.equal(stepPlaybackRate(1.1, -1), 1.0);
  assert.equal(stepPlaybackRate(0.6, 1), 0.75);
  assert.equal(stepPlaybackRate(0.6, -1), 0.5);
});

// ============================================================================
// 2. WSOLA pitch-preserving time-stretching, short plosive & boundary isolation
// ============================================================================

test('Hann window satisfies exact 50% COLA and WSOLA params adapt to sample rate', () => {
  for (const sr of [8000, 16000, 44100, 48000]) {
    const p = computeWsolaParams(sr);
    assert.equal(p.winSize % 2, 0);
    assert.equal(p.synthesisHop, p.winSize / 2);
    const winMs = (p.winSize / sr) * 1000;
    assert.ok(winMs >= 24 && winMs <= 28, `winMs ${winMs} out of 24-28ms for sr=${sr}`);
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

    let peak = 0;
    for (let i = 0; i < stretched.length; i++) {
      const v = Math.abs(stretched[i]);
      assert.ok(Number.isFinite(v), `non-finite sample at rate=${rate}x idx=${i}`);
      if (v > peak) peak = v;
    }
    assert.ok(peak > 0.3 && peak < 1.5, `unexpected peak ${peak} at rate=${rate}x`);
  }
});

test('WSOLA preserves ultra-short (< 20 ms) plosive end-burst at 2.0x/3.0x and prevents short-loop clicks (P0-3)', () => {
  const sr = 16000;
  // 12 ms closure + release burst where closure [0..9ms] is silent and burst [9ms..12ms] has high energy
  const totalFrames = Math.round(0.012 * sr); // 192 samples
  const burstStart = Math.round(0.009 * sr); // 144 samples
  const plosive = new Float32Array(totalFrames);
  for (let i = burstStart; i < totalFrames; i++) {
    plosive[i] = 0.85 * Math.sin(0.9 * (i - burstStart));
  }

  for (const rate of [2.0, 3.0]) {
    const out = wsolaTimeStretchMono(plosive, sr, rate);
    assert.ok(out.length >= Math.floor(totalFrames / rate) - 2);
    let burstPeak = 0;
    for (let i = 0; i < out.length; i++) {
      const a = Math.abs(out[i]);
      if (a > burstPeak) burstPeak = a;
    }
    assert.ok(
      burstPeak > 0.25,
      `plosive release burst at end of 12ms segment was truncated at ${rate}x (peak=${burstPeak})`
    );
  }

  // Ultra-short loop (1.5 ms = 24 samples at 16 kHz, DC offset + tone) must not click sharply across wrap
  const microLen = 24;
  const microBuf = new Float32Array(microLen);
  for (let i = 0; i < microLen; i++) {
    microBuf[i] = 0.7;
  }
  const microStream = new WsolaStream({
    channels: [microBuf],
    sampleRate: sr,
    startFrame: 0,
    endFrame: microLen,
    loopStartFrame: 0,
    loop: true,
    rate: 2.0
  });
  const rendered = new Float32Array(512);
  const res = microStream.render([rendered], 0, 512);
  assert.equal(res.framesWritten, 512);
  let maxStep = 0;
  for (let i = 1; i < rendered.length; i++) {
    const step = Math.abs(rendered[i] - rendered[i - 1]);
    if (step > maxStep) maxStep = step;
  }
  assert.ok(maxStep < 0.45, `hard click step detected in ultra-short loop: maxStep=${maxStep}`);
});

test('WSOLA strictly isolates [boundMin, endFrame) without leaking adjacent vowels at slow or fast rates (P1-1)', () => {
  const sr = 16000;
  const total = sr; // 1.0s
  const buf = new Float32Array(total);
  const selStart = Math.round(0.3 * sr);
  const selEnd = Math.round(0.5 * sr);

  // Fill [0, 0.3s) and [0.5s, 1.0s) with full-scale 1.0 signals, while [0.3s, 0.5s) is pure silence
  for (let i = 0; i < selStart; i++) buf[i] = Math.sin(0.2 * i);
  for (let i = selEnd; i < total; i++) buf[i] = Math.cos(0.25 * i);

  for (const rate of [0.25, 0.5, 0.75, 1.5, 2.0, 3.0]) {
    const stretched = wsolaTimeStretchMono(buf, sr, rate, {
      startFrame: selStart,
      endFrame: selEnd
    });
    let maxLeak = 0;
    for (let i = 0; i < stretched.length; i++) {
      const a = Math.abs(stretched[i]);
      if (a > maxLeak) maxLeak = a;
    }
    assert.equal(maxLeak, 0, `out-of-selection audio leaked at rate=${rate}x: maxLeak=${maxLeak}`);
  }

  // Test hasLooped boundMin: [0.1s, 0.3s) has amplitude 0.5, [0.3s, 0.5s) is 0.0, [0, 0.1s) & [0.5s, 1s) have 1.0
  const loopBuf = new Float32Array(total);
  const loopStart = Math.round(0.1 * sr);
  for (let i = 0; i < loopStart; i++) loopBuf[i] = 1.0;
  for (let i = loopStart; i < selStart; i++) loopBuf[i] = 0.4 * Math.sin(0.15 * i);
  for (let i = selEnd; i < total; i++) loopBuf[i] = 1.0;

  const stream = new WsolaStream({
    channels: [loopBuf],
    sampleRate: sr,
    startFrame: selStart,
    endFrame: selEnd,
    loopStartFrame: loopStart,
    loop: true,
    rate: 0.5
  });
  const chunk = new Float32Array(64);
  // First few blocks well before wrap must be strictly 0 (must not read < startFrame before hasLooped!)
  const firstPass = stream.render([chunk], 0, 64);
  assert.equal(firstPass.looped, false);
  for (let i = 0; i < 64; i++) {
    assert.equal(chunk[i], 0, `leaked loopStart audio before first loop wrap at sample ${i}`);
  }
});

test('WSOLA multi-channel preserves stereo phase alignment and Worklet processor syncs warmup & unreadFrames rate (P1-3)', () => {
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

  // Execute generated Worklet processor in isolated VM function scope to verify 'started' rate & 'rateChanged' ctxTime
  const workletCode = buildWsolaWorkletSource();
  assert.ok(workletCode.includes(`registerProcessor("${WSOLA_PROCESSOR_NAME}"`));
  assert.ok(!workletCode.includes('SharedArrayBuffer'));

  let RegisteredCtor = null;
  let simTime = 1.0;
  const postedMessages = [];
  class FakeAudioWorkletProcessor {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (m) => postedMessages.push(m)
      };
    }
  }
  const runner = new Function(
    'AudioWorkletProcessor',
    'sampleRate',
    'getCurrentTime',
    'registerProcessor',
    `
    let currentTime = 0;
    const syncTime = () => { currentTime = getCurrentTime(); };
    ${workletCode}
    return { setTime: syncTime };
    `
  );
  const ctl = runner(
    FakeAudioWorkletProcessor,
    sr,
    () => simTime,
    (_name, ctor) => {
      RegisteredCtor = ctor;
    }
  );
  assert.ok(RegisteredCtor, 'Worklet processor class was registered');
  ctl.setTime();
  const proc = new RegisteredCtor();
  proc.port.onmessage({
    data: {
      type: 'start',
      channels: [mono],
      mono,
      startFrame: 0,
      endFrame: mono.length,
      loopStartFrame: 0,
      sliceOriginSec: 0,
      loop: false,
      rate: 1.5,
      targetStartCtxTime: 1.02
    }
  });
  // Change rate DURING lookahead warmup (before targetStartCtxTime 1.02)
  proc.port.onmessage({ data: { type: 'setRate', rate: 2.5 } });
  const outBlock = [[new Float32Array(128)]];
  proc.process([], outBlock); // 1.000 -> 1.008 (< 1.020, still warming up)
  assert.equal(postedMessages.length, 0);

  simTime = 1.02;
  ctl.setTime();
  proc.process([], outBlock); // reaches targetStartCtxTime -> emits 'started' with updated rate 2.5!
  const startedMsg = postedMessages.find((m) => m.type === 'started');
  assert.ok(startedMsg);
  assert.equal(startedMsg.rate, 2.5);

  // Live rate change mid-stream must account for unreadFrames / sr in ctxTime
  simTime = 1.028;
  ctl.setTime();
  const unreadBefore = Math.max(0, proc.outValidLen - proc.outReadPos);
  proc.port.onmessage({ data: { type: 'setRate', rate: 0.75 } });
  const rateMsg = postedMessages.find((m) => m.type === 'rateChanged');
  assert.ok(rateMsg);
  assert.equal(rateMsg.rate, 0.75);
  assert.ok(Math.abs(rateMsg.ctxTime - (1.028 + unreadBefore / sr)) < 1e-9);

  // Resampler sanity check (16kHz -> 48kHz preserves duration & 200Hz pitch)
  const sig16k = synthesizeHarmonicSpeech(200, 0.4, 16000);
  const sig48k = resampleFloat32(sig16k, 16000, 48000);
  assert.equal(sig48k.length, Math.round(0.4 * 48000));
  const resampledF0 = estimateFundamentalHz(sig48k, 48000);
  assert.ok(Math.abs(resampledF0 - 200) < 3.0, `resampled F0 drifted: ${resampledF0}`);
});

// ============================================================================
// 3. Playback range resolution tests (incl. <= 2ms range & negative nextT P2-1)
// ============================================================================

test('resolvePlaybackSpan ignores viewDomain zoom when no explicit playRange is set', () => {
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

test('resolvePlaybackSpan and resolveSeekPlaybackSpan preserve <= 2ms selections and guard negative nextT (P2-1)', () => {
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

  // Ultra-short 1.5ms explicit playRange must NOT drop playRange on seek or resume
  const microSeek = resolveSeekPlaybackSpan({
    nextT: 2.0004,
    tgXmin: 0,
    tgXmax: 10,
    playRange: { start: 2.0, end: 2.0015 }
  });
  assert.ok(microSeek);
  assert.equal(microSeek.isExplicitRange, true);
  assert.equal(microSeek.startT, 2.0004);
  assert.equal(microSeek.endT, 2.0015);
  assert.equal(microSeek.loopStartT, 2.0);

  const exact2msSeek = resolveSeekPlaybackSpan({
    nextT: 2.0,
    tgXmin: 0,
    tgXmax: 10,
    playRange: { start: 2.0, end: 2.002 }
  });
  assert.ok(exact2msSeek);
  assert.equal(exact2msSeek.isExplicitRange, true);
  assert.equal(exact2msSeek.endT, 2.002);

  // Negative nextT on empty [0, 0] document must return null (never { startT: 0, endT: 0 })
  assert.equal(
    resolveSeekPlaybackSpan({
      nextT: -0.1,
      tgXmin: 0,
      tgXmax: 0,
      audioOffset: 0,
      audioDuration: 0,
      playRange: null
    }),
    null
  );

  // Negative seek-back when playing [0, 2] clamps cleanly to 0 and keeps playRange [0, 2]
  const negInZeroRange = resolveSeekPlaybackSpan({
    nextT: -0.05,
    tgXmin: 0,
    tgXmax: 10,
    playRange: { start: 0, end: 2.0 }
  });
  assert.ok(negInZeroRange);
  assert.equal(negInZeroRange.isExplicitRange, true);
  assert.equal(negInZeroRange.startT, 0);
  assert.equal(negInZeroRange.endT, 2.0);
});

// ============================================================================
// 4. AudioPlayer wall-clock, safety bounds, anti-OOM, pending sync & interruption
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
    player.start(3.0, 5.0, 0.0);
    assert.equal(player.isPlaying(), true);
    assert.deepEqual(playingStates, [true]);
    assert.equal(times[times.length - 1], 3.0);

    stepMs(1000);
    assert.equal(times[times.length - 1], 4.0);

    player.setRate(2.0);
    assert.equal(player.getRate(), 2.0);
    stepMs(250);
    assert.equal(times[times.length - 1], 4.5);

    stepMs(300);
    assert.equal(times[times.length - 1], 0.0);
    assert.equal(player.isPlaying(), true);
    assert.deepEqual(playingStates, [true]);

    stepMs(500);
    assert.equal(times[times.length - 1], 1.0);

    player.setLoop(false);
    stepMs(2100);
    assert.equal(times[times.length - 1], 5.0);
    assert.equal(player.isPlaying(), false);
    assert.deepEqual(playingStates, [true, false]);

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

test('AudioPlayer soundObjectToBuffer enforces [8000, 192000] Hz resampling, <= 32 channels, and nx === 0 consistency (P0-1)', () => {
  const origAC = globalThis.AudioContext;
  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = 48000;
      this.currentTime = 0;
      this.destination = {};
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    createBuffer(ny, length, sr) {
      assert.ok(ny >= 1 && ny <= 32, `createBuffer channels out of bounds: ${ny}`);
      assert.ok(length >= 1, `createBuffer length must be >= 1, got ${length}`);
      assert.ok(sr >= 8000 && sr <= 192000, `createBuffer sampleRate out of bounds: ${sr}`);
      return createFakeAudioBuffer(ny, length, sr);
    }
  };

  try {
    const player = new AudioPlayer({ onTimeUpdate() {}, onPlayingChange() {} });

    // 1. Sub-8000 Hz (4000 Hz, 0.5s of 200 Hz speech) -> resampled to 8000 Hz, duration 0.5s & 200 Hz preserved
    const raw4k = Array.from(synthesizeHarmonicSpeech(200, 0.5, 4000));
    const lowRes = player.soundObjectToBuffer([raw4k], 4000);
    assert.equal(lowRes.buffer.sampleRate, 8000);
    assert.equal(lowRes.buffer.length, 4000);
    assert.ok(Math.abs(lowRes.buffer.duration - 0.5) < 1e-6);
    assert.ok(Math.abs(estimateFundamentalHz(lowRes.mono, 8000) - 200) < 4.0);

    // 2. Above 192000 Hz (384000 Hz via dx, 0.05s) -> resampled to 192000 Hz, duration 0.05s preserved
    const raw384k = Array.from(synthesizeHarmonicSpeech(200, 0.05, 384000));
    const highRes = player.soundObjectToBuffer({ channels: [raw384k], dx: 1 / 384000 });
    assert.equal(highRes.buffer.sampleRate, 192000);
    assert.equal(highRes.buffer.length, Math.round(0.05 * 192000));
    assert.ok(Math.abs(highRes.buffer.duration - 0.05) < 1e-6);

    // 3. 48 channels -> clamped safely to 32 channels
    const manyCh = Array.from({ length: 48 }, () => [0.2, -0.2, 0.2, -0.2]);
    const capped = player.soundObjectToBuffer(manyCh, 16000);
    assert.equal(capped.buffer.numberOfChannels, 32);

    // 4. Empty audio nx === 0 -> mono.length === 0, buffer.duration === 0, loadFromSoundObject clears active buffer
    const emptyRes = player.loadFromSoundObject([[]], 16000);
    assert.equal(emptyRes.mono.length, 0);
    assert.equal(emptyRes.buffer.duration, 0);
    assert.equal(player.getBuffer(), null);

    // tabAudioStore ignores empty 0-duration buffers and empty tabIds
    setTabAudioBuffer('tab-1', emptyRes.buffer);
    assert.equal(getTabAudioBuffer('tab-1'), null);
    setTabAudioBuffer('', lowRes.buffer);
    assert.equal(getTabAudioBuffer(''), null);
    setTabAudioBuffer('tab-1', lowRes.buffer);
    assert.equal(getTabAudioBuffer('tab-1'), lowRes.buffer);
    deleteTabAudioBuffer('tab-1');
    assert.equal(getTabAudioBuffer('tab-1'), null);
    clearAllTabAudioBuffers();
  } finally {
    globalThis.AudioContext = origAC;
  }
});

test('AudioPlayer chunks WSOLA fallback <= 12s (P0-2), protects pending setRate (P1-2), and pauses rAF on interrupted ctx (P1-4)', async () => {
  const origAC = globalThis.AudioContext;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origPerf = globalThis.performance;

  let fakeNowMs = 5000;
  let nextRafId = 1;
  const rafQueue = new Map();
  const createdBufferLengths = [];
  let resumeResolver = null;
  let activeCtx = null;

  globalThis.performance = { ...origPerf, now: () => fakeNowMs };
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = 'suspended';
      this.sampleRate = 8000;
      this.currentTime = 10.0;
      this.baseLatency = 0;
      this.outputLatency = 0;
      this.destination = {};
      this._listeners = new Set();
      activeCtx = this;
    }
    addEventListener(type, fn) {
      if (type === 'statechange') this._listeners.add(fn);
    }
    removeEventListener(type, fn) {
      if (type === 'statechange') this._listeners.delete(fn);
    }
    emitState(nextState) {
      this.state = nextState;
      for (const fn of [...this._listeners]) fn();
    }
    resume() {
      return new Promise((resolve) => {
        resumeResolver = () => {
          this.emitState('running');
          resolve();
        };
      });
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    createBuffer(ny, length, sr) {
      createdBufferLengths.push(length);
      return createFakeAudioBuffer(ny, length, sr);
    }
    createBufferSource() {
      return {
        buffer: null,
        playbackRate: { value: 1 },
        connect() {},
        disconnect() {},
        start() {},
        stop() {}
      };
    }
  };

  const stepAudio = (deltaSec) => {
    fakeNowMs += deltaSec * 1000;
    if (activeCtx && activeCtx.state === 'running') {
      activeCtx.currentTime += deltaSec;
    }
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(fakeNowMs);
  };

  try {
    const times = [];
    const playingChanges = [];
    const player = new AudioPlayer({
      onTimeUpdate: (t) => times.push(Number(t.toFixed(3))),
      onPlayingChange: (p) => playingChanges.push(p)
    });

    // Load 28s mono buffer (> 2 * MAX_FALLBACK_CHUNK_SEC = 24s)
    const sr = 8000;
    const longBuf = createFakeAudioBuffer(1, 28 * sr, sr);
    const ch0 = longBuf.getChannelData(0);
    for (let i = 0; i < ch0.length; i++) ch0[i] = 0.3 * Math.sin(0.1 * i);
    player.setBuffer(longBuf, 0);
    createdBufferLengths.length = 0;

    // Start at 1.0x while ctx is 'suspended' -> clockMode must be 'pending'
    player.start(2.0, 28.0, 0.0);
    assert.equal(player.isPlaying(), true);
    assert.equal(player.getCurrentPlaybackTime(), 2.0);

    // P1-2: Calling setRate(2.0) while awaiting ctx.resume() must NOT jump to endT or stop!
    fakeNowMs += 500;
    assert.equal(player.getCurrentPlaybackTime(), 2.0);
    player.setRate(2.0);
    assert.equal(player.isPlaying(), true);
    assert.equal(player.getCurrentPlaybackTime(), 2.0);

    // Resolve ctx.resume() and microtasks -> enters fallback WSOLA chunk #1 ([2.0, 14.0], 12s source -> 6s stretched)
    resumeResolver();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(createdBufferLengths.length, 1);
    const maxAllowedChunkFrames = Math.ceil((MAX_FALLBACK_CHUNK_SEC / 2.0) * sr) + 64;
    assert.ok(
      createdBufferLengths[0] <= maxAllowedChunkFrames,
      `fallback chunk #1 exceeded 12s source cap: ${createdBufferLengths[0]}`
    );

    // P1-4: Simulate WebKit/Tauri 'interrupted' state -> must cancel 60fps rAF loop immediately
    stepAudio(1.0); // advance into chunk #1
    assert.ok(rafQueue.size > 0);
    activeCtx.emitState('interrupted');
    assert.equal(rafQueue.size, 0, 'rAF must pause with 0 queued callbacks while interrupted');
    assert.equal(player.isPlaying(), true);

    // Resume back to 'running' -> rAF resumes and chains chunk #2 ([14.0, 26.0]) & chunk #3 ([26.0, 28.0])
    activeCtx.emitState('running');
    assert.equal(rafQueue.size, 1, 'rAF must resume when AudioContext returns to running');

    stepAudio(5.2); // finishes chunk #1 at 14.0s -> chains chunk #2 without onPlayingChange flicker
    assert.equal(createdBufferLengths.length, 2);
    assert.deepEqual(playingChanges, [true]);

    stepAudio(6.1); // finishes chunk #2 at 26.0s -> chains chunk #3 (remaining 2s)
    assert.equal(createdBufferLengths.length, 3);

    stepAudio(1.2); // finishes chunk #3 at 28.0s -> stops cleanly
    assert.equal(player.isPlaying(), false);
    assert.equal(times[times.length - 1], 28.0);
    assert.deepEqual(playingChanges, [true, false]);

    // P1-4: Closed AudioContext stops active playback cleanly and recreates context next time
    player.setRate(1.0);
    player.start(0, 5.0, 0);
    assert.equal(player.isPlaying(), true);
    const oldCtx = activeCtx;
    oldCtx.emitState('closed');
    assert.equal(player.isPlaying(), false);
    const freshCtx = player.ensureContext(false);
    assert.notEqual(freshCtx, oldCtx);
  } finally {
    globalThis.AudioContext = origAC;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.performance = origPerf;
  }
});

test('AudioPlayer Worklet mode slices from startT when loop=false and reschedules on dynamic setLoop(true) (P0-2)', async () => {
  const origAC = globalThis.AudioContext;
  const origAWN = globalThis.AudioWorkletNode;
  const origBlob = globalThis.Blob;
  const origURL = globalThis.URL;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const startPayloads = [];
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.Blob = class FakeBlob {
    constructor(parts) {
      this.parts = parts;
    }
  };
  globalThis.URL = {
    ...origURL,
    createObjectURL: () => 'blob:mock-wsola',
    revokeObjectURL: () => {}
  };
  globalThis.AudioWorkletNode = class MockAudioWorkletNode {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          if (msg && msg.type === 'start') startPayloads.push(msg);
        }
      };
    }
    connect() {}
    disconnect() {}
  };
  globalThis.AudioContext = class MockWorkletAudioContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = 8000;
      this.currentTime = 0;
      this.destination = {};
      this.audioWorklet = {
        addModule: async () => {}
      };
    }
    addEventListener() {}
    removeEventListener() {}
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
  };

  try {
    const playingChanges = [];
    const player = new AudioPlayer({
      onTimeUpdate() {},
      onPlayingChange: (p) => playingChanges.push(p)
    });
    const sr = 8000;
    const buf = createFakeAudioBuffer(1, 60 * sr, sr); // 60-second buffer
    player.setBuffer(buf, 0);
    player.setRate(1.5);
    player.setLoop(false);

    // Start at 50s -> 55s with loopStartT = 0s while loop=false
    player.start(50.0, 55.0, 0.0);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(startPayloads.length, 1);
    // Slice must start near 50s (NOT 0s!)
    assert.ok(
      startPayloads[0].sliceOriginSec > 49.0,
      `expected non-loop sliceOriginSec near 50s, got ${startPayloads[0].sliceOriginSec}`
    );
    assert.ok(startPayloads[0].channels[0].length < 6 * sr);

    // Dynamically enable loop -> must smoothly reschedule so sliceOriginSec covers loopStartT=0s
    player.setLoop(true);
    assert.equal(startPayloads.length, 2);
    assert.equal(startPayloads[1].sliceOriginSec, 0);
    assert.equal(startPayloads[1].loop, true);
    assert.deepEqual(playingChanges, [true]);

    player.dispose();
  } finally {
    globalThis.AudioContext = origAC;
    globalThis.AudioWorkletNode = origAWN;
    globalThis.Blob = origBlob;
    globalThis.URL = origURL;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

test('AudioPlayer rejects stale getOutputTimestamp() so playhead starts moving immediately without multi-second freeze', () => {
  const origAC = globalThis.AudioContext;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origPerf = globalThis.performance;

  let fakeNowMs = 10_000;
  let nextRafId = 1;
  const rafQueue = new Map();
  let activeCtx = null;

  globalThis.performance = { ...origPerf, now: () => fakeNowMs };
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };

  // Simulate Windows WASAPI/WebView2 returning a stale output timestamp lagging 1.8s behind ctx.currentTime
  globalThis.AudioContext = class StaleTimestampAudioContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = 48000;
      this.currentTime = 50.0;
      this.baseLatency = 0.01;
      this.outputLatency = 0.02;
      this.destination = {};
      activeCtx = this;
    }
    addEventListener() {}
    removeEventListener() {}
    getOutputTimestamp() {
      // Stale hardware report from 1.8 seconds ago!
      return {
        contextTime: Math.max(0.1, this.currentTime - 1.8),
        performanceTime: fakeNowMs - 1800
      };
    }
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
    createBufferSource() {
      return {
        buffer: null,
        playbackRate: { value: 1 },
        connect() {},
        disconnect() {},
        start() {},
        stop() {}
      };
    }
  };

  const stepAudio = (deltaSec) => {
    fakeNowMs += deltaSec * 1000;
    activeCtx.currentTime += deltaSec;
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(fakeNowMs);
  };

  try {
    const times = [];
    const player = new AudioPlayer({
      onTimeUpdate: (t) => times.push(t),
      onPlayingChange() {}
    });
    const buf = createFakeAudioBuffer(1, 600 * 8000, 8000); // 10-minute audio
    player.setBuffer(buf, 0);
    player.setRate(1.0);
    player.start(10.0, 600.0, 0.0);

    // Advance only 100ms — previously a stale 1.8s getOutputTimestamp() froze playhead at 10.0s for ~1.8s!
    stepAudio(0.1);
    const after100ms = times[times.length - 1];
    assert.ok(
      after100ms > 10.03 && after100ms <= 10.11,
      `expected immediate playhead movement after 100ms despite stale getOutputTimestamp(), got ${after100ms}`
    );

    stepAudio(0.25);
    const after350ms = times[times.length - 1];
    assert.ok(
      after350ms > 10.28 && after350ms <= 10.36,
      `expected smooth playhead advance after 350ms, got ${after350ms}`
    );
    player.dispose();
  } finally {
    globalThis.AudioContext = origAC;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.performance = origPerf;
  }
});

test('AudioPlayer Worklet mode bounds chunk transfer on long audio (5 min) for instant startup & seamless chaining', async () => {
  const origAC = globalThis.AudioContext;
  const origAWN = globalThis.AudioWorkletNode;
  const origBlob = globalThis.Blob;
  const origURL = globalThis.URL;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  const startPayloads = [];
  const rafQueue = new Map();
  let nextRafId = 1;
  let activeCtx = null;

  globalThis.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    rafQueue.delete(id);
  };
  globalThis.Blob = class FakeBlob {
    constructor(parts) {
      this.parts = parts;
    }
  };
  globalThis.URL = {
    ...origURL,
    createObjectURL: () => 'blob:mock-wsola-chunk',
    revokeObjectURL: () => {}
  };
  globalThis.AudioWorkletNode = class MockAudioWorkletNode {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (msg) => {
          if (msg && msg.type === 'start') startPayloads.push(msg);
        }
      };
    }
    connect() {}
    disconnect() {}
  };
  globalThis.AudioContext = class MockLongWorkletAudioContext {
    constructor() {
      this.state = 'running';
      this.sampleRate = 16000;
      this.currentTime = 0;
      this.baseLatency = 0;
      this.outputLatency = 0;
      this.destination = {};
      this.audioWorklet = {
        addModule: async () => {}
      };
      activeCtx = this;
    }
    addEventListener() {}
    removeEventListener() {}
    createGain() {
      return { gain: { value: 1 }, connect() {}, disconnect() {} };
    }
  };

  const stepAudio = (deltaSec) => {
    activeCtx.currentTime += deltaSec;
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(activeCtx.currentTime * 1000);
  };

  try {
    const playingChanges = [];
    const player = new AudioPlayer({
      onTimeUpdate() {},
      onPlayingChange: (p) => playingChanges.push(p)
    });

    // 1. 300s (5-minute) buffer at mismatched 8kHz -> 16kHz ctx (requires resampling)
    const buf8k = createFakeAudioBuffer(1, 300 * 8000, 8000);
    player.setBuffer(buf8k, 0);
    player.setRate(1.5);
    player.setLoop(false);

    player.start(0.0, 300.0, 0.0);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(startPayloads.length, 1);
    const maxResampledFrames = (MAX_WORKLET_RESAMPLE_CHUNK_SEC + 1) * 16000;
    assert.ok(
      startPayloads[0].channels[0].length <= maxResampledFrames,
      `expected resampled chunk <= ${maxResampledFrames} frames, got ${startPayloads[0].channels[0].length}`
    );

    // Advance past chunk #1 (20s media / 1.5x = 13.33s audio) -> seamlessly chains chunk #2 without playing flicker
    stepAudio(14.0);
    assert.equal(startPayloads.length, 2, 'should seamlessly chain chunk #2');
    assert.ok(startPayloads[1].sliceOriginSec >= MAX_WORKLET_RESAMPLE_CHUNK_SEC - 1);
    assert.deepEqual(playingChanges, [true]);

    // 2. 300s buffer at native 16kHz -> bounded by MAX_WORKLET_CHUNK_SEC (60s)
    startPayloads.length = 0;
    const buf16k = createFakeAudioBuffer(1, 300 * 16000, 16000);
    player.setBuffer(buf16k, 0);
    player.setRate(1.25);
    player.start(0.0, 300.0, 0.0);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(startPayloads.length, 1);
    assert.ok(
      startPayloads[0].channels[0].length <= (MAX_WORKLET_CHUNK_SEC + 1) * 16000,
      `expected native SR chunk <= ${MAX_WORKLET_CHUNK_SEC + 1}s, got ${startPayloads[0].channels[0].length / 16000}s`
    );

    player.dispose();
  } finally {
    globalThis.AudioContext = origAC;
    globalThis.AudioWorkletNode = origAWN;
    globalThis.Blob = origBlob;
    globalThis.URL = origURL;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});
