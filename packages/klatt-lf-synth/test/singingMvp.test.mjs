import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parsePitchToMidi,
  midiToHz,
  parseSingingDsl,
  tuneSingingFormants,
  compileSingingScore,
  sing,
  singToWav,
} from 'klatt-lf-synth/singing';

test('pitchParser & parseSingingDsl: scientific pitch, Jianpu degrees, rests, breath, and directives', () => {
  assert.equal(parsePitchToMidi('C4'), 60);
  assert.equal(parsePitchToMidi('A4'), 69);
  assert.equal(parsePitchToMidi('F#4'), 66);
  assert.equal(parsePitchToMidi('Eb5'), 75);
  assert.equal(parsePitchToMidi('R'), null);
  assert.equal(parsePitchToMidi(0), null);
  assert.ok(Math.abs(midiToHz(69) - 440.0) < 1e-6);

  // Jianpu with key = Eb4 (63)
  assert.equal(parsePitchToMidi('1', 63), 63);
  assert.equal(parsePitchToMidi('5', 63), 70);
  assert.equal(parsePitchToMidi("1'", 63), 75);
  assert.equal(parsePitchToMidi('7,', 63), 62);

  const score = parseSingingDsl(`
    @bpm 88 @lang zh @voice female_warm @style ballad @key C4
    3/1 好  3/0.5 一  5/0.5 朵 | 0/0.5 换气  1'/1 花
  `);
  assert.equal(score.bpm, 88);
  assert.equal(score.lang, 'zh');
  assert.equal(score.voice, 'female_warm');
  assert.equal(score.style, 'ballad');
  assert.equal(score.notes.length, 5);
  assert.equal(score.notes[0].pitch, 64); // E4
  assert.equal(score.notes[3].pitch, null);
  assert.equal(score.notes[3].breath, true);
  assert.equal(score.notes[4].pitch, 72); // C5
});

test('P-Center pre-utterance beat alignment & non-uniform sub-syllable stretching (85%+ vowel nucleus)', () => {
  const compiled = compileSingingScore(`
    @bpm 100 @lang zh @voice female
    C4/1 春  D4/1 香  E4/4 光  F4/1 -  E4/2 -
  `);
  const notes = compiled.groundTruth.syllables;
  assert.equal(notes.length, 5);

  // Beat spacing at 100 BPM = 0.600 s per beat
  const b0 = notes[0].beatTime;
  assert.ok(Math.abs(notes[1].beatTime - (b0 + 0.6)) < 1e-5);
  assert.ok(Math.abs(notes[2].beatTime - (b0 + 1.2)) < 1e-5);

  // Initial consonants ('ch' in 春, 'x' in 香, 'g' in 光) must start strictly BEFORE `beatTime`!
  for (let i = 0; i < 3; i++) {
    assert.ok(notes[i].preUtteranceSec > 0.03, `Note ${i} should have pre-utterance consonant lead`);
    assert.ok(Math.abs(notes[i].xmin - (notes[i].beatTime - notes[i].preUtteranceSec)) < 1e-3);
  }

  // Melisma ('光' across E4 -> F4 -> E4): nasal coda 'ŋ' must ONLY appear at the end of the LAST melisma note!
  const codaPhones = compiled.groundTruth.phones.filter((p) => p.role === 'coda_nasal');
  assert.equal(codaPhones.length, 3, 'Expected nasal coda on 春 (-n), 香 (-ng), and only once at end of 光 melisma chain');
  const guangCoda = codaPhones[2];
  assert.ok(
    guangCoda.xmin > notes[4].beatTime + 0.8,
    'Melisma nasal coda must be deferred to the tail of the final melisma note'
  );
  const guangCodaDur = guangCoda.xmax - guangCoda.xmin;
  assert.ok(guangCodaDur <= 0.11, `Nasal coda must be capped <= 110 ms even on 7-beat melisma, got ${guangCodaDur}`);
});

