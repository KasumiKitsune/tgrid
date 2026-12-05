import test from 'node:test';
import assert from 'node:assert/strict';

import {
  midiToHz,
  parseSingingDsl,
  buildSingingPitchContour,
  compileSingingScore,
  sing,
} from 'klatt-lf-synth/singing';
import { singAsync } from 'klatt-lf-synth/browser';

const centsFromMidi = (hz, midi) => 1200.0 * Math.log2(hz / midiToHz(midi));

test('DSL @tonemode / @tone, @transpose, and per-note ornament/sigh modifiers maintain 100% backward compatibility', () => {
  const ornScore = parseSingingDsl(`
    @bpm 96 @lang zh @voice female_warm @style ballad @tonemode ornamental @key D4 @transpose -2
    1/0.5 茉  2/1.5 -  3/1[sigh] 花  5/1[no-ornament] 天  0/0.5 换气
  `);
  assert.equal(ornScore.bpm, 96);
  assert.equal(ornScore.lang, 'zh');
  assert.equal(ornScore.voice, 'female_warm');
  assert.equal(ornScore.style, 'ballad');
  assert.equal(ornScore.toneMode, 'ornamental');
  assert.equal(ornScore.transposeSemitones, -2);
  assert.equal(ornScore.notes.length, 5);
  assert.equal(ornScore.notes[0].pitch, 62); // D4
  assert.equal(ornScore.notes[2].sigh, true);
  assert.equal(ornScore.notes[3].ornament, false);
  assert.equal(ornScore.notes[4].breath, true);

  // Alias @tone + shorthand * / ^ / ! flags + compile transpose verification
  const aliasScore = parseSingingDsl(`
    @bpm 108 @lang zh @tone ornamental @transpose 3
    C4/1* 明  D4/1! 月  E4/1.2^ 叹
  `);
  assert.equal(aliasScore.toneMode, 'ornamental');
  assert.equal(aliasScore.transposeSemitones, 3);
  assert.equal(aliasScore.notes[0].ornament, true);
  assert.equal(aliasScore.notes[1].ornament, false);
  assert.equal(aliasScore.notes[2].sigh, true);

  const compiled = compileSingingScore(aliasScore);
  assert.equal(compiled.meta.toneMode, 'ornamental');
  // C4 (60) + transpose 3 -> Eb4 (63)
  assert.equal(compiled.groundTruth.syllables[0].midi, 63);
  assert.equal(compiled.groundTruth.syllables[1].midi, 65);
  assert.equal(compiled.groundTruth.syllables[2].midi, 67);

  // Default neutral mode sets rdDelta === 0 everywhere
  const neutralContour = buildSingingPitchContour(
    [
      {
        beatTime: 0.1,
        endTime: 0.8,
        midi: 64,
        isMelisma: false,
        portamento: false,
        legato: true,
        onsetCategory: 'voiced',
        lexicalTone: 4,
      },
      {
        beatTime: 0.8,
        endTime: 1.2,
        midi: null,
        isMelisma: false,
        portamento: false,
        legato: false,
        onsetCategory: 'none',
      },
    ],
    1.25,
    'pop',
    false,
    'neutral',
    20261204,
    'female'
  );
  for (let k = 0; k < neutralContour.rdDeltaArr.length; k++) {
    assert.equal(neutralContour.rdDeltaArr[k], 0.0, 'Neutral mode without explicit flags must keep rdDelta === 0');
  }
});

