import test from 'node:test';
import assert from 'node:assert/strict';

import { clearHanziResolver } from 'klatt-lf-synth/frontends';
import {
  midiToHz,
  tuneSingingFormants,
  computeSingingGlottalParams,
  buildSmoothDynamicsContour,
  computeErhuaSingingSplit,
  decomposeMandarinSingingSyllable,
  resolveMandarinSingingLyrics,
  compileSingingScore,
  sing,
  singToWav,
} from 'klatt-lf-synth/singing';

test('Male close-vowel f1Tracking: preserves /i/ and /u/ in G2-A3 chest and tracks F1 >= F0 + 34 Hz in C4-A4', () => {
  const maleI = [278, 2320, 3090, 3700];
  const maleU = [310, 700, 2420, 3440];

  // 1. Low-mid chest G2..A3 (98..220 Hz): zero artificial F1 lift on close vowels /i/, /u/
  for (const midi of [43, 48, 52, 55, 57]) {
    // G2 (98 Hz), C3 (131 Hz), E3 (165 Hz), G3 (196 Hz), A3 (220 Hz)
    const f0Hz = midiToHz(midi);
    for (const [label, baseFormants] of [
      ['/i/', maleI],
      ['/u/', maleU],
    ]) {
      const noTrack = tuneSingingFormants({
        baseFormants,
        f0Hz,
        dynamics: 0.72,
        gender: 'male',
        style: 'pop',
        f1Tracking: false,
      });
      const tracked = tuneSingingFormants({
        baseFormants,
        f0Hz,
        dynamics: 0.72,
        gender: 'male',
        style: 'pop',
        f1Tracking: true,
      });
      assert.ok(
        Math.abs(tracked[0] - noTrack[0]) < 0.01,
        `Male ${label} at ${f0Hz.toFixed(1)} Hz must not lift F1 in G2-A3: got ${tracked[0]} vs ${noTrack[0]}`
      );
      assert.ok(
        tracked[0] < baseFormants[0] + 12,
        `Male ${label} F1 at ${f0Hz.toFixed(1)} Hz must preserve close-vowel quality, got ${tracked[0]}`
      );
    }
  }

  // 2. High tenor tessitura C4..A4 (261.6..440 Hz): smooth F1 >= F0 + 34 Hz open-jaw resonance tuning
  let prevF1 = 0;
  for (const midi of [60, 62, 64, 67, 69]) {
    // C4 (261.6 Hz), D4 (293.7 Hz), E4 (329.6 Hz), G4 (392.0 Hz), A4 (440.0 Hz)
    const f0Hz = midiToHz(midi);
    const tunedI = tuneSingingFormants({
      baseFormants: maleI,
      f0Hz,
      dynamics: 0.78,
      gender: 'male',
      style: 'pop',
      f1Tracking: true,
    });
    assert.ok(
      tunedI[0] >= f0Hz + 34.0,
      `Male /i/ at MIDI ${midi} (${f0Hz.toFixed(1)} Hz) should satisfy F1 >= F0 + 34 Hz, got ${tunedI[0].toFixed(1)}`
    );
    assert.ok(tunedI[0] > prevF1, 'Male F1 tracking across C4-A4 must increase monotonically');
    prevF1 = tunedI[0];
  }

  // Coupled open-jaw F2 relaxation on high A4 /i/ and /u/
  const highI = tuneSingingFormants({
    baseFormants: maleI,
    f0Hz: 440.0,
    dynamics: 0.80,
    gender: 'male',
    style: 'pop',
    f1Tracking: true,
  });
  const highU = tuneSingingFormants({
    baseFormants: maleU,
    f0Hz: 440.0,
    dynamics: 0.80,
    gender: 'male',
    style: 'pop',
    f1Tracking: true,
  });
  assert.ok(highI[1] < maleI[1], 'Open-jaw tuning at A4 should relax extreme front /i/ F2 inward');
  assert.ok(highU[1] > maleU[1], 'Open-jaw tuning at A4 should lift extreme back /u/ F2 toward neutral');
});

