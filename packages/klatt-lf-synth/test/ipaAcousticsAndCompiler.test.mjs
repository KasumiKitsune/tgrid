import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_VOICES,
  synthesizeFromPlan,
} from '../dist/dsp.js';
import {
  IPA_CONSONANT_TABLE_FEMALE,
  IPA_VOWEL_TABLE_FEMALE,
  resolveIpaConsonantSpec,
  resolveIpaVowelTarget,
} from '../dist/frontends/ipa/acousticMap.js';
import {
  compileIpaFromTokens,
  compileIpaUtterance,
} from '../dist/frontends/ipa/compiler.js';

const BASE_MODS = Object.freeze({
  aspirated: false,
  breathy: false,
  creaky: false,
  voiceless: false,
  nasalized: false,
  labialized: false,
  palatalized: false,
  velarized: false,
  pharyngealized: false,
  rhotic: false,
  unreleased: false,
  syllabic: false,
  nonSyllabic: false,
  centralized: false,
  dental: false,
  advanced: false,
  retracted: false,
  lengthMul: 1.0,
});

function seg(base, category, voiced, modOverrides = {}, raw) {
  return {
    raw: raw ?? base,
    base,
    category,
    voiced,
    modifiers: { ...BASE_MODS, ...modOverrides },
  };
}

function syl({
  raw = 'pa',
  ipa,
  onset = [],
  medial = [],
  nucleus = seg('a', 'vowel', true),
  offglide = [],
  coda = [],
  stress = 0,
  tone = { kind: 'level', targets: [3, 3], isChecked: false },
  wordInitial = true,
  wordFinal = true,
} = {}) {
  return {
    kind: 'syllable',
    raw,
    ipa: ipa ?? raw,
    onset,
    medial,
    nucleus,
    offglide,
    coda,
    stress,
    tone,
    wordInitial,
    wordFinal,
  };
}

function sliceRms(pcm, sr, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  if (i1 <= i0) return 0;
  let sq = 0;
  for (let i = i0; i < i1; i++) {
    sq += pcm[i] * pcm[i];
  }
  return Math.sqrt(sq / (i1 - i0));
}

function spectralCentroidSlice(pcm, sr, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  const nfft = 512;
  let weightedF = 0;
  let totalP = 0;
  const win = new Float64Array(nfft);
  for (let i = 0; i < nfft; i++) {
    win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nfft - 1));
  }
  for (let st = i0; st + nfft <= i1; st += 256) {
    for (let k = 1; k <= nfft >> 1; k++) {
      let re = 0;
      let im = 0;
      const w = (-2 * Math.PI * k) / nfft;
      for (let n = 0; n < nfft; n++) {
        const x = pcm[st + n] * win[n];
        re += x * Math.cos(w * n);
        im += x * Math.sin(w * n);
      }
      const p = re * re + im * im;
      const f = (k * sr) / nfft;
      weightedF += f * p;
      totalP += p;
    }
  }
  return totalP > 1e-18 ? weightedF / totalP : 0;
}

function assertGaplessMonotonicGroundTruth(gt, expectedDur) {
  assert.ok(Math.abs(gt.duration - expectedDur) < 1e-6, 'groundTruth.duration mismatch');
  assert.ok(gt.phones.length >= 3, 'Expected at least lead silence + phone + tail silence');
  assert.ok(gt.syllables.length >= 3, 'Expected at least lead silence + syllable + tail silence');

  assert.equal(gt.phones[0].xmin, 0);
  assert.ok(Math.abs(gt.phones[gt.phones.length - 1].xmax - expectedDur) < 1e-6);
  for (let i = 0; i < gt.phones.length; i++) {
    const p = gt.phones[i];
    assert.ok(p.xmax > p.xmin, `Phone[${i}] (${p.text}) non-positive span [${p.xmin}, ${p.xmax}]`);
    if (i > 0) {
      assert.ok(
        Math.abs(p.xmin - gt.phones[i - 1].xmax) < 1e-9,
        `Gap/overlap between phone[${i - 1}] and phone[${i}]`
      );
    }
  }

  assert.equal(gt.syllables[0].xmin, 0);
  assert.ok(Math.abs(gt.syllables[gt.syllables.length - 1].xmax - expectedDur) < 1e-6);
  for (let i = 0; i < gt.syllables.length; i++) {
    const s = gt.syllables[i];
    assert.ok(s.xmax > s.xmin, `Syllable[${i}] non-positive span`);
    if (i > 0) {
      assert.ok(
        Math.abs(s.xmin - gt.syllables[i - 1].xmax) < 1e-9,
        `Gap/overlap between syllable[${i - 1}] and syllable[${i}]`
      );
    }
  }

  for (let i = 1; i < gt.events.length; i++) {
    assert.ok(gt.events[i].t >= gt.events[i - 1].t, 'Events must be monotonically sorted');
  }
}

