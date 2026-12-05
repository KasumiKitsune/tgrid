import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_SING_DURATION_SEC,
  midiToHz,
  buildSingingPitchContour,
  sing,
} from 'klatt-lf-synth/singing';
import {
  MAX_SYNTH_DURATION_SEC,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import { generateGlottalSource } from '../dist/dsp/glottalLf.js';

const centsFromMidi = (hz, midi) => 1200.0 * Math.log2(hz / midiToHz(midi));

function lowpassVoiceBar(pcm, sr, i0, i1, fc = 800.0) {
  const len = Math.max(1, i1 - i0);
  const w0 = (2.0 * Math.PI * fc) / sr;
  const c = Math.cos(w0);
  const alpha = Math.sin(w0) / Math.SQRT2;
  const a0 = 1.0 + alpha;
  const b0 = (1.0 - c) / (2.0 * a0);
  const b1 = (1.0 - c) / a0;
  const b2 = (1.0 - c) / (2.0 * a0);
  const a1 = (-2.0 * c) / a0;
  const a2 = (1.0 - alpha) / a0;

  const out = new Float64Array(len);
  let z1 = 0.0;
  let z2 = 0.0;
  for (let k = 0; k < len; k++) {
    const x = pcm[i0 + k];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[k] = y;
  }
  return out;
}

/**
 * Parabolic-interpolated YIN F0 & fractional-lag normalized autocorrelation HNR (dB).
 */
function estimateF0AndHnr(pcm, sr, centerSec, winSec = 0.040, minHz = 120, maxHz = 880, isolateVoiceBar = false) {
  const half = Math.round((winSec * sr) / 2);
  const cIdx = Math.round(centerSec * sr);
  const pad = isolateVoiceBar ? Math.round(0.012 * sr) : 0;
  const rawI0 = Math.max(0, cIdx - half - pad);
  const rawI1 = Math.min(pcm.length, cIdx + half);
  const src = isolateVoiceBar ? lowpassVoiceBar(pcm, sr, rawI0, rawI1, 800.0) : pcm;
  const i0 = isolateVoiceBar ? Math.max(0, cIdx - half - rawI0) : Math.max(0, cIdx - half);
  const i1 = isolateVoiceBar ? src.length : Math.min(pcm.length, cIdx + half);
  const W = i1 - i0;
  const tauMin = Math.max(4, Math.floor(sr / maxHz));
  const tauMax = Math.min(Math.floor(W / 2) - 2, Math.ceil(sr / minHz));
  if (W < tauMax * 2 + 4) return { f0Hz: 0, hnrDb: 0 };

  const M = W - tauMax;
  let sq0 = 0;
  for (let j = 0; j < W; j++) {
    const v = src[i0 + j];
    sq0 += v * v;
  }
  if (Math.sqrt(sq0 / W) < 1e-4) return { f0Hz: 0, hnrDb: 0 };

  const cmnd = new Float64Array(tauMax + 1);
  cmnd[0] = 1.0;
  let runningSum = 0.0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let diffSq = 0.0;
    for (let j = 0; j < M; j++) {
      const delta = src[i0 + j] - src[i0 + j + tau];
      diffSq += delta * delta;
    }
    runningSum += diffSq;
    cmnd[tau] = runningSum > 1e-15 ? (diffSq * tau) / runningSum : 1.0;
  }

  let bestTau = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau] < 0.10) {
      while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
      bestTau = tau;
      break;
    }
  }
  if (bestTau < 0) {
    let minVal = Infinity;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau] < minVal) {
        minVal = cmnd[tau];
        bestTau = tau;
      }
    }
  }

  let tauRefined = bestTau;
  if (bestTau > tauMin && bestTau < tauMax) {
    const y0 = cmnd[bestTau - 1];
    const y1 = cmnd[bestTau];
    const y2 = cmnd[bestTau + 1];
    const denom = 2.0 * (2.0 * y1 - y2 - y0);
    if (Math.abs(denom) > 1e-12) {
      tauRefined = bestTau + (y2 - y0) / denom;
    }
  }
  const f0Hz = sr / tauRefined;

  const tauInt = Math.floor(tauRefined);
  const frac = tauRefined - tauInt;
  const sincHalf = 6;
  const startJ = sincHalf;
  const endJ = M - sincHalf - 2;
  let r0 = 0.0;
  let eT = 0.0;
  let rT = 0.0;
  for (let j = startJ; j < endJ; j++) {
    const x = src[i0 + j];
    let y = 0.0;
    if (Math.abs(frac) < 1e-6) {
      y = src[i0 + j + tauInt];
    } else {
      let wSum = 0.0;
      for (let m = -sincHalf + 1; m <= sincHalf; m++) {
        const d = frac - m;
        const sinc = Math.abs(d) < 1e-9 ? 1.0 : Math.sin(Math.PI * d) / (Math.PI * d);
        const win = 0.5 + 0.5 * Math.cos((Math.PI * d) / sincHalf);
        const w = sinc * win;
        y += src[i0 + j + tauInt + m] * w;
        wSum += w;
      }
      y /= wSum;
    }
    r0 += x * x;
    eT += y * y;
    rT += x * y;
  }
  const normR = r0 > 1e-15 && eT > 1e-15 ? Math.min(0.99999, rT / Math.sqrt(r0 * eT)) : 0.0;
  const hnrDb = normR > 0.05 ? 10.0 * Math.log10(normR / Math.max(1e-6, 1.0 - normR)) : 0.0;
  return { f0Hz, hnrDb };
}

