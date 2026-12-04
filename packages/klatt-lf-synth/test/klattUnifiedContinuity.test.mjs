import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PRINCIPLES,
  runNormalFormResonator,
  runPoleZeroBranch,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import { generateGlottalSource } from '../dist/dsp/glottalLf.js';
import { runKlattTiltFilter } from '../dist/dsp/resonators.js';
import { applyFrameRmsLeveling } from '../dist/dsp/mastering.js';

function spectralCentroid(pcm, t0, t1, sr) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  const nfft = 512;
  const half = (nfft >> 1) + 1;
  const acc = new Float64Array(half);
  for (let st = i0; st + nfft <= i1; st += 128) {
    for (let k = 1; k < half; k++) {
      let re = 0;
      let im = 0;
      const ang = (-2 * Math.PI * k) / nfft;
      for (let i = 0; i < nfft; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1));
        const v = pcm[st + i] * w;
        re += v * Math.cos(ang * i);
        im += v * Math.sin(ang * i);
      }
      acc[k] += re * re + im * im;
    }
  }
  const df = sr / nfft;
  let num = 0;
  let den = 0;
  for (let k = 1; k < half; k++) {
    num += k * df * acc[k];
    den += acc[k];
  }
  return den > 1e-16 ? num / den : 0;
}

test('DEFAULT_PRINCIPLES disables legacy post-mix consonant overlay and all-pass phase smearing', () => {
  assert.equal(DEFAULT_PRINCIPLES.unvoicedPostMix, false);
  assert.equal(DEFAULT_PRINCIPLES.allPassPhase, false);
  assert.equal(DEFAULT_PRINCIPLES.openPhaseBreath, true);
  assert.equal(DEFAULT_PRINCIPLES.fastLandmarks, true);
});

test('pitch-synchronous periodBoundary latching, LpFilter1 unity-DC tilt, PoleZero cancellation, and Fujisaki energy scaling', () => {
  const sr = 24000;
  const n = Math.round(0.25 * sr);
  const f0Arr = new Float64Array(n).fill(200.0);
  const avArr = new Float64Array(n);
  const rdArr = new Float64Array(n).fill(0.95);
  for (let i = 0; i < n; i++) {
    avArr[i] = i >= Math.round(0.05 * sr) && i < Math.round(0.20 * sr) ? 0.9 : 0.0;
  }

  const gOut = generateGlottalSource({
    f0Arr,
    avArr,
    rdArr,
    f0Ref: 200.0,
    sr,
    oversample: 4,
    seed: 202604,
  });

  // Unvoiced frames latch every sample; voiced 200 Hz frames latch once per ~120-sample pitch period
  assert.equal(gOut.periodBoundary[10], 1);
  const voicedBoundaries = [];
  for (let i = Math.round(0.07 * sr); i < Math.round(0.18 * sr); i++) {
    if (gOut.periodBoundary[i] !== 0) voicedBoundaries.push(i);
  }
  assert.ok(voicedBoundaries.length >= 18 && voicedBoundaries.length <= 26);
  for (let k = 1; k < voicedBoundaries.length; k++) {
    const gap = voicedBoundaries[k] - voicedBoundaries[k - 1];
    assert.ok(gap >= 116 && gap <= 124, `expected ~120-sample pitch period, got ${gap}`);
  }
  // 50% glottal-cycle modulation alternates between ~1.0 (open) and ~0.5 (closed) when voiced
  let minMod = 2.0;
  let maxMod = 0.0;
  for (let i = Math.round(0.08 * sr); i < Math.round(0.16 * sr); i++) {
    minMod = Math.min(minMod, gOut.glottalMod50[i]);
    maxMod = Math.max(maxMod, gOut.glottalMod50[i]);
  }
  assert.ok(minMod <= 0.52 && maxMod >= 0.98);

  // Unity-DC invariance of LpFilter1(3000 Hz)
  const dcIn = new Float64Array(2000).fill(1.0);
  const dcOut = runKlattTiltFilter(dcIn, 9.5, sr);
  assert.ok(Math.abs(dcOut[1999] - 1.0) < 1e-6);

  // Exact z^-1 cancellation of runPoleZeroBranch when FNZ == FNP and BWZ == BWP
  const sig = new Float64Array(1024);
  for (let i = 0; i < 1024; i++) sig[i] = Math.sin(0.17 * i) + 0.4 * Math.cos(0.63 * i);
  const pzOut = new Float64Array(1024);
  const scratch = new Float64Array(1024);
  runPoleZeroBranch(sig, 500.0, 132.0, 500.0, 132.0, sr, scratch, pzOut, gOut.periodBoundary.subarray(0, 1024));
  let maxErr = 0.0;
  for (let i = 0; i < 1024; i++) maxErr = Math.max(maxErr, Math.abs(pzOut[i] - sig[i]));
  assert.ok(maxErr < 1e-9, `expected exact pole-zero cancellation, got maxErr=${maxErr}`);

  // Fujisaki downward-jump state scaling prevents stored energy explosion on rapid formant drop
  const excite = new Float64Array(1200);
  for (let i = 0; i < 600; i++) excite[i] = Math.sin((2 * Math.PI * 1800 * i) / sr);
  const fDrop = new Float64Array(1200);
  for (let i = 0; i < 1200; i++) fDrop[i] = i < 600 ? 1800.0 : 420.0;
  const pbAll = new Uint8Array(1200).fill(1);
  const resOut = new Float64Array(1200);
  runNormalFormResonator(excite, fDrop, 80.0, sr, resOut, null, null, 0.0, pbAll);
  let prePeak = 0;
  let postPeak = 0;
  for (let i = 300; i < 600; i++) prePeak = Math.max(prePeak, Math.abs(resOut[i]));
  for (let i = 602; i < 900; i++) postPeak = Math.max(postPeak, Math.abs(resOut[i]));
  assert.ok(postPeak < prePeak * 0.85, `expected damped post-drop ring (${postPeak} < 0.85 * ${prePeak})`);
});

