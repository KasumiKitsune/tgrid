import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { synthesize, synthesizeToWav } from 'klatt-lf-synth';
import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';
import {
  SUPPORTED_LANGUAGES,
  LANGUAGE_FRONTENDS,
  normalizeLanguageCode,
  detectLanguage,
  getLanguageFrontend,
  compileMultilingualUtterance,
  compileMandarinUtterance,
  compileJapaneseUtterance,
  compileEnglishUtterance,
} from 'klatt-lf-synth/frontends';
import {
  getLanguagePresets,
  extractPresetInput,
  extractPresetDisplaySub,
  MANDARIN_PRACTICE_BANK,
  JAPANESE_PRESETS,
  JAPANESE_PRACTICE_BANK,
  ENGLISH_PRESETS,
  ENGLISH_PRACTICE_BANK,
} from 'klatt-lf-synth/presets';
import { compileUtterance as compileMandarinDirect } from 'klatt-lf-synth/frontends/mandarin';
import { compileUtterance as compileJapaneseDirect } from 'klatt-lf-synth/frontends/japanese';
import { compileUtterance as compileEnglishDirect } from 'klatt-lf-synth/frontends/english';
import {
  synthesizeAsync,
  synthesizeMultilingualAsync,
} from 'klatt-lf-synth/browser';

/**
 * @param {Float32Array} pcm
 */
function computeStats(pcm) {
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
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
    const d = a[i] - b[i];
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
    const t = curves.times[i];
    if (t >= t0 && t <= t1) {
      const val = curves[key][i];
      if (!positiveOnly || val > 0) {
        sum += val;
        cnt++;
      }
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

/**
 * Count interior non-duplicate phone boundaries matching targetGuide.boundaryCount.
 * @param {import('klatt-lf-synth/frontends').MultilingualGroundTruth} groundTruth
 */
function countInteriorPhoneBoundaries(groundTruth) {
  /** @type {number[]} */
  const bounds = [];
  for (let i = 0; i < groundTruth.phones.length - 1; i++) {
    const t = groundTruth.phones[i].xmax;
    if (t > 0.002 && t < groundTruth.duration - 0.002) {
      if (bounds.length === 0 || t - bounds[bounds.length - 1] > 0.001) {
        bounds.push(t);
      }
    }
  }
  return bounds.length;
}

/**
 * @param {import('klatt-lf-synth/frontends').MultilingualGroundTruth} gt
 * @param {number} planDuration
 * @param {string} [label]
 */
function assertStrictGroundTruth(gt, planDuration, label = '') {
  const { duration, syllables, phones, events, targetGuide } = gt;
  assert.equal(duration, planDuration, `${label}: duration mismatch`);
  assert.ok(duration > 0.15, `${label}: duration too short`);

  assert.equal(syllables[0].xmin, 0, `${label}: syllables[0].xmin !== 0`);
  assert.ok(Math.abs(syllables[syllables.length - 1].xmax - duration) < 1e-6);
  for (let i = 0; i < syllables.length; i++) {
    assert.ok(syllables[i].xmax > syllables[i].xmin, `${label}: syllable ${i} non-monotonic`);
    if (i > 0) {
      assert.ok(Math.abs(syllables[i].xmin - syllables[i - 1].xmax) < 1e-6, `${label}: syllable gap at ${i}`);
    }
  }

  assert.equal(phones[0].xmin, 0, `${label}: phones[0].xmin !== 0`);
  assert.ok(Math.abs(phones[phones.length - 1].xmax - duration) < 1e-6);
  for (let i = 0; i < phones.length; i++) {
    const p = phones[i];
    assert.ok(p.xmax > p.xmin, `${label}: phone ${i} non-monotonic`);
    assert.ok(!String(p.text || '').includes('闭'), `${label}: forbidden "(闭)" in ${p.text}`);
    if (i > 0) {
      assert.ok(Math.abs(p.xmin - phones[i - 1].xmax) < 1e-6, `${label}: phone gap at ${i}`);
      assert.ok(
        !(p.role === 'silence' && phones[i - 1].role === 'silence'),
        `${label}: unmerged adjacent silence at ${i}`
      );
    }
  }

  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i].t >= events[i - 1].t, `${label}: events out of order at ${i}`);
  }

  assert.ok(targetGuide && Array.isArray(targetGuide.segments), `${label}: missing targetGuide`);
  assert.ok(typeof targetGuide.summary === 'string' && targetGuide.summary.length > 5, `${label}: missing targetGuide.summary`);
  assert.ok(typeof targetGuide.ruleSummary === 'string' && targetGuide.ruleSummary.length > 5, `${label}: missing targetGuide.ruleSummary`);
  const audibleLabels = phones.filter((p) => p.role !== 'silence').map((p) => p.text);
  assert.deepEqual(
    targetGuide.segments.map((s) => s.label),
    audibleLabels,
    `${label}: targetGuide.segments mismatch`
  );
  assert.equal(
    targetGuide.boundaryCount,
    countInteriorPhoneBoundaries(gt),
    `${label}: targetGuide.boundaryCount mismatch`
  );
}

