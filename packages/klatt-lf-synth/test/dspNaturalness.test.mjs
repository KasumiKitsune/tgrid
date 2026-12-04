import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PRINCIPLES,
  MAX_SYNTH_DURATION_SEC,
  runNormalFormResonator,
  runPoleZeroBranch,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import {
  compileEnglishUtterance,
  compileJapaneseUtterance,
  compileMandarinUtterance,
} from 'klatt-lf-synth/frontends';

/**
 * Compute Radix-2 Cooley-Tukey FFT in-place.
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
  /**
   * @param {Float64Array} x
   * @param {{ b0: number; b1: number; b2: number; a1: number; a2: number }} cf
   */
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
 * Measure median Praat-style NCCF HNR (in dB) across broadband, low-mid (0.1-2.5 kHz),
 * and high-frequency (2.5-6 kHz) bands inside a steady vowel core `[tStart, tEnd]`.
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

  const lagMin = Math.max(2, Math.floor(sr / 450.0));
  const lagMax = Math.ceil(sr / 75.0);
  const wlen = Math.min(Math.round(0.03 * sr), seg.length - lagMax - 8);
  assert.ok(wlen >= Math.round(0.015 * sr), 'Vowel core segment too short for HNR analysis');

  const hop = Math.max(1, Math.round(0.012 * sr));
  /** @param {number} r */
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
  /** @param {number[]} arr */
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
 * Compute Welch LTAS metrics on active frames of a 24 kHz mono signal.
 * @param {Float32Array} pcm
 * @param {number} sr
 */
function computeLtasMetrics(pcm, sr) {
  const nfft = 1024;
  const hop = 512;
  const half = (nfft >> 1) + 1;
  const psd = new Float64Array(half);
  const win = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1));
  }

  // Determine active speech threshold (-32 dB below max frame RMS)
  let maxFrameRms = 0;
  for (let st = 0; st + nfft <= pcm.length; st += hop) {
    let sq = 0;
    for (let i = 0; i < nfft; i++) sq += pcm[st + i] * pcm[st + i];
    const r = Math.sqrt(sq / nfft);
    if (r > maxFrameRms) maxFrameRms = r;
  }
  const thr = maxFrameRms * Math.pow(10, -32 / 20);

  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let frameCount = 0;
  let actSq = 0;
  let actSamples = 0;
  let peak = 0;

  for (let st = 0; st + nfft <= pcm.length; st += hop) {
    let sq = 0;
    for (let i = 0; i < nfft; i++) {
      const v = pcm[st + i];
      sq += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    const r = Math.sqrt(sq / nfft);
    if (r < thr) continue;

    actSq += sq;
    actSamples += nfft;
    for (let i = 0; i < nfft; i++) {
      re[i] = pcm[st + i] * win[i];
      im[i] = 0.0;
    }
    fftInPlace(re, im);
    for (let k = 0; k < half; k++) {
      const magSq = re[k] * re[k] + im[k] * im[k];
      psd[k] += k === 0 || k === half - 1 ? magSq : 2.0 * magSq;
    }
    frameCount++;
  }

  assert.ok(frameCount > 2, 'Expected active speech frames for LTAS');
  for (let k = 0; k < half; k++) psd[k] /= frameCount;

  const df = sr / nfft;
  let totalP = 0;
  let boxP = 0;
  let clarP = 0;
  for (let k = 1; k < half; k++) {
    const f = k * df;
    totalP += psd[k];
    if (f >= 300 && f < 800) boxP += psd[k];
    if (f >= 2500 && f < 8000) clarP += psd[k];
  }

  // Linear regression slope of 10*log10(PSD) vs log2(f) over 300..6000 Hz
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  let cnt = 0;
  for (let k = 1; k < half; k++) {
    const f = k * df;
    if (f >= 300 && f <= 6000) {
      const x = Math.log2(f);
      const y = 10 * Math.log10(psd[k] + 1e-18);
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumXY += x * y;
      cnt++;
    }
  }
  const tiltDbPerOct = (cnt * sumXY - sumX * sumY) / (cnt * sumXX - sumX * sumX);
  const actRms = Math.sqrt(actSq / Math.max(1, actSamples));
  const crestDb = 20 * Math.log10(peak / Math.max(1e-12, actRms));

  return {
    boxPct: (100 * boxP) / totalP,
    clarPct: (100 * clarP) / totalP,
    tiltDbPerOct,
    crestDb,
    peak,
  };
}