test('Mandarin ornamental T1..T5 contours, melody-tone mismatch ("倒字") compensation, and phrase-final sigh', () => {
  // 1. T1 (阴平 55 平起稳立): zero lower scoop and tighter damping vs T2 scoop and T4 crown
  const t1Contour = buildSingingPitchContour(
    [
      { beatTime: 0.08, endTime: 0.78, midi: 67, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiceless', lexicalTone: 1 },
    ],
    0.9,
    'ballad',
    false,
    'ornamental',
    20261204,
    'female'
  );
  for (let ms = 12; ms <= 80; ms += 4) {
    const c = centsFromMidi(t1Contour.sampleAt(0.08 + ms / 1000).f0Hz, 67);
    assert.ok(Math.abs(c) < 8.5, `T1 onset must stay level without scoop/crown at +${ms}ms, got ${c.toFixed(2)}c`);
  }

  // 2. T2 (阳平 35 低起挑腔): downward "倒字" (G4 -> E4, -300c) & same-pitch repeat vs large upward leap (+700c)
  const makeTwoNote = (m0, m1, tone1, withTrailingRest = false) => {
    const specs = [
      { beatTime: 0.1, endTime: 0.7, midi: m0, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced', lexicalTone: 1 },
      { beatTime: 0.7, endTime: 1.35, midi: m1, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced', lexicalTone: tone1 },
    ];
    if (withTrailingRest) {
      specs.push({ beatTime: 1.35, endTime: 1.7, midi: null, isMelisma: false, portamento: false, legato: false, onsetCategory: 'none' });
    }
    return buildSingingPitchContour(specs, 1.75, 'ballad', false, 'ornamental', 20261204, 'female');
  };

  const t2DownMismatch = makeTwoNote(67, 64, 2, true); // G4 -> E4 (-300c 倒字 on 明/云/人)
  const t2RepeatMismatch = makeTwoNote(64, 64, 2, false); // E4 -> E4 (0c)
  const t2LargeUpLeap = makeTwoNote(60, 67, 2, false); // C4 -> G4 (+700c)

  const t2DownAt16ms = centsFromMidi(t2DownMismatch.sampleAt(0.7 + 0.016).f0Hz, 64);
  const t2DownAt45ms = centsFromMidi(t2DownMismatch.sampleAt(0.7 + 0.045).f0Hz, 64);
  const t2DownAt85ms = centsFromMidi(t2DownMismatch.sampleAt(0.7 + 0.085).f0Hz, 64);
  assert.ok(
    t2DownAt16ms <= -48.0 && t2DownAt16ms >= -72.0,
    `Downward 倒字 into T2 must scoop cleanly below target (-48..-72c at +16ms), got ${t2DownAt16ms.toFixed(1)}c`
  );
  assert.ok(
    t2DownAt16ms < t2DownAt45ms && t2DownAt45ms < t2DownAt85ms,
    `T2 scoop must rise monotonically into target (${t2DownAt16ms.toFixed(1)} -> ${t2DownAt45ms.toFixed(1)} -> ${t2DownAt85ms.toFixed(1)}c)`
  );

  const t2RepAt16ms = centsFromMidi(t2RepeatMismatch.sampleAt(0.7 + 0.016).f0Hz, 64);
  assert.ok(t2RepAt16ms <= -52.0 && t2RepAt16ms >= -72.0, `Repeated-pitch T2 must scoop deeply, got ${t2RepAt16ms.toFixed(1)}c`);

  // Verify T2 vs T1 on identical ballad C4->G4 (+700c) leap: T2 adds restrained -26..-32c scoop relative to T1
  const t1LargeUpLeap = makeTwoNote(60, 67, 1, false);
  const t2VsT1UpLeapAt16ms =
    centsFromMidi(t2LargeUpLeap.sampleAt(0.7 + 0.016).f0Hz, 67) -
    centsFromMidi(t1LargeUpLeap.sampleAt(0.7 + 0.016).f0Hz, 67);
  assert.ok(
    t2VsT1UpLeapAt16ms <= -20.0 && t2VsT1UpLeapAt16ms >= -38.0,
    `Large upward leap into T2 must restrain extra scoop to ~-26..-32c (got ${t2VsT1UpLeapAt16ms.toFixed(1)}c vs repeated ${t2RepAt16ms.toFixed(1)}c)`
  );
  assert.ok(
    Math.abs(t2VsT1UpLeapAt16ms) < Math.abs(t2RepAt16ms) - 20.0,
    `Upward-leap T2 scoop (${t2VsT1UpLeapAt16ms.toFixed(1)}c) must be much gentler than 倒字 scoop (${t2RepAt16ms.toFixed(1)}c)`
  );

  // Phrase-end long T2 subtle rising tail lilt (+12..+18 cents)
  const t2TailLilt = centsFromMidi(t2DownMismatch.sampleAt(1.345).f0Hz, 64);
  assert.ok(
    t2TailLilt >= 10.0 && t2TailLilt <= 20.0,
    `Long phrase-final T2 should show subtle gentle upward tail lilt (+10..+20c), got ${t2TailLilt.toFixed(1)}c`
  );

  // 3. T3 (上声 214 微抑含蓄): dip-and-return contour + soft glottal rdDelta (+0.06)
  const t3UpMismatch = makeTwoNote(60, 64, 3, false); // C4 -> E4 (+400c upward 倒字)
  const t3DownStep = makeTwoNote(67, 64, 3, false); // G4 -> E4 (-300c)
  const t3UpMid = t3UpMismatch.sampleAt(0.7 + 0.038);
  const t3UpEnd = t3UpMismatch.sampleAt(0.7 + 0.105);
  const t3DownMid = t3DownStep.sampleAt(0.7 + 0.038);
  const c3UpMid = centsFromMidi(t3UpMid.f0Hz, 64);
  const c3UpEnd = centsFromMidi(t3UpEnd.f0Hz, 64);
  const c3DownMid = centsFromMidi(t3DownMid.f0Hz, 64);
  assert.ok(c3UpMid <= -42.0 && c3UpMid >= -58.0, `Upward 倒字 T3 should dip near -50c, got ${c3UpMid.toFixed(1)}c`);
  assert.ok(c3UpMid < c3DownMid - 5.0, `Upward 倒字 T3 (${c3UpMid.toFixed(1)}c) should dip deeper than downward T3 (${c3DownMid.toFixed(1)}c)`);
  assert.ok(Math.abs(c3UpEnd) < 5.0, `T3 dip must fold cleanly back to target by 105ms, got ${c3UpEnd.toFixed(1)}c`);
  assert.ok(t3UpMid.rdDelta >= 0.045 && t3UpMid.rdDelta <= 0.075, `T3 dip must soften glottis (~+0.06 Rd), got ${t3UpMid.rdDelta.toFixed(3)}`);

  // 4. T4 (去声 51 高起顿挫 + 句尾古风叹息): upper crown, firm onset Rd (-0.06), and phrase-final sigh (-26..-38c, +0.14 Rd)
  const t4UpMismatchSigh = makeTwoNote(60, 64, 4, true); // C4 -> E4 (+400c upward 倒字 on 月/问/笑) + phrase-final rest
  const sCrown = t4UpMismatchSigh.sampleAt(0.7 + 0.012);
  const sSettled = t4UpMismatchSigh.sampleAt(0.7 + 0.085);
  const sSigh = t4UpMismatchSigh.sampleAt(1.346);
  const cCrown = centsFromMidi(sCrown.f0Hz, 64);
  const cSettled = centsFromMidi(sSettled.f0Hz, 64);
  const cSigh = centsFromMidi(sSigh.f0Hz, 64);

  assert.ok(
    cCrown >= 52.0 && cCrown <= 78.0,
    `Upward 倒字 into T4 must strike crisp upper crown (+52..+78c), got ${cCrown.toFixed(1)}c`
  );
  assert.ok(
    sCrown.rdDelta <= -0.035 && sCrown.rdDelta >= -0.07,
    `T4 onset must slightly firm glottal closure (rdDelta ~ -0.06), got ${sCrown.rdDelta.toFixed(3)}`
  );
  assert.ok(Math.abs(cSettled) < 4.0, `T4 crown must settle onto target pitch within 85ms, got ${cSettled.toFixed(1)}c`);
  assert.ok(
    cSigh <= -24.0 && cSigh >= -40.0,
    `Phrase-final T4 sigh must gently drop -24..-40 cents at release, got ${cSigh.toFixed(1)}c`
  );
  assert.ok(
    sSigh.rdDelta >= 0.11 && sSigh.rdDelta <= 0.16,
    `Phrase-final T4 sigh must release with breathy +0.14 rdDelta, got ${sSigh.rdDelta.toFixed(3)}`
  );

  // 5. T5 (轻声 0/5 轻起柔触): gentle glottal Rd (+0.08), no exaggerated pitch scoop, softer default dynamics
  const compT5 = compileSingingScore(
    `@bpm 96 @lang zh @voice female @tonemode ornamental  G4/1 美  A4/0.75 丽  A4/0.75 的  G4/1 花`
  );
  assert.ok(
    compT5.plan.knots.some((k) => k.t >= 1.1 && k.t <= 1.5 && k.rd > 0.98),
    'Ornamental T5 syllable ("的") must carry softened glottal Rd into synthesis plan knots'
  );
  const t5Contour = makeTwoNote(67, 67, 5, false);
  const sT5 = t5Contour.sampleAt(0.7 + 0.020);
  assert.ok(Math.abs(centsFromMidi(sT5.f0Hz, 67)) < 12.0, 'T5 must not add exaggerated pitch slide');
  assert.ok(sT5.rdDelta >= 0.06 && sT5.rdDelta <= 0.09, `T5 must apply gentle +0.08 rdDelta, got ${sT5.rdDelta.toFixed(3)}`);
});

test('Melisma span awareness: eighth-note head + tied melisma activates onset ornament once without re-triggering on "-"', () => {
  // Test at BOTH 108 BPM (0.5 beat = 0.278s) AND 125 BPM (0.5 beat = 0.240s < old 0.26s threshold!)
  for (const bpm of [108, 125]) {
    const score = `
      @bpm ${bpm} @lang zh @voice female @style pop @tonemode ornamental
      G4/0.5 茉  G4/1.5 -  0/0.5 R
    `;
    const compOrn = compileSingingScore(score, { vibrato: false });
    const compNeu = compileSingingScore(score, { toneMode: 'neutral', vibrato: false });

    const headSyl = compOrn.groundTruth.syllables[0];
    const melSyl = compOrn.groundTruth.syllables[1];
    assert.equal(headSyl.isMelisma, false);
    assert.equal(melSyl.isMelisma, true);

    const findKnotNear = (knots, targetT) =>
      knots.reduce((best, k) => (Math.abs(k.t - targetT) < Math.abs(best.t - targetT) ? k : best));

    // Head eighth-note ('茉' mo4 T4) MUST trigger upper crown (+45..+75 cents above neutral)
    const kHeadOrn = findKnotNear(compOrn.plan.knots, headSyl.beatTime + 0.012);
    const kHeadNeu = findKnotNear(compNeu.plan.knots, headSyl.beatTime + 0.012);
    const headCrownDiff = 1200.0 * Math.log2(kHeadOrn.f0 / kHeadNeu.f0);
    assert.ok(
      headCrownDiff > 42.0,
      `At ${bpm} BPM, 0.5-beat head note of melisma span must activate T4 crown (+${headCrownDiff.toFixed(1)}c vs neutral)`
    );

    // Tied melisma continuation ('-') MUST NOT re-trigger T4 onset crown!
    const kMelOrn = findKnotNear(compOrn.plan.knots, melSyl.beatTime + 0.014);
    const kMelNeu = findKnotNear(compNeu.plan.knots, melSyl.beatTime + 0.014);
    const melDiff = Math.abs(1200.0 * Math.log2(kMelOrn.f0 / kMelNeu.f0));
    assert.ok(
      melDiff < 3.0,
      `At ${bpm} BPM, tied "-" melisma note must never re-trigger onset ornament (got ${melDiff.toFixed(2)}c)`
    );

    // Phrase-final T4 sigh MUST occur at the end of the melisma span (tail of melSyl), not on headSyl!
    const kTailOrn = findKnotNear(compOrn.plan.knots, melSyl.xmax - 0.012);
    const kTailNeu = findKnotNear(compNeu.plan.knots, melSyl.xmax - 0.012);
    const tailSighDiff = 1200.0 * Math.log2(kTailOrn.f0 / kTailNeu.f0);
    assert.ok(
      tailSighDiff < -18.0 && kTailOrn.rd > kTailNeu.rd + 0.08,
      `At ${bpm} BPM, phrase-final T4 melisma tail must carry sigh drop (${tailSighDiff.toFixed(1)}c) and breathy Rd`
    );
  }
});

test('Core Pitch Pillar Invariant: [35%..78%] vowel core stays locked within ±8 cents across all tones & 倒字 leaps', () => {
  // Full classical phrase ("明月几时有，把酒问青天" + "美丽的茉莉花") with opposing 倒字 leaps
  const classicalScore = `
    @bpm 90 @lang zh @voice female_warm @style ballad @tonemode ornamental @key C4
    3/1 明  5/1 月  6/0.5 几  5/0.75 时  3/0.75 有  2/1 -  0/0.4 换气
    2/0.75 把  3/0.75 酒  6/1 问  5/0.75 青  3/1.25 天  0/0.4 换气
    6/0.5 美  1'/0.5 丽  1'/0.5 的  6/0.5 茉  5/1 -  3/1.25 莉  0/0.4 R
  `;

  // 1. Exact vibrato-free pillar check across every single pitched syllable
  const noVibRes = sing(classicalScore, { sampleRate: 24000, toneMode: 'ornamental', seed: 20261204 });
  const compNoVib = compileSingingScore(
    { ...parseSingingDsl(classicalScore), vibrato: false },
    { toneMode: 'ornamental', seed: 20261204 }
  );
  for (const syl of compNoVib.groundTruth.syllables) {
    if (syl.isRest || syl.midi === null) continue;
    const dur = syl.xmax - syl.beatTime;
    const t0 = syl.beatTime + 0.35 * dur;
    const t1 = syl.beatTime + 0.78 * dur;
    const coreKnots = compNoVib.plan.knots.filter((k) => k.t >= t0 && k.t <= t1 && k.av > 0.05);
    assert.ok(coreKnots.length >= 2, `Expected core knots in [35%..78%] for "${syl.text}"`);
    const meanErr =
      coreKnots.reduce((acc, k) => acc + centsFromMidi(k.f0, syl.midi), 0) / coreKnots.length;
    assert.ok(
      Math.abs(meanErr) < 8.0,
      `Vibrato-free [35%..78%] pillar of "${syl.text}" (MIDI ${syl.midi}) must stay within ±8c, got ${meanErr.toFixed(2)}c`
    );
  }

  // 2. Full rendered PCM + vibrato-enabled F0 curves check (clean finite audio without clipping + < 8c mean pillar)
  let peak = 0;
  for (let i = 0; i < noVibRes.pcm.length; i++) {
    const s = noVibRes.pcm[i];
    assert.ok(Number.isFinite(s), `Sample ${i} must be finite`);
    const a = Math.abs(s);
    if (a > peak) peak = a;
  }
  assert.ok(peak > 0.08 && peak < 0.999, `Rendered ornamental song peak must be clean and unclipped, got ${peak.toFixed(4)}`);

  for (const syl of noVibRes.groundTruth.syllables) {
    if (syl.isRest || syl.midi === null) continue;
    const dur = syl.xmax - syl.beatTime;
    const t0 = syl.beatTime + 0.35 * dur;
    const t1 = syl.beatTime + 0.78 * dur;
    const errs = [];
    for (let i = 0; i < noVibRes.curves.times.length; i++) {
      const t = noVibRes.curves.times[i];
      const f0 = noVibRes.curves.f0[i];
      if (t >= t0 && t <= t1 && f0 > 0) {
        errs.push(centsFromMidi(f0, syl.midi));
      }
    }
    const meanErr = errs.reduce((a, b) => a + b, 0) / errs.length;
    assert.ok(
      Math.abs(meanErr) < 8.0,
      `Rendered [35%..78%] core mean of "${syl.text}" must stay within ±8c even with vibrato, got ${meanErr.toFixed(2)}c`
    );
  }
});

test('klatt-lf-synth/browser singAsync: non-blocking macrotask scheduling and bit-exact PCM parity with sing()', async () => {
  const score = `
    @bpm 96 @lang zh @voice male @style ballad @tonemode ornamental @key C3
    3/1 明  5/1 月  6/0.5 几  5/0.75 时  3/1.25 有  0/0.4 R
  `;
  const opts = { sampleRate: 24000, seed: 20261204 };

  let resolvedSynchronously = false;
  const pending = singAsync(score, opts).then((res) => {
    resolvedSynchronously = true;
    return res;
  });
  // Macrotask yield guarantee: must NOT settle synchronously or in microtask queue before macrotask tick
  await Promise.resolve();
  assert.equal(resolvedSynchronously, false, 'singAsync must yield to macrotask queue via setTimeout(..., 0)');

  const asyncRes = await pending;
  const syncRes = sing(score, opts);

  assert.equal(asyncRes.sampleRate, syncRes.sampleRate);
  assert.equal(asyncRes.duration, syncRes.duration);
  assert.equal(asyncRes.pcm.length, syncRes.pcm.length);
  assert.deepEqual(asyncRes.meta, syncRes.meta);
  assert.deepEqual(asyncRes.groundTruth.syllables, syncRes.groundTruth.syllables);

  for (let i = 0; i < syncRes.pcm.length; i++) {
    assert.equal(asyncRes.pcm[i], syncRes.pcm[i], `PCM mismatch at sample ${i}`);
  }

  // Rejects cleanly on invalid empty score
  await assert.rejects(() => singAsync({ notes: [] }), /at least one note/i);
});


test('parseSingingDsl preserves ASCII F#4 / C#5 and Jianpu #4 sharps while stripping # comments', () => {
  const score = parseSingingDsl([
    '# Header comment line',
    '@bpm 90 @lang en @key F#3',
    'F#4/1 star  #4/1 -  C#5/2 sky  # trailing comment',
  ].join('\n'));
  assert.equal(score.notes.length, 3);
  assert.equal(score.notes[0].pitch, 66); // F#4
  assert.equal(score.notes[1].pitch, 60); // #4 above F#3 (54 + 6 = 60)
  assert.equal(score.notes[2].pitch, 73); // C#5
});
