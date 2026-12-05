import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceGender,
  resolveVoiceProfile,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import { compileMultilingualUtterance } from 'klatt-lf-synth/frontends';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';

installHanziResolver();

/**
 * In-place Radix-2 Cooley-Tukey FFT.
 * @param {Float64Array} re
 * @param {Float64Array} im
 */
function fftInPlace(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenR = Math.cos(ang);
    const wlenI = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wR = 1.0;
      let wI = 0.0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uR = re[i + j];
        const uI = im[i + j];
        const vR = re[i + j + half] * wR - im[i + j + half] * wI;
        const vI = re[i + j + half] * wI + im[i + j + half] * wR;
        re[i + j] = uR + vR;
        im[i + j] = uI + vI;
        re[i + j + half] = uR - vR;
        im[i + j + half] = uI - vI;
        const nextWR = wR * wlenR - wI * wlenI;
        wI = wR * wlenI + wI * wlenR;
        wR = nextWR;
      }
    }
  }
}

/**
 * Zero-phase forward-backward 2-stage RBJ bandpass filter for band-specific HNR measurement.
 * @param {Float64Array | Float32Array} input
 * @param {number} sr
 * @param {number} fLow
 * @param {number} fHigh
 */
function zeroPhaseBandpass(input, sr, fLow, fHigh) {
  const n = input.length;
  const makeHpf = (fc) => {
    const w0 = (2 * Math.PI * fc) / sr;
    const c = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1 + alpha;
    return {
      b0: (1 + c) / (2 * a0),
      b1: -(1 + c) / a0,
      b2: (1 + c) / (2 * a0),
      a1: (-2 * c) / a0,
      a2: (1 - alpha) / a0,
    };
  };
  const makeLpf = (fc) => {
    const w0 = (2 * Math.PI * fc) / sr;
    const c = Math.cos(w0);
    const alpha = Math.sin(w0) / Math.SQRT2;
    const a0 = 1 + alpha;
    return {
      b0: (1 - c) / (2 * a0),
      b1: (1 - c) / a0,
      b2: (1 - c) / (2 * a0),
      a1: (-2 * c) / a0,
      a2: (1 - alpha) / a0,
    };
  };
  const filtFwdBwd = (x, cf) => {
    const y = new Float64Array(n);
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < n; i++) {
      const xi = x[i];
      const yi = cf.b0 * xi + z1;
      z1 = cf.b1 * xi - cf.a1 * yi + z2;
      z2 = cf.b2 * xi - cf.a2 * yi;
      y[i] = yi;
    }
    z1 = 0;
    z2 = 0;
    for (let i = n - 1; i >= 0; i--) {
      const xi = y[i];
      const yi = cf.b0 * xi + z1;
      z1 = cf.b1 * xi - cf.a1 * yi + z2;
      z2 = cf.b2 * xi - cf.a2 * yi;
      y[i] = yi;
    }
    return y;
  };

  let buf = Float64Array.from(input);
  const hp = makeHpf(fLow);
  const lp = makeLpf(Math.min(fHigh, 0.475 * sr));
  buf = filtFwdBwd(buf, hp);
  buf = filtFwdBwd(buf, hp);
  buf = filtFwdBwd(buf, lp);
  buf = filtFwdBwd(buf, lp);
  return buf;
}

/**
 * Evaluate subsample Normalized Cross-Correlation Function (NCCF) at fractional lag `tau`
 * using 12-tap Hann-windowed sinc interpolation (Praat cross-correlation HNR method).
 * @param {Float64Array} x
 * @param {number} offset
 * @param {number} wlen
 * @param {number} tau
 */