test('1. IPA 32+4 vowel truth table topology, Fant non-uniform male scaling, and 6-voice adaptation', () => {
  const requiredVowels = [
    'i', 'y', 'ɨ', 'ʉ', 'ɯ', 'ɯᵝ', 'u',
    'ɪ', 'ʏ', 'ʊ',
    'e', 'ᴇ', 'ø', 'ɘ', 'ɵ', 'ɤ', 'o',
    'ə', 'ɚ',
    'ɛ', 'œ', 'ɜ', 'ɞ', 'ʌ', 'ɔ',
    'æ', 'a', 'ɶ', 'ɐ', 'ᴀ', 'ɑ', 'ɒ',
    'ɿ', 'ʅ', 'ʮ', 'ʯ',
  ];

  assert.equal(Object.isFrozen(IPA_VOWEL_TABLE_FEMALE), true);
  for (const v of requiredVowels) {
    const entry = IPA_VOWEL_TABLE_FEMALE[v];
    assert.ok(entry, `Missing IPA vowel '${v}' in IPA_VOWEL_TABLE_FEMALE`);
    const [f1, f2, f3, f4] = entry.f;
    const [b1, b2, b3, b4] = entry.bw;
    assert.ok(f1 >= 250 && f1 < f2 && f2 < f3 && f3 < f4 && f4 <= 4500, `Invalid formant ordering on /${v}/: ${entry.f}`);
    assert.ok(b1 > 40 && b2 > 60 && b3 > 100 && b4 > 150, `Invalid bandwidths on /${v}/: ${entry.bw}`);
  }

  // Vowel quadrilateral height F1 strict monotonicity
  const f1Of = (v) => IPA_VOWEL_TABLE_FEMALE[v].f[0];
  const f2Of = (v) => IPA_VOWEL_TABLE_FEMALE[v].f[1];
  const f3Of = (v) => IPA_VOWEL_TABLE_FEMALE[v].f[2];

  assert.ok(f1Of('i') < f1Of('ɪ') && f1Of('ɪ') < f1Of('e') && f1Of('e') < f1Of('ᴇ') && f1Of('ᴇ') < f1Of('ɛ') && f1Of('ɛ') < f1Of('æ') && f1Of('æ') < f1Of('a'));
  assert.ok(f1Of('y') < f1Of('ʏ') && f1Of('ʏ') < f1Of('ø') && f1Of('ø') < f1Of('œ') && f1Of('œ') < f1Of('ɶ'));
  assert.ok(f1Of('u') < f1Of('ʊ') && f1Of('ʊ') < f1Of('o') && f1Of('o') < f1Of('ɔ') && f1Of('ɔ') < f1Of('ɒ'));
  assert.ok(f1Of('ɯ') < f1Of('ɤ') && f1Of('ɤ') < f1Of('ʌ') && f1Of('ʌ') < f1Of('ɑ'));

  // Backness F2 ordering & Sinological/Japanese contrasts
  assert.ok(f2Of('i') > f2Of('ɨ') && f2Of('ɨ') > f2Of('ɯ') && f2Of('ɯ') > f2Of('u'));
  assert.ok(f2Of('ɯᵝ') > f2Of('ɯ') && f2Of('ɯᵝ') > f2Of('u'), 'Japanese compressed [ɯᵝ] should have higher F2 than [ɯ, u]');
  assert.ok(f2Of('a') > f2Of('ᴀ') && f2Of('ᴀ') > f2Of('ɑ') && f2Of('ɑ') > f2Of('ɒ'));

  // Lip rounding lowers F2 and F3 across all 14 minimal pairs (including apical quartet)
  const roundPairs = [
    ['i', 'y'], ['ɪ', 'ʏ'], ['e', 'ø'], ['ɛ', 'œ'], ['a', 'ɶ'],
    ['ɨ', 'ʉ'], ['ɘ', 'ɵ'], ['ɜ', 'ɞ'],
    ['ɯ', 'u'], ['ɤ', 'o'], ['ʌ', 'ɔ'], ['ɑ', 'ɒ'],
    ['ɿ', 'ʮ'], ['ʅ', 'ʯ'],
  ];
  for (const [unrnd, rnd] of roundPairs) {
    assert.ok(f2Of(unrnd) > f2Of(rnd), `Expected F2(/${unrnd}/) > F2(/${rnd}/)`);
    assert.ok(f3Of(unrnd) > f3Of(rnd), `Expected F3(/${unrnd}/) > F3(/${rnd}/)`);
  }

  // Rhotic schwa & retroflex apical F3 depression
  assert.ok(f3Of('ɚ') < 1900, `Expected rhotic /ɚ/ F3 < 1900 Hz, got ${f3Of('ɚ')}`);
  assert.ok(f3Of('ʅ') < f3Of('ɿ') - 600, 'Retroflex apical [ʅ] must have much lower F3 than dental [ɿ]');

  // Fant non-uniform male ratios: [0.865, 0.848, 0.868, 0.858], with F2=0.89 on back rounded [u, o]
  const femI = resolveIpaVowelTarget(seg('i', 'vowel', true), 'female', 1.0);
  const maleI = resolveIpaVowelTarget(seg('i', 'vowel', true), 'male', 1.0);
  assert.ok(Math.abs(maleI.formants[0] / femI.formants[0] - 0.865) < 1e-6);
  assert.ok(Math.abs(maleI.formants[1] / femI.formants[1] - 0.848) < 1e-6);
  assert.ok(Math.abs(maleI.formants[2] / femI.formants[2] - 0.868) < 1e-6);
  assert.ok(Math.abs(maleI.formants[3] / femI.formants[3] - 0.858) < 1e-6);

  const femU = resolveIpaVowelTarget(seg('u', 'vowel', true), 'female', 1.0);
  const maleU = resolveIpaVowelTarget(seg('u', 'vowel', true), 'male', 1.0);
  const femO = resolveIpaVowelTarget(seg('o', 'vowel', true), 'female', 1.0);
  const maleO = resolveIpaVowelTarget(seg('o', 'vowel', true), 'male', 1.0);
  assert.ok(Math.abs(maleU.formants[1] / femU.formants[1] - 0.89) < 1e-6);
  assert.ok(Math.abs(maleO.formants[1] / femO.formants[1] - 0.89) < 1e-6);

  // All 6 voices + vtScale adaptation
  const f2ByVoice = Object.fromEntries(
    SUPPORTED_VOICES.map((v) => [v, resolveIpaVowelTarget(seg('e', 'vowel', true), v, 1.0).formants[1]])
  );
  assert.ok(f2ByVoice.female_warm < f2ByVoice.female && f2ByVoice.female < f2ByVoice.female_bright);
  assert.ok(f2ByVoice.male_deep < f2ByVoice.male && f2ByVoice.male < f2ByVoice.male_bright);
  const vtLong = resolveIpaVowelTarget(seg('a', 'vowel', true), 'female', 1.15);
  const vtShort = resolveIpaVowelTarget(seg('a', 'vowel', true), 'female', 0.88);
  assert.ok(vtLong.formants[0] < vtShort.formants[0] && vtLong.formants[1] < vtShort.formants[1]);
});