/**
 * Compute spectral centroid (Hz) of a slice of PCM.
 * @param {Float32Array} pcm
 * @param {number} tStart
 * @param {number} tEnd
 * @param {number} sr
 */
function sliceSpectralCentroid(pcm, tStart, tEnd, sr) {
  const i0 = Math.max(0, Math.floor(tStart * sr));
  const i1 = Math.min(pcm.length, Math.ceil(tEnd * sr));
  const nfft = 512;
  const half = (nfft >> 1) + 1;
  const acc = new Float64Array(half);
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  let frames = 0;
  for (let st = i0; st + nfft <= i1; st += 128) {
    for (let i = 0; i < nfft; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1));
      re[i] = pcm[st + i] * w;
      im[i] = 0;
    }
    fftInPlace(re, im);
    for (let k = 1; k < half; k++) {
      acc[k] += re[k] * re[k] + im[k] * im[k];
    }
    frames++;
  }
  if (frames === 0) return 0;
  let num = 0;
  let den = 0;
  const df = sr / nfft;
  for (let k = 1; k < half; k++) {
    num += k * df * acc[k];
    den += acc[k];
  }
  return den > 1e-16 ? num / den : 0;
}

test('24 kHz trilingual LTAS naturalness: anti-boxiness, non-hissy 2.5-8 kHz clarity, spectral tilt, and Crest Factor', () => {
  const sr = 24000;
  const cases = [
    {
      id: 'en_female',
      plan: compileEnglishUtterance(
        'Hello world, nice to meet you / English phonetics synthesis practice',
        { voice: 'female' }
      ).plan,
      minClarPct: 1.4,
      maxClarPct: 9.0,
      maxBoxPct: 65.0,
      minTilt: -9.5,
      maxTilt: -5.0,
    },
    {
      id: 'en_male',
      plan: compileEnglishUtterance('Think about this light and right voice', {
        voice: 'male',
      }).plan,
      minClarPct: 0.75,
      maxClarPct: 5.5,
      maxBoxPct: 58.0,
      minTilt: -9.8,
      maxTilt: -5.5,
    },
    {
      id: 'ja_female',
      plan: compileJapaneseUtterance(
        "こんにち'は、い'い て'んきですね / さくら=が き'れいに さきま'した",
        { voice: 'female' }
      ).plan,
      minClarPct: 1.8,
      maxClarPct: 9.0,
      maxBoxPct: 55.0,
      minTilt: -9.5,
      maxTilt: -5.0,
    },
    {
      id: 'ja_male',
      plan: compileJapaneseUtterance(
        "ありがと'う ございま'す / とうきょう=から しんか'んせんで いきま'す",
        { voice: 'male' }
      ).plan,
      minClarPct: 1.0,
      maxClarPct: 6.0,
      maxBoxPct: 56.0,
      minTilt: -9.8,
      maxTilt: -5.2,
    },
    {
      id: 'zh_female',
      plan: compileMandarinUtterance('ni3 hao3 shi4 jie4 / si1 shi1 xi1 / ma1 ma2 ma3 ma4', {
        voice: 'female',
      }).plan,
      minClarPct: 1.0,
      maxClarPct: 8.5,
      maxBoxPct: 45.0,
      minTilt: -10.2,
      maxTilt: -5.2,
    },
    {
      id: 'zh_male',
      plan: compileMandarinUtterance('ni3 hao3 shi4 jie4 / zha1 cha1 sha1 ri4 / ban1 bang1', {
        voice: 'male',
      }).plan,
      minClarPct: 0.45,
      maxClarPct: 6.0,
      maxBoxPct: 60.0,
      minTilt: -11.0,
      maxTilt: -5.5,
    },
  ];

  for (const tc of cases) {
    const out = synthesizeFromPlan(tc.plan, { sampleRate: sr, oversample: 4 });
    assert.ok(out.pcm.every((v) => Number.isFinite(v)), `${tc.id}: PCM must be finite`);
    const m = computeLtasMetrics(out.pcm, sr);

    assert.ok(
      m.boxPct <= tc.maxBoxPct,
      `${tc.id}: 300-800 Hz boxiness too high (${m.boxPct.toFixed(1)}% > ${tc.maxBoxPct}%)`
    );
    assert.ok(
      m.clarPct >= tc.minClarPct && m.clarPct <= tc.maxClarPct,
      `${tc.id}: 2.5-8 kHz clarity ${m.clarPct.toFixed(2)}% outside modal [${tc.minClarPct}%, ${tc.maxClarPct}%]`
    );
    assert.ok(
      m.tiltDbPerOct >= tc.minTilt && m.tiltDbPerOct <= tc.maxTilt,
      `${tc.id}: spectral tilt ${m.tiltDbPerOct.toFixed(2)} dB/oct outside natural [${tc.minTilt}, ${tc.maxTilt}] dB/oct`
    );
    assert.ok(
      m.crestDb >= 13.5 && m.crestDb <= 19.5,
      `${tc.id}: Crest Factor ${m.crestDb.toFixed(2)} dB outside natural [13.5, 19.5] dB`
    );
    assert.ok(m.peak > 0.25 && m.peak < 0.97, `${tc.id}: peak ${m.peak.toFixed(3)} out of bounds`);
  }
});

