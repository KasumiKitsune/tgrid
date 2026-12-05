import test from 'node:test';
import assert from 'node:assert/strict';

import {
  midiToHz,
  parseSingingDsl,
  compileSingingScore,
  sing,
} from 'klatt-lf-synth/singing';
import { singAsync } from 'klatt-lf-synth/browser';

function biquadCoeffsHPF(fc, sr, q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * fc) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + c) / (2 * a0),
    b1: -(1 + c) / a0,
    b2: (1 + c) / (2 * a0),
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

function biquadCoeffsLPF(fc, sr, q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * fc) / sr;
  const c = Math.cos(w0);
  const s = Math.sin(w0);
  const alpha = s / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - c) / (2 * a0),
    b1: (1 - c) / a0,
    b2: (1 - c) / (2 * a0),
    a1: (-2 * c) / a0,
    a2: (1 - alpha) / a0,
  };
}

function applyBiquad(sig, { b0, b1, b2, a1, a2 }) {
  const out = new Float64Array(sig.length);
  let z1 = 0;
  let z2 = 0;
  for (let i = 0; i < sig.length; i++) {
    const x = sig[i];
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    out[i] = y;
  }
  return out;
}

function slicePcm(pcm, sr, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  return pcm.subarray(i0, Math.max(i0 + 1, i1));
}

function computeRms(sig) {
  if (!sig || sig.length === 0) return 0;
  let sq = 0;
  for (let i = 0; i < sig.length; i++) {
    sq += sig[i] * sig[i];
  }
  return Math.sqrt(sq / sig.length);
}

function computeBandRms(pcm, sr, t0, t1, fLow, fHigh) {
  const padSec = 0.008;
  const startSec = Math.max(0, t0 - padSec);
  const iStart = Math.floor(startSec * sr);
  const iMeasure0 = Math.max(iStart, Math.floor(t0 * sr));
  const iMeasure1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  if (iMeasure1 <= iMeasure0 + 2) return 0;
  let buf = new Float64Array(iMeasure1 - iStart);
  for (let i = 0; i < buf.length; i++) {
    buf[i] = pcm[iStart + i];
  }
  const hp = biquadCoeffsHPF(fLow, sr);
  const lp = biquadCoeffsLPF(Math.min(fHigh, 0.48 * sr), sr);
  buf = applyBiquad(applyBiquad(buf, hp), hp);
  buf = applyBiquad(applyBiquad(buf, lp), lp);
  const offset = iMeasure0 - iStart;
  return computeRms(buf.subarray(offset));
}

function computeSpectralCentroid(sig, sr, fMin, fMax) {
  const n = sig.length;
  if (n < 16) return 0;
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    win[i] = sig[i] * w;
  }
  let weightedSum = 0;
  let magSum = 0;
  const df = 50;
  for (let f = fMin; f <= fMax; f += df) {
    let re = 0;
    let im = 0;
    const omega = (2 * Math.PI * f) / sr;
    for (let i = 0; i < n; i++) {
      re += win[i] * Math.cos(omega * i);
      im -= win[i] * Math.sin(omega * i);
    }
    const power = re * re + im * im;
    weightedSum += f * power;
    magSum += power;
  }
  return magSum > 1e-12 ? weightedSum / magSum : 0;
}

