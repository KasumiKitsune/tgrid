import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectSingingLanguage,
  parseSingingDsl,
  compileSingingScore,
  sing,
  singToWav,
} from 'klatt-lf-synth/singing';

test('Language auto-detection & @lang en DSL: English words/clusters/IPA vs Mandarin Pinyin & Japanese Romaji', () => {
  const enDsl = parseSingingDsl(`
    @bpm 96 @lang en @voice female @style pop
    C4/1 Twinkle  C4/1 +  G4/2 /stɑːɹ/
  `);
  assert.equal(enDsl.lang, 'en');
  assert.equal(enDsl.notes.length, 3);
  assert.equal(enDsl.notes[1].lyric, '+');
  assert.equal(enDsl.notes[2].lyric, '/stɑːɹ/');

  // Auto-detect common English lyrics & closed-syllable words
  for (const word of ['star', 'world', 'night', 'twinkle', 'love']) {
    assert.equal(
      detectSingingLanguage([{ lyric: word }]),
      'en',
      `Expected "${word}" to auto-detect as 'en'`
    );
  }
  assert.equal(
    detectSingingLanguage([{ lyric: 'up' }, { lyric: 'above' }, { lyric: '+' }, { lyric: 'the' }, { lyric: 'sky' }]),
    'en'
  );
  assert.equal(detectSingingLanguage([{ lyric: 'S K AY1' }]), 'en');
  assert.equal(detectSingingLanguage([{ lyric: '/ˈdaɪ.mənd/' }]), 'en');

  // Must NOT misclassify Mandarin Pinyin or Japanese Romaji as 'en'
  assert.equal(
    detectSingingLanguage([{ lyric: 'chun' }, { lyric: 'guang' }, { lyric: 'xing' }]),
    'zh',
    'Toneless Mandarin Pinyin (chun, guang, xing) must stay zh'
  );
  assert.equal(
    detectSingingLanguage([{ lyric: 'mo4' }, { lyric: 'li4' }, { lyric: 'hua1' }]),
    'zh'
  );
  assert.equal(
    detectSingingLanguage([{ lyric: 'sakura' }]),
    'ja',
    'Japanese Romaji "sakura" must auto-detect as ja'
  );
  assert.equal(
    detectSingingLanguage([{ lyric: 'sa' }, { lyric: 'ku' }, { lyric: 'ra' }]),
    'ja'
  );
});

test('Multi-syllable "+" continuation, split syllables, and /IPA/ + ARPAbet inputs', () => {
  const compiled = compileSingingScore(`
    @bpm 96 @lang en @voice female
    C4/1 twinkle  C4/1 +  G4/1 wonder  G4/1 +  A4/1 above  A4/1 +  F4/1 diamond  F4/1 +
  `);
  const syls = compiled.groundTruth.syllables;
  assert.equal(syls.length, 8);

  // twinkle + -> twɪŋ + kəɫ
  assert.match(syls[0].phonetic, /wɪŋ/);
  assert.match(syls[1].phonetic, /kəɫ/);
  // wonder + -> wʌn + dɚ
  assert.match(syls[2].phonetic, /wʌn/);
  assert.match(syls[3].phonetic, /dɚ/);
  // above + -> ə + bʌv
  assert.equal(syls[4].phonetic, 'ə');
  assert.match(syls[5].phonetic, /bʌv/);
  // diamond + (2 notes) -> daɪ + mənd (never drops final syllable!)
  assert.match(syls[6].phonetic, /daɪ/);
  assert.match(syls[7].phonetic, /mənd/);

  // 3-note "diamond + +" preserves all 3 syllables (daɪ + ə + mənd)
  const dia3 = compileSingingScore(`@bpm 96 @lang en F4/1 diamond F4/1 + E4/1 +`);
  assert.equal(dia3.groundTruth.syllables.length, 3);
  assert.match(dia3.groundTruth.syllables[0].phonetic, /daɪ/);
  assert.equal(dia3.groundTruth.syllables[1].phonetic, 'ə');
  assert.match(dia3.groundTruth.syllables[2].phonetic, /mənd/);

  // Manual split-syllable words ("twin kle", "lit tle", "won der", "a bove", "dia mond") + /IPA/ + ARPAbet
  const splitComp = compileSingingScore({
    bpm: 96,
    lang: 'en',
    notes: [
      { pitch: 'C4', beats: 1, lyric: 'twin' },
      { pitch: 'C4', beats: 1, lyric: 'kle' },
      { pitch: 'D4', beats: 1, lyric: 'lit' },
      { pitch: 'D4', beats: 1, lyric: 'tle' },
      { pitch: 'E4', beats: 1, lyric: 'a', legato: false },
      { pitch: 'E4', beats: 1, lyric: 'bove' },
      { pitch: 'F4', beats: 1, lyric: 'dia' },
      { pitch: 'F4', beats: 1, lyric: 'mond' },
      { pitch: 'G4', beats: 1, lyric: '/stɑːɹ/' },
      { pitch: 'A4', beats: 1, lyric: 'S K AY1' },
    ],
  });
  const spSyls = splitComp.groundTruth.syllables;
  assert.equal(spSyls.length, 10);
  assert.match(spSyls[1].phonetic, /kəɫ/);
  assert.match(spSyls[3].phonetic, /ɾəɫ/);
  assert.match(spSyls[5].phonetic, /bʌv/);
  assert.match(spSyls[7].phonetic, /mənd/);
  assert.match(spSyls[8].phonetic, /stɑːɹ/);
  assert.match(spSyls[9].phonetic, /skaɪ/);
});

