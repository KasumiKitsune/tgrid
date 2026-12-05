import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  compileJapaneseUtterance,
  clearJapaneseLexicon,
  getJapaneseLexicon,
  registerJapaneseLexicon,
} from '../dist/frontends/japanese/index.js';
import { compileEnglishUtterance } from '../dist/frontends/english/index.js';
import { synthesizeFromPlan } from '../dist/dsp/index.js';

function interpLinear(knots, t, field) {
  if (knots.length === 0) return 0;
  if (t <= knots[0].t) return knots[0][field];
  for (let i = 0; i + 1 < knots.length; i++) {
    const a = knots[i];
    const b = knots[i + 1];
    if (t >= a.t && t <= b.t) {
      const span = Math.max(1e-9, b.t - a.t);
      const u = (t - a.t) / span;
      return a[field] + (b[field] - a[field]) * u;
    }
  }
  return knots[knots.length - 1][field];
}

function assertMonotonicGaplessGroundTruth(groundTruth, totalDuration, label) {
  for (const tierName of ['syllables', 'phones']) {
    const tier = groundTruth[tierName];
    assert.ok(Array.isArray(tier) && tier.length > 0, `${label}: ${tierName} must be non-empty`);
    assert.ok(Math.abs(tier[0].xmin - 0) < 1e-4, `${label}: ${tierName}[0].xmin must start at 0`);
    for (let i = 0; i < tier.length; i++) {
      const seg = tier[i];
      assert.ok(
        Number.isFinite(seg.xmin) && Number.isFinite(seg.xmax) && seg.xmax > seg.xmin,
        `${label}: ${tierName}[${i}] must have finite xmax > xmin`
      );
      if (i > 0) {
        assert.ok(
          Math.abs(seg.xmin - tier[i - 1].xmax) < 2e-4,
          `${label}: ${tierName} gap/overlap between [${i - 1}] (${tier[i - 1].xmax}) and [${i}] (${seg.xmin})`
        );
      }
    }
    assert.ok(
      Math.abs(tier[tier.length - 1].xmax - totalDuration) < 2e-3,
      `${label}: ${tierName} end (${tier[tier.length - 1].xmax}) must match plan duration (${totalDuration})`
    );
  }
}

function assertCleanAudio(plan, label) {
  const { pcm, sampleRate } = synthesizeFromPlan(plan, { sampleRate: 24000 });
  assert.equal(sampleRate, 24000);
  assert.ok(pcm instanceof Float32Array && pcm.length > 2400, `${label}: expected non-trivial PCM`);
  let peak = 0;
  let maxStep = 0;
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i];
    assert.ok(Number.isFinite(s), `${label}: NaN/Inf at sample ${i}`);
    const a = Math.abs(s);
    if (a > peak) peak = a;
    if (i > 0) {
      const d = Math.abs(s - pcm[i - 1]);
      if (d > maxStep) maxStep = d;
    }
  }
  assert.ok(peak > 0.08 && peak <= 1.05, `${label}: unexpected peak=${peak.toFixed(4)}`);
  assert.ok(maxStep < 0.65, `${label}: click step detected maxStep=${maxStep.toFixed(4)}`);
  return pcm;
}

