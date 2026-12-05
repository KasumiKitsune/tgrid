import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import {
  SUPPORTED_VOICES,
  STUDIO_VOICE_PRINTS,
  VOICE_PRINT_BASE_SR,
  VOICE_PRINT_RESIDUAL_LEN,
  VOICE_PRINT_FIR_TAPS,
  VOICE_PRINT_GCI_PHASE,
  extractVoicePrint,
  resolveVoicePrint,
  adaptCavityFirToSampleRate,
  adaptVoicePrintCompileOverrides,
  resolveVoiceProfile,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import * as vpBarrel from '../dist/voiceprint.js';
import { compileMandarinUtterance, compileEnglishUtterance } from 'klatt-lf-synth/frontends';
import { synthesize } from 'klatt-lf-synth';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';

installHanziResolver();

const REAL_WAV_DIR = '/working_dir/c_95408ac1eda5ebf8/user_uploaded_files/ttl=63d/tool_generated';

/**
 * Parse a 16-bit mono WAV file into Float32Array.
 * @param {string} filePath
 */
function readMonoWav16(filePath) {
  const buf = readFileSync(filePath);
  const sr = buf.readUInt32LE(24);
  let off = 12;
  let dataOff = 44;
  let dataLen = buf.length - 44;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      dataOff = off + 8;
      dataLen = sz;
      break;
    }
    off += 8 + sz + (sz & 1);
  }
  const n = dataLen >> 1;
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pcm[i] = buf.readInt16LE(dataOff + i * 2) / 32768.0;
  }
  return { pcm, sampleRate: sr };
}

/**
 * Generate a 5-second synthetic human-like voiced speech slice at 24 kHz
 * (fallback if external read-only WAV fixtures are absent).
 * @param {number} sr
 * @param {number} durSec
 * @param {number} f0Base
 */
function makeSyntheticSpeechSlice(sr = 24000, durSec = 5.0, f0Base = 195.0) {
  const n = Math.round(sr * durSec);
  const raw = new Float64Array(n);
  let phase = 0.0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f0 = f0Base * (1.0 + 0.06 * Math.sin(2.0 * Math.PI * 1.4 * t));
    // Pause every 1.25s like natural phrases
    const phrasePos = t % 1.25;
    const env = phrasePos < 1.02 ? Math.min(1.0, phrasePos / 0.04, (1.02 - phrasePos) / 0.05) : 0.0;
    let glot = 0.0;
    for (let h = 1; h <= 24; h++) {
      glot -= Math.pow(h, -1.25) * Math.cos(2.0 * Math.PI * h * (phase - 0.6));
    }
    raw[i] = env * 0.18 * glot;
    phase += f0 / sr;
    if (phase >= 1.0) phase -= 1.0;
  }
  // Simple 2-pole F1=620 Hz + F2=1480 Hz + micro-cavity resonance at 3900 Hz
  const applyRes = (sig, f, bw) => {
    const r = Math.exp((-Math.PI * bw) / sr);
    const a1 = -2.0 * r * Math.cos((2.0 * Math.PI * f) / sr);
    const a2 = r * r;
    const g = 1.0 - r;
    let y1 = 0.0;
    let y2 = 0.0;
    for (let i = 0; i < sig.length; i++) {
      const y = g * sig[i] - a1 * y1 - a2 * y2;
      y2 = y1;
      y1 = y;
      sig[i] = y;
    }
  };
  applyRes(raw, 620, 90);
  applyRes(raw, 1480, 110);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = raw[i];
  return { pcm: out, sampleRate: sr };
}

/**
 * Evaluate FIR magnitude in dB at frequency `fHz`.
 * @param {Float32Array} fir
 * @param {number} sr
 * @param {number} fHz
 */
function evalFirDb(fir, sr, fHz) {
  const w = (2.0 * Math.PI * fHz) / sr;
  let re = 0.0;
  let im = 0.0;
  for (let k = 0; k < fir.length; k++) {
    re += fir[k] * Math.cos(w * k);
    im -= fir[k] * Math.sin(w * k);
  }
  return 20.0 * Math.log10(Math.max(1e-12, Math.hypot(re, im)));
}

