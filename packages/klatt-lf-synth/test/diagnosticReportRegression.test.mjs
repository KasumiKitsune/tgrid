import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SUPPORTED_VOICES,
  synthesize,
  compileMultilingualUtterance,
  compileMandarinUtterance,
  compileJapaneseUtterance,
  compileEnglishUtterance,
  parsePinyinSequence,
  parseJapaneseSequence,
  parseEnglishSequence,
} from '../dist/index.js';
import { installHanziResolver, resolveUtteranceInput } from '../dist/hanzi.js';

installHanziResolver();

function assertGaplessGroundTruth(gt, planDur, label) {
  assert.ok(gt.duration > 0.2, `${label}: positive duration`);
  assert.ok(Math.abs(gt.duration - planDur) < 1e-6, `${label}: duration matches plan`);
  assert.ok(gt.phones.length >= 2, `${label}: non-empty phones`);
  assert.ok(Math.abs(gt.phones[0].xmin) < 1e-6, `${label}: phones start at 0`);
  for (let i = 0; i < gt.phones.length; i++) {
    const p = gt.phones[i];
    assert.ok(p.xmax > p.xmin, `${label}: phone[${i}] positive span`);
    if (i > 0) {
      assert.ok(
        Math.abs(p.xmin - gt.phones[i - 1].xmax) < 1e-5,
        `${label}: phone[${i}] gapless (${p.xmin} vs ${gt.phones[i - 1].xmax})`
      );
    }
  }
  assert.ok(
    Math.abs(gt.phones[gt.phones.length - 1].xmax - planDur) < 1e-5,
    `${label}: phones end at duration`
  );

  assert.ok(gt.syllables.length >= 1, `${label}: non-empty syllables`);
  assert.ok(Math.abs(gt.syllables[0].xmin) < 1e-6, `${label}: syllables start at 0`);
  for (let i = 0; i < gt.syllables.length; i++) {
    const s = gt.syllables[i];
    assert.ok(s.xmax > s.xmin, `${label}: syllable[${i}] positive span`);
    if (i > 0) {
      assert.ok(
        Math.abs(s.xmin - gt.syllables[i - 1].xmax) < 1e-5,
        `${label}: syllable[${i}] gapless`
      );
    }
  }
  assert.ok(
    Math.abs(gt.syllables[gt.syllables.length - 1].xmax - planDur) < 1e-5,
    `${label}: syllables end at duration`
  );
}

function assertCleanAudio(pcm, label) {
  assert.ok(pcm.length > 2400, `${label}: non-trivial PCM`);
  let peak = 0;
  let sumSq = 0;
  let maxStep = 0;
  for (let i = 0; i < pcm.length; i++) {
    const x = pcm[i];
    assert.ok(Number.isFinite(x), `${label}: finite sample at ${i}`);
    const ax = Math.abs(x);
    if (ax > peak) peak = ax;
    sumSq += x * x;
    if (i > 0) {
      const d = Math.abs(x - pcm[i - 1]);
      if (d > maxStep) maxStep = d;
    }
  }
  const rms = Math.sqrt(sumSq / pcm.length);
  assert.ok(peak >= 0.15 && peak <= 0.999, `${label}: healthy peak=${peak.toFixed(3)}`);
  assert.ok(rms >= 0.015, `${label}: healthy rms=${rms.toFixed(4)}`);
  assert.ok(maxStep < 0.72, `${label}: click-free maxStep=${maxStep.toFixed(3)}`);
}

const BENCHMARK_PROBES = {
  CN1: '四是四，十是十，智者坚持去西直门吃七只脆柿子。',
  CN2: '春天里，穿绿裙子的姑娘站在安静的广场中央仰望星空。',
  CN3: '老李想买一点儿好酒，可他不去银行也不行，真让人着急！',
  JP1: 'さっき買った切手と雑誌を持って、おばあさんと一緒に散歩へ行きました。',
  JP2: '科学者が鏡と蟹を比べて、複雑な実験の資料を三つ作りました。',
  JP3: '雨が降る前に、橋の近くで甘い飴を食べませんか？',
  EN1: 'We were away a year ago, watching the yellow lilies glow in the warm rural valley.',
  EN2: "Thirty-three brave scientists strictly analyzed the sixth strange phenomenon's complex texts.",
  EN3: "It's truly amazing how photography and photographic memory can record every tiny detail without noisy distortion.",
  MIX1: '我今天用 C++ 写了一个超轻量的 TTS engine，日本語のテストも 100% pass しました！',
  MIX2: 'Please check the schedule, 明日の morning meeting はキャンセルになりました。',
};