test('Saitou 2nd-order F0 dynamics, delayed progressive vibrato, and high-pitch F1-F0 resonance tuning', () => {
  // High E5 (659.25 Hz) on close front vowel /i/ ('丽')
  const f1Untuned = tuneSingingFormants({
    baseFormants: [310, 2790, 3470, 4210],
    f0Hz: 659.25,
    dynamics: 0.75,
    gender: 'female',
    style: 'pop',
    f1Tracking: false,
  });
  const f1Tuned = tuneSingingFormants({
    baseFormants: [310, 2790, 3470, 4210],
    f0Hz: 659.25,
    dynamics: 0.75,
    gender: 'female',
    style: 'pop',
    f1Tracking: true,
  });
  assert.ok(f1Untuned[0] < 360, 'Untuned /i/ F1 stays near ~320 Hz below E5 (659 Hz)');
  assert.ok(f1Tuned[0] > 685 && f1Tuned[0] < 740, `Tuned /i/ F1 should track above E5 (~697 Hz), got ${f1Tuned[0]}`);
  assert.ok(f1Tuned[1] < f1Untuned[1], 'Open-jaw tuning should naturally relax extreme /i/ F2');

  // Synthesize sustained A4 -> E5 leap and verify smooth F0 overshoot + late vibrato emergence
  const res = sing(`@bpm 80 @lang zh @voice female  A4/1 美  E5/3 丽`, { sampleRate: 24000 });
  assert.equal(res.sampleRate, 24000);
  assert.ok(res.pcm.length > 24000 * 2.5);

  const note2Beat = res.groundTruth.syllables[1].beatTime;
  const targetE5 = midiToHz(76); // 659.255 Hz
  const earlyWindowF0 = [];
  const lateWindowF0 = [];
  for (let i = 0; i < res.curves.times.length; i++) {
    const t = res.curves.times[i];
    const f0 = res.curves.f0[i];
    if (f0 <= 0) continue;
    if (t >= note2Beat + 0.04 && t <= note2Beat + 0.18) earlyWindowF0.push(f0);
    if (t >= note2Beat + 0.55 && t <= note2Beat + 1.65) lateWindowF0.push(f0);
  }
  const maxEarlyCents = 1200 * Math.log2(Math.max(...earlyWindowF0) / targetE5);
  assert.ok(maxEarlyCents > 2 && maxEarlyCents < 45, `Expected gentle Saitou overshoot (2..45 cents), got ${maxEarlyCents.toFixed(1)}`);

  const lateMin = Math.min(...lateWindowF0);
  const lateMax = Math.max(...lateWindowF0);
  const vibPeakToPeakCents = 1200 * Math.log2(lateMax / lateMin);
  assert.ok(
    vibPeakToPeakCents > 28 && vibPeakToPeakCents < 95,
    `Expected progressive vibrato ~35-80 cents p2p on sustained note, got ${vibPeakToPeakCents.toFixed(1)}`
  );
});

test('Japanese singing: pitched moraic nasal ん, sokuon っ closure beat, and exact 24kHz WAV header', () => {
  const wavOut = singToWav(
    `@bpm 96 @lang ja @voice female_warm @style ballad
     G4/1 れ  A4/1 ん  B4/1 げ  0/0.5 っ  C5/1.5 きゃ`,
    { sampleRate: 24000 }
  );
  const dv = new DataView(wavOut.wav.buffer, wavOut.wav.byteOffset, wavOut.wav.byteLength);
  assert.equal(dv.getUint32(24, true), 24000, 'WAV header sampleRate must be exact 24000 Hz');
  assert.ok(wavOut.textGrid.includes('Object class = "TextGrid"'));
  assert.ok(wavOut.tsv.includes('\tŋ\n'), 'ん before げ [g] must assimilate to velar [ŋ] and export to TSV');

  // Verify moraic nasal ん carries pitched A4 (~440 Hz)
  const nSyl = wavOut.groundTruth.syllables[1];
  const midT = 0.5 * (nSyl.beatTime + nSyl.xmax);
  const idx = wavOut.curves.times.findIndex((t) => t >= midT);
  const nF0 = wavOut.curves.f0[idx];
  const errCents = Math.abs(1200 * Math.log2(nF0 / 440.0));
  assert.ok(errCents < 25, `Moraic nasal ん must sustain A4 (440 Hz) within 25 cents, got ${nF0} Hz (${errCents.toFixed(1)} cents)`);
});