test('Japanese voiced affricates (ざ/じ/じょ/ず/ぜ/ぞ vs だ/で) & せんぼんざくら 154 BPM velar く burst clarity', () => {
  const sr = 24000;

  // 1. Word-initial voiced alveolar affricate ざ [dza] vs voiced alveolar stop だ [da]
  const zaRes = sing({ bpm: 100, lang: 'ja', voice: 'female', notes: [{ lyric: 'ざ', pitch: 'A4', beats: 1 }] }, { sampleRate: sr, seed: 42 });
  const daRes = sing({ bpm: 100, lang: 'ja', voice: 'female', notes: [{ lyric: 'だ', pitch: 'A4', beats: 1 }] }, { sampleRate: sr, seed: 42 });

  const zaSyl = zaRes.groundTruth.syllables[0];
  const daSyl = daRes.groundTruth.syllables[0];

  assert.ok(
    zaRes.plan.consonants.some((c) => c.kind === 'affricate'),
    'ざ must emit kind="affricate" frication descriptor into plan.consonants'
  );
  assert.ok(
    zaRes.groundTruth.phones.some((p) => p.text === 'dz' && p.role === 'voiced_affricate'),
    'ざ must label pre-utterance consonant as voiced_affricate "dz"'
  );

  const zaHfRms = computeBandRms(zaRes.pcm, sr, zaSyl.xmin, zaSyl.beatTime - 0.003, 3500, 8000);
  const daHfRms = computeBandRms(daRes.pcm, sr, daSyl.xmin, daSyl.beatTime - 0.003, 3500, 8000);
  const zaVsDaRatio = zaHfRms / Math.max(1e-6, daHfRms);
  assert.ok(
    zaVsDaRatio >= 5.0,
    `Expected ざ [dz] 3.5-8 kHz consonant RMS to be >= 5x だ [d], got ${zaVsDaRatio.toFixed(2)}x (${zaHfRms.toFixed(5)} vs ${daHfRms.toFixed(5)})`
  );

  // Verify ざ simultaneously preserves voiced fundamental energy (av > 0 & low-frequency voice bar/glottal F0)
  const zaVoicingRms = computeBandRms(zaRes.pcm, sr, zaSyl.xmin + 0.003, zaSyl.beatTime - 0.002, 120, 750);
  assert.ok(
    zaVoicingRms > 0.012,
    `ざ [dz] consonant must preserve voiced fundamental energy alongside sibilant frication, got low-band RMS=${zaVoicingRms.toFixed(5)}`
  );
  const zaConsKnots = zaRes.plan.knots.filter((k) => k.t > zaSyl.xmin + 0.002 && k.t < zaSyl.beatTime - 0.001);
  assert.ok(
    zaConsKnots.length >= 2 && zaConsKnots.every((k) => k.av > 0.30),
    'All knots inside ざ [dz] closure & release must maintain active vocal-fold voicing (av > 0.30)'
  );

  // 2. Voiced alveolo-palatal affricate じ [dʑi] / じょ [dʑo] vs voiced stop で [de] + place contrast (dz vs dʑ)
  const jiRes = sing({ bpm: 100, lang: 'ja', voice: 'female', notes: [{ lyric: 'じ', pitch: 'A4', beats: 1 }] }, { sampleRate: sr, seed: 42 });
  const joRes = sing({ bpm: 100, lang: 'ja', voice: 'female', notes: [{ lyric: 'じょ', pitch: 'A4', beats: 1 }] }, { sampleRate: sr, seed: 42 });
  const deRes = sing({ bpm: 100, lang: 'ja', voice: 'female', notes: [{ lyric: 'で', pitch: 'A4', beats: 1 }] }, { sampleRate: sr, seed: 42 });

  const jiSyl = jiRes.groundTruth.syllables[0];
  const joSyl = joRes.groundTruth.syllables[0];
  const deSyl = deRes.groundTruth.syllables[0];

  const jiHfRms = computeBandRms(jiRes.pcm, sr, jiSyl.xmin, jiSyl.beatTime - 0.003, 3500, 8000);
  const deHfRms = computeBandRms(deRes.pcm, sr, deSyl.xmin, deSyl.beatTime - 0.003, 3500, 8000);
  const jiVsDeRatio = jiHfRms / Math.max(1e-6, deHfRms);
  assert.ok(
    jiVsDeRatio >= 5.0,
    `Expected じ [dʑ] 3.5-8 kHz consonant RMS to be >= 5x で [d], got ${jiVsDeRatio.toFixed(2)}x (${jiHfRms.toFixed(5)} vs ${deHfRms.toFixed(5)})`
  );
  const jiVoicingRms = computeBandRms(jiRes.pcm, sr, jiSyl.xmin + 0.003, jiSyl.beatTime - 0.002, 120, 750);
  assert.ok(jiVoicingRms > 0.012, `じ [dʑ] must maintain voiced F0 energy, got ${jiVoicingRms.toFixed(5)}`);

  // Place contrast: alveolar dz (ざ) has higher sibilant spectral centroid than alveolo-palatal dʑ (じょ),
  // whereas dʑ has elevated palatal F2 locus compared to dz!
  const zaRelSlice = slicePcm(zaRes.pcm, sr, zaSyl.xmin + zaSyl.preUtteranceSec * 0.35, zaSyl.beatTime - 0.002);
  const joRelSlice = slicePcm(joRes.pcm, sr, joSyl.xmin + joSyl.preUtteranceSec * 0.35, joSyl.beatTime - 0.002);
  const zaCentroid = computeSpectralCentroid(zaRelSlice, sr, 2800, 9500);
  const joCentroid = computeSpectralCentroid(joRelSlice, sr, 2800, 9500);
  assert.ok(
    zaCentroid > joCentroid + 450,
    `Alveolar dz (ざ) sibilant centroid (${zaCentroid.toFixed(0)} Hz) must exceed alveolo-palatal dʑ (じょ) (${joCentroid.toFixed(0)} Hz)`
  );
  const zaPreF2 = zaRes.plan.knots.find((k) => k.t > zaSyl.xmin + 0.004 && k.t < zaSyl.beatTime)?.f2 ?? 0;
  const joPreF2 = joRes.plan.knots.find((k) => k.t > joSyl.xmin + 0.004 && k.t < joSyl.beatTime)?.f2 ?? 0;
  assert.ok(
    joPreF2 > zaPreF2 + 500,
    `Alveolo-palatal dʑ F2 locus (${joPreF2.toFixed(0)} Hz) must be elevated above alveolar dz (${zaPreF2.toFixed(0)} Hz)`
  );

  // 3. Connected fast-pop phrase "せんぼんざくら" vs "せんぼんだくら" at 154 BPM + intervocalic かぜ
  const senbonZa = sing(
    `@bpm 154 @lang ja @voice female_bright @style pop @leadsilence 0
     0/0.5 R  D4/0.5 せん  F4/0.5 ぼん  G4/0.25 ざ  A4/0.25 く  F4/0.5 ら`,
    { sampleRate: sr, seed: 2026 }
  );
  const senbonDa = sing(
    `@bpm 154 @lang ja @voice female_bright @style pop @leadsilence 0
     0/0.5 R  D4/0.5 せん  F4/0.5 ぼん  G4/0.25 だ  A4/0.25 く  F4/0.5 ら`,
    { sampleRate: sr, seed: 2026 }
  );

  const zaInPhrase = senbonZa.groundTruth.syllables[3];
  const daInPhrase = senbonDa.groundTruth.syllables[3];
  const kuInPhrase = senbonZa.groundTruth.syllables[4];

  const zaPhraseHf = computeBandRms(senbonZa.pcm, sr, zaInPhrase.xmin, zaInPhrase.beatTime - 0.002, 3500, 8000);
  const daPhraseHf = computeBandRms(senbonDa.pcm, sr, daInPhrase.xmin, daInPhrase.beatTime - 0.002, 3500, 8000);
  assert.ok(
    zaPhraseHf / Math.max(1e-6, daPhraseHf) >= 5.0,
    `Post-ん "ざ" in せんぼんざくら must have >= 5x 3.5-8 kHz RMS vs "だ" in せんぼんだくら, got ${(zaPhraseHf / Math.max(1e-6, daPhraseHf)).toFixed(2)}x`
  );

  // Verify く [kɯ] in 154 BPM 16th-note ざくら has crisp burstPeakMul >= 1.6 and audible velar release transient
  const kuBurstDesc = senbonZa.plan.consonants.find(
    (c) => c.kind === 'burst' && c.start >= kuInPhrase.xmin - 1e-3 && c.start <= kuInPhrase.beatTime
  );
  assert.ok(kuBurstDesc && kuBurstDesc.burstPeakMul >= 1.6, 'く [kɯ] must configure crisp velar burstPeakMul >= 1.6');
  const kuMidBandRms = computeBandRms(senbonZa.pcm, sr, kuBurstDesc.start, kuInPhrase.beatTime, 1200, 4800);
  assert.ok(kuMidBandRms > 0.015, `く [kɯ] at 154 BPM must have clear audible velar release energy, got ${kuMidBandRms.toFixed(5)}`);

  // Intervocalic かぜ & にじ + ず/ぜ/ぞ must synthesize smoothly without clipping
  const kazeRes = sing(
    `@bpm 128 @lang ja C4/0.5 か D4/0.5 ぜ E4/0.5 に F4/0.5 じ G4/0.5 ず A4/0.5 ぞ`,
    { sampleRate: sr }
  );
  let maxPeak = 0;
  for (const buf of [zaRes.pcm, jiRes.pcm, senbonZa.pcm, kazeRes.pcm]) {
    for (let i = 0; i < buf.length; i++) {
      const a = Math.abs(buf[i]);
      assert.ok(Number.isFinite(a), 'PCM sample must be finite');
      if (a > maxPeak) maxPeak = a;
    }
  }
  assert.ok(maxPeak < 0.999, `All voiced affricate & fast pop waveforms must stay unclipped, maxPeak=${maxPeak.toFixed(4)}`);
});

