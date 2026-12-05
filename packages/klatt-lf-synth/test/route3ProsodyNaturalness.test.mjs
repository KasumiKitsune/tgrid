import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { synthesizeFromPlan } from '../dist/dsp.js';
import {
  compileMandarinUtterance,
  parsePinyinSequence,
} from '../dist/frontends/mandarin.js';
import {
  compileEnglishUtterance,
  parseEnglishSequence,
} from '../dist/frontends/english.js';
import {
  annotateEnglishProsody,
  evalEnglishSubglottalArch,
} from '../dist/frontends/english/prosody.js';
import { compileJapaneseUtterance } from '../dist/frontends/japanese.js';
import {
  compileIpaUtterance,
  parseIpaSequence,
  buildIpaProsodyPlan,
} from '../dist/frontends/ipa.js';

const SR = 24000;

function rmsDb(pcm, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * SR));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * SR));
  if (i1 <= i0) return -90;
  let sq = 0;
  for (let i = i0; i < i1; i++) sq += pcm[i] * pcm[i];
  return 20 * Math.log10(Math.max(1e-9, Math.sqrt(sq / (i1 - i0))));
}

function peakRmsDb25ms(pcm, t0, t1) {
  const win = Math.round(0.025 * SR);
  const hop = Math.round(0.005 * SR);
  const i0 = Math.max(0, Math.floor(t0 * SR));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * SR));
  let best = -90;
  for (let st = i0; st + win <= i1; st += hop) {
    let sq = 0;
    for (let k = 0; k < win; k++) sq += pcm[st + k] * pcm[st + k];
    const db = 20 * Math.log10(Math.max(1e-9, Math.sqrt(sq / win)));
    if (db > best) best = db;
  }
  return best <= -89 ? rmsDb(pcm, t0, t1) : best;
}

function stats(arr) {
  const mean = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const variance = arr.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, arr.length);
  const std = Math.sqrt(variance);
  return { mean, std, cv: std / Math.max(1e-9, Math.abs(mean)) };
}

function measureBroadbandRhythmCv(pcm) {
  const hop = Math.round(SR * 0.010);
  const win = Math.round(SR * 0.025);
  const envDb = [];
  const envT = [];
  for (let i = 0; i + win <= pcm.length; i += hop) {
    let sq = 0;
    for (let k = 0; k < win; k++) sq += pcm[i + k] * pcm[i + k];
    envDb.push(10 * Math.log10(sq / win + 1e-12));
    envT.push((i + win / 2) / SR);
  }
  const sm = envDb.map((v, i) => {
    const prev = envDb[Math.max(0, i - 1)];
    const next = envDb[Math.min(envDb.length - 1, i + 1)];
    return 0.25 * prev + 0.5 * v + 0.25 * next;
  });
  const maxDb = Math.max(...sm);
  const thresh = maxDb - 22.0;
  const peaks = [];
  for (let i = 2; i < sm.length - 2; i++) {
    if (
      sm[i] > thresh &&
      sm[i] >= sm[i - 1] &&
      sm[i] >= sm[i + 1] &&
      sm[i] > sm[i - 2] &&
      sm[i] > sm[i + 2]
    ) {
      if (peaks.length > 0 && envT[i] - peaks[peaks.length - 1].t < 0.11) {
        if (sm[i] > peaks[peaks.length - 1].db) {
          peaks[peaks.length - 1] = { t: envT[i], db: sm[i] };
        }
      } else {
        peaks.push({ t: envT[i], db: sm[i] });
      }
    }
  }
  const iois = [];
  for (let i = 1; i < peaks.length; i++) {
    iois.push(peaks[i].t - peaks[i - 1].t);
  }
  return stats(iois).cv;
}

function assertMonotonicGroundTruth(gt, duration) {
  assert.ok(Math.abs(gt.duration - duration) < 1e-5);
  for (let i = 0; i < gt.phones.length; i++) {
    const p = gt.phones[i];
    assert.ok(p.xmax > p.xmin, `Non-positive phone span at ${i}`);
    if (i > 0) {
      assert.ok(Math.abs(p.xmin - gt.phones[i - 1].xmax) < 1e-6, `Phone gap at ${i}`);
    }
  }
}