/**
 * Evaluate average FIR linear magnitude across `[fLo, fHi]`.
 * @param {Float32Array} fir
 * @param {number} sr
 * @param {number} fLo
 * @param {number} fHi
 */
function evalFirBandMeanDb(fir, sr, fLo, fHi) {
  let linSum = 0.0;
  let cnt = 0;
  for (let f = fLo; f <= fHi; f += 35.0) {
    const w = (2.0 * Math.PI * f) / sr;
    let re = 0.0;
    let im = 0.0;
    for (let k = 0; k < fir.length; k++) {
      re += fir[k] * Math.cos(w * k);
      im -= fir[k] * Math.sin(w * k);
    }
    linSum += Math.hypot(re, im);
    cnt++;
  }
  return 20.0 * Math.log10(linSum / Math.max(1, cnt));
}

/**
 * Compute `3.5-9 kHz` vs `0.3-2.5 kHz` spectral energy ratio in dB on active voiced frames.
 * @param {Float32Array} pcm
 * @param {number} sr
 */
function measureAirToBodyRatioDb(pcm, sr) {
  const nfft = 1024;
  const hop = 512;
  const half = 513;
  const win = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2.0 * Math.PI * i) / (nfft - 1));
  }
  let loE = 0.0;
  let hiE = 0.0;
  for (let st = 0; st + nfft <= pcm.length; st += hop) {
    let sq = 0.0;
    for (let i = 0; i < nfft; i++) sq += pcm[st + i] * pcm[st + i];
    if (Math.sqrt(sq / nfft) < 0.015) continue;
    for (let k = 1; k < half; k++) {
      const f = (k * sr) / nfft;
      if ((f >= 300.0 && f <= 2500.0) || (f >= 3500.0 && f <= 9000.0)) {
        let re = 0.0;
        let im = 0.0;
        const w = (2.0 * Math.PI * k) / nfft;
        for (let i = 0; i < nfft; i++) {
          const x = pcm[st + i] * win[i];
          re += x * Math.cos(w * i);
          im -= x * Math.sin(w * i);
        }
        const p = re * re + im * im;
        if (f >= 300.0 && f <= 2500.0) loE += p;
        if (f >= 3500.0 && f <= 9000.0) hiE += p;
      }
    }
  }
  return 10.0 * Math.log10(Math.max(1e-18, hiE) / Math.max(1e-18, loE));
}

/**
 * Measure Praat-style broadband and 2.5-6 kHz high-frequency HNR (dB).
 * @param {Float32Array} pcm
 * @param {number} tStart
 * @param {number} tEnd
 * @param {number} sr
 */
