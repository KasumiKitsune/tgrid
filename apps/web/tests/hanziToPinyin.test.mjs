import test from 'node:test';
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
  containsHanzi,
  installHanziResolver,
  parsePinyinSequence,
  resolveUtteranceInput,
} = await import('../src/plugins/builtin/phoneticsSynthLab/hanziResolver.ts');
const {
  compileMandarinUtterance,
  ensureKlattReady,
  synthesizeFromPlan,
} = await import('../src/plugins/builtin/phoneticsSynthLab/klattAdapter.ts');

await ensureKlattReady();
installHanziResolver();

function assertCompilesAndSynthesizes(res, label) {
  assert.ok(res.pinyin.length > 0, `${label}: pinyin should be non-empty`);
  const parsed = parsePinyinSequence(res.pinyin);
  assert.ok(parsed.some((tok) => tok.kind === 'syllable'), `${label}: parsed sequence must contain syllables`);

  const compiled = compileMandarinUtterance(res.pinyin, { voice: 'female' });
  assert.ok(compiled.meta.syllableCount >= 1, `${label}: expected >= 1 compiled syllable`);
  assert.ok(compiled.groundTruth.duration > 0.1, `${label}: expected positive duration`);

  const synth = synthesizeFromPlan(compiled.plan, { sampleRate: 24000, oversample: 2 });
  assert.ok(synth.pcm instanceof Float32Array && synth.pcm.length > 1000, `${label}: expected non-empty PCM`);
  let maxAbs = 0;
  for (let i = 0; i < synth.pcm.length; i++) {
    const v = Math.abs(synth.pcm[i]);
    assert.ok(Number.isFinite(v), `${label}: PCM sample ${i} must be finite`);
    if (v > maxAbs) maxAbs = v;
  }
  assert.ok(maxAbs > 1e-4, `${label}: PCM must contain audible non-zero energy`);
  return { compiled, synth };
}

test('containsHanzi detects CJK Unified Ideographs and rejects pure Latin/punctuation', () => {
  assert.equal(containsHanzi('银行行长'), true);
  assert.equal(containsHanzi('你好 / ba1 pa1'), true);
  assert.equal(containsHanzi('ba1 / pa1'), false);
  assert.equal(containsHanzi('nǐ hǎo'), false);
  assert.equal(containsHanzi(''), false);
  assert.equal(containsHanzi('123, ./!'), false);
});

test('phrase-level polyphone disambiguation resolves context accurately', () => {
  const cases = [
    {
      input: '银行行长',
      expectedPinyin: 'yin2 hang2 hang2 zhang3',
      expectedMarked: 'yín háng háng zhǎng',
      expectedDisplay: '银行行长',
      expectedHanziCount: 4,
      expectedMinPolyphones: 3,
    },
    {
      input: '音乐快乐',
      expectedPinyin: 'yin1 yue4 kuai4 le4',
      expectedMarked: 'yīn yuè kuài lè',
      expectedDisplay: '音乐快乐',
      expectedHanziCount: 4,
      expectedMinPolyphones: 2,
    },
    {
      input: '重要重来',
      expectedPinyin: 'zhong4 yao4 chong2 lai2',
      expectedMarked: 'zhòng yào chóng lái',
      expectedDisplay: '重要重来',
      expectedHanziCount: 4,
      expectedMinPolyphones: 2,
    },
    {
      input: '长大长短',
      expectedPinyin: 'zhang3 da4 chang2 duan3',
      expectedMarked: 'zhǎng dà cháng duǎn',
      expectedDisplay: '长大长短',
      expectedHanziCount: 4,
      expectedMinPolyphones: 3,
    },
  ];

  for (const tc of cases) {
    const res = resolveUtteranceInput(tc.input);
    assert.equal(res.raw, tc.input);
    assert.equal(res.hasHanzi, true);
    assert.equal(res.displayText, tc.expectedDisplay);
    assert.equal(res.pinyin, tc.expectedPinyin);
    assert.equal(res.markedPinyin, tc.expectedMarked);
    assert.equal(res.hanziCount, tc.expectedHanziCount);
    assert.ok(res.polyphoneCount >= tc.expectedMinPolyphones);
    assert.equal(res.items.length, tc.expectedHanziCount);

    for (const item of res.items) {
      assert.equal(item.kind, 'hanzi');
      assert.equal(item.overridden, false);
      assert.ok(item.candidates.length >= 1);
      assert.equal(item.candidates[0].num, item.defaultNum);
      assert.equal(item.isPolyphone, item.candidates.length > 1);
    }

    assertCompilesAndSynthesizes(res, tc.input);
  }
});