test('Onset clusters pre-utterance beat alignment, post-/s/ de-aspiration, and closed-consonant low-F1 law', () => {
  // High soprano pitch (C5–E5 = 523–659 Hz) testing clusters & closed consonants
  const compiled = compileSingingScore(`
    @bpm 90 @lang en @voice female
    C5/1 star  D5/1 sky  E5/1 spring  D5/1 bright  C5/1 moon  D5/1 love  E5/1 the  C5/1 zoo
  `);
  const notes = compiled.groundTruth.syllables;
  const phones = compiled.groundTruth.phones;

  for (const nt of notes) {
    assert.ok(nt.preUtteranceSec > 0.035, `Expected pre-utterance lead on "${nt.text}", got ${nt.preUtteranceSec}`);
    assert.ok(Math.abs(nt.xmin - (nt.beatTime - nt.preUtteranceSec)) < 1e-3);

    // Primary vowel onset must strictly land on `beatTime`!
    const vowelPh = phones.find(
      (p) => p.role === 'vowel' && Math.abs(p.xmin - nt.beatTime) < 2e-3
    );
    assert.ok(vowelPh, `Vowel onset for "${nt.text}" must align with beatTime=${nt.beatTime}`);
  }

  // Post-/s/ stops in "star", "sky", "spring" must be unaspirated ('t', 'k', 'p' with short VOT <= 16ms)
  const postSStops = phones.filter((p) => p.role === 'stop_release');
  assert.equal(postSStops.length, 3, 'Expected unaspirated stop_release (not aspiration) in star, sky, spring');
  assert.deepEqual(
    postSStops.map((p) => p.text),
    ['t', 'k', 'p']
  );
  for (const st of postSStops) {
    const votDur = st.xmax - st.xmin;
    assert.ok(votDur <= 0.017, `Post-/s/ VOT must stay short (~12ms, <=17ms), got ${(votDur * 1000).toFixed(1)}ms`);
  }

  // Closed-consonant low-F1 law on C5–E5 (523–659 Hz):
  // Voiced closed consonants (b, r, m, l, ð, z) before beatTime MUST keep anatomical F1 <= 365 Hz,
  // then open jaw to F1 >= F0 + 30 Hz once vowel starts after beatTime!
  for (const idx of [3, 4, 5, 6, 7]) {
    const nt = notes[idx];
    const preKnots = compiled.plan.knots.filter(
      (k) => k.t >= nt.xmin + 0.002 && k.t <= nt.beatTime - 0.002
    );
    assert.ok(preKnots.length >= 2, `Expected pre-utterance knots for "${nt.text}"`);
    for (const pk of preKnots) {
      assert.ok(
        pk.f1 <= 365.0,
        `Closed consonant in "${nt.text}" must NOT enable high-pitch F1 lift before beatTime (got F1=${pk.f1.toFixed(1)} Hz)`
      );
    }
    const midVowelKnot = compiled.plan.knots.find(
      (k) => k.t >= nt.beatTime + 0.12 && k.t <= nt.beatTime + 0.25
    );
    assert.ok(
      midVowelKnot && midVowelKnot.f1 > nt.f0Hz + 25.0,
      `Open vowel after beatTime on "${nt.text}" must track above F0=${nt.f0Hz} Hz, got F1=${midVowelKnot?.f1}`
    );
  }
});

