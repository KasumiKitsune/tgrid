import test from 'node:test';
import assert from 'node:assert/strict';

import {
  midiToHz,
  buildSingingPitchContour,
  compileSingingScore,
  sing,
} from 'klatt-lf-synth/singing';

const centsFromMidi = (hz, midi) => 1200.0 * Math.log2(hz / midiToHz(midi));

test('154 BPM 16th-note (97.4 ms) stepwise & 5th leaps (legato: true & false): [30%, 70%] MAE < 6c, Max < 12c, C1 smooth', () => {
  const bpm = 154;
  const dur16 = (60.0 / bpm) * 0.25; // 0.0974026 s (~97.4 ms)

  // Melodic pattern combining diatonic steps (+200, +200, +100, +200),
  // downward perfect 5th (-700c: G4 -> C4), upward perfect 5th (+700c: C4 -> G4),
  // downward 4th (-500c: G4 -> D4), and upward 5th (+700c: D4 -> A4).
  const midis = [60, 62, 64, 65, 67, 60, 67, 62, 69, 62];

  // 1. Direct pitchContour verification across pop/ballad/classical, legato true/false, and all onset categories
  for (const style of ['pop', 'ballad', 'classical']) {
    for (const legato of [true, false]) {
      for (const onsetCategory of ['zero', 'voiced', 'voiceless']) {
        const notes = midis.map((midi, idx) => ({
          beatTime: 0.08 + idx * dur16,
          endTime: 0.08 + (idx + 1) * dur16,
          midi,
          isMelisma: false,
          portamento: false,
          legato,
          onsetCategory,
        }));

        const totalDur = notes[notes.length - 1].endTime + 0.10;
        const contour = buildSingingPitchContour(
          notes,
          totalDur,
          style,
          false,
          'neutral',
          20261204,
          'female'
        );

        // Continuity & smoothness check across adjacent 2ms frames (no hard step jumps or NaNs)
        let maxStepCents = 0.0;
        let maxSecondDiffCents = 0.0;
        for (let k = 1; k < contour.f0HzArr.length; k++) {
          const fPrev = contour.f0HzArr[k - 1];
          const fCur = contour.f0HzArr[k];
          assert.ok(Number.isFinite(fCur) && fCur > 50, `Invalid F0 at frame ${k}: ${fCur}`);
          const d1 = 1200.0 * Math.log2(fCur / fPrev);
          if (Math.abs(d1) > maxStepCents) maxStepCents = Math.abs(d1);
          if (k >= 2) {
            const fPrev2 = contour.f0HzArr[k - 2];
            const d0 = 1200.0 * Math.log2(fPrev / fPrev2);
            const d2 = Math.abs(d1 - d0);
            if (d2 > maxSecondDiffCents) maxSecondDiffCents = d2;
          }
        }
        assert.ok(
          maxStepCents < 95.0,
          `Adjacent 2ms pitch step must stay continuous without jumps (${style}, legato=${legato}, ${onsetCategory}): got ${maxStepCents.toFixed(2)}c`
        );
        assert.ok(
          maxSecondDiffCents < 30.0,
          `2nd-order velocity must remain smooth without hard kinks (${style}, legato=${legato}, ${onsetCategory}): got ${maxSecondDiffCents.toFixed(2)}c`
        );

        // Per-note [30%, 70%] core accuracy assertions
        notes.forEach((nt, idx) => {
          const t0 = nt.beatTime + 0.30 * dur16;
          const t1 = nt.beatTime + 0.70 * dur16;
          let sumAbs = 0.0;
          let maxAbs = 0.0;
          let count = 0;

          for (let t = t0; t <= t1 + 1e-9; t += contour.dt) {
            const err = Math.abs(centsFromMidi(contour.sampleAt(t).f0Hz, nt.midi));
            sumAbs += err;
            if (err > maxAbs) maxAbs = err;
            count++;
          }
          assert.ok(count >= 18, `Expected >= 18 control samples in [30%, 70%] of note #${idx}`);
          const mae = sumAbs / count;

          assert.ok(
            mae < 6.0,
            `[${style} legato=${legato} ${onsetCategory}] Note #${idx} (MIDI ${nt.midi}) [30%, 70%] MAE must be < 6c, got ${mae.toFixed(2)}c`
          );
          assert.ok(
            maxAbs < 12.0,
            `[${style} legato=${legato} ${onsetCategory}] Note #${idx} (MIDI ${nt.midi}) [30%, 70%] Max error must be < 12c, got ${maxAbs.toFixed(2)}c`
          );
        });
      }
    }
  }

  // 2. End-to-end 24 kHz waveform synthesis & curves.f0 check (legato: true and legato: false)
  for (const legato of [true, false]) {
    const score = {
      bpm,
      lang: 'ja',
      voice: 'female_bright',
      style: 'pop',
      vibrato: false,
      notes: [
        { pitch: 'C4', beats: 0.25, lyric: 'あ', legato },
        { pitch: 'D4', beats: 0.25, lyric: 'い', legato },
        { pitch: 'E4', beats: 0.25, lyric: 'う', legato },
        { pitch: 'F4', beats: 0.25, lyric: 'え', legato },
        { pitch: 'G4', beats: 0.25, lyric: 'お', legato },
        { pitch: 'C4', beats: 0.25, lyric: 'あ', legato },
        { pitch: 'G4', beats: 0.25, lyric: 'い', legato },
        { pitch: 'D4', beats: 0.25, lyric: 'う', legato },
      ],
    };

    const out = sing(score, { sampleRate: 24000, seed: 20261204 });
    assert.equal(out.sampleRate, 24000);

    // Check adjacent voiced 5ms frames in rendered curves.f0 have no sudden jumps
    for (let i = 1; i < out.curves.f0.length; i++) {
      const fPrev = out.curves.f0[i - 1];
      const fCur = out.curves.f0[i];
      if (fPrev > 0 && fCur > 0) {
        const diffCents = Math.abs(1200.0 * Math.log2(fCur / fPrev));
        assert.ok(
          diffCents < 220.0,
          `Rendered 5ms curves.f0 step must be continuous (legato=${legato}): got ${diffCents.toFixed(2)}c at t=${out.curves.times[i]}s`
        );
      }
    }

    out.groundTruth.syllables.forEach((syl, idx) => {
      const t0 = syl.beatTime + 0.30 * dur16;
      const t1 = syl.beatTime + 0.70 * dur16;
      let sumAbs = 0.0;
      let maxAbs = 0.0;
      let count = 0;

      for (let i = 0; i < out.curves.times.length; i++) {
        const t = out.curves.times[i];
        const f0 = out.curves.f0[i];
        if (f0 > 0 && t >= t0 && t <= t1) {
          const err = Math.abs(centsFromMidi(f0, syl.midi));
          sumAbs += err;
          if (err > maxAbs) maxAbs = err;
          count++;
        }
      }
      assert.ok(count >= 6, `Expected voiced curve frames in [30%, 70%] for syllable #${idx}`);
      const mae = sumAbs / count;
      assert.ok(
        mae < 6.0,
        `Rendered sing() (legato=${legato}) syllable #${idx} [30%, 70%] MAE must be < 6c, got ${mae.toFixed(2)}c`
      );
      assert.ok(
        maxAbs < 12.0,
        `Rendered sing() (legato=${legato}) syllable #${idx} [30%, 70%] Max error must be < 12c, got ${maxAbs.toFixed(2)}c`
      );
    });
  }
});

