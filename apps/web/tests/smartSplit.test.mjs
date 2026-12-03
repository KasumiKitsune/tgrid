import test from 'node:test';
import assert from 'node:assert/strict';
import { inferSmartSplit } from '../src/utils/smartSplit.ts';

function assertCandidateInvariants(cand) {
  assert.ok(cand, 'candidate should exist');
  assert.ok(Array.isArray(cand.texts) && cand.texts.length >= 2, 'candidate must have >= 2 segments');
  assert.equal(cand.durationWeights.length, cand.texts.length, 'durationWeights length mismatch');
  assert.equal(cand.acousticClasses.length, cand.texts.length, 'acousticClasses length mismatch');
  for (const w of cand.durationWeights) {
    assert.ok(Number.isFinite(w) && w > 0, `invalid duration weight: ${w}`);
  }
  assert.ok(cand.confidence >= 0 && cand.confidence <= 1, `confidence out of range: ${cand.confidence}`);
  assert.ok(cand.menuLabel.startsWith('智能拆分：'), `unexpected menuLabel: ${cand.menuLabel}`);
  assert.ok(cand.switchLabel.startsWith('改为'), `unexpected switchLabel: ${cand.switchLabel}`);
  assert.ok(cand.reason.length > 0, 'reason must be non-empty');
}

// ---------------------------------------------------------------------------
// 1. Preprocessing, Praat Decoded Text & Outer Wrapper Protection
// ---------------------------------------------------------------------------

test('Praat decoded text takes precedence and sets usedDecodedPraat', () => {
  const raw = 't\\^hi\\ng t\\sw t\\asu m\\sw';
  const decoded = 'tʰiŋ tə tɑu mə';
  const plan = inferSmartSplit(raw, decoded);

  assert.equal(plan.usedDecodedPraat, true);
  assert.equal(plan.sourceText, decoded);
  assert.equal(plan.contextHint, 'NEUTRAL');
  assertCandidateInvariants(plan.primary);
  assert.deepEqual(plan.primary.texts, ['tʰiŋ', 'tə', 'tɑu', 'mə']);
  assert.equal(plan.primary.strategyLabel, '按空格');
  // Alternative offers phone-level split
  assert.ok(plan.alternatives.some((a) => a.granularity === 'phone' && a.texts.length === 10));
});

test('Outer paired wrappers are stripped cleanly while preserving /p/ /t/ /k/', () => {
  const slashed = inferSmartSplit('/tʰiŋ/');
  assertCandidateInvariants(slashed.primary);
  assert.deepEqual(slashed.primary.texts, ['tʰ', 'i', 'ŋ']);

  const bracketed = inferSmartSplit('[tɕʰyən˥]');
  assertCandidateInvariants(bracketed.primary);
  assert.deepEqual(bracketed.primary.texts, ['tɕʰ', 'yən˥']);

  const quoted = inferSmartSplit('“春眠”');
  assertCandidateInvariants(quoted.primary);
  assert.deepEqual(quoted.primary.texts, ['春', '眠']);

  const quotedAttach = inferSmartSplit('“春眠”', null, { punctuationPreference: 'attach-prev' });
  assertCandidateInvariants(quotedAttach.primary);
  assert.deepEqual(quotedAttach.primary.texts, ['“春', '眠”']);

  const paren = inferSmartSplit('（春眠）');
  assertCandidateInvariants(paren.primary);
  assert.deepEqual(paren.primary.texts, ['春', '眠']);

  // /p/ /t/ /k/ must NOT strip outer '/' nor split on '/'; splits by space preserving slashes
  const phonemicList = inferSmartSplit('/p/ /t/ /k/');
  assertCandidateInvariants(phonemicList.primary);
  assert.deepEqual(phonemicList.primary.texts, ['/p/', '/t/', '/k/']);
  assert.equal(phonemicList.primary.strategyLabel, '按空格');
});

test('Tone sandhi slash and hyphen are protected from delimiter splitting', () => {
  const sandhiHanzi = inferSmartSplit('马214/35');
  assertCandidateInvariants(sandhiHanzi.primary);
  assert.deepEqual(sandhiHanzi.primary.texts, ['马', '214/35']);
  assert.equal(sandhiHanzi.primary.granularity, 'tone-split');

  const sandhiIpa = inferSmartSplit('ma55-21');
  assertCandidateInvariants(sandhiIpa.primary);
  assert.deepEqual(sandhiIpa.primary.texts, ['m', 'a55-21']);
  assert.equal(sandhiIpa.primary.texts.join(''), 'ma55-21');
});

test('Empty, whitespace-only, or unsplittable single atoms return primary: null', () => {
  assert.equal(inferSmartSplit('').primary, null);
  assert.equal(inferSmartSplit('   \t\u3000 ').primary, null);
  assert.equal(inferSmartSplit('春').primary, null);
  assert.equal(inferSmartSplit('tʰ').primary, null);
  assert.equal(inferSmartSplit('t͡sʰ').primary, null);
  assert.equal(inferSmartSplit('aː').primary, null);
  assert.equal(inferSmartSplit('a:').primary, null);
});

// ---------------------------------------------------------------------------
// 2. Context Tier Hint Extraction (Tier Name & Peer Interval Profiling)
// ---------------------------------------------------------------------------