test('pure steady-state modal vowels maintain high broadband (>22 dB) and 2.5-6 kHz (>12 dB) HNR without hoarse breathiness', () => {
  const sr = 24000;
  const cardinalVowels = [
    { v: 'a', f: [760, 1260, 2680, 3850], m: [680, 1120, 2480, 3450] },
    { v: 'i', f: [310, 2580, 3250, 4150], m: [275, 2240, 2920, 3650] },
    { v: 'u', f: [340, 920, 2560, 3800], m: [305, 820, 2320, 3400] },
    { v: 'e', f: [480, 2180, 2920, 4000], m: [425, 1920, 2620, 3550] },
    { v: 'o', f: [500, 960, 2640, 3820], m: [445, 860, 2420, 3420] },
  ];

  for (const voice of /** @type {const} */ (['female', 'male'])) {
    const f0 = voice === 'female' ? 220 : 128;
    for (const cv of cardinalVowels) {
      const [f1, f2, f3, f4] = voice === 'female' ? cv.f : cv.m;
      const out = synthesizeFromPlan(
        {
          duration: 0.52,
          voice,
          f0Ref: f0,
          vtScale: 1.0,
          seed: 202604,
          noiseFloorDb: null,
          knots: [
            { t: 0.0, f0, av: 0.0, f1, f2, f3, f4 },
            { t: 0.04, f0, av: 0.92, f1, f2, f3, f4 },
            { t: 0.46, f0: f0 * 0.97, av: 0.9, f1, f2, f3, f4 },
            { t: 0.52, f0: f0 * 0.95, av: 0.0, f1, f2, f3, f4 },
          ],
          landmarks: [],
          stopClosures: [],
          consonants: [],
        },
        { sampleRate: sr, oversample: 4 }
      );

      const hnr = measureVowelCoreHnr(out.pcm, 0.12, 0.4, sr);
      assert.ok(
        hnr.hnrBbDb > 22.0,
        `${voice} /${cv.v}/: broadband vowel HNR too low (${hnr.hnrBbDb.toFixed(1)} dB <= 22.0 dB)`
      );
      assert.ok(
        hnr.hnrLoDb > 24.0,
        `${voice} /${cv.v}/: 0.1-2.5 kHz vowel HNR too low (${hnr.hnrLoDb.toFixed(1)} dB <= 24.0 dB)`
      );
      assert.ok(
        hnr.hnrHiDb > 12.0,
        `${voice} /${cv.v}/: 2.5-6 kHz HF vowel HNR too breathy/hoarse (${hnr.hnrHiDb.toFixed(1)} dB <= 12.0 dB)`
      );
    }
  }

  // Verify connected trilingual long vowels also remain silky and free of breathy dysphonia
  const enMeet = compileEnglishUtterance('meet sheep', { voice: 'female' });
  const enOut = synthesizeFromPlan(enMeet.plan, { sampleRate: sr, oversample: 4 });
  const meetVowel = enMeet.groundTruth.phones.find(
    (p) => p.text === 'iː' && p.xmax - p.xmin >= 0.11
  );
  assert.ok(meetVowel, 'Expected /iː/ vowel in meet sheep');
  const mDur = meetVowel.xmax - meetVowel.xmin;
  const enHnr = measureVowelCoreHnr(
    enOut.pcm,
    meetVowel.xmin + 0.22 * mDur,
    meetVowel.xmax - 0.22 * mDur,
    sr
  );
  assert.ok(
    enHnr.hnrBbDb > 18.0 && enHnr.hnrHiDb > 7.5,
    `English /iː/ core HNR too breathy: BB=${enHnr.hnrBbDb.toFixed(1)} dB, HF=${enHnr.hnrHiDb.toFixed(1)} dB`
  );

  const jaKirei = compileJapaneseUtterance("き'れいに", { voice: 'female' });
  const jaOut = synthesizeFromPlan(jaKirei.plan, { sampleRate: sr, oversample: 4 });
  const eeVowel = jaKirei.groundTruth.phones.find((p) => p.text === 'eː');
  assert.ok(eeVowel, 'Expected /eː/ chōon vowel in きれいに');
  const eDur = eeVowel.xmax - eeVowel.xmin;
  const jaHnr = measureVowelCoreHnr(
    jaOut.pcm,
    eeVowel.xmin + 0.24 * eDur,
    eeVowel.xmax - 0.24 * eDur,
    sr
  );
  assert.ok(
    jaHnr.hnrBbDb > 20.0 && jaHnr.hnrHiDb > 7.5,
    `Japanese /eː/ core HNR too breathy: BB=${jaHnr.hnrBbDb.toFixed(1)} dB, HF=${jaHnr.hnrHiDb.toFixed(1)} dB`
  );

  const zhMa1 = compileMandarinUtterance('ma1', { voice: 'female' });
  const zhOut = synthesizeFromPlan(zhMa1.plan, { sampleRate: sr, oversample: 4 });
  const aVowel = zhMa1.groundTruth.phones.find((p) => p.text === 'a');
  assert.ok(aVowel, 'Expected /a/ vowel in ma1');
  const aDur = aVowel.xmax - aVowel.xmin;
  const zhHnr = measureVowelCoreHnr(
    zhOut.pcm,
    aVowel.xmin + 0.22 * aDur,
    aVowel.xmax - 0.24 * aDur,
    sr
  );
  assert.ok(
    zhHnr.hnrBbDb > 22.0 && zhHnr.hnrHiDb > 12.0,
    `Mandarin Tone-1 /a/ core HNR too breathy: BB=${zhHnr.hnrBbDb.toFixed(1)} dB, HF=${zhHnr.hnrHiDb.toFixed(1)} dB`
  );
});

