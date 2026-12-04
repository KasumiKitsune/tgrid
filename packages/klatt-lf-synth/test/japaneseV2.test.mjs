import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';

const useS3Build = existsSync(new URL('../dist-s3/frontends/japanese.js', import.meta.url));

/** @type {typeof import('../src/frontends/japanese.js')} */
const jaFrontend = await import(
  useS3Build ? '../dist-s3/frontends/japanese.js' : '../dist/frontends/japanese.js'
);

/** @type {typeof import('../src/presets/japanese.js')} */
const jaPresetsMod = await import(
  useS3Build ? '../dist-s3/presets/japanese.js' : '../dist/presets/japanese.js'
);

const {
  parseJapaneseSequence,
  compileJapaneseUtterance,
  compileUtterance,
  registerJapaneseLexicon,
  clearJapaneseLexicon,
  getJapaneseLexicon,
  JAPANESE_VOWEL_FORMANTS,
  VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE,
  JAPANESE_CONSONANT_SPECS_FEMALE,
} = jaFrontend;

const {
  JAPANESE_PRESETS,
  PRESETS,
  JAPANESE_PRACTICE_BANK,
  PRACTICE_BANK,
} = jaPresetsMod;

/**
 * @param {Float32Array} pcm
 */
function computeStats(pcm) {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] ?? 0;
    assert.ok(Number.isFinite(v), `Non-finite PCM sample at ${i}: ${v}`);
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sumSq += v * v;
  }
  return { peak, rms: Math.sqrt(sumSq / Math.max(1, pcm.length)) };
}

/**
 * @param {Float32Array} a
 * @param {Float32Array} b
 */
function computeDiffRms(a, b) {
  const n = Math.min(a.length, b.length);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    sq += d * d;
  }
  return Math.sqrt(sq / Math.max(1, n));
}

/**
 * @param {import('klatt-lf-synth/dsp').SynthesisCurves} curves
 * @param {'f0' | 'f1' | 'f2' | 'f3'} key
 * @param {number} t0
 * @param {number} t1
 * @param {boolean} [positiveOnly]
 */
