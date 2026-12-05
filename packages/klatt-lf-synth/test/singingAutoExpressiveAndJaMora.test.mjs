import test from 'node:test';
import assert from 'node:assert/strict';

import {
  midiToHz,
  parseSingingDsl,
  compileSingingScore,
  computeSingingGlottalParams,
  sing,
} from 'klatt-lf-synth/singing';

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

const linToDb = (x) => 20 * Math.log10(Math.max(1e-12, x));

function computePhraseVoicedRms(out, sr, startNoteIdx, endNoteIdx) {
  let sumSq = 0;
  let count = 0;
  for (let idx = startNoteIdx; idx <= endNoteIdx; idx++) {
    const syl = out.groundTruth.syllables[idx];
    if (!syl || syl.isRest) continue;
    const t0 = syl.beatTime + 0.015;
    const t1 = Math.max(t0 + 0.02, syl.xmax - 0.020);
    const seg = slicePcm(out.pcm, sr, t0, t1);
    for (let i = 0; i < seg.length; i++) {
      sumSq += seg[i] * seg[i];
      count++;
    }
  }
  return Math.sqrt(sumSq / Math.max(1, count));
}

test('Zero-manual-tuning macro-dynamics (tessitura + phrase breath-arch + phrase-final sigh) & strict explicit/off overrides', () => {
  const sr = 24000;

  // 1. Three-register score (Low A3-D4 -> Mid D4-A4 -> High Climax A4-E5) with zero per-note `dynamics`
  const threePhraseScore = {
    bpm: 120,
    lang: 'ja',
    voice: 'female_bright',
    style: 'pop',
    leadSilenceSec: 0,
    notes: [
      // Phrase 1 (indices 0..4): Low register (A3-D4), resolving back down to A3
      { pitch: 'A3', beats: 1.0, lyric: 'か' },
      { pitch: 'C4', beats: 1.0, lyric: 'ぜ' },
      { pitch: 'D4', beats: 1.0, lyric: 'が' },
      { pitch: 'B3', beats: 1.0, lyric: 'ふ' },
      { pitch: 'A3', beats: 2.0, lyric: 'く' },
      { pitch: null, beats: 0.5, lyric: 'br', breath: true },
      // Phrase 2 (indices 6..10): Mid register (D4-A4), peaking at A4 and settling to F4
      { pitch: 'D4', beats: 1.0, lyric: 'そ' },
      { pitch: 'F4', beats: 1.0, lyric: 'ら' },
      { pitch: 'A4', beats: 1.0, lyric: 'え' },
      { pitch: 'G4', beats: 1.0, lyric: 'ま' },
      { pitch: 'F4', beats: 2.0, lyric: 'う' },
      { pitch: null, beats: 0.5, lyric: 'br', breath: true },
      // Phrase 3 (indices 12..16): Modulated High Climax (A4-E5), culminating on E5!
      { pitch: 'A4', beats: 1.0, lyric: 'は' },
      { pitch: 'C5', beats: 1.0, lyric: 'な' },
      { pitch: 'D5', beats: 1.0, lyric: 'さ' },
      { pitch: 'B4', beats: 1.0, lyric: 'け' },
      { pitch: 'E5', beats: 2.0, lyric: 'よ' },
      { pitch: null, beats: 0.5, lyric: 'R' },
    ],
  };

  const autoRes = sing(threePhraseScore, { sampleRate: sr, seed: 20261205 });
  const lowRms = computePhraseVoicedRms(autoRes, sr, 0, 4);
  const midRms = computePhraseVoicedRms(autoRes, sr, 6, 10);
  const highRms = computePhraseVoicedRms(autoRes, sr, 12, 16);

  const midOverLowDb = linToDb(midRms) - linToDb(lowRms);
  const highOverLowDb = linToDb(highRms) - linToDb(lowRms);

  assert.ok(
    midRms > lowRms && highRms > midRms,
    `Expected monotonic register dynamic lift Low < Mid < High, got Low=${linToDb(lowRms).toFixed(2)} dB, Mid=${linToDb(midRms).toFixed(2)} dB, High=${linToDb(highRms).toFixed(2)} dB`
  );
  assert.ok(
    highOverLowDb >= 3.5,
    `Climax phrase (A4-E5) voiced RMS must exceed Low phrase (A3-D4) by >= 3.5 dB, got +${highOverLowDb.toFixed(2)} dB (Mid over Low: +${midOverLowDb.toFixed(2)} dB)`
  );

  // Verify uniform-vowel macro-dynamic contrast stays cleanly in ~4.0-6.8 dB without clipping
  const uniformVowelRes = sing(
    `@bpm 120 @lang ja @voice female @style pop
     A3/1 あ  C4/1 あ  D4/1 あ  B3/1 あ  0/0.5 br
     A4/1 あ  C5/1 あ  D5/1 あ  E5/1 あ`,
    { sampleRate: sr, seed: 20261205 }
  );
  const uvLow = computePhraseVoicedRms(uniformVowelRes, sr, 0, 3);
  const uvHigh = computePhraseVoicedRms(uniformVowelRes, sr, 5, 8);
  const uvLiftDb = linToDb(uvHigh) - linToDb(uvLow);
  assert.ok(
    uvLiftDb >= 4.0 && uvLiftDb <= 6.8,
    `Uniform-vowel low->climax lift expected in 4.0..6.8 dB, got +${uvLiftDb.toFixed(2)} dB`
  );

  let maxPeak = 0;
  for (let i = 0; i < autoRes.pcm.length; i++) {
    const a = Math.abs(autoRes.pcm[i]);
    assert.ok(Number.isFinite(a), 'PCM sample must be finite');
    if (a > maxPeak) maxPeak = a;
  }
  assert.ok(maxPeak < 0.995, `Auto-expressive climax must never clip, got peak=${maxPeak.toFixed(4)}`);

  // 2. Verify intra-phrase respiratory breath-arch on equal-pitch notes vs climax-ending phrase
  const flatPhraseComp = compileSingingScore({
    bpm: 120,
    lang: 'ja',
    voice: 'female',
    style: 'pop',
    vibrato: false,
    notes: [
      { pitch: 'F4', beats: 1.0, lyric: 'あ' },
      { pitch: 'F4', beats: 1.0, lyric: 'あ' },
      { pitch: 'F4', beats: 1.0, lyric: 'あ' },
      { pitch: 'F4', beats: 1.0, lyric: 'あ' },
      { pitch: 'F4', beats: 1.0, lyric: 'あ' },
      { pitch: null, beats: 0.5, lyric: 'br', breath: true },
    ],
  });
  const midNoteAv = (comp, idx) => {
    const s = comp.groundTruth.syllables[idx];
    const tMid = 0.5 * (s.beatTime + s.xmax);
    return comp.plan.knots.reduce((b, k) => (Math.abs(k.t - tMid) < Math.abs(b.t - tMid) ? k : b)).av;
  };
  const av0 = midNoteAv(flatPhraseComp, 0);
  const avPeak = midNoteAv(flatPhraseComp, 2); // ~50-72% of phrase
  const avTail = midNoteAv(flatPhraseComp, 4);
  assert.ok(
    avPeak > av0 + 0.025 && avPeak > avTail + 0.025,
    `Multi-note phrase should form natural breath arch (onset av=${av0.toFixed(3)} -> mid=${avPeak.toFixed(3)} -> tail=${avTail.toFixed(3)})`
  );

  // High-climax phrase ending on E5 (Note #16 in threePhraseScore) holds full projection
  const climaxLastAv = midNoteAv(autoRes, 16);
  const climaxStartAv = midNoteAv(autoRes, 12);
  assert.ok(
    climaxLastAv > climaxStartAv + 0.08,
    `Phrase culminating on climax E5 must bloom rather than tapering down (${climaxStartAv.toFixed(3)} -> ${climaxLastAv.toFixed(3)})`
  );

  // 3. Phrase-final long note (>= 1.8 beats before rest/breath in pop/ballad) automatic gentle sigh release
  const sylEndPhrase1 = autoRes.groundTruth.syllables[4]; // 2.0-beat 'く' before breath
  const sighTailKnot = autoRes.plan.knots.find(
    (k) => k.t >= sylEndPhrase1.xmax - 0.055 && k.t <= sylEndPhrase1.xmax - 0.010 && k.ah > 0.010
  );
  assert.ok(
    sighTailKnot,
    'Sustained >=1.8-beat phrase-final note before breath in pop style should receive gentle breathy sigh release'
  );
  const suppressedSighComp = compileSingingScore({
    bpm: 120,
    lang: 'ja',
    style: 'pop',
    notes: [
      { pitch: 'F4', beats: 2.0, lyric: 'あ', sigh: false },
      { pitch: null, beats: 0.5, lyric: 'br', breath: true },
    ],
  });
  const noSighTail = suppressedSighComp.plan.knots.find(
    (k) => k.t >= suppressedSighComp.groundTruth.syllables[0].xmax - 0.055 &&
           k.t <= suppressedSighComp.groundTruth.syllables[0].xmax - 0.015 &&
           k.ah > 0.010
  );
  assert.equal(noSighTail, undefined, 'Explicit sigh: false must suppress automatic phrase-final sigh');

  // 4. Calibrated glottal gain check: at dynamics >= 0.78 & high F0 (> f0Ref * 1.15), av is not attenuated below f0Ref
  const gRefStrong = computeSingingGlottalParams(349.23, 349.23, 0.88, 'female', 0.96, 'pop', 0.0);
  const gHighStrong = computeSingingGlottalParams(587.33, 349.23, 0.88, 'female', 0.96, 'pop', 0.0);
  const gLowSoft = computeSingingGlottalParams(220.0, 349.23, 0.60, 'female', 0.96, 'pop', 0.0);
  assert.ok(
    gHighStrong.av >= gRefStrong.av,
    `High-pitch strong singing (D5, dyn=0.88) must not reverse-attenuate av below f0Ref (${gHighStrong.av.toFixed(3)} vs ${gRefStrong.av.toFixed(3)})`
  );
  assert.ok(
    linToDb(gHighStrong.av / gLowSoft.av) >= 2.2,
    `Glottal source av from low soft (0.60) to high strong (0.88) must provide clear drive lift`
  );

  // 5. Strict backward-compatibility iron law: explicit `nt.dynamics` & `autoDynamics: false` / `@autodynamics off`
  const explicitScore = {
    bpm: 120,
    lang: 'ja',
    voice: 'female',
    style: 'pop',
    vibrato: false,
    notes: [
      { pitch: 'A3', beats: 1.0, lyric: 'あ', dynamics: 0.75 },
      { pitch: 'E5', beats: 1.0, lyric: 'あ', dynamics: 0.75 },
    ],
  };
  const expAutoOn = compileSingingScore(explicitScore, { autoDynamics: true });
  const expAutoOff = compileSingingScore(explicitScore, { autoDynamics: false });
  assert.ok(
    Math.abs(midNoteAv(expAutoOn, 0) - midNoteAv(expAutoOff, 0)) < 1e-6 &&
      Math.abs(midNoteAv(expAutoOn, 1) - midNoteAv(expAutoOff, 1)) < 1e-6,
    'Explicit per-note dynamics: 0.75 must be 100% preserved verbatim regardless of autoDynamics'
  );

  const dslOffParsed = parseSingingDsl(`
    @bpm 120 @lang ja @autodynamics off
    A3/1 あ  C4/1 あ  D4/1 あ  B3/1 あ  A3/1 あ
  `);
  assert.equal(dslOffParsed.autoDynamics, false);
  const dslOffComp = compileSingingScore(dslOffParsed, { vibrato: false });
  assert.equal(dslOffComp.score.autoDynamics, false);
  // With @autodynamics off on equal-pitch notes, Note 0 and Note 2 share flat baseline dynamics (no -0.03 -> +0.05 phrase arch)
  const flatOffComp = compileSingingScore(
    `@bpm 120 @lang ja @autodynamics off  F4/1 あ  F4/1 あ  F4/1 あ  F4/1 あ  F4/1 あ`,
    { vibrato: false }
  );
  assert.ok(
    Math.abs(midNoteAv(flatOffComp, 2) - midNoteAv(flatOffComp, 0)) < 0.012,
    '@autodynamics off must keep baseline constant dynamics without phrase arch scaling'
  );
});