test('polyphoneOverrides switches reading, marks overridden=true, and updates pinyin outputs', () => {
  const base = resolveUtteranceInput('银行行长');
  assert.equal(base.items[1].defaultNum, 'hang2');
  assert.equal(base.items[1].overridden, false);
  assert.ok(base.items[1].candidates.some((c) => c.num === 'xing2' && c.marked === 'xíng'));

  const overridden = resolveUtteranceInput('银行行长', { 1: 'xing2' });
  assert.equal(overridden.pinyin, 'yin2 xing2 hang2 zhang3');
  assert.equal(overridden.markedPinyin, 'yín xíng háng zhǎng');
  assert.equal(overridden.items[1].defaultNum, 'hang2');
  assert.equal(overridden.items[1].pinyinNum, 'xing2');
  assert.equal(overridden.items[1].pinyinMarked, 'xíng');
  assert.equal(overridden.items[1].overridden, true);
  assert.equal(overridden.items[2].pinyinNum, 'hang2');
  assert.equal(overridden.items[2].overridden, false);
  assertCompilesAndSynthesizes(overridden, '银行行长(override 1->xing2)');

  // Selecting the already-default reading should NOT mark overridden=true
  const sameAsDefault = resolveUtteranceInput('银行行长', { 1: 'hang2' });
  assert.equal(sameAsDefault.items[1].overridden, false);
  assert.equal(sameAsDefault.pinyin, 'yin2 hang2 hang2 zhang3');

  // Supports diacritic overrides and Map overrides
  const mapOverridden = resolveUtteranceInput('重要', new Map([[0, 'chóng']]));
  assert.equal(mapOverridden.pinyin, 'chong2 yao4');
  assert.equal(mapOverridden.items[0].overridden, true);
  assertCompilesAndSynthesizes(mapOverridden, '重要(Map override)');
});

test('ü orthography & normalization handles n/l vs j/q/x/y and neutral tone 0->5', () => {
  const cases = [
    { input: '绿茶', pinyin: 'lv4 cha2', marked: 'lǜ chá', finals: ['v', 'a'] },
    { input: '女人', pinyin: 'nv3 ren2', marked: 'nǚ rén', finals: ['v', 'en'] },
    { input: '女儿', pinyin: 'nv3 er2', marked: 'nǚ ér', finals: ['v', 'er'] },
    { input: '橘子', pinyin: 'ju2 zi3', marked: 'jú zǐ', finals: ['v', 'i'] },
    { input: '月亮', pinyin: 'yue4 liang4', marked: 'yuè liàng', finals: ['ve', 'iang'] },
    { input: '略微', pinyin: 'lve4 wei1', marked: 'lüè wēi', finals: ['ve', 'uei'] },
    { input: '快乐', pinyin: 'kuai4 le4', marked: 'kuài lè', finals: ['uai', 'e'] },
    { input: '音乐', pinyin: 'yin1 yue4', marked: 'yīn yuè', finals: ['in', 've'] },
    { input: '重要', pinyin: 'zhong4 yao4', marked: 'zhòng yào', finals: ['ong', 'iao'] },
    { input: '重来', pinyin: 'chong2 lai2', marked: 'chóng lái', finals: ['ong', 'ai'] },
    { input: '长短', pinyin: 'chang2 duan3', marked: 'cháng duǎn', finals: ['ang', 'uan'] },
    { input: '长大', pinyin: 'zhang3 da4', marked: 'zhǎng dà', finals: ['ang', 'a'] },
    { input: '什么', pinyin: 'shen2 me5', marked: 'shén me', finals: ['en', 'e'] },
    { input: '妈妈', pinyin: 'ma1 ma5', marked: 'mā ma', finals: ['a', 'a'] },
  ];

  for (const tc of cases) {
    const res = resolveUtteranceInput(tc.input);
    assert.equal(res.pinyin, tc.pinyin, tc.input);
    assert.equal(res.markedPinyin, tc.marked, tc.input);

    const parsed = parsePinyinSequence(res.pinyin);
    const sylFinals = parsed.filter((t) => t.kind === 'syllable').map((t) => t.final);
    assert.deepEqual(sylFinals, tc.finals, `${tc.input} parsed finals`);

    assertCompilesAndSynthesizes(res, tc.input);
  }

  // Diacritic rules for jū, lǜ, liú, guī, neutral tone
  const diacriticCheck = resolveUtteranceInput('居绿留归吗');
  assert.equal(diacriticCheck.pinyin, 'ju1 lv4 liu2 gui1 ma5');
  assert.equal(diacriticCheck.markedPinyin, 'jū lǜ liú guī ma');
  assertCompilesAndSynthesizes(diacriticCheck, '居绿留归吗');
});