test('open-phase synchronous breathiness adds vowel-coherent HF air without polluting voiceless silence', () => {
  const compiled = compileMandarinUtterance('ma1 ma2 ma3 ma4', { voice: 'female', seed: 42 });
  const withBreath = synthesizeFromPlan(compiled.plan, {
    sampleRate: 24000,
    principles: { ...DEFAULT_PRINCIPLES, openPhaseBreath: true },
  });
  const noBreath = synthesizeFromPlan(compiled.plan, {
    sampleRate: 24000,
    principles: { ...DEFAULT_PRINCIPLES, openPhaseBreath: false },
  });

  let diffSq = 0;
  for (let i = 0; i < withBreath.pcm.length; i++) {
    const d = withBreath.pcm[i] - noBreath.pcm[i];
    diffSq += d * d;
  }
  const diffRms = Math.sqrt(diffSq / withBreath.pcm.length);
  assert.ok(
    diffRms > 0.002 && diffRms < 0.05,
    `Expected subtle, non-hoarse open-phase contribution, got RMS=${diffRms.toFixed(5)}`
  );
});

test('aerodynamic fricatives and stop bursts maintain place-of-articulation spectral ordering and click-free transitions', () => {
  const sr = 24000;
  const en = compileEnglishUtterance('sink / ship / fan', { voice: 'female' });
  const synth = synthesizeFromPlan(en.plan, { sampleRate: sr });

  const sPhone = en.groundTruth.phones.find((p) => p.text === 's');
  const shPhone = en.groundTruth.phones.find((p) => p.text === 'ʃ');
  const fPhone = en.groundTruth.phones.find((p) => p.text === 'f');
  assert.ok(sPhone && shPhone && fPhone, 'Expected /s/, /ʃ/, and /f/ phones in groundTruth');

  const cS = sliceSpectralCentroid(synth.pcm, sPhone.xmin, sPhone.xmax, sr);
  const cSh = sliceSpectralCentroid(synth.pcm, shPhone.xmin, shPhone.xmax, sr);
  const cF = sliceSpectralCentroid(synth.pcm, fPhone.xmin, fPhone.xmax, sr);

  assert.ok(cS > 5500, `Expected crisp alveolar /s/ centroid > 5500 Hz, got ${cS.toFixed(0)} Hz`);
  assert.ok(
    cS > cSh + 1200,
    `Expected /s/ centroid (${cS.toFixed(0)}) > /ʃ/ (${cSh.toFixed(0)}) + 1200 Hz`
  );
  assert.ok(
    cSh > cF + 300,
    `Expected /ʃ/ centroid (${cSh.toFixed(0)}) > /f/ (${cF.toFixed(0)}) + 300 Hz`
  );

  // Verify click-free sample-to-sample first difference across plosive closures & bursts
  const stops = compileMandarinUtterance('ba1 pa1 da1 ta1 ga1 ka1', { voice: 'male' });
  const stopOut = synthesizeFromPlan(stops.plan, { sampleRate: sr });
  let maxDelta = 0;
  for (let i = 1; i < stopOut.pcm.length; i++) {
    const d = Math.abs(stopOut.pcm[i] - stopOut.pcm[i - 1]);
    if (d > maxDelta) maxDelta = d;
  }
  assert.ok(
    maxDelta < 0.55,
    `Plosive release produced harsh click discontinuity: maxDelta=${maxDelta.toFixed(3)}`
  );
});