test('Context hint matches tierName keywords accurately', () => {
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'phone' }).contextHint, 'PHONE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: '音素层' }).contextHint, 'PHONE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'segment_1' }).contextHint, 'PHONE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'onset_rime' }).contextHint, 'ONSET_RIME');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: '声韵' }).contextHint, 'ONSET_RIME');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'initial_final' }).contextHint, 'ONSET_RIME');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'syllable' }).contextHint, 'SYLLABLE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: '汉字' }).contextHint, 'SYLLABLE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'pinyin' }).contextHint, 'SYLLABLE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'word' }).contextHint, 'WORD');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: '词汇' }).contextHint, 'WORD');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'tone' }).contextHint, 'TONE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: '声调' }).contextHint, 'TONE');
  assert.equal(inferSmartSplit('tʰiŋ', null, { tierName: 'IPA' }).contextHint, 'NEUTRAL');
});

test('Context hint infers from peerTexts while filtering silence tokens', () => {
  const cjkPeers = ['', 'sil', '春', '眠', 'sp', '不', '觉', '<sil>', '晓', '#', '_'];
  assert.equal(inferSmartSplit('tɕʰyən˥', null, { peerTexts: cjkPeers }).contextHint, 'SYLLABLE');

  const phonePeers = ['sil', 'tʰ', 'i', 'ŋ', 'pau', 't', 'ə', 'm', 'aː'];
  const phonePlan = inferSmartSplit('tɕʰyən˥', null, { peerTexts: phonePeers });
  assert.equal(phonePlan.contextHint, 'PHONE');
  assert.deepEqual(phonePlan.primary.texts, ['tɕʰ', 'y', 'ə', 'n˥']);

  const onsetRimePeers = ['sp', 'tɕʰ', 'yən˥', 'm', 'iɛn˧˥', 'p', 'u˥˩', 'sil'];
  const orPlan = inferSmartSplit('tʰiŋ', null, { peerTexts: onsetRimePeers });
  assert.equal(orPlan.contextHint, 'ONSET_RIME');
  assert.deepEqual(orPlan.primary.texts, ['tʰ', 'iŋ']);
});

// ---------------------------------------------------------------------------
// 3. Stage 1: Explicit Structural Delimiters vs Natural Sentence Punctuation
// ---------------------------------------------------------------------------

test('Stage 1 handles strong delimiters, internal slash, enum delimiters, and symmetric hyphen', () => {
  assert.deepEqual(inferSmartSplit('a | b | c').primary.texts, ['a', 'b', 'c']);
  assert.deepEqual(inferSmartSplit('a‖b‖c').primary.texts, ['a', 'b', 'c']);
  assert.deepEqual(inferSmartSplit('a::b::c').primary.texts, ['a', 'b', 'c']);
  assert.deepEqual(inferSmartSplit('a//b//c').primary.texts, ['a', 'b', 'c']);
  assert.deepEqual(inferSmartSplit('a\tb\tc').primary.texts, ['a', 'b', 'c']);

  const slashPlan = inferSmartSplit('声母/韵母/声调');
  assert.equal(slashPlan.primary.strategyLabel, '按斜杠');
  assert.deepEqual(slashPlan.primary.texts, ['声母', '韵母', '声调']);

  assert.deepEqual(inferSmartSplit('春、眠、不、觉、晓').primary.texts, ['春', '眠', '不', '觉', '晓']);
  assert.deepEqual(inferSmartSplit('p,t,k').primary.texts, ['p', 't', 'k']);
  assert.deepEqual(inferSmartSplit('声母，韵母，声调').primary.texts, ['声母', '韵母', '声调']);
  assert.deepEqual(inferSmartSplit('a;b;c').primary.texts, ['a', 'b', 'c']);
  assert.deepEqual(inferSmartSplit('ba-da-ga').primary.texts, ['ba', 'da', 'ga']);
});

test('Stage 1 whitespace IPA penetrates into phones when context is PHONE', () => {
  const plan = inferSmartSplit('tʰiŋ tə tɑu mə', null, { tierName: 'phone' });
  assert.equal(plan.contextHint, 'PHONE');
  assertCandidateInvariants(plan.primary);
  assert.equal(plan.primary.granularity, 'phone');
  assert.deepEqual(plan.primary.texts, ['tʰ', 'i', 'ŋ', 't', 'ə', 't', 'ɑ', 'u', 'm', 'ə']);
  assert.ok(plan.alternatives.length >= 1);
  assert.equal(plan.alternatives[0].strategyLabel, '按空格');
  assert.deepEqual(plan.alternatives[0].texts, ['tʰiŋ', 'tə', 'tɑu', 'mə']);
});

// ---------------------------------------------------------------------------
// 4. Stage 2: CJK, Mixed Script, Tone Suffixes vs Ordinals, Kana & Hangul
// ---------------------------------------------------------------------------

