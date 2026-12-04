import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(testDir, '..');
const outBase = existsSync(path.join(pkgRoot, 'dist-s2', 'frontends', 'mandarin.js'))
  ? path.join(pkgRoot, 'dist-s2')
  : path.join(pkgRoot, 'dist');

/** @param {string} rel */
const importBuilt = (rel) => import(pathToFileURL(path.join(outBase, rel)).href);

const dspPath = existsSync(path.join(outBase, 'dsp.js'))
  ? path.join(outBase, 'dsp.js')
  : path.join(pkgRoot, 'dist', 'dsp.js');
/** @type {typeof import('../src/dsp.js')} */
const dspMod = await import(pathToFileURL(dspPath).href);
const { synthesizeFromPlan } = dspMod;

/** @type {typeof import('../src/frontends/mandarin.js')} */
const mandarinMod = await importBuilt('frontends/mandarin.js');
/** @type {typeof import('../src/presets/mandarin.js')} */
const presetsMod = await importBuilt('presets/mandarin.js');
/** @type {typeof import('../src/hanzi.js')} */
const hanziMod = await importBuilt('hanzi.js');

const {
  compileMandarinUtterance,
  compileUtterance,
  parsePinyinSequence,
  convertArabicNumberToMandarin,
  MANDARIN_NEUTRAL_TONE_WORDS,
  VOWEL_FORMANTS,
  MANDARIN_VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE,
  MANDARIN_CONSONANT_SPECS_FEMALE,
  registerHanziResolver,
  clearHanziResolver,
  getHanziResolver,
} = mandarinMod;

const {
  MANDARIN_PRESETS,
  PRESETS,
  PRACTICE_BANK,
  MANDARIN_PRACTICE_BANK,
} = presetsMod;

const {
  containsHanzi,
  resolveUtteranceInput,
  resolveUtteranceInputAsync,
  installHanziResolver,
  registerPinyinEngine,
  getPinyinEngine,
  loadPinyinEngineAsync,
} = hanziMod;

/**
 * @param {{
 *   duration: number,
 *   syllables: Array<{ xmin: number, xmax: number, text: string }>,
 *   phones: Array<{ xmin: number, xmax: number, text: string, role: string }>,
 *   events: Array<{ t: number, kind: string, label: string }>,
 *   targetGuide: { segments: Array<{ label: string }>, boundaryCount: number, summary: string, ruleSummary: string }
 * }} gt
 * @param {number} planDuration
 * @param {string} label
 */
function assertMonotonicGaplessGroundTruth(gt, planDuration, label) {
  assert.equal(gt.duration, planDuration, `${label}: duration mismatch`);
  assert.ok(Number.isFinite(gt.duration) && gt.duration > 0.15, `${label}: invalid duration`);

  assert.equal(gt.syllables[0].xmin, 0, `${label}: syllables[0].xmin must be 0`);
  assert.ok(
    Math.abs(gt.syllables[gt.syllables.length - 1].xmax - gt.duration) < 1e-6,
    `${label}: final syllable xmax must match duration`
  );
  for (let i = 0; i < gt.syllables.length; i++) {
    assert.ok(gt.syllables[i].xmax > gt.syllables[i].xmin, `${label}: syllable ${i} non-monotonic`);
    if (i > 0) {
      assert.ok(
        Math.abs(gt.syllables[i].xmin - gt.syllables[i - 1].xmax) < 1e-6,
        `${label}: syllable gap/overlap at ${i}`
      );
    }
  }

  assert.equal(gt.phones[0].xmin, 0, `${label}: phones[0].xmin must be 0`);
  assert.ok(
    Math.abs(gt.phones[gt.phones.length - 1].xmax - gt.duration) < 1e-6,
    `${label}: final phone xmax must match duration`
  );
  for (let i = 0; i < gt.phones.length; i++) {
    const p = gt.phones[i];
    assert.ok(p.xmax > p.xmin, `${label}: phone ${i} non-monotonic`);
    if (i > 0) {
      assert.ok(
        Math.abs(p.xmin - gt.phones[i - 1].xmax) < 1e-6,
        `${label}: phone gap/overlap at ${i}`
      );
      assert.ok(
        !(p.role === 'silence' && gt.phones[i - 1].role === 'silence'),
        `${label}: unmerged adjacent silence at ${i}`
      );
    }
  }

  for (let i = 1; i < gt.events.length; i++) {
    assert.ok(gt.events[i].t >= gt.events[i - 1].t, `${label}: events unsorted at ${i}`);
  }

  const audibleLabels = gt.phones.filter((p) => p.role !== 'silence').map((p) => p.text);
  assert.deepEqual(
    gt.targetGuide.segments.map((s) => s.label),
    audibleLabels,
    `${label}: targetGuide segments must match audible phones`
  );

  /** @type {number[]} */
  const interiorBounds = [];
  for (let i = 0; i < gt.phones.length - 1; i++) {
    const t = gt.phones[i].xmax;
    if (t > 0.002 && t < gt.duration - 0.002) {
      if (interiorBounds.length === 0 || t - interiorBounds[interiorBounds.length - 1] > 0.001) {
        interiorBounds.push(t);
      }
    }
  }
  assert.equal(gt.targetGuide.boundaryCount, interiorBounds.length, `${label}: boundaryCount mismatch`);
}