describe('v0.4.2 Track B — Japanese & English Speech Frontend Singing-Backport Suite', () => {
  it('1. Japanese loanword labiodental [v], 18 foreign digraphs, zero-dep Kanji fallback, and dz/k_u clarity', () => {
    // 1a. ヴァイオリン vs バイオリン: physical labiodental voiced fricative [v] vs bilabial stop [b]
    const vio = compileJapaneseUtterance('ヴァイオリン');
    const bio = compileJapaneseUtterance('バイオリン');

    const vioFirstConsPhone = vio.groundTruth.phones.find((p) => p.role !== 'silence');
    const bioFirstConsPhone = bio.groundTruth.phones.find((p) => p.role !== 'silence');
    assert.equal(vioFirstConsPhone.text, 'v');
    assert.equal(vioFirstConsPhone.role, 'voiced_fricative');
    assert.equal(bioFirstConsPhone.text, 'b');
    assert.equal(bioFirstConsPhone.role, 'voiced_stop');

    assert.equal(vio.plan.stopClosures.length, 0, 'ヴァイオリン [v] must not insert a bilabial stop closure');
    assert.ok(bio.plan.stopClosures.length >= 1, 'バイオリン [b] must retain voiced stop closure');
    assert.equal(vio.plan.consonants[0].kind, 'fricative');
    assert.ok(vio.plan.consonants[0].voiceMod >= 0.75, 'voiced [v] fricative requires strong glottal modulation');

    const vMidT = 0.5 * (vioFirstConsPhone.xmin + vioFirstConsPhone.xmax);
    assert.ok(interpLinear(vio.plan.knots, vMidT, 'av') >= 0.28, '[v] must maintain active glottal voicing');
    assert.equal(interpLinear(vio.plan.knots, vMidT, 'ah'), 0, '[v] must keep cascade ah=0');

    assertCleanAudio(vio.plan, 'ヴァイオリン');

    // Full ヴァ/ヴィ/ヴ/ヴェ/ヴォ and Romaji va/vi/vu/ve/vo parity + 4-way moraic nasal assimilation before [v]
    const kanaV = compileJapaneseUtterance('ヴァ ヴィ ヴ ヴェ ヴォ');
    const romaV = compileJapaneseUtterance('va vi vu ve vo');
    const vPhonesKana = kanaV.groundTruth.phones.filter((p) => p.role === 'voiced_fricative');
    const vPhonesRoma = romaV.groundTruth.phones.filter((p) => p.role === 'voiced_fricative');
    assert.equal(vPhonesKana.length, 5);
    assert.equal(vPhonesRoma.length, 5);
    assert.ok(vPhonesKana.every((p) => p.text === 'v'));
    assert.ok(vPhonesRoma.every((p) => p.text === 'v'));

    const nvAssim = compileJapaneseUtterance('コンヴァート');
    const nasBeforeV = nvAssim.groundTruth.phones.find((p) => p.role === 'moraic_nasal');
    const vAfterNas = nvAssim.groundTruth.phones.find((p) => p.role === 'voiced_fricative');
    assert.ok(nasBeforeV && vAfterNas, 'expected moraic nasal + voiced fricative in コンヴァート');
    assert.equal(nasBeforeV.text, 'm', 'ん before labiodental [v] must assimilate to labial [m]');
    assert.equal(vAfterNas.text, 'v');

    // 1b. Complete 18 loanword digraph coverage
    const digraphs = [
      'シェ', 'ジェ', 'チェ',
      'ツァ', 'ツィ', 'ツェ', 'ツォ',
      'ティ', 'ディ', 'トゥ', 'ドゥ',
      'ファ', 'フィ', 'フェ', 'フォ',
      'ウィ', 'ウェ', 'ウォ',
    ];
    const dgRes = compileJapaneseUtterance(digraphs.join(' '));
    const dgSyls = dgRes.groundTruth.syllables.filter((s) => s.text !== '');
    assert.equal(dgSyls.length, 18, 'all 18 foreign digraphs must segment as single-mora CV units');
    assert.deepEqual(
      dgSyls.map((s) => s.text),
      digraphs
    );
    assert.ok(dgSyls.every((s) => s.moraCount === 1));
    assertCleanAudio(dgRes.plan, '18 loanword digraphs');

    // 1c. Zero-dependency high-frequency Kanji fallback when getJapaneseLexicon() === null
    assert.equal(getJapaneseLexicon(), null, 'default lexicon should be null in zero-dep mode');
    const requiredKanjiWords = [
      '千本桜', '東京', '日本', '今日', '明日', '昨日', '時代', '世界', '音楽', '言葉',
      '心', '桜', '春', '夏', '秋', '冬', '空', '海', '風', '光',
      '夢', '愛', '声', '歌', '花', '月', '雪', '夜', '朝', '私',
      '君', '僕', '先生', '学生', '電話', '時間', '電車', '元気',
    ];
    for (const word of requiredKanjiWords) {
      const wRes = compileJapaneseUtterance(word);
      const active = wRes.groundTruth.syllables.filter((s) => s.text !== '');
      assert.ok(active.length >= 1, `Kanji word ${word} must compile without external lexicon`);
    }

    // Verify Tokyo accent kernels on key fallback words
    const tokyo = compileJapaneseUtterance('東京');
    const tokyoSyls = tokyo.groundTruth.syllables.filter((s) => s.text !== '');
    assert.equal(tokyoSyls[0].accented, false, '東京 [0] must be Heiban unaccented');
    assert.equal(tokyoSyls[1].accented, false);

    const haru = compileJapaneseUtterance('春');
    const haruSyls = haru.groundTruth.syllables.filter((s) => s.text !== '');
    assert.equal(haruSyls[0].accented, true, '春 [1] must carry Atamadaka accent kernel on は');

    const senbonWord = compileJapaneseUtterance('千本桜');
    const senbonWordSyls = senbonWord.groundTruth.syllables.filter((s) => s.text !== '');
    assert.equal(senbonWordSyls[4].accented, true, '千本桜 [5] must carry Nakadaka accent kernel on ざ');

    const kokoroGa = compileJapaneseUtterance('心が');
    const kokoroGaSyls = kokoroGa.groundTruth.syllables.filter((s) => s.text !== '');
    assert.equal(kokoroGaSyls[2].accented, true, '心が [3] Odaka must drop after ろ onto particle が');
    assert.equal(kokoroGaSyls[3].pitch, 'L');

    // Verify external lexicon override still takes precedence over built-in fallback
    registerJapaneseLexicon((text) => (text === '東京' ? { kana: 'とうきょう', accent: 1 } : null));
    try {
      const overridden = compileJapaneseUtterance('東京');
      const ovSyls = overridden.groundTruth.syllables.filter((s) => s.text !== '');
      assert.equal(ovSyls[0].accented, true, 'registered external lexicon must override built-in fallback');
    } finally {
      clearJapaneseLexicon();
    }

    // 1d. Singing-backported post-nasal & phrase-initial dz/dʑ + k_u transient clarity on 千本桜
    const senbon = compileJapaneseUtterance('千本桜の夜に、東京の空と春の風が歌う。');
    assertMonotonicGaplessGroundTruth(senbon.groundTruth, senbon.plan.duration, '千本桜 sentence');
    const zaSyl = senbon.groundTruth.syllables.find((s) => s.text.endsWith('ざ'));
    const kuSyl = senbon.groundTruth.syllables.find((s) => s.text.startsWith('く'));
    assert.ok(zaSyl && kuSyl, 'expected ざ and く syllables in 千本桜');

    // Post-ん ざ must emit a crisp release burst + affricate turbulence (not muffled pure fricative)
    const zaEvents = senbon.plan.consonants.filter(
      (c) => c.start >= zaSyl.xmin - 0.08 && c.start <= zaSyl.xmax
    );
    assert.ok(zaEvents.some((c) => c.kind === 'burst'), 'post-ん ざ must include transient release burst');
    assert.ok(zaEvents.some((c) => c.kind === 'affricate'), 'post-ん ざ must include affricate release');

    // く (k_u) must emit retracted velar burst + affricate release
    const kuBurst = senbon.plan.consonants.find(
      (c) => c.kind === 'burst' && c.start >= kuSyl.xmin - 0.06 && c.start <= kuSyl.xmin + 0.08
    );
    assert.ok(kuBurst, 'く must emit a dedicated velar release burst');
    assert.ok(kuBurst.peak1 >= 1500 && kuBurst.peak1 <= 1900, `expected retracted k_u peak1, got ${kuBurst.peak1}`);
    assertCleanAudio(senbon.plan, '千本桜 full sentence');
  });

  it('2. Japanese post-pause silent-interval Fujisaki F0 pre-positioning eliminates voiced onset scooping', () => {
    const probes = [
      { text: "きょうは、な'みだ", expectHigh: true },
      { text: "きょうは、い'のち", expectHigh: true },
      { text: 'きょうは、ざくら', expectHigh: true },
      { text: 'きょうは、さくら', expectHigh: false },
      { text: 'きょうは、東京へ行く。', expectHigh: false },
    ];

    for (const probe of probes) {
      const res = compileJapaneseUtterance(probe.text);
      const syls = res.groundTruth.syllables;
      const pIdx = syls.findIndex(
        (s, i) => i > 0 && i < syls.length - 1 && s.text === '' && s.xmax - s.xmin >= 0.12
      );
      assert.ok(pIdx > 0, `${probe.text}: expected medial pause syllable`);
      const pause = syls[pIdx];
      const nextSyl = syls[pIdx + 1];

      const f0Pre25 = interpLinear(res.plan.knots, pause.xmax - 0.025, 'f0');
      const f0Pre4 = interpLinear(res.plan.knots, pause.xmax - 0.004, 'f0');
      const f0Onset = interpLinear(res.plan.knots, nextSyl.xmin + 0.005, 'f0');
      const avPre12 = interpLinear(res.plan.knots, pause.xmax - 0.012, 'av');
      const ahPre12 = interpLinear(res.plan.knots, pause.xmax - 0.012, 'ah');

      assert.equal(avPre12, 0, `${probe.text}: silent pre-positioning must keep av=0`);
      assert.equal(ahPre12, 0, `${probe.text}: silent pre-positioning must keep ah=0`);

      const diff25Cents = Math.abs(1200 * Math.log2(f0Onset / f0Pre25));
      const diff4Cents = Math.abs(1200 * Math.log2(f0Onset / f0Pre4));
      assert.ok(
        diff25Cents <= 30,
        `${probe.text}: expected |ΔF0(-25ms -> +5ms)| <= 30c, got ${diff25Cents.toFixed(2)}c`
      );
      assert.ok(
        diff4Cents <= 30,
        `${probe.text}: expected |ΔF0(-4ms -> +5ms)| <= 30c, got ${diff4Cents.toFixed(2)}c`
      );

      if (probe.expectHigh) {
        assert.ok(
          f0Pre25 > res.meta.f0Ref * 1.08,
          `${probe.text}: Atamadaka [1] pre-positioned F0 (${f0Pre25.toFixed(1)} Hz) must exceed hardcoded 0.94*f0Ref`
        );
      } else {
        assert.ok(
          f0Pre25 < res.meta.f0Ref * 0.92,
          `${probe.text}: Heiban [0] pre-positioned F0 (${f0Pre25.toFixed(1)} Hz) must track low phrase onset`
        );
      }
    }
  });

  it('3. Japanese 0.5x–2.5x non-linear consonant agile speed and Fujisaki-coupled dynamic tiltDb', () => {
    const sentence = '千本桜の夜に、切手を買って東京へ行く。';
    const r05 = compileJapaneseUtterance(sentence, { speed: 0.5 });
    const r06 = compileJapaneseUtterance(sentence, { speed: 0.6 });
    const r10 = compileJapaneseUtterance(sentence, { speed: 1.0 });
    const r14 = compileJapaneseUtterance(sentence, { speed: 1.4 });
    const r25 = compileJapaneseUtterance(sentence, { speed: 2.5 });

    assert.equal(r05.meta.speed, 0.5);
    assert.equal(r25.meta.speed, 2.5);
    assert.ok(r05.plan.duration > r06.plan.duration, '0.5x must be slower than legacy 0.6x clamp');
    assert.ok(r06.plan.duration > r10.plan.duration);
    assert.ok(r10.plan.duration > r14.plan.duration);
    assert.ok(r14.plan.duration > r25.plan.duration, '2.5x must be faster than legacy 1.4x clamp');

    for (const [tag, res] of [['0.5x', r05], ['1.0x', r10], ['2.5x', r25]]) {
      assertMonotonicGaplessGroundTruth(res.groundTruth, res.plan.duration, `JA ${tag}`);
      // Strict voiced-vowel ah===0 isolation guard even at 2.5x
      for (const ph of res.groundTruth.phones) {
        if (ph.role === 'vowel') {
          for (const k of res.plan.knots) {
            if (k.t >= ph.xmin + 0.0056 && k.t <= ph.xmax - 0.0056) {
              assert.equal(k.ah, 0, `JA ${tag}: ah leak (${k.ah}) inside vowel ${ph.text} at t=${k.t}`);
            }
          }
        }
      }
    }

    // Non-linear consonant compression floor (>= 0.35x) + preserved geminate timing on 切手 (きって)
    const kitte10 = compileJapaneseUtterance('きって', { speed: 1.0 });
    const kitte25 = compileJapaneseUtterance('きって', { speed: 2.5 });
    const cons10 = kitte10.groundTruth.phones.find((p) => p.text === 'k');
    const cons25 = kitte25.groundTruth.phones.find((p) => p.text === 'k');
    const ratioK = (cons25.xmax - cons25.xmin) / (cons10.xmax - cons10.xmin);
    assert.ok(ratioK >= 0.34 && ratioK <= 0.72, `expected agile bounded consonant ratio on [k], got ${ratioK.toFixed(3)}`);

    // Dynamic tiltDb coupling: every knot has numeric tiltDb; Accent Nucleus brighter than final tail
    assert.ok(
      r10.plan.knots.every((k) => typeof k.tiltDb === 'number' && Number.isFinite(k.tiltDb)),
      'all Japanese knots must carry finite numeric tiltDb'
    );
    const accentedSyl = r10.groundTruth.syllables.find((s) => s.accented);
    assert.ok(accentedSyl, 'expected accented syllable in sentence');
    const nucleusKnots = r10.plan.knots.filter(
      (k) => k.t >= accentedSyl.xmin && k.t <= accentedSyl.xmax && k.av > 0.25
    );
    const minNucleusTilt = Math.min(...nucleusKnots.map((k) => k.tiltDb));
    const activeSyls = r10.groundTruth.syllables.filter((s) => s.text !== '');
    const lastSyl = activeSyls[activeSyls.length - 1];
    const tailKnots = r10.plan.knots.filter(
      (k) => k.t >= lastSyl.xmin && k.t <= lastSyl.xmax && k.av > 0.1
    );
    const maxTailTilt = Math.max(...tailKnots.map((k) => k.tiltDb));

    assert.ok(minNucleusTilt <= -1.2, `expected bright negative tiltDb on Accent Nucleus, got ${minNucleusTilt.toFixed(2)} dB`);
    assert.ok(maxTailTilt >= 2.2, `expected warm positive tiltDb damping on sentence tail, got ${maxTailTilt.toFixed(2)} dB`);
    assertCleanAudio(r25.plan, 'JA 2.5x');
  });

  it('4. English post-pause silent-interval Pierrehumbert F0 pre-positioning eliminates voiced onset scooping', () => {
    const probes = [
      'Hello. Many people agree.',
      'Wait. Really?',
      'Stop, never give up.',
      'Listen. Where are you going?',
    ];

    for (const text of probes) {
      const res = compileEnglishUtterance(text);
      const syls = res.groundTruth.syllables;
      const pIdx = syls.findIndex(
        (s, i) => i > 0 && i < syls.length - 1 && s.text === '' && s.xmax - s.xmin >= 0.10
      );
      assert.ok(pIdx > 0, `${text}: expected medial pause`);
      const pause = syls[pIdx];
      const nextSyl = syls[pIdx + 1];

      const f0Pre25 = interpLinear(res.plan.knots, pause.xmax - 0.025, 'f0');
      const f0Pre6 = interpLinear(res.plan.knots, pause.xmax - 0.006, 'f0');
      const f0Onset = interpLinear(res.plan.knots, nextSyl.xmin + 0.005, 'f0');
      const avPre12 = interpLinear(res.plan.knots, pause.xmax - 0.012, 'av');

      assert.equal(avPre12, 0, `${text}: silent pre-positioning must keep av=0`);
      const diff25Cents = Math.abs(1200 * Math.log2(f0Onset / f0Pre25));
      const diff6Cents = Math.abs(1200 * Math.log2(f0Onset / f0Pre6));
      assert.ok(
        diff25Cents <= 25,
        `${text}: expected |ΔF0(-25ms -> +5ms)| <= 25c, got ${diff25Cents.toFixed(2)}c`
      );
      assert.ok(
        diff6Cents <= 25,
        `${text}: expected |ΔF0(-6ms -> +5ms)| <= 25c, got ${diff6Cents.toFixed(2)}c`
      );
    }

    // Verify H* statement onset vs L* yes/no question onset differentiate silent pre-positioned F0
    const stmt = compileEnglishUtterance('Hello. Many people agree.');
    const ynQ = compileEnglishUtterance('Wait. Really?');
    const pStmt = stmt.groundTruth.syllables.find((s, i) => i > 0 && s.text === '' && s.xmax - s.xmin >= 0.10);
    const pYnQ = ynQ.groundTruth.syllables.find((s, i) => i > 0 && s.text === '' && s.xmax - s.xmin >= 0.10);
    const f0PreStmt = interpLinear(stmt.plan.knots, pStmt.xmax - 0.025, 'f0');
    const f0PreYnQ = interpLinear(ynQ.plan.knots, pYnQ.xmax - 0.025, 'f0');
    assert.ok(
      Math.abs(f0PreStmt - f0PreYnQ) >= 12,
      `expected Pierrehumbert H* (${f0PreStmt.toFixed(1)} Hz) vs L* (${f0PreYnQ.toFixed(1)} Hz) pre-positioning differentiation`
    );
  });

  it('5. English natural space-separated cross-word C+V liaison and flapping ("hold on", "far away", "in a moment", "check it out")', () => {
    const cases = [
      { text: 'hold on', leftIdx: 1, rightIdx: 2, minBoundaryAv: 0.32 },
      { text: 'far away', leftIdx: 1, rightIdx: 2, minBoundaryAv: 0.38 },
      { text: 'in a moment', leftIdx: 1, rightIdx: 2, minBoundaryAv: 0.35 },
      { text: 'check it out', leftIdx: 2, rightIdx: 3, minBoundaryAv: 0.18 },
    ];

    for (const c of cases) {
      const res = compileEnglishUtterance(c.text);
      assertMonotonicGaplessGroundTruth(res.groundTruth, res.plan.duration, c.text);

      const sLeft = res.groundTruth.syllables[c.leftIdx];
      const sRight = res.groundTruth.syllables[c.rightIdx];
      assert.equal(sLeft.xmax, sRight.xmin, `${c.text}: expected zero pause gap across liaison boundary`);

      const boundary = sRight.xmin;
      const winKnots = res.plan.knots.filter((k) => k.t >= boundary - 0.030 && k.t <= boundary + 0.030);
      assert.ok(winKnots.length >= 2, `${c.text}: expected knots around C+V boundary`);
      for (const k of winKnots) {
        assert.ok(
          k.av >= c.minBoundaryAv,
          `${c.text}: voicing drop av=${k.av.toFixed(3)} < ${c.minBoundaryAv} at t=${k.t.toFixed(4)}`
        );
        assert.ok(k.f0 > 80, `${c.text}: zero/invalid F0 across C+V liaison at t=${k.t.toFixed(4)}`);
      }

      assertCleanAudio(res.plan, c.text);
    }

    // Specific phonetic checks:
    // "check it out": intervocalic word-final /t/ of "it" before "out" flaps to [ɾ] with zero SIL gap
    const checkItOut = compileEnglishUtterance('check it out');
    const phonesCio = checkItOut.groundTruth.phones;
    const flapIdx = phonesCio.findIndex((p) => p.text === 'ɾ' && p.role === 'tap');
    assert.ok(flapIdx > 0, '"check it out" must realize intervocalic /t/ in "it out" as alveolar tap [ɾ]');
    assert.equal(phonesCio[flapIdx - 1].text, 'ɪ');
    assert.equal(phonesCio[flapIdx + 1].text, 'aʊ');

    // "in a moment": nasal carryover across "in -> a"
    const inAMoment = compileEnglishUtterance('in a moment');
    const sylA = inAMoment.groundTruth.syllables[2];
    const wNasEarlyA = interpLinear(inAMoment.plan.knots, sylA.xmin + 0.008, 'wNas');
    assert.ok(wNasEarlyA >= 0.08, `expected smooth nasal carryover into "a" in "in a moment", got wNas=${wNasEarlyA.toFixed(3)}`);

    // Pausing punctuation MUST still block liaison/flapping ("check it, out")
    const paused = compileEnglishUtterance('check it, out');
    assert.ok(
      !paused.groundTruth.phones.some((p) => p.text === 'ɾ'),
      'comma pause in "check it, out" must block cross-word flapping'
    );
  });

  it('6. English 0.5x–2.5x non-linear consonant agile speed and stress-coupled dynamic tiltDb', () => {
    const sentence = 'Show me the bright light right away, please.';
    const r05 = compileEnglishUtterance(sentence, { speed: 0.5 });
    const r06 = compileEnglishUtterance(sentence, { speed: 0.6 });
    const r10 = compileEnglishUtterance(sentence, { speed: 1.0 });
    const r14 = compileEnglishUtterance(sentence, { speed: 1.4 });
    const r25 = compileEnglishUtterance(sentence, { speed: 2.5 });

    assert.equal(r05.meta.speed, 0.5);
    assert.equal(r25.meta.speed, 2.5);
    assert.ok(r05.plan.duration > r06.plan.duration, '0.5x must be slower than legacy 0.6x clamp');
    assert.ok(r06.plan.duration > r10.plan.duration);
    assert.ok(r10.plan.duration > r14.plan.duration);
    assert.ok(r14.plan.duration > r25.plan.duration, '2.5x must be faster than legacy 1.4x clamp');

    for (const [tag, res] of [['0.5x', r05], ['1.0x', r10], ['2.5x', r25]]) {
      assertMonotonicGaplessGroundTruth(res.groundTruth, res.plan.duration, `EN ${tag}`);
    }

    // Verify non-linear consonant floor (>= 0.35x), sibilant clarity (/ʃ, s/), and stressed /aɪ/ F2 glide at 2.5x
    const sh10 = r10.groundTruth.phones.find((p) => p.text === 'ʃ');
    const sh25 = r25.groundTruth.phones.find((p) => p.text === 'ʃ');
    const shRatio = (sh25.xmax - sh25.xmin) / (sh10.xmax - sh10.xmin);
    assert.ok(shRatio >= 0.35 && shRatio <= 0.75, `expected bounded non-linear sibilant ratio, got ${shRatio.toFixed(3)}`);

    const sibilantEvents25 = r25.plan.consonants.filter((c) => c.kind === 'fricative' && c.bpLow >= 1800);
    assert.ok(sibilantEvents25.length >= 2, '2.5x must retain distinct high-frequency sibilant events');

    const aiPhone25 = r25.groundTruth.phones.find((p) => p.text === 'aɪ');
    assert.ok(aiPhone25, 'expected stressed diphthong aɪ at 2.5x');
    const f2Start25 = interpLinear(r25.plan.knots, aiPhone25.xmin + 0.012, 'f2');
    const f2End25 = interpLinear(r25.plan.knots, aiPhone25.xmax - 0.010, 'f2');
    assert.ok(
      f2End25 - f2Start25 >= 300,
      `stressed /aɪ/ at 2.5x must preserve clear upward F2 trajectory (>=300 Hz), got ${(f2End25 - f2Start25).toFixed(1)} Hz`
    );

    // Stress-coupled dynamic tiltDb: primary stress brighter than unstressed schwa & declarative L-L% tail
    assert.ok(
      r10.plan.knots.every((k) => typeof k.tiltDb === 'number' && Number.isFinite(k.tiltDb)),
      'all English knots must carry finite numeric tiltDb'
    );
    const stressedSyls = r10.groundTruth.syllables.filter((s) => s.stress === 1);
    const unstressedSyls = r10.groundTruth.syllables.filter((s) => s.text !== '' && s.stress === 0);
    assert.ok(stressedSyls.length >= 2 && unstressedSyls.length >= 2);

    const stressedKnots = r10.plan.knots.filter((k) =>
      k.av > 0.25 && stressedSyls.some((s) => k.t >= s.xmin && k.t <= s.xmax)
    );
    const unstressedKnots = r10.plan.knots.filter((k) =>
      k.av > 0.15 && unstressedSyls.some((s) => k.t >= s.xmin && k.t <= s.xmax)
    );
    const activeSyls = r10.groundTruth.syllables.filter((s) => s.text !== '');
    const finalSyl = activeSyls[activeSyls.length - 1];
    const finalTailKnots = r10.plan.knots.filter(
      (k) => k.t >= finalSyl.xmin && k.t <= finalSyl.xmax && k.av > 0.1
    );

    const minStressedTilt = Math.min(...stressedKnots.map((k) => k.tiltDb));
    const meanUnstressedTilt =
      unstressedKnots.reduce((acc, k) => acc + k.tiltDb, 0) / unstressedKnots.length;
    const maxFinalTilt = Math.max(...finalTailKnots.map((k) => k.tiltDb));

    assert.ok(
      minStressedTilt <= -1.6,
      `expected bright negative tiltDb on stressed focus nucleus, got ${minStressedTilt.toFixed(2)} dB`
    );
    assert.ok(
      meanUnstressedTilt - minStressedTilt >= 3.2,
      `expected >=3.2 dB tilt contrast between unstressed schwa (${meanUnstressedTilt.toFixed(2)}) and stressed nucleus (${minStressedTilt.toFixed(2)})`
    );
    assert.ok(
      maxFinalTilt >= 2.5,
      `expected warm positive tiltDb damping on declarative L-L% tail, got ${maxFinalTilt.toFixed(2)} dB`
    );

    assertCleanAudio(r25.plan, 'EN 2.5x');
  });
});