test('2. Full 74-consonant cross-linguistic coverage and place/manner acoustic ordering', () => {
  const requiredConsonants = [
    // Bilabial
    'p', 'b', 'm', 'ɸ', 'β', 'ʙ',
    // Labiodental
    'f', 'v', 'ʋ',
    // Dental / Alveolar
    'θ', 'ð', 't', 'd', 'n', 'l', 'ɬ', 'ɮ', 's', 'z', 'ts', 'dz', 'ɾ', 'r',
    // Retroflex / Postalveolar
    'ʈ', 'ɖ', 'ɳ', 'ɽ', 'ʂ', 'ʐ', 'ʈʂ', 'dʐ', 'ʃ', 'ʒ', 'tʃ', 'dʒ', 'ɹ', 'ɻ',
    // Alveolo-palatal / Palatal
    'ȶ', 'ȡ', 'ȵ', 'ȴ', 'c', 'ɟ', 'ɲ', 'ʎ', 'ç', 'ʝ', 'ɕ', 'ʑ', 'tɕ', 'dʑ', 'j', 'ɥ',
    // Velar
    'k', 'ɡ', 'ŋ', 'x', 'ɣ', 'w', 'ɰ',
    // Uvular
    'q', 'ɢ', 'ɴ', 'χ', 'ʁ', 'ʀ',
    // Pharyngeal / Glottal
    'ħ', 'ʕ', 'ʔ', 'h', 'ɦ',
    // Prenasalized stops
    'ᵐb', 'ⁿd', 'ᵑɡ',
  ];

  assert.equal(Object.isFrozen(IPA_CONSONANT_TABLE_FEMALE), true);
  for (const c of requiredConsonants) {
    const sp = IPA_CONSONANT_TABLE_FEMALE[c];
    assert.ok(sp, `Missing consonant '${c}' in IPA_CONSONANT_TABLE_FEMALE`);
    assert.equal(sp.base, c);
  }

  // Universal Cho & Ladefoged voiceless stop VOT hierarchy: bilabial < alveolar < retroflex < palatal < velar < uvular
  const vot = (b) => resolveIpaConsonantSpec(seg(b, 'stop', false), 'female', 1.0).votSec;
  assert.ok(vot('p') >= 0.008 && vot('p') < vot('t') && vot('t') <= vot('ʈ') && vot('ʈ') < vot('c') && vot('c') <= vot('k') && vot('k') < vot('q') && vot('q') <= 0.022);

  // Four-way sibilant spectral peak ordering: alveolar [s] > alveolo-palatal [ɕ] > postalveolar [ʃ] > retroflex [ʂ]
  const p1 = (b) => resolveIpaConsonantSpec(seg(b, 'fricative', false), 'female', 1.0).peak1;
  assert.ok(p1('s') > p1('ɕ') && p1('ɕ') > p1('ʃ') && p1('ʃ') > p1('ʂ'));

  // Pharyngeal [ħ, ʕ] and uvular [q, χ] show characteristic high F1 & low F2 locus
  const locPhar = resolveIpaConsonantSpec(seg('ħ', 'fricative', false), 'female', 1.0).locus;
  assert.ok(locPhar[0] > 600 && locPhar[1] < 1300, `Expected pharyngeal high F1 / low F2 locus, got ${locPhar}`);
});

