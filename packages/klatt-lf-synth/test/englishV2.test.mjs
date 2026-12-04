import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';

const s4EnglishUrl = new URL('../dist-s4/frontends/english.js', import.meta.url);
const s4PresetsUrl = new URL('../dist-s4/presets/english.js', import.meta.url);
const distEnglishUrl = new URL('../dist/frontends/english.js', import.meta.url);
const distPresetsUrl = new URL('../dist/presets/english.js', import.meta.url);

const useS4 = existsSync(s4EnglishUrl) && existsSync(s4PresetsUrl);
const englishEntryUrl = useS4 ? s4EnglishUrl : distEnglishUrl;
const presetsEntryUrl = useS4 ? s4PresetsUrl : distPresetsUrl;

/** @type {typeof import('../src/frontends/english.js')} */
const englishMod = await import(englishEntryUrl.href);
/** @type {typeof import('../src/presets/english.js')} */
const presetsMod = await import(presetsEntryUrl.href);

const {
  ENGLISH_VOWEL_FORMANTS,
  VOWEL_FORMANTS,
  ENGLISH_LEXICON,
  registerEnglishG2P,
  clearEnglishG2P,
  getEnglishG2P,
  parseEnglishSequence,
  compileEnglishUtterance,
  compileUtterance,
} = englishMod;

const {
  ENGLISH_PRESETS,
  PRESETS,
  ENGLISH_PRACTICE_BANK,
  PRACTICE_BANK,
} = presetsMod;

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
 * @param {import('klatt-lf-synth/dsp').SynthesisCurves} curves
 * @param {'f0' | 'f1' | 'f2' | 'f3'} key
 * @param {number} t0
 * @param {number} t1
 */