function evalSubsampleNccf(x, offset, wlen, tau) {
  let mean0 = 0;
  for (let i = 0; i < wlen; i++) mean0 += x[offset + i];
  mean0 /= wlen;
  let e0 = 0;
  for (let i = 0; i < wlen; i++) {
    const d = x[offset + i] - mean0;
    e0 += d * d;
  }
  if (e0 < 1e-16) return 0;

  const tauInt = Math.floor(tau);
  const frac = tau - tauInt;
  const xt = new Float64Array(wlen);

  if (Math.abs(frac) < 1e-6) {
    for (let i = 0; i < wlen; i++) xt[i] = x[offset + tauInt + i];
  } else {
    const half = 6;
    const weights = new Float64Array(2 * half);
    for (let m = -half + 1; m <= half; m++) {
      const d = frac - m;
      const sinc = Math.abs(d) < 1e-9 ? 1.0 : Math.sin(Math.PI * d) / (Math.PI * d);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * d) / half);
      weights[m + half - 1] = sinc * win;
    }
    for (let m = -half + 1; m <= half; m++) {
      const w = weights[m + half - 1];
      const base = offset + tauInt + m;
      if (base >= 0 && base + wlen <= x.length) {
        for (let i = 0; i < wlen; i++) {
          xt[i] += w * x[base + i];
        }
      }
    }
  }

  let meanT = 0;
  for (let i = 0; i < wlen; i++) meanT += xt[i];
  meanT /= wlen;
  let et = 0;
  let dot = 0;
  for (let i = 0; i < wlen; i++) {
    const d0 = x[offset + i] - mean0;
    const dt = xt[i] - meanT;
    et += dt * dt;
    dot += d0 * dt;
  }
  if (et < 1e-16) return 0;
  return dot / Math.sqrt(e0 * et);
}

/**
 * Measure Praat-style broadband, low-mid (0.1-2.5 kHz), and high-frequency (2.5-6 kHz)
 * HNR (dB) across `[tStart, tEnd]`.
 * @param {Float32Array} pcm
 * @param {number} tStart
 * @param {number} tEnd
 * @param {number} sr
 */
function measureVowelCoreHnr(pcm, tStart, tEnd, sr) {
  const i0 = Math.max(0, Math.floor(tStart * sr));
  const i1 = Math.min(pcm.length, Math.ceil(tEnd * sr));
  const seg = new Float64Array(i1 - i0);
  for (let i = 0; i < seg.length; i++) seg[i] = pcm[i0 + i];

  const segLo = zeroPhaseBandpass(seg, sr, 100.0, 2500.0);
  const segHi = zeroPhaseBandpass(seg, sr, 2500.0, 6000.0);

  const lagMin = Math.max(2, Math.floor(sr / 480.0));
  const lagMax = Math.ceil(sr / 65.0);
  const wlen = Math.min(Math.round(0.032 * sr), seg.length - lagMax - 8);
  assert.ok(wlen >= Math.round(0.015 * sr), 'Vowel core segment too short for HNR analysis');

  const hop = Math.max(1, Math.round(0.012 * sr));
  const rToDb = (r) => {
    const rc = Math.max(1e-5, Math.min(0.99995, r));
    return 10 * Math.log10(rc / (1 - rc));
  };

  /** @type {number[]} */
  const bbList = [];
  /** @type {number[]} */
  const loList = [];
  /** @type {number[]} */
  const hiList = [];

  for (let st = 0; st + wlen + lagMax + 7 <= seg.length; st += hop) {
    let bestLag = lagMin;
    let bestCoarse = -1;
    for (let tau = lagMin; tau <= lagMax; tau++) {
      const r = evalSubsampleNccf(seg, st, wlen, tau);
      if (r > bestCoarse) {
        bestCoarse = r;
        bestLag = tau;
      }
    }
    let bestR = bestCoarse;
    let bestTau = bestLag;
    for (let k = -5; k <= 5; k++) {
      const candTau = bestLag + k * 0.1;
      const r = evalSubsampleNccf(seg, st, wlen, candTau);
      if (r > bestR) {
        bestR = r;
        bestTau = candTau;
      }
    }
    if (bestR < 0.5) continue;

    let rLo = -1;
    let rHi = -1;
    for (const dt of [-0.25, 0.0, 0.25]) {
      rLo = Math.max(rLo, evalSubsampleNccf(segLo, st, wlen, bestTau + dt));
      rHi = Math.max(rHi, evalSubsampleNccf(segHi, st, wlen, bestTau + dt));
    }
    bbList.push(rToDb(bestR));
    loList.push(rToDb(rLo));
    hiList.push(rToDb(rHi));
  }

  assert.ok(bbList.length > 0, 'Expected voiced pitch frames inside vowel core');
  const median = (arr) => {
    const sorted = arr.slice().sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 !== 0 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
  };

  return {
    hnrBbDb: median(bbList),
    hnrLoDb: median(loList),
    hnrHiDb: median(hiList),
  };
}