test('same-mouth coarticulation: parallel consonants and cascade AH track live vocal-tract formants without closure chopping', () => {
  const sr = 24000;
  const makeCvPlan = (f1, f2, f3, f4) => ({
    duration: 0.34,
    voice: 'female',
    f0Ref: 220,
    vtScale: 1.0,
    seed: 101,
    noiseFloorDb: null,
    knots: [
      { t: 0.0, f0: 220, av: 0.0, ah: 0.0, f1, f2, f3, f4 },
      { t: 0.05, f0: 220, av: 0.0, ah: 0.36, f1, f2, f3, f4 },
      { t: 0.13, f0: 220, av: 0.0, ah: 0.36, f1, f2, f3, f4 },
      { t: 0.16, f0: 220, av: 0.9, ah: 0.0, f1, f2, f3, f4 },
      { t: 0.30, f0: 215, av: 0.88, ah: 0.0, f1, f2, f3, f4 },
      { t: 0.34, f0: 212, av: 0.0, ah: 0.0, f1, f2, f3, f4 },
    ],
    landmarks: [0.15],
    stopClosures: [{ start: 0.01, end: 0.045 }],
    consonants: [
      {
        kind: 'burst',
        start: 0.043,
        end: 0.053,
        bpLow: 1100,
        bpHigh: 6800,
        peak1: 2400,
        peak2: 4600,
        ampRel: 0.28,
        burstPeakMul: 1.15,
      },
      {
        kind: 'fricative',
        useJetModel: true,
        start: 0.055,
        end: 0.135,
        bpLow: 1500,
        bpHigh: 7800,
        peak1: 3100,
        peak2: 5200,
        ampRel: 0.18,
      },
    ],
  });

  const outI = synthesizeFromPlan(makeCvPlan(310, 2650, 3320, 4180), { sampleRate: sr });
  const outU = synthesizeFromPlan(makeCvPlan(330, 880, 2420, 3720), { sampleRate: sr });

  const centI = spectralCentroid(outI.pcm, 0.06, 0.13, sr);
  const centU = spectralCentroid(outU.pcm, 0.06, 0.13, sr);
  assert.ok(
    centI > centU + 160,
    `expected parallel fricative + cascade AH before /i/ to have higher centroid than before /u/ (${centI.toFixed(0)} vs ${centU.toFixed(0)} Hz)`
  );

  // Release burst overlapping closure end (0.043..0.053) is NOT chopped by oral stop-closure mask
  let burstPeak = 0;
  for (let i = Math.floor(0.043 * sr); i < Math.ceil(0.053 * sr); i++) {
    burstPeak = Math.max(burstPeak, Math.abs(outI.pcm[i]));
  }
  assert.ok(burstPeak > 0.04, `expected unchopped release burst at stop closure release, got peak=${burstPeak.toFixed(4)}`);
});