test('punctuation-to-pause conversion collapses consecutive pauses and strips edges', () => {
  const r1 = resolveUtteranceInput('你好，世界！');
  assert.equal(r1.displayText, '你好世界');
  assert.equal(r1.pinyin, 'ni3 hao3 / shi4 jie4');
  assert.equal(r1.markedPinyin, 'nǐ hǎo / shì jiè');
  assert.equal(r1.hanziCount, 4);
  assert.deepEqual(
    r1.items.map((it) => ({ kind: it.kind, index: it.index, char: it.char })),
    [
      { kind: 'hanzi', index: 0, char: '你' },
      { kind: 'hanzi', index: 1, char: '好' },
      { kind: 'pause', index: -1, char: '，' },
      { kind: 'hanzi', index: 2, char: '世' },
      { kind: 'hanzi', index: 3, char: '界' },
    ]
  );
  assertCompilesAndSynthesizes(r1, '你好，世界！');

  const r2 = resolveUtteranceInput('春眠不觉晓，处处闻啼鸟。');
  assert.equal(r2.displayText, '春眠不觉晓处处闻啼鸟');
  assert.equal(r2.pinyin, 'chun1 mian2 bu4 jue2 xiao3 / chu4 chu4 wen2 ti2 niao3');
  assert.equal(r2.markedPinyin, 'chūn mián bù jué xiǎo / chù chù wén tí niǎo');
  assert.equal(r2.hanziCount, 10);
  const { compiled } = assertCompilesAndSynthesizes(r2, '春眠不觉晓，处处闻啼鸟。');
  assert.equal(compiled.meta.syllableCount, 10);

  // Leading, consecutive, newline, and trailing pauses
  const r3 = resolveUtteranceInput('，你好；、\n世界！？');
  assert.equal(r3.pinyin, 'ni3 hao3 / shi4 jie4');
  assert.equal(r3.items.filter((it) => it.kind === 'pause').length, 1);
  assertCompilesAndSynthesizes(r3, 'leading/consecutive/trailing pauses');
});

test('pure Pinyin passthrough and mixed Hanzi + Pinyin input work seamlessly', () => {
  const pure1 = resolveUtteranceInput('  ba1 / pa1  ');
  assert.equal(pure1.raw, '  ba1 / pa1  ');
  assert.equal(pure1.hasHanzi, false);
  assert.equal(pure1.displayText, '');
  assert.equal(pure1.pinyin, 'ba1 / pa1');
  assert.equal(pure1.markedPinyin, 'bā / pā');
  assert.equal(pure1.hanziCount, 0);
  assert.equal(pure1.polyphoneCount, 0);
  assert.deepEqual(pure1.items, []);
  assertCompilesAndSynthesizes(pure1, 'ba1 / pa1');

  const pure2 = resolveUtteranceInput('nǐ hǎo');
  assert.equal(pure2.hasHanzi, false);
  assert.equal(pure2.displayText, '');
  assert.equal(pure2.pinyin, 'nǐ hǎo');
  assert.equal(pure2.markedPinyin, 'nǐ hǎo');
  assert.deepEqual(pure2.items, []);
  assertCompilesAndSynthesizes(pure2, 'nǐ hǎo');

  const empty = resolveUtteranceInput('   ');
  assert.equal(empty.hasHanzi, false);
  assert.equal(empty.displayText, '');
  assert.equal(empty.pinyin, '');
  assert.equal(empty.markedPinyin, '');
  assert.deepEqual(empty.items, []);

  // Mixed Hanzi + Pinyin input
  const mixed = resolveUtteranceInput('八趴 / ba1 pa1');
  assert.equal(mixed.hasHanzi, true);
  assert.equal(mixed.displayText, '八趴');
  assert.equal(mixed.pinyin, 'ba1 pa1 / ba1 pa1');
  assert.equal(mixed.markedPinyin, 'bā pā / bā pā');
  assert.equal(mixed.hanziCount, 2);
  assert.deepEqual(
    mixed.items.map((it) => ({ kind: it.kind, index: it.index, pinyinNum: it.pinyinNum })),
    [
      { kind: 'hanzi', index: 0, pinyinNum: 'ba1' },
      { kind: 'hanzi', index: 1, pinyinNum: 'pa1' },
      { kind: 'pause', index: -1, pinyinNum: '/' },
      { kind: 'pinyin', index: -1, pinyinNum: 'ba1' },
      { kind: 'pinyin', index: -1, pinyinNum: 'pa1' },
    ]
  );
  assertCompilesAndSynthesizes(mixed, '八趴 / ba1 pa1');

  // Mixed input with diacritic pinyin, u: notation, and j/q/x/y+ü normalization
  const mixedDiacritic = resolveUtteranceInput('你好，nǐ hǎo lu:4 jü1 qü2 xü3 yü4');
  assert.equal(mixedDiacritic.pinyin, 'ni3 hao3 / ni3 hao3 lv4 ju1 qu2 xu3 yu4');
  assert.equal(mixedDiacritic.markedPinyin, 'nǐ hǎo / nǐ hǎo lǜ jū qú xǔ yù');
  assertCompilesAndSynthesizes(mixedDiacritic, '你好，nǐ hǎo lu:4 jü1 qü2 xü3 yü4');
});