test('Male chest (G2-C4) & Passaggio (D4-G4): firm Tenor Mix/Belt vs soft M2 head/falsetto Rd differentiation', () => {
  const voiceBaseRds = [
    ['male', 0.92],
    ['male_bright', 0.92 - 0.028],
    ['male_deep', 0.92 - 0.055],
  ];

  // 1. Low-mid chest register G2-C4 (98-262 Hz): grounded chest Rd in [0.72, 1.18]
  for (const [voiceName, baseRd] of voiceBaseRds) {
    for (const midi of [43, 48, 53, 57, 60]) {
      const f0Hz = midiToHz(midi);
      for (const dyn of [0.52, 0.72, 0.88]) {
        const g = computeSingingGlottalParams(f0Hz, 175.0, dyn, 'male', baseRd, 'pop', 0.0);
        assert.ok(
          g.rd >= 0.72 && g.rd <= 1.18,
          `${voiceName} chest Rd at MIDI ${midi} (${f0Hz.toFixed(1)} Hz, dyn=${dyn}) expected in [0.72, 1.18], got ${g.rd.toFixed(3)}`
        );
      }
    }
  }

  // 2. Passaggio D4-G4 (293.66-392.00 Hz): belt/mix (dynamics >= 0.72) vs soft M2 falsetto (dynamics <= 0.48)
  for (const [voiceName, baseRd] of voiceBaseRds) {
    for (const midi of [62, 64, 65, 67]) {
      // D4, E4, F4, G4
      const f0Hz = midiToHz(midi);
      for (const beltDyn of [0.72, 0.84, 0.94]) {
        const belt = computeSingingGlottalParams(f0Hz, 220.0, beltDyn, 'male', baseRd, 'pop', 0.0);
        assert.ok(
          belt.rd >= 0.82 && belt.rd <= 1.15,
          `${voiceName} belt Rd at MIDI ${midi} (${f0Hz.toFixed(1)} Hz, dyn=${beltDyn}) expected in [0.82, 1.15], got ${belt.rd.toFixed(3)}`
        );
      }
      for (const softDyn of [0.32, 0.40, 0.48]) {
        const soft = computeSingingGlottalParams(f0Hz, 220.0, softDyn, 'male', baseRd, 'pop', 0.0);
        assert.ok(
          soft.rd >= 1.25 && soft.rd <= 1.58,
          `${voiceName} soft M2 Rd at MIDI ${midi} (${f0Hz.toFixed(1)} Hz, dyn=${softDyn}) expected in [1.25, 1.58], got ${soft.rd.toFixed(3)}`
        );
      }
    }
  }

  // 3. Smooth C^1 transition across dynamics [0.30..0.95] at F4 (349.23 Hz) without step discontinuities
  let prevRd = Infinity;
  for (let step = 0; step <= 26; step++) {
    const dyn = 0.30 + step * 0.025;
    const st = computeSingingGlottalParams(349.23, 220.0, dyn, 'male', 0.92, 'pop', 0.0);
    if (prevRd !== Infinity) {
      assert.ok(
        Math.abs(st.rd - prevRd) < 0.09,
        `Passaggio Rd transition must be smooth without stair-steps at dyn=${dyn.toFixed(3)}: delta=${Math.abs(st.rd - prevRd).toFixed(4)}`
      );
    }
    assert.ok(st.rd <= prevRd + 1e-6, 'Increasing dynamics in passaggio must monotonically firm glottal closure');
    prevRd = st.rd;
  }
});