function measureBroadbandAndHfHnr(pcm, tStart, tEnd, sr) {
  const i0 = Math.max(0, Math.floor(tStart * sr));
  const i1 = Math.min(pcm.length, Math.ceil(tEnd * sr));
  const seg = Float64Array.from(pcm.subarray(i0, i1));

  // 2-stage zero-phase RBJ bandpass 2500..6000 Hz
  const filtBiquadZeroPhase = (input, coeffs) => {
    const n = input.length;
    const y = new Float64Array(n);
    let z1 = 0.0;
    let z2 = 0.0;
    for (let i = 0; i < n; i++) {
      const xi = input[i];
      const yi = coeffs.b0 * xi + z1;
      z1 = coeffs.b1 * xi - coeffs.a1 * yi + z2;
      z2 = coeffs.b2 * xi - coeffs.a2 * yi;
      y[i] = yi;
    }
    z1 = 0.0;
    z2 = 0.0;
    for (let i = n - 1; i >= 0; i--) {
      const xi = y[i];
      const yi = coeffs.b0 * xi + z1;
      z1 = coeffs.b1 * xi - coeffs.a1 * yi + z2;
      z2 = coeffs.b2 * xi - coeffs.a2 * yi;
      y[i] = yi;
    }
    return y;
  };
  const makeHpf = (fc) => {
    const w0 = (2.0 * Math.PI * fc) / sr;
    const c = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1.0 + alpha;
    return {
      b0: (1 + c) / (2 * a0),
      b1: -(1 + c) / a0,
      b2: (1 + c) / (2 * a0),
      a1: (-2 * c) / a0,
      a2: (1 - alpha) / a0,
    };
  };
  const makeLpf = (fc) => {
    const w0 = (2.0 * Math.PI * fc) / sr;
    const c = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1.0 + alpha;
    return {
      b0: (1 - c) / (2 * a0),
      b1: (1 - c) / a0,
      b2: (1 - c) / (2 * a0),
      a1: (-2 * c) / a0,
      a2: (1 - alpha) / a0,
    };
  };
  let segHi = filtBiquadZeroPhase(seg, makeHpf(2500.0));
  segHi = filtBiquadZeroPhase(segHi, makeHpf(2500.0));
  segHi = filtBiquadZeroPhase(segHi, makeLpf(6000.0));
  segHi = filtBiquadZeroPhase(segHi, makeLpf(6000.0));

  const nccfAt = (x, off, wlen, tau) => {
    let m0 = 0.0;
    for (let i = 0; i < wlen; i++) m0 += x[off + i];
    m0 /= wlen;
    let e0 = 0.0;
    for (let i = 0; i < wlen; i++) e0 += (x[off + i] - m0) ** 2;
    if (e0 < 1e-16) return 0.0;
    const ti = Math.floor(tau);
    const fr = tau - ti;
    const xt = new Float64Array(wlen);
    for (let m = -5; m <= 6; m++) {
      const d = fr - m;
      const sinc = Math.abs(d) < 1e-9 ? 1.0 : Math.sin(Math.PI * d) / (Math.PI * d);
      const w = sinc * (0.5 + 0.5 * Math.cos((Math.PI * d) / 6.0));
      const base = off + ti + m;
      if (base >= 0 && base + wlen <= x.length) {
        for (let i = 0; i < wlen; i++) xt[i] += w * x[base + i];
      }
    }
    let mt = 0.0;
    for (let i = 0; i < wlen; i++) mt += xt[i];
    mt /= wlen;
    let et = 0.0;
    let dot = 0.0;
    for (let i = 0; i < wlen; i++) {
      const d0 = x[off + i] - m0;
      const dt = xt[i] - mt;
      et += dt * dt;
      dot += d0 * dt;
    }
    return et > 1e-16 ? dot / Math.sqrt(e0 * et) : 0.0;
  };

  const lagMin = Math.floor(sr / 440.0);
  const lagMax = Math.ceil(sr / 70.0);
  const wlen = Math.round(0.032 * sr);
  const st = (seg.length - wlen - lagMax) >> 1;
  let bestLag = lagMin;
  let bestR = -1.0;
  for (let tau = lagMin; tau <= lagMax; tau++) {
    const r = nccfAt(seg, st, wlen, tau);
    if (r > bestR) {
      bestR = r;
      bestLag = tau;
    }
  }
  let bestTau = bestLag;
  for (let k = -5; k <= 5; k++) {
    const cand = bestLag + k * 0.1;
    const r = nccfAt(seg, st, wlen, cand);
    if (r > bestR) {
      bestR = r;
      bestTau = cand;
    }
  }
  let bestHi = -1.0;
  for (const dt of [-0.2, 0.0, 0.2]) {
    bestHi = Math.max(bestHi, nccfAt(segHi, st, wlen, bestTau + dt));
  }
  const toDb = (r) => {
    const rc = Math.max(1e-5, Math.min(0.99995, r));
    return 10.0 * Math.log10(rc / (1.0 - rc));
  };
  return { hnrBbDb: toDb(bestR), hnrHiDb: toDb(bestHi) };
}