test('Stage 2 splits Chinese poem sentence by character rather than comma, with clause & attach-prev alternatives', () => {
  const plan = inferSmartSplit('春眠不觉晓，处处闻啼鸟。');
  assertCandidateInvariants(plan.primary);
  assert.equal(plan.primary.strategyLabel, '按单字');
  assert.equal(plan.primary.menuLabel, '智能拆分：按单字（10 段）');
  assert.deepEqual(plan.primary.texts, ['春', '眠', '不', '觉', '晓', '处', '处', '闻', '啼', '鸟']);

  const clauseAlt = plan.alternatives.find((a) => a.texts.length === 2);
  assert.ok(clauseAlt, 'should offer 2-clause alternative');
  assert.deepEqual(clauseAlt.texts, ['春眠不觉晓', '处处闻啼鸟']);

  const attachAlt = plan.alternatives.find((a) => a.id === 'cjk-attach-prev');
  assert.ok(attachAlt, 'should offer attach-prev punctuation alternative');
  assert.deepEqual(attachAlt.texts, ['春', '眠', '不', '觉', '晓，', '处', '处', '闻', '啼', '鸟。']);
});

test('Stage 2 coalesces Latin/code chunks and distinguishes tone suffixes from ordinals', () => {
  assert.deepEqual(inferSmartSplit('测量VOT时长').primary.texts, ['测', '量', 'VOT', '时', '长']);
  assert.deepEqual(inferSmartSplit('F0曲线').primary.texts, ['F0', '曲', '线']);
  assert.deepEqual(inferSmartSplit('第1声').primary.texts, ['第', '1', '声']);
  assert.deepEqual(inferSmartSplit('妈55麻35').primary.texts, ['妈55', '麻35']);
  assert.deepEqual(inferSmartSplit('妈˥麻˧˥').primary.texts, ['妈˥', '麻˧˥']);

  // N=1 Hanzi with tone drills down
  const singleTone = inferSmartSplit('马35');
  assert.deepEqual(singleTone.primary.texts, ['马', '35']);
  assert.equal(singleTone.primary.granularity, 'tone-split');

  // Erhua merge alternative
  const erhua = inferSmartSplit('一朵花儿');
  assert.deepEqual(erhua.primary.texts, ['一', '朵', '花', '儿']);
  const erhuaAlt = erhua.alternatives.find((a) => a.id === 'cjk-erhua');
  assert.ok(erhuaAlt, 'should offer erhua merge alternative');
  assert.deepEqual(erhuaAlt.texts, ['一', '朵', '花儿']);
});

test('Stage 2 splits Japanese Kana by mora and Korean Hangul by syllable / N=1 Jamo', () => {
  const mora1 = inferSmartSplit('しゃしん');
  assert.equal(mora1.primary.strategyLabel, '按拍');
  assert.deepEqual(mora1.primary.texts, ['しゃ', 'し', 'ん']);

  const mora2 = inferSmartSplit('がっこう');
  assert.deepEqual(mora2.primary.texts, ['が', 'っ', 'こ', 'う']);

  const mora3 = inferSmartSplit('ラーメン');
  assert.deepEqual(mora3.primary.texts, ['ラ', 'ー', 'メ', 'ン']);

  const hangulMulti = inferSmartSplit('안녕하세요');
  assert.deepEqual(hangulMulti.primary.texts, ['안', '녕', '하', '세', '요']);

  const hangulSingle = inferSmartSplit('한');
  assert.equal(hangulSingle.primary.granularity, 'phone');
  assert.deepEqual(hangulSingle.primary.texts, ['ㅎ', 'ㅏ', 'ㄴ']);
});

// ---------------------------------------------------------------------------
// 5. Stage 3: Tone-Anchored Polysyllabic Strings & Continuous Pinyin
// ---------------------------------------------------------------------------

test('Stage 3 splits spaceless tone-anchored polysyllabic strings cleanly', () => {
  const chao = inferSmartSplit('tɕʰyən˥miɛn˧˥');
  assertCandidateInvariants(chao.primary);
  assert.equal(chao.primary.strategyLabel, '按声调锚点');
  assert.deepEqual(chao.primary.texts, ['tɕʰyən˥', 'miɛn˧˥']);

  const numIpa = inferSmartSplit('ma214mi51');
  assert.deepEqual(numIpa.primary.texts, ['ma214', 'mi51']);

  const numPy = inferSmartSplit('zhong1guo2');
  assert.deepEqual(numPy.primary.texts, ['zhong1', 'guo2']);
});

test('Stage 3 segments continuous Mandarin Pinyin (plain and tone-marked)', () => {
  const plain = inferSmartSplit('chunmian');
  assertCandidateInvariants(plain.primary);
  assert.equal(plain.primary.granularity, 'syllable');
  assert.deepEqual(plain.primary.texts, ['chun', 'mian']);

  const toned = inferSmartSplit('zhōngguó');
  assertCandidateInvariants(toned.primary);
  assert.deepEqual(toned.primary.texts, ['zhōng', 'guó']);

  const multi = inferSmartSplit('putonghua');
  assert.deepEqual(multi.primary.texts, ['pu', 'tong', 'hua']);

  const apostrophe = inferSmartSplit("xi'an");
  assert.deepEqual(apostrophe.primary.texts, ['xi', 'an']);
});

// ---------------------------------------------------------------------------
// 6. Stage 4: IPA State Machine, Syllabification & Monosyllabic Granularity
// ---------------------------------------------------------------------------