describe('Route 3 — Subglottal Breath Arch, Foot/Phrase Rhythm Elasticity & Effort-Tilt Coupling', () => {
  it('1. Mandarin: eliminates metronomic 8-char clauses via 4-char PP sense-group lengthening, SylRhythmCV >= 0.46, SylPeakStd 2.5-3.3 dB, and subglottal arch', () => {
    const text = '春风拂过江南水乡，今天天气格外晴朗。';
    const res = compileMandarinUtterance(text, { voice: 'female', seed: 20261205 });
    const out = synthesizeFromPlan(res.plan, { sampleRate: SR });
    assert.ok(out.pcm.every((v) => Number.isFinite(v)));
    assertMonotonicGroundTruth(res.groundTruth, res.plan.duration);

    const syls = res.groundTruth.syllables.filter((s) => s.tone > 0);
    assert.equal(syls.length, 16);
    const durOf = (idx) => syls[idx].xmax - syls[idx].xmin;

    // 4-char Prosodic Phrase (PP) right-boundary lengthening vs preceding 3rd-char bridge slot
    // Clause 1: 春(0) 风(1) 拂(2) 过(3) | 江(4) 南(5) 水(6) 乡(7)
    assert.ok(
      durOf(3) > durOf(2) * 1.15,
      `Expected 4th-char PP boundary '过' (${(durOf(3) * 1000).toFixed(1)}ms) > 3rd-char '拂' (${(durOf(2) * 1000).toFixed(1)}ms) * 1.15`
    );
    assert.ok(durOf(5) > durOf(4) * 1.15, 'Expected foot-final 南 > foot-initial 江');
    assert.ok(durOf(7) > durOf(6) * 1.35, 'Expected clause-final 乡 > penultimate 水');

    // Clause 2: 今(8) 天(9) 天(10) 气(11) | 格(12) 外(13) 晴(14) 朗(15)
    assert.ok(
      durOf(11) > durOf(10) * 1.25,
      `Expected 4th-char PP boundary '气' (${(durOf(11) * 1000).toFixed(1)}ms) > 3rd-char '天' (${(durOf(10) * 1000).toFixed(1)}ms) * 1.25`
    );
    assert.ok(durOf(9) > durOf(8) * 1.12, 'Expected foot-final 天1 > foot-initial 今');
    assert.ok(durOf(13) > durOf(12) * 1.12, 'Expected foot-final 外 > foot-initial 格');
    assert.ok(durOf(15) > durOf(14) * 1.35, 'Expected sentence-final 朗 > penultimate 晴');

    // Quantitative naturalness targets: SylPeakStd in [2.5, 3.35] dB & SylRhythmCV >= 0.46
    const sylPeakDbs = syls.map((s) => peakRmsDb25ms(out.pcm, s.xmin, s.xmax));
    const sylPeakStd = stats(sylPeakDbs).std;
    const sylRhythmCv = measureBroadbandRhythmCv(out.pcm);
    assert.ok(
      sylPeakStd >= 2.50 && sylPeakStd <= 3.35,
      `Expected Mandarin 16-char SylPeakStd in [2.50, 3.35] dB, got ${sylPeakStd.toFixed(3)} dB`
    );
    assert.ok(
      sylRhythmCv >= 0.46,
      `Expected Mandarin 16-char SylRhythmCV >= 0.46, got ${sylRhythmCv.toFixed(3)}`
    );

    // Subglottal pressure arch & effort-tiltDb / Rd dynamic coupling on declarative clause
    const c2Start = syls[8].xmin;
    const c2End = syls[15].xmax;
    const c2Span = c2End - c2Start;
    const focalKnots = res.plan.knots.filter(
      (k) => k.t >= c2Start + 0.16 * c2Span && k.t <= c2Start + 0.48 * c2Span && k.av > 0.55
    );
    const tailKnots = res.plan.knots.filter(
      (k) => k.t >= c2Start + 0.74 * c2Span && k.t <= c2End - 0.025 && k.av > 0.35
    );
    assert.ok(focalKnots.length > 0 && tailKnots.length > 0);
    const maxFocalAv = Math.max(...focalKnots.map((k) => k.av));
    const meanTailAv = stats(tailKnots.map((k) => k.av)).mean;
    const minFocalTilt = Math.min(...focalKnots.map((k) => k.tiltDb ?? 0));
    const meanTailTilt = stats(tailKnots.map((k) => k.tiltDb ?? 0)).mean;
    const meanFocalRd = stats(focalKnots.map((k) => k.rd)).mean;
    const meanTailRd = stats(tailKnots.map((k) => k.rd)).mean;

    assert.ok(
      20 * Math.log10(maxFocalAv / meanTailAv) >= 1.6,
      'Expected subglottal focal peak av to exceed declarative tail mean av by >= 1.6 dB'
    );
    assert.ok(
      meanTailTilt - minFocalTilt >= 2.2,
      `Expected declarative tail tiltDb (${meanTailTilt.toFixed(2)}) >= 2.2 dB warmer than focal peak (${minFocalTilt.toFixed(2)})`
    );
    assert.ok(
      meanTailRd > meanFocalRd + 0.02,
      `Expected declarative tail Rd (${meanTailRd.toFixed(3)}) to relax above focal Rd (${meanFocalRd.toFixed(3)})`
    );
  });

  it('2. Mandarin: lightens medial bridge function words (把/在/和/过/的) and clause-final modal particles (呀/啊/吧/呢/吗/啦)', () => {
    const welcome = compileMandarinUtterance('欢迎来到语音合成的世界。', { voice: 'female' });
    const wSyls = welcome.groundTruth.syllables.filter((s) => s.tone > 0);
    assert.equal(wSyls.length, 11);
    const dLai = wSyls[2].xmax - wSyls[2].xmin;
    const dDao = wSyls[3].xmax - wSyls[3].xmin;
    const dDe = wSyls[8].xmax - wSyls[8].xmin;
    assert.ok(dDao > dLai * 1.18, 'Expected 4th-char PP boundary 到 > 3rd-char 来 * 1.18');
    assert.ok(dDe < dDao * 0.72, 'Expected structural particle 的 to be briskly lightened');

    const bridgeRes = compileMandarinUtterance('春风把柳枝吹过河岸，今天真暖和啊！', { voice: 'female' });
    const bridgeOut = synthesizeFromPlan(bridgeRes.plan, { sampleRate: SR });
    assert.ok(bridgeOut.pcm.every((v) => Number.isFinite(v)));
    const bSyls = bridgeRes.groundTruth.syllables.filter((s) => s.tone > 0);
    const maxAvIn = (s) =>
      Math.max(
        ...bridgeRes.plan.knots
          .filter((k) => k.t >= s.xmin && k.t <= s.xmax && k.av > 0.2)
          .map((k) => k.av)
      );
    // 春(0) 风(1) 把(2) 柳(3) 枝(4) 吹(5) 过(6) 河(7) 岸(8) | 今(9) 天(10) 真(11) 暖(12) 和(13) 啊(14)
    const baDur = bSyls[2].xmax - bSyls[2].xmin;
    const fengDur = bSyls[1].xmax - bSyls[1].xmin;
    const baTuckDb = 20 * Math.log10(maxAvIn(bSyls[1]) / maxAvIn(bSyls[2]));
    const baRmsDb = peakRmsDb25ms(bridgeOut.pcm, bSyls[2].xmin, bSyls[2].xmax);
    const fengRmsDb = peakRmsDb25ms(bridgeOut.pcm, bSyls[1].xmin, bSyls[1].xmax);
    assert.ok(baDur < fengDur * 0.85, 'Expected bridge preposition 把 shorter than preceding content noun 风');
    assert.ok(
      baTuckDb >= 1.5 && fengRmsDb - baRmsDb >= 1.4,
      `Expected 把 glottal av & RMS tucked >= 1.4 dB below 风 (avDrop=${baTuckDb.toFixed(2)} dB, rmsDrop=${(fengRmsDb - baRmsDb).toFixed(2)} dB)`
    );
    assert.equal(bSyls[14].tone, 5, 'Expected clause-final modal particle 啊 normalized to neutral tone 5');

    // Verify lexicalNeutralTone: false preserves citation tone on modal particle 啊 (a1)
    const citToks = parsePinyinSequence('你好啊', { lexicalNeutralTone: false }).filter(
      (t) => t.kind === 'syllable'
    );
    assert.equal(citToks[2].tone, 1);
  });

  it('3. English: applies smooth Breath-Group Subglottal Arch on wordCount >= 4 while embedding medial function words silkily', () => {
    // Short <= 3-word phrases keep identity subglottal multiplier (preserving minimal-pair & C+V liaison invariants)
    const shortToks = parseEnglishSequence('hold on now');
    annotateEnglishProsody(shortToks);
    const shortSyls = shortToks.filter((t) => t.kind === 'syllable');
    assert.equal(evalEnglishSubglottalArch(shortSyls[0], 0.5).gainMul, 1.0);

    const sentence = 'Calm morning light shines across the clear blue water.';
    const enRes = compileEnglishUtterance(sentence, { voice: 'female', seed: 20261205 });
    const enOut = synthesizeFromPlan(enRes.plan, { sampleRate: SR });
    assert.ok(enOut.pcm.every((v) => Number.isFinite(v)));
    assertMonotonicGroundTruth(enRes.groundTruth, enRes.plan.duration);

    const sylToks = enRes.tokens.filter((t) => t.kind === 'syllable');
    const gtSyls = enRes.groundTruth.syllables.filter((s) => s.text && s.text.trim() !== '');
    assert.equal(sylToks.length, gtSyls.length);

    // Subglottal arch envelope peaks on early-mid accented content words and exhales toward clause end
    const calmSubg = evalEnglishSubglottalArch(sylToks[0], 0.4); // Calm
    const lightSubg = evalEnglishSubglottalArch(sylToks[3], 0.4); // light (focal arch peak)
    const acrossSubg = evalEnglishSubglottalArch(sylToks[6], 0.4); // -cross in across
    const waterTailSubg = evalEnglishSubglottalArch(sylToks[sylToks.length - 1], 0.85); // -ter in water

    assert.ok(lightSubg.gainMul > calmSubg.gainMul, 'Expected breath arch to build from clause onset to early-mid focal peak');
    assert.ok(
      20 * Math.log10(lightSubg.gainMul / waterTailSubg.gainMul) >= 1.6,
      'Expected >= 1.6 dB breath-group exhalation from focal peak to declarative clause tail'
    );
    assert.ok(acrossSubg.gainMul < 0.88 && acrossSubg.durMul < 0.85, 'Expected medial preposition across to be prosodically subordinated');

    // Acoustic RMS & tiltDb verification: content stressed words stand clearly above embedded "across / the" while keeping them intelligible
    const idxShines = sylToks.findIndex((t) => t.word?.toLowerCase() === 'shines');
    const idxAcross2 = sylToks.findIndex((t, idx) => t.word?.toLowerCase() === 'across' && idx > 5);
    const idxThe = sylToks.findIndex((t) => t.word?.toLowerCase() === 'the');
    const idxBlue = sylToks.findIndex((t) => t.word?.toLowerCase() === 'blue');

    const shinesDb = peakRmsDb25ms(enOut.pcm, gtSyls[idxShines].xmin, gtSyls[idxShines].xmax);
    const acrossDb = peakRmsDb25ms(enOut.pcm, gtSyls[idxAcross2].xmin, gtSyls[idxAcross2].xmax);
    const theDb = peakRmsDb25ms(enOut.pcm, gtSyls[idxThe].xmin, gtSyls[idxThe].xmax);
    const blueDb = peakRmsDb25ms(enOut.pcm, gtSyls[idxBlue].xmin, gtSyls[idxBlue].xmax);

    assert.ok(shinesDb - acrossDb >= 2.0, `Expected 'shines' (${shinesDb.toFixed(1)}dB) >= 2.0 dB stronger than medial 'across' (${acrossDb.toFixed(1)}dB)`);
    assert.ok(blueDb - theDb >= 5.0, `Expected 'blue' (${blueDb.toFixed(1)}dB) >= 5.0 dB stronger than 'the' (${theDb.toFixed(1)}dB)`);
    assert.ok(theDb > -28.0 && acrossDb > -24.0, 'Embedded function words must remain crisp and audible');

    const meanTiltInSyl = (s) => {
      const ks = enRes.plan.knots.filter((k) => k.t >= s.xmin && k.t <= s.xmax && k.av > 0.25);
      return stats(ks.map((k) => k.tiltDb ?? 0)).mean;
    };
    assert.ok(
      meanTiltInSyl(gtSyls[idxAcross2]) - meanTiltInSyl(gtSyls[idxShines]) >= 2.2,
      'Expected medial bridge preposition across to have >= 2.2 dB warmer spectral tilt than accented shines'
    );
  });

  it('4. Japanese: shapes Accentual Phrase subglottal envelope with bright H* nucleus support and softer/warmer post-nuclear L tail while keeping mora timing', () => {
    const jaRes = compileJapaneseUtterance('千本桜の夜に、いのちが静かにひかる。', {
      voice: 'female',
      seed: 20261205,
    });
    const jaOut = synthesizeFromPlan(jaRes.plan, { sampleRate: SR });
    assert.ok(jaOut.pcm.every((v) => Number.isFinite(v)));
    assertMonotonicGroundTruth(jaRes.groundTruth, jaRes.plan.duration);

    // Pure modal phonation & strict zero-breathiness vowel core invariants
    assert.ok(jaRes.plan.knots.every((k) => (k.creak ?? 0) === 0));
    for (const ph of jaRes.groundTruth.phones.filter((p) => p.role === 'vowel')) {
      for (const k of jaRes.plan.knots) {
        if (k.t >= ph.xmin + 0.006 && k.t <= ph.xmax - 0.006) {
          assert.equal(k.ah ?? 0, 0, `Expected ah === 0 inside voiced Japanese vowel [${ph.text}]`);
        }
      }
    }

    const syls = jaRes.groundTruth.syllables.filter((s) => s.text && s.text.trim() !== '');
    const maxAvIn = (s) => {
      const ks = jaRes.plan.knots.filter((k) => k.t >= s.xmin && k.t <= s.xmax && k.av > 0.2);
      return Math.max(...ks.map((k) => k.av));
    };
    const meanTiltIn = (s) => {
      const ks = jaRes.plan.knots.filter((k) => k.t >= s.xmin && k.t <= s.xmax && k.av > 0.2);
      return stats(ks.map((k) => k.tiltDb ?? 0)).mean;
    };

    // AP 1: せ(0:L) ん(1:H) ぼ(2:H) ん(3:H) ざ(4:H*) く(5:L) ら(6:L) の(7:L)
    const zaStar = syls[4];
    const raPost = syls[6];
    const noPost = syls[7];
    assert.equal(zaStar.pitch, 'H*');
    assert.equal(raPost.pitch, 'L');

    const zaToRaDropDb = 20 * Math.log10(maxAvIn(zaStar) / maxAvIn(raPost));
    const zaToNoDropDb = 20 * Math.log10(maxAvIn(zaStar) / maxAvIn(noPost));
    assert.ok(
      zaToRaDropDb >= 1.2 && zaToRaDropDb <= 3.2 && zaToNoDropDb >= 1.2,
      `Expected Japanese post-nuclear L tail av softening >= 1.2 dB after H* (${zaToRaDropDb.toFixed(2)} dB, ${zaToNoDropDb.toFixed(2)} dB)`
    );
    assert.ok(
      meanTiltIn(zaStar) <= -1.4 && meanTiltIn(raPost) - meanTiltIn(syls[0]) >= 1.1,
      `Expected bright H* tilt (${meanTiltIn(zaStar).toFixed(2)} dB) and >= +1.1 dB post-nuclear L warming (${meanTiltIn(raPost).toFixed(2)} vs initial L ${meanTiltIn(syls[0]).toFixed(2)} dB)`
    );

    // AP 3: い(11:H*) の(12:L) ち(13:L) が(14:L)
    const iStar = syls[11];
    const gaPost = syls[14];
    assert.equal(iStar.pitch, 'H*');
    assert.ok(20 * Math.log10(maxAvIn(iStar) / maxAvIn(gaPost)) >= 1.2);
    assert.ok(meanTiltIn(gaPost) >= meanTiltIn(iStar) + 3.5);
  });

  it('5. Universal Tonal IPA: applies breath-group arch (0.88..1.08) & ±8% disyllabic micro-elasticity on 3+ syllable phrases while keeping 2-syllable invariants exact', () => {
    // Shanghai Wu 3-syllable tonal phrase: /zɑ̃˨˨ hɛ˥˥ ɦo˨˩/
    const wuuToks = parseIpaSequence('/zɑ̃˨˨ hɛ˥˥ ɦo˨˩/');
    const wuuSched = wuuToks.map((token, tokenIndex) => ({
      tokenIndex,
      token,
      tStart: 0.05 + tokenIndex * 0.22,
      tEnd: 0.05 + (tokenIndex + 1) * 0.22,
    }));
    const wuuPlan = buildIpaProsodyPlan(wuuSched, { f0Ref: 210, declination: true });
    assert.equal(wuuPlan.spans.length, 3);
    const [sp0, sp1, sp2] = wuuPlan.spans;

    assert.ok(
      sp0.amplitudeMul >= 0.94 && sp0.amplitudeMul <= 1.00 &&
        sp1.amplitudeMul >= 1.03 && sp1.amplitudeMul <= 1.085 &&
        sp2.amplitudeMul >= 0.87 && sp2.amplitudeMul <= 0.92,
      `Expected smooth breath-group amplitudeMul arch (0.88..1.08) across /zɑ̃˨˨ hɛ˥˥ ɦo˨˩/, got [${sp0.amplitudeMul.toFixed(3)}, ${sp1.amplitudeMul.toFixed(3)}, ${sp2.amplitudeMul.toFixed(3)}]`
    );

    // Effort-coupled spectral tilt & Rd relaxation from focal syllable to declarative tail
    const midFocalSamp = sp1.samples[Math.floor(sp1.samples.length / 2)];
    const endTailSamp = sp2.samples[sp2.samples.length - 1];
    assert.ok(endTailSamp.tiltDb > midFocalSamp.tiltDb + 3.0);
    assert.ok(endTailSamp.rdDelta > midFocalSamp.rdDelta + 0.15);

    // Multi-syllable unstressed non-final ±8% foot micro-elasticity vs exact 2-syllable invariants
    const twoSyl = compileIpaUtterance('/ta ta/', { voice: 'female' });
    const twoVowels = twoSyl.groundTruth.phones.filter((p) => p.role === 'vowel');
    assert.ok(
      Math.abs((twoVowels[1].xmax - twoVowels[1].xmin) / (twoVowels[0].xmax - twoVowels[0].xmin) - 1.18) < 0.01,
      '2-syllable IPA phrase-final 1.18x ratio must remain exact'
    );

    const fourSyl = compileIpaUtterance('/ta ta ta ta/', { voice: 'female' });
    const fourOut = synthesizeFromPlan(fourSyl.plan, { sampleRate: SR });
    assert.ok(fourOut.pcm.every((v) => Number.isFinite(v)));
    const fourVowels = fourSyl.groundTruth.phones.filter((p) => p.role === 'vowel');
    assert.equal(fourVowels.length, 4);
    const baseNonFinalDur = twoVowels[0].xmax - twoVowels[0].xmin;
    for (let i = 0; i < 3; i++) {
      const d = fourVowels[i].xmax - fourVowels[i].xmin;
      const ratio = d / baseNonFinalDur;
      assert.ok(
        ratio >= 0.915 && ratio <= 1.085,
        `Expected ±8% micro-elasticity on non-final IPA syllable ${i}, got ratio=${ratio.toFixed(3)}`
      );
    }
    assert.ok(
      fourVowels[1].xmax - fourVowels[1].xmin > (fourVowels[2].xmax - fourVowels[2].xmin) * 1.08,
      'Expected disyllabic foot contrast between syllable 2 (foot-final) and syllable 3 (pre-final weak)'
    );
  });
});