function meanCurveInRange(curves, key, t0, t1, positiveOnly = false) {
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < curves.times.length; i++) {
    const t = curves.times[i] ?? 0;
    if (t >= t0 && t <= t1) {
      const val = curves[key][i] ?? 0;
      if (!positiveOnly || val > 0) {
        sum += val;
        cnt++;
      }
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

/**
 * @param {import('../src/frontends/japanese.js').JapaneseGroundTruth} gt
 * @param {number} planDuration
 * @param {string} label
 */
function assertStrictGroundTruth(gt, planDuration, label) {
  const { duration, syllables, phones, events, targetGuide } = gt;
  assert.equal(duration, planDuration, `${label}: duration mismatch`);
  assert.ok(duration > 0.15, `${label}: duration too short`);

  assert.equal(syllables[0]?.xmin, 0, `${label}: syllables[0].xmin !== 0`);
  assert.ok(Math.abs((syllables[syllables.length - 1]?.xmax ?? 0) - duration) < 1e-6);
  for (let i = 0; i < syllables.length; i++) {
    const cur = syllables[i];
    assert.ok(cur && cur.xmax > cur.xmin, `${label}: syllable ${i} non-monotonic`);
    if (i > 0) {
      const prev = syllables[i - 1];
      assert.ok(prev && Math.abs(cur.xmin - prev.xmax) < 1e-6, `${label}: syllable gap at ${i}`);
    }
  }

  assert.equal(phones[0]?.xmin, 0, `${label}: phones[0].xmin !== 0`);
  assert.ok(Math.abs((phones[phones.length - 1]?.xmax ?? 0) - duration) < 1e-6);
  for (let i = 0; i < phones.length; i++) {
    const p = phones[i];
    assert.ok(p && p.xmax > p.xmin, `${label}: phone ${i} non-monotonic`);
    if (i > 0) {
      const prev = phones[i - 1];
      assert.ok(prev && Math.abs(p.xmin - prev.xmax) < 1e-6, `${label}: phone gap at ${i}`);
      assert.ok(
        !(p.role === 'silence' && prev.role === 'silence'),
        `${label}: unmerged adjacent silence at ${i}`
      );
    }
  }

  for (let i = 1; i < events.length; i++) {
    assert.ok((events[i]?.t ?? 0) >= (events[i - 1]?.t ?? 0), `${label}: events out of order`);
  }

  const audibleLabels = phones.filter((p) => p.role !== 'silence').map((p) => p.text);
  assert.deepEqual(
    targetGuide.segments.map((s) => s.label),
    audibleLabels,
    `${label}: targetGuide.segments mismatch`
  );
}

describe('Japanese v0.2.0 Modular TS Frontend, Presets Decoupling & Pluggable Lexicon', () => {
  afterEach(() => {
    clearJapaneseLexicon();
  });

  it('decouples JAPANESE_PRESETS & JAPANESE_PRACTICE_BANK into src/presets/japanese.ts and keeps core lean', () => {
    assert.equal(compileUtterance, compileJapaneseUtterance);
    assert.equal(VOWEL_FORMANTS, JAPANESE_VOWEL_FORMANTS);
    assert.equal(JAPANESE_CONSONANT_SPECS_FEMALE, CONSONANT_SPECS_FEMALE);

    // Core frontend must NOT bundle pedagogical preset arrays at runtime
    assert.equal('JAPANESE_PRESETS' in jaFrontend, false);
    assert.equal('PRESETS' in jaFrontend, false);
    assert.equal('JAPANESE_PRACTICE_BANK' in jaFrontend, false);
    assert.equal('PRACTICE_BANK' in jaFrontend, false);

    // Presets module completeness & immutability
    assert.equal(PRESETS, JAPANESE_PRESETS);
    assert.equal(PRACTICE_BANK, JAPANESE_PRACTICE_BANK);
    assert.equal(Object.isFrozen(JAPANESE_PRESETS), true);
    assert.equal(Object.isFrozen(JAPANESE_PRACTICE_BANK), true);
    assert.equal(JAPANESE_PRESETS.length, 6);

    let totalPresetItems = 0;
    for (const grp of JAPANESE_PRESETS) {
      assert.ok(typeof grp.group === 'string' && grp.group.length > 0);
      assert.ok(typeof grp.description === 'string' && grp.description.length > 0);
      assert.ok(grp.items.length >= 3);
      for (const item of grp.items) {
        totalPresetItems++;
        const compiled = compileJapaneseUtterance(item.kana);
        assertStrictGroundTruth(compiled.groundTruth, compiled.plan.duration, `preset:${item.id}`);
        const synth = synthesizeFromPlan(compiled.plan, { sampleRate: 24000 });
        const { peak } = computeStats(synth.pcm);
        assert.ok(peak >= 0.2 && peak <= 0.99, `preset:${item.id} peak=${peak}`);
      }
    }
    assert.equal(totalPresetItems, 20);

    for (const lvl of /** @type {const} */ (['L1', 'L2', 'L3'])) {
      assert.equal(JAPANESE_PRACTICE_BANK[lvl].length, 4, `Expected 4 items in ${lvl}`);
      for (const quiz of JAPANESE_PRACTICE_BANK[lvl]) {
        assert.equal(quiz.level, lvl);
        assert.ok(quiz.focusHint.length > 5);
        const compiled = compileJapaneseUtterance(quiz, quiz.overrides);
        assertStrictGroundTruth(compiled.groundTruth, compiled.plan.duration, `quiz:${quiz.id}`);
      }
    }
  });

  it('segments Hiragana, Katakana, Hepburn & Kunrei Romaji, Yōon, Sokuon, and Chōon into accurate moras', () => {
    const hira = parseJapaneseSequence('さくら');
    const kata = parseJapaneseSequence('サクラ');
    assert.deepEqual(
      hira.map((t) => t.romaji),
      kata.map((t) => t.romaji)
    );
    assert.equal(hira.reduce((s, t) => s + (t.moraCount ?? 0), 0), 3);

    // Yōon + Chōon mora counting: とうきょう = 4 moras (とう=2 + きょう=2)
    const tokyo = compileJapaneseUtterance('とうきょう');
    assert.equal(tokyo.meta.syllableCount, 2);
    assert.equal(tokyo.meta.moraCount, 4);

    // Katakana chōonpu: コーヒー = 2 long syllables, 4 moras, accent 3
    const coffee = compileJapaneseUtterance('コーヒー');
    assert.equal(coffee.meta.syllableCount, 2);
    assert.equal(coffee.meta.moraCount, 4);
    assert.equal(coffee.tokens[0]?.wordAccent, 3);

    // Sokuon (促音): きて (2 moras) vs きって (3 moras, longer stop closure)
    const kite = compileJapaneseUtterance('きて');
    const kitte = compileJapaneseUtterance('きって');
    assert.equal(kite.meta.moraCount, 2);
    assert.equal(kitte.meta.moraCount, 3);
    assert.equal(kitte.tokens[1]?.geminate, true);
    const kiteCl = (kite.plan.stopClosures[1]?.end ?? 0) - (kite.plan.stopClosures[1]?.start ?? 0);
    const kitteCl = (kitte.plan.stopClosures[1]?.end ?? 0) - (kitte.plan.stopClosures[1]?.start ?? 0);
    assert.ok(kitteCl > kiteCl * 2.0, `Expected geminate closure > 2x single (${kitteCl} vs ${kiteCl})`);

    // Chōon (長音): おばさん (4 moras) vs おばあさん (5 moras, longer /aː/)
    const obasan = compileJapaneseUtterance('おばさん');
    const obaasan = compileJapaneseUtterance('おばあさん');
    assert.equal(obasan.meta.moraCount, 4);
    assert.equal(obaasan.meta.moraCount, 5);
    const shortAPhone = obasan.groundTruth.phones.find((p) => p.text === 'a');
    const longAPhone = obaasan.groundTruth.phones.find((p) => p.text === 'aː');
    assert.ok(shortAPhone && longAPhone);
    assert.ok(
      longAPhone.xmax - longAPhone.xmin > (shortAPhone.xmax - shortAPhone.xmin) * 1.65,
      'Long vowel [aː] must span ~2 moras compared to short [a]'
    );

    // Hepburn vs Kunrei romaji + macron equivalence
    const hepburn = parseJapaneseSequence('sha chi tsu fu tōkyō');
    const kunrei = parseJapaneseSequence('sya ti tu hu toukyou');
    assert.deepEqual(
      hepburn.map((t) => `${t.cons}:${t.vowel}:${t.moraCount}`),
      kunrei.map((t) => `${t.cons}:${t.vowel}:${t.moraCount}`)
    );
  });

  it('resolves 4-way homorganic moraic nasal assimilation ([m], [n], [ŋ], [ɰ̃])', () => {
    const fourWay = compileJapaneseUtterance('さんぽ / あんない / てんき / にほん', {
      voice: 'female',
    });
    assertStrictGroundTruth(fourWay.groundTruth, fourWay.plan.duration, '4way-N');

    const nasals = fourWay.groundTruth.phones.filter((p) => p.role === 'moraic_nasal');
    assert.deepEqual(
      nasals.map((p) => p.text),
      ['m', 'n', 'ŋ', 'ɰ̃'],
      'Expected bilabial [m], alveolar [n], velar [ŋ], and phrase-final [ɰ̃]'
    );

    // Verify front-velar [ŋʲ] before /ki/ has higher F2 than back-velar [ŋ] before /ga/
    const tenki = compileJapaneseUtterance('てんき', { voice: 'female', devoicing: false });
    const ongaku = compileJapaneseUtterance('おんがく', { voice: 'female', devoicing: false });
    const synthTenki = synthesizeFromPlan(tenki.plan, { sampleRate: 24000 });
    const synthOngaku = synthesizeFromPlan(ongaku.plan, { sampleRate: 24000 });
    const ngTenki = tenki.groundTruth.phones.find((p) => p.role === 'moraic_nasal');
    const ngOngaku = ongaku.groundTruth.phones.find((p) => p.role === 'moraic_nasal');
    assert.ok(ngTenki && ngOngaku);
    const f2Front = meanCurveInRange(synthTenki.curves, 'f2', ngTenki.xmin + 0.02, ngTenki.xmax - 0.02);
    const f2Back = meanCurveInRange(synthOngaku.curves, 'f2', ngOngaku.xmin + 0.02, ngOngaku.xmax - 0.02);
    assert.ok(f2Front > f2Back + 300, `Expected front-velar ŋ F2 (${f2Front}) > back-velar ŋ F2 (${f2Back})`);
  });

  it('verifies high-vowel devoicing A/B switch on すき, きた, and です', () => {
    for (const word of ['すき', 'きた', 'です']) {
      const onRes = compileJapaneseUtterance(word, { voice: 'female', devoicing: true, seed: 77 });
      const offRes = compileJapaneseUtterance(word, { voice: 'female', devoicing: false, seed: 77 });

      assert.equal(onRes.meta.devoicing, true);
      assert.equal(offRes.meta.devoicing, false);

      const devPhonesOn = onRes.groundTruth.phones.filter((p) => p.role === 'devoiced_vowel');
      const devPhonesOff = offRes.groundTruth.phones.filter((p) => p.role === 'devoiced_vowel');
      assert.equal(devPhonesOn.length, 1, `${word}: devoicing=true must produce 1 devoiced_vowel`);
      assert.equal(devPhonesOff.length, 0, `${word}: devoicing=false must produce 0 devoiced_vowels`);
      assert.ok(onRes.groundTruth.events.some((e) => e.kind === '元音清化'));

      const synthOn = synthesizeFromPlan(onRes.plan, { sampleRate: 24000 });
      const synthOff = synthesizeFromPlan(offRes.plan, { sampleRate: 24000 });

      const dSpan = devPhonesOn[0];
      assert.ok(dSpan);
      const f0On = meanCurveInRange(synthOn.curves, 'f0', dSpan.xmin + 0.008, dSpan.xmax - 0.008);
      assert.equal(f0On, 0, `${word}: devoiced vowel interior must have F0 = 0 Hz`);

      const voicedTarget = offRes.groundTruth.syllables.find((s) => s.text !== '' && (word === 'です' ? s.romaji === 'su' : true));
      assert.ok(voicedTarget);
      const f0Off = meanCurveInRange(
        synthOff.curves,
        'f0',
        voicedTarget.xmax - 0.045,
        voicedTarget.xmax - 0.012,
        true
      );
      assert.ok(f0Off > 160, `${word}: voiced vowel must retain modal F0 > 160 Hz (got ${f0Off})`);
      assert.ok(computeDiffRms(synthOn.pcm, synthOff.pcm) > 0.01);
    }
  });

  it('supports pluggable registerJapaneseLexicon for open-domain Kanji, accent kernel injection, and clean fallback', () => {
    assert.equal(getJapaneseLexicon(), null);
    assert.throws(() => compileJapaneseUtterance('音声学'), /暂不支持该日语汉字/);
    assert.throws(() => compileJapaneseUtterance('図書館'), /暂不支持该日语汉字/);

    /** @type {import('../src/frontends/japanese.js').JapaneseLexiconResolver} */
    const customResolver = (surface) => {
      switch (surface) {
        case '音声学':
          return { kana: 'おんせいがく', accent: 3 };
        case '音響':
          return { kana: 'オンキョウ', accent: 0 };
        case '日本語':
          return "にほ'んご"; // Override built-in Heiban (0) to Nakadaka (2) via "'" string
        case '日本':
          return { kana: 'にほん', accent: 0 }; // Override built-in accent 2 to Heiban 0
        case '京都':
          return { kana: 'きょうと', accent: 1 }; // Yōon digraph on mora 1
        case '図書館':
          return 'としょかん'; // Pure kana string without accent -> Heiban default
        default:
          return null; // Smooth fallback to built-in lexicon & kana/romaji rules
      }
    };

    registerJapaneseLexicon(customResolver);
    assert.equal(getJapaneseLexicon(), customResolver);

    // 1. Open-domain Kanji + accent kernel 3 -> L H H* L L L (6 moras)
    const onseigaku = compileJapaneseUtterance('音声学', { voice: 'female' });
    assertStrictGroundTruth(onseigaku.groundTruth, onseigaku.plan.duration, 'ext:音声学');
    assert.equal(onseigaku.meta.moraCount, 6);
    assert.equal(onseigaku.tokens[0]?.wordAccent, 3);
    assert.deepEqual(
      onseigaku.tokens.flatMap((t) => t.moraPitches ?? []),
      ['L', 'H', 'H*', 'L', 'L', 'L']
    );
    const synthOnsei = synthesizeFromPlan(onseigaku.plan, { sampleRate: 24000 });
    assert.ok(computeStats(synthOnsei.pcm).peak >= 0.2);

    // 2. Katakana reading + Heiban accent 0
    const onkyo = compileJapaneseUtterance('音響');
    assert.equal(onkyo.meta.moraCount, 4);
    assert.equal(onkyo.tokens[0]?.wordAccent, 0);
    assert.deepEqual(
      onkyo.tokens.flatMap((t) => t.moraPitches ?? []),
      ['L', 'H', 'H', 'H']
    );

    // 3. External priority over built-in words ('日本語' -> accent 2, '日本' -> accent 0)
    const nihongoOverride = parseJapaneseSequence('日本語');
    assert.equal(nihongoOverride[0]?.wordAccent, 2);
    assert.deepEqual(
      nihongoOverride.flatMap((t) => t.moraPitches ?? []),
      ['L', 'H*', 'L', 'L']
    );
    const nihonOverride = parseJapaneseSequence('日本');
    assert.equal(nihonOverride[0]?.wordAccent, 0);
    assert.deepEqual(
      nihonOverride.flatMap((t) => t.moraPitches ?? []),
      ['L', 'H', 'H']
    );

    // 4. Yōon digraph mora-index safety: 京都 { kana: 'きょうと', accent: 1 } -> きょ'うと (3 moras)
    const kyoto = compileJapaneseUtterance('京都', { voice: 'female' });
    assert.equal(kyoto.meta.moraCount, 3);
    assert.equal(kyoto.tokens[0]?.wordAccent, 1);
    assert.deepEqual(
      kyoto.tokens.flatMap((t) => t.moraPitches ?? []),
      ['H*', 'L', 'L']
    );

    // 5. Mixed unspaced sentence combining external Kanji ('図書館') + particle ('に') + built-in Kanji ('行きます')
    const mixedSentence = compileJapaneseUtterance('図書館に行きます', { voice: 'female' });
    assertStrictGroundTruth(mixedSentence.groundTruth, mixedSentence.plan.duration, 'ext:図書館に行きます');
    assert.equal(mixedSentence.meta.moraCount, 9); // としょかんに (5) + いきます (4)
    assert.ok(mixedSentence.groundTruth.phones.some((p) => p.role === 'devoiced_vowel'));

    // 6. Fallback to built-in Kanji & Kana when resolver returns null, while truly unknown Kanji still throws
    const fallbackTokyo = parseJapaneseSequence('東京 / さくら');
    assert.ok(fallbackTokyo.length >= 5);
    assert.throws(() => compileJapaneseUtterance('春夏秋冬'), /暂不支持该日语汉字/);

    // 7. Acoustic F0 verification: Atamadaka (accent 1) vs Heiban (accent 0) via external lexicon
    registerJapaneseLexicon((s) => (s === '橋' ? { kana: 'はし', accent: 1 } : null));
    const hashiHL = compileJapaneseUtterance('橋', { voice: 'female', seed: 10 });
    registerJapaneseLexicon((s) => (s === '橋' ? { kana: 'はし', accent: 0 } : null));
    const hashiLH = compileJapaneseUtterance('橋', { voice: 'female', seed: 10 });
    const sHL = synthesizeFromPlan(hashiHL.plan, { sampleRate: 24000 });
    const sLH = synthesizeFromPlan(hashiLH.plan, { sampleRate: 24000 });
    const syl1HL = hashiHL.groundTruth.syllables.find((s) => s.romaji === 'ha');
    const syl2HL = hashiHL.groundTruth.syllables.find((s) => s.romaji === 'shi');
    const syl1LH = hashiLH.groundTruth.syllables.find((s) => s.romaji === 'ha');
    const syl2LH = hashiLH.groundTruth.syllables.find((s) => s.romaji === 'shi');
    assert.ok(syl1HL && syl2HL && syl1LH && syl2LH);
    const f0HaHL = meanCurveInRange(sHL.curves, 'f0', syl1HL.xmax - 0.06, syl1HL.xmax - 0.01, true);
    const f0ShiHL = meanCurveInRange(sHL.curves, 'f0', syl2HL.xmax - 0.06, syl2HL.xmax - 0.01, true);
    const f0HaLH = meanCurveInRange(sLH.curves, 'f0', syl1LH.xmax - 0.06, syl1LH.xmax - 0.01, true);
    const f0ShiLH = meanCurveInRange(sLH.curves, 'f0', syl2LH.xmax - 0.06, syl2LH.xmax - 0.01, true);
    assert.ok(f0HaHL > f0ShiHL + 25, `Atamadaka must fall (${f0HaHL} -> ${f0ShiHL})`);
    assert.ok(f0ShiLH > f0HaLH + 15, `Heiban must rise (${f0HaLH} -> ${f0ShiLH})`);

    // 8. Clear lexicon restores built-in behavior
    clearJapaneseLexicon();
    assert.equal(getJapaneseLexicon(), null);
    assert.throws(() => compileJapaneseUtterance('音声学'), /暂不支持该日语汉字/);
    assert.equal(parseJapaneseSequence('日本語')[0]?.wordAccent, 0);
  });
});
