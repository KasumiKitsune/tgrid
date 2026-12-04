import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { synthesize, synthesizeFromPlan } from 'klatt-lf-synth';
import {
  MANDARIN_NEUTRAL_TONE_WORDS,
  applyToneSandhi,
  clearHanziResolver,
  compileMandarinUtterance,
  evalToneContour,
  parsePinyinSequence,
} from 'klatt-lf-synth/frontends/mandarin';
import { installHanziResolver, resolveUtteranceInput } from 'klatt-lf-synth/hanzi';

/**
 * Compute voiced F0 trajectory in semitones relative to `f0Ref` for a ground-truth syllable.
 * @param {import('klatt-lf-synth/dsp').SynthesisKnot[]} knots
 * @param {{ xmin: number, xmax: number }} syl
 * @param {number} f0Ref
 */
function syllableKnotSemitones(knots, syl, f0Ref) {
  const voiced = knots.filter(
    (k) => k.t >= syl.xmin + 0.014 && k.t <= syl.xmax - 0.005 && (k.av ?? 0) > 0.12
  );
  return voiced.map((k) => 12 * Math.log2((k.f0 ?? f0Ref) / f0Ref));
}

/**
 * Compute mean positive F0 (Hz) from synthesized DSP curves within `[t0, t1]`.
 * @param {import('klatt-lf-synth/dsp').SynthesisCurves} curves
 * @param {number} t0
 * @param {number} t1
 */
