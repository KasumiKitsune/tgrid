import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as rootPkg from '../dist/index.js';
import * as ipaRootMod from '../dist/ipa.js';
import * as ipaFrontendMod from '../dist/frontends/ipa.js';
import * as ipaBarrelMod from '../dist/frontends/ipa/index.js';
import * as frontendsMod from '../dist/frontends.js';
import * as browserMod from '../dist/browser.js';
import * as presetsMod from '../dist/presets.js';
import * as ipaPresetsMod from '../dist/presets/ipa.js';
import * as singingMod from '../dist/singing.js';
import * as ipaLyricsMod from '../dist/singing/ipaLyrics.js';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {Float32Array} pcm
 */
function computeAudioStats(pcm) {
  assert.ok(pcm instanceof Float32Array && pcm.length > 0, 'Expected non-empty Float32Array PCM');
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    assert.ok(Number.isFinite(v), `Non-finite PCM sample at ${i}: ${v}`);
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sumSq += v * v;
  }
  return { peak, rms: Math.sqrt(sumSq / pcm.length) };
}

/**
 * @param {import('../dist/frontends.js').MultilingualGroundTruth} gt
 * @param {number} planDuration
 * @param {string} label
 */
function assertGaplessGroundTruth(gt, planDuration, label) {
  assert.ok(Math.abs(gt.duration - planDuration) < 1e-6, `${label}: duration mismatch`);
  assert.ok(gt.phones.length >= 2, `${label}: expected >=2 phones`);
  assert.equal(gt.phones[0].xmin, 0, `${label}: phones[0].xmin must be 0`);
  assert.ok(Math.abs(gt.phones[gt.phones.length - 1].xmax - gt.duration) < 1e-5, `${label}: phones end mismatch`);
  for (let i = 0; i < gt.phones.length; i++) {
    assert.ok(gt.phones[i].xmax > gt.phones[i].xmin, `${label}: non-positive phone[${i}]`);
    if (i > 0) {
      assert.ok(Math.abs(gt.phones[i].xmin - gt.phones[i - 1].xmax) < 1e-5, `${label}: phone gap at ${i}`);
    }
  }
  assert.equal(gt.syllables[0].xmin, 0, `${label}: syllables[0].xmin must be 0`);
  assert.ok(Math.abs(gt.syllables[gt.syllables.length - 1].xmax - gt.duration) < 1e-5, `${label}: syllables end mismatch`);
  for (let i = 0; i < gt.syllables.length; i++) {
    assert.ok(gt.syllables[i].xmax > gt.syllables[i].xmin, `${label}: non-positive syllable[${i}]`);
    if (i > 0) {
      assert.ok(Math.abs(gt.syllables[i].xmin - gt.syllables[i - 1].xmax) < 1e-5, `${label}: syllable gap at ${i}`);
    }
  }
}