test('Stage 4 IPA atomic state machine preserves pre-nasal, stress, tie-bars, affricates, modifiers, colon, ejective', () => {
  assert.deepEqual(inferSmartSplit('ᵐba').primary.texts, ['ᵐb', 'a']);
  assert.deepEqual(inferSmartSplit('ˈtʰiŋ').primary.texts, ['ˈtʰ', 'i', 'ŋ']);
  assert.deepEqual(inferSmartSplit('t\u0361sʰaː').primary.texts, ['t\u0361sʰ', 'aː']);
  assert.deepEqual(inferSmartSplit('tʂɑŋ').primary.texts, ['tʂ', 'ɑ', 'ŋ']);
  assert.deepEqual(inferSmartSplit('pa:').primary.texts, ['p', 'a:']);
  assert.deepEqual(inferSmartSplit("p'a").primary.texts, ["p'", 'a']);
});

test('Stage 4 polysyllabic untoned IPA uses SSP/MOP syllable split by default and phone split in PHONE tier', () => {
  const p1 = inferSmartSplit('pʰaːkʷuː');
  assertCandidateInvariants(p1.primary);
  assert.equal(p1.primary.granularity, 'syllable');
  assert.deepEqual(p1.primary.texts, ['pʰaː', 'kʷuː']);
  assert.deepEqual(p1.alternatives[0].texts, ['pʰ', 'aː', 'kʷ', 'uː']);

  const p2 = inferSmartSplit('tʰiŋtə');
  assert.equal(p2.primary.granularity, 'syllable');
  assert.deepEqual(p2.primary.texts, ['tʰiŋ', 'tə']);
  assert.deepEqual(p2.alternatives[0].texts, ['tʰ', 'i', 'ŋ', 't', 'ə']);

  const p2Phone = inferSmartSplit('tʰiŋtə', null, { tierName: 'phone' });
  assert.equal(p2Phone.primary.granularity, 'phone');
  assert.deepEqual(p2Phone.primary.texts, ['tʰ', 'i', 'ŋ', 't', 'ə']);
  assert.deepEqual(p2Phone.alternatives[0].texts, ['tʰiŋ', 'tə']);
});

test('Stage 4 CRITICAL USER DECISION: neutral toned monosyllable defaults to 2-part onset-rime with phone alternative', () => {
  const planNoAudio = inferSmartSplit('tɕʰyən˥', null, { hasAudio: false });
  assert.equal(planNoAudio.contextHint, 'NEUTRAL');
  assertCandidateInvariants(planNoAudio.primary);

  // Primary: 2-part onset-rime
  assert.equal(planNoAudio.primary.granularity, 'onset-rime');
  assert.equal(planNoAudio.primary.strategyLabel, '按声韵');
  assert.deepEqual(planNoAudio.primary.texts, ['tɕʰ', 'yən˥']);
  assert.equal(planNoAudio.primary.menuLabel, '智能拆分：按声韵（2 段：tɕʰ · yən˥）');
  assert.equal(planNoAudio.primary.texts.join(''), 'tɕʰyən˥');
  // Acoustic classes for Phase 2 DSP: voiceless-obs -> vowel
  assert.deepEqual(planNoAudio.primary.acousticClasses, ['voiceless-obs', 'vowel']);
  assert.ok(planNoAudio.primary.durationWeights[1] > planNoAudio.primary.durationWeights[0]);

  // Alternative 1: 4-part phone with tone preserved on last segment
  const phoneAlt = planNoAudio.alternatives[0];
  assertCandidateInvariants(phoneAlt);
  assert.equal(phoneAlt.granularity, 'phone');
  assert.equal(phoneAlt.switchLabel, '改为音素 4 段');
  assert.deepEqual(phoneAlt.texts, ['tɕʰ', 'y', 'ə', 'n˥']);
  assert.equal(phoneAlt.texts.join(''), 'tɕʰyən˥');

  // Alternative 2 (when !hasAudio): 3-part onset-rime-tone
  const toneAlt = planNoAudio.alternatives[1];
  assertCandidateInvariants(toneAlt);
  assert.equal(toneAlt.granularity, 'tone-split');
  assert.deepEqual(toneAlt.texts, ['tɕʰ', 'yən', '˥']);
  assert.equal(toneAlt.texts.join(''), 'tɕʰyən˥');

  // When hasAudio is true, 3-part tone split is omitted
  const planWithAudio = inferSmartSplit('tɕʰyən˥', null, { hasAudio: true });
  assert.deepEqual(planWithAudio.primary.texts, ['tɕʰ', 'yən˥']);
  assert.equal(planWithAudio.alternatives.length, 1);
  assert.deepEqual(planWithAudio.alternatives[0].texts, ['tɕʰ', 'y', 'ə', 'n˥']);

  // Numeric tone complex monosyllable tiɑu51
  const tiau = inferSmartSplit('tiɑu51');
  assert.equal(tiau.primary.granularity, 'onset-rime');
  assert.deepEqual(tiau.primary.texts, ['t', 'iɑu51']);
  assert.deepEqual(tiau.alternatives[0].texts, ['t', 'i', 'ɑ', 'u51']);
  assert.equal(tiau.alternatives[0].texts.join(''), 'tiɑu51');
});