test('Single-note Japanese trailing moras: せん/ぼん nasal split & 4-way assimilation, シー/シーン choonpu, and こっ/きっ sokuon hold', () => {
  const sr = 24000;

  // 1. Single-note せん vs せ (D4, 0.5 beats) and ぼん vs ぼ (F4, 0.5 beats)
  const senRes = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'せん', pitch: 'D4', beats: 0.5 }] }, { sampleRate: sr, seed: 7 });
  const seRes = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'せ', pitch: 'D4', beats: 0.5 }] }, { sampleRate: sr, seed: 7 });
  const bonRes = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'ぼん', pitch: 'F4', beats: 0.5 }] }, { sampleRate: sr, seed: 7 });
  const boRes = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'ぼ', pitch: 'F4', beats: 0.5 }] }, { sampleRate: sr, seed: 7 });

  // Duration parity with pure single-mora note
  assert.equal(senRes.pcm.length, seRes.pcm.length, 'せん single note must match せ total sample length');
  assert.equal(bonRes.pcm.length, boRes.pcm.length, 'ぼん single note must match ぼ total sample length');
  assert.ok(Math.abs(senRes.groundTruth.syllables[0].xmax - seRes.groundTruth.syllables[0].xmax) < 1e-6);
  assert.ok(Math.abs(bonRes.groundTruth.syllables[0].xmax - boRes.groundTruth.syllables[0].xmax) < 1e-6);

  for (const [label, withN, pureOral, midi] of [
    ['せん vs せ', senRes, seRes, 62],
    ['ぼん vs ぼ', bonRes, boRes, 65],
  ]) {
    const syl = withN.groundTruth.syllables[0];
    const vowelPh = withN.groundTruth.phones.find((p) => p.role === 'vowel');
    const nasalPh = withN.groundTruth.phones.find((p) => p.role === 'moraic_nasal');
    assert.ok(vowelPh && nasalPh, `${label}: expected both core vowel and trailing moraic_nasal phones`);

    const rimeDur = syl.xmax - syl.beatTime;
    const vowelFrac = (vowelPh.xmax - vowelPh.xmin) / rimeDur;
    const nasalDur = nasalPh.xmax - nasalPh.xmin;
    assert.ok(
      vowelFrac >= 0.64 && vowelFrac <= 0.74,
      `${label}: core vowel fraction expected in ~65%-72%, got ${(vowelFrac * 100).toFixed(1)}%`
    );
    assert.ok(
      nasalDur >= 0.032 && nasalDur <= 0.122,
      `${label}: trailing moraic nasal expected in 32-120 ms, got ${(nasalDur * 1000).toFixed(1)} ms`
    );

    // Verify continuous pitched voicing on nasal tail at same target MIDI
    const tailMidT = nasalPh.xmin + nasalDur * 0.45;
    const f0Idx = withN.curves.times.findIndex((t) => t >= tailMidT);
    const tailF0 = withN.curves.f0[f0Idx];
    const centsErr = Math.abs(1200 * Math.log2(tailF0 / midiToHz(midi)));
    assert.ok(centsErr < 25, `${label}: nasal tail must sustain note pitch within 25c, got ${tailF0} Hz (${centsErr.toFixed(1)}c)`);

    // Verify spectral distinction in tail segment: nasal murmur boosts low H1 band (220-440 Hz)
    // relative to oral F1/F2 mid band (620-2500 Hz) compared to pure oral vowel tail!
    const tTail0 = nasalPh.xmin + 0.010;
    const tTail1 = nasalPh.xmax - 0.015;
    const nasLow = computeBandRms(withN.pcm, sr, tTail0, tTail1, 220, 440);
    const nasMid = computeBandRms(withN.pcm, sr, tTail0, tTail1, 620, 2500);
    const oralLow = computeBandRms(pureOral.pcm, sr, tTail0, tTail1, 220, 440);
    const oralMid = computeBandRms(pureOral.pcm, sr, tTail0, tTail1, 620, 2500);
    const nasLowToMid = nasLow / Math.max(1e-5, nasMid);
    const oralLowToMid = oralLow / Math.max(1e-5, oralMid);
    assert.ok(
      nasLow > 0.02,
      `${label}: nasal tail must remain clearly voiced (lowRms=${nasLow.toFixed(4)})`
    );
    assert.ok(
      nasLowToMid > oralLowToMid * 1.45,
      `${label}: nasal tail low/mid ratio (${nasLowToMid.toFixed(2)}) must be markedly higher than pure oral tail (${oralLowToMid.toFixed(2)})`
    );
  }

  // 2. Place assimilation of single-note trailing ん ([m] before b/p/m, [ŋ] before k/g, [n] before z/d/t/n/r/s, [ɴ] final/prevocalic)
  const assimComp = compileSingingScore(`
    @bpm 120 @lang ja @voice female
    D4/0.5 せん  F4/0.5 ぼん  G4/0.5 ざ  A4/0.5 かん  G4/0.5 が  F4/0.5 じゃん  E4/0.5 あ  D4/1 シーン
  `);
  const moraicNasals = assimComp.groundTruth.phones
    .filter((p) => p.role === 'moraic_nasal')
    .map((p) => p.text);
  assert.deepEqual(
    moraicNasals,
    ['m', 'n', 'ŋ', 'ɴ', 'ɴ'],
    'Trailing ん must assimilate to [m] before ぼ, [n] before ざ, [ŋ] before が, and [ɴ] before vowel あ / phrase-end'
  );

  // 3. Katakana choonpu シー & シーン sustain smoothly without dropping characters
  const shiiRes = sing({ bpm: 120, lang: 'ja', notes: [{ lyric: 'シー', pitch: 'A4', beats: 1.0 }] }, { sampleRate: sr });
  assert.equal(shiiRes.groundTruth.syllables[0].text, 'シー');
  const shiiVowel = shiiRes.groundTruth.phones.find((p) => p.role === 'vowel');
  assert.ok(shiiVowel && shiiVowel.xmax - shiiVowel.xmin > 0.48, 'シー must sustain core [i] across full 1-beat note');

  // 4. Single-note trailing sokuon こっ / きっ: 65%-75% core vowel + 22-80 ms clean silent closure hold
  const koqRes = sing({
    bpm: 120,
    lang: 'ja',
    voice: 'female',
    notes: [
      { lyric: 'こっ', pitch: 'G4', beats: 0.5 },
      { lyric: 'きっ', pitch: 'A4', beats: 0.5 },
      { lyric: 'と', pitch: 'B4', beats: 0.5 },
    ],
  }, { sampleRate: sr });

  const koqSyl = koqRes.groundTruth.syllables[0];
  const koqVowel = koqRes.groundTruth.phones.find(
    (p) => p.role === 'vowel' && Math.abs(p.xmin - koqSyl.beatTime) < 2e-3
  );
  const koqHold = koqRes.groundTruth.phones.find(
    (p) => p.role === 'sokuon_closure' && p.xmin >= koqSyl.beatTime && p.xmax <= koqSyl.xmax + 2e-3
  );
  assert.ok(koqVowel && koqHold, 'こっ must emit core vowel followed by sokuon_closure Q');

  const koqRimeDur = koqSyl.xmax - koqSyl.beatTime;
  const koqVowelFrac = (koqVowel.xmax - koqVowel.xmin) / koqRimeDur;
  const koqHoldDur = koqHold.xmax - koqHold.xmin;
  assert.ok(
    koqVowelFrac >= 0.64 && koqVowelFrac <= 0.76,
    `こっ core vowel fraction expected in 65%-75%, got ${(koqVowelFrac * 100).toFixed(1)}%`
  );
  assert.ok(
    koqHoldDur >= 0.022 && koqHoldDur <= 0.080,
    `こっ sokuon hold expected in 22-80 ms, got ${(koqHoldDur * 1000).toFixed(1)} ms`
  );

  const koqCoreRms = computeRms(slicePcm(koqRes.pcm, sr, koqVowel.xmin + 0.015, koqVowel.xmax - 0.015));
  const koqSilentRms = computeRms(slicePcm(koqRes.pcm, sr, koqHold.xmin + 0.008, koqHold.xmax - 0.003));
  assert.ok(
    koqCoreRms > 0.08 && koqSilentRms < koqCoreRms * 0.03,
    `こっ sokuon hold must be clean silent closure (holdRms=${koqSilentRms.toFixed(5)} vs vowelRms=${koqCoreRms.toFixed(4)})`
  );
});