test('Same-pitch pure-vowel cross-syllable soft glottal re-onset (そ->う vs melisma "-" & explicit legato: true)', () => {
  const sr = 24000;

  // 1. Japanese そ(A3) -> う(A3) without explicit legato vs そ(A3) -> -(A3) melisma
  const soU = sing(
    {
      bpm: 120,
      lang: 'ja',
      voice: 'female',
      vibrato: false,
      notes: [
        { pitch: 'A3', beats: 1.0, lyric: 'そ' },
        { pitch: 'A3', beats: 0.5, lyric: 'う' },
      ],
    },
    { sampleRate: sr, seed: 42 }
  );
  const soTie = sing(
    {
      bpm: 120,
      lang: 'ja',
      voice: 'female',
      vibrato: false,
      notes: [
        { pitch: 'A3', beats: 1.0, lyric: 'そ' },
        { pitch: 'A3', beats: 0.5, lyric: '-' },
      ],
    },
    { sampleRate: sr, seed: 42 }
  );
  const soExplicitLegato = sing(
    {
      bpm: 120,
      lang: 'ja',
      voice: 'female',
      vibrato: false,
      notes: [
        { pitch: 'A3', beats: 1.0, lyric: 'そ', legato: true },
        { pitch: 'A3', beats: 0.5, lyric: 'う', legato: true },
      ],
    },
    { sampleRate: sr, seed: 42 }
  );

  const b1 = soU.groundTruth.syllables[1].beatTime;
  const measureBoundary = (res) => {
    const preSteady = computeRms(slicePcm(res.pcm, sr, b1 - 0.12, b1 - 0.035));
    const valley = computeRms(slicePcm(res.pcm, sr, b1 - 0.009, b1 + 0.013)); // 22ms boundary window
    const postSteady = computeRms(slicePcm(res.pcm, sr, b1 + 0.040, b1 + 0.12));
    const ratioToMin = valley / Math.min(preSteady, postSteady);
    const seg = slicePcm(res.pcm, sr, b1 - 0.03, b1 + 0.04);
    let maxStep = 0;
    for (let i = 1; i < seg.length; i++) {
      const d = Math.abs(seg[i] - seg[i - 1]);
      if (d > maxStep) maxStep = d;
    }
    return { preSteady, valley, postSteady, ratioToMin, maxStep };
  };

  const mReonset = measureBoundary(soU);
  const mTie = measureBoundary(soTie);
  const mExpLeg = measureBoundary(soExplicitLegato);

  assert.ok(
    mReonset.ratioToMin < 0.52 && mReonset.ratioToMin > 0.10,
    `そ(A3)->う(A3) omitted legato must show smooth ~20ms syllable envelope valley (0.10..0.52x), got ${mReonset.ratioToMin.toFixed(3)}x`
  );
  assert.ok(
    mTie.ratioToMin > 0.88,
    `そ(A3)->-(A3) melisma must sustain seamlessly without valley (>0.88x), got ${mTie.ratioToMin.toFixed(3)}x`
  );
  assert.ok(
    mExpLeg.ratioToMin > mReonset.ratioToMin + 0.30,
    `Explicit legato: true must bypass auto re-onset dip (${mExpLeg.ratioToMin.toFixed(3)} vs ${mReonset.ratioToMin.toFixed(3)})`
  );
  assert.ok(
    mReonset.maxStep < 0.20,
    `Soft glottal re-onset must remain click-free without discontinuity spikes, got maxStep=${mReonset.maxStep.toFixed(4)}`
  );

  // Continuous voicing across boundary (never drops F0 to 0)
  for (let i = 0; i < soU.curves.times.length; i++) {
    const t = soU.curves.times[i];
    if (t >= b1 - 0.05 && t <= b1 + 0.05) {
      assert.ok(soU.curves.f0[i] > 180, `Voicing F0 must stay continuous across soft re-onset at t=${t.toFixed(3)}s`);
    }
  }

  // 2. Mandarin zero-initial ('啊' -> '哦') & English pure-vowel onset ('so' -> 'I') on identical pitch
  for (const [lang, l0, l1] of [
    ['zh', '啊', '哦'],
    ['en', 'so', 'I'],
  ]) {
    const res = sing(
      {
        bpm: 120,
        lang,
        voice: 'female',
        vibrato: false,
        notes: [
          { pitch: 'G4', beats: 1.0, lyric: l0 },
          { pitch: 'G4', beats: 0.75, lyric: l1 },
        ],
      },
      { sampleRate: sr, seed: 42 }
    );
    const bt = res.groundTruth.syllables[1].beatTime;
    const preR = computeRms(slicePcm(res.pcm, sr, bt - 0.12, bt - 0.035));
    const valR = computeRms(slicePcm(res.pcm, sr, bt - 0.009, bt + 0.013));
    const postR = computeRms(slicePcm(res.pcm, sr, bt + 0.040, bt + 0.12));
    const ratio = valR / Math.min(preR, postR);
    assert.ok(
      ratio < 0.58,
      `${lang} same-pitch "${l0}"->"${l1}" should apply soft vowel re-onset valley (<0.58x), got ${ratio.toFixed(3)}x`
    );
  }
});