describe('Diagnostic Sample Audit Regression Suite (CN1..3, JP1..3, EN1..3, MIX1..2)', () => {
  it('synthesizes all 11 diagnostic probes cleanly with gapless groundTruth and click-free audio', () => {
    for (const [id, text] of Object.entries(BENCHMARK_PROBES)) {
      const res = synthesize(text, { voice: 'female', sampleRate: 24000 });
      assertGaplessGroundTruth(res.groundTruth, res.plan.duration, id);
      assertCleanAudio(res.pcm, id);
    }
  });

  it('verifies Mandarin [DSP-01], [DSP-02], [CN-01..05], and 1.2 #4 polyphone/sandhi locks', () => {
    // CN1: Crisp affricate closures + transient bursts + 柿子 neutral tone
    const cn1 = compileMandarinUtterance(BENCHMARK_PROBES.CN1, { voice: 'female' });
    const burstEvents = cn1.plan.consonants.filter((c) => c.kind === 'burst');
    // 智(zh), 坚(j), 持(ch), 去(q), 直(zh), 吃(ch), 七(q), 只(zh), 脆(c) => >= 9 affricate bursts
    assert.ok(
      burstEvents.length >= 9,
      `Expected >= 9 dedicated affricate bursts in CN1, got ${burstEvents.length}`
    );
    assert.ok(
      cn1.plan.stopClosures.length >= 9,
      `Expected >= 9 silent affricate closures in CN1, got ${cn1.plan.stopClosures.length}`
    );
    const cn1Syls = cn1.tokens.filter((t) => t.kind === 'syllable');
    assert.equal(cn1Syls[cn1Syls.length - 1].tone, 5, '柿子 ends in neutral tone zi5');

    // CN2: 裙子/姑娘 neutral tones, full open [ɑ] on 娘 ([DSP-02]), pure single [i]+ng on 安静/星空 ([CN-03])
    const cn2 = compileMandarinUtterance(BENCHMARK_PROBES.CN2, { voice: 'female' });
    const cn2Syls = cn2.tokens.filter((t) => t.kind === 'syllable');
    const niangSylGT = cn2.groundTruth.syllables.find((s) => s.rawPinyin === 'niang5' || s.text === '娘');
    assert.ok(niangSylGT, 'Found niang5 syllable in CN2');
    const niangKnots = cn2.plan.knots.filter(
      (k) => k.t >= niangSylGT.xmin && k.t <= niangSylGT.xmax && (k.av ?? 0) > 0.25
    );
    const maxNiangF1 = Math.max(...niangKnots.map((k) => Number(k.f1 ?? 0)));
    assert.ok(
      maxNiangF1 > 680,
      `Expected open [ɑ] F1 > 680 Hz on 姑娘 niang5, got ${maxNiangF1.toFixed(1)} Hz`
    );
    const ingSyls = cn2.groundTruth.syllables.filter(
      (s) => s.rawPinyin === 'jing4' || s.rawPinyin === 'xing1'
    );
    assert.equal(ingSyls.length, 2, 'Found both jing4 and xing1 in CN2');
    for (const ingSy of ingSyls) {
      const innerVowels = cn2.groundTruth.phones.filter(
        (p) => p.xmin >= ingSy.xmin - 1e-4 && p.xmax <= ingSy.xmax + 1e-4 && p.role === 'vowel'
      );
      assert.ok(
        innerVowels.every((p) => p.text === 'i' && !p.text.includes('ə')),
        `Expected pure [i] vowel nucleus on ${ingSy.pinyin} ([CN-03]), got ${innerVowels.map((p) => p.text).join(',')}`
      );
    }
    assert.ok(cn2Syls.some((s) => (s.base === 'lv' || s.base === 'lü' || s.final === 'v') && s.tone === 4), 'Preserves ü in 绿');

    // CN3: 一点儿 erhua coalescence + yì sandhi ([CN-01]), 不/行/着 polyphones (1.2 #4), retroflex r ([CN-02]), pre-comma T3 ([CN-05])
    const cn3 = compileMandarinUtterance(BENCHMARK_PROBES.CN3, { voice: 'female' });
    const cn3Syls = cn3.tokens.filter((t) => t.kind === 'syllable');
    const yiTok = cn3Syls.find((s) => s.hanzi === '一');
    const dianrTok = cn3Syls.find((s) => s.hanzi === '点儿');
    assert.ok(yiTok && yiTok.surfaceTone === 4, '一点儿 triggers 一 -> yì (tone 4) sandhi');
    assert.ok(dianrTok && dianrTok.final === 'ianr' && dianrTok.marked === 'diǎnr', '一点儿 coalesces into single erhua syllable diǎnr');
    assert.ok(!cn3Syls.some((s) => s.hanzi === '儿'), 'No separate 儿 syllable emitted for 一点儿');

    const dianrGT = cn3.groundTruth.syllables.find((s) => s.text.includes('点儿') || s.pinyin.includes('dian'));
    assert.ok(dianrGT, 'Found dianr in CN3 groundTruth');
    const dianrKnots = cn3.plan.knots.filter(
      (k) => k.t >= dianrGT.xmin && k.t <= dianrGT.xmax && (k.av ?? 0) > 0.25
    );
    const minDianrF3 = Math.min(...dianrKnots.map((k) => Number(k.f3 ?? 9999)));
    assert.ok(
      minDianrF3 < 1950,
      `Expected rhotic F3 plunge < 1950 Hz on 点儿, got ${minDianrF3.toFixed(1)} Hz`
    );

    // 银行 (hang2) vs 不行 (xing2), 不去 (bu2) vs 也不行 (bu4), 着急 (zhao2)
    const buTokens = cn3Syls.filter((s) => s.hanzi === '不');
    assert.deepEqual(
      buTokens.map((b) => b.surfaceTone),
      [2, 4],
      '不去 -> bú qù (2) vs 也不行 -> bù xíng (4)'
    );
    assert.ok(cn3Syls.some((s) => s.pinyin === 'hang2'), '银行 -> hang2');
    assert.ok(cn3Syls.some((s) => s.pinyin === 'xing2'), '不行 -> xing2');
    assert.ok(cn3Syls.some((s) => s.pinyin === 'zhao2'), '着急 -> zhao2');

    // Pre-comma 好酒，: 好 -> surfaceTone 2 (35), 酒 stays low without false high T2 flip ([CN-05])
    const haoIdx = cn3Syls.findIndex((s) => s.hanzi === '好');
    assert.equal(cn3Syls[haoIdx].surfaceTone, 2, '好 before 酒 gets T3->T2 sandhi');
    const jiuGT = cn3.groundTruth.syllables.find((s) => s.text === '酒' || s.rawPinyin === 'jiu3');
    const jiuVoicedKnots = cn3.plan.knots.filter(
      (k) => k.t >= jiuGT.xmin && k.t <= jiuGT.xmax && (k.av ?? 0) > 0.2
    );
    const jiuEndF0 = Number(jiuVoicedKnots[jiuVoicedKnots.length - 1].f0);
    assert.ok(
      jiuEndF0 < cn3.meta.f0Ref * 0.98,
      `Pre-comma 酒 stays in low register (${jiuEndF0.toFixed(1)} Hz < ${(cn3.meta.f0Ref * 0.98).toFixed(1)} Hz)`
    );
  });

  it('verifies Japanese [JP-01..06], [DSP-01], and Tokyo devoicing locks', () => {
    const jp1 = compileJapaneseUtterance(BENCHMARK_PROBES.JP1, { voice: 'female' });
    const jp2 = compileJapaneseUtterance(BENCHMARK_PROBES.JP2, { voice: 'female' });
    const jp3 = compileJapaneseUtterance(BENCHMARK_PROBES.JP3, { voice: 'female' });
    assertGaplessGroundTruth(jp1.groundTruth, jp1.plan.duration, 'JP1-direct');
    assertGaplessGroundTruth(jp2.groundTruth, jp2.plan.duration, 'JP2-direct');
    assertGaplessGroundTruth(jp3.groundTruth, jp3.plan.duration, 'JP3-direct');

    // [JP-02]: 鏡 (かがみ) intervocalic g is pure oral voiced velar stop (wNas === 0), distinct from 蟹 (かに)
    const kagami = compileJapaneseUtterance('鏡', { voice: 'female' });
    const gaSyl = kagami.groundTruth.syllables.find((s) => s.text === 'が' || s.pinyin === 'ga');
    assert.ok(gaSyl, 'Found が in 鏡');
    const gaKnots = kagami.plan.knots.filter((k) => k.t >= gaSyl.xmin && k.t <= gaSyl.xmax);
    assert.ok(
      gaKnots.every((k) => Number(k.wNas ?? 0) === 0),
      'Intervocalic が in 鏡 has zero nasalization (oral [ɡ], never [ŋ])'
    );
    assert.ok(kagami.plan.stopClosures.length >= 1, '鏡 が has oral stop closure');

    // [JP-03]: 資料 (しりょう) ryō has crisp ~25 ms low-av tap trough before palatal glide
    const shiryou = compileJapaneseUtterance('資料', { voice: 'female' });
    const ryoSyl = shiryou.groundTruth.syllables.find((s) => s.text.includes('りょ'));
    assert.ok(ryoSyl, 'Found りょ in 資料');
    const ryoTapKnots = shiryou.plan.knots.filter(
      (k) => k.t >= ryoSyl.xmin + 0.004 && k.t <= ryoSyl.xmin + 0.032
    );
    const minTapAv = Math.min(...ryoTapKnots.map((k) => Number(k.av ?? 1)));
    assert.ok(minTapAv <= 0.15, `Expected crisp tap trough av <= 0.15 on りょ, got ${minTapAv}`);

    // [JP-04]: 複雑な (ふくざつな) devoiced ふ has strong audible bilabial frication
    const fukuzatsu = compileJapaneseUtterance('複雑な', { voice: 'female' });
    const fuCons = fukuzatsu.plan.consonants[0];
    assert.ok(
      Number(fuCons.ampRel) > 0.095,
      `Expected boosted devoiced [ɸ] ampRel > 0.095 on 複雑な, got ${fuCons.ampRel}`
    );

    // [JP-05] & [JP-06]: 雨が ([1] H-L-L, short initial あ < 108 ms) vs 飴を ([0] L-H-H)
    const amega = compileJapaneseUtterance('雨が', { voice: 'female' });
    const amewo = compileJapaneseUtterance('飴を', { voice: 'female' });
    const aPhone = amega.groundTruth.phones.find((p) => p.role === 'vowel');
    assert.ok(
      aPhone.xmax - aPhone.xmin < 0.108,
      `Phrase-initial single-mora あ in 雨が is crisp (< 108 ms), got ${((aPhone.xmax - aPhone.xmin) * 1000).toFixed(1)} ms`
    );

    const meanSylF0 = (comp, sylIdx) => {
      const activeSyls = comp.groundTruth.syllables.filter((s) => Boolean(s.text));
      const sy = activeSyls[sylIdx];
      const ks = comp.plan.knots.filter(
        (k) => k.t >= sy.xmin && k.t <= sy.xmax && Number(k.av ?? 0) > 0.25
      );
      return ks.reduce((acc, k) => acc + Number(k.f0), 0) / ks.length;
    };
    assert.ok(
      meanSylF0(amega, 0) > meanSylF0(amega, 1) + 12,
      '雨が [1] drops sharply from あ (H) to め (L)'
    );
    assert.ok(
      meanSylF0(amewo, 1) > meanSylF0(amewo, 0) + 10,
      '飴を [0] rises from あ (L) to め (H)'
    );
  });

  it('verifies English [EN-01..03], [TN-01], [DSP-02], and 1.2 #3 cluster/stress-shift locks', () => {
    const wordArpa = (sentence, targetWord) =>
      parseEnglishSequence(sentence)
        .filter((t) => t.kind === 'syllable' && t.word?.toLowerCase() === targetWord.toLowerCase())
        .map((t) => t.arpabet)
        .join(' ');

    // [EN-01] EN1 lexical & G2P accuracy
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'away'), 'AX0 W EY1');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'ago'), 'AX0 G OW1');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'yellow'), 'Y EH1 L OW0');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'lilies'), 'L IH1 L IY0 Z');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'glow'), 'G L OW1');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'warm'), 'W AO1 R M');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'rural'), 'R UH1 R AX0 L');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN1, 'valley'), 'V AE1 L IY0');

    // [DSP-02] "We were" preserves high-F2 [iː] plateau; "rural" separates /ɹ/ and /ɫ/
    const en1Comp = compileEnglishUtterance(BENCHMARK_PROBES.EN1, { voice: 'female' });
    const activeEn1Syls = en1Comp.groundTruth.syllables.filter((s) => Boolean(s.text));
    const weSyl = activeEn1Syls[0];
    const weVowelKnots = en1Comp.plan.knots.filter(
      (k) => k.t >= weSyl.xmin && k.t <= weSyl.xmax && Number(k.av ?? 0) > 0.35
    );
    const maxWeF2 = Math.max(...weVowelKnots.map((k) => Number(k.f2 ?? 0)));
    assert.ok(
      maxWeF2 > 2500,
      `Expected high cardinal [i] F2 > 2500 Hz on "We" in "We were", got ${maxWeF2.toFixed(1)} Hz`
    );
    const ralSyl = activeEn1Syls.find((s) => s.arpabet === 'R AX0 L');
    assert.ok(ralSyl, 'Found -ral syllable of rural');
    const ralKnots = en1Comp.plan.knots.filter(
      (k) => k.t >= ralSyl.xmin && k.t <= ralSyl.xmax && Number(k.av ?? 0) > 0.30
    );
    const maxRalF3 = Math.max(...ralKnots.map((k) => Number(k.f3 ?? 0)));
    assert.ok(
      maxRalF3 > 2400,
      `Expected non-rhotic schwa separation F3 > 2400 Hz in rural, got ${maxRalF3.toFixed(1)} Hz`
    );

    // [EN-01], [EN-02], [TN-01] EN2: Thirty-three hyphen split + diffuse non-sibilant /θ/
    const en2Toks = parseEnglishSequence(BENCHMARK_PROBES.EN2).filter((t) => t.kind === 'syllable');
    assert.equal(en2Toks[0].word.toLowerCase(), 'thirty');
    assert.equal(en2Toks[2].word.toLowerCase(), 'three');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN2, 'brave'), 'B R EY1 V');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN2, 'scientists'), 'S AY1 AX0 N T IH0 S T S');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN2, 'analyzed'), 'AE1 N AX0 L AY2 Z D');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN2, 'strange'), 'S T R EY1 N JH');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN2, "phenomenon's"), 'F AX0 N AA1 M IH0 N AA2 N Z');

    const en2Comp = compileEnglishUtterance(BENCHMARK_PROBES.EN2, { voice: 'female' });
    const firstThCons = en2Comp.plan.consonants[0];
    assert.equal(
      firstThCons.useJetModel,
      false,
      'Thirty-three /θ/ uses diffuse non-sibilant slit model (never sibilant jet)'
    );

    // [EN-01] & [EN-03] EN3: verb heteronym "can record", G2P accuracy, and long-clause prosodic chunking
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'truly'), 'T R UW1 L IY0');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'amazing'), 'AX0 M EY1 Z IH0 NG');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'photography'), 'F AX0 T AA1 G R AX0 F IY0');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'photographic'), 'F OW2 DX AX0 G R AE1 F IH0 K');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'record'), 'R IH0 K AO1 R D');
    assert.equal(wordArpa('Play the record now.', 'record'), 'R EH1 K AXR0 D');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'tiny'), 'T AY1 N IY0');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'detail'), 'D IH0 T EY1 L');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'noisy'), 'N OY1 Z IY0');
    assert.equal(wordArpa(BENCHMARK_PROBES.EN3, 'distortion'), 'D IH0 S T AO1 R SH AX0 N');

    const en3AllToks = parseEnglishSequence(BENCHMARK_PROBES.EN3);
    const en3InternalPauses = en3AllToks.filter((t) => t.kind === 'pause');
    assert.ok(
      en3InternalPauses.length >= 2,
      `Expected >= 2 prosodic chunk pauses in 16-word unpunctuated EN3, got ${en3InternalPauses.length}`
    );
  });

  it('verifies native inline code-switching on MIX1 & MIX2 across all 6 vocal-tract profiles', () => {
    for (const voice of SUPPORTED_VOICES) {
      const mix1 = synthesize(BENCHMARK_PROBES.MIX1, { voice, sampleRate: 24000 });
      const mix2 = synthesize(BENCHMARK_PROBES.MIX2, { voice, sampleRate: 24000 });
      assertGaplessGroundTruth(mix1.groundTruth, mix1.plan.duration, `MIX1-${voice}`);
      assertGaplessGroundTruth(mix2.groundTruth, mix2.plan.duration, `MIX2-${voice}`);
      assertCleanAudio(mix1.pcm, `MIX1-${voice}`);
      assertCleanAudio(mix2.pcm, `MIX2-${voice}`);

      // MIX1 checks: C++ -> S IY1 + plus + plus, TTS -> T IY1 T IY1 EH1 S, 100% -> ひゃくパーセント, しました devoicing
      const mix1Texts = mix1.groundTruth.syllables.map((s) => s.text).filter(Boolean);
      assert.ok(
        mix1Texts.some((t) => t === 'C') && mix1Texts.filter((t) => t === 'plus').length === 2,
        'MIX1 expands C++ to C plus plus'
      );
      assert.ok(
        mix1.tokens.some((t) => t.arpabet === 'EH1 N' && t.word === 'engine'),
        'MIX1 routes engine to English'
      );
      assert.ok(
        mix1Texts.includes('ひゃ') && mix1Texts.includes('パー'),
        'MIX1 expands 100% after Japanese to ひゃくパーセント'
      );
      const shimashitaDevoiced = mix1.groundTruth.phones.some((p) => p.role === 'devoiced_vowel');
      assert.ok(shimashitaDevoiced, 'MIX1 preserves Tokyo high-vowel devoicing on しました');

      // MIX2 checks: comma pause >= 180 ms before 明日の, morning meeting tap, post-English は -> わ
      const mix2Syls = mix2.groundTruth.syllables;
      const ashitaIdx = mix2Syls.findIndex((s) => s.text === 'あ');
      assert.ok(ashitaIdx > 0, 'MIX2 contains 明日の -> あしたの');
      const commaPause = mix2Syls[ashitaIdx - 1];
      assert.equal(commaPause.text, '', 'Comma before 明日の creates clean silence syllable');
      assert.ok(
        commaPause.xmax - commaPause.xmin >= 0.16,
        `Expected audible comma pause >= 160 ms in MIX2, got ${((commaPause.xmax - commaPause.xmin) * 1000).toFixed(1)} ms`
      );
      assert.ok(
        mix2Syls.some((s) => s.text === 'わ'),
        'MIX2 converts Japanese topic particle は after English "morning meeting" to わ (wa)'
      );
      assert.ok(
        !mix2Syls.some((s) => s.text === 'は'),
        'MIX2 never pronounces topic particle は as literal ha'
      );
    }
  });

  it('enforces sharp ch vs sh acoustic separation across all 6 voices (instant burst + open aspiration vs gradual sibilant)', () => {
    const sr = 24000;
    for (const voice of SUPPORTED_VOICES) {
      const chRes = synthesize('春天穿超长衬衫吃炒菜', { voice, sampleRate: sr });
      const shRes = synthesize('顺水拴双绳晒湿沙', { voice, sampleRate: sr });
      const chCons = chRes.groundTruth.phones.find((p) => p.role === 'aspiration');
      const shCons = shRes.groundTruth.phones.find((p) => p.role === 'fricative');
      assert.ok(chCons && shCons, `Found ch and sh initial segments for ${voice}`);

      // Measure RMS in first 14 ms after release vs last 28 ms before vowel onset:
      // - ch ([tʂʰ]) explodes immediately (high early RMS from burst + short sibilant) and drops into open vowel-cavity aspiration;
      // - sh ([ʂ]) rises gradually (low first-14ms RMS) and sustains high sibilant energy right up to vowel onset!
      const rmsSlice = (pcm, t0, t1) => {
        const i0 = Math.max(0, Math.floor(t0 * sr));
        const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
        let s = 0;
        for (let i = i0; i < i1; i++) s += pcm[i] * pcm[i];
        return Math.sqrt(s / Math.max(1, i1 - i0));
      };
      const chHeadRms = rmsSlice(chRes.pcm, chCons.xmin, chCons.xmin + 0.014);
      const chTailRms = rmsSlice(chRes.pcm, chCons.xmax - 0.028, chCons.xmax - 0.004);
      const shHeadRms = rmsSlice(shRes.pcm, shCons.xmin, shCons.xmin + 0.014);
      const shMidRms = rmsSlice(shRes.pcm, shCons.xmin + 0.042, shCons.xmax - 0.010);

      assert.ok(
        chHeadRms > chTailRms * 1.35,
        `${voice} ch must have crisp front-loaded burst+release > open aspiration tail (${chHeadRms.toFixed(4)} vs ${chTailRms.toFixed(4)})`
      );
      assert.ok(
        shMidRms > shHeadRms * 1.65,
        `${voice} sh must have gradual fricative crescendo (${shMidRms.toFixed(4)} vs ${shHeadRms.toFixed(4)})`
      );
    }
  });
});