/**
 * Compute spectral centroid, chest/box/presence band shares, and Crest Factor on active frames.
 * @param {Float32Array} pcm
 * @param {number} sr
 */
function computeSpectralProfile(pcm, sr) {
  const nfft = 1024;
  const hop = 512;
  const half = (nfft >> 1) + 1;
  const psd = new Float64Array(half);
  const win = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1));
  }

  let maxRms = 0;
  for (let st = 0; st + nfft <= pcm.length; st += hop) {
    let sq = 0;
    for (let i = 0; i < nfft; i++) sq += pcm[st + i] * pcm[st + i];
    const r = Math.sqrt(sq / nfft);
    if (r > maxRms) maxRms = r;
  }
  const thr = maxRms * Math.pow(10, -32 / 20);

  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let frames = 0;
  let actSq = 0;
  let actN = 0;
  let peak = 0;

  for (let st = 0; st + nfft <= pcm.length; st += hop) {
    let sq = 0;
    for (let i = 0; i < nfft; i++) {
      const v = pcm[st + i];
      sq += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    if (Math.sqrt(sq / nfft) < thr) continue;
    actSq += sq;
    actN += nfft;
    for (let i = 0; i < nfft; i++) {
      re[i] = pcm[st + i] * win[i];
      im[i] = 0;
    }
    fftInPlace(re, im);
    for (let k = 0; k < half; k++) {
      const magSq = re[k] * re[k] + im[k] * im[k];
      psd[k] += k === 0 || k === half - 1 ? magSq : 2 * magSq;
    }
    frames++;
  }
  assert.ok(frames > 2, 'Expected active voiced frames');

  const df = sr / nfft;
  let totalP = 0;
  let chestP = 0;
  let boxP = 0;
  let presP = 0;
  let weightedF = 0;
  for (let k = 1; k < half; k++) {
    const f = k * df;
    const p = psd[k] / frames;
    totalP += p;
    weightedF += f * p;
    if (f >= 70 && f < 300) chestP += p;
    if (f >= 300 && f < 800) boxP += p;
    if (f >= 2400 && f < 6500) presP += p;
  }

  const actRms = Math.sqrt(actSq / Math.max(1, actN));
  return {
    centroidHz: weightedF / Math.max(1e-18, totalP),
    chestPct: (100 * chestP) / Math.max(1e-18, totalP),
    boxPct: (100 * boxP) / Math.max(1e-18, totalP),
    presPct: (100 * presP) / Math.max(1e-18, totalP),
    crestDb: 20 * Math.log10(peak / Math.max(1e-12, actRms)),
    peak,
  };
}

/**
 * Compile a trilingual utterance for any of the 6 `PhoneticsVoice` profiles without double-scaling:
 *  - If the frontend already compiles all 6 voices natively (`plan.voice === voiceId` and `f0Ref`
 *    reflects `profile.f0Scale`), returns `direct` untouched.
 *  - Otherwise (when running against a base male/female frontend), applies the exact single-pass
 *    `VoiceProfile` knot compilation contract (`f0Scale`, `f0SpanMul`, `formantScale`, `bwScale`, `rdOffset`).
 * @param {'zh' | 'en' | 'ja'} lang
 * @param {string} text
 * @param {import('klatt-lf-synth/dsp').PhoneticsVoice} voiceId
 */
function compilePersonaPlan(lang, text, voiceId) {
  const profile = resolveVoiceProfile(voiceId);
  const direct = compileMultilingualUtterance(text, { lang, voice: voiceId });
  const genderRef = compileMultilingualUtterance(text, { lang, voice: profile.gender }).meta.f0Ref;
  const f0ScaledAlready =
    Math.abs(profile.f0Scale - 1.0) < 1e-6 ||
    Math.abs(direct.meta.f0Ref - genderRef * profile.f0Scale) < 1.5;

  if (direct.plan.voice === voiceId && f0ScaledAlready) {
    return direct.plan;
  }

  const base = compileMultilingualUtterance(text, {
    lang,
    voice: profile.gender,
    f0Scale: profile.f0Scale,
    f0Span: profile.f0SpanMul,
    rdBias: profile.rdOffset,
    vowelFormantShift: {
      f1Scale: profile.formantScale[0],
      f2Scale: profile.formantScale[1],
      f3Scale: profile.formantScale[2],
    },
  });

  const kf4 = profile.formantScale[3];
  const [kb1, kb2, kb3, kb4] = profile.bwScale;
  const knots = base.plan.knots.map((k) => ({
    ...k,
    f4: typeof k.f4 === 'number' ? k.f4 * kf4 : k.f4,
    bw1: typeof k.bw1 === 'number' ? k.bw1 * kb1 : k.bw1,
    bw2: typeof k.bw2 === 'number' ? k.bw2 * kb2 : k.bw2,
    bw3: typeof k.bw3 === 'number' ? k.bw3 * kb3 : k.bw3,
    bw4: typeof k.bw4 === 'number' ? k.bw4 * kb4 : k.bw4,
  }));

  return {
    ...base.plan,
    voice: voiceId,
    knots,
  };
}