test('Short predecessor leadSec cap (< 0.22 s): protects [25%, 78%] pitch core across ja/en/zh while keeping 10-14ms smooth glide', () => {
  const dur16 = (60.0 / 154.0) * 0.25; // 97.4 ms
  const specs = [
    { beatTime: 0.10, endTime: 0.10 + dur16, midi: 60, isMelisma: false, portamento: false, legato: true, onsetCategory: 'zero' },
    { beatTime: 0.10 + dur16, endTime: 0.10 + 2 * dur16, midi: 67, isMelisma: false, portamento: false, legato: true, onsetCategory: 'zero' },
    { beatTime: 0.10 + 2 * dur16, endTime: 0.10 + 3 * dur16, midi: 60, isMelisma: false, portamento: false, legato: true, onsetCategory: 'zero' },
  ];

  const contour = buildSingingPitchContour(specs, 0.50, 'pop', false, 'neutral', 20261204, 'female');

  // Verify Note 0 and Note 1 keep their [25%, 78%] cores locked onto target MIDI without premature tail pull
  for (const idx of [0, 1]) {
    const nt = specs[idx];
    const t25 = nt.beatTime + 0.25 * dur16;
    const t78 = nt.beatTime + 0.78 * dur16;
    let maxCoreErr = 0.0;
    for (let t = t25; t <= t78 + 1e-9; t += contour.dt) {
      const err = Math.abs(centsFromMidi(contour.sampleAt(t).f0Hz, nt.midi));
      if (err > maxCoreErr) maxCoreErr = err;
    }
    assert.ok(
      maxCoreErr < 6.0,
      `Short 16th note #${idx} [25%, 78%] core must not be swallowed by next note's leadSec (max err=${maxCoreErr.toFixed(2)}c)`
    );
  }

  // Verify smooth 10-14ms pre-beat vocal-fold transition still initiates gently before next beatTime
  // (at beatTime_1 - 4ms, pitch has smoothly begun gliding upward from C4 toward G4 without any hard kink)
  const preBeatCents = centsFromMidi(contour.sampleAt(specs[1].beatTime - 0.004).f0Hz, 60);
  const atBeatCents = centsFromMidi(contour.sampleAt(specs[1].beatTime).f0Hz, 60);
  assert.ok(
    preBeatCents > 15.0 && atBeatCents > preBeatCents,
    `Expected smooth continuous 10-14ms pre-beat transition into G4 (got +${preBeatCents.toFixed(1)}c at -4ms, +${atBeatCents.toFixed(1)}c at beat)`
  );

  // Verify multilingual compilation across ja, en, zh at 154 BPM (sustained 16th-note tails stay locked <= 78%)
  for (const dsl of [
    `@bpm 154 @lang ja  C4/0.25 あ  G4/0.25 い  C4/0.25 う`,
    `@bpm 154 @lang en  C4/0.25 ah  G4/0.25 -  C4/0.25 -`,
    `@bpm 154 @lang zh  C4/0.25 啊  G4/0.25 哦  C4/0.25 鹅`,
  ]) {
    const comp = compileSingingScore({ ...compileSingingScore(dsl).score, vibrato: false }, { seed: 20261204 });
    const s0 = comp.groundTruth.syllables[0];
    const tailCoreKnot = comp.plan.knots.find(
      (k) => k.t >= s0.beatTime + 0.68 * dur16 && k.t <= s0.beatTime + 0.78 * dur16 && k.av > 0.1
    );
    assert.ok(tailCoreKnot, `Expected voiced knot near 70-78% of first 16th note for "${dsl}"`);
    const tailErr = Math.abs(centsFromMidi(tailCoreKnot.f0, 60));
    assert.ok(
      tailErr < 6.0,
      `Multilingual 16th-note tail at 70-78% must stay locked on C4 (< 6c), got ${tailErr.toFixed(2)}c`
    );
  }
});