test('Stage 4 monosyllable respects PHONE, ONSET_RIME, and NEUTRAL untoned rules', () => {
  // NEUTRAL untoned tʰiŋ -> primary phone (3), alternative onset-rime (2)
  const neutralUntoned = inferSmartSplit('tʰiŋ');
  assert.equal(neutralUntoned.primary.granularity, 'phone');
  assert.deepEqual(neutralUntoned.primary.texts, ['tʰ', 'i', 'ŋ']);
  assert.equal(neutralUntoned.alternatives[0].granularity, 'onset-rime');
  assert.equal(neutralUntoned.alternatives[0].switchLabel, '改为声韵 2 段');
  assert.deepEqual(neutralUntoned.alternatives[0].texts, ['tʰ', 'iŋ']);

  // ONSET_RIME context overrides untoned tʰiŋ -> primary onset-rime (2)
  const orUntoned = inferSmartSplit('tʰiŋ', null, { tierName: '声韵' });
  assert.equal(orUntoned.primary.granularity, 'onset-rime');
  assert.deepEqual(orUntoned.primary.texts, ['tʰ', 'iŋ']);
  assert.deepEqual(orUntoned.alternatives[0].texts, ['tʰ', 'i', 'ŋ']);

  // PHONE context overrides toned tɕʰyən˥ -> primary phone (4)
  const phoneToned = inferSmartSplit('tɕʰyən˥', null, { tierName: 'phone' });
  assert.equal(phoneToned.primary.granularity, 'phone');
  assert.deepEqual(phoneToned.primary.texts, ['tɕʰ', 'y', 'ə', 'n˥']);
  assert.deepEqual(phoneToned.alternatives[0].texts, ['tɕʰ', 'yən˥']);

  // Simple CV monosyllables: unambiguous 2 segments
  assert.deepEqual(inferSmartSplit('ma214').primary.texts, ['m', 'a214']);
  assert.deepEqual(inferSmartSplit('t\u0361sʰaː').primary.texts, ['t\u0361sʰ', 'aː']);

  // N=1 single vowel with tone drills down
  const singleVowelTone = inferSmartSplit('a214');
  assert.equal(singleVowelTone.primary.granularity, 'tone-split');
  assert.deepEqual(singleVowelTone.primary.texts, ['a', '214']);
});

test('menuLabel preview rule: <= 4 segments AND preview <= 18 chars shows inline preview', () => {
  const shortPreview = inferSmartSplit('tɕʰyən˥');
  assert.equal(shortPreview.primary.menuLabel, '智能拆分：按声韵（2 段：tɕʰ · yən˥）');

  const longPreview = inferSmartSplit('Spring Summer Autumn Winter');
  assert.equal(longPreview.primary.texts.length, 4);
  assert.equal(longPreview.primary.menuLabel, '智能拆分：按空格（4 段）');

  const manySegs = inferSmartSplit('春眠不觉晓');
  assert.equal(manySegs.primary.texts.length, 5);
  assert.equal(manySegs.primary.menuLabel, '智能拆分：按单字（5 段）');
});

test('Edge cases: combining diacritics, sandhi multi-syllable IPA, aspirated stop vs affricate, Pinyin MOP, zero emoji', () => {
  // Combining dental + aspiration + nasalized long vowel
  assert.deepEqual(inferSmartSplit('t\u032Aʰa\u0303ː').primary.texts, ['t\u032Aʰ', 'a\u0303ː']);

  // Sandhi tone inside polysyllabic tone-anchored IPA
  assert.deepEqual(inferSmartSplit('tɕʰyən214/35miɛn51').primary.texts, ['tɕʰyən214/35', 'miɛn51']);

  // Aspirated tʰ followed by s must NOT falsely merge into affricate ts
  assert.deepEqual(inferSmartSplit('tʰs').primary.texts, ['tʰ', 's']);

  // Pinyin tie-breaker prefers consonant onset (fangan -> fan + gan; fang'an -> fang + an)
  assert.deepEqual(inferSmartSplit('fangan').primary.texts, ['fan', 'gan']);
  assert.deepEqual(inferSmartSplit("fang'an").primary.texts, ['fang', 'an']);

  // Zero emoji across generated labels and reasons
  const emojiRe = /\p{Extended_Pictographic}/u;
  const samples = [
    '春眠不觉晓，处处闻啼鸟。',
    'tɕʰyən˥',
    'tʰiŋ',
    'pʰaːkʷuː',
    'chunmian',
    'しゃしん',
    '한',
    '马35',
    'a | b | c'
  ];
  for (const s of samples) {
    const plan = inferSmartSplit(s);
    const all = [plan.primary, ...plan.alternatives].filter(Boolean);
    for (const c of all) {
      assert.equal(emojiRe.test(c.menuLabel), false, `emoji in menuLabel: ${c.menuLabel}`);
      assert.equal(emojiRe.test(c.switchLabel), false, `emoji in switchLabel: ${c.switchLabel}`);
      assert.equal(emojiRe.test(c.reason), false, `emoji in reason: ${c.reason}`);
    }
  }
});