describe('Multilingual Speech Synthesis Registry & Contract (zh / ja / en, NO ko)', () => {
  it('registers exactly [zh, ja, en], exposes tree-shakeable language subpaths, and excludes Korean (ko)', () => {
    assert.equal(compileMandarinDirect, compileMandarinUtterance);
    assert.equal(compileJapaneseDirect, compileJapaneseUtterance);
    assert.equal(compileEnglishDirect, compileEnglishUtterance);

    assert.deepEqual(SUPPORTED_LANGUAGES, ['zh', 'ja', 'en']);
    assert.equal('ko' in LANGUAGE_FRONTENDS, false);
    assert.equal(normalizeLanguageCode('ko'), null);
    assert.equal(normalizeLanguageCode('ko-KR'), null);
    assert.equal(normalizeLanguageCode('korean'), null);

    assert.equal(normalizeLanguageCode('zh-CN'), 'zh');
    assert.equal(normalizeLanguageCode('ja-JP'), 'ja');
    assert.equal(normalizeLanguageCode('en-US'), 'en');

    /** @type {Record<'zh' | 'ja' | 'en', string>} */
    const expectedNames = { zh: '普通话', ja: '日语', en: '英语' };
    for (const lang of SUPPORTED_LANGUAGES) {
      const fe = getLanguageFrontend(lang);
      assert.equal(fe.lang, lang);
      assert.equal(fe.name, expectedNames[lang]);
      assert.equal(fe.shortLabel, expectedNames[lang]);
      assert.equal(typeof fe.compileUtterance, 'function');
      assert.equal(typeof fe.parseSequence, 'function');
      assert.ok(fe.vowelFormants?.female && fe.vowelFormants?.male);
      assert.equal('presets' in fe, false, 'Core frontend descriptor must not carry presets');
      assert.equal('practiceBank' in fe, false, 'Core frontend descriptor must not carry practiceBank');

      const presetPack = getLanguagePresets(lang);
      assert.equal(presetPack.lang, lang);
      assert.equal(presetPack.name, expectedNames[lang]);
      assert.ok(Array.isArray(presetPack.presets) && presetPack.presets.length >= 5);
      for (const grp of presetPack.presets) {
        assert.ok(typeof grp.group === 'string' && grp.group.length > 0);
        assert.ok(typeof grp.desc === 'string' && grp.desc.length > 0);
        assert.ok(Array.isArray(grp.items) && grp.items.length >= 3);
        for (const item of grp.items) {
          assert.ok(typeof item.id === 'string' && item.id.length > 0);
          assert.ok(typeof item.text === 'string' && item.text.length > 0);
          const inp = extractPresetInput(item, lang);
          const sub = extractPresetDisplaySub(item, lang);
          assert.ok(inp.length > 0, `${lang}/${item.id}: extractPresetInput must be non-empty`);
          assert.ok(sub.length > 0, `${lang}/${item.id}: extractPresetDisplaySub must be non-empty`);
        }
      }
      assert.ok(presetPack.practiceBank?.L1?.length >= 4);
      assert.ok(presetPack.practiceBank?.L2?.length >= 4);
      assert.ok(presetPack.practiceBank?.L3?.length >= 4);
    }

    // Fallback when unknown/ko language requested defaults safely to zh
    assert.equal(getLanguageFrontend('ko').lang, 'zh');
  });

  it('auto-detects zh / ja / en and defaults omitted overrides.lang to zh identically', () => {
    assert.equal(detectLanguage('こんにちは'), 'ja');
    assert.equal(detectLanguage('サクラ'), 'ja');
    assert.equal(detectLanguage('/ˈʃiːp / ˈʃɪp/'), 'en');
    assert.equal(detectLanguage('SH IY1 P / SH IH1 P'), 'en');
    assert.equal(detectLanguage('ni3 hao3 shi4 jie4'), 'zh');
    assert.equal(detectLanguage('light / right', 'en'), 'en');
    assert.equal(detectLanguage('hashi', 'ja'), 'ja');

    // Legacy Mandarin caller omitting overrides.lang matches compileMandarinUtterance 100%
    const legacy = compileMandarinUtterance('ba1 pa1 / ni3 hao3', { voice: 'female', seed: 101 });
    const viaRegistry = compileMultilingualUtterance('ba1 pa1 / ni3 hao3', { voice: 'female', seed: 101 });
    assert.deepEqual(viaRegistry.groundTruth, legacy.groundTruth);
    assert.equal(viaRegistry.meta.lang, 'zh');
    assert.equal(viaRegistry.meta.syllableCount, legacy.meta.syllableCount);
  });

  it('synthesizes zh / ja / en via synthesizeAsync & synthesizeMultilingualAsync with monotonic groundTruth', async () => {
    /** @type {Array<['zh' | 'ja' | 'en', string]>} */
    const cases = [
      ['zh', 'ni3 hao3 shi4 jie4'],
      ['ja', 'こんにちは、いい天気ですね'],
      ['en', 'Hello world, nice to meet you'],
    ];

    for (const [lang, text] of cases) {
      const res = await synthesizeMultilingualAsync(lang, text, { voice: 'female' }, { sampleRate: 24000 });
      assert.equal(res.meta.lang, lang);
      assert.ok(res.pcm instanceof Float32Array && res.pcm.length > 4000);
      const { peak, rms } = computeStats(res.pcm);
      assert.ok(peak >= 0.2 && peak <= 0.99, `${lang}: peak ${peak} out of range`);
      assert.ok(rms > 0.02, `${lang}: rms ${rms} too low`);
      assert.ok(Math.abs(res.duration - res.groundTruth.duration) < 0.01);
      assertStrictGroundTruth(res.groundTruth, res.plan.duration, `async:${lang}`);
    }

    // Direct auto-detection via synthesizeAsync({ lang: 'auto' })
    const jaAuto = await synthesizeAsync('さくら', { lang: 'auto', voice: 'female' }, { sampleRate: 24000 });
    assert.equal(jaAuto.meta.lang, 'ja');
    assert.ok(jaAuto.pcm.length > 2000);

    // Legacy Mandarin call without lang override stays 100% compatible
    const legacyAsync = await synthesizeAsync('ba1 pa1', { voice: 'female' }, { sampleRate: 24000 });
    assert.deepEqual(
      legacyAsync.groundTruth.phones.map((p) => p.text),
      ['', 'p', 'a', '', 'pʰ', 'a', '']
    );
  });
});