test('86/14 diphthong & rhotic steady-core law (>= 82% primary nucleus) and melisma deferred offglide/coda', () => {
  // 1. Sustained diphthong "sky" (/skaɪ/) & rhotic "star" (/stɑːɹ/) on 2-beat notes
  const singleComp = compileSingingScore(`
    @bpm 96 @lang en @voice female
    D4/2 sky  0/0.5 R  D4/2 star
  `);
  const skyNote = singleComp.groundTruth.syllables[0];
  const starNote = singleComp.groundTruth.syllables[2];

  // Inspect knots inside "sky" [beatTime, xmax]: AY_1 has F1 ~850 Hz & F2 ~1445 Hz; AY_2 glides to F1 ~355, F2 ~2565
  const skyVowelKnots = singleComp.plan.knots.filter(
    (k) => k.t >= skyNote.beatTime + 0.035 && k.t <= skyNote.xmax - 0.010
  );
  const steadyAy1Knots = skyVowelKnots.filter((k) => k.f2 < 1680);
  const steadyRatio = steadyAy1Knots.length / skyVowelKnots.length;
  assert.ok(
    steadyRatio >= 0.84,
    `Diphthong "sky" primary nucleus AY_1 must occupy >= 82% of sustained note, got ${(steadyRatio * 100).toFixed(1)}%`
  );
  const endSkyKnot = skyVowelKnots[skyVowelKnots.length - 1];
  assert.ok(endSkyKnot.f2 > 2200, `Diphthong "sky" must glide to AY_2 (high F2) at tail, got F2=${endSkyKnot.f2.toFixed(0)}`);

  // Inspect "star": open AA keeps F3 > 2550 Hz for >= 80% of rime, dropping to R_CODA (< 1950 Hz) only at the end
  const starKnots = singleComp.plan.knots.filter(
    (k) => k.t >= starNote.beatTime + 0.035 && k.t <= starNote.xmax - 0.005
  );
  const openAaKnots = starKnots.filter((k) => k.f3 > 2550);
  const openAaRatio = openAaKnots.length / starKnots.length;
  assert.ok(
    openAaRatio >= 0.80,
    `Rhotic "star" must keep open AA resonance for >= 80% of long note, got ${(openAaRatio * 100).toFixed(1)}%`
  );
  const endStarKnot = starKnots[starKnots.length - 1];
  assert.ok(endStarKnot.f3 < 1950, `Rhotic "star" must depress F3 into R_CODA at tail, got F3=${endStarKnot.f3.toFixed(0)}`);

  // 2. Melisma chain: "night - -" (diphthong AY + coda -t across 3 notes)
  const melComp = compileSingingScore(`
    @bpm 100 @lang en @voice female
    D4/1.5 night  E4/1 -  C4/1.5 -
  `);
  const melSyls = melComp.groundTruth.syllables;
  assert.equal(melSyls.length, 3);
  assert.equal(melSyls[1].isMelisma, true);
  assert.equal(melSyls[2].isMelisma, true);

  // Notes 0 and 1 must stay 100% on open AY_1 (F2 < 1680 Hz) with ZERO coda phones before Note 2 tail!
  const earlyMelKnots = melComp.plan.knots.filter(
    (k) => k.t >= melSyls[0].beatTime + 0.04 && k.t <= melSyls[2].beatTime + 0.40
  );
  for (const k of earlyMelKnots) {
    assert.ok(
      k.f2 < 1680,
      `Melisma intermediate notes must stay locked on open AY_1 without premature AY_2 glide (t=${k.t.toFixed(3)}, F2=${k.f2.toFixed(0)})`
    );
  }
  const stopReleases = melComp.groundTruth.phones.filter((p) => p.role.startsWith('coda_stop'));
  assert.equal(stopReleases.length, 1, 'Coda -t must only be emitted once at the end of the melisma chain');
  assert.ok(
    stopReleases[0].xmin > melSyls[2].beatTime + 0.65,
    'Coda -t must be deferred to the tail of the final melisma note'
  );
});