test('3. 12 orthogonal IPA diacritic & secondary-articulation operators', () => {
  // 1) Nasalized vowel: wNas = 0.68, nasZeroHz = 480, B1 +85 Hz
  const plainA = resolveIpaVowelTarget(seg('a', 'vowel', true), 'female', 1.0);
  const nasA = resolveIpaVowelTarget(seg('a', 'vowel', true, { nasalized: true }, 'ã'), 'female', 1.0);
  assert.equal(nasA.wNas, 0.68);
  assert.equal(nasA.nasZeroHz, 480);
  assert.ok(Math.abs(nasA.bandwidths[0] - (plainA.bandwidths[0] + 85)) < 1e-6);

  // 2) Length multipliers (ː 1.65x, ˑ 1.28x, ̆ 0.58x)
  const longI = resolveIpaVowelTarget(seg('i', 'vowel', true, { lengthMul: 1.65 }, 'iː'));
  const shortI = resolveIpaVowelTarget(seg('i', 'vowel', true, { lengthMul: 0.58 }, 'ĭ'));
  assert.equal(longI.durationMul, 1.65);
  assert.equal(shortI.durationMul, 0.58);

  // 3) Labialized (lowers F2 & F3), 4) Palatalized (lifts F2 toward 2450 Hz),
  // 5) Velarized (lowers F2 toward 1050 Hz), 6) Pharyngealized (raises F1, lowers F2),
  // 7) Rhotic (pulls F3 down toward 1710 Hz)
  const plainT = resolveIpaConsonantSpec(seg('t', 'stop', false), 'female', 1.0);
  const labT = resolveIpaConsonantSpec(seg('t', 'stop', false, { labialized: true }, 'tʷ'), 'female', 1.0);
  const palP = resolveIpaConsonantSpec(seg('p', 'stop', false, { palatalized: true }, 'pʲ'), 'female', 1.0);
  const plainP = resolveIpaConsonantSpec(seg('p', 'stop', false), 'female', 1.0);
  const clearL = resolveIpaConsonantSpec(seg('l', 'liquid', true), 'female', 1.0);
  const darkL = resolveIpaConsonantSpec(seg('l', 'liquid', true, { velarized: true }, 'lˠ'), 'female', 1.0);
  const pharT = resolveIpaConsonantSpec(seg('t', 'stop', false, { pharyngealized: true }, 'tˤ'), 'female', 1.0);
  const rhotSchwa = resolveIpaVowelTarget(seg('ə', 'vowel', true, { rhotic: true }, 'ə˞'), 'female', 1.0);

  assert.ok(labT.locus[1] < plainT.locus[1] * 0.85 && labT.locus[2] < plainT.locus[2] * 0.93);
  assert.ok(palP.locus[1] > 2050 && palP.locus[1] > plainP.locus[1] + 900);
  assert.ok(darkL.locus[1] < 1180 && darkL.locus[1] < clearL.locus[1] - 350);
  assert.ok(pharT.locus[0] > plainT.locus[0] + 90 && pharT.locus[1] < plainT.locus[1] - 450);
  assert.ok(rhotSchwa.formants[2] < 1800, `Expected rhotic F3 ~1710 Hz, got ${rhotSchwa.formants[2]}`);

  // 8) Breathy, 9) Creaky, 10) Voiceless, 11) Unreleased, 12) Centralized / Advanced / Retracted
  const breathyE = resolveIpaVowelTarget(seg('e', 'vowel', true, { breathy: true }, 'e̤'));
  const creakyE = resolveIpaVowelTarget(seg('e', 'vowel', true, { creaky: true }, 'ḛ'));
  const voicelessN = resolveIpaConsonantSpec(seg('n', 'nasal', true, { voiceless: true }, 'n̥'));
  const unrelK = resolveIpaConsonantSpec(seg('k', 'stop', false, { unreleased: true }, 'k̚'));
  const advA = resolveIpaVowelTarget(seg('ɑ', 'vowel', true, { advanced: true }, 'ɑ̟'));
  const retE = resolveIpaVowelTarget(seg('e', 'vowel', true, { retracted: true }, 'e̠'));
  const centI = resolveIpaVowelTarget(seg('i', 'vowel', true, { centralized: true }, 'ï'));

  assert.ok(breathyE.rdDelta > 0.45 && breathyE.ahMin >= 0.50);
  assert.ok(creakyE.creakMin >= 0.55 && creakyE.rdDelta < 0);
  assert.equal(voicelessN.voiced, false);
  assert.equal(voicelessN.holdAv, 0);
  assert.equal(unrelK.burstAmp, 0);
  assert.equal(unrelK.burstSec, 0);
  assert.equal(unrelK.votSec, 0);
  assert.ok(advA.formants[1] > IPA_VOWEL_TABLE_FEMALE['ɑ'].f[1] + 100);
  assert.ok(retE.formants[1] < IPA_VOWEL_TABLE_FEMALE['e'].f[1] - 100);
  assert.ok(centI.formants[0] > IPA_VOWEL_TABLE_FEMALE['i'].f[0] + 40 && centI.formants[1] < IPA_VOWEL_TABLE_FEMALE['i'].f[1] - 300);
});

