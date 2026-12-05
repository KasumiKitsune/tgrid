import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MAX_SPEECH_DURATION_SEC,
  MAX_SING_DURATION_SEC,
  MAX_SYNTH_DURATION_SEC,
  synthesize,
  synthesizeToWav,
  synthesizeFromPlan,
  compileMultilingualUtterance,
  compileMandarinUtterance,
  registerHanziResolver,
  clearHanziResolver,
  getHanziResolver,
} from 'klatt-lf-synth';
import {
  MAX_SPEECH_DURATION_SEC as BROWSER_MAX_SPEECH_DURATION_SEC,
  synthesizeAsync,
} from 'klatt-lf-synth/browser';
import {
  SINGING_HANZI_PINYIN,
  SINGING_POLYPHONE_PHRASES,
  resolveMandarinSingingLyrics,
} from 'klatt-lf-synth/singing';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';
import { getBuiltinHanziMap } from '../dist/frontends/mandarin/builtinHanzi.js';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function nearestPositiveCurveF0(curves, targetSec) {
  let bestF0 = 0;
  let bestDt = Infinity;
  for (let i = 0; i < curves.times.length; i++) {
    const f0 = curves.f0[i];
    if (f0 <= 0) continue;
    const dt = Math.abs(curves.times[i] - targetSec);
    if (dt < bestDt) {
      bestDt = dt;
      bestF0 = f0;
    }
  }
  return bestF0;
}

function assertCleanFiniteAudio(pcm, label) {
  assert.ok(pcm instanceof Float32Array && pcm.length > 1000, `${label}: expected non-empty PCM`);
  let peak = 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i];
    assert.ok(Number.isFinite(v), `${label}: non-finite sample at ${i}`);
    const a = Math.abs(v);
    if (a > peak) peak = a;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / pcm.length);
  assert.ok(peak >= 0.18 && peak <= 0.999, `${label}: peak ${peak.toFixed(4)} out of bounds`);
  assert.ok(rms >= 0.015, `${label}: rms ${rms.toFixed(4)} too weak`);
}