/**
 * Median of positive values in an array.
 * @param {number[]} arr
 */
function medianPositive(arr) {
  const pos = arr.filter((v) => v > 0).sort((a, b) => a - b);
  assert.ok(pos.length > 0, 'Expected positive curve samples');
  const mid = pos.length >> 1;
  return pos.length % 2 !== 0 ? pos[mid] : 0.5 * (pos[mid - 1] + pos[mid]);
}

test('VOICE_PROFILES exposes 6 frozen anatomical vocal-tract profiles with valid biomechanical bounds', () => {
  assert.deepEqual(SUPPORTED_VOICES, [
    'female',
    'female_warm',
    'female_bright',
    'male',
    'male_bright',
    'male_deep',
  ]);
  assert.equal(Object.isFrozen(SUPPORTED_VOICES), true);
  assert.equal(Object.isFrozen(VOICE_PROFILES), true);

  for (const id of SUPPORTED_VOICES) {
    assert.equal(isSupportedVoice(id), true);
    const p = resolveVoiceProfile(id);
    assert.equal(p.id, id);
    assert.equal(Object.isFrozen(p), true);
    assert.equal(Object.isFrozen(p.formantScale), true);
    assert.equal(Object.isFrozen(p.bwScale), true);
    assert.equal(resolveVoiceGender(id), id.startsWith('male') ? 'male' : 'female');
    assert.ok(p.larynxCoupling >= 0.014 && p.larynxCoupling <= 0.025);
    assert.ok(p.f0Scale >= 0.8 && p.f0Scale <= 1.25);
    assert.ok(p.highFormantScale >= 0.9 && p.highFormantScale <= 1.1);
  }

  assert.equal(isSupportedVoice('robot'), false);
  assert.equal(resolveVoiceProfile('unknown').id, 'female');
  assert.equal(resolveVoiceGender(null), 'female');
});