function meanCurveInRange(curves, key, t0, t1) {
  let sum = 0;
  let cnt = 0;
  for (let i = 0; i < curves.times.length; i++) {
    const t = curves.times[i];
    if (t >= t0 && t <= t1) {
      sum += curves[key][i];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

/**
 * @param {import('../src/frontends/english.js').EnglishGroundTruth} gt
 * @param {number} planDuration
 * @param {string} label
 */
function assertStrictGroundTruth(gt, planDuration, label) {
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

  const audibleLabels = phones.filter((p) => p.role !== 'silence').map((p) => p.text);
  assert.deepEqual(
    targetGuide.segments.map((s) => s.label),
    audibleLabels,
    `${label}: targetGuide.segments mismatch`
  );

  /** @type {number[]} */
  const interiorBounds = [];
  for (let i = 0; i < phones.length - 1; i++) {
    const t = phones[i].xmax;
    if (t > 0.002 && t < duration - 0.002) {
      if (interiorBounds.length === 0 || t - interiorBounds[interiorBounds.length - 1] > 0.001) {
        interiorBounds.push(t);
      }
    }
  }
  assert.equal(targetGuide.boundaryCount, interiorBounds.length, `${label}: boundaryCount mismatch`);
}

afterEach(() => {
  clearEnglishG2P();
});

describe('S4 English v0.2.0 — Modular TypeScript Frontend, Presets Extraction & Pluggable G2P', () => {
  it('decouples teaching presets into presets/english and keeps frontends/english free of quiz copy', () => {
    assert.equal(compileUtterance, compileEnglishUtterance);
    assert.equal(VOWEL_FORMANTS, ENGLISH_VOWEL_FORMANTS);
    assert.ok(ENGLISH_VOWEL_FORMANTS.female.IY && ENGLISH_VOWEL_FORMANTS.male.IY);
    assert.equal(typeof ENGLISH_LEXICON.hello, 'string');

    // Core frontend must NOT bundle runtime preset/practice constants
    assert.equal('ENGLISH_PRESETS' in englishMod, false);
    assert.equal('PRESETS' in englishMod, false);
    assert.equal('ENGLISH_PRACTICE_BANK' in englishMod, false);
    assert.equal('PRACTICE_BANK' in englishMod, false);
    const entryJs = readFileSync(englishEntryUrl, 'utf8');
    assert.equal(entryJs.includes('presets/english'), false, 'frontends/english.js must not import presets at runtime');

    // presets/english integrity
    assert.equal(PRESETS, ENGLISH_PRESETS);
    assert.equal(PRACTICE_BANK, ENGLISH_PRACTICE_BANK);
    assert.equal(ENGLISH_PRESETS.length, 6);
    for (const grp of ENGLISH_PRESETS) {
      assert.ok(grp.group.length > 0 && (grp.description?.length ?? 0) > 0);
      assert.ok(grp.items.length >= 3);
      for (const item of grp.items) {
        const comp = compileEnglishUtterance(item.ipa || item.text, { voice: 'female' });
        assertStrictGroundTruth(comp.groundTruth, comp.plan.duration, `preset:${item.id}`);
        const synth = synthesizeFromPlan(comp.plan, { sampleRate: 24000 });
        const { peak } = computeStats(synth.pcm);
        assert.ok(peak >= 0.2 && peak <= 0.99, `preset:${item.id} peak=${peak}`);
      }
    }

    for (const lvl of /** @type {const} */ (['L1', 'L2', 'L3'])) {
      assert.equal(ENGLISH_PRACTICE_BANK[lvl].length, 4);
      for (const quiz of ENGLISH_PRACTICE_BANK[lvl]) {
        assert.equal(quiz.level, lvl);
        const comp = compileEnglishUtterance(quiz, quiz.overrides);
        assertStrictGroundTruth(comp.groundTruth, comp.plan.duration, `quiz:${quiz.id}`);
      }
    }
  });

  it('supports direct IPA passthrough with stress, length, rhotics, dark [ɫ], and Maximal Onset syllabification', () => {
    /** @type {string[]} */
    const resolverCalls = [];
    registerEnglishG2P((w) => {
      resolverCalls.push(w);
      return 'P AE1 T';
    });

    const ipaPair = compileEnglishUtterance('/ˈʃiːp / ˈʃɪp/', { voice: 'female' });
    assert.equal(resolverCalls.length, 0, 'Explicit /.../ IPA must bypass external G2P resolver');
    assertStrictGroundTruth(ipaPair.groundTruth, ipaPair.plan.duration, 'ipa:sheep-ship');
    assert.deepEqual(
      ipaPair.groundTruth.phones.filter((p) => p.role !== 'silence').map((p) => p.text),
      ['ʃ', 'iː', 'p', 'ʃ', 'ɪ', 'p']
    );

    const multiSylIpa = parseEnglishSequence('/fəˈnɛtɪks/');
    assert.equal(resolverCalls.length, 0);
    assert.deepEqual(
      multiSylIpa.map((t) => t.arpabet),
      ['F AX0', 'N EH1', 'T IH0 K S']
    );

    const objIpa = compileEnglishUtterance({ ipa: '[ˈfiːɫ / ˈɹaɪt]', text: 'feel / right' });
    assertStrictGroundTruth(objIpa.groundTruth, objIpa.plan.duration, 'ipa:feel-right');
    assert.ok(objIpa.groundTruth.phones.some((p) => p.role === 'coda_lateral' && p.text === 'ɫ'));
    assert.ok(objIpa.groundTruth.phones.some((p) => p.role === 'sonorant_initial' && p.text === 'ɹ'));
  });

  it('supports direct ARPAbet passthrough including stress digits, DX alveolar flap, and pause slashes', () => {
    /** @type {string[]} */
    const resolverCalls = [];
    registerEnglishG2P((w) => {
      resolverCalls.push(w);
      return 'B AE1 D';
    });

    const arpaSeq = compileEnglishUtterance('SH IY1 P / W AO1 DX AXR0', { voice: 'male' });
    assert.equal(resolverCalls.length, 0, 'Uppercase ARPAbet sequence must bypass external G2P resolver');
    assertStrictGroundTruth(arpaSeq.groundTruth, arpaSeq.plan.duration, 'arpa:sheep-water');

    const audible = arpaSeq.groundTruth.phones.filter((p) => p.role !== 'silence');
    assert.deepEqual(
      audible.map((p) => p.text),
      ['ʃ', 'iː', 'p', 'w', 'ɔː', 'ɾ', 'ɚ']
    );
    assert.ok(audible.some((p) => p.role === 'tap' && p.text === 'ɾ'));

    const objArpa = parseEnglishSequence({ arpabet: 'B AH0 N AE1 N AH0', text: 'banana' });
    assert.deepEqual(
      objArpa.map((t) => t.arpabet),
      ['B AX0', 'N AE1', 'N AX0']
    );
  });

  it('resolves words via pluggable registerEnglishG2P (ARPAbet string/array & IPA string) and falls back cleanly on OOV', () => {
    assert.equal(getEnglishG2P(), null);

    /** @type {string[]} */
    const seen = [];
    /** @type {Record<string, string | readonly string[]>} */
    const customDict = {
      hello: 'HH AH0 L OW1',
      klatt: ['K', 'L', 'AE1', 'T'],
      phonetics: '/fəˈnɛtɪks/',
      cats: 'ˈkæts',
      US: 'Y UW1 EH1 S',
    };

    /** @param {string} word */
    const resolver = (word) => {
      seen.push(word);
      return Object.hasOwn(customDict, word) ? customDict[word] : undefined;
    };

    registerEnglishG2P(resolver);
    assert.equal(getEnglishG2P(), resolver);

    // 1. ARPAbet string override ('hello' default is HH EH0 L OW1; custom overrides to HH AX0 / L OW1)
    const helloToks = parseEnglishSequence('Hello');
    assert.deepEqual(seen, ['Hello', 'hello']);
    assert.deepEqual(
      helloToks.map((t) => t.arpabet),
      ['HH AX0', 'L OW1']
    );

    // 2. Case-sensitive direct hit ('US') + ARPAbet array ('Klatt' -> lowercase 'klatt') + IPA strings ('cats', 'phonetics')
    seen.length = 0;
    const mixedToks = parseEnglishSequence('US Klatt cats phonetics');
    assert.deepEqual(seen, ['US', 'Klatt', 'klatt', 'cats', 'phonetics']);
    assert.deepEqual(
      mixedToks.map((t) => t.arpabet),
      ['Y UW1', 'EH1 S', 'K L AE1 T', 'K AE1 T S', 'F AX0', 'N EH1', 'T IH0 K S']
    );

    // 3. OOV / null / undefined fallback to built-in lexicon, morphophonemic inflections, and rule G2P
    const fallbackSentence = compileEnglishUtterance(
      'Klatt banana wished oranges fable rotation 25',
      { voice: 'female' }
    );
    assertStrictGroundTruth(fallbackSentence.groundTruth, fallbackSentence.plan.duration, 'g2p-mixed-fallback');
    const synth = synthesizeFromPlan(fallbackSentence.plan, { sampleRate: 24000 });
    const { peak, rms } = computeStats(synth.pcm);
    assert.ok(peak >= 0.2 && peak <= 0.99);
    assert.ok(rms > 0.02);

    // 4. Clearing hook restores built-in lexicon ('hello' -> HH EH0 L OW1)
    clearEnglishG2P();
    assert.equal(getEnglishG2P(), null);
    assert.deepEqual(
      parseEnglishSequence('Hello').map((t) => t.arpabet),
      ['HH EH0', 'L OW1']
    );

    // registerEnglishG2P(null) also clears safely
    registerEnglishG2P(resolver);
    registerEnglishG2P(null);
    assert.equal(getEnglishG2P(), null);
  });

  it('renders physical acoustic contrasts: voiced vs voiceless fricatives, stop VOT aspiration vs /s/-cluster de-aspiration, and pre-fortis clipping', () => {
    // 1. Voiceless /s/ vs Voiced /z/ aerodynamic modulation & F0 voicing
    const sipZip = compileEnglishUtterance('sip / zip', { voice: 'female' });
    assertStrictGroundTruth(sipZip.groundTruth, sipZip.plan.duration, 'acoustic:sip-zip');

    const sPhone = sipZip.groundTruth.phones.find((p) => p.text === 's' && p.role === 'fricative');
    const zPhone = sipZip.groundTruth.phones.find((p) => p.text === 'z' && p.role === 'voiced_fricative');
    assert.ok(sPhone && zPhone, 'Expected both voiceless /s/ and voiced /z/ onset phones');

    const fricCons = sipZip.plan.consonants.filter((c) => c.kind === 'fricative');
    assert.equal(fricCons.length, 2);
    assert.equal(fricCons[0].voiceMod, 0);
    assert.ok(Number(fricCons[1].voiceMod) >= 0.8, 'Voiced fricative /z/ must enable voiceMod >= 0.8');

    const sipZipSynth = synthesizeFromPlan(sipZip.plan, { sampleRate: 24000 });
    const sF0 = meanCurveInRange(sipZipSynth.curves, 'f0', sPhone.xmin + 0.015, sPhone.xmax - 0.015);
    const zF0 = meanCurveInRange(sipZipSynth.curves, 'f0', zPhone.xmin + 0.015, zPhone.xmax - 0.015);
    assert.equal(sF0, 0, 'Voiceless /s/ must have F0 = 0');
    assert.ok(zF0 > 160, `Voiced /z/ must maintain modal F0 > 160 Hz, got ${zF0}`);

    // 2. Stressed aspirated [pʰ] vs post-/s/ de-aspirated [p] vs voiced [b]
    const pieSpyBuy = compileEnglishUtterance('pie / spy / buy', { voice: 'male' });
    assertStrictGroundTruth(pieSpyBuy.groundTruth, pieSpyBuy.plan.duration, 'acoustic:pie-spy-buy');

    const pAsp = pieSpyBuy.groundTruth.phones.find((p) => p.text === 'pʰ' && p.role === 'aspiration');
    const pUnasp = pieSpyBuy.groundTruth.phones.find((p) => p.text === 'p' && p.role === 'stop_release');
    const bVoiced = pieSpyBuy.groundTruth.phones.find((p) => p.text === 'b' && p.role === 'voiced_stop');
    assert.ok(pAsp && pUnasp && bVoiced, 'Expected aspirated [pʰ], de-aspirated [p], and voiced [b]');

    const votAsp = pAsp.xmax - pAsp.xmin;
    const votUnasp = pUnasp.xmax - pUnasp.xmin;
    assert.ok(votAsp > 0.055, `Stressed [pʰ] VOT should exceed 55 ms, got ${(votAsp * 1000).toFixed(1)} ms`);
    assert.ok(votUnasp < 0.025, `Post-/s/ [p] VOT should be < 25 ms, got ${(votUnasp * 1000).toFixed(1)} ms`);
    assert.ok(votAsp > votUnasp * 2.8, '[pʰ] VOT must be > 2.8x post-/s/ [p] VOT');

    // 3. Pre-fortis clipping: vowel in 'bead' significantly longer than in 'beat'
    const beatBead = compileEnglishUtterance('beat / bead', { voice: 'female' });
    assertStrictGroundTruth(beatBead.groundTruth, beatBead.plan.duration, 'acoustic:beat-bead');
    const vowels = beatBead.groundTruth.phones.filter((p) => p.role === 'vowel');
    assert.equal(vowels.length, 2);
    const beatVowelDur = vowels[0].xmax - vowels[0].xmin;
    const beadVowelDur = vowels[1].xmax - vowels[1].xmin;
    assert.ok(
      beadVowelDur > beatVowelDur * 1.35,
      `Expected pre-voiced vowel lengthening > 1.35x (${beadVowelDur.toFixed(3)}s vs ${beatVowelDur.toFixed(3)}s)`
    );
  });
});