describe('v0.4.2 Track A — Long Speech Ceiling, Unified 3755+ Zero-Dep Hanzi, Mandarin Pause F0, 0.5-2.5x Speed & Klatt Tilt/F1', () => {
  it('1. exports MAX_SPEECH_DURATION_SEC = 600.0 with .d.ts parity, unlocks >25s speech in synthesize/synthesizeAsync, and pre-anchors mixed-language pause F0', async () => {
    assert.equal(MAX_SPEECH_DURATION_SEC, 600.0);
    assert.equal(BROWSER_MAX_SPEECH_DURATION_SEC, 600.0);
    assert.equal(MAX_SING_DURATION_SEC, 600.0);
    // Low-level /dsp MAX_SYNTH_DURATION_SEC contract remains 25.0s
    assert.equal(MAX_SYNTH_DURATION_SEC, 25.0);

    const rootDts = readFileSync(path.join(pkgRoot, 'dist/index.d.ts'), 'utf8');
    const browserDts = readFileSync(path.join(pkgRoot, 'dist/browser.d.ts'), 'utf8');
    assert.match(rootDts, /\bMAX_SPEECH_DURATION_SEC\b/);
    assert.match(browserDts, /\bMAX_SPEECH_DURATION_SEC\b/);

    clearHanziResolver();
    try {
      // >40s multi-stanza Mandarin passage must NOT truncate at 25.0s
      const longPassage = Array(8)
        .fill('床前明月光，疑是地上霜。举头望明月，低头思故乡。')
        .join('');
      const syncOut = synthesize(longPassage, { sampleRate: 16000, oversample: 2 });
      assert.equal(syncOut.meta.syllableCount, 160);
      assert.ok(
        syncOut.plan.duration > 38.0,
        `Expected >38s plan duration, got ${syncOut.plan.duration.toFixed(2)}s`
      );
      assert.ok(
        Math.abs(syncOut.duration - syncOut.plan.duration) < 0.02,
        `synthesize() truncated long speech: rendered ${syncOut.duration.toFixed(2)}s vs plan ${syncOut.plan.duration.toFixed(2)}s`
      );
      assertCleanFiniteAudio(syncOut.pcm, 'long-speech-sync');

      // Explicit options.maxDurationSec override must still be respected in synthesize / synthesizeToWav / synthesizeAsync
      const cappedWav = synthesizeToWav(longPassage, {
        sampleRate: 16000,
        oversample: 2,
        maxDurationSec: 4.5,
      });
      assert.ok(Math.abs(cappedWav.duration - 4.5) < 0.02, `Expected capped 4.5s, got ${cappedWav.duration}`);

      const asyncLong = await synthesizeAsync(
        Array(7).fill('今天我们测试一下语音合成系统的长文本表现。').join(''),
        { speed: 1.0 },
        { sampleRate: 16000, oversample: 2 }
      );
      assert.ok(asyncLong.duration > 30.0, `synthesizeAsync must render >30s without 25s cutoff, got ${asyncLong.duration.toFixed(2)}s`);
      assert.ok(Math.abs(asyncLong.duration - asyncLong.plan.duration) < 0.02);

      // Mixed-language speed [0.5, 2.5] & inter-span silent F0 pre-anchoring
      const mixSlow = compileMultilingualUtterance('Please check, 今天天气真不错。', { speed: 0.5 });
      const mixFast = compileMultilingualUtterance('Please check, 今天天气真不错。', { speed: 2.5 });
      assert.equal(mixSlow.meta.speed, 0.5);
      assert.equal(mixFast.meta.speed, 2.5);
      assert.ok(mixSlow.plan.duration > mixFast.plan.duration * 2.2);

      const mixComp = compileMultilingualUtterance('Please check the schedule, 今天天气真不错。', {
        voice: 'female',
      });
      const jinSyl = mixComp.groundTruth.syllables.find((s) => s.text === '今');
      assert.ok(jinSyl, 'Expected Mandarin span starting with 今');
      const jinVoicedKnot = mixComp.plan.knots.find(
        (k) => k.t >= jinSyl.xmin && (k.av ?? 0) > 0.12
      );
      const prePauseSilentKnots = mixComp.plan.knots.filter(
        (k) => k.t >= jinSyl.xmin - 0.10 && k.t < jinSyl.xmin && (k.av ?? 0) === 0
      );
      assert.ok(jinVoicedKnot && prePauseSilentKnots.length >= 2);
      const lastSilF0 = prePauseSilentKnots[prePauseSilentKnots.length - 1].f0 ?? 0;
      const jumpCents = Math.abs(1200 * Math.log2((jinVoicedKnot.f0 ?? 1) / lastSilF0));
      assert.ok(
        jumpCents < 35,
        `Mixed-language pause tail must pre-anchor silent F0 to next span voiced onset (<35c), got ${jumpCents.toFixed(1)}c`
      );
    } finally {
      installHanziResolver();
    }
  });

  it('2. provides unified zero-dependency 3755+ GB2312 Hanzi & polyphone lexicon while keeping external resolver priority', () => {
    clearHanziResolver();
    assert.equal(getHanziResolver(), null);

    try {
      // Verify builtinHanzi.js has zero runtime dependency on pinyin-pro
      const builtinJs = readFileSync(
        path.join(pkgRoot, 'dist/frontends/mandarin/builtinHanzi.js'),
        'utf8'
      );
      assert.equal(/pinyin-pro/.test(builtinJs), false, 'builtinHanzi.js must never import pinyin-pro');

      const map = getBuiltinHanziMap(true);
      assert.equal(Object.getPrototypeOf(map), null, 'Hanzi map must use null prototype');
      assert.equal(Object.isFrozen(map), true, 'Hanzi map must be frozen');
      assert.ok(
        Object.keys(map).length >= 3755,
        `Expected >= 3755 GB2312 Level-1 + classical chars, got ${Object.keys(map).length}`
      );
      assert.ok(Object.keys(SINGING_HANZI_PINYIN).length >= 3755);
      assert.ok(Object.keys(SINGING_POLYPHONE_PHRASES).length >= 400);

      // Out-of-the-box classical poem (20 syllables) & modern technical sentence (20 syllables)
      const poem = synthesize('床前明月光，疑是地上霜。举头望明月，低头思故乡。', {
        sampleRate: 16000,
        oversample: 2,
      });
      assert.equal(poem.meta.syllableCount, 20);
      assertCleanFiniteAudio(poem.pcm, 'jingyesi-zero-dep');

      const modern = synthesize('今天我们测试一下语音合成系统的长文本表现。', {
        sampleRate: 16000,
        oversample: 2,
      });
      assert.equal(modern.meta.syllableCount, 20);
      assert.equal(
        modern.tokens.find((t) => t.hanzi === '长')?.pinyin,
        'chang2',
        '长文本 must disambiguate 长 as chang2'
      );
      assertCleanFiniteAudio(modern.pcm, 'modern-20-syl-zero-dep');

      // 43-syllable benchmark paragraph & lexicalNeutralTone true vs false parity
      const bench43 = compileMandarinUtterance(
        '你好世界。今天天气真不错，我们一起去公园散步吧。银行行长说，这个问题其实很容易解决。你准备好了吗？'
      );
      assert.equal(bench43.meta.syllableCount, 43);

      const dxNeutral = compileMandarinUtterance('东西', { lexicalNeutralTone: true });
      const dxCitation = compileMandarinUtterance('东西', { lexicalNeutralTone: false });
      assert.deepEqual(dxNeutral.tokens.map((t) => t.pinyin), ['dong1', 'xi5']);
      assert.deepEqual(dxCitation.tokens.map((t) => t.pinyin), ['dong1', 'xi1']);

      // Singing cross-melisma polyphones remain 100% intact
      const singLyrics = resolveMandarinSingingLyrics([
        '长', '-', '亭', 'R', '长', '-', '大', 'R', '今', '~', '朝', 'R', '还', '-', '乡', 'R', '还', '是',
      ]);
      assert.equal(singLyrics[0].pinyin, 'chang2');
      assert.equal(singLyrics[4].pinyin, 'zhang3');
      assert.equal(singLyrics[8].pinyin, 'jin1');
      assert.equal(singLyrics[10].pinyin, 'zhao1');
      assert.equal(singLyrics[12].pinyin, 'huan2');
      assert.equal(singLyrics[16].pinyin, 'hai2');
      assert.equal(singLyrics[17].pinyin, 'shi5');

      // External registerHanziResolver retains top priority
      registerHanziResolver((raw) => ({
        items: Array.from(raw).map((ch) => ({
          kind: 'hanzi',
          char: ch,
          pinyinNum: ch === '行' ? 'hang2' : 'ce4',
          overridden: true,
        })),
      }));
      const customComp = compileMandarinUtterance('行');
      assert.equal(customComp.tokens[0].pinyin, 'hang2');
    } finally {
      installHanziResolver();
    }
  });

  it('3. pre-anchors post-pause silent glottal F0 >= 25ms ahead of onset, eliminating +400c 2ms pitch scoop on hao3 . ma1 / hao3 , na4 / hao3 . la1', () => {
    const probes = [
      { input: 'hao3 . ma1', secondRaw: 'ma1' },
      { input: 'hao3 , na4', secondRaw: 'na4' },
      { input: 'hao3 . la1', secondRaw: 'la1' },
    ];

    for (const { input, secondRaw } of probes) {
      const out = synthesize(input, { voice: 'female', sampleRate: 24000 });
      const activeSyls = out.groundTruth.syllables.filter((s) => s.tone > 0);
      assert.equal(activeSyls.length, 2);
      const syl2 = activeSyls[1];
      assert.equal(syl2.rawPinyin, secondRaw);

      const sonPhone = out.groundTruth.phones.find(
        (p) => p.role === 'sonorant_initial' && Math.abs(p.xmin - syl2.xmin) < 1e-4
      );
      const vowelPhone = out.groundTruth.phones.find(
        (p) => p.role === 'vowel' && p.xmin >= syl2.xmin - 1e-4 && p.xmax <= syl2.xmax + 1e-4
      );
      assert.ok(sonPhone && vowelPhone, `${input}: expected sonorant_initial + vowel on ${secondRaw}`);

      // Check silent knots at least 25ms before syl2 onset already pre-anchor F0 to target
      const earlyAnchorKnots = out.plan.knots.filter(
        (k) => k.t <= syl2.xmin - 0.025 && k.t >= syl2.xmin - 0.22 && (k.av ?? 0) === 0
      );
      const firstVoicedKnot = out.plan.knots.find(
        (k) => k.t >= syl2.xmin && (k.av ?? 0) > 0.2
      );
      const immPreKnot = [...out.plan.knots].reverse().find((k) => k.t < syl2.xmin);
      assert.ok(earlyAnchorKnots.length >= 1 && firstVoicedKnot && immPreKnot);

      const preAnchorF0 = earlyAnchorKnots[earlyAnchorKnots.length - 1].f0 ?? 0;
      const preAnchorDiffCents = Math.abs(
        1200 * Math.log2((firstVoicedKnot.f0 ?? 1) / preAnchorF0)
      );
      const twoMsDiffCents = Math.abs(
        1200 * Math.log2((firstVoicedKnot.f0 ?? 1) / (immPreKnot.f0 ?? 1))
      );

      assert.ok(
        preAnchorDiffCents < 25,
        `${input}: silent F0 >=25ms before onset must match target within 25c, got ${preAnchorDiffCents.toFixed(1)}c`
      );
      assert.ok(
        twoMsDiffCents < 20,
        `${input}: eliminated 2ms F0 cliff (<20c), got ${twoMsDiffCents.toFixed(1)}c`
      );

      // Rendered DSP F0 trajectory from sonorant onset (+10ms) to vowel steady onset (+15ms) must not scoop
      const f0SonOnset = nearestPositiveCurveF0(out.curves, sonPhone.xmin + 0.010);
      const f0VowelOnset = nearestPositiveCurveF0(out.curves, vowelPhone.xmin + 0.015);
      const renderedScoopCents = Math.abs(1200 * Math.log2(f0VowelOnset / f0SonOnset));
      assert.ok(
        renderedScoopCents < 30,
        `${input}: rendered sonorant-to-vowel onset F0 scoop must be <30c, got ${renderedScoopCents.toFixed(1)}c (${f0SonOnset.toFixed(1)} -> ${f0VowelOnset.toFixed(1)} Hz)`
      );
    }
  });

  it('4. unlocks 0.5x-2.5x Mandarin speed with power-law consonant agility (>=0.35x floor) and +0.5~+1.8 dB HF voiceless clarity boost', () => {
    assert.equal(compileMandarinUtterance('ni3 hao3', { speed: 0.2 }).meta.speed, 0.5);
    assert.equal(compileMandarinUtterance('ni3 hao3', { speed: 4.0 }).meta.speed, 2.5);
    assert.equal(compileMandarinUtterance('ni3 hao3', { speed: Number.NaN }).meta.speed, 1.0);

    const text = '春天穿超长衬衫吃炒菜，四是四十是十。';
    const c05 = compileMandarinUtterance(text, { speed: 0.5 });
    const c10 = compileMandarinUtterance(text, { speed: 1.0 });
    const c15 = compileMandarinUtterance(text, { speed: 1.5 });
    const c20 = compileMandarinUtterance(text, { speed: 2.0 });
    const c25 = compileMandarinUtterance(text, { speed: 2.5 });

    assert.ok(
      c05.plan.duration > c10.plan.duration * 1.65 &&
        c10.plan.duration > c15.plan.duration &&
        c15.plan.duration > c20.plan.duration &&
        c20.plan.duration > c25.plan.duration,
      'Total utterance duration must decrease monotonically across 0.5x -> 1.0x -> 1.5x -> 2.0x -> 2.5x'
    );

    // Consonant agility compression ratio checks against 1.0x baseline (>= 0.35x floor)
    const consDur = (comp, idx) => {
      const ps = comp.groundTruth.phones.filter(
        (p) => p.role === 'aspiration' || p.role === 'fricative' || p.role === 'affricate_release'
      );
      return ps[idx].xmax - ps[idx].xmin;
    };
    for (let idx = 0; idx < 6; idx++) {
      const d10 = consDur(c10, idx);
      const d20 = consDur(c20, idx);
      const d25 = consDur(c25, idx);
      const ratio20 = d20 / d10;
      const ratio25 = d25 / d10;
      assert.ok(
        ratio20 >= 0.35 && ratio20 < 0.56,
        `Consonant[${idx}] 2.0x/1.0x ratio expected in [0.35, 0.56), got ${ratio20.toFixed(3)}`
      );
      assert.ok(
        ratio25 >= 0.35 && ratio25 < ratio20,
        `Consonant[${idx}] 2.5x/1.0x ratio must respect 0.35x floor and tighten beyond 2.0x, got ${ratio25.toFixed(3)}`
      );
    }

    // Voiceless burst/fricative clarity boost for speed > 1.3 (+0.5 ~ +1.8 dB), 0 dB at <= 1.3
    const c13 = compileMandarinUtterance(text, { speed: 1.3 });
    assert.equal(c13.plan.consonants[0].ampRel, c10.plan.consonants[0].ampRel);

    for (const [label, comp] of [
      ['1.5x', c15],
      ['2.0x', c20],
      ['2.5x', c25],
    ]) {
      const boostDb =
        20 * Math.log10(Number(comp.plan.consonants[0].ampRel) / Number(c10.plan.consonants[0].ampRel));
      assert.ok(
        boostDb >= 0.5 && boostDb <= 1.8,
        `${label}: expected voiceless clarity gain in [+0.5, +1.8] dB, got +${boostDb.toFixed(2)} dB`
      );
    }

    // Synthesize 2.0x & 2.5x speech: verify zero clipping and preserved vowel formant clarity
    const syn20 = synthesize(text, { voice: 'female', speed: 2.0, sampleRate: 24000 });
    const syn25 = synthesize(text, { voice: 'male', speed: 2.5, sampleRate: 24000 });
    assertCleanFiniteAudio(syn20.pcm, 'mandarin-2.0x');
    assertCleanFiniteAudio(syn25.pcm, 'mandarin-2.5x');

    const vowelPhones20 = syn20.groundTruth.phones.filter((p) => p.role === 'vowel');
    assert.ok(
      vowelPhones20.every((vp) => vp.xmax - vp.xmin >= 0.032),
      '2.0x Mandarin vowels must retain >= 32ms uncrushed nucleus duration'
    );
  });

  it('5. couples dynamic Klatt tiltDb across T1/T4 focal peaks vs T5/phrase-final sigh and enforces smooth F1 >= 1.06 F0 above 260 Hz on open/close vowels', () => {
    const comp = compileMandarinUtterance('妈妈今天真高兴，我们一起去散步吧。', {
      voice: 'female',
    });

    // Verify all knots carry finite tiltDb
    assert.ok(
      comp.plan.knots.every((k) => typeof k.tiltDb === 'number' && Number.isFinite(k.tiltDb)),
      'Every Mandarin knot must carry finite numeric tiltDb'
    );

    const findSyl = (ch) => comp.groundTruth.syllables.find((s) => s.text === ch);
    const tianSyl = findSyl('天'); // Tone 1 high plateau
    const xingSyl = findSyl('兴'); // Tone 4 peak
    const menSyl = findSyl('们');  // Tone 5 neutral clitic
    const baSyl = findSyl('吧');   // Phrase-final neutral sighing tail
    assert.ok(tianSyl && xingSyl && menSyl && baSyl);

    const voicedKnotsIn = (sy) =>
      comp.plan.knots.filter((k) => k.t >= sy.xmin && k.t <= sy.xmax && (k.av ?? 0) > 0.2);

    const t1MinTilt = Math.min(...voicedKnotsIn(tianSyl).map((k) => Number(k.tiltDb)));
    const t4MinTilt = Math.min(...voicedKnotsIn(xingSyl).map((k) => Number(k.tiltDb)));
    const t5MeanTilt =
      voicedKnotsIn(menSyl).reduce((s, k) => s + Number(k.tiltDb), 0) /
      voicedKnotsIn(menSyl).length;
    const tailKnots = comp.plan.knots.filter((k) => k.t >= baSyl.xmax - 0.025 && k.t <= baSyl.xmax + 0.01);
    const maxSighTilt = Math.max(...tailKnots.map((k) => Number(k.tiltDb)));

    assert.ok(
      t1MinTilt <= -1.5 && t1MinTilt >= -2.8,
      `Tone 1 high plateau tiltDb expected in [-2.8, -1.5] dB, got ${t1MinTilt.toFixed(2)} dB`
    );
    assert.ok(
      t4MinTilt <= -1.5 && t4MinTilt >= -2.8,
      `Tone 4 peak tiltDb expected in [-2.8, -1.5] dB, got ${t4MinTilt.toFixed(2)} dB`
    );
    assert.ok(
      t5MeanTilt >= 3.0 && t5MeanTilt <= 6.0,
      `Neutral Tone 5 tiltDb expected in [+3.0, +6.0] dB, got +${t5MeanTilt.toFixed(2)} dB`
    );
    assert.ok(
      maxSighTilt >= 3.5 && maxSighTilt <= 6.0,
      `Phrase-final sighing tail tiltDb expected in [+3.5, +6.0] dB, got +${maxSighTilt.toFixed(2)} dB`
    );

    // High-pitch (>260 Hz) close-vowel anti-muffle F1 >= 1.06 * F0 tracking (while constricted consonants keep low F1)
    const highClose = synthesize('米妮一鱼乌西居？', {
      voice: 'female_bright',
      f0Scale: 1.32,
      vtScale: 1.08,
      sampleRate: 24000,
    });
    assertCleanFiniteAudio(highClose.pcm, 'high-f0-close-vowels');

    const vowelPhones = highClose.groundTruth.phones.filter((p) => p.role === 'vowel');
    let checkedHighKnots = 0;
    for (const vp of vowelPhones) {
      for (const k of highClose.plan.knots) {
        if (
          k.t >= vp.xmin + 0.002 &&
          k.t <= vp.xmax - 0.002 &&
          (k.av ?? 0) > 0.08 &&
          (k.wNas ?? 0) < 0.45 &&
          (k.f0 ?? 0) > 260
        ) {
          checkedHighKnots++;
          const ratio = Number(k.f1) / Number(k.f0);
          assert.ok(
            ratio >= 1.06,
            `Voiced vowel knot at t=${k.t.toFixed(3)}s (F0=${Number(k.f0).toFixed(1)}Hz) violated F1 >= 1.06*F0: F1=${Number(k.f1).toFixed(1)}Hz (ratio=${ratio.toFixed(4)})`
          );
        }
      }
    }
    assert.ok(checkedHighKnots >= 30, `Expected >=30 high-F0 vowel knots tested, got ${checkedHighKnots}`);

    // Verify nasal initial consonant ('m' in 米) retains low constricted F1 without artificial lift
    const miNasalPhone = highClose.groundTruth.phones.find((p) => p.role === 'sonorant_initial');
    assert.ok(miNasalPhone);
    const miNasalKnots = highClose.plan.knots.filter(
      (k) => k.t >= miNasalPhone.xmin + 0.004 && k.t <= miNasalPhone.xmax - 0.005
    );
    assert.ok(
      miNasalKnots.every((k) => Number(k.f1) < 340),
      'Constricted nasal consonant initial must retain low anatomical F1 (<340 Hz)'
    );
  });
});