test('leadSilenceSec: 0 / @leadsilence 0 exact beat grid alignment (154 BPM Beat 4 = 1.558442s) & 0.145s default parity', async () => {
  const bpm = 154;
  const expectedBeat4 = 4.0 * (60.0 / bpm); // 1.5584415584... s

  // 1. Default omitted leadSilenceSec preserves exact legacy 0.145s offset
  const defaultComp = compileSingingScore(`
    @bpm 154 @lang ja @voice female
    0/3.5 R  0/0.5 br  D4/0.5 せん  F4/0.5 ぼん  G4/0.25 ざ  A4/0.25 く  F4/0.5 ら
  `);
  assert.ok(Math.abs(defaultComp.groundTruth.syllables[0].beatTime - 0.145) < 1e-6);
  assert.ok(Math.abs(defaultComp.groundTruth.syllables[2].beatTime - (0.145 + expectedBeat4)) < 1e-6);

  // 2. DSL @leadsilence 0 & @tailsilence 0.08 places Beat 0 at 0.000s and Beat 4 vowel onset at 1.558442s
  const dslZero = `
    @bpm 154 @lang ja @voice female @leadsilence 0 @tailsilence 0.08
    0/3.5 R  0/0.5 br  D4/0.5 せん  F4/0.5 ぼん  G4/0.25 ざ  A4/0.25 く  F4/0.5 ら
  `;
  const parsedZero = parseSingingDsl(dslZero);
  assert.equal(parsedZero.leadSilenceSec, 0);
  assert.equal(parsedZero.tailSilenceSec, 0.08);

  const zeroSync = sing(dslZero, { sampleRate: 24000, seed: 20261204 });
  const zeroSyls = zeroSync.groundTruth.syllables;
  assert.equal(zeroSyls[0].beatTime, 0.0, 'Beat 0 must map to exact t = 0.000s');
  assert.ok(
    Math.abs(zeroSyls[2].beatTime - expectedBeat4) < 1e-6,
    `Beat 4.0 at 154 BPM must land at exact ${expectedBeat4.toFixed(6)}s, got ${zeroSyls[2].beatTime.toFixed(6)}s`
  );
  // Pre-utterance consonant 's' of せん starts before 1.558442s, and vowel 'e' starts AT 1.558442s!
  assert.ok(zeroSyls[2].xmin < expectedBeat4 - 0.020, 'Pre-utterance consonant must precede Beat 4.0');
  const beat4Vowel = zeroSync.groundTruth.phones.find(
    (p) => p.role === 'vowel' && Math.abs(p.xmin - expectedBeat4) < 1e-3
  );
  assert.ok(beat4Vowel, 'Beat 4.0 vowel phone onset must align strictly with 1.558442s');

  // 3. SingOptions.leadSilenceSec & singAsync() forwarding + bit-exact PCM parity
  const dslWithoutDirective = `
    @bpm 154 @lang ja @voice female
    0/3.5 R  0/0.5 br  D4/0.5 せん  F4/0.5 ぼん  G4/0.25 ざ  A4/0.25 く  F4/0.5 ら
  `;
  const zeroAsync = await singAsync(dslWithoutDirective, {
    sampleRate: 24000,
    seed: 20261204,
    leadSilenceSec: 0,
    tailSilenceSec: 0.08,
  });
  assert.equal(zeroAsync.pcm.length, zeroSync.pcm.length);
  for (let i = 0; i < zeroSync.pcm.length; i++) {
    assert.equal(zeroAsync.pcm[i], zeroSync.pcm[i], `singAsync vs sing PCM mismatch at sample ${i}`);
  }

  // 4. Singing note with initial consonant directly at Beat 0 with leadSilenceSec: 0:
  // clips only Note 0 pre-zero lead without shifting Beats 1..N!
  const beat0ConsComp = compileSingingScore({
    bpm: 154,
    lang: 'ja',
    leadSilenceSec: 0,
    tailSilenceSec: 0,
    notes: [
      { lyric: 'ざ', pitch: 'G4', beats: 1 },
      { lyric: 'く', pitch: 'A4', beats: 1 },
      { lyric: 'ら', pitch: 'B4', beats: 1 },
    ],
  });
  const b0Syls = beat0ConsComp.groundTruth.syllables;
  const secPerBeat = 60.0 / 154.0;
  assert.equal(b0Syls[0].xmin, 0.0, 'Note 0 xmin must be clipped cleanly at t = 0.0');
  assert.equal(b0Syls[0].beatTime, 0.0, 'Note 0 beatTime must stay at 0.0');
  assert.ok(Math.abs(b0Syls[1].beatTime - secPerBeat) < 1e-6, 'Beat 1 must stay locked to 1 * (60/154)');
  assert.ok(Math.abs(b0Syls[2].beatTime - 2 * secPerBeat) < 1e-6, 'Beat 2 must stay locked to 2 * (60/154)');
  assert.ok(Math.abs(beat0ConsComp.groundTruth.duration - 3 * secPerBeat) < 1e-6, 'Zero lead & tail silence must match exact 3-beat duration');
});