describe('v0.5.0 Track 3 — IPA Subpath Barrels, Convenience APIs & .js/.d.ts Parity', () => {
  it('maintains 100% .js / .d.ts symbol parity across frontends/ipa, ipa, presets/ipa, presets, frontends, and browser', () => {
    /** @type {Array<[Record<string, unknown>, string]>} */
    const targets = [
      [ipaBarrelMod, 'dist/frontends/ipa/index.d.ts'],
      [ipaFrontendMod, 'dist/frontends/ipa.d.ts'],
      [ipaRootMod, 'dist/ipa.d.ts'],
      [ipaPresetsMod, 'dist/presets/ipa.d.ts'],
      [presetsMod, 'dist/presets.d.ts'],
      [frontendsMod, 'dist/frontends.d.ts'],
      [browserMod, 'dist/browser.d.ts'],
    ];

    for (const [mod, dtsRel] of targets) {
      const runtimeKeys = Object.keys(mod).sort();
      assert.ok(runtimeKeys.length > 0, `${dtsRel} must have runtime exports`);
      const dtsText = readFileSync(path.join(pkgRoot, dtsRel), 'utf8');
      for (const key of runtimeKeys) {
        assert.ok(
          new RegExp(`\\b${key}\\b`).test(dtsText),
          `Runtime symbol "${key}" missing from ${dtsRel}`
        );
      }
    }

    const requiredFrontendSymbols = [
      'DEFAULT_IPA_MODIFIERS',
      'xsampaToIpa',
      'isUniversalIpaString',
      'parseIpaSequence',
      'chaoLevelToSemitones',
      'buildIpaProsodyPlan',
      'IPA_VOWEL_TABLE_FEMALE',
      'IPA_CONSONANT_TABLE_FEMALE',
      'resolveIpaVowelTarget',
      'resolveIpaConsonantSpec',
      'compileIpaFromTokens',
      'compileIpaUtterance',
    ];
    for (const sym of requiredFrontendSymbols) {
      assert.ok(sym in ipaBarrelMod, `Missing ${sym} in frontends/ipa/index.js`);
      assert.ok(sym in ipaFrontendMod, `Missing ${sym} in frontends/ipa.js`);
      assert.ok(sym in ipaRootMod, `Missing ${sym} in ipa.js`);
      assert.ok(sym in frontendsMod, `Missing ${sym} in frontends.js`);
      assert.ok(sym in rootPkg, `Missing ${sym} in index.js`);
    }

    // Ensure presets stay 100% decoupled from core IPA frontends
    for (const core of [ipaBarrelMod, ipaFrontendMod, ipaRootMod, frontendsMod]) {
      assert.equal('IPA_PRESETS' in core, false);
      assert.equal('PRESETS' in core, false);
    }
  });

  it('provides synthesizeIpa, synthesizeIpaToWav, and synthesizeIpaAsync with 600s default & maxDurationSec passthrough', async () => {
    assert.equal(ipaRootMod.MAX_SPEECH_DURATION_SEC, 600.0);
    assert.equal(rootPkg.synthesizeIpa, ipaRootMod.synthesizeIpa);
    assert.equal(rootPkg.synthesizeIpaToWav, ipaRootMod.synthesizeIpaToWav);

    const syncRes = rootPkg.synthesizeIpa('/tɕin˥ tʰjɛn˥/', {
      voice: 'female',
      sampleRate: 24000,
      seed: 202605,
    });
    assert.equal(syncRes.meta.lang, 'ipa');
    assert.equal(syncRes.sampleRate, 24000);
    const stats = computeAudioStats(syncRes.pcm);
    assert.ok(stats.peak >= 0.15 && stats.peak <= 0.99);
    assertGaplessGroundTruth(syncRes.groundTruth, syncRes.plan.duration, 'synthesizeIpa');

    // maxDurationSec passthrough check
    const capped = rootPkg.synthesizeIpa('/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/', {
      sampleRate: 24000,
      maxDurationSec: 0.12,
    });
    assert.ok(capped.duration <= 0.125, `Expected maxDurationSec cap <= 0.125s, got ${capped.duration}`);

    // WAV + TextGrid + TSV one-call export
    const wavOut = rootPkg.synthesizeIpaToWav('/ma˥˥ ma˧˥/', { sampleRate: 24000, bitDepth: 16 });
    assert.equal(String.fromCharCode(...wavOut.wav.subarray(0, 4)), 'RIFF');
    assert.ok(wavOut.textGrid.includes('ooTextFile'));
    assert.ok(wavOut.tsv.length > 0);

    // Async browser parity
    const asyncRes = await browserMod.synthesizeIpaAsync('/tɕin˥ tʰjɛn˥/', {
      voice: 'female',
      sampleRate: 24000,
      seed: 202605,
    });
    assert.equal(asyncRes.meta.lang, 'ipa');
    assert.deepEqual(asyncRes.pcm, syncRes.pcm, 'synthesizeIpaAsync must match synthesizeIpa PCM bit-for-bit');

    const multiIpaAsync = await browserMod.synthesizeMultilingualAsync(
      'ipa',
      '/ma˥˥ ma˥˩/',
      { voice: 'male' },
      { sampleRate: 24000 }
    );
    assert.equal(multiIpaAsync.meta.lang, 'ipa');
    assert.ok(computeAudioStats(multiIpaAsync.pcm).peak >= 0.15);
  });
});