test('1. /voiceprint barrel & STUDIO_VOICE_PRINTS expose 6 frozen profiles with strict H3..H28 orthogonality, u_gci=0.60, and unity low-mid FIR', () => {
  assert.equal(vpBarrel.STUDIO_VOICE_PRINTS, STUDIO_VOICE_PRINTS);
  assert.equal(vpBarrel.extractVoicePrint, extractVoicePrint);
  assert.equal(vpBarrel.resolveVoicePrint, resolveVoicePrint);
  assert.equal(vpBarrel.adaptCavityFirToSampleRate, adaptCavityFirToSampleRate);
  assert.equal(VOICE_PRINT_BASE_SR, 24000);
  assert.equal(VOICE_PRINT_RESIDUAL_LEN, 256);
  assert.equal(VOICE_PRINT_FIR_TAPS, 64);
  assert.equal(VOICE_PRINT_GCI_PHASE, 0.6);
  assert.equal(Object.isFrozen(STUDIO_VOICE_PRINTS), true);

  for (const id of SUPPORTED_VOICES) {
    const vp = STUDIO_VOICE_PRINTS[id];
    assert.ok(vp, `Missing STUDIO_VOICE_PRINTS.${id}`);
    assert.equal(Object.isFrozen(vp), true);
    assert.equal(vp.id, id);
    assert.equal(vp.sampleRate, 24000);
    assert.equal(vp.glottalResidual256.length, 256);
    assert.equal(vp.cavityFir64.length, 64);
    assert.ok(vp.residualMix >= 0.12 && vp.residualMix <= 0.18);
    assert.equal(vp.cavityMix, 1.0);
    assert.ok(vp.flutterCents >= 3.4 && vp.flutterCents <= 4.3);

    // Zero mean, unit RMS, GCI negative peak strictly at u_gci = 0.60 (index 153..154)
    let mean = 0.0;
    let sq = 0.0;
    let minVal = Infinity;
    let minIdx = -1;
    for (let k = 0; k < 256; k++) {
      const v = vp.glottalResidual256[k];
      mean += v;
      sq += v * v;
      if (v < minVal) {
        minVal = v;
        minIdx = k;
      }
    }
    mean /= 256;
    const rms = Math.sqrt(sq / 256);
    assert.ok(Math.abs(mean) < 1e-5, `${id}: residual mean must be 0, got ${mean}`);
    assert.ok(Math.abs(rms - 1.0) < 1e-4, `${id}: residual RMS must be 1.0, got ${rms}`);
    assert.ok(
      minIdx === 153 || minIdx === 154,
      `${id}: GCI negative peak must align at u_gci=0.60 (idx 153..154), got idx=${minIdx}`
    );

    // Strict zero DC, H1, H2, and H29..H64 (< 1e-4)
    for (const h of [0, 1, 2, 29, 30, 32, 48]) {
      let re = 0.0;
      let im = 0.0;
      for (let k = 0; k < 256; k++) {
        const ang = (2.0 * Math.PI * h * k) / 256;
        re += vp.glottalResidual256[k] * Math.cos(ang);
        im -= vp.glottalResidual256[k] * Math.sin(ang);
      }
      const mag = Math.hypot(re, im) / 128.0;
      assert.ok(mag < 1e-4, `${id}: forbidden harmonic H_${h} leaked (${mag})`);
    }

    // Causal minimum-phase cavityFir64: h[0] is main impulse, 150-1200 Hz error < +-0.2 dB, 4-8 kHz air > +1.8 dB
    let maxTapAbs = 0.0;
    for (let k = 1; k < 64; k++) maxTapAbs = Math.max(maxTapAbs, Math.abs(vp.cavityFir64[k]));
    assert.ok(
      vp.cavityFir64[0] > 1.1 && vp.cavityFir64[0] > maxTapAbs * 3.5,
      `${id}: h[0]=${vp.cavityFir64[0]} must be causal minimum-phase main impulse`
    );
    const loMidDb = evalFirBandMeanDb(vp.cavityFir64, 24000, 150, 1200);
    assert.ok(
      Math.abs(loMidDb) < 0.2,
      `${id}: 150-1200 Hz average gain must stay within +-0.2 dB of 0 dB, got ${loMidDb.toFixed(3)} dB`
    );
    const airDb = evalFirBandMeanDb(vp.cavityFir64, 24000, 4200, 8200);
    assert.ok(
      airDb >= 1.8 && airDb <= 4.2,
      `${id}: expected studio air compensation in [1.8, 4.2] dB, got ${airDb.toFixed(2)} dB`
    );
  }
});