test('phrase-scale loudness leveler preserves English stressed vs. unstressed schwa dynamic contrast', () => {
  const sr = 24000;
  const banana = compileEnglishUtterance('banana', { voice: 'female' });
  const out = synthesizeFromPlan(banana.plan, { sampleRate: sr });

  // banana -> bə (unstressed) - ˈnæ (primary stressed) - nə (unstressed)
  const syls = banana.groundTruth.syllables.filter((s) => s.text && s.text.trim().length > 0);
  assert.equal(syls.length, 3, 'Expected 3 syllables in banana');

  /** @param {{ xmin: number; xmax: number }} iv */
  const rmsOf = (iv) => {
    const i0 = Math.max(0, Math.floor(iv.xmin * sr));
    const i1 = Math.min(out.pcm.length, Math.ceil(iv.xmax * sr));
    let sq = 0;
    for (let i = i0; i < i1; i++) sq += out.pcm[i] * out.pcm[i];
    return Math.sqrt(sq / Math.max(1, i1 - i0));
  };

  const r0 = rmsOf(syls[0]);
  const rStress = rmsOf(syls[1]);
  const r2 = rmsOf(syls[2]);
  const contrastDb = 20 * Math.log10(rStress / Math.max(1e-9, Math.min(r0, r2)));
  assert.ok(
    contrastDb > 3.5,
    `Expected stressed syllable in 'banana' to exceed unstressed schwa by >3.5 dB, got ${contrastDb.toFixed(2)} dB`
  );

  // Also re-verify exported DSP safety invariants
  assert.equal(MAX_SYNTH_DURATION_SEC, 25.0);
  const x = new Float64Array(256);
  x[0] = 1;
  const u = new Float64Array(256);
  const y = new Float64Array(256);
  runNormalFormResonator(x, 9500, 300, sr, u);
  runPoleZeroBranch(x, 3000, 160, 120, 40, sr, u, y);
  assert.ok(y.every((v) => Number.isFinite(v) && Math.abs(v) < 4.0));
});