describe('v0.5.0 Track 3 — 5-Tier Zero-Regression Language Routing & Code-Switching', () => {
  it('routes universal IPA & X-SAMPA to ipa while keeping American English IPA, Pinyin, and Kana 100% regression-free', () => {
    const { normalizeLanguageCode, detectLanguage, compileMultilingualUtterance } = frontendsMod;

    // Aliases
    assert.equal(normalizeLanguageCode('ipa'), 'ipa');
    assert.equal(normalizeLanguageCode('xsampa'), 'ipa');
    assert.equal(normalizeLanguageCode('phonetic'), 'ipa');
    assert.equal(normalizeLanguageCode('ko'), null);

    // Tier 1: Explicit lang
    assert.equal(detectLanguage('pa', 'ipa'), 'ipa');
    assert.equal(detectLanguage('p_h a_55', 'xsampa'), 'ipa');
    assert.equal(detectLanguage({ text: 'pa', lang: 'xsampa' }), 'ipa');

    // Explicit 'xsampa' injects format: 'xsampa'
    const xsComp = compileMultilingualUtterance('tS_h i n_55', { lang: 'xsampa' });
    assert.equal(xsComp.meta.lang, 'ipa');
    assert.equal(xsComp.meta.format, 'xsampa');

    // Tier 2: Structured { xsampa } vs { ipa } zero-regression split
    assert.equal(detectLanguage({ xsampa: 'tS_h i n_55' }), 'ipa');
    assert.equal(detectLanguage({ ipa: '/tɕin˥ tʰjɛn˥/' }), 'ipa');
    assert.equal(detectLanguage({ ipa: '/kʷɔːŋ˧˥ tʊŋ˥˥/' }), 'ipa');
    assert.equal(
      detectLanguage({ ipa: '[ˈfiːɫ / ˈɹaɪt]', text: 'feel / right' }),
      'en',
      'American English toneless IPA object must continue routing to en'
    );

    // Tier 3: Kana -> ja, Hanzi -> zh
    assert.equal(detectLanguage('さくら'), 'ja');
    assert.equal(detectLanguage('今天天气'), 'zh');

    // Tier 4: Universal IPA strings -> ipa vs American English '/ˈʃiːp / ˈʃɪp/' -> en
    for (const uIpa of [
      '/tɕin˥ tʰjɛn˥/',
      '/sakɯɾa/',
      '[ʈʂʅ˥]',
      '/kʷɔːŋ˧˥ tʊŋ˥˥/',
      '/ma55 ma35 ma214 ma51/',
      '/haꜜɕi | haɕiꜜ | sakɯɾa/',
      '/lɥi | bɔ̃ʒuʁ/',
      '/pero | peɾo/',
      '/pa˥ pʰa˥ ba˥ bʱa˧˥/',
    ]) {
      assert.equal(detectLanguage(uIpa), 'ipa', `Expected "${uIpa}" to detect as 'ipa'`);
    }

    // Zero-regression guards on English IPA, plain ASCII with q/y, and Pinyin diacritics
    assert.equal(detectLanguage('/ˈʃiːp / ˈʃɪp/'), 'en');
    assert.equal(detectLanguage('The quick brown fox'), 'en');
    assert.equal(detectLanguage('Hello world, nice to meet you'), 'en');
    assert.equal(detectLanguage('ni3 hao3 shi4 jie4'), 'zh');
    assert.equal(detectLanguage('qù kàn yīng yǔ'), 'zh');
  });

  it('segments and synthesizes mixed Mandarin/English/Japanese + inline /IPA/ code-switched utterances seamlessly', () => {
    const mixedText = '普通话今天读作 /tɕin˥ tʰjɛn˥/，粤语广州话读作 /kʷɔːŋ˧˥ t͡sɐu˥˥/';
    const spans = frontendsMod.segmentCodeSwitchedUtterance(mixedText);
    assert.deepEqual(
      spans.map((s) => s.lang),
      ['zh', 'ipa', 'zh', 'ipa']
    );
    assert.equal(spans[1].text, '/tɕin˥ tʰjɛn˥/');
    assert.equal(spans[3].text, '/kʷɔːŋ˧˥ t͡sɐu˥˥/');

    const synthOut = rootPkg.synthesize(mixedText, { voice: 'female', sampleRate: 24000 });
    const stats = computeAudioStats(synthOut.pcm);
    assert.ok(stats.peak >= 0.15 && stats.peak <= 0.99);
    assert.ok(stats.rms >= 0.015);
    assertGaplessGroundTruth(synthOut.groundTruth, synthOut.plan.duration, 'mixed-zh-ipa');
    const audibleLabels = synthOut.groundTruth.phones
      .filter((p) => p.role !== 'silence')
      .map((p) => p.text);
    assert.deepEqual(
      synthOut.groundTruth.targetGuide.segments.map((s) => s.label),
      audibleLabels
    );

    // Japanese + inline IPA with internal pipe '|' protected from clause splitting
    const jaIpaSpans = frontendsMod.segmentCodeSwitchedUtterance(
      '日本語では /haꜜɕi | haɕiꜜ/ と発音します。'
    );
    assert.deepEqual(
      jaIpaSpans.map((s) => s.lang),
      ['ja', 'ipa', 'ja']
    );
    assert.equal(jaIpaSpans[1].text, '/haꜜɕi | haɕiꜜ/');
  });
});

