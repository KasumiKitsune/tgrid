import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { synthesizeToWav } from 'klatt-lf-synth';
import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';
import {
  ENGLISH_LEXICON,
  compileEnglishUtterance,
  parseEnglishSequence,
} from 'klatt-lf-synth/frontends/english';
import {
  annotateEnglishProsody,
  evalEnglishPitchContour,
} from '../dist/frontends/english/prosody.js';

/**
 * Compute mean positive curve value within [t0, t1].
 * @param {import('klatt-lf-synth/dsp').SynthesisCurves} curves
 * @param {'f0' | 'f1' | 'f2' | 'f3'} key
 * @param {number} t0
 * @param {number} t1
 */
function meanPositiveCurve(curves, key, t0, t1) {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < curves.times.length; i++) {
    const t = curves.times[i];
    if (t >= t0 && t <= t1 && curves[key][i] > 0) {
      sum += curves[key][i];
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

describe('English Prosody, Pierrehumbert Intonation, Function-Word Reduction & Expanded G2P', () => {
  it('assigns natural prosodic pause hierarchy across commas, slashes, semicolons, periods, and questions', () => {
    const toks = parseEnglishSequence('Sheep, ship / pool; light. Are you ready? Yes!');
    const pauses = toks.filter((t) => t.kind === 'pause').map((t) => t.durationSec ?? 0);
    assert.equal(pauses.length, 5);

    const [commaSec, slashSec, semiSec, periodSec, questionSec] = pauses;
    assert.ok(commaSec >= 0.23 && commaSec <= 0.27, `Comma pause out of range: ${commaSec}`);
    assert.ok(slashSec >= 0.23 && slashSec <= 0.27, `Slash pause out of range: ${slashSec}`);
    assert.ok(semiSec > slashSec && semiSec < periodSec, `Semicolon pause should be intermediate: ${semiSec}`);
    assert.ok(periodSec >= 0.32 && periodSec <= 0.38, `Period pause out of range: ${periodSec}`);
    assert.ok(questionSec >= 0.32 && questionSec <= 0.38, `Question pause out of range: ${questionSec}`);
    assert.ok(periodSec - commaSec >= 0.08, 'Major sentence boundary must exceed comma pause by >= 80 ms');
  });

  it('models Pierrehumbert intonation: low anacrusis, L+H* arched heads, sagging valleys, L-H% comma lift, H* L-L% fall, Wh-focus, and L* H-H% rise', () => {
    // 1. Hello world, nice to meet you.
    const helloToks = parseEnglishSequence('Hello world, nice to meet you.');
    annotateEnglishProsody(helloToks);
    const syls = helloToks.filter((t) => t.kind === 'syllable');
    assert.equal(syls.length, 7);

    // Anacrusis on 'He-' (HH AX0): soft low start [-1.2, -0.25] st
    const heMid = evalEnglishPitchContour(syls[0], 0.5, null).st;
    assert.ok(heMid >= -1.2 && heMid <= -0.25, `Expected low anacrusis on He-, got ${heMid.toFixed(2)} st`);

    // Pre-nuclear L+H* arch on '-lo': peaks around early-mid vowel above onset and end
    const loStart = evalEnglishPitchContour(syls[1], 0.0, heMid).st;
    const loPeak = evalEnglishPitchContour(syls[1], 0.38, heMid).st;
    const loEnd = evalEnglishPitchContour(syls[1], 1.0, heMid).st;
    assert.ok(loPeak > loStart + 0.8 && loPeak > loEnd + 0.6, 'Expected clear L+H* arch on -lo');

    // Comma continuation on 'world,' (L-H%): dips gently then lifts > +0.3 st instead of falling to bottom
    const worldDip = evalEnglishPitchContour(syls[2], 0.56, loEnd).st;
    const worldCommaEnd = evalEnglishPitchContour(syls[2], 0.92, loEnd).st;
    assert.ok(worldCommaEnd > worldDip + 0.6, 'Comma boundary on world, should exhibit L-H% continuation lift');
    assert.ok(worldCommaEnd > 0.2, `Comma boundary should not plunge low, got ${worldCommaEnd.toFixed(2)} st`);

    // Sagging transition on 'to' between 'nice' and nuclear 'meet'
    const nicePeak = evalEnglishPitchContour(syls[3], 0.38, null).st;
    const toValley = evalEnglishPitchContour(syls[4], 0.50, null).st;
    const meetPeak = evalEnglishPitchContour(syls[5], 0.35, toValley).st;
    const neighborMean = 0.5 * (nicePeak + meetPeak);
    assert.ok(
      neighborMean - toValley >= 1.4,
      `Expected sagging transition >= 1.4 st below neighboring peaks (${neighborMean.toFixed(2)} vs ${toValley.toFixed(2)})`
    );

    // Declarative final fall on 'you.' (L-L%): cleanly reaches < -2.2 st without creak
    assert.equal(syls[5].isNuclear, true, 'meet should carry nuclear accent before enclitic you');
    assert.equal(syls[6].isPostNuclear, true, 'you should be post-nuclear tail');
    const youEndSample = evalEnglishPitchContour(syls[6], 0.90, -0.5);
    assert.ok(youEndSample.st < -2.2, `Expected crisp L-L% declarative fall < -2.2 st, got ${youEndSample.st.toFixed(2)} st`);
    assert.equal(youEndSample.creak, 0, 'Expected zero raspy creak on post-nuclear tail');
    assert.ok(youEndSample.rdMod <= 0.05, `Expected low rdMod <= 0.05, got ${youEndSample.rdMod}`);

    // 2. Yes/No question (Are you ready?) vs Wh-question (Where are you going?)
    const ynComp = compileEnglishUtterance('Are you ready?', { voice: 'female' });
    const whComp = compileEnglishUtterance('Where are you going?', { voice: 'female' });
    const ynSyls = ynComp.tokens.filter((t) => t.kind === 'syllable');
    assert.ok(ynSyls.every((t) => t.inQuestionPhrase === true));
    assert.equal(ynSyls[0].arpabet, 'AA2 R');
    // Soft low-mid lead-in on clause-initial 'Are' (no abrupt high pitch peak)
    const areInitMidSt = evalEnglishPitchContour(ynSyls[0], 0.5, null).st;
    assert.ok(areInitMidSt >= -0.4 && areInitMidSt <= 0.5, `Expected gentle lead-in on clause-initial Are, got ${areInitMidSt.toFixed(2)} st`);

    assert.ok(whComp.tokens.filter((t) => t.kind === 'syllable').every((t) => !t.inQuestionPhrase && t.isWhQuestion));

    const ynSynth = synthesizeFromPlan(ynComp.plan, { sampleRate: 24000 });
    const ynVowels = ynComp.groundTruth.phones.filter((p) => p.role === 'vowel');
    const reaVowel = ynVowels[ynVowels.length - 2];
    const dyVowel = ynVowels[ynVowels.length - 1];
    const reaF0 = meanPositiveCurve(ynSynth.curves, 'f0', reaVowel.xmin + 0.01, reaVowel.xmax - 0.01);
    const dyF0 = meanPositiveCurve(ynSynth.curves, 'f0', dyVowel.xmin + 0.01, dyVowel.xmax - 0.025);
    const dyRiseSt = 12 * Math.log2(dyF0 / reaF0);
    assert.ok(dyRiseSt >= 2.0, `Expected Yes/No L* -> H-H% acoustic F0 rise >= 2.0 st, got ${dyRiseSt.toFixed(2)} st`);

    const whSynth = synthesizeFromPlan(whComp.plan, { sampleRate: 24000 });
    const whVowels = whComp.groundTruth.phones.filter((p) => p.role === 'vowel');
    const whereF0 = meanPositiveCurve(whSynth.curves, 'f0', whVowels[0].xmin + 0.01, whVowels[0].xmax - 0.01);
    const ingF0 = meanPositiveCurve(
      whSynth.curves,
      'f0',
      whVowels[whVowels.length - 1].xmin + 0.01,
      whVowels[whVowels.length - 1].xmax - 0.01
    );
    const whDropSt = 12 * Math.log2(whereF0 / ingF0);
    assert.ok(whDropSt >= 3.5, `Expected Wh-question initial focus -> terminal fall >= 3.5 st, got ${whDropSt.toFixed(2)} st`);
  });

  it('reduces function words in connected non-final positions while preserving clear "are" & citation forms', () => {
    // Isolated citation forms remain unreduced
    assert.deepEqual(parseEnglishSequence('Hello').map((t) => t.arpabet), ['HH EH0', 'L OW1']);
    assert.equal(parseEnglishSequence('to')[0].arpabet, 'T UW1');
    assert.equal(parseEnglishSequence('the')[0].arpabet, 'DH IY1');
    assert.equal(parseEnglishSequence('a')[0].arpabet, 'EY1');
    assert.equal(parseEnglishSequence('an')[0].arpabet, 'AE1 N');
    assert.equal(parseEnglishSequence('of')[0].arpabet, 'AH1 V');
    assert.equal(parseEnglishSequence('and')[0].arpabet, 'AE1 N D');
    assert.equal(parseEnglishSequence('for')[0].arpabet, 'F AO1 R');
    assert.equal(parseEnglishSequence('from')[0].arpabet, 'F R AH1 M');
    assert.equal(parseEnglishSequence('at')[0].arpabet, 'AE1 T');
    assert.equal(parseEnglishSequence('in')[0].arpabet, 'IH1 N');
    assert.equal(parseEnglishSequence('can')[0].arpabet, 'K AE1 N');
    assert.equal(parseEnglishSequence('that')[0].arpabet, 'DH AE1 T');
    assert.equal(parseEnglishSequence('are')[0].arpabet, 'AA1 R');

    // Connected phrase: 'Hello' -> HH AX0 L OW1; prevocalic vs preconsonantal 'to' & 'the'
    const helloWorld = parseEnglishSequence('Hello world');
    assert.deepEqual(helloWorld.slice(0, 2).map((t) => t.arpabet), ['HH AX0', 'L OW1']);

    const toTheCtx = parseEnglishSequence('to go to apple to university to hour');
    const toForms = toTheCtx.filter((t) => t.word === 'to').map((t) => t.arpabet);
    assert.deepEqual(toForms, ['T AX0', 'T UW0', 'T AX0', 'T UW0']);

    const theCtx = parseEnglishSequence('the book the apple the university the hour');
    const theForms = theCtx.filter((t) => t.word === 'the').map((t) => t.arpabet);
    assert.deepEqual(theForms, ['DH AX0', 'DH IY0', 'DH AX0', 'DH IY0']);

    // Uncontracted 'are' retains open [ɑ] + [ɹ] across clause-initial, post-Wh, post-pronoun, and post-plural contexts
    assert.equal(parseEnglishSequence('Are they here?')[0].arpabet, 'AA2 R');
    assert.equal(parseEnglishSequence('Where are you going?')[1].arpabet, 'AA2 R');
    assert.equal(parseEnglishSequence('You are right.')[1].arpabet, 'AA2 R');
    assert.deepEqual(parseEnglishSequence('How are you?').map((t) => t.arpabet), ['HH AW1', 'AA1 R', 'Y UW0']);
    assert.equal(parseEnglishSequence('The books are on the table.')[2].arpabet, 'AA0 R');

    // Clause-final stranded preposition remains strong ('from' -> F R AH1 M)
    const stranded = parseEnglishSequence('Where are you from?');
    assert.equal(stranded[stranded.length - 1].arpabet, 'F R AH1 M');
  });

  it('expands ENGLISH_LEXICON (+300 words & DX flaps) and upgrades OOV G2P without breaking legacy regressions', () => {
    const lexSize = Object.keys(ENGLISH_LEXICON).length;
    assert.ok(lexSize >= 900, `Expected >= 900 lexicon entries, got ${lexSize}`);

    const requiredWords = [
      'people', 'water', 'little', 'better', 'city', 'nature', 'future', 'question',
      'language', 'science', 'beautiful', 'comfortable', 'system', 'problem',
      'different', 'important', 'family', 'music', 'idea', 'really', 'actually',
      'usually', 'rhythm', 'choir', 'colonel',
    ];
    for (const w of requiredWords) {
      assert.ok(Object.hasOwn(ENGLISH_LEXICON, w), `Missing "${w}" in ENGLISH_LEXICON`);
      const wav = synthesizeToWav(w, { lang: 'en', voice: 'female', sampleRate: 24000 });
      assert.ok(wav.wav.byteLength > 4000, `${w}: WAV output unexpectedly small`);
    }

    // American English intervocalic DX flaps on water, better, little, city
    for (const flapWord of ['water', 'better', 'little', 'city']) {
      const comp = compileEnglishUtterance(flapWord, { voice: 'male' });
      assert.ok(
        comp.groundTruth.phones.some((p) => p.role === 'tap' && p.text === 'ɾ'),
        `Expected alveolar flap [ɾ] in "${flapWord}"`
      );
    }

    // OOV orthographic G2P patterns: -ture, -sure, -cious/-tious, -igh, -alk, soft c/g, compounds
    assert.ok(parseEnglishSequence('capture').some((t) => t.arpabet?.includes('CH AXR0')));
    assert.ok(parseEnglishSequence('composure').some((t) => t.arpabet?.includes('ZH AXR0')));
    assert.equal(parseEnglishSequence('spacious')[0].arpabet, 'S P EY1');
    assert.equal(parseEnglishSequence('ambitious')[1].stress, 1);
    assert.equal(parseEnglishSequence('thigh')[0].arpabet, 'TH AY1');
    assert.equal(parseEnglishSequence('chalk')[0].arpabet, 'CH AO1 K');
    assert.ok(parseEnglishSequence('magic').some((t) => t.arpabet?.includes('JH')));
    assert.ok(parseEnglishSequence('bigger').some((t) => t.arpabet?.includes('G AXR0')));
    assert.equal(parseEnglishSequence('scene')[0].arpabet, 'S IY1 N');

    // Strict legacy regressions
    assert.equal(parseEnglishSequence('3')[0].arpabet, 'TH R IY1');
    assert.equal(
      parseEnglishSequence('25').map((t) => t.arpabet).join(' '),
      'T W EH1 N T IY0 F AY1 V'
    );
    for (const oov of ['fable', 'riddle', 'maple', 'plunge']) {
      const toks = parseEnglishSequence(oov);
      assert.ok(!toks.some((t) => t.nucleus === 'EH'), `${oov} must not read silent-e as EH`);
    }
    const rot = parseEnglishSequence('rotation');
    assert.equal(rot[rot.length - 2].stress, 1);
  });
});
