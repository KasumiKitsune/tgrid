import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      const bare = specifier.slice(0, -4);
      const resolved = nextResolve(bare, context);
      return { url: `${resolved.url}?url`, shortCircuit: true };
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      if (!path.extname(base)) {
        for (const ext of ['.ts', '.js', '.mjs']) {
          if (existsSync(base + ext)) {
            return { url: pathToFileURL(base + ext).href, shortCircuit: true };
          }
        }
        if (existsSync(path.join(base, 'index.ts'))) {
          return { url: pathToFileURL(path.join(base, 'index.ts')).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('?url')) {
      const assetUrl = url.slice(0, -4);
      return {
        format: 'module',
        source: `export default ${JSON.stringify(assetUrl)};`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const {
  SUPPORTED_LANGUAGES,
  LANGUAGE_FRONTENDS,
  normalizeLanguageCode,
  detectLanguage,
  getLanguageFrontend,
  compileMandarinUtterance,
  compileJapaneseUtterance,
  compileEnglishUtterance,
  compileMultilingualUtterance,
  getLanguagePresets,
  extractPresetInput,
  extractPresetDisplaySub,
  ensureKlattReady,
  synthesizeFromPlan,
  synthesizeAsync,
  synthesizeMultilingualAsync,
} = await import('../src/plugins/builtin/phoneticsSynthLab/klattAdapter.ts');
const { installHanziResolver } = await import('../src/plugins/builtin/phoneticsSynthLab/hanziResolver.ts');
const {
  MANDARIN_PRACTICE_BANK,
  JAPANESE_PRACTICE_BANK,
  ENGLISH_PRACTICE_BANK,
  getLanguagePracticeBank,
} = await import('../src/plugins/builtin/phoneticsSynthLab/practiceBank.js');
const {
  gradeAnnotation,
  buildDiffIntervals,
  buildGradingOverlayStyle,
} = await import('../src/plugins/builtin/phoneticsSynthLab/gradingEngine.js');

await ensureKlattReady();
installHanziResolver();

const JAPANESE_PRESETS = getLanguagePresets('ja').presets;
const ENGLISH_PRESETS = getLanguagePresets('en').presets;

const JARGON_REGEX = /\b(MAE|RMSE|DP|Ground Truth|F1|IoU|Precision|Recall)\b/i;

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

function computeDiffRms(a, b) {
  const n = Math.min(a.length, b.length);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sq += d * d;
  }
  return Math.sqrt(sq / Math.max(1, n));
}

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

function makeExactStudentIntervals(groundTruth) {
  const bounds = [];
  for (let i = 0; i < groundTruth.phones.length - 1; i++) {
    const t = groundTruth.phones[i].xmax;
    if (t > 0.002 && t < groundTruth.duration - 0.002) {
      if (bounds.length === 0 || t - bounds[bounds.length - 1] > 0.001) {
        bounds.push(t);
      }
    }
  }
  const pts = [0, ...bounds, groundTruth.duration];
  const ivs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    ivs.push({ xmin: pts[i], xmax: pts[i + 1], text: `s${i}` });
  }
  return ivs;
}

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
}

function assertNoJargon(gradeRes) {
  assert.ok(!JARGON_REGEX.test(gradeRes.summary), `Jargon leaked in summary: ${gradeRes.summary}`);
  if (gradeRes.biasDiagnosis) {
    assert.ok(!JARGON_REGEX.test(gradeRes.biasDiagnosis), `Jargon leaked in biasDiagnosis: ${gradeRes.biasDiagnosis}`);
  }
  if (gradeRes.topMistakeSummary) {
    assert.ok(!JARGON_REGEX.test(gradeRes.topMistakeSummary), `Jargon leaked in topMistakeSummary: ${gradeRes.topMistakeSummary}`);
  }
  for (const fb of gradeRes.categoryFeedback) {
    assert.ok(!JARGON_REGEX.test(fb.title), `Jargon leaked in title: ${fb.title}`);
    assert.ok(!JARGON_REGEX.test(fb.advice), `Jargon leaked in advice: ${fb.advice}`);
  }
  for (const m of gradeRes.matches || []) {
    assert.ok(!JARGON_REGEX.test(m.diagnosis || ''), `Jargon leaked in match diagnosis: ${m.diagnosis}`);
    assert.ok(!JARGON_REGEX.test(m.visualCue || ''), `Jargon leaked in match visualCue: ${m.visualCue}`);
    assert.ok(!JARGON_REGEX.test(m.fixAction || ''), `Jargon leaked in match fixAction: ${m.fixAction}`);
  }
  for (const ex of gradeRes.extraBoundaries || []) {
    assert.ok(!JARGON_REGEX.test(ex.diagnosis || ''), `Jargon leaked in extra diagnosis: ${ex.diagnosis}`);
    assert.ok(!JARGON_REGEX.test(ex.visualCue || ''), `Jargon leaked in extra visualCue: ${ex.visualCue}`);
    assert.ok(!JARGON_REGEX.test(ex.fixAction || ''), `Jargon leaked in extra fixAction: ${ex.fixAction}`);
    assert.ok(!JARGON_REGEX.test(ex.shortTag || ''), `Jargon leaked in extra shortTag: ${ex.shortTag}`);
  }
}

describe('Multilingual Speech Synthesis Registry & Contract (zh / ja / en, NO ko)', () => {
  it('registers exactly [zh, ja, en] and excludes Korean (ko)', () => {
    assert.deepEqual(SUPPORTED_LANGUAGES, ['zh', 'ja', 'en']);
    assert.equal('ko' in LANGUAGE_FRONTENDS, false);
    assert.equal(normalizeLanguageCode('ko'), null);
    assert.equal(normalizeLanguageCode('ko-KR'), null);
    assert.equal(normalizeLanguageCode('korean'), null);

    assert.equal(normalizeLanguageCode('zh-CN'), 'zh');
    assert.equal(normalizeLanguageCode('ja-JP'), 'ja');
    assert.equal(normalizeLanguageCode('en-US'), 'en');

    const expectedNames = { zh: '普通话', ja: '日语', en: '英语' };
    for (const lang of SUPPORTED_LANGUAGES) {
      const fe = getLanguageFrontend(lang);
      assert.equal(fe.lang, lang);
      assert.equal(fe.name, expectedNames[lang]);
      assert.equal(fe.shortLabel, expectedNames[lang]);
      assert.equal(typeof fe.compileUtterance, 'function');
      assert.equal(typeof fe.parseSequence, 'function');
      assert.ok(fe.vowelFormants?.female && fe.vowelFormants?.male);

      const presetPack = getLanguagePresets(lang);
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
      const practiceBank = getLanguagePracticeBank(lang);
      assert.ok(practiceBank?.L1?.length >= 4);
      assert.ok(practiceBank?.L2?.length >= 4);
      assert.ok(practiceBank?.L3?.length >= 4);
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

describe('Japanese Phonetics — Devoicing, Pitch Accent, Mora Timing & Grading', () => {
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

  it('produces clean audio and distinct grading categories across Japanese presets & features', () => {
    const rich = compileMultilingualUtterance('かき / がき / らりる / すき / さんぽ', {
      lang: 'ja',
      voice: 'female',
    });
    const synth = synthesizeFromPlan(rich.plan, { sampleRate: 24000 });
    assert.ok(computeStats(synth.pcm).peak >= 0.2);

    const exact = makeExactStudentIntervals(rich.groundTruth);
    const grade = gradeAnnotation({ studentIntervals: exact, groundTruth: rich.groundTruth });
    assert.equal(grade.stars, 5);
    assert.equal(grade.strictRate, 1);
    assertNoJargon(grade);

    const cats = new Set(grade.categoryFeedback.map((c) => c.category));
    assert.ok(cats.has('stop_release'), 'Expected stop_release feedback for Japanese voiceless stops');
    assert.ok(cats.has('voiced_stop'), 'Expected voiced_stop feedback for Japanese /g/');
    assert.ok(cats.has('tap_flap'), 'Expected tap_flap feedback for Japanese [ɾ]');
    assert.ok(cats.has('devoiced_vowel'), 'Expected devoiced_vowel feedback for Japanese すき');
    assert.ok(cats.has('nasal_coda'), 'Expected nasal_coda feedback for Japanese moraic nasal ん');
  });

  it('validates all JAPANESE_PRESETS and JAPANESE_PRACTICE_BANK entries compile and match gradeResult.totalRef', () => {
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

    for (const lvl of ['L1', 'L2', 'L3']) {
      for (const ex of JAPANESE_PRACTICE_BANK[lvl]) {
        const { plan, groundTruth } = compileMultilingualUtterance(ex, { ...(ex.overrides || {}), lang: 'ja' });
        assertStrictGroundTruth(groundTruth, plan.duration, `ja-practice:${ex.id}`);

        const emptyRes = gradeAnnotation({
          studentIntervals: [{ xmin: 0, xmax: groundTruth.duration, text: '' }],
          groundTruth,
        });
        assert.equal(
          groundTruth.targetGuide.boundaryCount,
          emptyRes.totalRef,
          `ja-practice:${ex.id}: targetGuide.boundaryCount (${groundTruth.targetGuide.boundaryCount}) !== totalRef (${emptyRes.totalRef})`
        );
        assertNoJargon(emptyRes);

        const exactRes = gradeAnnotation({
          studentIntervals: makeExactStudentIntervals(groundTruth),
          groundTruth,
        });
        assert.equal(exactRes.stars, 5);
        assert.equal(exactRes.strictRate, 1);
        assertNoJargon(exactRes);
      }
    }
  });
});

describe('English Phonetics — Minimal Pairs, Pre-fortis Clipping, Liquids & Grading', () => {
  it('synthesizes and grades English minimal pairs (sheep / ship, think / this, pat / bat) cleanly', () => {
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

      // Exact segmentation grades 5 stars
      const exactRes = gradeAnnotation({
        studentIntervals: makeExactStudentIntervals(comp.groundTruth),
        groundTruth: comp.groundTruth,
      });
      assert.equal(exactRes.stars, 5, `${tc.id}: expected 5 stars`);
      assert.equal(exactRes.strictRate, 1, `${tc.id}: expected strictRate=1`);
      assert.equal(comp.groundTruth.targetGuide.boundaryCount, exactRes.totalRef);
      assertNoJargon(exactRes);

      // +14 ms late shift triggers plain-Chinese late diagnostic without jargon
      const bounds = [];
      for (let i = 0; i < comp.groundTruth.phones.length - 1; i++) {
        const t = comp.groundTruth.phones[i].xmax;
        if (t > 0.002 && t < comp.groundTruth.duration - 0.002) {
          bounds.push(Math.min(comp.groundTruth.duration - 0.004, t + 0.014));
        }
      }
      const pts = [0, ...bounds, comp.groundTruth.duration];
      const lateIvs = [];
      for (let i = 0; i < pts.length - 1; i++) {
        lateIvs.push({ xmin: pts[i], xmax: pts[i + 1], text: '' });
      }
      const lateRes = gradeAnnotation({ studentIntervals: lateIvs, groundTruth: comp.groundTruth });
      assert.equal(lateRes.missedCount, 0);
      assert.ok(lateRes.summary.includes('偏晚'));
      assertNoJargon(lateRes);
    }

    // Check English category diagnostics on feel / milk (coda_liquid) and pat / bat (voiced_stop, vot_voicing)
    const feelMilk = compileEnglishUtterance('feel / milk', { voice: 'male' });
    const fmGrade = gradeAnnotation({
      studentIntervals: makeExactStudentIntervals(feelMilk.groundTruth),
      groundTruth: feelMilk.groundTruth,
    });
    assert.ok(fmGrade.categoryFeedback.some((c) => c.category === 'coda_liquid'));

    const patBat = compileEnglishUtterance('pat / bat', { voice: 'male' });
    const pbGrade = gradeAnnotation({
      studentIntervals: makeExactStudentIntervals(patBat.groundTruth),
      groundTruth: patBat.groundTruth,
    });
    assert.ok(pbGrade.categoryFeedback.some((c) => c.category === 'voiced_stop'));
    assert.ok(pbGrade.categoryFeedback.some((c) => c.category === 'vot_voicing'));
  });

  it('validates all ENGLISH_PRESETS and ENGLISH_PRACTICE_BANK entries compile and match gradeResult.totalRef', () => {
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

    for (const lvl of ['L1', 'L2', 'L3']) {
      for (const ex of ENGLISH_PRACTICE_BANK[lvl]) {
        const { plan, groundTruth } = compileMultilingualUtterance(ex, { ...(ex.overrides || {}), lang: 'en' });
        assertStrictGroundTruth(groundTruth, plan.duration, `en-practice:${ex.id}`);

        const emptyRes = gradeAnnotation({
          studentIntervals: [{ xmin: 0, xmax: groundTruth.duration, text: '' }],
          groundTruth,
        });
        assert.equal(
          groundTruth.targetGuide.boundaryCount,
          emptyRes.totalRef,
          `en-practice:${ex.id}: targetGuide.boundaryCount (${groundTruth.targetGuide.boundaryCount}) !== totalRef (${emptyRes.totalRef})`
        );
        assertNoJargon(emptyRes);

        const exactRes = gradeAnnotation({
          studentIntervals: makeExactStudentIntervals(groundTruth),
          groundTruth,
        });
        assert.equal(exactRes.stars, 5);
        assert.equal(exactRes.strictRate, 1);
        assertNoJargon(exactRes);
      }
    }

    // Confirm all 42 Mandarin practice items also remain preserved and consistent
    const zhTotal =
      MANDARIN_PRACTICE_BANK.L1.length +
      MANDARIN_PRACTICE_BANK.L2.length +
      MANDARIN_PRACTICE_BANK.L3.length;
    assert.equal(zhTotal, 42);
  });
});

function makeJitteredStudentIntervals(groundTruth, shiftFnSec) {
  const bounds = [];
  for (let i = 0; i < groundTruth.phones.length - 1; i++) {
    const t = groundTruth.phones[i].xmax;
    if (t > 0.002 && t < groundTruth.duration - 0.002) {
      if (bounds.length === 0 || t - bounds[bounds.length - 1].ref > 0.001) {
        bounds.push({ ref: t, idx: bounds.length });
      }
    }
  }
  const shifted = bounds.map(({ ref, idx }) => {
    const delta = shiftFnSec(idx, ref);
    return Math.max(0.004, Math.min(groundTruth.duration - 0.004, ref + delta));
  });
  shifted.sort((a, b) => a - b);
  const pts = [0, ...shifted, groundTruth.duration];
  const ivs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    if (pts[i + 1] - pts[i] > 1e-4) {
      ivs.push({ xmin: pts[i], xmax: pts[i + 1], text: `s${i}` });
    }
  }
  return ivs;
}

describe('Difficulty-Aware Grading Calibration (L1 / L2 / L3 & Coarticulation)', () => {
  it('preserves exact legacy 10 ms / 20 ms behavior when level is omitted', () => {
    const comp = compileMandarinUtterance('ba1 pa1', { voice: 'female' });
    const legacyIvs15 = makeJitteredStudentIntervals(comp.groundTruth, () => 0.015);
    const res15 = gradeAnnotation({
      studentIntervals: legacyIvs15,
      groundTruth: comp.groundTruth,
    });

    assert.equal(res15.level, null);
    assert.equal(res15.toleranceStrictMs, 10);
    assert.equal(res15.tolerancePassMs, 20);
    assert.equal(res15.effectiveStrictMs, 10);
    assert.equal(res15.effectivePassMs, 20);
    assert.equal(res15.maxMatchWindowMs, 60);
    assert.equal(res15.strictCount, 0);
    assert.equal(res15.passCount, res15.totalRef);
    assert.ok(res15.matches.every((m) => m.status === 'pass'));

    const legacyIvs25 = makeJitteredStudentIntervals(comp.groundTruth, () => 0.025);
    const res25 = gradeAnnotation({
      studentIntervals: legacyIvs25,
      groundTruth: comp.groundTruth,
    });
    assert.equal(res25.passCount, 0);
    assert.ok(res25.matches.every((m) => m.status === 'warn'));
  });

  it('calibrates L1 / L2 / L3 fairly on multi-syllable connected speech with human-level jitter', () => {
    const l3Ex = MANDARIN_PRACTICE_BANK.L3.find((x) => x.id === 'l3-pu-tong-hua-ce-shi');
    assert.ok(l3Ex, 'Expected l3-pu-tong-hua-ce-shi in Mandarin L3 bank');
    const comp = compileMandarinUtterance(l3Ex, { ...(l3Ex.overrides || {}), lang: 'zh' });

    // Realistic human-level jitter: ±15 ms on half, ±28 ms on others, and one +65 ms wide cut
    // (Wait: choose an interior boundary with plenty of neighbor room so +65 ms stays monotonic)
    const refTimes = [];
    for (let i = 0; i < comp.groundTruth.phones.length - 1; i++) {
      const t = comp.groundTruth.phones[i].xmax;
      if (t > 0.002 && t < comp.groundTruth.duration - 0.002) {
        if (refTimes.length === 0 || t - refTimes[refTimes.length - 1] > 0.001) {
          refTimes.push(t);
        }
      }
    }
    // Find a boundary that has >= 90 ms room before the next boundary (a long vowel/coda gap)
    let wideIdx = -1;
    for (let i = 0; i < refTimes.length - 1; i++) {
      if (refTimes[i + 1] - refTimes[i] >= 0.14) {
        wideIdx = i;
        break;
      }
    }
    assert.ok(wideIdx >= 0, 'Expected a segment >= 140 ms to test wide boundary window');

    const jittered = makeJitteredStudentIntervals(comp.groundTruth, (idx) => {
      if (idx === wideIdx) return 0.065; // +65 ms: outside L1 55 ms window, inside L3 80 ms window
      return idx % 2 === 0 ? 0.015 : 0.026;
    });

    const resL1 = gradeAnnotation({
      studentIntervals: jittered,
      groundTruth: comp.groundTruth,
      level: 'L1',
      speed: 1.0,
    });
    const resL2 = gradeAnnotation({
      studentIntervals: jittered,
      groundTruth: comp.groundTruth,
      level: 'L2',
      speed: 1.0,
    });
    const resL3 = gradeAnnotation({
      studentIntervals: jittered,
      groundTruth: comp.groundTruth,
      level: 'L3',
      speed: 1.0,
    });

    assert.equal(resL1.effectiveStrictMs, 10);
    assert.equal(resL1.effectivePassMs, 20);
    assert.equal(resL1.maxMatchWindowMs, 55);

    assert.equal(resL2.effectiveStrictMs, 12);
    assert.equal(resL2.effectivePassMs, 24);
    assert.equal(resL2.maxMatchWindowMs, 65);

    assert.equal(resL3.level, 'L3');
    assert.equal(resL3.effectiveStrictMs, 16);
    assert.equal(resL3.effectivePassMs, 32);
    assert.equal(resL3.maxMatchWindowMs, 80);

    // L1 triggers false missed+extra pair on +65 ms, whereas L3 matches cleanly as warn
    assert.ok(resL1.missedCount >= 1 && resL1.extraCount >= 1, 'Expected L1 to split +65 ms into missed+extra');
    assert.equal(resL3.missedCount, 0);
    assert.equal(resL3.extraCount, 0);
    assert.equal(resL3.matches[wideIdx].status, 'warn');

    assert.ok(resL3.strictRate > resL1.strictRate, `Expected L3 strictRate (${resL3.strictRate}) > L1 (${resL1.strictRate})`);
    assert.ok(resL3.passRate > resL2.passRate && resL2.passRate > resL1.passRate);
    assert.ok(resL3.score >= resL1.score + 20, `Expected L3 score (${resL3.score}) >> L1 (${resL1.score})`);
    assertNoJargon(resL3);
  });

  it('applies coarticulation cushion to gradual transitions while keeping stop_release crisp', () => {
    const duration = 2.0;
    const phones = [
      { xmin: 0.0, xmax: 0.10, text: '', role: 'silence' },
      { xmin: 0.10, xmax: 0.25, text: 'p', role: 'stop_release' },
      { xmin: 0.25, xmax: 0.55, text: 'a', role: 'vowel' },
      { xmin: 0.55, xmax: 0.80, text: 'n', role: 'coda_nasal' },
      { xmin: 0.80, xmax: 1.10, text: 'ɪ', role: 'vowel' },
      { xmin: 1.10, xmax: 1.35, text: 'ɫ', role: 'coda_lateral' },
      { xmin: 1.35, xmax: 1.55, text: 'd', role: 'voiced_stop' },
      { xmin: 1.55, xmax: 1.80, text: 'ɯ̥', role: 'devoiced_vowel' },
      { xmin: 1.80, xmax: 2.00, text: '', role: 'silence' },
    ];
    const events = [
      { t: 0.10, kind: '除阻', label: 'p 除阻' },
      { t: 0.55, kind: '鼻音起', label: 'n 鼻韵尾起' },
      { t: 1.80, kind: '元音结束', label: '元音结束' },
    ];
    const groundTruth = { duration, phones, events };

    // Shift every boundary by +18 ms:
    //  - stop_release (0.10) has strictLimit 16 ms -> 'pass'
    //  - coda_nasal (0.55), coda_lateral (1.10), voiced_stop (1.35), devoiced_vowel (1.55), vowel_end (1.80) have strictLimit 20 ms -> 'strict'
    const ivs18 = makeJitteredStudentIntervals(groundTruth, () => 0.018);
    const res18 = gradeAnnotation({
      studentIntervals: ivs18,
      groundTruth,
      level: 'L3',
    });

    const stopMatch = res18.matches.find((m) => Math.abs(m.refTime - 0.10) < 0.002);
    const nasalMatch = res18.matches.find((m) => Math.abs(m.refTime - 0.55) < 0.002);
    const liquidMatch = res18.matches.find((m) => Math.abs(m.refTime - 1.10) < 0.002);
    const voicedMatch = res18.matches.find((m) => Math.abs(m.refTime - 1.35) < 0.002);
    const devMatch = res18.matches.find((m) => Math.abs(m.refTime - 1.55) < 0.002);
    const vowelEndMatch = res18.matches.find((m) => Math.abs(m.refTime - 1.80) < 0.002);

    assert.equal(stopMatch.category, 'stop_release');
    assert.equal(stopMatch.strictThresholdMs, 16);
    assert.equal(stopMatch.passThresholdMs, 32);
    assert.equal(stopMatch.status, 'pass');

    for (const [name, m] of [
      ['coda_nasal', nasalMatch],
      ['coda_liquid', liquidMatch],
      ['voiced_stop', voicedMatch],
      ['devoiced_vowel', devMatch],
      ['vowel_boundary', vowelEndMatch],
    ]) {
      assert.equal(m.strictThresholdMs, 20, `${name}: expected strictThresholdMs=20`);
      assert.equal(m.passThresholdMs, 40, `${name}: expected passThresholdMs=40`);
      assert.equal(m.status, 'strict', `${name}: expected +18 ms to be strict under L3 cushion`);
    }

    // Shift by +36 ms: stop_release (limit 32) is 'warn', while coarticulatory boundaries (limit 40) are 'pass'
    const ivs36 = makeJitteredStudentIntervals(groundTruth, () => 0.036);
    const res36 = gradeAnnotation({
      studentIntervals: ivs36,
      groundTruth,
      level: 'L3',
    });
    assert.equal(res36.matches[0].status, 'warn');
    assert.equal(res36.matches.find((m) => Math.abs(m.refTime - 0.55) < 0.002).status, 'pass');
    assert.equal(res36.matches.find((m) => Math.abs(m.refTime - 1.80) < 0.002).status, 'pass');

    // L2 applies smaller cushion (+2 ms / +4 ms -> 14 ms / 28 ms)
    const resL2_13 = gradeAnnotation({
      studentIntervals: makeJitteredStudentIntervals(groundTruth, () => 0.013),
      groundTruth,
      level: 'L2',
    });
    assert.equal(resL2_13.matches[0].status, 'pass'); // stop_release at 13 ms > 12 ms
    assert.equal(resL2_13.matches.find((m) => Math.abs(m.refTime - 0.55) < 0.002).status, 'strict'); // nasal at 13 ms <= 14 ms
  });

  it('gives partial credit for wide matches, avoids harsh extra penalties on long L3 utterances, and scales custom tolerances', () => {
    const l3Ex = MANDARIN_PRACTICE_BANK.L3.find((x) => x.id === 'l3-shan-qing-shui-xiu');
    const comp = compileMandarinUtterance(l3Ex, { ...(l3Ex.overrides || {}), lang: 'zh' });

    // Partial credit: +38 ms wide boundaries score higher than +72 ms wide boundaries
    const nearWide = makeJitteredStudentIntervals(comp.groundTruth, (idx) => (idx % 3 === 0 ? 0.038 : 0.010));
    const farWide = makeJitteredStudentIntervals(comp.groundTruth, (idx) => (idx % 3 === 0 ? 0.072 : 0.010));
    const resNear = gradeAnnotation({ studentIntervals: nearWide, groundTruth: comp.groundTruth, level: 'L3' });
    const resFar = gradeAnnotation({ studentIntervals: farWide, groundTruth: comp.groundTruth, level: 'L3' });
    assert.ok(resNear.score > resFar.score, `Expected near-wide (${resNear.score}) > far-wide (${resFar.score})`);

    // 1 extra cut out of ~21 boundaries in L3 should only deduct ~1-2 points, not 10+
    const exactIvs = makeExactStudentIntervals(comp.groundTruth);
    const exactL3 = gradeAnnotation({ studentIntervals: exactIvs, groundTruth: comp.groundTruth, level: 'L3' });
    const longestIdx = exactIvs.reduce(
      (best, iv, idx, arr) => (iv.xmax - iv.xmin > arr[best].xmax - arr[best].xmin ? idx : best),
      0
    );
    const targetIv = exactIvs[longestIdx];
    const mid = (targetIv.xmin + targetIv.xmax) / 2;
    const withOneExtra = [
      ...exactIvs.slice(0, longestIdx),
      { xmin: targetIv.xmin, xmax: mid, text: '' },
      { xmin: mid, xmax: targetIv.xmax, text: '' },
      ...exactIvs.slice(longestIdx + 1),
    ];
    const oneExtraL3 = gradeAnnotation({ studentIntervals: withOneExtra, groundTruth: comp.groundTruth, level: 'L3' });
    assert.equal(oneExtraL3.extraCount, 1);
    assert.ok(exactL3.score - oneExtraL3.score <= 3, `Expected <=3 pt penalty for 1 extra out of ${exactL3.totalRef}, got ${exactL3.score - oneExtraL3.score}`);

    // Custom user exactToleranceMs=15 / passToleranceMs=30 scale proportionally under L3 (24 ms / 48 ms)
    const shifted22 = makeJitteredStudentIntervals(comp.groundTruth, () => 0.022);
    const customL3 = gradeAnnotation({
      studentIntervals: shifted22,
      groundTruth: comp.groundTruth,
      toleranceStrict: 0.015,
      tolerancePass: 0.030,
      level: 'L3',
    });
    assert.equal(customL3.baseToleranceStrictMs, 15);
    assert.equal(customL3.baseTolerancePassMs, 30);
    assert.equal(customL3.effectiveStrictMs, 24);
    assert.equal(customL3.effectivePassMs, 48);
    assert.equal(customL3.strictRate, 1);
    assert.equal(customL3.stars, 5);

    // Overlay style respects cushioned/scaled L3 strict judgments (green, no warning lines)
    const overlay = buildGradingOverlayStyle(null, 0, 1, 2, customL3);
    assert.ok(overlay.intervalOverrides.every((o) => o.style.fillColor === '#DCFCE7'));
    assert.equal(overlay.boundaryOverrides.length, 0);
  });
});

function buildIntervalsFromBounds(duration, bounds) {
  const sorted = [...bounds].sort((a, b) => a - b);
  const pts = [0, ...sorted, duration];
  const ivs = [];
  for (let i = 0; i < pts.length - 1; i++) {
    if (pts[i + 1] - pts[i] > 1e-4) {
      ivs.push({ xmin: pts[i], xmax: pts[i + 1], text: '' });
    }
  }
  return ivs;
}

describe('Pedagogical Boundary-Level Error Diagnosis & Coaching', () => {
  it('generates distinct, directionally accurate diagnosis, visualCue, and fixAction for early, late, and missed boundaries across all phonetic categories', () => {
    const duration = 2.6;
    const phones = [
      { xmin: 0.0, xmax: 0.10, text: '', role: 'silence' },
      { xmin: 0.10, xmax: 0.18, text: 'pʰ', role: 'aspiration' },
      { xmin: 0.18, xmax: 0.36, text: 'a', role: 'vowel' },
      { xmin: 0.36, xmax: 0.42, text: '', role: 'silence' }, // stop closure before tʰ
      { xmin: 0.42, xmax: 0.50, text: 'tʰ', role: 'aspiration' },
      { xmin: 0.50, xmax: 0.72, text: 'iɛ', role: 'vowel' },
      { xmin: 0.72, xmax: 0.86, text: 'n', role: 'coda_nasal' },
      { xmin: 0.86, xmax: 1.00, text: 's', role: 'fricative' },
      { xmin: 1.00, xmax: 1.24, text: 'æ', role: 'vowel' },
      { xmin: 1.24, xmax: 1.42, text: 'ɫ', role: 'coda_lateral' },
      { xmin: 1.42, xmax: 1.60, text: 'ɹ', role: 'coda_approximant' },
      { xmin: 1.60, xmax: 1.72, text: 'b', role: 'voiced_stop' },
      { xmin: 1.72, xmax: 1.92, text: 'a', role: 'vowel' },
      { xmin: 1.92, xmax: 1.95, text: 'ɾ', role: 'tap' },
      { xmin: 1.95, xmax: 2.15, text: 'a', role: 'vowel' },
      { xmin: 2.15, xmax: 2.28, text: 'ɕ', role: 'fricative' },
      { xmin: 2.28, xmax: 2.42, text: 'ɯ̥', role: 'devoiced_vowel' },
      { xmin: 2.42, xmax: 2.60, text: '', role: 'silence' },
    ];
    const events = [
      { t: 0.10, kind: '除阻', label: 'pʰ 除阻' },
      { t: 0.18, kind: '浊音起振', label: 'pʰ 送气结束 / 浊音起振' },
      { t: 0.42, kind: '除阻', label: 'tʰ 除阻' },
      { t: 0.50, kind: '浊音起振', label: 'tʰ 送气结束 / 浊音起振' },
      { t: 0.72, kind: '鼻音起', label: 'n 鼻韵尾起' },
      { t: 1.00, kind: '摩擦结束', label: 's 摩擦结束' },
      { t: 2.42, kind: '元音结束', label: '元音结束' },
    ];
    const gt = { duration, phones, events };

    // 1. Early shifts:
    //  - 0.10 (stop_release): -22 ms -> 0.078
    //  - 0.18 (vot_voicing pʰ->a): -21 ms -> 0.159
    //  - 0.42 (stop_release tʰ): -22 ms -> 0.398
    //  - 0.50 (vot_voicing tʰ->iɛ): -24 ms -> 0.476
    //  - 0.72 (nasal_coda a->n): -18 ms -> 0.702
    //  - 1.00 (fricative s->æ): -18 ms -> 0.982
    //  - 1.24 (coda_liquid ɫ): -19 ms -> 1.221
    //  - 1.42 (coda_liquid ɹ): -19 ms -> 1.401
    //  - 1.60 (voiced_stop b): -18 ms -> 1.582
    //  - 1.92 (tap ɾ): -12 ms -> 1.908
    //  - 2.28 (devoiced_vowel ɯ̥): -18 ms -> 2.262
    //  - 2.42 (vowel_end): -18 ms -> 2.402
    //  Omit 0.36 (vowel_end before closure) to test missed diagnosis!
    const earlyBounds = [
      0.078,
      0.159,
      // omit 0.36 to test missed!
      0.398,
      0.476,
      0.702,
      0.86,
      0.982,
      1.221,
      1.401,
      1.582,
      1.72,
      1.908,
      1.95,
      2.15,
      2.262,
      2.402,
    ];
    const earlyRes = gradeAnnotation({
      studentIntervals: buildIntervalsFromBounds(duration, earlyBounds),
      groundTruth: gt,
    });
    assertNoJargon(earlyRes);

    const stopEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 0.10) < 1e-4);
    assert.equal(stopEarly.category, 'stop_release');
    assert.equal(stopEarly.direction, 'early');
    assert.match(stopEarly.diagnosis, /闭塞段/);
    assert.match(stopEarly.diagnosis, /向右移/);
    assert.match(stopEarly.visualCue, /爆破冲直条/);
    assert.equal(stopEarly.fixAction, '向右微调约 22 ms');

    const votEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 0.50) < 1e-4);
    assert.equal(votEarly.category, 'vot_voicing');
    assert.equal(votEarly.direction, 'early');
    assert.match(votEarly.diagnosis, /送气/);
    assert.match(votEarly.diagnosis, /元音「iɛ」/);
    assert.match(votEarly.visualCue, /周期竖纹/);
    assert.equal(votEarly.fixAction, '向右微调约 24 ms');

    const fricEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 1.00) < 1e-4);
    assert.equal(fricEarly.category, 'initial_final');
    assert.equal(fricEarly.direction, 'early');
    assert.match(fricEarly.diagnosis, /擦音「s」/);
    assert.match(fricEarly.diagnosis, /元音「æ」/);

    const nasalEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 0.72) < 1e-4);
    assert.equal(nasalEarly.category, 'nasal_coda');
    assert.match(nasalEarly.diagnosis, /鼻音化/);
    assert.match(nasalEarly.diagnosis, /鼻共振带/);

    const darkLEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 1.24) < 1e-4);
    assert.equal(darkLEarly.category, 'coda_liquid');
    assert.match(darkLEarly.diagnosis, /第二共振峰/);

    const rhoticEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 1.42) < 1e-4);
    assert.equal(rhoticEarly.category, 'coda_liquid');
    assert.match(rhoticEarly.diagnosis, /第三共振峰/);

    const voicedEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 1.60) < 1e-4);
    assert.equal(voicedEarly.category, 'voiced_stop');
    assert.match(voicedEarly.diagnosis, /低频浊声杠/);

    const tapEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 1.92) < 1e-4);
    assert.equal(tapEarly.category, 'tap_flap');
    assert.match(tapEarly.diagnosis, /触拍/);

    const devEarly = earlyRes.matches.find((m) => Math.abs(m.refTime - 2.28) < 1e-4);
    assert.equal(devEarly.category, 'devoiced_vowel');
    assert.match(devEarly.diagnosis, /清化元音「ɯ̥」/);

    const missedClosure = earlyRes.matches.find((m) => Math.abs(m.refTime - 0.36) < 1e-4);
    assert.equal(missedClosure.status, 'missed');
    assert.equal(missedClosure.direction, 'missed');
    assert.match(missedClosure.diagnosis, /0\.360s/);
    assert.equal(missedClosure.fixAction, '在 0.360s 处补插 1 条边界');

    // 2. Late shifts:
    //  - 0.10 (stop_release pʰ): +19 ms -> 0.119
    //  - 0.18 (vot_voicing pʰ->a): +26 ms -> 0.206
    //  - 0.36 (vowel_end before closure): +18 ms -> 0.378
    //  - 1.00 (fricative s->æ): +21 ms -> 1.021
    //  - 2.28 (devoiced_vowel ɯ̥): +22 ms -> 2.302
    //  - 2.42 (vowel_end): +20 ms -> 2.440
    const lateBounds = [
      0.119,
      0.206,
      0.378,
      0.42,
      0.50,
      0.72,
      0.86,
      1.021,
      1.24,
      1.42,
      1.60,
      1.72,
      1.92,
      1.95,
      2.15,
      2.302,
      2.440,
    ];
    const lateRes = gradeAnnotation({
      studentIntervals: buildIntervalsFromBounds(duration, lateBounds),
      groundTruth: gt,
    });
    assertNoJargon(lateRes);

    const stopLate = lateRes.matches.find((m) => Math.abs(m.refTime - 0.10) < 1e-4);
    assert.equal(stopLate.direction, 'late');
    assert.match(stopLate.diagnosis, /越过了清塞音「pʰ」/);
    assert.match(stopLate.diagnosis, /向左回退/);
    assert.equal(stopLate.fixAction, '向左微调约 19 ms');

    const votLate = lateRes.matches.find((m) => Math.abs(m.refTime - 0.18) < 1e-4);
    assert.equal(votLate.direction, 'late');
    assert.match(votLate.diagnosis, /切到了元音「a」内部稳定处/);
    assert.match(votLate.diagnosis, /周期/);
    assert.match(votLate.diagnosis, /向左移/);
    assert.equal(votLate.fixAction, '向左微调约 26 ms');

    const fricLate = lateRes.matches.find((m) => Math.abs(m.refTime - 1.00) < 1e-4);
    assert.equal(fricLate.direction, 'late');
    assert.match(fricLate.diagnosis, /切进了元音「æ」内部/);
    assert.match(fricLate.diagnosis, /擦音「s」/);

    const devLate = lateRes.matches.find((m) => Math.abs(m.refTime - 2.28) < 1e-4);
    assert.equal(devLate.direction, 'late');
    assert.match(devLate.diagnosis, /缺少周期性声带竖纹/);

    const closureLate = lateRes.matches.find((m) => Math.abs(m.refTime - 0.36) < 1e-4);
    assert.equal(closureLate.direction, 'late');
    assert.match(closureLate.diagnosis, /无声闭塞空白/);
  });

  it('pinpoints extraBoundaries inside vowel, silence/closure, and consonant intervals with exact phone labels', () => {
    const comp = compileMandarinUtterance('ba1 pa1', { voice: 'female' });
    // phones: ['', 'p', 'a', '', 'pʰ', 'a', '']
    const gt = comp.groundTruth;
    const vowelPhone = gt.phones.find((p) => p.text === 'a');
    const closurePhone = gt.phones.find((p, i) => i > 0 && p.role === 'silence' && gt.phones[i + 1]?.text === 'pʰ');
    const aspPhone = gt.phones.find((p) => p.text === 'pʰ');
    assert.ok(vowelPhone && closurePhone && aspPhone);

    const refBounds = [];
    for (let i = 0; i < gt.phones.length - 1; i++) {
      const t = gt.phones[i].xmax;
      if (t > 0.002 && t < gt.duration - 0.002) refBounds.push(t);
    }

    const extraVowelT = (vowelPhone.xmin + vowelPhone.xmax) / 2;
    const extraClosureT = (closurePhone.xmin + closurePhone.xmax) / 2;
    const extraAspT = (aspPhone.xmin + aspPhone.xmax) / 2;

    const withExtras = buildIntervalsFromBounds(gt.duration, [
      ...refBounds,
      extraVowelT,
      extraClosureT,
      extraAspT,
    ]);
    const res = gradeAnnotation({ studentIntervals: withExtras, groundTruth: gt });
    assertNoJargon(res);
    assert.equal(res.extraCount, 3);

    const exVowel = res.extraBoundaries.find((e) => Math.abs(e.time - extraVowelT) < 0.002);
    assert.equal(exVowel.insidePhone?.kind, 'vowel');
    assert.equal(exVowel.insidePhone?.label, 'a');
    assert.match(exVowel.diagnosis, /元音「a」内部/);
    assert.match(exVowel.diagnosis, /删去|删除/);
    assert.equal(exVowel.shortTag, '多切·元音内');
    assert.equal(exVowel.fixAction, '选中并删除此多余边界');

    const exClosure = res.extraBoundaries.find((e) => Math.abs(e.time - extraClosureT) < 0.002);
    assert.equal(exClosure.insidePhone?.kind, 'closure');
    assert.match(exClosure.diagnosis, /无声静音\/塞音闭塞段内部/);
    assert.match(exClosure.diagnosis, /留空即可/);
    assert.equal(exClosure.shortTag, '多切·闭塞内');

    const exAsp = res.extraBoundaries.find((e) => Math.abs(e.time - extraAspT) < 0.002);
    assert.equal(exAsp.insidePhone?.kind, 'aspiration');
    assert.equal(exAsp.insidePhone?.label, 'pʰ');
    assert.match(exAsp.diagnosis, /「pʰ」的送气段/);
    assert.equal(exAsp.shortTag, '多切·送气段');
  });

  it('triggers systemic biasDiagnosis for consistent late/early shifts and generates topMistakeSummary & clear Tier 4 diff labels', () => {
    const comp = compileMandarinUtterance('ba1 pa1', { voice: 'female' });
    const gt = comp.groundTruth;

    // Consistent +15 ms late shift across all >= 3 boundaries
    const late15 = makeJitteredStudentIntervals(gt, () => 0.015);
    const lateRes = gradeAnnotation({ studentIntervals: late15, groundTruth: gt });
    assertNoJargon(lateRes);
    assert.ok(lateRes.biasDiagnosis, 'Expected biasDiagnosis for consistent +15 ms shift');
    assert.match(lateRes.biasDiagnosis, /整体习惯偏晚约 15 ms/);
    assert.ok(lateRes.topMistakeSummary, 'Expected topMistakeSummary when boundaries are imperfect');

    // Consistent -13 ms early shift across all >= 3 boundaries
    const early13 = makeJitteredStudentIntervals(gt, () => -0.013);
    const earlyRes = gradeAnnotation({ studentIntervals: early13, groundTruth: gt });
    assertNoJargon(earlyRes);
    assert.ok(earlyRes.biasDiagnosis, 'Expected biasDiagnosis for consistent -13 ms shift');
    assert.match(earlyRes.biasDiagnosis, /整体习惯偏早约 13 ms/);

    // Alternating small jitter does NOT trigger systemic biasDiagnosis
    const alternating = makeJitteredStudentIntervals(gt, (idx) => (idx % 2 === 0 ? 0.005 : -0.005));
    const altRes = gradeAnnotation({ studentIntervals: alternating, groundTruth: gt });
    assert.equal(altRes.biasDiagnosis, null);
    assert.equal(altRes.topMistakeSummary, null);

    // Tier 4 diff intervals emit concise directional arrows, missed phone markers, and extra tags
    const refBounds = [];
    for (let i = 0; i < gt.phones.length - 1; i++) {
      const t = gt.phones[i].xmax;
      if (t > 0.002 && t < gt.duration - 0.002) refBounds.push(t);
    }
    const vowelPhone = gt.phones.find((p) => p.text === 'a');
    const midVowel = (vowelPhone.xmin + vowelPhone.xmax) / 2;
    // Boundary 0: -18 ms early; Boundary 1: +24 ms late; Boundary 2: omitted (missed); plus extra inside vowel
    const mixedBounds = [
      refBounds[0] - 0.018,
      refBounds[1] + 0.024,
      midVowel,
      ...refBounds.slice(3),
    ];
    const mixedRes = gradeAnnotation({
      studentIntervals: buildIntervalsFromBounds(gt.duration, mixedBounds),
      groundTruth: gt,
    });
    const diffIvs = buildDiffIntervals(mixedRes);
    const allTexts = diffIvs.map((d) => d.text).join(' | ');
    assert.match(allTexts, /偏早18ms→/);
    assert.match(allTexts, /偏晚24ms←/);
    assert.match(allTexts, /多切·元音内/);
    assert.match(allTexts, /漏切/);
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

    for (const [lang, text] of [
      ['zh', 'ni3 hao3'],
      ['en', 'Hello world'],
      ['ja', 'さくら'],
    ]) {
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

    // Direct Hanzi in compileMandarinUtterance (no silent fallback to single 'ā')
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
    assert.throws(() => compileJapaneseUtterance('薔薇'), /暂不支持该日语汉字/);

    // Built-in v0.7.1 Japanese kanji lexicon natively compiles common kanji without throwing
    const shunka = compileJapaneseUtterance('春夏秋冬', { voice: 'female' });
    assertStrictGroundTruth(shunka.groundTruth, shunka.plan.duration, 'ja-kanji:春夏秋冬');
    assert.deepEqual(
      shunka.tokens.map((t) => t.romaji),
      ['ha', 'ru', 'na', 'tsu', 'a', 'ki', 'fu', 'yu']
    );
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
});
