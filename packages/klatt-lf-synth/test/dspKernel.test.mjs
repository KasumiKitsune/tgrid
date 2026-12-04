import test from 'node:test';
import assert from 'node:assert/strict';

import * as rootPkg from 'klatt-lf-synth';
import {
  DEFAULT_PRINCIPLES,
  MAX_SYNTH_DURATION_SEC,
  runNormalFormResonator,
  runPoleZeroBranch,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import { compileMandarinUtterance } from 'klatt-lf-synth/frontends';

test('root package entrypoint re-exports core /dsp and /frontends symbols without pinyin-pro', () => {
  assert.equal(rootPkg.synthesizeFromPlan, synthesizeFromPlan);
  assert.equal(rootPkg.runNormalFormResonator, runNormalFormResonator);
  assert.equal(rootPkg.runPoleZeroBranch, runPoleZeroBranch);
  assert.equal(rootPkg.DEFAULT_PRINCIPLES, DEFAULT_PRINCIPLES);
  assert.equal(rootPkg.MAX_SYNTH_DURATION_SEC, MAX_SYNTH_DURATION_SEC);
  assert.equal(rootPkg.compileMandarinUtterance, compileMandarinUtterance);
  assert.equal(typeof rootPkg.compileMultilingualUtterance, 'function');
  assert.equal('resolveUtteranceInput' in rootPkg, false);
});

test('Mandarin compilation + DSP synthesis smoke check produces finite non-empty PCM and monotonic boundaries', () => {
  const compiled = compileMandarinUtterance('ba1 pa1', { voice: 'female' });
  const synth = synthesizeFromPlan(compiled.plan, { sampleRate: 24000 });
  assert.ok(synth.pcm instanceof Float32Array && synth.pcm.length > 2000);
  assert.ok(Number.isFinite(synth.duration) && synth.duration > 0.2);
  assert.equal(synth.sampleRate, 24000);
  assert.equal(synth.curves.times.length, synth.curves.f0.length);
  assert.equal(synth.curves.times.length, synth.curves.f1.length);

  // Resonator direct smoke check
  const n = 256;
  const x = new Float64Array(n);
  x[0] = 1.0;
  const out = new Float64Array(n);
  const res = runNormalFormResonator(x, 500, 80, 24000, out);
  assert.equal(res, out);
  assert.ok(out.every((v) => Number.isFinite(v)));
  assert.ok(out.some((v) => Math.abs(v) > 1e-4));
});

test('dspKernel safety: bounded runPoleZeroBranch, voiceless breath gate, duration cap, NaN/f0Ref guard, and -33 dB ambient noise', () => {
  for (const sr of [44100, 96000]) {
    const n = Math.round(sr * 0.05);
    const nyqX = new Float64Array(n);
    for (let i = 0; i < n; i++) nyqX[i] = i % 2 === 0 ? 1.0 : -1.0;
    const uBuf = new Float64Array(n);
    const out = new Float64Array(n);
    runPoleZeroBranch(nyqX, 2500, 150, 110, 35, sr, uBuf, out);
    let maxNyq = 0;
    for (let i = 0; i < n; i++) {
      assert.ok(Number.isFinite(out[i]));
      maxNyq = Math.max(maxNyq, Math.abs(out[i]));
    }
    const nyqDb = 20 * Math.log10(Math.max(1e-12, maxNyq));
    assert.ok(nyqDb < 12.0, `runPoleZeroBranch Nyquist gain must stay bounded, got ${nyqDb.toFixed(2)} dB`);
  }

  // Pure voiceless breath must not be boosted 40x
  const breathSynth = synthesizeFromPlan(
    {
      duration: 0.3,
      voice: 'female',
      f0Ref: 220,
      vtScale: 1.0,
      seed: 7,
      noiseFloorDb: null,
      knots: [
        { t: 0, f0: 220, av: 0, ah: 0.06, rd: 1.3, f1: 500, f2: 1500, f3: 2600, f4: 3800 },
        { t: 0.3, f0: 220, av: 0, ah: 0.06, rd: 1.3, f1: 500, f2: 1500, f3: 2600, f4: 3800 },
      ],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: 24000 }
  );
  let sq = 0;
  for (let i = 0; i < breathSynth.pcm.length; i++) sq += breathSynth.pcm[i] * breathSynth.pcm[i];
  const rms = Math.sqrt(sq / breathSynth.pcm.length);
  assert.ok(rms < 0.05, `Pure voiceless breath RMS too loud: ${rms}`);

  // Duration cap + NaN/f0Ref<=0 guard
  const guarded = synthesizeFromPlan(
    {
      duration: 999,
      voice: 'male',
      f0Ref: -10,
      vtScale: NaN,
      seed: 1,
      noiseFloorDb: NaN,
      knots: [{ t: 0, f0: NaN, av: 0.8, rd: NaN, f1: NaN, f2: 1500, f3: 2600, f4: 3800 }],
      landmarks: [],
      stopClosures: [],
      consonants: [],
    },
    { sampleRate: 16000 }
  );
  assert.equal(guarded.duration, MAX_SYNTH_DURATION_SEC);
  assert.ok(guarded.pcm.every((v) => Number.isFinite(v)));

  // Ambient noise floor -33 dB must be genuinely louder than -48 dB
  const compiled = compileMandarinUtterance('ba1', { voice: 'female' });
  const sQuiet = synthesizeFromPlan({ ...compiled.plan, noiseFloorDb: -48 }, { sampleRate: 24000 });
  const sAmb = synthesizeFromPlan({ ...compiled.plan, noiseFloorDb: -33 }, { sampleRate: 24000 });
  const silN = Math.round(0.03 * 24000);
  /** @param {Float32Array} arr */
  const rmsHead = (arr) => {
    let s = 0;
    for (let i = 0; i < silN; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / silN);
  };
  const diffDb = 20 * Math.log10(rmsHead(sAmb.pcm) / Math.max(1e-12, rmsHead(sQuiet.pcm)));
  assert.ok(diffDb > 10.0, `Expected -33 dB ambient to exceed -48 dB by >10 dB, got ${diffDb.toFixed(1)} dB`);
});