describe('Japanese Phonetics — Devoicing, Pitch Accent, Mora Timing & Ground-Truth', () => {
  it('produces measurable acoustic difference for devoicing: true vs devoicing: false on すき / きた', () => {
    for (const word of ['すき', 'きた']) {
      const devOn = compileJapaneseUtterance(word, { voice: 'female', devoicing: true, seed: 2026 });
      const devOff = compileJapaneseUtterance(word, { voice: 'female', devoicing: false, seed: 2026 });

      const devPhonesOn = devOn.groundTruth.phones.filter((p) => p.role === 'devoiced_vowel');
      const devPhonesOff = devOff.groundTruth.phones.filter((p) => p.role === 'devoiced_vowel');
      assert.equal(devPhonesOn.length, 1, `${word}: expected 1 devoiced_vowel when devoicing=true`);
      assert.equal(devPhonesOff.length, 0, `${word}: expected 0 devoiced_vowels when devoicing=false`);

      const synthOn = synthesizeFromPlan(devOn.plan, { sampleRate: 24000 });
      const synthOff = synthesizeFromPlan(devOff.plan, { sampleRate: 24000 });
      assert.ok(computeStats(synthOn.pcm).peak >= 0.2);
      assert.ok(computeStats(synthOff.pcm).peak >= 0.2);

      const devSpan = devPhonesOn[0];
      const f0Devoiced = meanCurveInRange(synthOn.curves, 'f0', devSpan.xmin + 0.008, devSpan.xmax - 0.008);
      assert.equal(f0Devoiced, 0, `${word}: devoiced vowel must have F0 = 0`);

      const voicedSpan = devOff.groundTruth.phones[2];
      const f0Voiced = meanCurveInRange(synthOff.curves, 'f0', voicedSpan.xmin + 0.015, voicedSpan.xmax - 0.015, true);
      assert.ok(f0Voiced > 160, `${word}: voiced counterpart must have modal F0 > 160 Hz (got ${f0Voiced})`);

      const diffRms = computeDiffRms(synthOn.pcm, synthOff.pcm);
      assert.ok(diffRms > 0.01, `${word}: expected strong acoustic waveform difference (got ${diffRms})`);
    }
  });

  it('produces clean audio and distinct ground-truth phone roles across Japanese features', () => {
    const rich = compileMultilingualUtterance('かき / がき / らりる / すき / さんぽ', {
      lang: 'ja',
      voice: 'female',
    });
    assertStrictGroundTruth(rich.groundTruth, rich.plan.duration, 'ja-rich');
    const synth = synthesizeFromPlan(rich.plan, { sampleRate: 24000 });
    assert.ok(computeStats(synth.pcm).peak >= 0.2);

    const roles = new Set(rich.groundTruth.phones.map((p) => p.role));
    assert.ok(roles.has('stop_release'), 'Expected stop_release role for Japanese voiceless stops');
    assert.ok(roles.has('voiced_stop'), 'Expected voiced_stop role for Japanese /g/');
    assert.ok(roles.has('tap'), 'Expected tap role for Japanese [ɾ]');
    assert.ok(roles.has('devoiced_vowel'), 'Expected devoiced_vowel role for Japanese すき');
    assert.ok(roles.has('moraic_nasal'), 'Expected moraic_nasal role for Japanese moraic nasal ん');
    assert.ok(
      rich.groundTruth.phones.some((p) => p.role === 'moraic_nasal' && p.text === 'm'),
      'Expected homorganic bilabial assimilation [m] in さんぽ'
    );
  });

  it('validates all JAPANESE_PRESETS and JAPANESE_PRACTICE_BANK entries compile and synthesize cleanly', () => {
    for (const grp of JAPANESE_PRESETS) {
      for (const item of grp.items) {
        const inputStr = extractPresetInput(item, 'ja');
        const { plan, groundTruth } = compileMultilingualUtterance(inputStr, { lang: 'ja' });
        assertStrictGroundTruth(groundTruth, plan.duration, `ja-preset:${item.id}`);
        const res = synthesizeFromPlan(plan, { sampleRate: 24000 });
        const { peak } = computeStats(res.pcm);
        assert.ok(peak >= 0.2 && peak <= 0.99, `ja-preset:${item.id} peak=${peak}`);
      }
    }

    for (const lvl of /** @type {const} */ (['L1', 'L2', 'L3'])) {
      for (const ex of JAPANESE_PRACTICE_BANK[lvl]) {
        const { plan, groundTruth } = compileMultilingualUtterance(ex, { ...(ex.overrides || {}), lang: 'ja' });
        assertStrictGroundTruth(groundTruth, plan.duration, `ja-practice:${ex.id}`);
      }
    }
  });
});

