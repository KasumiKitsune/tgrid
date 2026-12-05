import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  resolveVoiceProfile,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import { compileMandarinUtterance } from 'klatt-lf-synth/frontends/mandarin';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';

/**
 * Compute RMS level in dBFS over `[t0, t1]` seconds.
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
  return 20 * Math.log10(Math.max(1e-9, Math.sqrt(sq / (i1 - i0))));
}

/**
 * Compute mean curve value over `[t0, t1]`.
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

const BENCHMARK_SENTENCE =
  '你好世界。今天天气真不错，我们一起去公园散步吧。银行行长说，这个问题其实很容易解决。';

describe('Mandarin Segmental Naturalness, Prosodic Elasticity & 6-Voice Persona Integration', () => {
  it('maintains 100% continuous voicing & cosine formant glides on intervocalic/post-nasal zero-initial semivowels [j, w, ɥ]', () => {
    installHanziResolver();
    const sr = 24000;

    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const comp = compileMandarinUtterance(BENCHMARK_SENTENCE, { voice });
      const synth = synthesizeFromPlan(comp.plan, { sampleRate: sr });

      const activeSyls = comp.groundTruth.syllables.filter((s) => Boolean(s.text));
      // Target post-voiced semivowel pairs: 们->一, 公->园, 个->问, 容->易
      const liaisonPairs = [
        ['们', '一'],
        ['公', '园'],
        ['个', '问'],
        ['容', '易'],
      ];

      for (const [prevHz, glideHz] of liaisonPairs) {
        const idx = activeSyls.findIndex(
          (s, i) => i > 0 && activeSyls[i - 1].text === prevHz && s.text === glideHz
        );
        assert.ok(idx > 0, `${voice}: expected adjacent syllable pair ${prevHz}${glideHz}`);
        const prevSyl = activeSyls[idx - 1];
        const curSyl = activeSyls[idx];

        // 1. Zero silence gap between preceding syllable and zero-initial glide syllable
        assert.ok(
          Math.abs(curSyl.xmin - prevSyl.xmax) < 1e-5,
          `${voice} ${prevHz}->${glideHz}: expected gapless syllable boundary`
        );
        const silBetween = comp.groundTruth.phones.find(
          (p) =>
            p.role === 'silence' &&
            p.xmin >= prevSyl.xmin + 0.01 &&
            p.xmax <= curSyl.xmax - 0.01
        );
        assert.equal(
          silBetween,
          undefined,
          `${voice} ${prevHz}->${glideHz}: must never insert silence before connected semivowel`
        );

        // 2. Glide phone exists and maintains modal av in [0.65, 0.85] with zero glottal choke or breathy Rd spike
        const glidePhone = comp.groundTruth.phones.find(
          (p) =>
            p.role === 'sonorant_initial' &&
            Math.abs(p.xmin - curSyl.xmin) < 1e-4
        );
        assert.ok(glidePhone, `${voice} ${prevHz}->${glideHz}: expected sonorant_initial glide phone`);

        const boundaryKnots = comp.plan.knots.filter(
          (k) => k.t >= glidePhone.xmin - 0.004 && k.t <= glidePhone.xmax + 0.008
        );
        assert.ok(boundaryKnots.length >= 3, `${voice} ${prevHz}->${glideHz}: expected smooth glide knots`);
        for (const k of boundaryKnots) {
          assert.ok(
            (k.av ?? 0) >= 0.65 && (k.av ?? 0) <= 0.86,
            `${voice} ${prevHz}->${glideHz}: glide av dipped/spiked to ${k.av?.toFixed(3)} at t=${k.t.toFixed(3)}s`
          );
          assert.ok(
            (k.rd ?? 1.0) <= 1.18,
            `${voice} ${prevHz}->${glideHz}: glide rd too breathy (${k.rd?.toFixed(3)})`
          );
          assert.equal(k.creak ?? 0, 0, `${voice} ${prevHz}->${glideHz}: expected zero creak`);
        }

        // 3. Synthesized F0 curve stays 100% voiced (> 85 Hz) across the entire transition
        for (let i = 0; i < synth.curves.times.length; i++) {
          const t = synth.curves.times[i];
          if (t >= prevSyl.xmax - 0.035 && t <= curSyl.xmin + 0.055) {
            assert.ok(
              synth.curves.f0[i] > 85,
              `${voice} ${prevHz}->${glideHz}: F0 dropped out to ${synth.curves.f0[i]} Hz at t=${t}s`
            );
          }
        }

        // 4. Boundary waveform RMS remains continuously voiced (no glottal stop energy hole)
        const boundaryDb = sliceRmsDb(synth.pcm, sr, curSyl.xmin - 0.015, curSyl.xmin + 0.025);
        assert.ok(
          boundaryDb > -25.0,
          `${voice} ${prevHz}->${glideHz}: boundary RMS too weak (${boundaryDb.toFixed(1)} dBFS)`
        );
      }

      // Verify smooth F2 directionality: 容(-ng) -> 易([j]) rises strongly in F2; 个([ɤ]) -> 问([w]) dips in F2
      const rongSyl = activeSyls.find((s) => s.text === '容');
      const yiSyl = activeSyls.find((s, i) => i > 0 && activeSyls[i - 1].text === '容' && s.text === '易');
      assert.ok(rongSyl && yiSyl);
      const f2RongTail = meanCurve(synth.curves, 'f2', rongSyl.xmax - 0.045, rongSyl.xmax - 0.020);
      const f2YiOnset = meanCurve(synth.curves, 'f2', yiSyl.xmin + 0.010, yiSyl.xmin + 0.045);
      assert.ok(
        f2YiOnset > f2RongTail + (voice === 'female' ? 650 : 520),
        `${voice}: expected strong smooth F2 rise from 容 (${f2RongTail.toFixed(0)} Hz) into 易 [j] (${f2YiOnset.toFixed(0)} Hz)`
      );

      const geSyl = activeSyls.find((s) => s.text === '个');
      const wenSyl = activeSyls.find((s) => s.text === '问');
      assert.ok(geSyl && wenSyl);
      const f2GeMid = meanCurve(synth.curves, 'f2', geSyl.xmin + 0.035, geSyl.xmax - 0.025);
      const f2WenGlide = meanCurve(synth.curves, 'f2', wenSyl.xmin, wenSyl.xmin + 0.028);
      assert.ok(
        f2WenGlide < f2GeMid - 180,
        `${voice}: expected labial-velar F2 dip from 个 (${f2GeMid.toFixed(0)} Hz) into 问 [w] (${f2WenGlide.toFixed(0)} Hz)`
      );
    }

    // Raw medial zero-initial Pinyin without y/w (i, u, v) also stays gapless & continuously voiced
    const rawMedial = compileMandarinUtterance('tian1 ian2 / gong1 uan2 / hen3 i4', { voice: 'female' });
    for (const pair of [
      ['tiān', 'ián'],
      ['gōng', 'uán'],
      ['hěn', 'ì'],
    ]) {
      const syls = rawMedial.groundTruth.syllables.filter((s) => Boolean(s.text));
      const idx = syls.findIndex((s, i) => i > 0 && syls[i - 1].pinyin === pair[0] && s.pinyin === pair[1]);
      assert.ok(idx > 0, `Expected pair ${pair.join(' ')}`);
      assert.ok(Math.abs(syls[idx].xmin - syls[idx - 1].xmax) < 1e-5, `Gap in ${pair.join('->')}`);
    }

    // Pure open zero-initials after pause use gentle click-free onset
    const openOnsets = compileMandarinUtterance('an1 / ai4 / er3 / ou1', { voice: 'female' });
    const openOut = synthesizeFromPlan(openOnsets.plan, { sampleRate: sr });
    let maxDelta = 0;
    for (let i = 1; i < openOut.pcm.length; i++) {
      const d = Math.abs(openOut.pcm[i] - openOut.pcm[i - 1]);
      if (d > maxDelta) maxDelta = d;
    }
    assert.ok(maxDelta < 0.35, `Expected click-free soft onset on open zero-initials, got maxDelta=${maxDelta.toFixed(3)}`);
  });

  it('breaks metronomic syllable timing in connected phrases (8.9–9.3s) while preserving full isolated 1–2 syllable drills', () => {
    installHanziResolver();
    const comp = compileMandarinUtterance(BENCHMARK_SENTENCE, { voice: 'female' });

    // 1. Connected 37-syllable passage lands naturally inside 8.85–9.35s (matching ~8.9–9.3s human/neural tempo)
    assert.ok(
      comp.plan.duration >= 8.85 && comp.plan.duration <= 9.35,
      `Expected natural conversational duration in [8.85s, 9.35s], got ${comp.plan.duration.toFixed(3)}s`
    );

    // 2. Prosodic-word foot elasticity & phrase-final lengthening inside connected phrases
    const syls = comp.groundTruth.syllables.filter((s) => Boolean(s.text));
    // "今天天气真不错": 今(foot_ini) < 天(foot_fin), and phrase-final 错 > medial 气/步
    const jin = syls[4];
    const tianFin = syls[5];
    const qiFin = syls[7];
    const cuoPhraseFin = syls[10];
    assert.equal(jin.text, '今');
    assert.equal(tianFin.text, '天');
    assert.equal(cuoPhraseFin.text, '错');

    const durOf = (s) => s.xmax - s.xmin;
    assert.ok(
      durOf(tianFin) > durOf(jin) * 1.05,
      `Expected disyllabic foot-final 天 (${(durOf(tianFin) * 1000).toFixed(0)}ms) > foot-initial 今 (${(durOf(jin) * 1000).toFixed(0)}ms)`
    );
    assert.ok(
      durOf(cuoPhraseFin) > durOf(qiFin) * 1.22,
      `Expected phrase-final lengthening on 错 (${(durOf(cuoPhraseFin) * 1000).toFixed(0)}ms) vs medial 气 (${(durOf(qiFin) * 1000).toFixed(0)}ms)`
    );

    // Compare connected medial syllable vs 2-syllable non-final citation syllable (~0.75–0.85x compression)
    const twoSylTian = compileMandarinUtterance('tian1 qi4', { voice: 'female' });
    const citTianSyl = twoSylTian.groundTruth.syllables.find((s) => Boolean(s.text));
    const tianMedialIni = syls[6]; // second 天 (foot_ini in 天气)
    assert.ok(citTianSyl && tianMedialIni.text === '天');
    const medialRatioIni = durOf(tianMedialIni) / durOf(citTianSyl);
    const medialRatioFin = durOf(tianFin) / durOf(citTianSyl);
    assert.ok(
      medialRatioIni >= 0.72 && medialRatioIni <= 0.85,
      `Expected connected foot-initial 天 compression ratio in [0.72, 0.85], got ${medialRatioIni.toFixed(3)}`
    );
    assert.ok(
      medialRatioFin >= 0.75 && medialRatioFin <= 0.87,
      `Expected connected foot-final 天 compression ratio in [0.75, 0.87], got ${medialRatioFin.toFixed(3)}`
    );

    // 3. Isolated 1–2 syllable teaching drills retain generous full duration & crisp VOT contrast
    const bapa = compileMandarinUtterance('ba1 / pa1', { voice: 'female' });
    const bpSyls = bapa.groundTruth.syllables.filter((s) => Boolean(s.text));
    assert.equal(bpSyls.length, 2);
    assert.ok(durOf(bpSyls[0]) >= 0.25, `Expected full pedagogical ba1 duration >= 250ms, got ${(durOf(bpSyls[0]) * 1000).toFixed(0)}ms`);
    assert.ok(durOf(bpSyls[1]) >= 0.29, `Expected full pedagogical pa1 duration >= 290ms, got ${(durOf(bpSyls[1]) * 1000).toFixed(0)}ms`);

    const pRel = bapa.groundTruth.phones.find((p) => p.role === 'stop_release');
    const phAsp = bapa.groundTruth.phones.find((p) => p.role === 'aspiration');
    assert.ok(pRel && phAsp);
    assert.ok(durOf(pRel) <= 0.026, `ba1 VOT should stay short (<=26ms), got ${(durOf(pRel) * 1000).toFixed(1)}ms`);
    assert.ok(durOf(phAsp) >= 0.065, `pa1 VOT should stay clearly aspirated (>=65ms), got ${(durOf(phAsp) * 1000).toFixed(1)}ms`);
  });

  it('keeps first 55%–60% of nasalized rhymes bright & oral (wNas <= 0.08) and articulates clear modal neutral tones (95–125 ms, zero creak)', () => {
    installHanziResolver();
    const sr = 24000;

    // 1. Oral vowel brightness before -n / -ng transition across 今天, 银行行长, 公园
    const nasalTest = compileMandarinUtterance('今天 银行行长 公园', { voice: 'female' });
    const nasalSynth = synthesizeFromPlan(nasalTest.plan, { sampleRate: sr });
    const phones = nasalTest.groundTruth.phones;

    for (let i = 0; i < phones.length - 1; i++) {
      if (phones[i].role === 'vowel' && phones[i + 1].role === 'coda_nasal') {
        const vPhone = phones[i];
        const cPhone = phones[i + 1];
        const rhymeStart = vPhone.xmin;
        const rhymeDur = cPhone.xmax - rhymeStart;
        const oralCutoff = rhymeStart + 0.58 * rhymeDur;

        const oralKnots = nasalTest.plan.knots.filter(
          (k) => k.t >= rhymeStart + 0.002 && k.t <= oralCutoff
        );
        assert.ok(oralKnots.length >= 4, `Expected >=4 oral-core knots in ${vPhone.text}+${cPhone.text}`);
        for (const k of oralKnots) {
          assert.ok(
            (k.wNas ?? 0) <= 0.08,
            `Expected pure oral resonance (wNas <= 0.08) in first 58% of ${vPhone.text}+${cPhone.text}, got wNas=${k.wNas?.toFixed(3)}`
          );
        }

        const codaKnots = nasalTest.plan.knots.filter(
          (k) => k.t >= cPhone.xmin + 0.005 && k.t <= cPhone.xmax - 0.008
        );
        assert.ok(
          codaKnots.some((k) => (k.wNas ?? 0) >= 0.60 && (k.wNas ?? 0) <= 0.82),
          `Expected warm balanced nasal coupling in coda ${cPhone.text}`
        );
      }
    }

    // Verify F2 place distinction between alveolar -n (银 yin2) and velar -ng (行 hang2)
    const nCodaPhones = phones.filter((p) => p.role === 'coda_nasal' && p.text === 'n');
    const ngCodaPhones = phones.filter((p) => p.role === 'coda_nasal' && p.text === 'ŋ');
    assert.ok(nCodaPhones.length >= 3 && ngCodaPhones.length >= 3);
    const f2YinN = meanCurve(nasalSynth.curves, 'f2', nCodaPhones[2].xmin, nCodaPhones[2].xmax);
    const f2HangNg = meanCurve(nasalSynth.curves, 'f2', ngCodaPhones[0].xmin, ngCodaPhones[0].xmax);
    assert.ok(
      f2YinN > f2HangNg + 500,
      `Expected alveolar -n F2 (${f2YinN.toFixed(0)} Hz) > velar -ng F2 (${f2HangNg.toFixed(0)} Hz) + 500 Hz`
    );

    // 2. Neutral-tone clarity (men5, ge5, ba5, de5, le5, ma5, ne5): 95–125 ms short vowel core, avPeak ~ 0.62–0.74, creak = 0
    const neutralPhrase = '我们 这个 散步吧 他的 来了 好吗 你呢';
    const neuComp = compileMandarinUtterance(neutralPhrase, { voice: 'female' });
    const neuSynth = synthesizeFromPlan(neuComp.plan, { sampleRate: sr });

    // Strictly monotonic knot timestamps & zero creak across entire plan
    for (let i = 0; i < neuComp.plan.knots.length; i++) {
      const k = neuComp.plan.knots[i];
      assert.equal(k.creak ?? 0, 0, `Expected zero creak at knot ${i} (t=${k.t.toFixed(4)}s)`);
      if (i > 0) {
        assert.ok(
          k.t > neuComp.plan.knots[i - 1].t,
          `Non-monotonic knot timestamp at ${i}: ${k.t} <= ${neuComp.plan.knots[i - 1].t}`
        );
      }
    }

    const expectedNeutralChars = ['们', '个', '吧', '的', '了', '吗', '呢'];
    const neuSyls = neuComp.groundTruth.syllables.filter((s) =>
      expectedNeutralChars.includes(s.text)
    );
    assert.equal(neuSyls.length, 7, 'Expected all 7 neutral-tone clitics');

    for (const ns of neuSyls) {
      assert.equal(ns.surfaceTone, 5, `${ns.text}: expected neutral surfaceTone 5`);
      const vPhone = neuComp.groundTruth.phones.find(
        (p) => p.role === 'vowel' && p.xmin >= ns.xmin - 1e-4 && p.xmax <= ns.xmax + 1e-4
      );
      assert.ok(vPhone, `${ns.text}: missing vowel phone`);
      const vDurMs = (vPhone.xmax - vPhone.xmin) * 1000;
      assert.ok(
        vDurMs >= 94 && vDurMs <= 126,
        `${ns.text} (${ns.rawPinyin}): expected clear short vowel core in [94, 126] ms, got ${vDurMs.toFixed(1)} ms`
      );

      const vKnots = neuComp.plan.knots.filter(
        (k) => k.t >= vPhone.xmin + 0.005 && k.t <= vPhone.xmax - 0.015
      );
      const maxAv = Math.max(...vKnots.map((k) => k.av ?? 0));
      assert.ok(
        maxAv >= 0.60 && maxAv <= 0.75,
        `${ns.text}: expected gentle audible neutral-tone avPeak in [0.60, 0.75], got ${maxAv.toFixed(3)}`
      );

      const vRmsDb = sliceRmsDb(neuSynth.pcm, sr, vPhone.xmin, vPhone.xmax);
      assert.ok(
        vRmsDb > -24.5,
        `${ns.text}: neutral vowel core sounded swallowed (${vRmsDb.toFixed(1)} dBFS)`
      );
    }
  });

  it('wires all 6 vocal-tract profiles via resolveVoiceProfile with non-uniform formant/bandwidth scaling and 100% female/male compatibility', () => {
    installHanziResolver();
    assert.equal(SUPPORTED_VOICES.length, 6);
    assert.equal(resolveVoiceProfile(undefined).id, 'female');
    assert.equal(resolveVoiceProfile('unknown_voice').id, 'female');

    /** @type {Record<string, ReturnType<typeof compileMandarinUtterance>>} */
    const compiledByVoice = {};
    /** @type {Record<string, ReturnType<typeof synthesizeFromPlan>>} */
    const synthByVoice = {};

    for (const voice of SUPPORTED_VOICES) {
      const comp = compileMandarinUtterance('你好世界，我们一起去公园吧。', { voice });
      assert.equal(comp.plan.voice, voice, `plan.voice must equal ${voice}`);
      assert.equal(comp.meta.voice, voice, `meta.voice must equal ${voice}`);

      const prof = VOICE_PROFILES[voice];
      const expectedF0Ref = (prof.gender === 'male' ? 136.0 : 232.0) * prof.f0Scale;
      assert.ok(
        Math.abs(comp.meta.f0Ref - expectedF0Ref) < 1e-6,
        `${voice}: expected f0Ref=${expectedF0Ref}, got ${comp.meta.f0Ref}`
      );

      // Default 'female' and 'male' keep unit scaling (vtScale === 1.0)
      if (voice === 'female' || voice === 'male') {
        assert.equal(comp.plan.vtScale, 1.0);
      }

      const synth = synthesizeFromPlan(comp.plan, { sampleRate: 24000 });
      let peak = 0;
      for (let i = 0; i < synth.pcm.length; i++) {
        const v = Math.abs(synth.pcm[i]);
        assert.ok(Number.isFinite(v), `${voice}: non-finite sample at ${i}`);
        if (v > peak) peak = v;
      }
      assert.ok(peak >= 0.25 && peak <= 0.98, `${voice}: peak ${peak.toFixed(3)} out of range`);

      compiledByVoice[voice] = comp;
      synthByVoice[voice] = synth;
    }

    // Verify F0 hierarchy within female and male families
    assert.ok(compiledByVoice.female_warm.meta.f0Ref < compiledByVoice.female.meta.f0Ref);
    assert.ok(compiledByVoice.female.meta.f0Ref < compiledByVoice.female_bright.meta.f0Ref);
    assert.ok(compiledByVoice.male_deep.meta.f0Ref < compiledByVoice.male.meta.f0Ref);
    assert.ok(compiledByVoice.male.meta.f0Ref < compiledByVoice.male_bright.meta.f0Ref);

    // Verify non-uniform formantScale & bwScale & rdOffset reflected in vowel knots ("好" hao3 vowel core)
    const haoVowel = compiledByVoice.female.groundTruth.phones.find((p) => p.text === 'ɑʊ');
    assert.ok(haoVowel, 'Expected ɑʊ vowel in 好');
    const tMid = 0.5 * (haoVowel.xmin + haoVowel.xmax);

    const nearestKnot = (comp, t) =>
      comp.plan.knots.reduce((best, cur) =>
        Math.abs(cur.t - t) < Math.abs(best.t - t) ? cur : best
      );

    const kFemWarm = nearestKnot(compiledByVoice.female_warm, tMid);
    const kFem = nearestKnot(compiledByVoice.female, tMid);
    const kFemBright = nearestKnot(compiledByVoice.female_bright, tMid);
    assert.ok((kFemWarm.f2 ?? 0) < (kFem.f2 ?? 0) && (kFem.f2 ?? 0) < (kFemBright.f2 ?? 0));
    assert.ok((kFemWarm.bw1 ?? 0) > (kFem.bw1 ?? 0) && (kFem.bw1 ?? 0) > (kFemBright.bw1 ?? 0));
    assert.ok((kFemWarm.rd ?? 0) > (kFem.rd ?? 0) && (kFem.rd ?? 0) > (kFemBright.rd ?? 0));

    const kMaleDeep = nearestKnot(compiledByVoice.male_deep, tMid);
    const kMale = nearestKnot(compiledByVoice.male, tMid);
    const kMaleBright = nearestKnot(compiledByVoice.male_bright, tMid);
    assert.ok((kMaleDeep.f1 ?? 0) < (kMale.f1 ?? 0) && (kMale.f1 ?? 0) < (kMaleBright.f1 ?? 0));
    assert.ok((kMaleDeep.f2 ?? 0) < (kMale.f2 ?? 0) && (kMale.f2 ?? 0) < (kMaleBright.f2 ?? 0));
    assert.ok((kMaleDeep.bw2 ?? 0) > (kMale.bw2 ?? 0) && (kMale.bw2 ?? 0) > (kMaleBright.bw2 ?? 0));

    // Verify synthesized curves preserve F2 ordering across all 6 vocal-tract profiles
    const f2Mean = (v) => meanCurve(synthByVoice[v].curves, 'f2', haoVowel.xmin + 0.02, haoVowel.xmax - 0.02);
    assert.ok(f2Mean('male_deep') < f2Mean('male') && f2Mean('male') < f2Mean('male_bright'));
    assert.ok(f2Mean('female_warm') < f2Mean('female') && f2Mean('female') < f2Mean('female_bright'));
  });
});