test('Smooth crescendo/decrescendo dynamics envelope (0.45 -> 0.85) and 3 male voices synthesis without clipping', () => {
  // Verify smooth cross-note dynamics contour across 0.45 -> 0.85 crescendo
  const dynTrack = buildSmoothDynamicsContour(
    [
      {
        beatTime: 0.15,
        endTime: 0.75,
        midi: 62,
        isMelisma: false,
        portamento: false,
        legato: true,
        onsetCategory: 'zero',
        dynamics: 0.45,
      },
      {
        beatTime: 0.75,
        endTime: 1.55,
        midi: 64,
        isMelisma: true,
        portamento: false,
        legato: true,
        onsetCategory: 'none',
        dynamics: 0.85,
      },
    ],
    1.75,
    0.002
  );

  let maxStep = 0;
  for (let i = 1; i < dynTrack.length; i++) {
    maxStep = Math.max(maxStep, Math.abs(dynTrack[i] - dynTrack[i - 1]));
  }
  assert.ok(maxStep < 0.006, `Dynamics contour must have zero stair-step jumps (max 2ms step=${maxStep.toFixed(5)})`);
  const midBoundary = dynTrack[Math.round(0.75 / 0.002)];
  assert.ok(
    midBoundary > 0.58 && midBoundary < 0.76,
    `Expected smooth interpolated crescendo midpoint near beat boundary, got ${midBoundary.toFixed(3)}`
  );

  // Synthesize all 3 male voices across G2..A4 including passaggio crescendo without clipping or NaN
  const voices = ['male', 'male_bright', 'male_deep'];
  for (const voice of voices) {
    const out = singToWav(
      {
        bpm: 92,
        lang: 'zh',
        voice,
        style: voice === 'male_bright' ? 'pop' : 'ballad',
        notes: [
          { pitch: 'G2', beats: 1.0, lyric: '沧', dynamics: 0.72 },
          { pitch: 'C3', beats: 1.0, lyric: '海', dynamics: 0.74 },
          { pitch: 'G3', beats: 1.0, lyric: '长', dynamics: 0.46 },
          { pitch: 'D4', beats: 1.0, lyric: '-', dynamics: 0.68 },
          { pitch: 'F#4', beats: 1.5, lyric: '亭', dynamics: 0.86 },
          { pitch: 'A4', beats: 1.5, lyric: '笑', dynamics: 0.88 },
        ],
      },
      { sampleRate: 24000 }
    );
    assert.equal(out.sampleRate, 24000);
    assert.ok(out.wav.byteLength > 44);

    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < out.pcm.length; i++) {
      const s = out.pcm[i];
      assert.ok(Number.isFinite(s), `${voice}: PCM sample ${i} must be finite`);
      const a = Math.abs(s);
      if (a > peak) peak = a;
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / out.pcm.length);
    assert.ok(peak < 0.999, `${voice}: PCM must not clip (peak=${peak.toFixed(4)})`);
    assert.ok(rms > 0.04, `${voice}: PCM must have healthy vocal energy (rms=${rms.toFixed(4)})`);
  }
});