test('Consonant compression floor (0.35x at high consonantVelocity), 97.4ms short-note agility, & fast-pop voiceless clarity', () => {
  // 1. consonantVelocity: 2.5 vs 1.0 breaks past old 0.55x floor (achieving < 0.48x) across ja, zh, and en
  for (const [lang, lyric] of [
    ['ja', 'さ'],
    ['ja', 'ざ'],
    ['zh', '春'],
    ['en', 'star'],
  ]) {
    const comp1 = compileSingingScore({
      bpm: 96,
      lang,
      notes: [
        { pitch: null, beats: 1 },
        { lyric, pitch: 'G4', beats: 1, consonantVelocity: 1.0 },
      ],
    });
    const comp25 = compileSingingScore({
      bpm: 96,
      lang,
      notes: [
        { pitch: null, beats: 1 },
        { lyric, pitch: 'G4', beats: 1, consonantVelocity: 2.5 },
      ],
    });
    const pre1 = comp1.groundTruth.syllables[1].preUtteranceSec;
    const pre25 = comp25.groundTruth.syllables[1].preUtteranceSec;
    const ratio = pre25 / pre1;
    assert.ok(
      ratio < 0.48 && ratio >= 0.34,
      `${lang} "${lyric}": consonantVelocity=2.5/1.0 ratio expected in [0.34, 0.48), got ${ratio.toFixed(3)} (${(pre25 * 1000).toFixed(1)}ms vs ${(pre1 * 1000).toFixed(1)}ms)`
    );
    assert.ok(
      pre25 >= 0.018,
      `${lang} "${lyric}": compressed single/cluster consonant must respect >= 18ms safety floor, got ${(pre25 * 1000).toFixed(1)}ms`
    );
  }

  // Verify affricate frication release segment stays >= 14ms even under extreme compression
  const fastAff = compileSingingScore({
    bpm: 154,
    lang: 'ja',
    notes: [
      { pitch: null, beats: 0.5 },
      { lyric: 'ざ', pitch: 'G4', beats: 0.25, consonantVelocity: 2.5 },
    ],
  });
  const affDesc = fastAff.plan.consonants.find((c) => c.kind === 'affricate');
  assert.ok(
    affDesc && affDesc.end - affDesc.start >= 0.014,
    `Compressed affricate frication release must remain >= 14ms, got ${affDesc ? ((affDesc.end - affDesc.start) * 1000).toFixed(1) : 0}ms`
  );

  // 2. Auto short-note agility at default consonantVelocity = 1.0 on 154 BPM 16th notes (97.4 ms)
  const shortRun = compileSingingScore({
    bpm: 154, // 0.25 beat = 97.4 ms (< 0.22s agility window)
    lang: 'ja',
    style: 'pop',
    notes: [
      { pitch: null, beats: 0.5 },
      { lyric: 'さ', pitch: 'G4', beats: 0.25 },
      { lyric: 'く', pitch: 'A4', beats: 0.25 },
      { lyric: 'ら', pitch: 'B4', beats: 0.25 },
    ],
  });
  const med220Run = compileSingingScore({
    bpm: 135, // 0.50 beat = 222.2 ms (just above 0.22s threshold)
    lang: 'ja',
    style: 'ballad',
    notes: [
      { pitch: null, beats: 0.5 },
      { lyric: 'さ', pitch: 'G4', beats: 0.5 },
      { lyric: 'く', pitch: 'A4', beats: 0.5 },
      { lyric: 'ら', pitch: 'B4', beats: 0.5 },
    ],
  });

  const shortKu = shortRun.groundTruth.syllables[2];
  const medKu = med220Run.groundTruth.syllables[2];
  assert.ok(
    shortKu.preUtteranceSec < medKu.preUtteranceSec * 0.65 && shortKu.preUtteranceSec >= 0.019,
    `97.4ms short note must auto-tighten consonant lead (${(shortKu.preUtteranceSec * 1000).toFixed(1)}ms vs 222ms note ${(medKu.preUtteranceSec * 1000).toFixed(1)}ms)`
  );

  const shortConsShare = shortKu.preUtteranceSec / (shortKu.xmax - shortKu.xmin);
  const medConsShare = medKu.preUtteranceSec / (medKu.xmax - medKu.xmin);
  assert.ok(
    shortConsShare < medConsShare && shortConsShare < 0.25,
    `97.4ms short-note consonant share (${(shortConsShare * 100).toFixed(1)}%) must be tighter than 222ms un-tightened note (${(medConsShare * 100).toFixed(1)}%) and < 25%`
  );

  // 3. Fast-pop voiceless consonant clarity lift (+1.2 ~ +1.6 dB over slow ballad)
  const fastSaFric = shortRun.plan.consonants.find((c) => c.kind === 'fricative' && c.start < shortRun.groundTruth.syllables[1].beatTime);
  const slowSaFric = med220Run.plan.consonants.find((c) => c.kind === 'fricative' && c.start < med220Run.groundTruth.syllables[1].beatTime);
  assert.ok(fastSaFric && slowSaFric);
  const boostDb = 20 * Math.log10(fastSaFric.ampRel / slowSaFric.ampRel);
  assert.ok(
    boostDb >= 1.15 && boostDb <= 1.65,
    `Expected fast-pop voiceless clarity boost in +1.2..+1.6 dB, got +${boostDb.toFixed(2)} dB`
  );
});