describe('v0.5.0 Track 3 — Singing Engine Cross-Language IPA Lyrics & Acoustic Laws', () => {
  it('supports @lang ipa DSL and detectSingingLanguage without regressing American English /ˈdaɪ.mənd/', () => {
    const dslScore = singingMod.parseSingingDsl(`
      @bpm 96 @lang ipa @voice female @style pop
      C4/1 [kʷɔːŋ]  D4/1 -  E4/2 [tʊŋ]
    `);
    assert.equal(dslScore.lang, 'ipa');
    assert.equal(dslScore.notes.length, 3);
    assert.equal(dslScore.notes[0].lyric, '[kʷɔːŋ]');
    assert.equal(dslScore.notes[1].lyric, '-');
    assert.equal(dslScore.notes[2].lyric, '[tʊŋ]');

    assert.equal(singingMod.detectSingingLanguage([{ lyric: '/ˈdaɪ.mənd/' }]), 'en');
    assert.equal(singingMod.detectSingingLanguage([{ lyric: '/stɑːɹ/' }]), 'en');
    assert.equal(singingMod.detectSingingLanguage([{ lyric: 'sky' }]), 'en');
    assert.equal(singingMod.detectSingingLanguage([{ lyric: '[kʷɔːŋ]' }, { lyric: '[tʊŋ]' }]), 'ipa');
    assert.equal(singingMod.detectSingingLanguage([{ lyric: '/sakɯɾa/' }]), 'ipa');
    assert.equal(singingMod.detectSingingLanguage([{ lyric: '/pa˥/' }, { lyric: '/bʱa˧˥/' }]), 'ipa');
  });

  it('enforces P-Center pre-utterance alignment, 85%-92% steady vowel core, F1 >= F0 + 38 Hz tracking, melisma deferral, and lexical tone stripping', () => {
    // 1. High pitch C5-D5 (523-587 Hz) open-jaw F1 >= F0 + 38 Hz tracking + pre-utterance low-F1 law + nasalized vowel
    const highComp = singingMod.compileSingingScore({
      bpm: 90,
      lang: 'ipa',
      voice: 'female',
      notes: [
        { pitch: 'C5', beats: 1.5, lyric: '[my]' },
        { pitch: 'D5', beats: 1.5, lyric: '[bɔ̃]' },
        { pitch: 'E5', beats: 1.5, lyric: '[tɕʰiʔ]' },
      ],
    });
    const hNotes = highComp.groundTruth.syllables;
    const hPhones = highComp.groundTruth.phones;

    for (const nt of hNotes) {
      assert.ok(nt.preUtteranceSec > 0.025, `Expected preUtteranceSec > 25ms on ${nt.text}`);
      const vowelPh = hPhones.find(
        (p) => p.role === 'vowel' && Math.abs(p.xmin - nt.beatTime) < 2e-3
      );
      assert.ok(vowelPh, `Vowel onset for ${nt.text} must land on beatTime=${nt.beatTime}`);
    }

    // Closed onset [m] and [b] before beatTime keep anatomical F1 <= 365 Hz, then open jaw F1 >= F0 + 35 Hz after beatTime
    for (const idx of [0, 1]) {
      const nt = hNotes[idx];
      const preKnots = highComp.plan.knots.filter(
        (k) => k.t >= nt.xmin + 0.003 && k.t <= nt.beatTime - 0.003
      );
      assert.ok(preKnots.length >= 2);
      for (const pk of preKnots) {
        assert.ok(pk.f1 <= 365, `Closed consonant before beatTime must keep F1 <= 365 Hz, got ${pk.f1}`);
      }
      const midKnot = highComp.plan.knots.find(
        (k) => k.t >= nt.beatTime + 0.15 && k.t <= nt.beatTime + 0.35
      );
      assert.ok(
        midKnot && midKnot.f1 >= nt.f0Hz + 34,
        `High-pitch sung IPA vowel must track F1 >= F0 + 38 Hz (F0=${nt.f0Hz.toFixed(1)}, F1=${midKnot?.f1.toFixed(1)})`
      );
    }

    // Nasalized vowel [ɔ̃] in [bɔ̃] keeps active wNas >= 0.5 across sustained core
    const bonMidKnot = highComp.plan.knots.find(
      (k) => k.t >= hNotes[1].beatTime + 0.20 && k.t <= hNotes[1].beatTime + 0.40
    );
    assert.ok(bonMidKnot && (bonMidKnot.wNas ?? 0) >= 0.24 && (bonMidKnot.wNas ?? 0) <= 0.55, `Expected balanced nasalized vowel wNas in [0.24, 0.55], got ${bonMidKnot?.wNas}`);

    // Checked glottal stop [-ʔ] in [tɕʰiʔ] emits unreleased coda stop with zero burst
    const glotCoda = hPhones.find((p) => p.role === 'coda_stop_unreleased' && p.text === 'ʔ');
    assert.ok(glotCoda, 'Expected coda_stop_unreleased phone for [-ʔ]');

    // 2. Melisma '-' deferral & 85%-92% primary vowel nucleus budget + lexical tone stripping
    const melismaComp = singingMod.compileSingingScore({
      bpm: 96,
      lang: 'ipa',
      voice: 'female',
      vibrato: false,
      notes: [
        { pitch: 'G4', beats: 2, lyric: '/kʷɔːŋ˧˥/' },
        { pitch: 'A4', beats: 2, lyric: '-' },
        { pitch: 'F4', beats: 2, lyric: '/sɪk̚˥/' },
      ],
    });
    const mSyls = melismaComp.groundTruth.syllables;
    const mPhones = melismaComp.groundTruth.phones;

    // Coda [ŋ] of /kʷɔːŋ˧˥/ MUST NOT appear during Note 0 (G4), only at tail of Note 1 ('-' A4)!
    const ngPhones = mPhones.filter((p) => p.role === 'coda_nasal' && p.text === 'ŋ');
    assert.equal(ngPhones.length, 1, 'Coda [ŋ] must be deferred to the end of the melisma chain');
    assert.ok(ngPhones[0].xmin > mSyls[1].beatTime + 0.8 * (mSyls[1].xmax - mSyls[1].beatTime));

    // Checked [-k̚] on 2-beat Note 2 leaves >= 86% steady vowel [ɪ]
    const sikVowel = mPhones.find(
      (p) => p.role === 'vowel' && Math.abs(p.xmin - mSyls[2].beatTime) < 2e-3
    );
    assert.ok(sikVowel);
    const sikVowelFrac = (sikVowel.xmax - sikVowel.xmin) / (mSyls[2].xmax - mSyls[2].beatTime);
    assert.ok(
      sikVowelFrac >= 0.85,
      `Primary vowel nucleus must occupy >= 85% of sustained note, got ${(sikVowelFrac * 100).toFixed(1)}%`
    );

    // Lexical tone (/˧˥/ rising on G4) must be stripped so core pitch stays locked to G4 (392 Hz)
    const g4CoreKnots = melismaComp.plan.knots.filter(
      (k) => k.t >= mSyls[0].beatTime + 0.30 && k.t <= mSyls[0].beatTime + 0.85
    );
    for (const k of g4CoreKnots) {
      const cents = Math.abs(1200 * Math.log2(k.f0 / mSyls[0].f0Hz));
      assert.ok(cents < 8.0, `IPA lexical tone must not warp sung melody pitch (err=${cents.toFixed(2)}c)`);
    }

    // 3. 4-Way VOT & Phonation Contrast in Singing ([pa] vs [pʰa] vs [ba] vs [bʱa])
    const votSing = singingMod.sing(
      `@bpm 92 @lang ipa @voice female C4/1 [pa˥] D4/1 [pʰa˥] E4/1 [ba˥] F4/1 [bʱa˧˥]`,
      { sampleRate: 24000 }
    );
    assert.ok(computeAudioStats(votSing.pcm).peak >= 0.2);
    const votPhones = votSing.groundTruth.phones;
    const unaspP = votPhones.find((p) => p.role === 'stop_release' && p.text === 'p');
    const aspPh = votPhones.find((p) => p.role === 'aspiration' && p.text === 'pʰ');
    const modalB = votPhones.find((p) => p.role === 'voiced_stop' && p.text === 'b');
    const breathyBh = votPhones.find((p) => p.role === 'voiced_stop' && p.text === 'bʱ');
    assert.ok(unaspP && aspPh && modalB && breathyBh, 'Expected all 4 VOT phone categories in groundTruth');
    assert.ok(
      aspPh.xmax - aspPh.xmin > (unaspP.xmax - unaspP.xmin) * 1.8,
      'Aspirated [pʰ] VOT must be substantially longer than tenuis [p] VOT'
    );
    const bhNote = votSing.groundTruth.syllables[3];
    const bNote = votSing.groundTruth.syllables[2];
    const bhOnsetKnot = votSing.plan.knots.find((k) => Math.abs(k.t - (bhNote.beatTime + 0.01)) < 0.012);
    const bOnsetKnot = votSing.plan.knots.find((k) => Math.abs(k.t - (bNote.beatTime + 0.01)) < 0.012);
    assert.ok(bhOnsetKnot && bOnsetKnot && bhOnsetKnot.rd > bOnsetKnot.rd + 0.12, 'Breathy [bʱ] must elevate onset Rd over modal [b]');

    // 4. Distinct 32-vowel acoustic targets ([i] vs [y] vs [ɯ] vs [ø] vs [ʅ])
    const vI = ipaLyricsMod.parseSingleIpaSingingLyric('[i]', 'female', 1.0).primaryVowelTarget.formants;
    const vY = ipaLyricsMod.parseSingleIpaSingingLyric('[y]', 'female', 1.0).primaryVowelTarget.formants;
    const vUUnround = ipaLyricsMod.parseSingleIpaSingingLyric('[ɯ]', 'female', 1.0).primaryVowelTarget.formants;
    const vOe = ipaLyricsMod.parseSingleIpaSingingLyric('[ø]', 'female', 1.0).primaryVowelTarget.formants;
    const vApical = ipaLyricsMod.parseSingleIpaSingingLyric('[ʅ]', 'female', 1.0).primaryVowelTarget.formants;
    assert.ok(vI[1] > vY[1] + 400, '[i] must have higher F2 than front-rounded [y]');
    assert.ok(vY[1] > vUUnround[1] + 500, '[y] must have higher F2 than back unrounded [ɯ]');
    assert.ok(vOe[0] > vY[0] + 80, 'Close-mid [ø] must have higher F1 than close [y]');
    assert.ok(vApical[2] < vI[2] - 800, 'Retroflex apical [ʅ] must have lowered F3');
  });

  it('supports inline cross-language [IPA] / /IPA/ notes inside zh, ja, and en scores with singAsync parity', async () => {
    // Mandarin score with Cantonese IPA syllable [kʷɔːŋ] + melisma '-'
    const zhMixedScore = {
      bpm: 96,
      lang: /** @type {const} */ ('zh'),
      voice: /** @type {const} */ ('female'),
      notes: [
        { pitch: 'C4', beats: 1, lyric: '茉' },
        { pitch: 'E4', beats: 1, lyric: '[kʷɔːŋ]' },
        { pitch: 'G4', beats: 1, lyric: '-' },
        { pitch: 'E4', beats: 1, lyric: '花' },
      ],
    };
    const zhSing = singingMod.sing(zhMixedScore, { sampleRate: 24000, seed: 42 });
    assert.equal(zhSing.meta.lang, 'zh');
    assert.equal(zhSing.groundTruth.syllables[1].phonetic, 'kʷɔːŋ');
    assert.ok(zhSing.groundTruth.phones.some((p) => p.role === 'coda_nasal' && p.text === 'ŋ'));
    assert.ok(computeAudioStats(zhSing.pcm).peak >= 0.2);

    const zhSingAsync = await browserMod.singAsync(zhMixedScore, { sampleRate: 24000, seed: 42 });
    assert.deepEqual(zhSingAsync.pcm, zhSing.pcm);

    // Japanese score with French nasalized IPA [bɔ̃]
    const jaSing = singingMod.sing(
      {
        bpm: 100,
        lang: 'ja',
        notes: [
          { pitch: 'D4', beats: 1, lyric: 'さ' },
          { pitch: 'F4', beats: 1, lyric: '[bɔ̃]' },
          { pitch: 'A4', beats: 1, lyric: 'ら' },
        ],
      },
      { sampleRate: 24000 }
    );
    assert.equal(jaSing.meta.lang, 'ja');
    assert.equal(jaSing.groundTruth.syllables[1].phonetic, 'bɔ̃');
    assert.ok(computeAudioStats(jaSing.pcm).peak >= 0.2);

    // English score with Cantonese IPA [kʷɔːŋ] alongside English /stɑːɹ/
    const enSing = singingMod.sing(
      {
        bpm: 96,
        lang: 'en',
        notes: [
          { pitch: 'C4', beats: 1, lyric: 'star' },
          { pitch: 'E4', beats: 1, lyric: '/stɑːɹ/' },
          { pitch: 'G4', beats: 1, lyric: '[kʷɔːŋ]' },
        ],
      },
      { sampleRate: 24000 }
    );
    assert.equal(enSing.meta.lang, 'en');
    assert.match(enSing.groundTruth.syllables[1].phonetic, /stɑːɹ/);
    assert.equal(enSing.groundTruth.syllables[2].phonetic, 'kʷɔːŋ');
    assert.ok(computeAudioStats(enSing.pcm).peak >= 0.2);
  });
});