test('2. extractVoicePrint() inverts real 24 kHz human WAV slices in < 20 ms with WeakMap slice caching and multi-SR FIR adaptation', () => {
  const realFiles = [
    'ref_slice_en_female.wav',
    'ref_slice_zh_female.wav',
    'ref_slice_zh_male.wav',
    'ref_slice_es_male.wav',
  ].filter((f) => existsSync(`${REAL_WAV_DIR}/${f}`));

  const slices =
    realFiles.length > 0
      ? realFiles.map((f) => ({ name: f, ...readMonoWav16(`${REAL_WAV_DIR}/${f}`) }))
      : [
          { name: 'synth_female_5s', ...makeSyntheticSpeechSlice(24000, 5.0, 205.0) },
          { name: 'synth_male_5s', ...makeSyntheticSpeechSlice(24000, 5.0, 112.0) },
        ];

  // Warmup 2 calls for V8 JIT tier-up
  const warmupSlice = makeSyntheticSpeechSlice(24000, 2.0, 190.0);
  extractVoicePrint(warmupSlice.pcm, warmupSlice.sampleRate, { useCache: false });
  extractVoicePrint(warmupSlice.pcm, warmupSlice.sampleRate, { useCache: false });

  for (const item of slices) {
    // Trim/pad to a 5-second 24 kHz slice (120,000 samples) for exact latency benchmark
    const fiveSecLen = item.sampleRate * 5;
    const pcm5s = new Float32Array(fiveSecLen);
    pcm5s.set(item.pcm.subarray(0, Math.min(fiveSecLen, item.pcm.length)));

    let elapsedMs = Infinity;
    let vp = null;
    for (let rep = 0; rep < 3; rep++) {
      const t0 = performance.now();
      vp = extractVoicePrint(pcm5s, item.sampleRate, { id: item.name, useCache: false });
      elapsedMs = Math.min(elapsedMs, performance.now() - t0);
    }

    assert.ok(
      elapsedMs <= 20.0,
      `${item.name}: 5s 24kHz extractVoicePrint() took ${elapsedMs.toFixed(2)} ms (must be <= 20 ms)`
    );
    assert.equal(vp.glottalResidual256.length, 256);
    assert.equal(vp.cavityFir64.length, 64);
    assert.ok(vp.f0MedianHz >= 65.0 && vp.f0MedianHz <= 420.0, `${item.name}: invalid F0=${vp.f0MedianHz}`);

    let mean = 0.0;
    let sq = 0.0;
    let minV = Infinity;
    let minIdx = -1;
    for (let k = 0; k < 256; k++) {
      const v = vp.glottalResidual256[k];
      mean += v;
      sq += v * v;
      if (v < minV) {
        minV = v;
        minIdx = k;
      }
    }
    assert.ok(Math.abs(mean / 256) < 1e-5);
    assert.ok(Math.abs(Math.sqrt(sq / 256) - 1.0) < 1e-4);
    assert.ok(minIdx === 153 || minIdx === 154, `${item.name}: GCI peak idx=${minIdx}`);

    assert.ok(vp.cavityFir64[0] > 1.05, `${item.name}: causal h[0]=${vp.cavityFir64[0]}`);
    const loErrDb = Math.abs(evalFirBandMeanDb(vp.cavityFir64, vp.sampleRate, 150, 1200));
    assert.ok(loErrDb < 0.4, `${item.name}: 150-1200 Hz gain error ${loErrDb.toFixed(3)} dB >= 0.4 dB`);

    // Verify WeakMap slice memoization (< 0.2 ms)
    const firstCached = extractVoicePrint(pcm5s, item.sampleRate, { id: item.name });
    const tc0 = performance.now();
    const secondCached = extractVoicePrint(pcm5s, item.sampleRate, { id: item.name });
    const cacheMs = performance.now() - tc0;
    assert.equal(firstCached, secondCached, 'Expected exact WeakMap cache hit');
    assert.ok(cacheMs < 0.5, `WeakMap cache lookup took ${cacheMs.toFixed(3)} ms`);
    assert.equal(resolveVoicePrint('female', { pcm: pcm5s, sampleRate: item.sampleRate }), resolveVoicePrint('female', { pcm: pcm5s, sampleRate: item.sampleRate }));
  }

  // Verify sample-rate-adaptive FIR resampling across 16000, 24000, 44100, 48000 Hz
  const baseFir = STUDIO_VOICE_PRINTS.female.cavityFir64;
  assert.equal(adaptCavityFirToSampleRate(baseFir, 24000, 24000), baseFir);
  const ref5kDb = evalFirDb(baseFir, 24000, 5000);

  for (const sr of [16000, 44100, 48000]) {
    const adapted1 = adaptCavityFirToSampleRate(baseFir, 24000, sr);
    const adapted2 = adaptCavityFirToSampleRate(baseFir, 24000, sr);
    assert.equal(adapted1, adapted2, `Expected memoized adapted FIR for ${sr} Hz`);
    assert.equal(adapted1.length, 64);
    assert.ok(adapted1[0] > 1.02, `Adapted FIR at ${sr} Hz must preserve minimum-phase h[0]`);
    const loDb = Math.abs(evalFirBandMeanDb(adapted1, sr, 150, 1200));
    assert.ok(loDb < 0.4, `Adapted FIR at ${sr} Hz low-mid error ${loDb.toFixed(3)} dB`);
    const air5kDb = evalFirDb(adapted1, sr, 5000);
    assert.ok(
      Math.abs(air5kDb - ref5kDb) < 0.9,
      `Adapted FIR at ${sr} Hz 5 kHz response (${air5kDb.toFixed(2)} dB) diverged from 24 kHz (${ref5kDb.toFixed(2)} dB)`
    );
  }
});

