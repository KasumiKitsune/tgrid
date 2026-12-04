import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';
import { compileEnglishUtterance } from 'klatt-lf-synth/frontends/english';

/**
 * @param {Float32Array} pcm
 * @param {number} sr
 * @param {number} t0
 * @param {number} t1
 */
function sliceRmsDb(pcm, sr, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  if (i1 <= i0) return -100;
  let sq = 0;
  for (let i = i0; i < i1; i++) {
    sq += pcm[i] * pcm[i];
  }
  const rms = Math.sqrt(sq / (i1 - i0));
  return 20 * Math.log10(Math.max(1e-9, rms));
}

/**
 * @param {import('klatt-lf-synth/dsp').SynthesisCurves} curves
 * @param {'f0' | 'f1' | 'f2' | 'f3'} key
 * @param {number} t0
 * @param {number} t1
 */
function meanCurve(curves, key, t0, t1) {
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < curves.times.length; i++) {
    const t = curves.times[i];
    if (t >= t0 && t <= t1) {
      sum += curves[key][i];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

/**
 * Compute discrete spectral centroid in [fLo, fHi] Hz using DFT over a short segment.
 * @param {Float32Array} pcm
 * @param {number} sr
 * @param {number} t0
 * @param {number} t1
 * @param {number} fLo
 * @param {number} fHi
 */
function bandSpectralCentroid(pcm, sr, t0, t1, fLo, fHi) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  const len = i1 - i0;
  if (len < 32) return 0;
  const nfft = 512;
  const hop = 256;
  const power = new Float64Array(nfft / 2 + 1);
  let frames = 0;

  for (let start = i0; start + 64 <= i1; start += hop) {
    const segLen = Math.min(nfft, i1 - start);
    for (let k = 1; k <= nfft / 2; k++) {
      const freq = (k * sr) / nfft;
      if (freq < fLo || freq > fHi) continue;
      let re = 0;
      let im = 0;
      const wScale = (2 * Math.PI * k) / nfft;
      for (let n = 0; n < segLen; n++) {
        const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / Math.max(1, segLen - 1));
        const s = pcm[start + n] * win;
        const ang = wScale * n;
        re += s * Math.cos(ang);
        im -= s * Math.sin(ang);
      }
      power[k] += re * re + im * im;
    }
    frames++;
  }
  if (frames === 0) return 0;

  let num = 0;
  let den = 0;
  for (let k = 1; k <= nfft / 2; k++) {
    const freq = (k * sr) / nfft;
    if (freq >= fLo && freq <= fHi) {
      num += freq * power[k];
      den += power[k];
    }
  }
  return den > 1e-18 ? num / den : 0;
}