test('4. Four-way laryngeal VOT waveform synthesis ([pa, pʰa, ba, bʱa]) & DSP high-Rd breathy gate + knot tiltDb', () => {
  const sr = 24000;

  // 4A. Verify DSP explicit knot tiltDb wiring & high-Rd breathy adductGate relaxation
  const makeTiltPlan = (tiltDb) => ({
    duration: 0.36,
    voice: 'female',
    f0Ref: 220,
    vtScale: 1.0,
    seed: 777,
    noiseFloorDb: null,
    knots: [
      { t: 0.0, f0: 220, av: 0.0, rd: 0.95, tiltDb, f1: 720, f2: 1450, f3: 2850, f4: 4050 },
      { t: 0.04, f0: 220, av: 0.85, rd: 0.95, tiltDb, f1: 720, f2: 1450, f3: 2850, f4: 4050 },
      { t: 0.32, f0: 220, av: 0.85, rd: 0.95, tiltDb, f1: 720, f2: 1450, f3: 2850, f4: 4050 },
      { t: 0.36, f0: 220, av: 0.0, rd: 0.95, tiltDb, f1: 720, f2: 1450, f3: 2850, f4: 4050 },
    ],
    landmarks: [],
    stopClosures: [],
    consonants: [],
  });
  const brightOut = synthesizeFromPlan(makeTiltPlan(-3.5), { sampleRate: sr });
  const warmOut = synthesizeFromPlan(makeTiltPlan(6.0), { sampleRate: sr });
  const centBright = spectralCentroidSlice(brightOut.pcm, sr, 0.08, 0.28);
  const centWarm = spectralCentroidSlice(warmOut.pcm, sr, 0.08, 0.28);
  assert.ok(
    centBright > centWarm + 20,
    `Expected negative knot.tiltDb to yield brighter centroid (${centBright.toFixed(1)} Hz vs ${centWarm.toFixed(1)} Hz)`
  );

  // Verify high-Rd breathy vowel [e̤] (rd > 1.45, ah ~ 0.54) lets cascade breath through at high av
  const modalE = compileIpaFromTokens([syl({ raw: 'e', nucleus: seg('e', 'vowel', true) })], { seed: 99 });
  const breathyE = compileIpaFromTokens([syl({ raw: 'e̤', nucleus: seg('e', 'vowel', true, { breathy: true }, 'e̤') })], { seed: 99 });
  const outModalE = synthesizeFromPlan(modalE.plan, { sampleRate: sr });
  const outBreathyE = synthesizeFromPlan(breathyE.plan, { sampleRate: sr });
  assert.notDeepEqual(outModalE.pcm, outBreathyE.pcm);

  // 4B. Verify 4-way laryngeal VOT & phonation across [pa, pʰa, ba, bʱa]
  const buildStopSyl = (baseSym, voiced, modOverrides, label) => {
    const res = compileIpaFromTokens(
      [
        syl({
          raw: label,
          ipa: label,
          onset: [seg(baseSym, 'stop', voiced, modOverrides, label.slice(0, -1))],
          nucleus: seg('a', 'vowel', true),
          tone: { kind: 'level', targets: [3, 3], isChecked: false },
        }),
      ],
      { voice: 'female', seed: 202605 }
    );
    const audio = synthesizeFromPlan(res.plan, { sampleRate: sr });
    const onsetPhone = res.groundTruth.phones.find((p) => p.role === 'onset');
    const vowelPhone = res.groundTruth.phones.find((p) => p.role === 'vowel');
    const spec = resolveIpaConsonantSpec(
      seg(baseSym, 'stop', voiced, modOverrides),
      'female',
      1.0
    );
    return { res, audio, onsetPhone, vowelPhone, spec };
  };

  const unasp = buildStopSyl('p', false, {}, 'pa');
  const asp = buildStopSyl('p', false, { aspirated: true }, 'pʰa');
  const voiced = buildStopSyl('b', true, {}, 'ba');
  const slack = buildStopSyl('b', true, { breathy: true }, 'bʱa');

  // VOT timing invariants
  assert.ok(unasp.spec.votSec >= 0.008 && unasp.spec.votSec <= 0.022);
  assert.ok(asp.spec.votSec >= 0.055 && asp.spec.votSec <= 0.085 && asp.spec.ahLevel >= 0.68);
  assert.equal(voiced.spec.voicedStop, 0.88);
  assert.equal(voiced.spec.voiceBarAv, 0.38);
  assert.ok(slack.spec.votSec >= 0.048 && slack.spec.votSec <= 0.060);
  assert.ok(slack.spec.onsetRdDelta >= 0.60 && slack.spec.ahLevel >= 0.60 && slack.spec.voiceMod >= 0.80);

  // Closure voice-bar energy: [ba] closure has strong neck-wall murmur vs silent [pa] closure
  const closP = unasp.res.plan.stopClosures[0];
  const closB = voiced.res.plan.stopClosures[0];
  const rmsClosP = sliceRms(unasp.audio.pcm, sr, closP.start + 0.008, closP.end - 0.005);
  const rmsClosB = sliceRms(voiced.audio.pcm, sr, closB.start + 0.008, closB.end - 0.005);
  assert.ok(
    rmsClosB > rmsClosP * 8.0 && rmsClosB > 0.004,
    `Expected neck-wall voice bar during [ba] closure (rmsB=${rmsClosB.toFixed(5)} vs rmsP=${rmsClosP.toFixed(5)})`
  );

  // Long aspiration window in [pʰa] has longer onset duration & audible post-burst aspiration
  const durOnsetUnasp = unasp.onsetPhone.xmax - unasp.onsetPhone.xmin;
  const durOnsetAsp = asp.onsetPhone.xmax - asp.onsetPhone.xmin;
  assert.ok(durOnsetAsp > durOnsetUnasp + 0.040, 'Aspirated [pʰa] onset must exceed [pa] by > 40 ms VOT');
  const closPh = asp.res.plan.stopClosures[0];
  const rmsAspWindow = sliceRms(asp.audio.pcm, sr, closPh.end + 0.012, asp.onsetPhone.xmax - 0.004);
  assert.ok(rmsAspWindow > 0.012, `Expected audible homorganic aspiration in [pʰa] VOT, got RMS=${rmsAspWindow}`);

  // Slack/murmured [bʱa] exhibits voiced F0 during release AND depressed onset F0 (< [ba] < [pʰa])
  const closBh = slack.res.plan.stopClosures[0];
  const bhReleaseMid = 0.5 * (closBh.end + slack.onsetPhone.xmax);
  const bhMidIdx = Math.round(bhReleaseMid / 0.005);
  assert.ok(
    slack.audio.curves.f0[bhMidIdx] > 100,
    'Expected active vocal-fold vibration throughout [bʱa] breathy release'
  );
  const vOnsetF0 = (item) => {
    const idx = Math.round((item.vowelPhone.xmin + 0.010) / 0.005);
    return item.audio.curves.f0[idx];
  };
  assert.ok(
    vOnsetF0(slack) < vOnsetF0(voiced) && vOnsetF0(voiced) < vOnsetF0(asp),
    `Expected CF0 hierarchy [bʱa] (${vOnsetF0(slack)}) < [ba] (${vOnsetF0(voiced)}) < [pʰa] (${vOnsetF0(asp)})`
  );
});