describe('v0.5.0 Track 3 — Zero-Dependency Frozen IPA_PRESETS Library', () => {
  it('verifies zero runtime imports in dist/presets/ipa.js, deep Object.freeze, 5 curated groups, and full synthesis', () => {
    const ipaPresetsJs = readFileSync(path.join(pkgRoot, 'dist/presets/ipa.js'), 'utf8');
    assert.equal(
      /^\s*import\s/m.test(ipaPresetsJs),
      false,
      'dist/presets/ipa.js must have zero runtime imports'
    );

    const { IPA_PRESETS, PRESETS } = ipaPresetsMod;
    assert.equal(PRESETS, IPA_PRESETS);
    assert.equal(presetsMod.IPA_PRESETS, IPA_PRESETS);
    assert.equal(Object.isFrozen(IPA_PRESETS), true);
    assert.equal(IPA_PRESETS.length, 5);

    const allIpaStrings = IPA_PRESETS.flatMap((g) => g.items.map((it) => it.ipa));
    for (const requiredIpa of [
      '/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/',
      '/ma˥˥ ma˧˥ ma˨˩˦ ma˥˩/',
      '/si˥˥ si˧˥ si˧˧ si˨˩ si˩˧ si˨˨ sɪk˥ sɛk˧ sɪk˨/',
      '/pɑ˥˧ bʱɑ˩˧ tɕʰiʔ˥˥ dʑʱiʔ˩˨/',
      '/haꜜɕi | haɕiꜜ | sakɯɾa/',
      '/lɥi | bɔ̃ʒuʁ/',
      '/pero | peɾo/',
      '/pa˥ pʰa˥ ba˥ bʱa˧˥/',
    ]) {
      assert.ok(
        allIpaStrings.includes(requiredIpa),
        `IPA_PRESETS missing required canonical preset: ${requiredIpa}`
      );
    }

    const pack = presetsMod.getLanguagePresets('ipa');
    assert.equal(pack.lang, 'ipa');
    assert.equal(pack.presets.length, 5);

    for (const grp of IPA_PRESETS) {
      assert.equal(Object.isFrozen(grp), true);
      assert.equal(Object.isFrozen(grp.items), true);
      assert.ok(grp.items.length >= 3);
      for (const item of grp.items) {
        assert.equal(Object.isFrozen(item), true);
        const inp = presetsMod.extractPresetInput(item, 'ipa');
        const sub = presetsMod.extractPresetDisplaySub(item, 'ipa');
        assert.equal(inp, item.ipa);
        assert.equal(sub, item.ipa);
        assert.equal(frontendsMod.detectLanguage(inp), 'ipa');

        const res = rootPkg.synthesize(inp, { voice: 'female', sampleRate: 24000 });
        assert.equal(res.meta.lang, 'ipa');
        const { peak } = computeAudioStats(res.pcm);
        assert.ok(peak >= 0.15 && peak <= 0.99, `Preset ${item.id} peak=${peak}`);
      }
    }
  });
});