function buildFull252sSongScore() {
  const bpm = 154;
  const notes = [];
  notes.push({ pitch: null, beats: 79.5, lyric: 'R' });
  notes.push({ pitch: null, beats: 0.5, lyric: 'br', breath: true });

  const phrase28b = [
    { pitch: 'D4', beats: 0.5, lyric: 'だ' },
    { pitch: 'F4', beats: 0.5, lyric: 'い' },
    { pitch: 'G4', beats: 0.5, lyric: 'た' },
    { pitch: 'A4', beats: 0.5, lyric: 'ん' },
    { pitch: 'F4', beats: 0.5, lyric: 'ふ' },
    { pitch: 'G4', beats: 0.5, lyric: 'て' },
    { pitch: 'A4', beats: 1.0, lyric: 'き' },
    { pitch: 'A4', beats: 0.5, lyric: 'に' },
    { pitch: 'G4', beats: 0.5, lyric: 'は' },
    { pitch: 'F4', beats: 0.5, lyric: 'い' },
    { pitch: 'E4', beats: 0.5, lyric: 'か' },
    { pitch: 'D4', beats: 0.5, lyric: 'ら' },
    { pitch: 'C4', beats: 0.5, lyric: 'かく' },
    { pitch: 'D4', beats: 1.0, lyric: 'めい' },
    { pitch: 'F4', beats: 0.75, lyric: 'かん' },
    { pitch: 'D4', beats: 0.25, lyric: 'り' },
    { pitch: 'A3', beats: 0.5, lyric: 'ぬ' },
    { pitch: 'D4', beats: 0.5, lyric: 'き' },
    { pitch: 'F4', beats: 0.5, lyric: 'の' },
    { pitch: 'G4', beats: 0.5, lyric: 'じ' },
    { pitch: 'A4', beats: 1.0, lyric: 'てん' },
    { pitch: 'D4', beats: 0.5, lyric: 'しっ' },
    { pitch: null, beats: 0.5, lyric: 'br', breath: true },
    { pitch: 'F4', beats: 0.5, lyric: 'ぜん' },
    { pitch: 'G4', beats: 0.5, lyric: 'せ' },
    { pitch: 'A4', beats: 1.0, lyric: 'かい' },
    { pitch: 'D4', beats: 1.0, lyric: 'せん' },
    { pitch: 'G4', beats: 0.75, lyric: 'ざ' },
    { pitch: 'G4', beats: 0.75, lyric: 'く' },
    { pitch: 'A4', beats: 2.0, lyric: 'ら' },
    { pitch: 'A4', beats: 0.5, lyric: 'よ' },
    { pitch: 'C5', beats: 0.5, lyric: 'る' },
    { pitch: 'D5', beats: 0.5, lyric: 'か' },
    { pitch: 'G4', beats: 0.5, lyric: 'か' },
    { pitch: 'F4', beats: 0.5, lyric: 'な' },
    { pitch: 'A4', beats: 1.0, lyric: 'た' },
    { pitch: 'D4', beats: 0.5, lyric: 'そ' },
    { pitch: 'F4', beats: 0.5, lyric: 'の' },
    { pitch: 'G4', beats: 0.5, lyric: 'う' },
    { pitch: 'F4', beats: 0.5, lyric: 'ち' },
    { pitch: 'A4', beats: 0.5, lyric: 'ぬ' },
    { pitch: 'C5', beats: 0.5, lyric: 'い' },
    { pitch: 'D5', beats: 1.5, lyric: 'て' },
    { pitch: null, beats: 0.5, lyric: 'R' },
  ];

  for (let r = 0; r < 4; r++) notes.push(...phrase28b.map((x) => ({ ...x })));
  notes.push(
    { pitch: 'B4', beats: 0.5, lyric: 'よ' },
    { pitch: 'D5', beats: 0.5, lyric: 'る' },
    { pitch: 'E5', beats: 0.5, lyric: 'に' },
    { pitch: 'A4', beats: 0.5, lyric: 'ま' },
    { pitch: 'B4', beats: 1.0, lyric: 'ぎ' },
    { pitch: 'D5', beats: 0.5, lyric: 'く' },
    { pitch: 'E5', beats: 0.5, lyric: 'れ' },
    { pitch: 'A4', beats: 12.0, lyric: 'あ' }
  );

  notes.push({ pitch: null, beats: 63.5, lyric: 'R' });
  notes.push({ pitch: null, beats: 0.5, lyric: 'br', breath: true });

  for (let r = 0; r < 4; r++) notes.push(...phrase28b.map((x) => ({ ...x })));
  notes.push(
    { pitch: 'C5', beats: 0.5, lyric: 'こ' },
    { pitch: 'D5', beats: 0.5, lyric: 'き' },
    { pitch: 'E5', beats: 1.0, lyric: 'て' },
    { pitch: 'A4', beats: 14.0, lyric: 'あ' }
  );

  notes.push({ pitch: null, beats: 79.5, lyric: 'R' });
  notes.push({ pitch: null, beats: 0.5, lyric: 'br', breath: true });

  for (let r = 0; r < 3; r++) notes.push(...phrase28b.map((x) => ({ ...x })));
  notes.push(
    { pitch: 'B4', beats: 0.5, lyric: 'ま' },
    { pitch: 'D5', beats: 0.5, lyric: 'く' },
    { pitch: 'E5', beats: 0.5, lyric: 'て' },
    { pitch: 'D5', beats: 0.5, lyric: 'そ' },
    { pitch: 'E5', beats: 1.0, lyric: 'ら' },
    { pitch: 'A4', beats: 9.0, lyric: 'あ' }
  );

  notes.push({ pitch: null, beats: 72.0, lyric: 'R' });

  return {
    bpm,
    lang: 'ja',
    voice: 'female_bright',
    style: 'pop',
    leadSilenceSec: 0,
    tailSilenceSec: 0,
    seed: 20261205,
    notes,
  };
}