test('classic rule upgrade: whitespace atomic IPA phones route to phone granularity & nucleus-attached Chao tones stay intact', () => {
  const wsPhones = inferSmartSplit('ʂ w o˥', null, { tierName: 'phoneme', hasAudio: true });
  assert.ok(wsPhones.primary);
  assert.equal(wsPhones.primary.granularity, 'phone');
  assert.deepEqual(wsPhones.primary.texts, ['ʂ', 'w', 'o˥']);

  const nasalTone = inferSmartSplit('ɕja˥˩ŋ', null, { tierName: 'onset_rime', hasAudio: true });
  assert.ok(nasalTone.primary);
  assert.equal(nasalTone.primary.granularity, 'onset-rime');
  assert.deepEqual(nasalTone.primary.texts, ['ɕ', 'ja˥˩ŋ']);

  const checked = inferSmartSplit('l aː p̚', null, { tierName: 'phone', hasAudio: true });
  assert.ok(checked.primary);
  assert.equal(checked.primary.durationWeights[2], 0.5);
});

// ---------------------------------------------------------------------------
// 7. Phonetic Upgrades: Nasalized Post-Modifiers, Nucleus-Tone Codas, Syllabic Fricatives,
//    Single-Digit 1-9 Tones, Korean Zero-Onset 'ㅇ', English Guard & Acoustic Clients
// ---------------------------------------------------------------------------

import { register } from 'node:module';
import { estimateSplitSegmentsAcousticProfile } from '../src/utils/smartSplit.ts';

test('tokenizeIpaAtoms keeps nasalized rhotic ɑ˞̃ & nasalized long aː̃ intact and splits syllabic fricatives dz̩ / ts̩', () => {
  // Single nasalized rhotic or nasalized long vowel is 1 atom (NOT torn into ['ɑ', '˞̃'])
  assert.equal(inferSmartSplit('ɑ\u02DE\u0303').primary, null);
  assert.equal(inferSmartSplit('a\u02D0\u0303').primary, null);

  assert.deepEqual(inferSmartSplit('tɑ\u02DE\u0303').primary.texts, ['t', 'ɑ\u02DE\u0303']);
  assert.deepEqual(inferSmartSplit('pa\u02D0\u0303').primary.texts, ['p', 'a\u02D0\u0303']);
  assert.deepEqual(inferSmartSplit('pa\u02D0\u0303tɑ\u02DE\u0303').primary.texts, [
    'pa\u02D0\u0303',
    'tɑ\u02DE\u0303'
  ]);

  // Stop + syllabic fricative (dz̩, ts̩, tʂ̩, dʐ̩) splits into stop onset + syllabic nucleus
  assert.deepEqual(inferSmartSplit('dz\u0329').primary.texts, ['d', 'z\u0329']);
  assert.deepEqual(inferSmartSplit('ts\u0329').primary.texts, ['t', 's\u0329']);
  assert.deepEqual(inferSmartSplit('tʂ\u0329').primary.texts, ['t', 'ʂ\u0329']);
  assert.deepEqual(inferSmartSplit('dʐ\u0329').primary.texts, ['d', 'ʐ\u0329']);
  assert.deepEqual(inferSmartSplit('dz\u030D').primary.texts, ['d', 'z\u030D']);
});

test('splitByToneAnchors attaches post-Chao-tone legal codas (n, ŋ, m, p̚, t̚, k̚, ʔ) to current syllable', () => {
  const xiangting = inferSmartSplit('ɕja˥˩ŋtʰi˥ŋ');
  assertCandidateInvariants(xiangting.primary);
  assert.deepEqual(xiangting.primary.texts, ['ɕja˥˩ŋ', 'tʰi˥ŋ']);

  const phoneAlt = xiangting.alternatives.find((a) => a.granularity === 'phone');
  assert.ok(phoneAlt);
  assert.deepEqual(phoneAlt.texts, ['ɕ', 'j', 'a˥˩', 'ŋ', 'tʰ', 'i˥', 'ŋ']);

  const orAlt = xiangting.alternatives.find((a) => a.granularity === 'onset-rime');
  assert.ok(orAlt);
  assert.deepEqual(orAlt.texts, ['ɕ', 'ja˥˩ŋ', 'tʰ', 'i˥ŋ']);

  // Checked stops p̚, t̚, k̚ and glottal stop ʔ after nucleus Chao tone
  assert.deepEqual(inferSmartSplit('ka˥p̚ta˥t̚ba˥k̚').primary.texts, ['ka˥p̚', 'ta˥t̚', 'ba˥k̚']);
  assert.deepEqual(inferSmartSplit('pa˥ʔma˥ŋ').primary.texts, ['pa˥ʔ', 'ma˥ŋ']);
});

test('supports Cantonese Jyutping / Min / Hakka / Kra-Dai single-digit tones 1-9 while preserving Mandarin pitch contours', () => {
  assert.deepEqual(inferSmartSplit('waa6gwong2dung1').primary.texts, ['waa6', 'gwong2', 'dung1']);
  assert.deepEqual(inferSmartSplit('jat7baat8').primary.texts, ['jat7', 'baat8']);
  assert.deepEqual(inferSmartSplit('sik9fan6').primary.texts, ['sik9', 'fan6']);
  assert.deepEqual(inferSmartSplit('粤6语5').primary.texts, ['粤6', '语5']);

  // Retains Mandarin multi-digit pitch contours
  assert.deepEqual(inferSmartSplit('ma55mi35mu214me51mo21').primary.texts, [
    'ma55',
    'mi35',
    'mu214',
    'me51',
    'mo21'
  ]);
});