describe('English Segmental Naturalness & Coarticulation Acoustics', () => {
  it('renders crisp phrase-final coda stop releases while strictly preserving pre-consonantal unreleased stops and /t, d/ + /j/ palatalization', () => {
    const sr = 24000;
    const text = 'Sheep, ship. Light, right. Pat, bat. Milk.';
    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const comp = compileEnglishUtterance(text, { voice });
      const synth = synthesizeFromPlan(comp.plan, { sampleRate: sr });

      const vowels = comp.groundTruth.phones.filter((p) => p.role === 'vowel');
      const meanVowelDb =
        vowels.reduce((acc, v) => acc + sliceRmsDb(synth.pcm, sr, v.xmin, v.xmax), 0) /
        vowels.length;

      const releases = comp.groundTruth.phones.filter((p) => p.role === 'coda_stop_release');
      assert.equal(releases.length, 7, `${voice}: expected 7 phrase-final released voiceless stops`);
      for (const rel of releases) {
        const durMs = (rel.xmax - rel.xmin) * 1000;
        const relDb = sliceRmsDb(synth.pcm, sr, rel.xmin, rel.xmax) - meanVowelDb;
        assert.ok(durMs >= 42, `${voice} ${rel.text}: release too short (${durMs.toFixed(1)} ms)`);
        assert.ok(
          relDb >= -25.0 && relDb <= -12.0,
          `${voice} ${rel.text}: release energy out of audible natural range (${relDb.toFixed(1)} dB rel vowel)`
        );
      }
    }

    // Pre-consonantal unreleased stops must remain strictly unreleased (with ̚ and silent hold)
    for (const word of ['apt', 'act', 'kept', 'football']) {
      const comp = compileEnglishUtterance(word, { voice: 'female' });
      const synth = synthesizeFromPlan(comp.plan, { sampleRate: sr });
      const v0 = comp.groundTruth.phones.find((p) => p.role === 'vowel');
      const unrel = comp.groundTruth.phones.find((p) => p.role === 'coda_stop_unreleased');
      assert.ok(v0 && unrel && unrel.text.endsWith('̚'), `${word}: missing unreleased stop`);
      const unrelRelDb =
        sliceRmsDb(synth.pcm, sr, unrel.xmin + 0.004, unrel.xmax - 0.004) -
        sliceRmsDb(synth.pcm, sr, v0.xmin, v0.xmax);
      assert.ok(
        unrelRelDb < -34.0,
        `${word}: unreleased stop closure should remain silent, got ${unrelRelDb.toFixed(1)} dB`
      );
    }

    // Cross-word /t/ + /j/ ("meet you") must release with palatalized turbulence rather than silent deletion
    const meetYou = compileEnglishUtterance('nice to meet you', { voice: 'female' });
    const meetYouSynth = synthesizeFromPlan(meetYou.plan, { sampleRate: sr });
    const tMeet = meetYou.groundTruth.phones.find(
      (p) => p.role === 'coda_stop_release' && p.text === 't'
    );
    assert.ok(tMeet, 'Expected coda_stop_release for /t/ before /j/ in "meet you"');
    const tMeetDb = sliceRmsDb(meetYouSynth.pcm, sr, tMeet.xmin, tMeet.xmax);
    assert.ok(tMeetDb > -38.0, `Expected audible palatalized release in "meet you", got ${tMeetDb.toFixed(1)} dB`);
  });

  it('enforces natural stress-timed vowel duration & glottal energy contrast (5.0–8.0 dB) plus phrase-final lengthening without breathy/creaky rasp', () => {
    const sr = 24000;
    const sentence = 'Hello world, nice to meet you. Think about this.';

    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const comp = compileEnglishUtterance(sentence, { voice });
      const synth = synthesizeFromPlan(comp.plan, { sampleRate: sr });
      const activeSyls = comp.groundTruth.syllables.filter((s) => Boolean(s.text));

      /** @type {number[]} */
      const st1Durs = [];
      /** @type {number[]} */
      const st0Durs = [];
      /** @type {number[]} */
      const st1Dbs = [];
      /** @type {number[]} */
      const st0Dbs = [];

      for (const p of comp.groundTruth.phones) {
        if (p.role !== 'vowel') continue;
        const mid = 0.5 * (p.xmin + p.xmax);
        const enc = activeSyls.find((s) => mid >= s.xmin - 1e-4 && mid <= s.xmax + 1e-4);
        if (!enc) continue;
        const dur = p.xmax - p.xmin;
        const db = sliceRmsDb(synth.pcm, sr, p.xmin, p.xmax);
        if (enc.stress === 1) {
          st1Durs.push(dur);
          st1Dbs.push(db);
        } else if (enc.stress === 0) {
          st0Durs.push(dur);
          st0Dbs.push(db);
          assert.ok(db > -28.0, `${voice}: unstressed vowel in ${enc.text} must remain clean & clearly audible (${db.toFixed(1)} dB)`);
        }
      }

      const meanSt1Dur = st1Durs.reduce((a, b) => a + b, 0) / st1Durs.length;
      const meanSt0Dur = st0Durs.reduce((a, b) => a + b, 0) / st0Durs.length;
      const durRatio = meanSt1Dur / meanSt0Dur;

      const meanSt1Db = st1Dbs.reduce((a, b) => a + b, 0) / st1Dbs.length;
      const meanSt0Db = st0Dbs.reduce((a, b) => a + b, 0) / st0Dbs.length;
      const dbDiff = meanSt1Db - meanSt0Db;

      assert.ok(
        durRatio >= 2.8,
        `${voice}: expected stressed/unstressed vowel duration ratio >= 2.8, got ${durRatio.toFixed(2)}`
      );
      assert.ok(
        dbDiff >= 5.0 && dbDiff <= 8.0,
        `${voice}: expected natural stressed/unstressed vowel RMS contrast in [5.0, 8.0] dB, got ${dbDiff.toFixed(2)} dB`
      );

      // Verify phrase-final open vowel ("you.") is free of vocal-fry creak
      const finalSyl = activeSyls.find((s) => s.text === 'you');
      assert.ok(finalSyl, `${voice}: expected "you" syllable`);
      const youKnots = comp.plan.knots.filter((k) => k.t >= finalSyl.xmin && k.t <= finalSyl.xmax && (k.av ?? 0) > 0.05);
      assert.ok(
        youKnots.every((k) => (k.creak ?? 0) === 0),
        `${voice}: phrase-final vowel knots should not inject raspy creak`
      );
    }

    // Pre-boundary lengthening: phrase-final "light" vowel longer than non-final connected "light"
    const nonFinal = compileEnglishUtterance('light the bright lamp', { voice: 'female' });
    const phraseFinal = compileEnglishUtterance('see the bright light', { voice: 'female' });
    const vNonFinal = nonFinal.groundTruth.phones.find((p) => p.role === 'vowel' && p.text === 'aɪ');
    const vPhraseFinal = phraseFinal.groundTruth.phones
      .filter((p) => p.role === 'vowel' && p.text === 'aɪ')
      .pop();
    assert.ok(vNonFinal && vPhraseFinal);
    const ratio = (vPhraseFinal.xmax - vPhraseFinal.xmin) / (vNonFinal.xmax - vNonFinal.xmin);
    assert.ok(
      ratio >= 1.25,
      `Expected phrase-final pre-boundary lengthening >= 1.25x, got ${ratio.toFixed(2)}x`
    );
  });

  it('articulates "Are" / "are" crisply across initial, post-rhotic, post-vowel, and post-pause syntactic positions', () => {
    const sr = 24000;

    // 1. Clause-initial "Are you ready?" -> [ɑː] (open F1) gliding into rhotic [ɹ] (deep F3), ~95–118 ms
    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const yn = compileEnglishUtterance('Are you ready?', { voice });
      const synth = synthesizeFromPlan(yn.plan, { sampleRate: sr });
      const areSyl = yn.groundTruth.syllables.find((s) => s.text === 'Are');
      assert.ok(areSyl && areSyl.arpabet === 'AA2 R', `${voice}: expected clause-initial Are -> AA2 R`);

      const areDurMs = (areSyl.xmax - areSyl.xmin) * 1000;
      assert.ok(
        areDurMs >= 95 && areDurMs <= 118,
        `${voice}: expected clause-initial "Are" duration 95–118 ms, got ${areDurMs.toFixed(1)} ms`
      );

      const aaPhone = yn.groundTruth.phones.find((p) => p.xmin >= areSyl.xmin - 1e-4 && p.role === 'vowel');
      const rPhone = yn.groundTruth.phones.find(
        (p) => p.xmax <= areSyl.xmax + 1e-4 && p.role === 'coda_approximant'
      );
      assert.ok(aaPhone && rPhone);

      const aaF1 = meanCurve(synth.curves, 'f1', aaPhone.xmin + 0.008, aaPhone.xmax - 0.012);
      const rF3 = meanCurve(synth.curves, 'f3', rPhone.xmin + 0.010, rPhone.xmax - 0.006);
      assert.ok(
        aaF1 >= (voice === 'female' ? 810 : 695),
        `${voice}: expected open [ɑ] F1 on "Are", got ${aaF1.toFixed(0)} Hz`
      );
      assert.ok(
        rF3 <= (voice === 'female' ? 1860 : 1620),
        `${voice}: expected American rhotic [ɹ] F3 depression on "Are", got ${rF3.toFixed(0)} Hz`
      );
    }

    // 2. Medial "Where are you going?" -> clear jaw opening contrast F1(ɹ of Where) < F1(ɑ of are) > F1(ɹ of are)
    const whereAre = compileEnglishUtterance('Where are you going?', { voice: 'female' });
    const sWhereAre = synthesizeFromPlan(whereAre.plan, { sampleRate: sr });
    const audibleWhere = whereAre.groundTruth.phones.filter((p) => p.role !== 'silence');
    // w, ɛ, ɹ (Where), ɑː, ɹ (are), ...
    const rWhere = audibleWhere[2];
    const aaAre = audibleWhere[3];
    const rAre = audibleWhere[4];
    assert.equal(rWhere.text, 'ɹ');
    assert.equal(aaAre.text, 'ɑː');
    assert.equal(rAre.text, 'ɹ');

    const f1WhereR = meanCurve(sWhereAre.curves, 'f1', rWhere.xmin + 0.01, rWhere.xmax - 0.01);
    const f1AreAa = meanCurve(sWhereAre.curves, 'f1', aaAre.xmin + 0.012, aaAre.xmax - 0.012);
    const f1AreR = meanCurve(sWhereAre.curves, 'f1', rAre.xmin + 0.01, rAre.xmax - 0.01);
    assert.ok(
      f1AreAa - f1WhereR >= 260 && f1AreAa - f1AreR >= 260,
      `Expected strong open-jaw F1 peak on medial "are" (${f1WhereR.toFixed(0)} -> ${f1AreAa.toFixed(0)} -> ${f1AreR.toFixed(0)} Hz)`
    );

    // 3. Post-vowel "You are right." & post-pause "How are you? Are they here?" (no hiatus silence gap or [wɑ] sweep)
    const multi = compileEnglishUtterance('You are right. How are you? Are they here?', { voice: 'female' });
    const sMulti = synthesizeFromPlan(multi.plan, { sampleRate: sr });
    const youSyl = multi.groundTruth.syllables.find((s) => s.text === 'You');
    const areMidSyl = multi.groundTruth.syllables.find((s) => s.text === 'are');
    assert.ok(youSyl && areMidSyl);
    assert.ok(Math.abs(youSyl.xmax - areMidSyl.xmin) < 1e-5, 'Expected gapless V+V liaison between "You" and "are"');

    const areAfterPause = multi.groundTruth.syllables.find((s) => s.text === 'Are');
    assert.ok(areAfterPause);
    const f1OnsetAfterPause = meanCurve(sMulti.curves, 'f1', areAfterPause.xmin + 0.002, areAfterPause.xmin + 0.018);
    assert.ok(
      f1OnsetAfterPause >= 820,
      `Expected silent pause pre-posturing into open [ɑ] before "Are they here?" (got F1=${f1OnsetAfterPause.toFixed(0)} Hz)`
    );
  });

  it('coarticulates glottal /h/ with upcoming vowel F1–F4 posture across front, back, and open vowels', () => {
    const sr = 24000;
    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const heat = compileEnglishUtterance('/ˈhiːt/', { voice });
      const who = compileEnglishUtterance('/ˈhuː/', { voice });
      const house = compileEnglishUtterance('house', { voice });

      const sHeat = synthesizeFromPlan(heat.plan, { sampleRate: sr });
      const sWho = synthesizeFromPlan(who.plan, { sampleRate: sr });
      const sHouse = synthesizeFromPlan(house.plan, { sampleRate: sr });

      const hHeat = heat.groundTruth.phones.find((p) => p.text === 'h');
      const hWho = who.groundTruth.phones.find((p) => p.text === 'h');
      const hHouse = house.groundTruth.phones.find((p) => p.text === 'h');
      assert.ok(hHeat && hWho && hHouse);

      const f2Heat = meanCurve(sHeat.curves, 'f2', hHeat.xmin + 0.01, hHeat.xmax - 0.01);
      const f2Who = meanCurve(sWho.curves, 'f2', hWho.xmin + 0.01, hWho.xmax - 0.01);
      const f1House = meanCurve(sHouse.curves, 'f1', hHouse.xmin + 0.01, hHouse.xmax - 0.01);
      const f1Heat = meanCurve(sHeat.curves, 'f1', hHeat.xmin + 0.01, hHeat.xmax - 0.01);

      const minF2Span = voice === 'female' ? 1200 : 950;
      assert.ok(
        f2Heat - f2Who > minF2Span,
        `${voice}: /h/ F2 must coarticulate with upcoming /iː/ vs /uː/ (${f2Heat.toFixed(0)} vs ${f2Who.toFixed(0)} Hz)`
      );
      assert.ok(
        f1House - f1Heat > (voice === 'female' ? 360 : 300),
        `${voice}: /h/ F1 must coarticulate with open /aʊ/ vs close /iː/ (${f1House.toFixed(0)} vs ${f1Heat.toFixed(0)} Hz)`
      );
    }
  });

  it('models American /aɪ/ raising & full [ɪ] offglide, liquid F3/F2 contrasts, and sibilant vs interdental spectral hierarchy', () => {
    const sr = 24000;

    // 1. Pre-fortis /aɪ/ raising ("light") vs open /aɪ/ ("spy"), both reaching high-front [ɪ] offglide
    const lightSpy = compileEnglishUtterance('light / spy', { voice: 'female' });
    const sLightSpy = synthesizeFromPlan(lightSpy.plan, { sampleRate: sr });
    const ayVowels = lightSpy.groundTruth.phones.filter((p) => p.role === 'vowel' && p.text === 'aɪ');
    assert.equal(ayVowels.length, 2);

    const [vLight, vSpy] = ayVowels;
    const dLight = vLight.xmax - vLight.xmin;
    const dSpy = vSpy.xmax - vSpy.xmin;

    const f1LightOnset = meanCurve(sLightSpy.curves, 'f1', vLight.xmin + 0.12 * dLight, vLight.xmin + 0.30 * dLight);
    const f1SpyOnset = meanCurve(sLightSpy.curves, 'f1', vSpy.xmin + 0.12 * dSpy, vSpy.xmin + 0.30 * dSpy);
    assert.ok(
      f1SpyOnset - f1LightOnset > 65,
      `Expected pre-voiceless /aɪ/ raising (lower F1) in "light" (${f1LightOnset.toFixed(0)} Hz) vs "spy" (${f1SpyOnset.toFixed(0)} Hz)`
    );

    const f2LightOnset = meanCurve(sLightSpy.curves, 'f2', vLight.xmin + 0.12 * dLight, vLight.xmin + 0.28 * dLight);
    const f2LightOff = meanCurve(sLightSpy.curves, 'f2', vLight.xmin + 0.72 * dLight, vLight.xmin + 0.90 * dLight);
    assert.ok(
      f2LightOff - f2LightOnset > 850,
      `Expected crisp upward F2 glide into [ɪ] in "light", got ${f2LightOnset.toFixed(0)} -> ${f2LightOff.toFixed(0)} Hz`
    );

    // 2. Liquid contrasts: /l/ vs /ɹ/ F3 > 1000 Hz apart; coda dark [ɫ] F2 velarization in "feel"
    const lrFeel = compileEnglishUtterance('light / right / feel', { voice: 'female' });
    const sLrFeel = synthesizeFromPlan(lrFeel.plan, { sampleRate: sr });
    const lOnset = lrFeel.groundTruth.phones.find((p) => p.role === 'sonorant_initial' && p.text === 'l');
    const rOnset = lrFeel.groundTruth.phones.find((p) => p.role === 'sonorant_initial' && p.text === 'ɹ');
    const lDark = lrFeel.groundTruth.phones.find((p) => p.role === 'coda_lateral' && p.text === 'ɫ');
    assert.ok(lOnset && rOnset && lDark);

    const f3L = meanCurve(sLrFeel.curves, 'f3', lOnset.xmin + 0.01, lOnset.xmax - 0.01);
    const f3R = meanCurve(sLrFeel.curves, 'f3', rOnset.xmin + 0.01, rOnset.xmax - 0.01);
    const f2Dark = meanCurve(sLrFeel.curves, 'f2', lDark.xmin + 0.03, lDark.xmax - 0.01);
    assert.ok(f3L - f3R > 1050, `Expected > 1050 Hz F3 contrast between /l/ (${f3L.toFixed(0)}) and /ɹ/ (${f3R.toFixed(0)})`);
    assert.ok(f2Dark < 1120, `Expected velarized low F2 < 1120 Hz on coda dark [ɫ], got ${f2Dark.toFixed(0)} Hz`);

    // 3. Fricative place & sibilance hierarchy: /s/ > /ʃ/ in spectral centroid, sibilants >> /θ/ in RMS
    const fricSet = compileEnglishUtterance('sin / shin / thin', { voice: 'female' });
    const sFric = synthesizeFromPlan(fricSet.plan, { sampleRate: sr });
    const pS = fricSet.groundTruth.phones.find((p) => p.text === 's');
    const pSh = fricSet.groundTruth.phones.find((p) => p.text === 'ʃ');
    const pTh = fricSet.groundTruth.phones.find((p) => p.text === 'θ');
    assert.ok(pS && pSh && pTh);

    const centS = bandSpectralCentroid(sFric.pcm, sr, pS.xmin + 0.01, pS.xmax - 0.01, 2000, 9500);
    const centSh = bandSpectralCentroid(sFric.pcm, sr, pSh.xmin + 0.01, pSh.xmax - 0.01, 2000, 9500);
    assert.ok(
      centS > centSh + 1800,
      `Expected /s/ spectral centroid (${centS.toFixed(0)} Hz) > /ʃ/ (${centSh.toFixed(0)} Hz) + 1800 Hz`
    );

    const dbS = sliceRmsDb(sFric.pcm, sr, pS.xmin + 0.01, pS.xmax - 0.01);
    const dbSh = sliceRmsDb(sFric.pcm, sr, pSh.xmin + 0.01, pSh.xmax - 0.01);
    const dbTh = sliceRmsDb(sFric.pcm, sr, pTh.xmin + 0.01, pTh.xmax - 0.01);
    assert.ok(dbS - dbTh >= 9.5, `Expected sibilant /s/ >= 9.5 dB louder than non-sibilant /θ/ (${dbS.toFixed(1)} vs ${dbTh.toFixed(1)} dB)`);
    assert.ok(dbSh - dbTh >= 8.5, `Expected sibilant /ʃ/ >= 8.5 dB louder than non-sibilant /θ/ (${dbSh.toFixed(1)} vs ${dbTh.toFixed(1)} dB)`);
  });
});