test('DSP anti-vocoder mechanics: larynx-height F0<->VT coupling, effort-coupled spectral tilt, and non-duplicated knot scaling', () => {
  const sr = 24000;

  // 1. Larynx-height biomechanical coupling: rising F0 smoothly lifts F1..F3 within +-2.2%
  const f0Ref = 210;
  const glideOut = synthesizeFromPlan(
    {
      duration: 0.64,
      voice: 'female',
      f0Ref,
      vtScale: 1.0,
      seed: 101,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0: f0Ref * 0.78, av: 0.0, f1: 520, f2: 1580, f3: 2720, f4: 3880 },
        { t: 0.06, f0: f0Ref * 0.78, av: 0.9, f1: 520, f2: 1580, f3: 2720, f4: 3880 },
        { t: 0.56, f0: f0Ref * 1.32, av: 0.9, f1: 520, f2: 1580, f3: 2720, f4: 3880 },
        { t: 0.64, f0: f0Ref * 1.32, av: 0.0, f1: 520, f2: 1580, f3: 2720, f4: 3880 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: sr, oversample: 4 }
  );

  const idxLo = Math.round(0.14 / 0.005);
  const idxHi = Math.round(0.52 / 0.005);
  const f1Lo = glideOut.curves.f1[idxLo];
  const f1Hi = glideOut.curves.f1[idxHi];
  const f2Lo = glideOut.curves.f2[idxLo];
  const f2Hi = glideOut.curves.f2[idxHi];
  const f3Lo = glideOut.curves.f3[idxLo];
  const f3Hi = glideOut.curves.f3[idxHi];

  const relF1 = (f1Hi - f1Lo) / 520;
  const relF2 = (f2Hi - f2Lo) / 1580;
  const relF3 = (f3Hi - f3Lo) / 2720;

  assert.ok(relF1 > 0.008 && relF1 < 0.044, `Expected physiological F1 larynx lift, got ${(relF1 * 100).toFixed(2)}%`);
  assert.ok(relF2 > 0.005 && relF2 < relF1, `Expected 0.8x F2 coupling < 1.2x F1 coupling, got F2=${(relF2 * 100).toFixed(2)}%, F1=${(relF1 * 100).toFixed(2)}%`);
  assert.ok(Math.abs(relF2 - relF3) < 0.003, 'Expected coherent upper-formant larynx shift');
  for (const f1Val of glideOut.curves.f1) {
    assert.ok(Math.abs(f1Val - 520) / 520 <= 0.0225, `F1 coupling exceeded +-2.2% vowel phoneme bound: ${f1Val}`);
  }

  // Verify explicit knot F1 at f0 === f0Ref is NOT double-multiplied by profile.formantScale in DSP
  const steadyWarm = synthesizeFromPlan(
    {
      duration: 0.35,
      voice: 'female_warm',
      f0Ref: 200,
      vtScale: 1.0,
      seed: 102,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0: 200, av: 0.88, f1: 600, f2: 1400, f3: 2600, f4: 3700 },
        { t: 0.35, f0: 200, av: 0.88, f1: 600, f2: 1400, f3: 2600, f4: 3700 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: sr }
  );
  const midCurveF1 = steadyWarm.curves.f1[Math.round(0.18 / 0.005)];
  assert.ok(
    Math.abs(midCurveF1 - 600) < 1.5,
    `synthesizeFromPlan must not double-multiply explicit knot F1 (expected ~600 Hz, got ${midCurveF1} Hz)`
  );

  // 2. Effort-coupled spectral tilt: high-effort peak (av=0.96) vs tapering phrase tail (av 0.88->0.54)
  const stressedOut = synthesizeFromPlan(
    {
      duration: 0.44,
      voice: 'male',
      f0Ref: 132,
      vtScale: 1.0,
      seed: 55,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0: 132, av: 0.0, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
        { t: 0.04, f0: 132, av: 0.96, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
        { t: 0.38, f0: 132, av: 0.96, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
        { t: 0.44, f0: 132, av: 0.0, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: sr }
  );
  const tailOut = synthesizeFromPlan(
    {
      duration: 0.44,
      voice: 'male',
      f0Ref: 132,
      vtScale: 1.0,
      seed: 55,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0: 132, av: 0.0, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
        { t: 0.05, f0: 132, av: 0.88, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
        { t: 0.38, f0: 132, av: 0.54, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
        { t: 0.44, f0: 132, av: 0.0, f1: 650, f2: 1180, f3: 2480, f4: 3480 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: sr }
  );

  const iStart = Math.round(0.18 * sr);
  const iEnd = Math.round(0.36 * sr);
  const spStressed = computeSpectralProfile(stressedOut.pcm.subarray(iStart, iEnd), sr);
  const spTail = computeSpectralProfile(tailOut.pcm.subarray(iStart, iEnd), sr);
  assert.ok(
    spStressed.presPct > spTail.presPct * 1.08 && spStressed.centroidHz > spTail.centroidHz,
    `Expected stressed phonation to exhibit brighter harmonic presence than decrescendo tail (stressed pres=${spStressed.presPct.toFixed(2)}%, tail=${spTail.presPct.toFixed(2)}%)`
  );
});

test('all 6 voices synthesize cleanly across Mandarin, English, and Japanese with distinct F0, formant, chest, and spectral centroid ordering', () => {
  const sr = 24000;
  /** @type {Array<{ lang: 'zh' | 'en' | 'ja'; text: string }>} */
  const corpus = [
    { lang: 'zh', text: '你好世界，春风吹过明亮的湖面。' },
    { lang: 'en', text: 'Hello world, clear warm sunlight shines over the water.' },
    { lang: 'ja', text: "こんにち'は、さくら=が き'れいに さきま'した。" },
  ];

  for (const { lang, text } of corpus) {
    /** @type {Record<string, { f0Med: number; f1Med: number; f2Med: number; f3Med: number; centroidHz: number; chestPct: number; boxPct: number; presPct: number }>} */
    const metrics = {};

    for (const v of SUPPORTED_VOICES) {
      const plan = compilePersonaPlan(lang, text, v);
      const out = synthesizeFromPlan(plan, { sampleRate: sr, oversample: 4 });

      assert.ok(out.pcm.length > sr * 0.8, `${lang}/${v}: output too short`);
      assert.ok(out.pcm.every((x) => Number.isFinite(x)), `${lang}/${v}: non-finite PCM sample`);

      const sp = computeSpectralProfile(out.pcm, sr);
      assert.ok(
        sp.crestDb >= 13.0 && sp.crestDb <= 20.5,
        `${lang}/${v}: Crest Factor ${sp.crestDb.toFixed(2)} dB out of natural bounds`
      );
      assert.ok(sp.peak > 0.25 && sp.peak < 0.98, `${lang}/${v}: peak ${sp.peak.toFixed(3)} out of bounds`);

      metrics[v] = {
        f0Med: medianPositive(out.curves.f0),
        f1Med: medianPositive(out.curves.f1),
        f2Med: medianPositive(out.curves.f2),
        f3Med: medianPositive(out.curves.f3),
        centroidHz: sp.centroidHz,
        chestPct: sp.chestPct,
        boxPct: sp.boxPct,
        presPct: sp.presPct,
      };
    }

    // Female trio monotonic separation: female_warm < female < female_bright
    assert.ok(
      metrics.female_warm.f0Med * 1.07 < metrics.female.f0Med &&
        metrics.female.f0Med * 1.08 < metrics.female_bright.f0Med,
      `${lang}: female F0 ordering failed (${metrics.female_warm.f0Med}, ${metrics.female.f0Med}, ${metrics.female_bright.f0Med})`
    );
    assert.ok(
      metrics.female_warm.f2Med < metrics.female.f2Med &&
        metrics.female.f2Med < metrics.female_bright.f2Med,
      `${lang}: female F2 ordering failed (${metrics.female_warm.f2Med}, ${metrics.female.f2Med}, ${metrics.female_bright.f2Med})`
    );
    assert.ok(
      metrics.female_warm.centroidHz < metrics.female.centroidHz &&
        metrics.female.centroidHz < metrics.female_bright.centroidHz,
      `${lang}: female spectral centroid ordering failed (${metrics.female_warm.centroidHz.toFixed(1)}, ${metrics.female.centroidHz.toFixed(1)}, ${metrics.female_bright.centroidHz.toFixed(1)})`
    );
    assert.ok(
      metrics.female_warm.chestPct > metrics.female.chestPct &&
        metrics.female.chestPct > metrics.female_bright.chestPct,
      `${lang}: female chest warmth ordering failed`
    );

    // Male trio monotonic separation: male_deep < male < male_bright
    assert.ok(
      metrics.male_deep.f0Med * 1.12 < metrics.male.f0Med &&
        metrics.male.f0Med * 1.11 < metrics.male_bright.f0Med,
      `${lang}: male F0 ordering failed (${metrics.male_deep.f0Med}, ${metrics.male.f0Med}, ${metrics.male_bright.f0Med})`
    );
    assert.ok(
      metrics.male_deep.f2Med < metrics.male.f2Med &&
        metrics.male.f2Med < metrics.male_bright.f2Med,
      `${lang}: male F2 ordering failed (${metrics.male_deep.f2Med}, ${metrics.male.f2Med}, ${metrics.male_bright.f2Med})`
    );
    assert.ok(
      metrics.male_deep.centroidHz < metrics.male.centroidHz &&
        metrics.male.centroidHz < metrics.male_bright.centroidHz,
      `${lang}: male spectral centroid ordering failed (${metrics.male_deep.centroidHz.toFixed(1)}, ${metrics.male.centroidHz.toFixed(1)}, ${metrics.male_bright.centroidHz.toFixed(1)})`
    );
    assert.ok(
      metrics.male_deep.chestPct > metrics.male.chestPct &&
        metrics.male.chestPct > metrics.male_bright.chestPct,
      `${lang}: male chest resonance ordering failed`
    );
    // "厚而不闷": male_deep has stronger sub-300 Hz chest resonance WITHOUT excessive 300-800 Hz boxiness
    assert.ok(
      metrics.male_deep.boxPct < metrics.male.boxPct,
      `${lang}: male_deep should stay free of 300-800 Hz muddiness (deep=${metrics.male_deep.boxPct.toFixed(1)}%, male=${metrics.male.boxPct.toFixed(1)}%)`
    );

    // Cross-gender pitch & formant separation
    assert.ok(
      metrics.male_bright.f0Med < metrics.female_warm.f0Med,
      `${lang}: expected male_bright F0 (${metrics.male_bright.f0Med}) < female_warm F0 (${metrics.female_warm.f0Med})`
    );
  }
});

test('all 6 voices pass strict zero-hoarseness modal HNR gates (broadband > +22 dB, 2.5-6 kHz > +12 dB) across all 5 cardinal vowels', () => {
  const sr = 24000;
  const cardinalVowels = [
    { v: 'a', f: [760, 1260, 2680, 3850], m: [680, 1120, 2480, 3450] },
    { v: 'i', f: [310, 2580, 3250, 4150], m: [275, 2240, 2920, 3650] },
    { v: 'u', f: [340, 920, 2560, 3800], m: [305, 820, 2320, 3400] },
    { v: 'e', f: [480, 2180, 2920, 4000], m: [425, 1920, 2620, 3550] },
    { v: 'o', f: [500, 960, 2640, 3820], m: [445, 860, 2420, 3420] },
  ];

  for (const voiceId of SUPPORTED_VOICES) {
    const p = resolveVoiceProfile(voiceId);
    const f0 = (p.gender === 'female' ? 220 : 128) * p.f0Scale;
    const rd = (p.gender === 'female' ? 0.95 : 0.88) + p.rdOffset;

    for (const cv of cardinalVowels) {
      const baseF = p.gender === 'female' ? cv.f : cv.m;
      const baseBw = p.gender === 'female' ? [82, 102, 142, 210] : [74, 92, 130, 192];
      const f1 = baseF[0] * p.formantScale[0];
      const f2 = baseF[1] * p.formantScale[1];
      const f3 = baseF[2] * p.formantScale[2];
      const f4 = baseF[3] * p.formantScale[3];
      const bw1 = baseBw[0] * p.bwScale[0];
      const bw2 = baseBw[1] * p.bwScale[1];
      const bw3 = baseBw[2] * p.bwScale[2];
      const bw4 = baseBw[3] * p.bwScale[3];

      const out = synthesizeFromPlan(
        {
          duration: 0.56,
          voice: voiceId,
          f0Ref: f0,
          vtScale: 1.0,
          seed: 202612,
          noiseFloorDb: null,
          knots: [
            { t: 0.0, f0, av: 0.0, rd, f1, f2, f3, f4, bw1, bw2, bw3, bw4 },
            { t: 0.04, f0, av: 0.92, rd, f1, f2, f3, f4, bw1, bw2, bw3, bw4 },
            { t: 0.49, f0: f0 * 0.975, av: 0.9, rd, f1, f2, f3, f4, bw1, bw2, bw3, bw4 },
            { t: 0.56, f0: f0 * 0.95, av: 0.0, rd, f1, f2, f3, f4, bw1, bw2, bw3, bw4 },
          ],
          landmarks: [],
          stopClosures: [],
          consonants: [],
        },
        { sampleRate: sr, oversample: 4 }
      );

      const hnr = measureVowelCoreHnr(out.pcm, 0.12, 0.43, sr);
      assert.ok(
        hnr.hnrBbDb > 22.0,
        `${voiceId} /${cv.v}/: broadband vowel HNR too low (${hnr.hnrBbDb.toFixed(1)} dB <= 22.0 dB)`
      );
      assert.ok(
        hnr.hnrLoDb > 24.0,
        `${voiceId} /${cv.v}/: 0.1-2.5 kHz vowel HNR too low (${hnr.hnrLoDb.toFixed(1)} dB <= 24.0 dB)`
      );
      assert.ok(
        hnr.hnrHiDb > 12.0,
        `${voiceId} /${cv.v}/: 2.5-6 kHz HF vowel HNR too breathy/hoarse (${hnr.hnrHiDb.toFixed(1)} dB <= 12.0 dB)`
      );
    }
  }
});