test('Mandarin singing polyphone disambiguation across melisma ties and zero-dependency poetic lexicon', () => {
  // Ensure tests validate pure zero-dependency Mandarin singing dictionary even without external pinyin-pro
  clearHanziResolver();

  // 1. Cross-melisma word boundary reconstruction: '长 - 亭' (chang2 ting2) vs '长 大' (zhang3 da4)
  const changTing = resolveMandarinSingingLyrics(['长', '-', '~', '亭', '外']);
  assert.equal(changTing[0].pinyin, 'chang2');
  assert.equal(changTing[0].marked, 'cháng');
  assert.equal(changTing[1].kind, 'melisma');
  assert.equal(changTing[2].kind, 'melisma');
  assert.equal(changTing[3].pinyin, 'ting2');
  assert.equal(changTing[4].pinyin, 'wai4');

  const zhangDa = resolveMandarinSingingLyrics(['长', '-', '大']);
  assert.equal(zhangDa[0].pinyin, 'zhang3');
  assert.equal(zhangDa[0].marked, 'zhǎng');
  assert.equal(zhangDa[1].kind, 'melisma');
  assert.equal(zhangDa[2].pinyin, 'da4');

  // 2. Comprehensive polyphone pairs across song phrases
  const cases = [
    [['音', '-', '乐'], ['yin1', '', 'yue4']],
    [['快', '乐'], ['kuai4', 'le4']],
    [['长', '江'], ['chang2', 'jiang1']],
    [['今', '~', '朝'], ['jin1', '', 'zhao1']],
    [['朝', '霞'], ['zhao1', 'xia2']],
    [['朝', '着'], ['chao2', 'zhe5']],
    [['少', '年'], ['shao4', 'nian2']],
    [['多', '少'], ['duo1', 'shao3']],
    [['行', '-', '云'], ['xing2', '', 'yun2']],
    [['银', '行'], ['yin2', 'hang2']],
    [['重', '-', '逢'], ['chong2', '', 'feng2']],
    [['重', '要'], ['zhong4', 'yao4']],
    [['数', '星', '星'], ['shu3', 'xing1', 'xing1']],
    [['白', '云'], ['bai2', 'yun2']],
    [['还', '-', '乡'], ['huan2', '', 'xiang1']],
    [['还', '是'], ['hai2', 'shi5']],
  ];

  for (const [inputLyrics, expectedPinyins] of cases) {
    const res = resolveMandarinSingingLyrics(inputLyrics);
    assert.deepEqual(
      res.map((r) => r.pinyin),
      expectedPinyins,
      `Polyphone mismatch for ${inputLyrics.join(' ')}`
    );
  }

  // 3. Classical & folk song character coverage (沧、茫、渺、潇、湘、琵、琶、阑、珊、婵、娟、惆、怅、徘、徊)
  const classicalChars = [
    ['沧', 'cang1'], ['茫', 'mang2'], ['渺', 'miao3'], ['潇', 'xiao1'], ['湘', 'xiang1'],
    ['琵', 'pi2'],   ['琶', 'pa2'],   ['阑', 'lan2'],  ['珊', 'shan1'], ['婵', 'chan2'],
    ['娟', 'juan1'], ['惆', 'chou2'], ['怅', 'chang4'], ['徘', 'pai2'], ['徊', 'huai2'],
  ];
  const resolvedClassical = resolveMandarinSingingLyrics(classicalChars.map(([ch]) => ch));
  for (let i = 0; i < classicalChars.length; i++) {
    assert.equal(
      resolvedClassical[i].pinyin,
      classicalChars[i][1],
      `Expected ${classicalChars[i][0]} -> ${classicalChars[i][1]}, got ${resolvedClassical[i].pinyin}`
    );
  }

  // 4. End-to-end compileSingingScore verification on melisma-split polyphones
  const compiled = compileSingingScore(`
    @bpm 90 @lang zh @voice male
    G3/1 长  A3/0.5 -  C4/1 亭  0/0.5 R  G3/1 长  A3/1 大  0/0.5 R  A3/1 今  C4/0.5 -  D4/1.5 朝
  `);
  const syls = compiled.groundTruth.syllables.filter((s) => !s.isRest);
  assert.equal(syls[0].phonetic, 'cháng');
  assert.equal(syls[2].phonetic, 'tíng');
  assert.equal(syls[3].phonetic, 'zhǎng');
  assert.equal(syls[4].phonetic, 'dà');
  assert.equal(syls[5].phonetic, 'jīn');
  assert.equal(syls[7].phonetic, 'zhāo');
});