test('rare readings, interjections, and erhua edge cases compile cleanly without bare invalid tokens', () => {
  const rarePhrases = ['嗯，好的', '哼，走吧', '唔，我想想', '欸，你看', '花儿', '玩儿', '枝大于本'];
  for (const phrase of rarePhrases) {
    const res = resolveUtteranceInput(phrase);
    assert.equal(res.hasHanzi, true, phrase);
    for (const item of res.items) {
      if (item.kind === 'hanzi') {
        for (const cand of item.candidates) {
          assert.ok(
            !/^(r|ng|m|n|hm|hng|ê|zh)[0-5]?$/.test(cand.num),
            `${phrase}: candidate ${cand.num} must be synthesizable`
          );
        }
      }
    }
    assertCompilesAndSynthesizes(res, phrase);
  }
});

test('Arabic numbers convert to Mandarin year/cardinal readings without silent drop', () => {
  const yr = resolveUtteranceInput('2026年');
  assert.equal(yr.hasHanzi, true);
  assert.equal(yr.pinyin, 'er4 ling2 er4 liu4 nian2');
  assert.equal(yr.displayText, '二零二六年');
  assertCompilesAndSynthesizes(yr, '2026年');

  const dt = resolveUtteranceInput('3月15日');
  assert.equal(dt.pinyin, 'san1 yue4 shi2 wu3 ri4');
  assert.equal(dt.displayText, '三月十五日');
  assertCompilesAndSynthesizes(dt, '3月15日');

  const price = resolveUtteranceInput('100块');
  assert.equal(price.pinyin, 'yi1 bai3 kuai4');
  assert.equal(price.displayText, '一百块');
  assertCompilesAndSynthesizes(price, '100块');
});

test('high-frequency neutral-tone words and potential complement 看不见 resolve with tone 5', () => {
  const neutralPairs = [
    ['东西', 'dong1 xi5'],
    ['知道', 'zhi1 dao5'],
    ['先生', 'xian1 sheng5'],
    ['朋友', 'peng2 you5'],
    ['地方', 'di4 fang5'],
    ['玻璃', 'bo1 li5'],
    ['葡萄', 'pu2 tao5'],
    ['时候', 'shi2 hou5'],
    ['什么', 'shen2 me5'],
    ['怎么', 'zen3 me5'],
    ['喜欢', 'xi3 huan5'],
    ['明白', 'ming2 bai5'],
  ];
  for (const [word, expected] of neutralPairs) {
    const res = resolveUtteranceInput(word);
    assert.equal(res.pinyin, expected, `${word} -> ${expected}`);
    assertCompilesAndSynthesizes(res, word);
  }

  const kb = resolveUtteranceInput('看不见');
  assert.equal(kb.pinyin, 'kan4 bu5 jian4');
  assertCompilesAndSynthesizes(kb, '看不见');
});

test('mixed English words/acronyms (AI, LA, he, go) are not swallowed as neutral-tone pinyin and preserve hanzi alignment', () => {
  const r1 = resolveUtteranceInput('AI很厉害');
  assert.equal(r1.displayText, '很厉害');
  assert.ok(!r1.pinyin.includes('ai5'), `AI must not become ai5: ${r1.pinyin}`);
  const c1 = compileMandarinUtterance(r1);
  assert.deepEqual(
    c1.tokens.filter((t) => t.kind === 'syllable').map((t) => t.hanzi),
    ['很', '厉', '害']
  );

  const r2 = resolveUtteranceInput('他去了LA');
  assert.equal(r2.displayText, '他去了');
  assert.ok(!r2.pinyin.includes('la5'), `LA must not become la5: ${r2.pinyin}`);

  const r3 = resolveUtteranceInput('他说he go');
  assert.equal(r3.displayText, '他说');
  assert.ok(!r3.pinyin.includes('he5'), `English 'he' must not become he5: ${r3.pinyin}`);
});