test('Cross-beat Liaison ("up above", "like a", "in a") vs pre-consonantal unreleased & phrase-final codas', () => {
  const compiled = compileSingingScore(`
    @bpm 96 @lang en @voice female
    G4/1 up  G4/1 above  F4/1 +  F4/1 what  E4/1 you  D4/1 like  D4/1 a  C4/1 in  C4/1 a  D4/1.5 night
  `);
  const syls = compiled.groundTruth.syllables;
  const phones = compiled.groundTruth.phones;
  const liaisonEvents = compiled.groundTruth.events.filter((e) => e.kind === '连诵');

  // Expect 3 cross-beat liaisons: up->above [p], like->a [k], in->a [n]
  assert.equal(liaisonEvents.length, 3);

  // "up" (#0) hands '-p' to "above" (#1) pre-utterance:
  // "up" vowel spans the full [up.beatTime, up.xmax] without coda interruption, and "above" gets preUtteranceSec > 25ms!
  const upSyl = syls[0];
  const aboveSyl = syls[1];
  assert.ok(aboveSyl.preUtteranceSec >= 0.030, `"above" should receive resyllabified [p] pre-utterance, got ${aboveSyl.preUtteranceSec}`);
  const upVowel = phones.find((p) => p.role === 'vowel' && Math.abs(p.xmin - upSyl.beatTime) < 2e-3);
  assert.ok(upVowel && Math.abs(upVowel.xmax - upSyl.xmax) < 2e-3, '"up" vowel must sustain seamlessly right up to "above" pre-utterance');

  // "like a" (#5 -> #6) and "in a" (#7 -> #8) also transfer [k] and [n] into "a" pre-utterance
  assert.ok(syls[6].preUtteranceSec >= 0.030, '"a" after "like" must receive resyllabified [k] pre-utterance');
  assert.ok(syls[8].preUtteranceSec >= 0.035, '"a" after "in" must receive resyllabified [n] pre-utterance');

  // "what you" (#3 -> #4): "you" starts with consonant /j/, so "what" -t must be unreleased closure ('t̚'), NOT liaison!
  const whatUnreleased = phones.find(
    (p) => p.role === 'coda_stop_unreleased' && p.xmin > syls[3].beatTime && p.xmax <= syls[3].xmax + 2e-3
  );
  assert.ok(whatUnreleased, 'Expected unreleased stop coda (t̚) on "what" before consonant-initial "you"');

  // Phrase-final "night" (#9): gentle audible stop release (35–60 ms)
  const nightRel = phones.find((p) => p.role === 'coda_stop_release' && p.xmin > syls[9].beatTime);
  assert.ok(nightRel, 'Expected gentle phrase-final coda_stop_release on "night"');
});

test('Full English song synthesis ("Twinkle, Twinkle, Little Star") & exact 24kHz WAV header integrity', () => {
  const wavOut = singToWav(
    `
    @bpm 96 @lang auto @voice female @style pop
    C4/1 Twinkle  C4/1 +  G4/1 twinkle  G4/1 +  A4/1 little  A4/1 +  G4/2 star
    0/0.5 br
    F4/1 how  F4/1 I  E4/1 wonder  E4/1 +  D4/1 what  D4/1 you  C4/2 are
    0/0.5 br
    G4/1 up  G4/1 above  F4/1 +  F4/1 the  E4/1 world  E4/1 so  D4/2 high
    0/0.5 br
    G4/1 like  G4/1 a  F4/1 diamond  F4/1 +  E4/1 in  E4/1 the  D4/2 sky
    `,
    { sampleRate: 24000 }
  );

  assert.equal(wavOut.meta.lang, 'en');
  assert.equal(wavOut.sampleRate, 24000);
  assert.equal(wavOut.meta.pitchedNoteCount, 28);

  // Verify exact 24kHz 16-bit mono RIFF WAV header
  const dv = new DataView(wavOut.wav.buffer, wavOut.wav.byteOffset, wavOut.wav.byteLength);
  assert.equal(dv.getUint32(24, true), 24000, 'WAV sampleRate must be exact 24000 Hz');
  assert.equal(dv.getUint16(22, true), 1, 'WAV channels must be mono (1)');
  assert.equal(dv.getUint16(34, true), 16, 'WAV bitDepth must be 16-bit');
  assert.equal(wavOut.wav.byteLength, 44 + wavOut.pcm.length * 2);

  // Verify clean finite non-clipping PCM waveform + Praat TextGrid & TSV exports
  let peak = 0;
  for (let i = 0; i < wavOut.pcm.length; i++) {
    const v = Math.abs(wavOut.pcm[i]);
    assert.ok(Number.isFinite(v), `Non-finite PCM sample at index ${i}`);
    if (v > peak) peak = v;
  }
  assert.ok(peak > 0.15 && peak <= 0.99, `Expected healthy studio peak amplitude in (0.15, 0.99], got ${peak}`);
  assert.ok(wavOut.textGrid.includes('Object class = "TextGrid"'));
  assert.ok(wavOut.tsv.includes('stɑːɹ') || wavOut.tsv.includes('ɑː'));
});