test('5. Trill ~26 Hz periodic contact envelope ([r, ʀ, ʙ]), agile tap ([ɾ]), checked [-p̚, -t̚, -k̚] zero-burst & [-ʔ] glottal cutoff', () => {
  const sr = 24000;

  // 5A. Alveolar trill [ra] periodic av modulation (0.78 -> 0.18 -> 0.80)
  const trillRes = compileIpaFromTokens([
    syl({
      raw: 'ra',
      onset: [seg('r', 'trill', true)],
      nucleus: seg('a', 'vowel', true),
      tone: { kind: 'level', targets: [3, 3], isChecked: false },
    }),
  ]);
  const trillOut = synthesizeFromPlan(trillRes.plan, { sampleRate: sr });
  assert.ok(trillOut.pcm.every((x) => Number.isFinite(x)));
  const rPhone = trillRes.groundTruth.phones.find((p) => p.role === 'onset');
  const trillKnots = trillRes.plan.knots.filter((k) => k.t >= rPhone.xmin && k.t <= rPhone.xmax);
  const dipKnots = trillKnots.filter((k) => (k.av ?? 0) <= 0.22);
  const crestKnots = trillKnots.filter((k) => (k.av ?? 0) >= 0.75);
  assert.ok(dipKnots.length >= 2 && crestKnots.length >= 3, 'Trill [r] must contain >= 2 periodic contact dips and >= 3 open crests');

  // Verify actual synthesized waveform envelope dips during trill contacts
  const dipRms = sliceRms(trillOut.pcm, sr, dipKnots[0].t - 0.003, dipKnots[0].t + 0.003);
  const crestRms = sliceRms(trillOut.pcm, sr, crestKnots[0].t - 0.003, crestKnots[0].t + 0.003);
  assert.ok(crestRms > dipRms * 1.5, `Expected clear trill waveform amplitude modulation (crest=${crestRms.toFixed(4)}, dip=${dipRms.toFixed(4)})`);

  // 5B. Agile alveolar tap [aɾa] (~22 ms)
  const tapRes = compileIpaFromTokens([
    syl({ raw: 'a', nucleus: seg('a', 'vowel', true) }),
    syl({ raw: 'ɾa', onset: [seg('ɾ', 'tap', true)], nucleus: seg('a', 'vowel', true) }),
  ]);
  const tapPhone = tapRes.groundTruth.phones.find((p) => p.text === 'ɾ');
  const tapDur = tapPhone.xmax - tapPhone.xmin;
  assert.ok(tapDur >= 0.018 && tapDur <= 0.026, `Expected ~22 ms tap duration, got ${(tapDur * 1000).toFixed(1)} ms`);

  // 5C. Checked syllables [-p̚, -t̚, -k̚] vs open syllable & [-ʔ] glottal stop
  const openSyl = compileIpaFromTokens([
    syl({ raw: 'pa˥', onset: [seg('p', 'stop', false)], nucleus: seg('a', 'vowel', true), tone: { kind: 'level', targets: [5, 5], isChecked: false } }),
  ]);
  const chkP = compileIpaFromTokens([
    syl({
      raw: 'pap̚˥',
      onset: [seg('p', 'stop', false)],
      nucleus: seg('a', 'vowel', true),
      coda: [seg('p', 'stop', false, { unreleased: true }, 'p̚')],
      tone: { kind: 'checked', targets: [5], isChecked: true },
    }),
  ]);
  const chkT = compileIpaFromTokens([
    syl({
      raw: 'pat̚˥',
      onset: [seg('p', 'stop', false)],
      nucleus: seg('a', 'vowel', true),
      coda: [seg('t', 'stop', false, { unreleased: true }, 't̚')],
      tone: { kind: 'checked', targets: [5], isChecked: true },
    }),
  ]);
  const chkK = compileIpaFromTokens([
    syl({
      raw: 'pak̚˥',
      onset: [seg('p', 'stop', false)],
      nucleus: seg('a', 'vowel', true),
      coda: [seg('k', 'stop', false, { unreleased: true }, 'k̚')],
      tone: { kind: 'checked', targets: [5], isChecked: true },
    }),
  ]);
  const chkGlot = compileIpaFromTokens([
    syl({
      raw: 'paʔ˥',
      onset: [seg('p', 'stop', false)],
      nucleus: seg('a', 'vowel', true),
      coda: [seg('ʔ', 'stop', false, {}, 'ʔ')],
      tone: { kind: 'checked', targets: [5], isChecked: true },
    }),
  ]);

  const openVow = openSyl.groundTruth.phones.find((p) => p.role === 'vowel');
  const chkPVow = chkP.groundTruth.phones.find((p) => p.role === 'vowel');
  const ratioChecked = (chkPVow.xmax - chkPVow.xmin) / (openVow.xmax - openVow.xmin);
  assert.ok(
    ratioChecked >= 0.44 && ratioChecked <= 0.58,
    `Checked vowel should shorten to ~48%–56% of open vowel, got ${(ratioChecked * 100).toFixed(1)}%`
  );

  // Zero coda bursts on [-p̚, -t̚, -k̚, -ʔ] (only the 1 onset [p] burst exists!)
  for (const chk of [chkP, chkT, chkK, chkGlot]) {
    const codaPh = chk.groundTruth.phones.find((p) => p.role === 'coda');
    const codaBursts = chk.plan.consonants.filter((c) => c.start >= codaPh.xmin - 0.002);
    assert.equal(codaBursts.length, 0, 'Checked unreleased / glottal coda must emit ZERO burst turbulence');
    const pcm = synthesizeFromPlan(chk.plan, { sampleRate: sr }).pcm;
    const codaHoldRms = sliceRms(pcm, sr, codaPh.xmin + 0.008, codaPh.xmax - 0.003);
    assert.ok(codaHoldRms < 0.003, `Expected silent checked occlusion hold, got RMS=${codaHoldRms}`);
  }

  // Distinct formant place convergence at end of vowel: F2(-p̚) < F2(open a) < F2(-t̚)
  const endVowelKnot = (res) => {
    const vPh = res.groundTruth.phones.find((p) => p.role === 'vowel');
    const ks = res.plan.knots.filter((k) => k.t >= vPh.xmin && k.t <= vPh.xmax);
    return ks[ks.length - 1];
  };
  assert.ok(
    endVowelKnot(chkP).f2 < 1250 && endVowelKnot(chkT).f2 > 1750,
    `Expected bilabial F2 drop (${endVowelKnot(chkP).f2}) vs alveolar F2 rise (${endVowelKnot(chkT).f2})`
  );

  // Glottal coda [-ʔ] tightens rd -> ~0.65 and raises creak >= 0.50 at vowel end
  const glotEndK = endVowelKnot(chkGlot);
  assert.ok(glotEndK.rd <= 0.72 && glotEndK.creak >= 0.48, `Expected pressed glottal cutoff on [-ʔ], got rd=${glotEndK.rd}, creak=${glotEndK.creak}`);
});