describe('English Phonetics — Minimal Pairs, Pre-fortis Clipping, Liquids & Ground-Truth', () => {
  it('synthesizes English minimal pairs (sheep / ship, think / this, pat / bat, feel / milk) cleanly', () => {
    const pairs = [
      { id: 'sheep / ship', expectedPhones: ['ʃ', 'iː', 'p', 'ʃ', 'ɪ', 'p'] },
      { id: 'think / this', expectedPhones: ['θ', 'ɪ', 'ŋ', 'k', 'ð', 'ɪ', 's'] },
      { id: 'pat / bat', expectedPhones: ['pʰ', 'æ', 't', 'b', 'æ', 't'] },
    ];

    for (const tc of pairs) {
      const comp = compileMultilingualUtterance(tc.id, { lang: 'en', voice: 'female' });
      assertStrictGroundTruth(comp.groundTruth, comp.plan.duration, `en-pair:${tc.id}`);

      const audible = comp.groundTruth.phones.filter((p) => p.role !== 'silence').map((p) => p.text);
      assert.deepEqual(audible, tc.expectedPhones, `Unexpected IPA phones for ${tc.id}`);

      const synth = synthesizeFromPlan(comp.plan, { sampleRate: 24000 });
      const { peak, rms } = computeStats(synth.pcm);
      assert.ok(peak >= 0.2 && peak <= 0.99, `${tc.id}: peak=${peak}`);
      assert.ok(rms > 0.02, `${tc.id}: rms=${rms}`);
    }

    const feelMilk = compileEnglishUtterance('feel / milk', { voice: 'male' });
    assertStrictGroundTruth(feelMilk.groundTruth, feelMilk.plan.duration, 'en:feel/milk');
    assert.ok(feelMilk.groundTruth.phones.some((p) => p.role === 'coda_lateral' && p.text === 'ɫ'));

    const patBat = compileEnglishUtterance('pat / bat', { voice: 'male' });
    assertStrictGroundTruth(patBat.groundTruth, patBat.plan.duration, 'en:pat/bat');
    assert.ok(patBat.groundTruth.phones.some((p) => p.role === 'voiced_stop' && p.text === 'b'));
    assert.ok(patBat.groundTruth.phones.some((p) => p.role === 'aspiration' && p.text === 'pʰ'));
  });

  it('validates all ENGLISH_PRESETS, ENGLISH_PRACTICE_BANK, and MANDARIN_PRACTICE_BANK entries compile cleanly', () => {
    for (const grp of ENGLISH_PRESETS) {
      for (const item of grp.items) {
        const inputStr = extractPresetInput(item, 'en');
        const { plan, groundTruth } = compileMultilingualUtterance(inputStr, { lang: 'en' });
        assertStrictGroundTruth(groundTruth, plan.duration, `en-preset:${item.id}`);
        const res = synthesizeFromPlan(plan, { sampleRate: 24000 });
        const { peak } = computeStats(res.pcm);
        assert.ok(peak >= 0.2 && peak <= 0.99, `en-preset:${item.id} peak=${peak}`);
      }
    }

    for (const lvl of /** @type {const} */ (['L1', 'L2', 'L3'])) {
      for (const ex of ENGLISH_PRACTICE_BANK[lvl]) {
        const { plan, groundTruth } = compileMultilingualUtterance(ex, { ...(ex.overrides || {}), lang: 'en' });
        assertStrictGroundTruth(groundTruth, plan.duration, `en-practice:${ex.id}`);
      }
    }

    // Confirm all 42 Mandarin practice items remain preserved and consistent
    const zhTotal =
      MANDARIN_PRACTICE_BANK.L1.length +
      MANDARIN_PRACTICE_BANK.L2.length +
      MANDARIN_PRACTICE_BANK.L3.length;
    assert.equal(zhTotal, 42);
    for (const lvl of /** @type {const} */ (['L1', 'L2', 'L3'])) {
      for (const ex of MANDARIN_PRACTICE_BANK[lvl]) {
        const { plan, groundTruth } = compileMandarinUtterance(ex, ex.overrides);
        assertStrictGroundTruth(groundTruth, plan.duration, `zh-practice:${ex.id}`);
      }
    }
  });
});