test('Japanese single-note multi-mora full coverage: わんっ+つ (CV+ん+っ), だい/かい/アイ/せい (V1+V2), and エム/ここ/らく (50:50 CV+CV)', () => {
  const sr = 24000;

  // 1. Compound coda CV + ん + っ ('わんっ' -> 'つ', plus 'かんっ' -> 'か' and 'じゃんっ' -> 'ば')
  const wanqRes = sing(
    {
      bpm: 120,
      lang: 'ja',
      voice: 'female_bright',
      style: 'pop',
      notes: [
        { lyric: 'わんっ', pitch: 'A4', beats: 1.0 },
        { lyric: 'つ', pitch: 'G4', beats: 0.5 },
      ],
    },
    { sampleRate: sr, seed: 2026 }
  );
  const wanNoQRes = sing(
    {
      bpm: 120,
      lang: 'ja',
      voice: 'female_bright',
      style: 'pop',
      notes: [
        { lyric: 'わん', pitch: 'A4', beats: 1.0 },
        { lyric: 'つ', pitch: 'G4', beats: 0.5 },
      ],
    },
    { sampleRate: sr, seed: 2026 }
  );

  const wSyl = wanqRes.groundTruth.syllables[0];
  const tsuAfterWanq = wanqRes.groundTruth.syllables[1];
  const tsuAfterWan = wanNoQRes.groundTruth.syllables[1];
  assert.equal(wSyl.text, 'わんっ');
  assert.equal(wSyl.phonetic, 'wanQ');

  const wRimeDur = wSyl.xmax - wSyl.beatTime;
  const wPhones = wanqRes.groundTruth.phones.filter(
    (p) => p.xmin >= wSyl.beatTime - 1e-3 && p.xmax <= wSyl.xmax + 1e-3
  );
  assert.deepEqual(
    wPhones.map((p) => [p.text, p.role]),
    [
      ['a', 'vowel'],
      ['n', 'moraic_nasal'],
      ['Q', 'sokuon_closure'],
    ],
    'わんっ before つ must emit core vowel [a] -> assimilated [n] -> sokuon closure [Q]'
  );

  const [phA, phN, phQ] = wPhones;
  const aFrac = (phA.xmax - phA.xmin) / wRimeDur;
  const nDur = phN.xmax - phN.xmin;
  const qDur = phQ.xmax - phQ.xmin;
  assert.ok(aFrac >= 0.48 && aFrac <= 0.57, `わんっ vowel share expected ~50-55%, got ${(aFrac * 100).toFixed(1)}%`);
  assert.ok(
    nDur / wRimeDur >= 0.24 && nDur / wRimeDur <= 0.30 && nDur >= 0.028,
    `わんっ nasal share expected ~25-28% (>=28ms), got ${((nDur / wRimeDur) * 100).toFixed(1)}% (${(nDur * 1000).toFixed(1)}ms)`
  );
  assert.ok(
    qDur / wRimeDur >= 0.19 && qDur / wRimeDur <= 0.24 && qDur >= 0.022,
    `わんっ sokuon share expected ~20-22% (>=22ms), got ${((qDur / wRimeDur) * 100).toFixed(1)}% (${(qDur * 1000).toFixed(1)}ms)`
  );

  // Nasal segment sustains A4 pitch (~440 Hz), and Q segment is clean silence
  const nMidT = 0.5 * (phN.xmin + phN.xmax);
  const nCurveIdx = wanqRes.curves.times.findIndex((t) => t >= nMidT);
  const nF0Err = Math.abs(1200 * Math.log2(wanqRes.curves.f0[nCurveIdx] / midiToHz(69)));
  assert.ok(nF0Err < 25, `わんっ moraic nasal must sustain A4 within 25c, got ${nF0Err.toFixed(1)}c`);

  const aRms = computeRms(slicePcm(wanqRes.pcm, sr, phA.xmin + 0.015, phA.xmax - 0.015));
  const qRms = computeRms(slicePcm(wanqRes.pcm, sr, phQ.xmin + 0.010, phQ.xmax - 0.004));
  assert.ok(
    aRms > 0.08 && qRms < aRms * 0.03,
    `わんっ trailing Q must be clean silent closure (qRms=${qRms.toFixed(5)} vs aRms=${aRms.toFixed(4)})`
  );

  // Following 'つ' must trigger geminate tightening & stronger affricate release
  assert.ok(
    tsuAfterWanq.preUtteranceSec < tsuAfterWan.preUtteranceSec,
    `つ after わんっ must tighten pre-utterance closure (${(tsuAfterWanq.preUtteranceSec * 1000).toFixed(1)}ms < ${(tsuAfterWan.preUtteranceSec * 1000).toFixed(1)}ms)`
  );
  const tsuAffAfterQ = wanqRes.plan.consonants.find(
    (c) => c.kind === 'affricate' && c.start >= tsuAfterWanq.xmin - 1e-3
  );
  const tsuAffNoQ = wanNoQRes.plan.consonants.find(
    (c) => c.kind === 'affricate' && c.start >= tsuAfterWan.xmin - 1e-3
  );
  assert.ok(tsuAffAfterQ.ampRel > tsuAffNoQ.ampRel, 'Geminate つ after わんっ must receive boosted affricate release amplitude');

  // Verify place assimilation on かんっ -> か ([ŋ]+Q) and じゃんっ -> ば ([m]+Q)
  const compoundAssim = compileSingingScore(`
    @bpm 120 @lang ja
    G4/1 かんっ  A4/0.5 か  G4/1 じゃんっ  F4/0.5 ば
  `);
  const compoundNasalTexts = compoundAssim.groundTruth.phones
    .filter((p) => p.role === 'moraic_nasal')
    .map((p) => p.text);
  const compoundSokuons = compoundAssim.groundTruth.phones.filter((p) => p.role === 'sokuon_closure');
  assert.deepEqual(compoundNasalTexts, ['ŋ', 'm']);
  assert.equal(compoundSokuons.length, 2);

  // 2. Single-note V1 + V2 diphthongs ('だい', 'かい', 'アイ', 'おい', 'うい', 'ハイ') vs pure monophthong ('だ') & '-ei' ('せい' vs 'せー')
  const pureDa = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'だ', pitch: 'G4', beats: 1.0 }] }, { sampleRate: sr, seed: 7 });
  const pureDaTailF2 = pureDa.plan.knots.filter((k) => k.t >= pureDa.groundTruth.syllables[0].xmax - 0.06 && k.av > 0.1)[0].f2;

  for (const [lyric, expectedPhonetic, v1Expected] of [
    ['だい', 'dai', 'a'],
    ['かい', 'kai', 'a'],
    ['アイ', 'ai', 'a'],
    ['ハイ', 'hai', 'a'],
    ['おい', 'oi', 'o'],
    ['うい', 'ui', 'u'],
  ]) {
    const res = sing(
      { bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric, pitch: 'G4', beats: 1.0 }] },
      { sampleRate: sr, seed: 7 }
    );
    const syl = res.groundTruth.syllables[0];
    assert.equal(syl.text, lyric);
    assert.equal(syl.phonetic, expectedPhonetic);

    const vPh = res.groundTruth.phones.find((p) => p.role === 'vowel');
    const offPh = res.groundTruth.phones.find((p) => p.role === 'vowel_offglide');
    assert.ok(vPh && offPh, `${lyric}: must emit both primary vowel and vowel_offglide phones`);
    assert.equal(vPh.text, v1Expected);
    assert.equal(offPh.text, 'i');

    const totalVDur = syl.xmax - syl.beatTime;
    const v1Frac = (vPh.xmax - vPh.xmin) / totalVDur;
    const offDur = offPh.xmax - offPh.xmin;
    assert.ok(
      v1Frac >= 0.67 && v1Frac <= 0.75 && offDur >= 0.032 && offDur <= 0.131,
      `${lyric}: expected ~68-72% V1 & 32-130ms V2 offglide, got V1=${(v1Frac * 100).toFixed(1)}%, off=${(offDur * 1000).toFixed(1)}ms`
    );

    const earlyKnot = res.plan.knots.find((k) => k.t >= syl.beatTime + 0.06 && k.av > 0.1);
    const tailKnots = res.plan.knots.filter((k) => k.t >= offPh.xmin + offDur * 0.55 && k.t <= syl.xmax - 0.020 && k.av > 0.1);
    const maxTailF2 = Math.max(...tailKnots.map((k) => k.f2));
    assert.ok(
      maxTailF2 > earlyKnot.f2 + 750 && maxTailF2 > 2350,
      `${lyric}: tail F2 (${maxTailF2.toFixed(0)} Hz) must glide strongly upward to [i] from V1 (${earlyKnot.f2.toFixed(0)} Hz)`
    );
    if (lyric === 'だい') {
      assert.ok(
        maxTailF2 > pureDaTailF2 + 850,
        `だい tail F2 (${maxTailF2.toFixed(0)} Hz) must be unmistakably higher than pure だ (${pureDaTailF2.toFixed(0)} Hz)`
      );
    }
  }

  // Verify -ei ('せい', 'めい'): 80-84% pure [e] + 16-20% gentle lift toward [i]
  const seiRes = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'せい', pitch: 'G4', beats: 1.0 }] }, { sampleRate: sr, seed: 7 });
  const seeRes = sing({ bpm: 120, lang: 'ja', voice: 'female', notes: [{ lyric: 'せー', pitch: 'G4', beats: 1.0 }] }, { sampleRate: sr, seed: 7 });
  const seiSyl = seiRes.groundTruth.syllables[0];
  assert.equal(seiSyl.phonetic, 'sei');
  const seiV1 = seiRes.groundTruth.phones.find((p) => p.role === 'vowel');
  const seiOff = seiRes.groundTruth.phones.find((p) => p.role === 'vowel_offglide');
  assert.ok(seiV1 && seiOff);
  const seiV1Frac = (seiV1.xmax - seiV1.xmin) / (seiSyl.xmax - seiSyl.beatTime);
  assert.ok(
    seiV1Frac >= 0.79 && seiV1Frac <= 0.85,
    `せい pure [e] share expected in 80-84%, got ${(seiV1Frac * 100).toFixed(1)}%`
  );
  const seiTailF2 = Math.max(
    ...seiRes.plan.knots
      .filter((k) => k.t >= seiOff.xmin + 0.02 && k.t <= seiSyl.xmax - 0.02 && k.av > 0.1)
      .map((k) => k.f2)
  );
  const seeTailF2 = seeRes.plan.knots.find((k) => k.t >= seeRes.groundTruth.syllables[0].xmax - 0.05 && k.av > 0.1).f2;
  assert.ok(
    seiTailF2 > seeTailF2 + 160 && seiTailF2 < 2680,
    `せい should gently converge toward [i] at tail (F2=${seiTailF2.toFixed(0)} Hz vs pure せー ${seeTailF2.toFixed(0)} Hz)`
  );

  // 3. Single-note two-CV-mora 50:50 auto-split ('エム', 'ここ', 'らく', 'から')
  const emuRes = sing(
    { bpm: 120, lang: 'ja', voice: 'female', vibrato: false, notes: [{ lyric: 'エム', pitch: 'D4', beats: 1.0 }] },
    { sampleRate: sr, seed: 7 }
  );
  const emuSyl = emuRes.groundTruth.syllables[0];
  assert.equal(emuSyl.text, 'エム');
  assert.equal(emuSyl.phonetic, 'emu');
  const emuNonSil = emuRes.groundTruth.phones.filter((p) => p.role !== 'silence');
  assert.deepEqual(
    emuNonSil.map((p) => p.text),
    ['e', 'm', 'u'],
    'エム single note must emit [e] -> intervocalic [m] -> [u]'
  );
  const mPhone = emuNonSil[1];
  const emuMidpoint = emuSyl.beatTime + 0.5 * (emuSyl.xmax - emuSyl.beatTime);
  assert.ok(
    Math.abs(mPhone.xmax - emuMidpoint) < 0.004,
    `エム second mora vowel onset must land on 50% midpoint (${mPhone.xmax.toFixed(4)} vs ${emuMidpoint.toFixed(4)})`
  );
  const mKnot = emuRes.plan.knots.find((k) => k.t > mPhone.xmin + 0.005 && k.t < mPhone.xmax - 0.004);
  assert.ok(
    mKnot && mKnot.wNas > 0.70 && mKnot.f1 <= 365,
    `エム intervocalic [m] must synthesize voiced bilabial nasal murmur (wNas=${mKnot?.wNas}, F1=${mKnot?.f1})`
  );
  const eHalfF2 = emuRes.plan.knots.find((k) => k.t >= emuSyl.beatTime + 0.06 && k.av > 0.1).f2;
  const uHalfF2 = emuRes.plan.knots.find((k) => k.t >= emuMidpoint + 0.08 && k.av > 0.1).f2;
  assert.ok(
    eHalfF2 > 2050 && uHalfF2 < 1650,
    `エム must transition from front [e] (F2=${eHalfF2.toFixed(0)}) in first half to [ɯ] (F2=${uHalfF2.toFixed(0)}) in second half`
  );

  // 'ここ' [ko-ko]: two [k] stop bursts + silent midpoint stop closure separating two [o] vowels
  const kokoRes = sing(
    { bpm: 120, lang: 'ja', voice: 'female', vibrato: false, notes: [{ lyric: 'ここ', pitch: 'F4', beats: 1.0 }] },
    { sampleRate: sr, seed: 7 }
  );
  const kokoSyl = kokoRes.groundTruth.syllables[0];
  assert.equal(kokoSyl.phonetic, 'koko');
  const kokoNonSil = kokoRes.groundTruth.phones.filter((p) => p.role !== 'silence');
  assert.deepEqual(
    kokoNonSil.map((p) => p.text),
    ['k', 'o', 'k', 'o'],
    'ここ single note must emit [k] -> [o] -> intervocalic [k] -> [o]'
  );
  const kokoBursts = kokoRes.plan.consonants.filter((c) => c.kind === 'burst');
  assert.equal(kokoBursts.length, 2, 'ここ must emit two velar [k] stop release bursts');
  const kokoMid = kokoSyl.beatTime + 0.5 * (kokoSyl.xmax - kokoSyl.beatTime);
  const o1Rms = computeRms(slicePcm(kokoRes.pcm, sr, kokoSyl.beatTime + 0.04, kokoMid - 0.06));
  const midClRms = computeRms(slicePcm(kokoRes.pcm, sr, kokoMid - 0.042, kokoMid - 0.026));
  const o2Rms = computeRms(slicePcm(kokoRes.pcm, sr, kokoMid + 0.04, kokoSyl.xmax - 0.06));
  assert.ok(
    o1Rms > 0.08 && o2Rms > 0.08 && midClRms < Math.min(o1Rms, o2Rms) * 0.15,
    `ここ must exhibit clear intervocalic [k] closure between two [o] vowels (o1=${o1Rms.toFixed(4)}, cl=${midClRms.toFixed(4)}, o2=${o2Rms.toFixed(4)})`
  );

  // 'らく' [ɾa-kɯ] & 'から' [ka-ɾa]
  const rakuComp = compileSingingScore({ bpm: 120, lang: 'ja', notes: [{ lyric: 'らく', pitch: 'E4', beats: 1 }] });
  const karaComp = compileSingingScore({ bpm: 120, lang: 'ja', notes: [{ lyric: 'から', pitch: 'E4', beats: 1 }] });
  assert.equal(rakuComp.groundTruth.syllables[0].phonetic, 'raku');
  assert.deepEqual(
    rakuComp.groundTruth.phones.filter((p) => p.role !== 'silence').map((p) => p.text),
    ['ɾ', 'a', 'k', 'u']
  );
  assert.equal(karaComp.groundTruth.syllables[0].phonetic, 'kara');
  assert.deepEqual(
    karaComp.groundTruth.phones.filter((p) => p.role !== 'silence').map((p) => p.text),
    ['k', 'a', 'ɾ', 'a']
  );
});