test('6. Diphthong laxing, syllabic sonorants, prenasalized stops, high-F0 F1 guard, >=25ms silent F0 preset, speed [0.5..2.5], and gapless groundTruth', () => {
  const sr = 24000;

  // Complex multi-syllable tonal & prosodic utterance with pause, clusters, prenasalized, syllabic nasal, diphthong
  const tokens = [
    syl({
      raw: 'ˈstɹaɪ',
      onset: [
        seg('s', 'fricative', false),
        seg('t', 'stop', false),
        seg('ɹ', 'liquid', true),
      ],
      nucleus: seg('a', 'vowel', true),
      offglide: [seg('i', 'vowel', true, { nonSyllabic: true }, 'i̯')],
      stress: 1,
      tone: { kind: 'contour', targets: [5, 1], isChecked: false },
    }),
    { kind: 'pause', raw: '|', boundary: 'minor', durationSec: 0.10 },
    syl({
      raw: 'ᵐba˧˥',
      onset: [seg('ᵐb', 'stop', true)],
      nucleus: seg('a', 'vowel', true),
      tone: { kind: 'contour', targets: [3, 5], isChecked: false },
    }),
    syl({
      raw: 'm̩˨˩˦',
      nucleus: seg('m', 'nasal', true, { syllabic: true }, 'm̩'),
      tone: { kind: 'contour', targets: [2, 1, 4], isChecked: false },
    }),
    syl({
      raw: 'tə',
      onset: [seg('t', 'stop', false)],
      nucleus: seg('ə', 'vowel', true),
      tone: { kind: 'neutral', targets: [], isChecked: false },
    }),
  ];

  const compiled = compileIpaFromTokens(tokens, { voice: 'female', seed: 42 });
  assert.equal(compiled.plan.pitchSmoothSec, 0.0045);
  assert.equal(compiled.meta.lang, 'ipa');
  assert.equal(compiled.meta.syllableCount, 4);
  assert.equal(compiled.meta.hasLexicalTone, true);
  assertGaplessMonotonicGroundTruth(compiled.groundTruth, compiled.plan.duration);

  // Offglide 30% laxing check: /ai/ offglide F2 is relaxed below pure [i] (2810 Hz)
  const offPh = compiled.groundTruth.phones.find((p) => p.role === 'offglide');
  const offKnots = compiled.plan.knots.filter((k) => k.t >= offPh.xmin && k.t <= offPh.xmax);
  const maxOffF2 = Math.max(...offKnots.map((k) => k.f2));
  assert.ok(maxOffF2 > 2200 && maxOffF2 < 2600, `Expected 30%-relaxed offglide F2 in [2200, 2600] Hz, got ${maxOffF2}`);

  // Pre-phonatory >= 25 ms silent F0 presetting before utterance onset AND across pause (zero scoop!)
  const firstSylStart = compiled.groundTruth.syllables[1].xmin;
  const preLeadKnots = compiled.plan.knots.filter((k) => k.t <= firstSylStart - 0.025);
  assert.ok(preLeadKnots.length >= 1 && preLeadKnots.every((k) => k.av === 0));
  const pauseSpan = compiled.groundTruth.phones.find((p, idx) => idx > 0 && p.role === 'silence' && idx < compiled.groundTruth.phones.length - 1);
  const preAfterPauseKnots = compiled.plan.knots.filter(
    (k) => k.t > pauseSpan.xmin + 0.02 && k.t <= pauseSpan.xmax - 0.025
  );
  assert.ok(preAfterPauseKnots.length >= 1, 'Expected silent F0 preset knot >= 25 ms before post-pause syllable');

  // Synthesize full multi-syllable utterance cleanly
  const out = synthesizeFromPlan(compiled.plan, { sampleRate: sr });
  assert.ok(out.pcm.length > sr * 0.6 && out.pcm.every((x) => Number.isFinite(x)));

  // Syllabic nasal [m̩˨˩˦] carries full voiced harmonic contour + wNas >= 0.80
  const sylMPh = compiled.groundTruth.phones.find((p) => p.role === 'syllabic_consonant');
  const sylMKnots = compiled.plan.knots.filter((k) => k.t >= sylMPh.xmin + 0.01 && k.t <= sylMPh.xmax - 0.01);
  assert.ok(sylMKnots.every((k) => k.wNas >= 0.80 && k.av >= 0.65));

  // High-pitch F1 >= 1.065 * F0 vowel anti-muffle guard above 260 Hz (while onset nasal keeps physiological low F1!)
  const highPitchRes = compileIpaFromTokens(
    [
      syl({
        raw: 'mi˥',
        onset: [seg('m', 'nasal', true)],
        nucleus: seg('i', 'vowel', true),
        tone: { kind: 'level', targets: [5, 5], isChecked: false },
      }),
    ],
    { voice: 'female_bright', f0: 290 }
  );
  const mOnsetPh = highPitchRes.groundTruth.phones.find((p) => p.role === 'onset');
  const iVowPh = highPitchRes.groundTruth.phones.find((p) => p.role === 'vowel');
  const mKnotMid = highPitchRes.plan.knots.find((k) => k.t >= mOnsetPh.xmin + 0.015 && k.t <= mOnsetPh.xmax - 0.01);
  const iKnotsCore = highPitchRes.plan.knots.filter((k) => k.t >= iVowPh.xmin + 0.045 && k.t <= iVowPh.xmax - 0.02);
  assert.ok(mKnotMid.f1 < 350, `Constricted nasal [m] must retain physiological low F1 (${mKnotMid.f1})`);
  for (const k of iKnotsCore) {
    assert.ok(k.f1 >= 1.06 * k.f0, `High-pitch /i/ F1 (${k.f1.toFixed(1)}) must track >= 1.065 * F0 (${k.f0.toFixed(1)})`);
  }

  // Non-linear consonant agile speed scaling [0.5x..2.5x] with >= 0.35x consonant floor + string compileIpaUtterance
  const slow = compileIpaUtterance('/pa ta | ka/', { speed: 0.5 });
  const norm = compileIpaUtterance('/pa ta | ka/', { speed: 1.0 });
  const fast = compileIpaUtterance('/pa ta | ka/', { speed: 2.5 });
  assertGaplessMonotonicGroundTruth(slow.groundTruth, slow.plan.duration);
  assertGaplessMonotonicGroundTruth(norm.groundTruth, norm.plan.duration);
  assertGaplessMonotonicGroundTruth(fast.groundTruth, fast.plan.duration);
  assert.ok(slow.plan.duration > norm.plan.duration && norm.plan.duration > fast.plan.duration);

  const normOnsetDur = norm.groundTruth.phones.find((p) => p.role === 'onset').xmax - norm.groundTruth.phones.find((p) => p.role === 'onset').xmin;
  const fastOnsetDur = fast.groundTruth.phones.find((p) => p.role === 'onset').xmax - fast.groundTruth.phones.find((p) => p.role === 'onset').xmin;
  assert.ok(
    fastOnsetDur / normOnsetDur >= 0.35,
    `Consonant duration ratio at 2.5x (${(fastOnsetDur / normOnsetDur).toFixed(2)}) must respect 0.35x floor`
  );
});