test('Saitou reverse preparation target-duration gate: zero bump (< +1.0c) before 97.4ms 16th syncopation vs preserved prep on long notes', () => {
  const bpm = 154;
  const durDot8 = (60.0 / bpm) * 0.75; // ~0.2922 s (292 ms)
  const dur16 = (60.0 / bpm) * 0.25; // ~0.0974 s (97.4 ms)

  // 1. 154 BPM syncopation: dotted-eighth D4 (292 ms) descending to sixteenth C4 (97.4 ms)
  const syncSpecs = [
    { beatTime: 0.08, endTime: 0.08 + durDot8, midi: 62, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced' },
    { beatTime: 0.08 + durDot8, endTime: 0.08 + durDot8 + dur16, midi: 60, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced' },
  ];
  const syncContour = buildSingingPitchContour(
    syncSpecs,
    0.08 + durDot8 + dur16 + 0.10,
    'pop',
    false,
    'neutral',
    20261204,
    'female'
  );

  // Check entire pre-transition preparation window on D4 [beatTime + 55%..100%] before C4 beatTime:
  // must NOT kick upward above D4 + 1.0 cent (nor bulge above D4's settled midpoint)!
  const d4MidCents = centsFromMidi(syncContour.sampleAt(syncSpecs[0].beatTime + 0.50 * durDot8).f0Hz, 62);
  let maxSyncAboveD4 = -Infinity;
  let maxSyncBulgeOverMid = -Infinity;
  for (let t = syncSpecs[0].beatTime + 0.55 * durDot8; t <= syncSpecs[1].beatTime; t += syncContour.dt) {
    const c = centsFromMidi(syncContour.sampleAt(t).f0Hz, 62);
    if (c > maxSyncAboveD4) maxSyncAboveD4 = c;
    if (c - d4MidCents > maxSyncBulgeOverMid) maxSyncBulgeOverMid = c - d4MidCents;
  }
  assert.ok(
    maxSyncAboveD4 < 1.0,
    `Dotted-8th D4 (292ms) -> 16th C4 (97.4ms) must NOT exceed D4 + 1.0c in pre-transition window, got +${maxSyncAboveD4.toFixed(3)}c`
  );
  assert.ok(
    maxSyncBulgeOverMid < 0.5,
    `Dotted-8th D4 -> 16th C4 must have zero upward reverse-prep bulge over D4 midpoint, got +${maxSyncBulgeOverMid.toFixed(3)}c`
  );

  // Also check end-to-end rendered sing() curves.f0 for 154 BPM D4/0.75 -> C4/0.25
  const syncRendered = sing(
    `@bpm 154 @lang ja @voice female_bright @style pop  D4/0.75 せ  C4/0.25 ん`,
    { sampleRate: 24000, seed: 20261204 }
  );
  const gt0 = syncRendered.groundTruth.syllables[0];
  const gt1 = syncRendered.groundTruth.syllables[1];
  let maxRenderedAboveD4 = -Infinity;
  for (let i = 0; i < syncRendered.curves.times.length; i++) {
    const t = syncRendered.curves.times[i];
    const f0 = syncRendered.curves.f0[i];
    if (f0 > 0 && t >= gt0.beatTime + 0.55 * durDot8 && t <= gt1.beatTime) {
      const c = centsFromMidi(f0, 62);
      if (c > maxRenderedAboveD4) maxRenderedAboveD4 = c;
    }
  }
  assert.ok(
    maxRenderedAboveD4 < 1.0,
    `Rendered sing() D4/0.75 -> C4/0.25 must NOT exceed D4 + 1.0c before C4, got +${maxRenderedAboveD4.toFixed(3)}c`
  );

  // Verify the following C4 16th note settles cleanly (< 6c MAE, < 12c Max)
  let c4Sum = 0.0;
  let c4Max = 0.0;
  let c4Cnt = 0;
  for (let t = syncSpecs[1].beatTime + 0.30 * dur16; t <= syncSpecs[1].beatTime + 0.70 * dur16 + 1e-9; t += syncContour.dt) {
    const err = Math.abs(centsFromMidi(syncContour.sampleAt(t).f0Hz, 60));
    c4Sum += err;
    if (err > c4Max) c4Max = err;
    c4Cnt++;
  }
  assert.ok(
    c4Sum / c4Cnt < 6.0 && c4Max < 12.0,
    `Syncopated C4 16th must settle cleanly (MAE=${(c4Sum / c4Cnt).toFixed(2)}c, Max=${c4Max.toFixed(2)}c)`
  );

  // 2. Intermediate target duration (0.20s in [0.16s, 0.24s)) scales reverse preparation smoothly (~50%)
  const midSpecs = [
    { beatTime: 0.10, endTime: 0.60, midi: 62, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced' },
    { beatTime: 0.60, endTime: 0.80, midi: 60, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced' },
  ];
  const midContour = buildSingingPitchContour(midSpecs, 0.90, 'pop', false, 'neutral', 20261204, 'female');
  let maxMidPrepAboveD4 = -Infinity;
  for (let t = 0.42; t <= 0.60; t += midContour.dt) {
    const c = centsFromMidi(midContour.sampleAt(t).f0Hz, 62);
    if (c > maxMidPrepAboveD4) maxMidPrepAboveD4 = c;
  }

  // 3. Long notes: 0.50 s D4 descending to 0.40 s C4 MUST preserve full Saitou reverse preparation bulge
  const longSpecs = [
    { beatTime: 0.10, endTime: 0.60, midi: 62, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced' },
    { beatTime: 0.60, endTime: 1.00, midi: 60, isMelisma: false, portamento: false, legato: true, onsetCategory: 'voiced' },
  ];
  const longContour = buildSingingPitchContour(longSpecs, 1.10, 'pop', false, 'neutral', 20261204, 'female');
  let maxLongPrepAboveD4 = -Infinity;
  for (let t = 0.42; t <= 0.60; t += longContour.dt) {
    const c = centsFromMidi(longContour.sampleAt(t).f0Hz, 62);
    if (c > maxLongPrepAboveD4) maxLongPrepAboveD4 = c;
  }

  assert.ok(
    maxLongPrepAboveD4 >= 8.0 && maxLongPrepAboveD4 <= 22.0,
    `Long D4 (0.50s) -> C4 (0.40s) must preserve Saitou upward reverse preparation (+8..+22c), got +${maxLongPrepAboveD4.toFixed(2)}c`
  );
  assert.ok(
    maxMidPrepAboveD4 > 2.5 && maxMidPrepAboveD4 < maxLongPrepAboveD4 - 2.5,
    `0.20s target note should receive smoothly attenuated (~50%) Saitou preparation: got +${maxMidPrepAboveD4.toFixed(2)}c vs long +${maxLongPrepAboveD4.toFixed(2)}c`
  );
});