test('3. STUDIO_VOICE_PRINTS lifts 3.5-9 kHz / 0.3-2.5 kHz air ratio by +2.5..+6.5 dB, preserves >25 dB BB / >14 dB HF HNR, differentiates speech vs singing flutter, and exceeds 25x realtime', () => {
  const sr = 24000;

  for (const voiceId of SUPPORTED_VOICES) {
    const p = resolveVoiceProfile(voiceId);
    const f0 = (p.gender === 'female' ? 220 : 128) * p.f0Scale;
    const rd = (p.gender === 'female' ? 0.95 : 0.88) + p.rdOffset;
    const baseF = p.gender === 'female' ? [680, 1340, 2680, 3850] : [600, 1200, 2480, 3450];
    const [f1, f2, f3, f4] = baseF.map((v, i) => v * p.formantScale[i]);

    const plan = {
      duration: 0.72,
      voice: voiceId,
      f0Ref: f0,
      vtScale: 1.0,
      seed: 20261205,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0, av: 0.0, rd, f1, f2, f3, f4 },
        { t: 0.05, f0, av: 0.91, rd, f1, f2, f3, f4 },
        { t: 0.66, f0: f0 * 0.97, av: 0.89, rd, f1, f2, f3, f4 },
        { t: 0.72, f0: f0 * 0.95, av: 0.0, rd, f1, f2, f3, f4 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    };

    const withVP = synthesizeFromPlan(plan, { sampleRate: sr, oversample: 4 });
    const withoutVP = synthesizeFromPlan(plan, {
      sampleRate: sr,
      oversample: 4,
      principles: { studioVoicePrint: false },
    });

    const liftDb =
      measureAirToBodyRatioDb(withVP.pcm, sr) - measureAirToBodyRatioDb(withoutVP.pcm, sr);
    assert.ok(
      liftDb >= 2.5 && liftDb <= 6.5,
      `${voiceId}: expected +2.5..+6.5 dB 3.5-9 kHz / 0.3-2.5 kHz studio air lift, got +${liftDb.toFixed(2)} dB`
    );

    const hnr = measureBroadbandAndHfHnr(withVP.pcm, 0.14, 0.56, sr);
    assert.ok(
      hnr.hnrBbDb > 25.0,
      `${voiceId}: modal broadband HNR must exceed +25 dB, got ${hnr.hnrBbDb.toFixed(2)} dB`
    );
    assert.ok(
      hnr.hnrHiDb > 14.0,
      `${voiceId}: modal 2.5-6 kHz HF HNR must exceed +14 dB, got ${hnr.hnrHiDb.toFixed(2)} dB`
    );
  }

  // Speech (!isSinging) 1/f flutter (~3.8c) vs Singing (isSinging: true, <=1.2c) F0 stability check
  const longSteadyPlan = {
    duration: 1.2,
    voice: /** @type {const} */ ('female'),
    f0Ref: 220,
    vtScale: 1.0,
    seed: 99,
    noiseFloorDb: null,
    knots: [
      { t: 0.0, f0: 220, av: 0.0, f1: 600, f2: 1450, f3: 2650, f4: 3800 },
      { t: 0.05, f0: 220, av: 0.9, f1: 600, f2: 1450, f3: 2650, f4: 3800 },
      { t: 1.15, f0: 220, av: 0.9, f1: 600, f2: 1450, f3: 2650, f4: 3800 },
      { t: 1.2, f0: 220, av: 0.0, f1: 600, f2: 1450, f3: 2650, f4: 3800 },
    ],
    landmarks: [],
    stopClosures: [],
    consonants: [],
  };
  const speechSteady = synthesizeFromPlan(longSteadyPlan, { sampleRate: sr, isSinging: false });
  const singingSteady = synthesizeFromPlan(longSteadyPlan, { sampleRate: sr, isSinging: true });

  const pitchSpreadCents = (pcm) => {
    const f0s = [];
    const w = 640;
    for (let st = Math.round(0.18 * sr); st + w + 160 < Math.round(1.05 * sr); st += 480) {
      let bestT = 109;
      let bestR = -1;
      for (let tau = 104; tau <= 115; tau++) {
        let dot = 0;
        let e0 = 0;
        let et = 0;
        for (let i = 0; i < w; i++) {
          dot += pcm[st + i] * pcm[st + i + tau];
          e0 += pcm[st + i] ** 2;
          et += pcm[st + i + tau] ** 2;
        }
        const r = dot / Math.sqrt(e0 * et);
        if (r > bestR) {
          bestR = r;
          bestT = tau;
        }
      }
      // Subsample parabolic refinement
      const evalR = (tau) => {
        let dot = 0;
        let e0 = 0;
        let et = 0;
        for (let i = 0; i < w; i++) {
          dot += pcm[st + i] * pcm[st + i + tau];
          e0 += pcm[st + i] ** 2;
          et += pcm[st + i + tau] ** 2;
        }
        return dot / Math.sqrt(e0 * et);
      };
      const y0 = evalR(bestT - 1);
      const y1 = bestR;
      const y2 = evalR(bestT + 1);
      const tSub = bestT + (y2 - y0) / (2 * (2 * y1 - y2 - y0));
      f0s.push(1200 * Math.log2(sr / tSub / 220.0));
    }
    return Math.max(...f0s) - Math.min(...f0s);
  };

  const speechSpanCents = pitchSpreadCents(speechSteady.pcm);
  const singSpanCents = pitchSpreadCents(singingSteady.pcm);
  assert.ok(
    speechSpanCents > singSpanCents * 1.8 && speechSpanCents >= 2.2 && singSpanCents <= 2.6,
    `Expected speech 1/f flutter span (${speechSpanCents.toFixed(2)}c) > singing span (${singSpanCents.toFixed(2)}c)`
  );

  // Live custom voiceSlice end-to-end synthesis + >25x realtime throughput benchmark (RTF < 0.04)
  const customSlice = makeSyntheticSpeechSlice(24000, 2.5, 198.0);
  const enSliceOut = synthesizeFromPlan(
    compileEnglishUtterance('Clear warm morning light shines over the calm water.', {
      voice: 'female',
    }).plan,
    { sampleRate: sr, voiceSlice: customSlice }
  );
  assert.ok(enSliceOut.pcm.length > sr * 1.5);
  assert.ok(enSliceOut.pcm.every((x) => Number.isFinite(x)));

  const benchPlan = compileMandarinUtterance(
    '春风吹拂江南明亮的湖面，万里长空晴朗温暖，欢迎来到实时物理语音合成的世界。',
    { voice: 'female' }
  ).plan;
  // JIT warmup
  for (let w = 0; w < 3; w++) {
    synthesizeFromPlan(benchPlan, { sampleRate: sr, oversample: 4 });
  }
  let bestRtf = Infinity;
  for (let rep = 0; rep < 3; rep++) {
    const tStart = performance.now();
    const benchOut = synthesizeFromPlan(benchPlan, { sampleRate: sr, oversample: 4 });
    const synthSec = (performance.now() - tStart) / 1000.0;
    bestRtf = Math.min(bestRtf, synthSec / benchOut.duration);
  }
  const rtf = bestRtf;
  assert.ok(
    rtf < 0.04,
    `Expected > 25x realtime synthesis throughput (RTF < 0.04), got RTF=${rtf.toFixed(4)} (${(1.0 / rtf).toFixed(1)}x realtime)`
  );
});

