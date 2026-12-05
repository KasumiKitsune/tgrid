import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_IPA_MODIFIERS,
  xsampaToIpa,
  isUniversalIpaString,
  parseIpaSequence,
} from '../dist/frontends/ipa/tokenizer.js';
import {
  chaoLevelToSemitones,
  buildIpaProsodyPlan,
} from '../dist/frontends/ipa/prosody.js';
import { compileIpaUtterance } from '../dist/frontends/ipa/compiler.js';

function scheduleTokensUniform(tokens, sylDurSec = 0.22) {
  const schedule = [];
  let cursor = 0.04;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const dur = tok.kind === 'pause' ? tok.durationSec : sylDurSec;
    schedule.push({
      tokenIndex: i,
      token: tok,
      tStart: cursor,
      tEnd: cursor + dur,
      ...(tok.kind === 'syllable' ? { tNucleusStart: cursor } : {}),
    });
    cursor += dur;
  }
  return schedule;
}

describe('klatt-lf-synth v0.5.0 Track 1 — Universal Tonal IPA Tokenizer & Causal qTA Prosody', () => {
  it('1. protects palatal fricative ç under selective NFD while decomposing precomposed tone/nasal/centralized vowels', () => {
    const tokens = parseIpaSequence('/çá . çã . çä/');
    const syls = tokens.filter((t) => t.kind === 'syllable');
    assert.equal(syls.length, 3);

    for (const s of syls) {
      assert.equal(s.onset.length, 1);
      assert.equal(s.onset[0].base, 'ç');
      assert.equal(s.onset[0].category, 'fricative');
      assert.equal(s.onset[0].voiced, false);
    }

    assert.deepEqual(syls[0].tone.targets, [4, 4]);
    assert.equal(syls[1].nucleus.base, 'a');
    assert.equal(syls[1].nucleus.modifiers.nasalized, true);
    assert.equal(syls[2].nucleus.base, 'a');
    assert.equal(syls[2].nucleus.modifiers.centralized, true);
  });

  it('2. normalizes homoglyphs, legacy affricate ligatures, Greek misuses (keeping β/θ/χ), turned-comma aspiration, colons, and ? glottal vs question', () => {
    // Homoglyphs g->ɡ, Cyrillic а / italic 𝑎 -> a, legacy ɩ->ɪ, ɷ->ʊ
    const homo = parseIpaSequence('/g\u0430 g𝑎 pɩt pɷt/');
    assert.equal(homo.length, 4);
    assert.equal(homo[0].onset[0].base, 'ɡ');
    assert.equal(homo[0].nucleus.base, 'a');
    assert.equal(homo[1].nucleus.base, 'a');
    assert.equal(homo[2].nucleus.base, 'ɪ');
    assert.equal(homo[3].nucleus.base, 'ʊ');

    // Legacy single-codepoint affricates + sinological ʻ aspiration
    const lig = parseIpaSequence('/ʦʻa ʣa ʧa ʤa ʨʻi ʥi ꭧʻʅ ꭦʅ/');
    assert.equal(lig.length, 8);
    assert.deepEqual(
      lig.map((t) => t.onset[0].base),
      ['ts', 'dz', 'tʃ', 'dʒ', 'tɕ', 'dʑ', 'ʈʂ', 'ɖʐ']
    );
    assert.equal(lig[0].onset[0].modifiers.aspirated, true);
    assert.equal(lig[4].onset[0].modifiers.aspirated, true);
    assert.equal(lig[6].onset[0].modifiers.aspirated, true);

    // Greek misuses converted while official IPA β, θ, χ remain intact
    const greek = parseIpaSequence('/γa ε φa aη λa βa θa χa/');
    assert.equal(greek[0].onset[0].base, 'ɣ');
    assert.equal(greek[1].nucleus.base, 'ɛ');
    assert.equal(greek[2].onset[0].base, 'ɸ');
    assert.equal(greek[3].coda[0].base, 'ŋ');
    assert.equal(greek[4].onset[0].base, 'ʎ');
    assert.equal(greek[5].onset[0].base, 'β');
    assert.equal(greek[6].onset[0].base, 'θ');
    assert.equal(greek[7].onset[0].base, 'χ');

    // Colon length and '?' disambiguation: [ma?5] [zə?2] ?
    const glottalQ = parseIpaSequence('[ma:5] [ma?5] [zə?2] ?');
    assert.equal(glottalQ.length, 4);
    assert.equal(glottalQ[0].nucleus.modifiers.lengthMul, 1.65);
    assert.equal(glottalQ[1].coda[0].base, 'ʔ');
    assert.equal(glottalQ[1].tone.kind, 'checked');
    assert.deepEqual(glottalQ[1].tone.targets, [5]);
    assert.equal(glottalQ[2].coda[0].base, 'ʔ');
    assert.deepEqual(glottalQ[2].tone.targets, [2]);
    assert.equal(glottalQ[3].kind, 'pause');
    assert.equal(glottalQ[3].boundary, 'question');
  });

  it('3. covers sinological & East Asian extensions: apical vowels ɿ/ʅ/ʮ/ʯ (+ z̩/ʐ̩/z̩ʷ/ʐ̩ʷ equivalence), ᴀ/ᴇ, ȶ/ȡ/ȵ/ȴ, prenasalized stops, and Japanese ɯᵝ', () => {
    const apicals = parseIpaSequence('/tsɿ˥ ʈʂʅ˥ tsʮ˥ ʈʂʯ˥/');
    const equiv = parseIpaSequence('/tsz̩˥ ʈʂʐ̩˥ tsz̩ʷ˥ ʈʂʐ̩ʷ˥/');
    assert.equal(apicals.length, 4);
    assert.equal(equiv.length, 4);
    const expectedBases = ['ɿ', 'ʅ', 'ʮ', 'ʯ'];
    for (let i = 0; i < 4; i++) {
      assert.equal(apicals[i].nucleus.base, expectedBases[i]);
      assert.equal(apicals[i].nucleus.category, 'vowel');
      assert.equal(equiv[i].nucleus.base, expectedBases[i]);
      assert.equal(equiv[i].nucleus.category, 'vowel');
      assert.equal(equiv[i].onset[0].base, apicals[i].onset[0].base);
    }

    const sino = parseIpaSequence('/ȶᴀ˥ ȡᴇ˧˥ ȵi˨˩˦ ȴy˥˩ ᵐba˧ ⁿda˧ ᵑga˧ sɯᵝ/');
    assert.equal(sino.length, 8);
    assert.equal(sino[0].onset[0].base, 'ȶ');
    assert.equal(sino[0].nucleus.base, 'ᴀ');
    assert.equal(sino[1].onset[0].base, 'ȡ');
    assert.equal(sino[1].nucleus.base, 'ᴇ');
    assert.equal(sino[2].onset[0].base, 'ȵ');
    assert.equal(sino[3].onset[0].base, 'ȴ');
    assert.equal(sino[4].onset[0].base, 'ᵐb');
    assert.equal(sino[4].onset[0].voiced, true);
    assert.equal(sino[5].onset[0].base, 'ⁿd');
    assert.equal(sino[6].onset[0].base, 'ᵑɡ');
    assert.equal(sino[7].nucleus.base, 'ɯᵝ');
    assert.equal(sino[7].nucleus.category, 'vowel');
  });

  it('4. translates X-SAMPA via longest-prefix matching including context-sensitive apostrophe (ʲ vs ˈ)', () => {
    const converted = xsampaToIpa(
      "p\\ B t` d` s` z` ts\\ dz\\ s\\ z\\ C j\\ G X R X\\ ?\\ ? h\\ 4 r\\ K K\\ J N N\\ B\\ R\\ I Y E { 2 9 & 1 } @ @` 3 3\\ 6 M 7 V O A Q"
    );
    assert.equal(
      converted,
      'ɸ β ʈ ɖ ʂ ʐ t͡ɕ d͡ʑ ɕ ʑ ç ʝ ɣ χ ʁ ħ ʕ ʔ ɦ ɾ ɹ ɬ ɮ ɲ ŋ ɴ ʙ ʀ ɪ ʏ ɛ æ ø œ ɶ ɨ ʉ ə ɚ ɜ ɞ ɐ ɯ ɤ ʌ ɔ ɑ ɒ'
    );

    const xsTokens = parseIpaSequence(
      { xsampa: "'t'a_h: ts\\in_T k_wa~_t_k_0_G_?\\_} m=_L_B pa_H_M" },
      { format: 'auto' }
    );
    assert.equal(xsTokens.length, 5);
    assert.equal(xsTokens[0].stress, 1);
    assert.equal(xsTokens[0].onset[0].base, 't');
    assert.equal(xsTokens[0].onset[0].modifiers.palatalized, true);
    assert.equal(xsTokens[0].nucleus.modifiers.lengthMul, 1.65);

    assert.equal(xsTokens[1].onset[0].base, 'tɕ');
    assert.deepEqual(xsTokens[1].tone.targets, [5, 5]);

    assert.equal(xsTokens[3].nucleus.base, 'm');
    assert.equal(xsTokens[3].nucleus.modifiers.syllabic, true);
    assert.deepEqual(xsTokens[3].tone.targets, [2, 1]);
    assert.deepEqual(xsTokens[4].tone.targets, [4, 3]);
  });

  it('5. extracts unordered segment modifiers, tie-bars across intervening diacritics, and context-sensitive affricate disambiguation', () => {
    const modToks = parseIpaSequence('/t̪͡s̪ʰʷ ã̤̰̆ bʱɪˑ kˤa ɫʊ ɜ˞/');
    assert.equal(modToks.length, 6);
    assert.equal(modToks[0].onset.length, 1);
    assert.equal(modToks[0].onset[0].base, 'ts');
    assert.equal(modToks[0].onset[0].category, 'affricate');
    assert.equal(modToks[0].onset[0].modifiers.dental, true);
    assert.equal(modToks[0].onset[0].modifiers.aspirated, true);
    assert.equal(modToks[0].onset[0].modifiers.labialized, true);

    assert.equal(modToks[1].nucleus.modifiers.breathy, true);
    assert.equal(modToks[1].nucleus.modifiers.creaky, true);
    assert.equal(modToks[1].nucleus.modifiers.nasalized, true);
    assert.equal(modToks[1].nucleus.modifiers.lengthMul, 0.58);

    assert.equal(modToks[2].onset[0].modifiers.breathy, true);
    assert.equal(modToks[2].nucleus.modifiers.lengthMul, 1.28);
    assert.equal(modToks[3].onset[0].modifiers.pharyngealized, true);
    assert.equal(modToks[4].onset[0].base, 'l');
    assert.equal(modToks[4].onset[0].modifiers.velarized, true);
    assert.equal(modToks[5].nucleus.base, 'ɜ');
    assert.equal(modToks[5].nucleus.modifiers.rhotic, true);
    assert.equal(DEFAULT_IPA_MODIFIERS.lengthMul, 1.0);

    const untiedCoda = parseIpaSequence('/kæts/')[0];
    assert.deepEqual(
      untiedCoda.coda.map((c) => c.base),
      ['t', 's']
    );

    const tiedCoda = parseIpaSequence('/kæt͡s/')[0];
    assert.equal(tiedCoda.coda.length, 1);
    assert.equal(tiedCoda.coda[0].base, 'ts');
    assert.equal(tiedCoda.coda[0].category, 'affricate');

    const aspAffr = parseIpaSequence('/tsʰa pfɛ dɮa cça ɟʝa kxa/').filter(
      (t) => t.kind === 'syllable'
    );
    assert.deepEqual(
      aspAffr.map((s) => s.onset[0].base),
      ['ts', 'pf', 'dɮ', 'cç', 'ɟʝ', 'kx']
    );
    assert.equal(aspAffr[0].onset[0].modifiers.aspirated, true);
  });

  it('6. performs SSP + MOP + right-tone-boundary syllabification and openness-peak (medial, nucleus, offglide) splitting', () => {
    const sakura = parseIpaSequence('/sakɯɾa/');
    assert.equal(sakura.length, 3);
    assert.deepEqual(
      sakura.map((s) => [s.onset[0]?.base, s.nucleus.base, s.wordInitial, s.wordFinal]),
      [
        ['s', 'a', true, false],
        ['k', 'ɯ', false, false],
        ['ɾ', 'a', false, true],
      ]
    );

    const jintian = parseIpaSequence('/tɕin˥tʰjɛn˥/');
    assert.equal(jintian.length, 2);
    assert.equal(jintian[0].onset[0].base, 'tɕ');
    assert.equal(jintian[0].nucleus.base, 'i');
    assert.equal(jintian[0].coda[0].base, 'n');
    assert.deepEqual(jintian[0].tone.targets, [5, 5]);
    assert.equal(jintian[1].onset[0].base, 't');
    assert.equal(jintian[1].onset[0].modifiers.aspirated, true);
    assert.equal(jintian[1].medial[0].base, 'j');
    assert.equal(jintian[1].nucleus.base, 'ɛ');
    assert.equal(jintian[1].coda[0].base, 'n');

    const synth = parseIpaSequence('/ˈsɪnθəˌsaɪz/');
    assert.equal(synth.length, 3);
    assert.equal(synth[0].stress, 1);
    assert.equal(synth[0].onset[0].base, 's');
    assert.equal(synth[0].nucleus.base, 'ɪ');
    assert.equal(synth[0].coda[0].base, 'n');
    assert.equal(synth[1].stress, 0);
    assert.equal(synth[1].onset[0].base, 'θ');
    assert.equal(synth[1].nucleus.base, 'ə');
    assert.equal(synth[2].stress, 2);
    assert.equal(synth[2].onset[0].base, 's');
    assert.equal(synth[2].nucleus.base, 'a');
    assert.equal(synth[2].offglide[0].base, 'ɪ');
    assert.equal(synth[2].coda[0].base, 'z');

    const cantonese = parseIpaSequence('/kʷɔːŋ˧˥tʊŋ˥˥ m̩˨˩ ŋ̩˩˧ kʰuai˥˩/');
    assert.equal(cantonese.length, 5);
    assert.equal(cantonese[0].onset[0].base, 'k');
    assert.equal(cantonese[0].onset[0].modifiers.labialized, true);
    assert.equal(cantonese[0].nucleus.base, 'ɔ');
    assert.equal(cantonese[0].nucleus.modifiers.lengthMul, 1.65);
    assert.equal(cantonese[0].coda[0].base, 'ŋ');
    assert.deepEqual(cantonese[0].tone.targets, [3, 5]);
    assert.deepEqual(cantonese[1].tone.targets, [5, 5]);

    assert.equal(cantonese[2].nucleus.base, 'm');
    assert.equal(cantonese[2].nucleus.modifiers.syllabic, true);
    assert.deepEqual(cantonese[2].tone.targets, [2, 1]);

    assert.equal(cantonese[3].nucleus.base, 'ŋ');
    assert.equal(cantonese[3].nucleus.modifiers.syllabic, true);
    assert.deepEqual(cantonese[3].tone.targets, [1, 3]);

    assert.equal(cantonese[4].medial[0].base, 'u');
    assert.equal(cantonese[4].nucleus.base, 'a');
    assert.equal(cantonese[4].offglide[0].base, 'i');
  });

  it('7. distinguishes IPA vs Pinyin combining tone diacritics, U+1DC8 sinological vs strict-ipa, and bimoraic [áà] -> [4,2]', () => {
    const ipaDia = parseIpaSequence(
      '/ma\u030B má mā mà ma\u030F mǎ mâ ma\u1DC4 ma\u1DC5 ma\u1DC6 ma\u1DC7 ma\u1DC8 ma\u1DC9 áà/'
    );
    assert.deepEqual(
      ipaDia.map((s) => s.tone.targets),
      [
        [5, 5],
        [4, 4],
        [3, 3],
        [2, 2],
        [1, 1],
        [1, 5],
        [5, 1],
        [3, 5],
        [1, 3],
        [3, 1],
        [5, 3],
        [2, 1, 4],
        [2, 1, 4],
        [4, 2],
      ]
    );
    assert.equal(ipaDia[13].tone.kind, 'contour');

    const strictConcave = parseIpaSequence('/ma\u1DC8/', {
      concaveCircumflexMode: 'strict-ipa',
    });
    assert.deepEqual(strictConcave[0].tone.targets, [3, 5, 3]);

    const pinyinDia = parseIpaSequence('/mā má mǎ mà lǚ/', {
      toneDiacriticMode: 'pinyin',
    });
    assert.deepEqual(
      pinyinDia.map((s) => s.tone.targets),
      [
        [5, 5],
        [3, 5],
        [2, 1, 4],
        [5, 1],
        [2, 1, 4],
      ]
    );
    assert.equal(pinyinDia[4].nucleus.base, 'y');
  });

  it('8. parses Cantonese 9 tones / checked entering tones, Chao vs Mandarin tone numbers, superscripts, and left-stem sandhi bars', () => {
    const cantoNine = parseIpaSequence(
      '/si55 si35 si33 si21 si13 si22 sɪk5 mat3 mak2 ma⁰/'
    );
    assert.equal(cantoNine.length, 10);
    assert.equal(cantoNine[0].tone.kind, 'level');
    assert.equal(cantoNine[1].tone.kind, 'contour');
    assert.equal(cantoNine[6].tone.kind, 'checked');
    assert.equal(cantoNine[6].tone.isChecked, true);
    assert.deepEqual(cantoNine[6].tone.targets, [5]);
    assert.equal(cantoNine[7].tone.kind, 'checked');
    assert.deepEqual(cantoNine[7].tone.targets, [3]);
    assert.equal(cantoNine[8].tone.kind, 'checked');
    assert.deepEqual(cantoNine[8].tone.targets, [2]);
    assert.equal(cantoNine[9].tone.kind, 'neutral');
    assert.deepEqual(cantoNine[9].tone.targets, []);

    const chaoSingle = parseIpaSequence('/ma5/')[0];
    assert.equal(chaoSingle.tone.kind, 'level');
    assert.deepEqual(chaoSingle.tone.targets, [5, 5]);

    const cmnDigits = parseIpaSequence('/ma1 ma2 ma3 ma4 ma5/', {
      toneNumberMode: 'mandarin',
    });
    assert.deepEqual(
      cmnDigits.map((s) => [s.tone.kind, s.tone.targets]),
      [
        ['level', [5, 5]],
        ['contour', [3, 5]],
        ['contour', [2, 1, 4]],
        ['contour', [5, 1]],
        ['neutral', []],
      ]
    );

    const sandhiBar = parseIpaSequence('/ni˨˩˦꜔꜒ xau˨˩˦/');
    assert.deepEqual(sandhiBar[0].tone.targets, [2, 1, 4]);
    assert.deepEqual(sandhiBar[0].tone.sandhiTargets, [3, 5]);
  });

  it('9. guards routing via isUniversalIpaString: false on pure American English IPA, true on tonal & cross-linguistic IPA', () => {
    assert.equal(isUniversalIpaString('/ˈʃiːp / ˈʃɪp/'), false);
    assert.equal(isUniversalIpaString('/ˈdaɪ.mənd/'), false);
    assert.equal(isUniversalIpaString('/ˈsɪnθəˌsaɪz/'), false);
    assert.equal(isUniversalIpaString('[ˈfiːɫ / ˈɹaɪt]'), false);
    assert.equal(isUniversalIpaString('happy sky'), false);
    assert.equal(isUniversalIpaString('ni3 hao3'), false);

    assert.equal(isUniversalIpaString('/tɕin˥tʰjɛn˥/'), true);
    assert.equal(isUniversalIpaString('/sakɯɾa/'), true);
    assert.equal(isUniversalIpaString('/tsɿ˥/'), true);
    assert.equal(isUniversalIpaString('/ly/'), true);
    assert.equal(isUniversalIpaString('/pø/'), true);
    assert.equal(isUniversalIpaString('/maʔ/'), true);
    assert.equal(isUniversalIpaString('/pʰa/'), true);
    assert.equal(isUniversalIpaString('/kʷa/'), true);
    assert.equal(isUniversalIpaString('/mã/'), true);
    assert.equal(isUniversalIpaString('[sɪk5]'), true);
    assert.equal(isUniversalIpaString('/ma55/'), true);
  });

  it('10. maps Chao 5 levels asymmetrically and guarantees strict 5-level pitch monotonicity', () => {
    assert.ok(Math.abs(chaoLevelToSemitones(5) - 5.0) < 1e-6);
    assert.ok(Math.abs(chaoLevelToSemitones(4) - 2.33) < 0.01);
    assert.ok(Math.abs(chaoLevelToSemitones(3) - -0.35) < 1e-6);
    assert.ok(Math.abs(chaoLevelToSemitones(2) - -3.18) < 0.01);
    assert.ok(Math.abs(chaoLevelToSemitones(1) - -6.0) < 1e-6);

    const toks = parseIpaSequence('/ma˩ ma˨ ma˧ ma˦ ma˥/');
    const sched = scheduleTokensUniform(toks, 0.24);
    const plan = buildIpaProsodyPlan(sched, { f0Ref: 220, declination: false });
    assert.equal(plan.spans.length, 5);
    for (let i = 0; i < 4; i++) {
      assert.ok(
        plan.spans[i].meanF0Hz < plan.spans[i + 1].meanF0Hz,
        `Expected level ${i + 1} (${plan.spans[i].meanF0Hz.toFixed(2)} Hz) < level ${i + 2} (${plan.spans[i + 1].meanF0Hz.toFixed(2)} Hz)`
      );
    }
  });

  it('11. maintains C¹ smooth pitch velocity continuity across syllable boundaries and 0.54*D_i 3-point dipping pivots', () => {
    const toks = parseIpaSequence('/ma˥˥ ma˩˥ ma˧˧ ma˨˩˦ ma˥˩/');
    const sched = scheduleTokensUniform(toks, 0.24);
    const plan = buildIpaProsodyPlan(sched, { f0Ref: 200, declination: true });
    assert.equal(plan.spans.length, 5);

    for (let i = 0; i < plan.spans.length - 1; i++) {
      const prevEnd = plan.spans[i].samples[plan.spans[i].samples.length - 1];
      const nextStart = plan.spans[i + 1].samples[0];
      assert.ok(
        Math.abs(prevEnd.semitones - nextStart.semitones) < 1e-9,
        `Boundary ${i}->${i + 1} C⁰ jump: ${prevEnd.semitones} vs ${nextStart.semitones}`
      );

      const prev2 = plan.spans[i].samples[plan.spans[i].samples.length - 2];
      const next2 = plan.spans[i + 1].samples[1];
      const vLeft = (prevEnd.semitones - prev2.semitones) / (prevEnd.t - prev2.t);
      const vRight = (next2.semitones - nextStart.semitones) / (next2.t - nextStart.t);
      assert.ok(
        Math.abs(vRight - vLeft) < 35.0,
        `Expected smooth C¹ derivative across boundary ${i}->${i + 1}, got vLeft=${vLeft.toFixed(2)}, vRight=${vRight.toFixed(2)} st/s`
      );
    }

    // Verify 3-point concave tone [2,1,4] dips to its minimum right around 0.54*D_i then rises cleanly
    const t3Span = plan.spans[3];
    const stVals = t3Span.samples.map((s) => s.semitones);
    const minSt = Math.min(...stVals);
    const minRatio = stVals.indexOf(minSt) / (stVals.length - 1);
    const startSt = stVals[0];
    const endSt = stVals[stVals.length - 1];
    assert.ok(
      minSt < startSt - 2.0 && minSt < endSt - 4.0,
      'Expected clear dipping-rising trajectory on [2,1,4]'
    );
    assert.ok(
      Math.abs(minRatio - 0.54) <= 0.08,
      `Expected valley near 0.54*D_i, got ${minRatio.toFixed(2)}`
    );
  });

  it('12. differentiates high-stiffness checked entering tones (λ≈60) from lax neutral tones (λ≈22)', () => {
    const checkedToks = parseIpaSequence('/ma˩˩ sɪk5/');
    const neutralToks = parseIpaSequence('/ma˥˥ ma0/');
    const checkedSched = [
      { tokenIndex: 0, token: checkedToks[0], tStart: 0.04, tEnd: 0.26 },
      { tokenIndex: 1, token: checkedToks[1], tStart: 0.26, tEnd: 0.38 },
    ];
    const neutralSched = [
      { tokenIndex: 0, token: neutralToks[0], tStart: 0.04, tEnd: 0.26 },
      { tokenIndex: 1, token: neutralToks[1], tStart: 0.26, tEnd: 0.38 },
    ];

    const checkedPlan = buildIpaProsodyPlan(checkedSched, { f0Ref: 200, declination: false });
    const neutralPlan = buildIpaProsodyPlan(neutralSched, { f0Ref: 200, declination: false });

    const checkedEndSt =
      checkedPlan.spans[1].samples[checkedPlan.spans[1].samples.length - 1].semitones;
    assert.ok(
      checkedEndSt > 4.2,
      `Expected fast checked convergence > 4.2 st, got ${checkedEndSt.toFixed(2)} st`
    );

    const neutralMidSt =
      neutralPlan.spans[1].samples[Math.floor(neutralPlan.spans[1].samples.length / 2)].semitones;
    assert.ok(neutralMidSt > -2.5 && neutralMidSt < 3.5);
    assert.ok(neutralPlan.spans[1].amplitudeMul < 0.9);
  });

  it('13. models pitch-accent nuclear drop (ꜜ -5.5 st), tonal downstep (-2.2 st) / upstep (ꜛ +2.0 st), pause reset, and question rise (↗)', () => {
    const jaToks = parseIpaSequence('/saꜜkɯɾa/');
    assert.equal(jaToks.length, 3);
    assert.equal(jaToks[0].tone.downstepAfter, true);
    const jaPlan = buildIpaProsodyPlan(scheduleTokensUniform(jaToks, 0.18), {
      f0Ref: 220,
      declination: false,
    });
    const dropSt = 12 * Math.log2(jaPlan.spans[2].endF0Hz / jaPlan.spans[0].onsetF0Hz);
    assert.ok(
      dropSt < -4.5 && dropSt > -6.5,
      `Expected ~ -5.5 st pitch-accent drop across ꜜ, got ${dropSt.toFixed(2)} st`
    );

    const terrToks = parseIpaSequence('/ma˥ꜜ ma˥ ꜛma˥ ‖ ma˧↗/');
    assert.equal(terrToks.length, 6);
    const terrPlan = buildIpaProsodyPlan(scheduleTokensUniform(terrToks, 0.22), {
      f0Ref: 200,
      declination: false,
    });
    assert.equal(terrPlan.spans.length, 4);
    const stSyl0 = 12 * Math.log2(terrPlan.spans[0].endF0Hz / 200);
    const stSyl1 = 12 * Math.log2(terrPlan.spans[1].endF0Hz / 200);
    const stSyl2 = 12 * Math.log2(terrPlan.spans[2].endF0Hz / 200);
    assert.ok(
      Math.abs(stSyl1 - stSyl0 - -2.2) < 0.35,
      `Expected ~ -2.2 st tonal downstep, got ${(stSyl1 - stSyl0).toFixed(2)} st`
    );
    assert.ok(
      stSyl2 - stSyl1 > 1.6,
      `Expected ~ +2.0 st tonal upstep recovery, got ${(stSyl2 - stSyl1).toFixed(2)} st`
    );

    const qSpan = terrPlan.spans[3];
    assert.ok(
      qSpan.endF0Hz > qSpan.onsetF0Hz * 1.15,
      `Expected clear phrase-final question rise on ↗ (${qSpan.onsetF0Hz.toFixed(1)} -> ${qSpan.endF0Hz.toFixed(1)} Hz)`
    );
  });

  it('14. generates 5 ms dense samples, binary-search sampleAt(t), pitch-covariant rdDelta/tiltDb, and creak in [0.12, 0.26] below -4.2 st', () => {
    const toks = parseIpaSequence('/ma˥˥ ma˩˩/');
    const sched = scheduleTokensUniform(toks, 0.25);
    const plan = buildIpaProsodyPlan(sched, { f0Ref: 200, declination: true });

    assert.equal(plan.spans[0].samples.length, 51);
    const dt = plan.spans[0].samples[1].t - plan.spans[0].samples[0].t;
    assert.ok(Math.abs(dt - 0.005) < 1e-6);

    const highEnd = plan.spans[0].samples[50];
    const lowEnd = plan.spans[1].samples[50];

    assert.ok(highEnd.rdDelta < -0.15);
    assert.ok(highEnd.tiltDb <= -2.0 && highEnd.tiltDb >= -2.41);
    assert.equal(highEnd.creak, 0);

    assert.ok(lowEnd.semitones < -4.2);
    assert.ok(lowEnd.rdDelta > 0.2);
    assert.ok(lowEnd.tiltDb > 3.5 && lowEnd.tiltDb <= 5.21);
    assert.ok(
      lowEnd.creak >= 0.12 && lowEnd.creak <= 0.26,
      `Expected deep-low creak in [0.12, 0.26], got ${lowEnd.creak.toFixed(3)}`
    );

    const midQuery = plan.sampleAt(0.287);
    assert.ok(Math.abs(midQuery.f0Hz - 200 * Math.pow(2, midQuery.semitones / 12)) < 1e-6);

    const compiled = compileIpaUtterance('/tɕin˥tʰjɛn˥ | sakɯɾa/');
    assert.equal(compiled.meta.syllableCount, 5);
    assert.equal(compiled.meta.hasLexicalTone, true);
  });

  it('15. supports auto third-tone sandhi (214+214 -> 35+214), stress prominence, and phrase-boundary pauses (|, ‖, ↘)', () => {
    const bounds = parseIpaSequence('/ˈma˥ | ˌma˧ ‖ ma˧↘/');
    assert.equal(bounds.length, 6);
    assert.equal(bounds[1].kind, 'pause');
    assert.equal(bounds[1].boundary, 'minor');
    assert.equal(bounds[3].kind, 'pause');
    assert.equal(bounds[3].boundary, 'major');
    assert.equal(bounds[5].kind, 'pause');
    assert.equal(bounds[5].boundary, 'major');

    const pair214 = parseIpaSequence('/ni˨˩˦ xau˨˩˦/');
    const sched = scheduleTokensUniform(pair214, 0.24);
    const noSandhi = buildIpaProsodyPlan(sched, { f0Ref: 200, sandhiMode: 'none', declination: false });
    const autoSandhi = buildIpaProsodyPlan(sched, { f0Ref: 200, sandhiMode: 'auto', declination: false });
    assert.ok(
      autoSandhi.spans[0].endF0Hz > noSandhi.spans[0].endF0Hz * 1.05,
      'Expected sandhiMode: auto to raise first 214 syllable into 35 rising contour'
    );
  });
});