function meanPositiveF0(curves, t0, t1) {
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < curves.times.length; i++) {
    const t = curves.times[i];
    if (t >= t0 && t <= t1 && curves.f0[i] > 0) {
      sum += curves.f0[i];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

describe('Mandarin Prosody Naturalness — Half-T4 Sandhi, PENTA Carryover, Pure Modal Voice & Intonation', () => {
  it('models T4 + T4 -> 53 + 51 half-fall sandhi and gentler phrase-medial T4 slopes', () => {
    installHanziResolver();

    // Isolated citation T4 reference (`mà`)
    const citMa4 = compileMandarinUtterance('ma4', { voice: 'female' });
    const citSyl = citMa4.groundTruth.syllables.find((s) => s.tone === 4);
    assert.ok(citSyl);
    const citSts = syllableKnotSemitones(citMa4.plan.knots, citSyl, citMa4.meta.f0Ref);
    const citSpan = Math.max(...citSts) - Math.min(...citSts);
    assert.ok(citSpan >= 5.5, `Expected full citation T4 span >= 5.5 st, got ${citSpan.toFixed(2)} st`);

    // Disyllabic T4 + T4 words (`世界`, `散步`, `现在`, `厉害`)
    for (const word of ['世界', '散步', '现在', '厉害', 'shi4 jie4', 'san4 bu4', 'xian4 zai4']) {
      const comp = compileMandarinUtterance(word, { voice: 'female' });
      const syls = comp.groundTruth.syllables.filter((s) => s.tone > 0);
      assert.equal(syls.length, 2, `${word}: expected 2 syllables`);
      assert.deepEqual(
        syls.map((s) => s.surfaceTone),
        [4, 4],
        `${word}: canonical surfaceTone in groundTruth must remain [4, 4]`
      );

      const st1 = syllableKnotSemitones(comp.plan.knots, syls[0], comp.meta.f0Ref);
      const st2 = syllableKnotSemitones(comp.plan.knots, syls[1], comp.meta.f0Ref);
      const span1 = Math.max(...st1) - Math.min(...st1);
      const span2 = Math.max(...st2) - Math.min(...st2);
      const end1 = st1[st1.length - 1];
      const end2 = st2[st2.length - 1];

      // Pre-T4 stops at mid pitch (5 -> 3) rather than slamming into low bottom
      assert.ok(
        end1 > -0.4 && end1 < 1.2,
        `${word}: first T4 should half-fall to mid register [-0.4, +1.2] st, got ${end1.toFixed(2)} st`
      );
      assert.ok(
        end2 < -2.2,
        `${word}: second T4 should complete full fall < -2.2 st, got ${end2.toFixed(2)} st`
      );
      const reductionFrac = 1 - span1 / citSpan;
      assert.ok(
        reductionFrac >= 0.34 && reductionFrac <= 0.54,
        `${word}: first T4 drop should narrow by ~34%–54% vs citation T4, got ${(reductionFrac * 100).toFixed(1)}%`
      );
      assert.ok(
        span2 > span1 * 1.45,
        `${word}: culminating T4 span (${span2.toFixed(2)} st) must exceed half-T4 (${span1.toFixed(2)} st) by >45%`
      );
    }

    // Connected sentence with T4 + T4 + clitic (`我们一起去公园散步吧`) and medial T4s (`这个问题`)
    const park = compileMandarinUtterance('我们一起去公园散步吧。', { voice: 'female' });
    const parkSyls = park.groundTruth.syllables.filter((s) => s.text.length > 0);
    const sanSyl = parkSyls.find((s) => s.text === '散');
    const buSyl = parkSyls.find((s) => s.text === '步');
    assert.ok(sanSyl && buSyl);
    const sanSpan =
      Math.max(...syllableKnotSemitones(park.plan.knots, sanSyl, park.meta.f0Ref)) -
      Math.min(...syllableKnotSemitones(park.plan.knots, sanSyl, park.meta.f0Ref));
    const buSpan =
      Math.max(...syllableKnotSemitones(park.plan.knots, buSyl, park.meta.f0Ref)) -
      Math.min(...syllableKnotSemitones(park.plan.knots, buSyl, park.meta.f0Ref));
    assert.ok(
      buSpan > sanSpan * 1.6,
      `散步吧: nuclear 步 (${buSpan.toFixed(2)} st) must fall decisively further than half-fall 散 (${sanSpan.toFixed(2)} st)`
    );

    const zhege = compileMandarinUtterance('这个问题其实很容易解决。', { voice: 'female' });
    const zgSyls = zhege.groundTruth.syllables.filter((s) => s.text.length > 0);
    for (const ch of ['这', '问']) {
      const sy = zgSyls.find((s) => s.text === ch);
      assert.ok(sy, `expected ${ch} in 这个问题`);
      const sts = syllableKnotSemitones(zhege.plan.knots, sy, zhege.meta.f0Ref);
      const sp = Math.max(...sts) - Math.min(...sts);
      assert.ok(
        sp < citSpan * 0.62,
        `Phrase-medial "${ch}" span (${sp.toFixed(2)} st) must be noticeably gentler than isolated T4 (${citSpan.toFixed(2)} st)`
      );
    }
  });

  it('implements Xu Yi PENTA cross-syllable pitch carryover (30%–38%) while preserving 100% minimal-pair drill clarity', () => {
    installHanziResolver();

    // 1. Seamless cross-syllable onset carryover on T4+T2 ("问题") and T2+T4 ("不错", "容易")
    const arcPairs = [
      { text: '问题', firstTone: 4, secondTone: 2 },
      { text: '真不错', idxA: 1, idxB: 2, firstTone: 2, secondTone: 4 },
      { text: '很容易', idxA: 1, idxB: 2, firstTone: 2, secondTone: 4 },
    ];

    for (const tc of arcPairs) {
      const toks = parsePinyinSequence(tc.text);
      applyToneSandhi(toks, true, true);
      const sylToks = toks.filter((t) => t.kind === 'syllable');
      const iA = tc.idxA ?? 0;
      const iB = tc.idxB ?? 1;
      const tokA = sylToks[iA];
      const tokB = sylToks[iB];
      assert.equal(tokA.surfaceTone, tc.firstTone);
      assert.equal(tokB.surfaceTone, tc.secondTone);

      const endA = evalToneContour(
        tokA.surfaceTone ?? 1,
        1.0,
        1,
        tokA.phrasePos ?? 0,
        tokA.downstepLevel ?? 0,
        Boolean(tokA.isPhraseFinal),
        null,
        tokA.phraseLen ?? 2
      ).st;
      const startB = evalToneContour(
        tokB.surfaceTone ?? 1,
        0.0,
        tokA.surfaceTone ?? 1,
        tokB.phrasePos ?? 1,
        tokB.downstepLevel ?? 0,
        Boolean(tokB.isPhraseFinal),
        endA,
        tokB.phraseLen ?? 2
      ).st;
      const midCarryB = evalToneContour(
        tokB.surfaceTone ?? 1,
        0.18,
        tokA.surfaceTone ?? 1,
        tokB.phrasePos ?? 1,
        tokB.downstepLevel ?? 0,
        Boolean(tokB.isPhraseFinal),
        endA,
        tokB.phraseLen ?? 2
      ).st;
      const uncarriedStartB = evalToneContour(
        tokB.surfaceTone ?? 1,
        0.0,
        tokA.surfaceTone ?? 1,
        tokB.phrasePos ?? 1,
        tokB.downstepLevel ?? 0,
        Boolean(tokB.isPhraseFinal),
        null,
        tokB.phraseLen ?? 2
      ).st;

      const stepJump = Math.abs(startB - endA);
      assert.ok(
        stepJump < 0.75,
        `${tc.text}: PENTA onset carryover must prevent abrupt pitch reset (< 0.75 st), got ${stepJump.toFixed(2)} st`
      );
      // At u=0.18 (within first 30%-38% carryover zone), contour still reflects carryover inertia
      assert.ok(
        Math.abs(midCarryB - uncarriedStartB) > 0.05 || Math.abs(endA - uncarriedStartB) < 0.6,
        `${tc.text}: expected smooth gradual PENTA target approximation over first 30%-38%`
      );
    }

    // 2. Connected-phrase medial span compression (~22%-30%) vs 100% full citation drills
    const unscaledT2Rise =
      evalToneContour(2, 1.0, 1, 0.5, 0, false, null, 1).st -
      evalToneContour(2, 0.2, 1, 0.5, 0, false, null, 1).st;
    const connectedMedialT2Rise =
      evalToneContour(2, 1.0, 1, 0.5, 0, false, null, 5).st -
      evalToneContour(2, 0.2, 1, 0.5, 0, false, null, 5).st;
    const compression = 1 - connectedMedialT2Rise / unscaledT2Rise;
    assert.ok(
      compression >= 0.22 && compression <= 0.30,
      `Expected connected medial tonal span compression in 22%–30%, got ${(compression * 100).toFixed(1)}%`
    );

    // Minimal pairs (`ba1 / pa1`, `ma1 / ma2 / ma3 / ma4`, and unslashed `ma1 ma2 ma3 ma4`) keep full citation span
    const drillSlash = compileMandarinUtterance('ma1 / ma2 / ma3 / ma4', { voice: 'female' });
    const drillSpace = compileMandarinUtterance('ma1 ma2 ma3 ma4', { voice: 'female' });
    const slashMa4 = drillSlash.groundTruth.syllables.filter((s) => s.tone > 0)[3];
    const spaceMa4 = drillSpace.groundTruth.syllables.filter((s) => s.tone > 0)[3];
    const slashMa4Span =
      Math.max(...syllableKnotSemitones(drillSlash.plan.knots, slashMa4, drillSlash.meta.f0Ref)) -
      Math.min(...syllableKnotSemitones(drillSlash.plan.knots, slashMa4, drillSlash.meta.f0Ref));
    const spaceMa4Span =
      Math.max(...syllableKnotSemitones(drillSpace.plan.knots, spaceMa4, drillSpace.meta.f0Ref)) -
      Math.min(...syllableKnotSemitones(drillSpace.plan.knots, spaceMa4, drillSpace.meta.f0Ref));
    assert.ok(slashMa4Span >= 5.5, `Slashed 4-tone drill ma4 should keep full span >= 5.5 st, got ${slashMa4Span.toFixed(2)}`);
    assert.ok(spaceMa4Span >= 4.8, `Unslashed 4-tone drill ma4 should keep vivid teaching span >= 4.8 st, got ${spaceMa4Span.toFixed(2)}`);
  });

  it('enforces pure modal phonation: zero creak in connected speech, isolated T3 creak < 0.025, and |rdMod| <= 0.04', () => {
    installHanziResolver();
    const paragraph =
      '你好世界。今天天气真不错，我们一起去公园散步吧。银行行长说，这个问题其实很容易解决。你准备好了吗？';

    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const syn = synthesize(paragraph, { voice, sampleRate: 24000 });
      assert.ok(syn.pcm.length > 24000 * 8);
      for (const knot of syn.plan.knots) {
        assert.equal(
          knot.creak ?? 0,
          0,
          `${voice}: connected speech must maintain zero creak at t=${knot.t.toFixed(3)}s, got ${knot.creak}`
        );
      }
    }

    // Isolated single-syllable citation T3 (`mǎ`) retains only subtle < 0.025 physiological valley cue
    const isoMa3 = compileMandarinUtterance('ma3', { voice: 'female' });
    const maxIsoCreak = Math.max(...isoMa3.plan.knots.map((k) => k.creak ?? 0));
    assert.ok(
      maxIsoCreak > 0 && maxIsoCreak < 0.025,
      `Isolated T3 valley creak must stay in (0, 0.025), got ${maxIsoCreak}`
    );

    // Exhaustive rdMod bound check across all surface tones & u in [0, 1]
    for (const tone of [1, 2, 3, 30, 4, 40, 5]) {
      for (let step = 0; step <= 20; step++) {
        const u = step / 20;
        const sample = evalToneContour(tone, u, 1, 0.5, 0, false, null, 4);
        assert.ok(
          Math.abs(sample.rdMod) <= 0.04 + 1e-9,
          `Tone ${tone} at u=${u}: |rdMod| must be <= 0.04, got ${sample.rdMod}`
        );
      }
    }
  });

  it('distinguishes 4-tier punctuation pauses, lifts interrogative phrase endings (吗/呢？/?), and softens function words', () => {
    installHanziResolver();

    // 1. 4-tier punctuation pause hierarchy: 顿号 (~0.16s) < 逗号/斜杠 (~0.24s) < 分号 (~0.28s) < 句号/问号/感叹号 (~0.34s)
    const punctSample = '苹果、香蕉，橘子 / 葡萄；西瓜。你吃吗？好的！去吧';
    const toks = parsePinyinSequence(punctSample);
    const pauses = toks.filter((t) => t.kind === 'pause').map((t) => t.durationSec ?? 0);
    assert.equal(pauses.length, 7);
    const [dunhao, comma, slash, semi, period, question, exclam] = pauses;

    assert.ok(dunhao >= 0.14 && dunhao <= 0.18, `Expected 顿号 ~0.16s, got ${dunhao}`);
    assert.ok(comma >= 0.22 && comma <= 0.26, `Expected 逗号 ~0.24s, got ${comma}`);
    assert.ok(slash >= 0.22 && slash <= 0.26, `Expected 斜杠 ~0.24s, got ${slash}`);
    assert.ok(semi >= 0.26 && semi <= 0.30, `Expected 分号 ~0.28s, got ${semi}`);
    assert.ok(period >= 0.32 && period <= 0.36, `Expected 句号 ~0.34s, got ${period}`);
    assert.ok(question >= 0.32 && question <= 0.36, `Expected 问号 ~0.34s, got ${question}`);
    assert.ok(exclam >= 0.32 && exclam <= 0.36, `Expected 感叹号 ~0.34s, got ${exclam}`);
    assert.ok(dunhao < comma && comma < semi && semi < period, 'Pause hierarchy must strictly ascend');

    // 2. Interrogative intonation lift (`你准备好了吗？`, `你觉得呢？`, `今天去不去？`) vs declarative
    const qMa = compileMandarinUtterance('你准备好了吗？', { voice: 'female' });
    const sLe = compileMandarinUtterance('你准备好了。', { voice: 'female' });
    const qMaOut = synthesizeFromPlan(qMa.plan, { sampleRate: 24000 });
    const sLeOut = synthesizeFromPlan(sLe.plan, { sampleRate: 24000 });
    const qMaLastSyl = qMa.groundTruth.syllables.filter((s) => s.text.length > 0).at(-1);
    const sLeLastSyl = sLe.groundTruth.syllables.filter((s) => s.text.length > 0).at(-1);
    assert.ok(qMaLastSyl && sLeLastSyl);

    const qMaF0 = meanPositiveF0(qMaOut.curves, qMaLastSyl.xmin + 0.015, qMaLastSyl.xmax - 0.02);
    const sLeF0 = meanPositiveF0(sLeOut.curves, sLeLastSyl.xmin + 0.015, sLeLastSyl.xmax - 0.02);
    const maLiftSt = 12 * Math.log2(qMaF0 / sLeF0);
    assert.ok(
      maLiftSt >= 2.2,
      `Expected "你准备好了吗？" final particle F0 >= 2.2 st above declarative "你准备好了。", got +${maLiftSt.toFixed(2)} st`
    );

    // Pre-resolved UtteranceResolution (`resolveUtteranceInput`) also preserves trailing `？` question lift
    const resolvedNe = resolveUtteranceInput('你觉得呢？');
    const qNe = compileMandarinUtterance(resolvedNe, { voice: 'female' });
    const qNeOut = synthesizeFromPlan(qNe.plan, { sampleRate: 24000 });
    const qNeLastSyl = qNe.groundTruth.syllables.filter((s) => s.text.length > 0).at(-1);
    const sBa = compileMandarinUtterance('我们一起去公园散步吧。', { voice: 'female' });
    const sBaOut = synthesizeFromPlan(sBa.plan, { sampleRate: 24000 });
    const sBaLastSyl = sBa.groundTruth.syllables.filter((s) => s.text.length > 0).at(-1);
    assert.ok(qNeLastSyl && sBaLastSyl);
    const neVsBaSt =
      12 *
      Math.log2(
        meanPositiveF0(qNeOut.curves, qNeLastSyl.xmin + 0.015, qNeLastSyl.xmax - 0.02) /
          meanPositiveF0(sBaOut.curves, sBaLastSyl.xmin + 0.015, sBaLastSyl.xmax - 0.02)
      );
    assert.ok(
      neVsBaSt >= 3.5,
      `Expected question "呢？" >= 3.5 st higher than declarative "吧。", got +${neVsBaSt.toFixed(2)} st`
    );

    // A-not-A question (`今天去不去？`) keeps falling Tone 4 on final `去` while lifting its register above declarative
    const qQu = compileMandarinUtterance('今天去不去？', { voice: 'female' });
    const sQu = compileMandarinUtterance('今天不去。', { voice: 'female' });
    const qQuLast = qQu.groundTruth.syllables.filter((s) => s.text.length > 0).at(-1);
    const sQuLast = sQu.groundTruth.syllables.filter((s) => s.text.length > 0).at(-1);
    assert.ok(qQuLast && sQuLast);
    const qQuSts = syllableKnotSemitones(qQu.plan.knots, qQuLast, qQu.meta.f0Ref);
    const sQuSts = syllableKnotSemitones(sQu.plan.knots, sQuLast, sQu.meta.f0Ref);
    assert.ok(
      qQuSts[0] > qQuSts[qQuSts.length - 1] + 2.0,
      `Final T4 in "今天去不去？" must still fall decisively (>2.0 st), got ${qQuSts[0].toFixed(2)} -> ${qQuSts.at(-1)?.toFixed(2)} st`
    );
    assert.ok(
      (qQuSts.at(-1) ?? 0) > (sQuSts.at(-1) ?? 0) + 1.8,
      `Final T4 in "今天去不去？" should end >= 1.8 st higher than declarative "今天不去。"`
    );

    // 3. Expanded neutral-tone pronouns/demonstratives/particles & zero-dep fallback parity
    for (const w of ['我们', '你们', '他们', '这个', '那个', '什么', '怎么', '这么', '那么']) {
      assert.ok(Object.hasOwn(MANDARIN_NEUTRAL_TONE_WORDS, w), `${w} should be in MANDARIN_NEUTRAL_TONE_WORDS`);
      const c = compileMandarinUtterance(w);
      assert.equal(c.tokens[1].surfaceTone, 5, `${w} second syllable should carry neutral tone 5`);
      assert.equal(c.tokens[1].footRole, 'clitic', `${w} second syllable should be clitic`);
    }

    // Zero-dep fallback mode compiles full conversational test paragraph cleanly
    clearHanziResolver();
    try {
      const fb = compileMandarinUtterance(
        '你好世界。今天天气真不错，我们一起去公园散步吧。银行行长说，这个问题其实很容易解决。你准备好了吗？'
      );
      assert.equal(fb.meta.syllableCount, 43);
    } finally {
      installHanziResolver();
    }
  });
});