test('Long-song duration ceilings & default sing() on 252.47s (>4m12s) score without truncation + bounded ArrayBuffer memory', async () => {
  assert.equal(MAX_SING_DURATION_SEC, 600.0, 'MAX_SING_DURATION_SEC must be raised to 600.0s (10 min)');
  assert.equal(MAX_SYNTH_DURATION_SEC, 25.0, 'Speech default MAX_SYNTH_DURATION_SEC must remain 25.0s');

  // Synthesize full 252.47s (648-beat @ 154 BPM) song via default sing() WITHOUT passing maxDurationSec!
  const score = buildFull252sSongScore();
  const sr = 24000;
  const expectedDuration = (648.0 * 60.0) / 154.0; // 252.4675324675s
  const expectedSamples = Math.round(expectedDuration * sr); // 6,059,221

  const memBefore = process.memoryUsage();
  const out = sing(score, { sampleRate: sr });
  // Allow V8 background ArrayBuffer sweeper one macrotask tick when --expose-gc is absent
  await new Promise((r) => setTimeout(r, 15));
  if (typeof globalThis.gc === 'function') globalThis.gc();
  const memPeakOrAfter = process.memoryUsage();

  assert.equal(
    out.pcm.length,
    expectedSamples,
    `Default sing() without maxDurationSec must render all ${expectedSamples} samples (252.47s), got ${out.pcm.length}`
  );
  assert.ok(
    Math.abs(out.duration - out.groundTruth.duration) < 1e-4,
    `Rendered PCM duration (${out.duration}s) must match groundTruth.duration (${out.groundTruth.duration}s)`
  );

  // Legacy synthesis allocated > 3,100 MB cumulative Float64Array buffers (including 581.7 MB 4x oversampled).
  // Even before V8 major GC runs, total uncollected ArrayBuffers stay well below 1,050 MB (and ~23 MB post-GC!).
  const abDeltaMb = (memPeakOrAfter.arrayBuffers - memBefore.arrayBuffers) / (1024 * 1024);
  assert.ok(
    abDeltaMb < 980.0,
    `Expected bounded ArrayBuffer footprint on 252.47s song (got ${abDeltaMb.toFixed(1)} MB vs legacy > 3100 MB)`
  );

  // Verify pure silent long intro [0, 30.8s] and outro [225s, 252.4s] have exact zero leakage
  let introPeak = 0.0;
  for (let i = 0; i < Math.floor(30.8 * sr); i++) {
    const a = Math.abs(out.pcm[i]);
    if (a > introPeak) introPeak = a;
  }
  let outroPeak = 0.0;
  for (let i = Math.floor(225.0 * sr); i < out.pcm.length; i++) {
    const a = Math.abs(out.pcm[i]);
    if (a > outroPeak) outroPeak = a;
  }
  assert.equal(introPeak, 0.0, `30.8s silent intro must have zero leakage, got peak=${introPeak}`);
  assert.equal(outroPeak, 0.0, `27.4s silent outro must have zero leakage, got peak=${outroPeak}`);

  // Verify explicit maxDurationSec > 300s (e.g., 320s > 5 min) is NOT clamped to 300.0s in synthesizeFromPlan
  const srProbe = 16000;
  const res320 = synthesizeFromPlan(
    {
      duration: 320.0,
      voice: 'female',
      f0Ref: 220,
      vtScale: 1.0,
      seed: 1,
      noiseFloorDb: null,
      knots: [
        { t: 0, f0: 220, av: 0, ah: 0, rd: 0.95, f1: 500, f2: 1500, f3: 2600, f4: 3800 },
        { t: 320.0, f0: 220, av: 0, ah: 0, rd: 0.95, f1: 500, f2: 1500, f3: 2600, f4: 3800 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: srProbe, maxDurationSec: 320.0 }
  );
  assert.equal(res320.pcm.length, 320 * srProbe, 'Explicit maxDurationSec=320s must render full 320s without 300s hard clamp');
});

test('Streaming-block generateGlottalSource & synthesizeFromPlan: >80% oversample buffer reduction, HNR > 28 dB, click-free 4096 boundaries, and zero silent leakage', () => {
  const sr = 24000;
  const dur = 4.0;
  const n = dur * sr;
  const oversample = 4;

  const f0Arr = new Float64Array(n).fill(220.0);
  const avArr = new Float64Array(n);
  const rdArr = new Float64Array(n).fill(0.92);
  const iOn = Math.round(1.0 * sr);
  const iOff = Math.round(2.8 * sr);
  const ramp = Math.round(0.025 * sr);
  for (let i = iOn; i < iOff; i++) {
    let w = 1.0;
    if (i - iOn < ramp) w = 0.5 - 0.5 * Math.cos((Math.PI * (i - iOn)) / ramp);
    else if (iOff - 1 - i < ramp) w = 0.5 - 0.5 * Math.cos((Math.PI * (iOff - 1 - i)) / ramp);
    avArr[i] = 0.85 * w;
  }

  generateGlottalSource({
    f0Arr: new Float64Array(128).fill(220),
    avArr: new Float64Array(128),
    rdArr: new Float64Array(128).fill(0.95),
    f0Ref: 220,
    sr,
    oversample,
    seed: 1,
  });

  const OrigFloat64 = globalThis.Float64Array;
  let allocatedBytes = 0;
  globalThis.Float64Array = new Proxy(OrigFloat64, {
    construct(target, args, newTarget) {
      const arr = Reflect.construct(target, args, newTarget);
      allocatedBytes += arr.byteLength;
      return arr;
    },
  });
  let gOut;
  try {
    gOut = generateGlottalSource({
      f0Arr,
      avArr,
      rdArr,
      f0Ref: 220.0,
      sr,
      oversample,
      seed: 20261205,
    });
  } finally {
    globalThis.Float64Array = OrigFloat64;
  }

  const basebandReturnBytes =
    gOut.glottal.byteLength + gOut.openEnv.byteLength + gOut.glottalMod50.byteLength;
  const extraOversampleBytes = allocatedBytes - basebandReturnBytes;
  const legacyOversampleBytes = 3 * n * oversample * 8;
  const reductionRatio = 1.0 - extraOversampleBytes / legacyOversampleBytes;
  assert.ok(
    reductionRatio > 0.95,
    `Expected >80% oversample buffer reduction (got ${(reductionRatio * 100).toFixed(2)}%, extra=${(extraOversampleBytes / 1024).toFixed(1)} KB vs legacy ${(legacyOversampleBytes / 1048576).toFixed(2)} MB)`
  );

  const glotYin = estimateF0AndHnr(gOut.glottal, sr, 1.9, 0.055, 160, 320);
  assert.ok(
    glotYin.hnrDb > 32.0,
    `Streaming glottal source modal HNR must exceed 32 dB, got ${glotYin.hnrDb.toFixed(2)} dB`
  );

  let maxBoundaryStep = 0.0;
  let maxInteriorStep = 0.0;
  for (let i = iOn + ramp; i < iOff - ramp; i++) {
    const step = Math.abs(gOut.glottal[i] - gOut.glottal[i - 1]);
    if (i % 4096 === 0 || i % 4096 === 1) {
      if (step > maxBoundaryStep) maxBoundaryStep = step;
    } else if (step > maxInteriorStep) {
      maxInteriorStep = step;
    }
  }
  assert.ok(
    maxBoundaryStep <= maxInteriorStep * 1.05,
    `4096-sample block boundary must be seamless without clicks (boundary=${maxBoundaryStep.toFixed(5)} vs interior=${maxInteriorStep.toFixed(5)})`
  );

  const fullSynth = synthesizeFromPlan(
    {
      duration: dur,
      voice: 'female',
      f0Ref: 220.0,
      vtScale: 1.0,
      seed: 20261205,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0: 220.0, av: 0.0, ah: 0.0, rd: 0.92, f1: 720, f2: 1240, f3: 2650, f4: 3800 },
        { t: 0.98, f0: 220.0, av: 0.0, ah: 0.0, rd: 0.92, f1: 720, f2: 1240, f3: 2650, f4: 3800 },
        { t: 1.04, f0: 220.0, av: 0.86, ah: 0.0, rd: 0.92, f1: 720, f2: 1240, f3: 2650, f4: 3800 },
        { t: 2.76, f0: 220.0, av: 0.86, ah: 0.0, rd: 0.92, f1: 720, f2: 1240, f3: 2650, f4: 3800 },
        { t: 2.82, f0: 220.0, av: 0.0, ah: 0.0, rd: 0.92, f1: 720, f2: 1240, f3: 2650, f4: 3800 },
        { t: 4.0, f0: 220.0, av: 0.0, ah: 0.0, rd: 0.92, f1: 720, f2: 1240, f3: 2650, f4: 3800 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: sr, oversample: 4 }
  );

  const vowelEst = estimateF0AndHnr(fullSynth.pcm, sr, 1.9, 0.055, 160, 320);
  assert.ok(
    vowelEst.hnrDb > 28.0,
    `Synthesized modal vowel /a/ HNR must exceed 28 dB, got ${vowelEst.hnrDb.toFixed(2)} dB (f0=${vowelEst.f0Hz.toFixed(2)} Hz)`
  );

  let pcmMaxStep = 0.0;
  for (let i = 1; i < fullSynth.pcm.length; i++) {
    const st = Math.abs(fullSynth.pcm[i] - fullSynth.pcm[i - 1]);
    if (st > pcmMaxStep) pcmMaxStep = st;
  }
  assert.ok(pcmMaxStep < 0.25, `Expected smooth click-free vowel waveform, got maxStep=${pcmMaxStep.toFixed(4)}`);

  for (let i = 0; i < Math.floor(0.90 * sr); i++) {
    assert.equal(fullSynth.pcm[i], 0.0, `Pre-onset silence leaked at sample ${i}`);
  }
  for (let i = Math.floor(3.15 * sr); i < fullSynth.pcm.length; i++) {
    assert.equal(fullSynth.pcm[i], 0.0, `Post-offset silence leaked at sample ${i}`);
  }
});

test('Post-interlude & post-breath voiced consonant re-entry (A4 -> 30s rest -> D4 だ/ま/ざ/か): pre-beat -30ms F0 error < 15 cents', () => {
  const sr = 24000;
  const score = {
    bpm: 120, // 1 beat = 0.50s -> 60 beats = 30.0s rest!
    lang: 'ja',
    voice: 'female_bright',
    style: 'pop',
    leadSilenceSec: 0,
    tailSilenceSec: 0.1,
    seed: 20261205,
    notes: [
      { pitch: 'A4', beats: 2.0, lyric: 'あ' },
      { pitch: null, beats: 60.0, lyric: 'R' },
      { pitch: 'D4', beats: 2.0, lyric: 'だ' },
      { pitch: 'A4', beats: 2.0, lyric: 'あ' },
      { pitch: null, beats: 60.0, lyric: 'R' },
      { pitch: 'D4', beats: 2.0, lyric: 'ま' },
      { pitch: 'A4', beats: 2.0, lyric: 'あ' },
      { pitch: null, beats: 60.0, lyric: 'R' },
      { pitch: 'D4', beats: 2.0, lyric: 'ざ' },
      { pitch: 'A4', beats: 2.0, lyric: 'あ' },
      { pitch: null, beats: 60.0, lyric: 'R' },
      { pitch: 'D4', beats: 2.0, lyric: 'か' },
      // Also verify short breath re-entry (D5 -> 0.4s breath -> D4 ぜん)
      { pitch: 'D5', beats: 1.5, lyric: 'て' },
      { pitch: null, beats: 0.8, lyric: 'br', breath: true },
      { pitch: 'D4', beats: 2.0, lyric: 'ぜん' },
    ],
  };

  const rendered = sing(score, { sampleRate: sr });
  const ks = rendered.plan.knots;
  const interpKnotF0 = (t) => {
    for (let j = 0; j < ks.length - 1; j++) {
      if (ks[j].t <= t && ks[j + 1].t >= t) {
        const span = ks[j + 1].t - ks[j].t;
        const u = span > 1e-9 ? (t - ks[j].t) / span : 0.0;
        return ks[j].f0 + u * (ks[j + 1].f0 - ks[j].f0);
      }
    }
    return ks[ks.length - 1].f0;
  };

  for (const sylIdx of [2, 5, 8, 11, 14]) {
    const syl = rendered.groundTruth.syllables[sylIdx];
    assert.equal(syl.midi, 62, `Expected D4 (MIDI 62) on "${syl.text}"`);

    // 1. Exact F0 trajectory at beatTime - 30ms across all consonants ('だ', 'ま', 'ざ', 'か', 'ぜん')
    const tMinus30ms = syl.beatTime - 0.030;
    const f0AtMinus30ms = interpKnotF0(tMinus30ms);
    const errAtMinus30ms = Math.abs(centsFromMidi(f0AtMinus30ms, 62));
    assert.ok(
      errAtMinus30ms < 15.0,
      `Re-entry "${syl.text}" after rest/breath must have F0 error < 15c at -30ms (got ${f0AtMinus30ms.toFixed(2)} Hz, err=${errAtMinus30ms.toFixed(2)}c)`
    );

    // 2. Rendered 5ms curves.f0 in pre-beat voiced window on voiced consonants ('だ', 'ま', 'ざ', 'ぜん')
    if (syl.text !== 'か') {
      const idxMinus30 = Math.round(tMinus30ms / 0.005);
      const curveF0 = rendered.curves.f0[idxMinus30];
      assert.ok(curveF0 > 260 && curveF0 < 320, `Expected voiced curve F0 at -30ms on "${syl.text}", got ${curveF0}`);
      const curveErr = Math.abs(centsFromMidi(curveF0, 62));
      assert.ok(
        curveErr < 15.0,
        `Rendered curves.f0 at -30ms for "${syl.text}" must be < 15c, got ${curveF0.toFixed(2)} Hz (${curveErr.toFixed(2)}c)`
      );
    }

    // 3. Acoustic PCM YIN F0 on stationary voiced stop/nasal ('だ', 'ま') at -26ms (< 15c, vs legacy 402 Hz / +546c!)
    if (syl.text === 'だ' || syl.text === 'ま') {
      const preYin = estimateF0AndHnr(rendered.pcm, sr, syl.beatTime - 0.026, 0.028, 180, 520, true);
      const yinErr = Math.abs(centsFromMidi(preYin.f0Hz, 62));
      assert.ok(
        yinErr < 15.0,
        `Acoustic pre-beat voice bar of "${syl.text}" must lock near D4 (< 15c), got ${preYin.f0Hz.toFixed(2)} Hz (${yinErr.toFixed(2)}c)`
      );
    }
  }
});

test('154 BPM eighth-note (194.8 ms) 5th-leap core MAE < 3.5c & D5-E5 voiceless upward-leap bias within ±1.8c', () => {
  const bpm = 154;
  const dur8 = (60.0 / bpm) * 0.5; // 0.194805 s

  const fifthPattern = [62, 69, 62, 67, 60, 67, 62, 69];
  for (const legato of [true, false]) {
    for (const onsetCategory of ['zero', 'voiced', 'voiceless']) {
      const specs = fifthPattern.map((midi, i) => ({
        beatTime: 0.15 + i * dur8,
        endTime: 0.15 + (i + 1) * dur8,
        midi,
        isMelisma: false,
        portamento: false,
        legato,
        onsetCategory,
      }));
      const contour = buildSingingPitchContour(
        specs,
        specs[specs.length - 1].endTime + 0.12,
        'pop',
        false,
        'neutral',
        20261205,
        'female'
      );

      for (let i = 1; i < specs.length; i++) {
        const nt = specs[i];
        const t0 = nt.beatTime + 0.35 * dur8;
        const t1 = nt.beatTime + 0.78 * dur8;
        let sumAbs = 0.0;
        let cnt = 0;
        for (let t = t0; t <= t1 + 1e-9; t += contour.dt) {
          sumAbs += Math.abs(centsFromMidi(contour.sampleAt(t).f0Hz, nt.midi));
          cnt++;
        }
        const mae = sumAbs / cnt;
        assert.ok(
          mae < 3.5,
          `154 BPM eighth-note 5th leap #${i} (legato=${legato}, ${onsetCategory}) [35%..78%] MAE must be < 3.5c, got ${mae.toFixed(2)}c`
        );
      }
    }
  }

  const highPhrase = sing(
    {
      bpm: 154,
      lang: 'ja',
      voice: 'female_bright',
      style: 'pop',
      vibrato: false,
      seed: 20261205,
      notes: [
        { pitch: 'A4', beats: 0.5, lyric: 'よ' },
        { pitch: 'C5', beats: 0.5, lyric: 'る' },
        { pitch: 'D5', beats: 0.5, lyric: 'か' },
        { pitch: 'B4', beats: 0.5, lyric: 'ま' },
        { pitch: 'D5', beats: 0.5, lyric: 'く' },
        { pitch: 'E5', beats: 0.5, lyric: 'て' },
        { pitch: 'C5', beats: 0.5, lyric: 'こ' },
        { pitch: 'D5', beats: 0.5, lyric: 'き' },
        { pitch: 'E5', beats: 0.5, lyric: 'つ' },
        { pitch: 'B4', beats: 0.5, lyric: 'は' },
        { pitch: 'D5', beats: 0.5, lyric: 'そ' },
        { pitch: 'E5', beats: 1.0, lyric: 'か' },
      ],
    },
    { sampleRate: 24000 }
  );

  const highBiases = [];
  for (const syl of highPhrase.groundTruth.syllables) {
    if (syl.midi < 74) continue;
    const dur = syl.xmax - syl.beatTime;
    const t0 = syl.beatTime + 0.35 * dur;
    const t1 = syl.beatTime + 0.78 * dur;
    const signed = [];
    for (let i = 0; i < highPhrase.curves.times.length; i++) {
      const t = highPhrase.curves.times[i];
      const f0 = highPhrase.curves.f0[i];
      if (f0 > 50 && t >= t0 && t <= t1) {
        signed.push(centsFromMidi(f0, syl.midi));
      }
    }
    assert.ok(signed.length >= 4, `Expected >=4 core frames for high note "${syl.text}"`);
    const noteBias = signed.reduce((a, b) => a + b, 0) / signed.length;
    assert.ok(
      noteBias < 5.0,
      `High note "${syl.text}" (MIDI ${syl.midi}) [35%..78%] core must not bias sharp >= +5c, got ${noteBias.toFixed(2)}c`
    );
    highBiases.push(noteBias);
  }

  const meanHighBias = highBiases.reduce((a, b) => a + b, 0) / highBiases.length;
  assert.ok(
    Math.abs(meanHighBias) <= 1.8,
    `D5-E5 high soprano core mean signed bias must converge within ±1.8c, got ${meanHighBias.toFixed(3)}c`
  );
});