test('zero artificial 12.7 ms slapback delay and zero early-reflection comb echoes', () => {
  const sr = 24000;
  const out = synthesizeFromPlan(
    {
      duration: 0.26,
      voice: 'female',
      f0Ref: 220,
      vtScale: 1.0,
      seed: 77,
      noiseFloorDb: null,
      knots: [
        { t: 0.0, f0: 220, av: 0.0, f1: 500, f2: 1500, f3: 2500, f4: 3800 },
        { t: 0.08, f0: 220, av: 0.0, f1: 500, f2: 1500, f3: 2500, f4: 3800 },
        { t: 0.10, f0: 220, av: 0.9, f1: 500, f2: 1500, f3: 2500, f4: 3800 },
        { t: 0.16, f0: 220, av: 0.9, f1: 500, f2: 1500, f3: 2500, f4: 3800 },
        { t: 0.165, f0: 220, av: 0.0, f1: 500, f2: 1500, f3: 2500, f4: 3800 },
        { t: 0.26, f0: 220, av: 0.0, f1: 500, f2: 1500, f3: 2500, f4: 3800 },
      ],
      landmarks: [0.09, 0.162],
      stopClosures: [],
      consonants: [
        {
          kind: 'burst',
          start: 0.02,
          end: 0.026,
          bpLow: 1600,
          bpHigh: 7200,
          peak1: 3400,
          peak2: 5400,
          ampRel: 0.35,
          burstPeakMul: 1.4,
        },
      ],
    },
    { sampleRate: sr }
  );

  let mainBurstPeak = 0;
  for (let i = Math.floor(0.02 * sr); i < Math.ceil(0.03 * sr); i++) {
    mainBurstPeak = Math.max(mainBurstPeak, Math.abs(out.pcm[i]));
  }
  // Check 12.7 ms slapback window (0.036..0.046s): must be completely silent (< -50 dB)
  let slapPeak = 0;
  for (let i = Math.floor(0.036 * sr); i < Math.ceil(0.046 * sr); i++) {
    slapPeak = Math.max(slapPeak, Math.abs(out.pcm[i]));
  }
  assert.ok(
    slapPeak < mainBurstPeak * 0.003,
    `expected zero 12.7ms consonant slapback echo, got ratio=${(slapPeak / mainBurstPeak).toFixed(5)}`
  );

  // Check post-vowel comb echo window (0.195..0.24s, 30+ ms after vowel cutoff)
  let vowelPeak = 0;
  for (let i = Math.floor(0.11 * sr); i < Math.ceil(0.15 * sr); i++) {
    vowelPeak = Math.max(vowelPeak, Math.abs(out.pcm[i]));
  }
  let echoPeak = 0;
  for (let i = Math.floor(0.205 * sr); i < Math.ceil(0.245 * sr); i++) {
    echoPeak = Math.max(echoPeak, Math.abs(out.pcm[i]));
  }
  assert.ok(
    echoPeak < vowelPeak * 0.004,
    `expected zero early-reflection comb echo after vowel offset, got ratio=${(echoPeak / vowelPeak).toFixed(5)}`
  );
});

test('static whole-utterance active-voiced RMS normalization applies pure scalar gain with zero envelope pumping', () => {
  const sr = 24000;
  const n = sr; // 1.0 s
  const sig = new Float64Array(n);
  const avArr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = t < 0.45 ? 0.08 : t > 0.55 ? 0.025 : 0.0;
    avArr[i] = env > 0 ? 0.85 : 0.0;
    sig[i] = env * Math.sin((2 * Math.PI * 220 * i) / sr);
  }
  const orig = Float64Array.from(sig);
  applyFrameRmsLeveling(sig, sr, new Float64Array(n), new Float64Array(n), avArr);

  const gLoud = sig[Math.round(0.20 * sr)] / orig[Math.round(0.20 * sr)];
  const gQuiet = sig[Math.round(0.75 * sr)] / orig[Math.round(0.75 * sr)];
  const driftDb = Math.abs(20 * Math.log10(gLoud / gQuiet));
  assert.ok(driftDb < 0.01, `expected pure scalar utterance gain (<0.01 dB drift), got ${driftDb.toFixed(5)} dB`);
});