describe('Frontend Hardening — Prototype Safety, NaN Clamping, Routing, G2P & Phonology Fixes', () => {
  it('handles prototype-chain keys (constructor / toString / valueOf / __proto__) without crashing across all frontends', () => {
    for (const key of ['constructor', 'toString', 'valueOf', '__proto__', 'hasOwnProperty']) {
      assert.equal(normalizeLanguageCode(key), null, `normalizeLanguageCode(${key}) should be null`);
      assert.equal(getLanguageFrontend(key).lang, 'zh', `getLanguageFrontend(${key}) should fallback to zh`);
    }

    for (const phrase of ['constructor', 'the constructor', 'constructors', 'pconstructor', 'toString', 'valueOf']) {
      const comp = compileEnglishUtterance(phrase, { voice: 'female' });
      assertStrictGroundTruth(comp.groundTruth, comp.plan.duration, `en-proto:${phrase}`);
      const synth = synthesizeFromPlan(comp.plan, { sampleRate: 24000 });
      assert.ok(computeStats(synth.pcm).peak >= 0.2, `en-proto:${phrase} should produce audible audio`);
    }

    for (const key of ['constructor', 'toString', 'valueOf', '__proto__']) {
      const zh = compileMandarinUtterance(key, { voice: 'female' });
      assert.ok(Number.isFinite(zh.groundTruth.duration) && zh.groundTruth.duration > 0.15);
    }
  });

  it('guards clamp() against NaN overrides in zh / en / ja without NaN duration or silent PCM', () => {
    const nanOverrides = {
      speed: NaN,
      f0Scale: NaN,
      vtScale: NaN,
      f0Span: NaN,
      rdBias: NaN,
      votBiasMs: NaN,
      nasalBias: NaN,
    };

    /** @type {Array<['zh' | 'en' | 'ja', string]>} */
    const langs = [
      ['zh', 'ni3 hao3'],
      ['en', 'Hello world'],
      ['ja', 'さくら'],
    ];
    for (const [lang, text] of langs) {
      const comp = compileMultilingualUtterance(text, { lang, ...nanOverrides });
      assert.ok(Number.isFinite(comp.plan.duration) && comp.plan.duration > 0.15, `${lang}: finite duration`);
      assert.ok(Number.isFinite(comp.meta.f0Ref) && comp.meta.f0Ref > 80, `${lang}: finite f0Ref`);
      assert.equal(comp.meta.speed, 1.0, `${lang}: speed should fallback to 1.0`);
      const synth = synthesizeFromPlan(comp.plan, { sampleRate: 24000 });
      const { peak } = computeStats(synth.pcm);
      assert.ok(peak >= 0.2 && peak <= 0.99, `${lang}: NaN override peak=${peak}`);
    }
  });

  it('routes Latin English vs Mandarin Hanzi/Pinyin accurately and throws clear errors on unparseable/unsupported input', () => {
    assert.equal(detectLanguage('Hello world'), 'en');
    assert.equal(detectLanguage('The quick brown fox'), 'en');
    assert.equal(detectLanguage('你好世界'), 'zh');
    assert.equal(detectLanguage('ni3 hao3 shi4 jie4'), 'zh');
    assert.equal(detectLanguage('こんにちは'), 'ja');

    // Direct Hanzi in compileMandarinUtterance (zero-dep built-in fallback table)
    const zhHanzi = compileMandarinUtterance('你好世界', { voice: 'female' });
    assert.equal(zhHanzi.meta.syllableCount, 4);
    assert.deepEqual(
      zhHanzi.tokens.filter((t) => t.kind === 'syllable').map((t) => t.hanzi),
      ['你', '好', '世', '界']
    );

    // No silent fallback to 'hello', 'ā', 'あ', or truncated 'にく'
    assert.throws(() => compileEnglishUtterance('???'), /无法解析英语输入/);
    assert.throws(() => compileEnglishUtterance('!!!'), /无法解析英语输入/);
    assert.throws(() => compileMandarinUtterance('???'), /无法解析普通话输入/);
    assert.throws(() => compileJapaneseUtterance('???'), /无法解析日语输入/);
    assert.throws(() => compileJapaneseUtterance('学校に行く'), /暂不支持该日语汉字.*学.*校/);
    assert.throws(() => compileJapaneseUtterance('図書館'), /暂不支持该日语汉字/);
    assert.throws(() => compileJapaneseUtterance('春夏秋冬'), /暂不支持该日语汉字/);
  });

  it('implements Mandarin numbers, footRole [1+2] T3 sandhi, 一/不 sandhi, neutral-tone words, and mixed alignment', () => {
    const yr = compileMandarinUtterance('2026年');
    assert.deepEqual(yr.tokens.map((t) => t.pinyin), ['er4', 'ling2', 'er4', 'liu4', 'nian2']);
    const dt = compileMandarinUtterance('3月15日');
    assert.deepEqual(dt.tokens.map((t) => t.pinyin), ['san1', 'yue4', 'shi2', 'wu3', 'ri4']);
    const price = compileMandarinUtterance('100块');
    assert.deepEqual(price.tokens.map((t) => t.pinyin), ['yi1', 'bai3', 'kuai4']);

    // [1+2] foot structure -> Half-T3(30) + T2 + T3 vs [2+1] -> T2 + T2 + T3
    for (const phrase of ['纸老虎', '我很好', '买水果', 'zhi3 lao3 hu3', 'wo3 hen3 hao3', 'mai3 shui3 guo3']) {
      const c = compileMandarinUtterance(phrase, { toneSandhi: true });
      assert.deepEqual(c.tokens.map((t) => t.surfaceTone), [30, 2, 3], `${phrase} should be [30, 2, 3]`);
    }
    const zlg = compileMandarinUtterance('展览馆', { toneSandhi: true });
    assert.deepEqual(zlg.tokens.map((t) => t.surfaceTone), [2, 2, 3]);

    // 一/不 sandhi + 看不见 neutral tone + toneSandhi: false toggle
    const sandhiOn = compileMandarinUtterance('yi1 ge4 / yi1 tian1 / bu4 dui4 / kan4 bu4 jian4', { toneSandhi: true });
    assert.deepEqual(
      sandhiOn.tokens.filter((t) => t.kind === 'syllable').map((t) => t.surfaceTone),
      [2, 4, 4, 1, 2, 4, 4, 5, 4]
    );
    const sandhiOff = compileMandarinUtterance('yi1 ge4 / bu4 dui4 / zhi3 lao3 hu3', { toneSandhi: false });
    assert.deepEqual(
      sandhiOff.tokens.filter((t) => t.kind === 'syllable').map((t) => t.surfaceTone),
      [1, 4, 4, 4, 3, 3, 3]
    );

    // High-frequency neutral-tone words
    for (const w of ['东西', '知道', '先生', '朋友', '地方', '玻璃', '葡萄', '时候', '什么', '怎么', '喜欢', '明白']) {
      const c = compileMandarinUtterance(w, { toneSandhi: true });
      assert.equal(c.tokens[1].surfaceTone, 5, `${w} second syllable must be neutral tone 5`);
    }

    // Mixed English + Hanzi alignment (AI, LA not swallowed)
    const aiMixed = compileMandarinUtterance('AI很厉害');
    assert.deepEqual(aiMixed.tokens.map((t) => t.hanzi), ['很', '厉', '害']);
  });

  it('covers expanded English lexicon, OOV G2P (-ble/-nge/-tion/numbers), Wh-question intonation, unreleased stops, and DX flap', () => {
    const enMod = getLanguageFrontend('en');
    // OOV -ble / -dle / -ple / -nge silent-e fix
    for (const oov of ['fable', 'riddle', 'maple', 'plunge']) {
      const toks = enMod.parseSequence(oov);
      assert.ok(!toks.some((t) => t.nucleus === 'EH'), `${oov} should not read silent-e as /ɛ/`);
    }
    // OOV -tion penultimate stress
    const rot = enMod.parseSequence('rotation');
    assert.equal(rot[rot.length - 2].stress, 1, 'rotation should stress penultimate syllable');

    // English numbers 3, 25
    assert.equal(enMod.parseSequence('3')[0].arpabet, 'TH R IY1');
    assert.equal(
      enMod.parseSequence('25').map((t) => t.arpabet).join(' '),
      'T W EH1 N T IY0 F AY1 V'
    );

    // Wh-question vs Yes/No question
    assert.ok(enMod.parseSequence('Where are you going?').every((t) => !t.inQuestionPhrase));
    assert.ok(enMod.parseSequence('Are you ready?').some((t) => t.inQuestionPhrase));

    // Pre-consonantal voiceless stop unreleased (失爆)
    for (const w of ['apt', 'act', 'kept', 'football']) {
      const comp = compileEnglishUtterance(w, { voice: 'female' });
      assertStrictGroundTruth(comp.groundTruth, comp.plan.duration, `en-unrel:${w}`);
      assert.ok(
        comp.groundTruth.phones.some((p) => p.role === 'coda_stop_unreleased' && p.text.endsWith('̚')),
        `${w} should produce unreleased stop`
      );
    }

    // DX flap mapping
    const dxComp = compileEnglishUtterance('W AO1 DX AXR0', { voice: 'female' });
    assertStrictGroundTruth(dxComp.groundTruth, dxComp.plan.duration, 'en-dx-flap');
    assert.ok(dxComp.groundTruth.phones.some((p) => p.role === 'tap' && p.text === 'ɾ'));
  });
  it('provides one-call root synthesize() and synthesizeToWav() with auto-detected languages', () => {
    const zhOut = synthesize('ni3 hao3');
    assert.equal(zhOut.meta.lang, 'zh');
    assert.ok(zhOut.pcm instanceof Float32Array && zhOut.pcm.length > 4000);
    assertStrictGroundTruth(zhOut.groundTruth, zhOut.plan.duration, 'root-zh');

    const jaOut = synthesize('さくら', { voice: 'female' });
    assert.equal(jaOut.meta.lang, 'ja');
    assert.ok(jaOut.pcm.length > 4000);

    const enWav = synthesizeToWav('Hello world', { sampleRate: 24000, bitDepth: 32 });
    assert.equal(enWav.meta.lang, 'en');
    assert.equal(String.fromCharCode(...enWav.wav.subarray(0, 4)), 'RIFF');
    assert.ok(enWav.textGrid.includes('ooTextFile') && enWav.textGrid.includes('TextGrid'));
    assert.ok(/^\d+\.\d+\t\d+\.\d+\t\S+/m.test(enWav.tsv));
  });
});