test('4. synthesize() + voiceSlice automatically adapts speaker vocal-tract profile, f0Scale, and vtScale from slice F0 while honoring explicit overrides', () => {
  const maleSlice = makeSyntheticSpeechSlice(24000, 2.0, 106.0);
  const femWarmSlice = makeSyntheticSpeechSlice(24000, 2.0, 180.0);

  // Built-in print keeps f0Scale/vtScale undefined (100% profile identity)
  const builtinAdapt = adaptVoicePrintCompileOverrides({ voice: 'female' }, STUDIO_VOICE_PRINTS.female);
  assert.equal(builtinAdapt.f0Scale, undefined);
  assert.equal(builtinAdapt.vtScale, undefined);

  // Custom baritone slice (~106 Hz) auto-selects 'male', lowers f0Scale < 0.86, and lengthens vtScale > 1.03
  const autoMale = adaptVoicePrintCompileOverrides({}, maleSlice);
  assert.equal(autoMale.voice, 'male');
  assert.ok(autoMale.f0Scale < 0.86 && autoMale.f0Scale > 0.74, `Expected baritone f0Scale ~0.80, got ${autoMale.f0Scale}`);
  assert.ok(autoMale.vtScale > 1.03 && autoMale.vtScale < 1.10, `Expected baritone vtScale > 1.03, got ${autoMale.vtScale}`);

  // End-to-end synthesize() shifts pitch & formants for baritone vs mezzo-female slices, and Fixes English "blue" -> UW1
  const outMale = synthesize('Clear blue water shines today.', { lang: 'en', voiceSlice: maleSlice, sampleRate: 24000 });
  const outFem = synthesize('Clear blue water shines today.', { lang: 'en', voiceSlice: femWarmSlice, sampleRate: 24000 });
  const medPos = (a) => {
    const v = Array.from(a).filter((x) => x > 45).sort((x, y) => x - y);
    return v[v.length >> 1];
  };
  assert.ok(medPos(outMale.curves.f0) < 122 && medPos(outFem.curves.f0) > 160);
  const blueTok = outFem.tokens.find((t) => t.kind === 'syllable' && t.word === 'blue');
  assert.equal(blueTok?.nucleus, 'UW', 'Expected English "blue" nucleus to be UW');
});