test('Erhua singing decomposition ("花儿", "鸟儿", "一点儿", "hua1r"): 82-88% pure vowel + deferred 60-100ms er_r tail', () => {
  clearHanziResolver();

  // 1. Sub-syllabic decomposition checks
  const huarFromHz = decomposeMandarinSingingSyllable('花儿');
  const huarFromPy = decomposeMandarinSingingSyllable('hua1r');
  const niaor = decomposeMandarinSingingSyllable('鸟儿');
  const yidianr = decomposeMandarinSingingSyllable('一点儿');

  for (const d of [huarFromHz, huarFromPy]) {
    assert.equal(d.isErhua, true);
    assert.equal(d.initial, 'h');
    assert.equal(d.medialKey, 'u');
    assert.equal(d.nucleusKey, 'a_mid', '花儿 must sustain non-retroflex a_mid rather than er_a');
    assert.equal(d.offglideKey, 'er_r', '花儿 must glide to er_r tail');
    assert.equal(d.coda, null);
  }

  assert.equal(niaor.isErhua, true);
  assert.equal(niaor.initial, 'n');
  assert.equal(niaor.medialKey, 'i');
  assert.equal(niaor.nucleusKey, 'a_back');
  assert.equal(niaor.offglideKey, 'er_r');

  assert.equal(yidianr.isErhua, true);
  assert.equal(yidianr.initial, 'd');
  assert.equal(yidianr.medialKey, 'i');
  assert.equal(yidianr.nucleusKey, 'ian_e');
  assert.equal(yidianr.offglideKey, 'er_r');
  assert.equal(yidianr.coda, null);

  // 2. Duration split proportions across typical note lengths (0.40s .. 0.66s)
  for (const dur of [0.40, 0.50, 0.60, 0.66]) {
    const split = computeErhuaSingingSplit(dur);
    assert.ok(
      split.erhuaOffglideDurSec >= 0.060 && split.erhuaOffglideDurSec <= 0.100,
      `Erhua offglide at dur=${dur}s must be 60-100ms, got ${(split.erhuaOffglideDurSec * 1000).toFixed(1)}ms`
    );
    assert.ok(
      split.nonRetroflexRatio >= 0.82 && split.nonRetroflexRatio <= 0.88,
      `Non-retroflex main vowel ratio at dur=${dur}s must be 82-88%, got ${(split.nonRetroflexRatio * 100).toFixed(1)}%`
    );
  }

  // 3. Acoustic F3 trajectory verification on single-note "花儿" AND melisma "花儿 -> -"
  const singleOut = sing(
    {
      bpm: 100, // 1 beat = 0.60s
      lang: 'zh',
      voice: 'male',
      style: 'pop',
      notes: [{ pitch: 'C4', beats: 1.0, lyric: '花儿', dynamics: 0.76 }],
    },
    { sampleRate: 24000 }
  );
  const sNote = singleOut.groundTruth.syllables[0];
  const noteDur = sNote.xmax - sNote.beatTime;
  const f3EarlyMid = [];
  const f3Tail = [];
  for (let i = 0; i < singleOut.curves.times.length; i++) {
    const t = singleOut.curves.times[i];
    if (t >= sNote.beatTime + 0.08 && t <= sNote.beatTime + noteDur * 0.80) {
      f3EarlyMid.push(singleOut.curves.f3[i]);
    }
    if (t >= sNote.xmax - 0.055 && t <= sNote.xmax - 0.015) {
      f3Tail.push(singleOut.curves.f3[i]);
    }
  }
  const meanEarlyF3 = f3EarlyMid.reduce((a, b) => a + b, 0) / f3EarlyMid.length;
  const minTailF3 = Math.min(...f3Tail);
  assert.ok(
    meanEarlyF3 > 2400,
    `First 80%+ of "花儿" must keep pure non-retroflex F3 (>2400 Hz), got ${meanEarlyF3.toFixed(1)} Hz`
  );
  assert.ok(
    minTailF3 < 1900,
    `Final 60-100ms of "花儿" must drop F3 into retroflex [ɚ] (<1900 Hz), got ${minTailF3.toFixed(1)} Hz`
  );

  // Melisma deferral: "花儿" (D4) -> "-" (C4): first note must stay 100% non-retroflex!
  const melOut = sing(
    {
      bpm: 100,
      lang: 'zh',
      voice: 'male',
      style: 'pop',
      notes: [
        { pitch: 'D4', beats: 1.0, lyric: '花儿', dynamics: 0.78 },
        { pitch: 'C4', beats: 1.0, lyric: '-', dynamics: 0.74 },
      ],
    },
    { sampleRate: 24000 }
  );
  const mNote0 = melOut.groundTruth.syllables[0];
  const mNote1 = melOut.groundTruth.syllables[1];
  const note0F3 = [];
  const note1TailF3 = [];
  for (let i = 0; i < melOut.curves.times.length; i++) {
    const t = melOut.curves.times[i];
    if (t >= mNote0.beatTime + 0.08 && t <= mNote0.xmax - 0.01) {
      note0F3.push(melOut.curves.f3[i]);
    }
    if (t >= mNote1.xmax - 0.055 && t <= mNote1.xmax - 0.015) {
      note1TailF3.push(melOut.curves.f3[i]);
    }
  }
  assert.ok(
    Math.min(...note0F3) > 2380,
    `Intermediate melisma note on "花儿" must never curl tongue early (min F3=${Math.min(...note0F3).toFixed(1)} Hz)`
  );
  assert.ok(
    Math.min(...note1TailF3) < 1900,
    `Final melisma note of "花儿" must resolve to retroflex er_r at tail (min F3=${Math.min(...note1TailF3).toFixed(1)} Hz)`
  );
});