test('Korean Hangul zero-onset initial ㅇ does not add consonant onset weight, while coda ㅇ ([ŋ]) does', () => {
  const zeroOnset = inferSmartSplit('안'); // ['ㅇ', 'ㅏ', 'ㄴ']
  const consOnset = inferSmartSplit('한'); // ['ㅎ', 'ㅏ', 'ㄴ']
  const codaNg = inferSmartSplit('강'); // ['ㄱ', 'ㅏ', 'ㅇ']
  assert.deepEqual(zeroOnset.primary.texts, ['ㅇ', 'ㅏ', 'ㄴ']);
  assert.deepEqual(consOnset.primary.texts, ['ㅎ', 'ㅏ', 'ㄴ']);
  assert.deepEqual(codaNg.primary.texts, ['ㄱ', 'ㅏ', 'ㅇ']);

  assert.ok(
    zeroOnset.primary.durationWeights[0] < consOnset.primary.durationWeights[0] * 0.3,
    `initial zero-onset ㅇ weight (${zeroOnset.primary.durationWeights[0]}) should be much smaller than consonant ㅎ (${consOnset.primary.durationWeights[0]})`
  );
  assert.ok(
    codaNg.primary.durationWeights[2] > zeroOnset.primary.durationWeights[0] * 3,
    'coda ㅇ ([ŋ]) must keep full nasal coda weight'
  );

  // Syllable-level Hangul weight: 아 < 하 and 안 < 한
  const sylPair = inferSmartSplit('아하');
  assert.ok(sylPair.primary.durationWeights[0] < sylPair.primary.durationWeights[1]);

  // Direct profile estimation on Jamo array also treats initial ㅇ before vowel as zero-onset
  const prof = estimateSplitSegmentsAcousticProfile(['ㅇ', 'ㅏ', 'ㅇ'], 'phone');
  assert.ok(prof.durationWeights[0] < prof.durationWeights[2]);
});

test('common English orthographic words (silent-e & everyday lexicon) are protected from false Pinyin/IPA splitting', () => {
  const englishWords = ['cake', 'apple', 'make', 'time', 'name', 'take', 'like', 'home', 'water', 'table'];
  for (const w of englishWords) {
    const plan = inferSmartSplit(w);
    assert.equal(plan.primary, null, `English word "${w}" should not be falsely split into ${JSON.stringify(plan.primary?.texts)}`);
  }

  // Explicit phonemic slashes still allow IPA segmentation
  assert.deepEqual(inferSmartSplit('/keɪk/').primary.texts, ['k', 'e', 'ɪ', 'k']);
});