describe('klatt-lf-synth v0.2.0 S2 — Modular TypeScript Mandarin Frontend, Presets Split & Dual-Mode Hanzi', () => {
  it('strips pedagogical presets out of frontends/mandarin while preserving .d.ts symbol parity', () => {
    assert.equal(compileUtterance, compileMandarinUtterance);
    assert.equal(MANDARIN_VOWEL_FORMANTS, VOWEL_FORMANTS);
    assert.equal(MANDARIN_CONSONANT_SPECS_FEMALE, CONSONANT_SPECS_FEMALE);

    // Core frontend must NOT carry teaching preset payloads at runtime
    assert.equal('MANDARIN_PRESETS' in mandarinMod, false);
    assert.equal('PRESETS' in mandarinMod, false);
    assert.equal('PRACTICE_BANK' in mandarinMod, false);
    assert.equal('MANDARIN_PRACTICE_BANK' in mandarinMod, false);

    const feDir = path.join(outBase, 'frontends', 'mandarin');
    const feFiles = [
      path.join(outBase, 'frontends', 'mandarin.js'),
      ...readdirSync(feDir)
        .filter((f) => f.endsWith('.js'))
        .map((f) => path.join(feDir, f)),
    ];
    for (const file of feFiles) {
      const code = readFileSync(file, 'utf8');
      assert.equal(code.includes('l1-ba-pa'), false, `${file} must not bundle PRACTICE_BANK`);
      assert.equal(code.includes('focusHint'), false, `${file} must not bundle quiz hints`);
    }

    // Verify .js runtime exports match emitted .d.ts files
    /** @type {Array<[Record<string, unknown>, string]>} */
    const pairs = [
      [/** @type {Record<string, unknown>} */ (mandarinMod), 'frontends/mandarin.d.ts'],
      [/** @type {Record<string, unknown>} */ (presetsMod), 'presets/mandarin.d.ts'],
      [/** @type {Record<string, unknown>} */ (hanziMod), 'hanzi.d.ts'],
    ];
    for (const [modObj, dtsRel] of pairs) {
      const dtsContent = readFileSync(path.join(outBase, dtsRel), 'utf8');
      for (const key of Object.keys(modObj)) {
        assert.ok(
          new RegExp(`\\b${key}\\b`).test(dtsContent),
          `Export "${key}" missing from ${dtsRel}`
        );
      }
    }

    // Confirm type re-exports exist in frontends/mandarin.d.ts
    const mandarinDts = readFileSync(path.join(outBase, 'frontends/mandarin.d.ts'), 'utf8');
    for (const tName of ['MandarinPresetItem', 'MandarinPresetGroup', 'PracticeQuizItem']) {
      assert.ok(mandarinDts.includes(tName), `Type re-export ${tName} missing in frontends/mandarin.d.ts`);
    }
  });

  it('compiles Mandarin syllables, numbers, sandhi & synthesizes finite audio with monotonic gapless groundTruth', () => {
    installHanziResolver();

    const cases = [
      { input: 'ba1 / pa1', voice: 'female', expectedSyls: 2 },
      { input: 'ni3 hao3 shi4 jie4', voice: 'male', expectedSyls: 4 },
      { input: '银行行长2026年3月15日', voice: 'female', expectedSyls: 14 },
      { input: 'zhī shi5 gǎi biàn / shuāng lǜ', voice: 'male', expectedSyls: 6 },
    ];

    for (const tc of cases) {
      const res = compileMandarinUtterance(tc.input, {
        voice: /** @type {'female' | 'male'} */ (tc.voice),
      });
      assert.equal(res.meta.lang, 'zh');
      assert.equal(res.meta.voice, tc.voice);
      assert.equal(res.meta.syllableCount, tc.expectedSyls);
      assert.equal(res.meta.lexicalNeutralTone, true);
      assertMonotonicGaplessGroundTruth(res.groundTruth, res.plan.duration, tc.input);

      const synth = synthesizeFromPlan(res.plan, { sampleRate: 24000, oversample: 2 });
      assert.ok(synth.pcm instanceof Float32Array && synth.pcm.length > 2000);
      let peak = 0;
      for (let i = 0; i < synth.pcm.length; i++) {
        const v = Math.abs(synth.pcm[i]);
        assert.ok(Number.isFinite(v), `Non-finite PCM sample at ${i}`);
        if (v > peak) peak = v;
      }
      assert.ok(peak >= 0.2 && peak <= 0.99, `${tc.input}: peak ${peak} out of range`);
    }

    // Foot-aware T3 sandhi: [1+2] vs [2+1]
    assert.deepEqual(
      compileMandarinUtterance('纸老虎').tokens.map((t) => t.surfaceTone),
      [30, 2, 3]
    );
    assert.deepEqual(
      compileMandarinUtterance('展览馆').tokens.map((t) => t.surfaceTone),
      [2, 2, 3]
    );
    assert.deepEqual(
      convertArabicNumberToMandarin('2026', { isYear: true }).map((s) => s.pinyinNum),
      ['er4', 'ling2', 'er4', 'liu4']
    );
  });

  it('supports overrides.lexicalNeutralTone: false across Hanzi (pinyin-pro & fallback), Pinyin, and resolved items', () => {
    installHanziResolver();
    assert.ok(Object.keys(MANDARIN_NEUTRAL_TONE_WORDS).length >= 12);

    // 1) With pinyin-pro Hanzi resolver active
    const defaultDongxi = compileMandarinUtterance('东西');
    assert.equal(defaultDongxi.meta.lexicalNeutralTone, true);
    assert.deepEqual(
      defaultDongxi.tokens.map((t) => t.surfaceTone),
      [1, 5]
    );

    const strictDongxi = compileMandarinUtterance('东西', { lexicalNeutralTone: false });
    assert.equal(strictDongxi.meta.lexicalNeutralTone, false);
    assert.deepEqual(
      strictDongxi.tokens.map((t) => t.pinyin),
      ['dong1', 'xi1']
    );
    assert.deepEqual(
      strictDongxi.tokens.map((t) => t.surfaceTone),
      [1, 1]
    );
    assert.ok(
      strictDongxi.groundTruth.duration > defaultDongxi.groundTruth.duration,
      'Full citation tone syllable should be longer than reduced neutral clitic'
    );
    assertMonotonicGaplessGroundTruth(strictDongxi.groundTruth, strictDongxi.plan.duration, 'strict:东西');

    // Verify citation tones across lexical words including 喜欢 (huan1), 知道 (dao4), 朋友 (you3), 妈妈 (ma1)
    /** @type {Array<[string, string[], number[]]>} */
    const lexicalCitationCases = [
      ['知道', ['zhi1', 'dao4'], [1, 4]],
      ['朋友', ['peng2', 'you3'], [2, 3]],
      ['喜欢', ['xi3', 'huan1'], [30, 1]],
      ['明白', ['ming2', 'bai2'], [2, 2]],
      ['妈妈', ['ma1', 'ma1'], [1, 1]],
    ];
    for (const [word, expectedPy, expectedSurf] of lexicalCitationCases) {
      const defComp = compileMandarinUtterance(/** @type {string} */ (word));
      assert.equal(defComp.tokens[1].surfaceTone, 5, `${word} default should have neutral tone 5`);

      const strictComp = compileMandarinUtterance(/** @type {string} */ (word), {
        lexicalNeutralTone: false,
      });
      assert.deepEqual(
        strictComp.tokens.map((t) => t.pinyin),
        expectedPy,
        `${word} lexicalNeutralTone:false pinyin`
      );
      assert.deepEqual(
        strictComp.tokens.map((t) => t.surfaceTone),
        expectedSurf,
        `${word} lexicalNeutralTone:false surfaceTone`
      );
    }

    // 2) Pure Pinyin input with lexicalNeutralTone: false keeps phonological T3 sandhi while disabling lexical neutral list
    const pyDef = compileMandarinUtterance('dong1 xi1 / ni3 hao3');
    assert.deepEqual(
      pyDef.tokens.filter((t) => t.kind === 'syllable').map((t) => t.surfaceTone),
      [1, 5, 2, 3]
    );
    const pyStrict = compileMandarinUtterance('dong1 xi1 / ni3 hao3', { lexicalNeutralTone: false });
    assert.deepEqual(
      pyStrict.tokens.filter((t) => t.kind === 'syllable').map((t) => t.surfaceTone),
      [1, 1, 2, 3]
    );

    // 3) Pre-resolved UtteranceResolution passed with lexicalNeutralTone: false
    const preResolved = resolveUtteranceInput('知道');
    assert.equal(preResolved.pinyin, 'zhi1 dao5');
    const fromPreResolvedStrict = compileMandarinUtterance(preResolved, { lexicalNeutralTone: false });
    assert.deepEqual(
      fromPreResolvedStrict.tokens.map((t) => t.surfaceTone),
      [1, 4]
    );

    // 4) Zero-dep fallback mode (without external Hanzi resolver)
    clearHanziResolver();
    assert.equal(getHanziResolver(), null);
    const fbDef = compileMandarinUtterance('东西');
    assert.deepEqual(fbDef.tokens.map((t) => t.surfaceTone), [1, 5]);
    const fbStrict = compileMandarinUtterance('东西', { lexicalNeutralTone: false });
    assert.deepEqual(fbStrict.tokens.map((t) => t.surfaceTone), [1, 1]);

    // Restore resolver
    installHanziResolver();
    assert.equal(typeof getHanziResolver(), 'function');
    assert.equal(typeof registerHanziResolver, 'function');
    assert.equal(parsePinyinSequence('dong1 xi1', { lexicalNeutralTone: false }).length, 2);
  });

  it('validates src/presets/mandarin completeness (5 groups / 16 presets + 42 L1/L2/L3 practice items)', () => {
    assert.equal(PRESETS, MANDARIN_PRESETS);
    assert.equal(MANDARIN_PRACTICE_BANK, PRACTICE_BANK);
    assert.equal(MANDARIN_PRESETS.length, 5);

    let presetCount = 0;
    for (const grp of MANDARIN_PRESETS) {
      assert.ok(typeof grp.group === 'string' && grp.group.length > 0);
      assert.ok(Array.isArray(grp.items) && grp.items.length >= 3);
      for (const item of grp.items) {
        presetCount++;
        const comp = compileMandarinUtterance(item.pinyin);
        assertMonotonicGaplessGroundTruth(comp.groundTruth, comp.plan.duration, `preset:${item.id}`);
      }
    }
    assert.equal(presetCount, 16);

    assert.equal(PRACTICE_BANK.L1.length, 14);
    assert.equal(PRACTICE_BANK.L2.length, 14);
    assert.equal(PRACTICE_BANK.L3.length, 14);
    for (const lvl of /** @type {const} */ (['L1', 'L2', 'L3'])) {
      for (const quiz of PRACTICE_BANK[lvl]) {
        assert.equal(quiz.level, lvl);
        assert.ok(quiz.focusHint.length > 5);
        const comp = compileMandarinUtterance(quiz, quiz.overrides);
        assertMonotonicGaplessGroundTruth(comp.groundTruth, comp.plan.duration, `quiz:${quiz.id}`);
      }
    }
  });

  it('verifies /hanzi polyphone disambiguation, overrides, registerPinyinEngine injection & async dual-mode API', async () => {
    installHanziResolver();
    assert.equal(containsHanzi('银行行长'), true);
    assert.equal(containsHanzi('ba1 pa1'), false);

    const poly = resolveUtteranceInput('银行行长');
    assert.equal(poly.pinyin, 'yin2 hang2 hang2 zhang3');
    assert.equal(poly.markedPinyin, 'yín háng háng zhǎng');
    assert.ok(poly.polyphoneCount >= 3);

    const overridden = resolveUtteranceInput('银行行长', { 1: 'xing2' });
    assert.equal(overridden.pinyin, 'yin2 xing2 hang2 zhang3');
    assert.equal(overridden.items[1].overridden, true);

    // Async dual-mode API
    const asyncRes = await resolveUtteranceInputAsync('重要重来', new Map([[0, 'chong2']]));
    assert.equal(asyncRes.pinyin, 'chong2 yao4 chong2 lai2');
    assert.equal(asyncRes.items[0].overridden, true);

    // Custom Pinyin engine injection via registerPinyinEngine
    const origEngine = getPinyinEngine();
    /** @type {import('../src/hanzi.js').CustomPinyinEngineFn} */
    const mockEngine = (word, opts) => {
      if (opts?.type === 'array' && opts?.multiple) {
        return word === '行' ? ['hang2', 'xing2'] : ['ce4'];
      }
      if (opts?.type === 'all') {
        return Array.from(word).map((ch) => ({
          origin: ch,
          pinyin: ch === '行' ? 'xing2' : 'ce4',
        }));
      }
      return 'ce4';
    };

    registerPinyinEngine(mockEngine);
    assert.equal(getPinyinEngine(), mockEngine);
    const customResolved = resolveUtteranceInput('测行');
    assert.equal(customResolved.pinyin, 'ce4 xing2');
    assert.equal(customResolved.items[1].isPolyphone, true);

    // Restore default pinyin-pro engine via loadPinyinEngineAsync / registerPinyinEngine(null)
    registerPinyinEngine(null);
    assert.equal(getPinyinEngine(), origEngine);
    const loadedFn = await loadPinyinEngineAsync();
    assert.equal(typeof loadedFn, 'function');

    const taotie = compileMandarinUtterance('饕餮');
    assert.deepEqual(
      taotie.tokens.map((t) => t.pinyin),
      ['tao1', 'tie4']
    );

    // Mixed English + Hanzi alignment & ü / erhua / interjection coverage
    const aiMixed = resolveUtteranceInput('AI很厉害，他去了LA');
    assert.equal(aiMixed.displayText, '很厉害他去了');
    assert.ok(!aiMixed.pinyin.includes('ai5') && !aiMixed.pinyin.includes('la5'));

    const ortho = resolveUtteranceInput('绿茶、女儿、橘子、略微、花儿、嗯');
    assert.equal(ortho.hasHanzi, true);
    const orthoComp = compileMandarinUtterance(ortho);
    assertMonotonicGaplessGroundTruth(orthoComp.groundTruth, orthoComp.plan.duration, 'hanzi:ortho+erhua');
  });
});