test('7. Prosodic duration ratios (neutral 58%, primary stress 1.20x, phrase-final 1.18x), 4-way affricates [tɕ/tɕʰ/dʑ/dʑʱ], and uvular/bilabial trills [ʀ, ʙ]', () => {
  const sr = 24000;

  // Duration multipliers in non-final identical context
  const baseTwo = compileIpaFromTokens([
    syl({ raw: 'ta', onset: [seg('t', 'stop', false)], nucleus: seg('a', 'vowel', true), stress: 0 }),
    syl({ raw: 'ta', onset: [seg('t', 'stop', false)], nucleus: seg('a', 'vowel', true), stress: 0 }),
  ]);
  const stressTwo = compileIpaFromTokens([
    syl({ raw: 'ˈta', onset: [seg('t', 'stop', false)], nucleus: seg('a', 'vowel', true), stress: 1 }),
    syl({ raw: 'ta', onset: [seg('t', 'stop', false)], nucleus: seg('a', 'vowel', true), stress: 0 }),
  ]);
  const neutralTwo = compileIpaFromTokens([
    syl({
      raw: 'ta',
      onset: [seg('t', 'stop', false)],
      nucleus: seg('a', 'vowel', true),
      tone: { kind: 'neutral', targets: [], isChecked: false },
    }),
    syl({ raw: 'ta', onset: [seg('t', 'stop', false)], nucleus: seg('a', 'vowel', true), stress: 0 }),
  ]);

  const v1Dur = (res) => {
    const vows = res.groundTruth.phones.filter((p) => p.role === 'vowel');
    return vows[0].xmax - vows[0].xmin;
  };
  const v2Dur = (res) => {
    const vows = res.groundTruth.phones.filter((p) => p.role === 'vowel');
    return vows[1].xmax - vows[1].xmin;
  };

  assert.ok(Math.abs(v1Dur(stressTwo) / v1Dur(baseTwo) - 1.20) < 0.02, 'Primary stress should lengthen nucleus by 1.20x');
  assert.ok(Math.abs(v1Dur(neutralTwo) / v1Dur(baseTwo) - 0.58) < 0.02, 'Neutral tone should shorten nucleus to 58%');
  assert.ok(Math.abs(v2Dur(baseTwo) / v1Dur(baseTwo) - 1.18) < 0.02, 'Phrase-final syllable should lengthen nucleus by 1.18x');

  // Wu / Sinological 4-way alveolo-palatal affricate contrast [tɕi, tɕʰi, dʑi, dʑʱi] + [ʀa, ʙa]
  const affs = compileIpaFromTokens([
    syl({ raw: 'tɕi', onset: [seg('tɕ', 'affricate', false)], nucleus: seg('i', 'vowel', true) }),
    syl({ raw: 'tɕʰi', onset: [seg('tɕ', 'affricate', false, { aspirated: true }, 'tɕʰ')], nucleus: seg('i', 'vowel', true) }),
    syl({ raw: 'dʑi', onset: [seg('dʑ', 'affricate', true)], nucleus: seg('i', 'vowel', true) }),
    syl({ raw: 'dʑʱi', onset: [seg('dʑ', 'affricate', true, { breathy: true }, 'dʑʱ')], nucleus: seg('i', 'vowel', true) }),
    syl({ raw: 'ʀa', onset: [seg('ʀ', 'trill', true)], nucleus: seg('a', 'vowel', true) }),
    syl({ raw: 'ʙa', onset: [seg('ʙ', 'trill', true)], nucleus: seg('a', 'vowel', true) }),
  ]);
  assertGaplessMonotonicGroundTruth(affs.groundTruth, affs.plan.duration);
  const out = synthesizeFromPlan(affs.plan, { sampleRate: sr });
  assert.ok(out.pcm.every((v) => Number.isFinite(v)) && out.pcm.length > sr * 0.8);
});