test('acousticSplitClient & acousticSnapClient honor non-zero audioOffset, roundedSampleRate, cache precision & coverage bounds', async () => {
  const loaderSrc = `
    export async function resolve(specifier, context, nextResolve) {
      if (specifier.endsWith('/bridge/PlatformBridge') || specifier.endsWith('/bridge/PlatformBridge.ts')) {
        return { url: 'data:text/javascript,export function getPlatformBridge(){return globalThis.__TEST_BRIDGE__;}', shortCircuit: true };
      }
      if (specifier.endsWith('/store/useEditorStore') || specifier.endsWith('/store/useEditorStore.ts')) {
        return { url: 'data:text/javascript,export const useEditorStore={getState:()=>globalThis.__TEST_STORE_STATE__};', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }
  `;
  register('data:text/javascript,' + encodeURIComponent(loaderSrc), import.meta.url);

  const { alignSplitBoundariesAcoustically } = await import('../src/utils/acousticSplitClient.ts');
  const {
    getCachedAcousticSnapPeaks,
    invalidateAcousticSnapCache,
    prefetchAcousticSnapPeaks,
    snapBoundaryAcoustically
  } = await import('../src/utils/acousticSnapClient.ts');

  function makeFakeAudioBuffer(durationSec = 5.0, sampleRate = 44099.7) {
    const roundedSr = Math.round(sampleRate);
    const length = Math.round(durationSec * roundedSr);
    const channel = new Float32Array(length);
    for (let i = 0; i < length; i++) channel[i] = Math.sin(i * 0.05) * 0.2;
    return {
      sampleRate,
      length,
      duration: length / roundedSr,
      numberOfChannels: 1,
      getChannelData: () => channel
    };
  }

  // 1. acousticSplitClient: falls back to store audioOffset=10.0, uses roundedSampleRate=44100, and returns cuts in [10, 15]
  const buf5s = makeFakeAudioBuffer(5.0, 44099.7);
  let capturedSplitParams = null;
  globalThis.__TEST_STORE_STATE__ = { audioOffset: 10.0, acousticEngineMode: 'classic' };
  globalThis.__TEST_BRIDGE__ = {
    alignSplitBoundaries: async (_mono, params) => {
      capturedSplitParams = params;
      // Simulate Rust tg_core returning global cuts inside [xmin, xmax] = [10, 15]
      return {
        cuts: [11.5, 13.2],
        confidence: 0.88,
        fallbackToEqual: false,
        cutConfidences: [0.9, 0.86],
        candidatePeaks: [{ timeSec: 12.4, strength: 0.72 }]
      };
    }
  };

  const splitRes = await alignSplitBoundariesAcoustically({
    audioBuffer: buf5s,
    xmin: 10.0,
    xmax: 15.0,
    granularity: 'syllable',
    durationWeights: [1, 1, 1],
    acousticClasses: ['syllable', 'syllable', 'syllable']
    // req.audioOffset intentionally omitted -> must read store audioOffset = 10.0!
  });
  assert.ok(splitRes);
  assert.equal(capturedSplitParams.sampleRate, 44100);
  assert.equal(capturedSplitParams.samplesOriginSec, 10.0);
  assert.equal(capturedSplitParams.xmin, 10.0);
  assert.equal(capturedSplitParams.xmax, 15.0);
  assert.deepEqual(splitRes.cuts, [11.5, 13.2]);
  assert.ok(splitRes.cuts.every((c) => c > 10.0 && c < 15.0));

  // Non-finite audioOffset in store falls back safely to 0
  globalThis.__TEST_STORE_STATE__ = { audioOffset: Number.NaN, acousticEngineMode: 'classic' };
  const outOfAudio = await alignSplitBoundariesAcoustically({
    audioBuffer: buf5s,
    xmin: 10.0,
    xmax: 15.0,
    granularity: 'syllable',
    durationWeights: [1, 1],
    acousticClasses: ['syllable', 'syllable']
  });
  assert.equal(outOfAudio, null, 'when fallback audioOffset=0 and audio is [0, 5], [10, 15] is outside audio and returns null');

  // 2. acousticSnapClient: out-of-coverage guard, toFixed(4) inflight precision, ±1ms outer peak retention & cache reuse
  invalidateAcousticSnapCache();
  let extractCalls = 0;
  let snapBridgeCalls = 0;
  globalThis.__TEST_BRIDGE__ = {
    extractAcousticSnapPeaks: async (_mono, _sr, _origin, localMin, localMax) => {
      extractCalls++;
      await new Promise((r) => setTimeout(r, 5));
      // Deterministic physical waveform peaks in local audio time [0, 5]
      const physicalPeaks = [
        { timeSec: 1.0005, strength: 0.82, kind: 'phone' },
        { timeSec: 1.0015, strength: 0.84, kind: 'phone' },
        { timeSec: 2.0, strength: 0.91, kind: 'syllable' }
      ];
      return physicalPeaks.filter((pk) => pk.timeSec >= localMin && pk.timeSec <= localMax);
    },
    snapAcousticBoundary: async () => {
      snapBridgeCalls++;
      return { found: true, snappedTimeSec: 0.0, confidence: 0.99, kind: 'syllable' };
    }
  };

  // Pre-audio target (9.98s < audioOffset 10.0s) and post-audio target (15.02s > 15.0s) MUST NOT snap into audio!
  const preAudioSnap = await snapBoundaryAcoustically(buf5s, 10.0, 9.98, 0.045);
  assert.equal(preAudioSnap.found, false);
  assert.equal(preAudioSnap.snappedTimeSec, 9.98);
  const postAudioSnap = await snapBoundaryAcoustically(buf5s, 10.0, 15.02, 0.045);
  assert.equal(postAudioSnap.found, false);
  assert.equal(postAudioSnap.snappedTimeSec, 15.02);
  const nanOffsetSnap = await snapBoundaryAcoustically(buf5s, Number.NaN, 12.0, 0.045);
  assert.equal(nanOffsetSnap.found, false);
  assert.equal(snapBridgeCalls, 0);

  // Concurrent prefetch of windows differing by 1ms ([11.000, 13.000] vs [11.001, 13.001]) must NOT collide under toFixed(4)
  const [peaksA, peaksB] = await Promise.all([
    prefetchAcousticSnapPeaks(buf5s, 10.0, 11.0, 13.0),
    prefetchAcousticSnapPeaks(buf5s, 10.0, 11.001, 13.001)
  ]);
  assert.equal(extractCalls, 2);
  assert.deepEqual(peaksA.map((pk) => pk.timeSec), [11.0005, 11.0015, 12.0]);
  assert.deepEqual(peaksB.map((pk) => pk.timeSec), [11.0015, 12.0]);

  // Requesting a wider window [10.9992, 13.0] (0.8ms wider than cached [11.0, 13.0]) must NOT falsely hit [11.0, 13.0] cache
  assert.equal(getCachedAcousticSnapPeaks(buf5s, 10.0, 10.9992, 13.0), null);
  // Sub-window [11.5, 12.5] hits [11.0, 13.0] cache cleanly and filters peaks to [11.5, 12.5]
  const subCached = getCachedAcousticSnapPeaks(buf5s, 10.0, 11.5, 12.5);
  assert.ok(subCached);
  assert.deepEqual(subCached.map((p) => p.timeSec), [12.0]);

  // snapBoundaryAcoustically at 12.01s reuses peakCacheByBuffer without calling snapAcousticBoundary bridge!
  const cachedSnap = await snapBoundaryAcoustically(buf5s, 10.0, 12.01, 0.045);
  assert.equal(cachedSnap.found, true);
  assert.equal(cachedSnap.snappedTimeSec, 12.0);
  assert.equal(snapBridgeCalls, 0, 'reused peakCacheByBuffer without redundant bridge call');
});
