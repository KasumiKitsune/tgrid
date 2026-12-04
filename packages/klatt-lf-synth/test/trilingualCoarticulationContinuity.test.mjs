import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';
import { compileMandarinUtterance } from 'klatt-lf-synth/frontends/mandarin';
import { compileJapaneseUtterance } from 'klatt-lf-synth/frontends/japanese';
import { compileEnglishUtterance } from 'klatt-lf-synth/frontends/english';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';

installHanziResolver();

function knotsInRange(knots, t0, t1) {
  return knots.filter((k) => k.t >= t0 - 1e-5 && k.t <= t1 + 1e-5);
}

describe('v0.3.1 Trilingual Coarticulation Continuity, dB Crossfades & Open-Glottis Coupling', () => {
  it('enforces continuous non-frozen formant motion and eliminates 2-3 ms backward splices across voiceless obstruents (zh / ja / en)', () => {
    const zh = compileMandarinUtterance('今天天气真不错，姑娘去公园吃点儿东西。', { voice: 'female' });
    const ja = compileJapaneseUtterance('桜がきれいに咲きました。来て、切手。好きです。', {
      voice: 'female',
    });
    const en = compileEnglishUtterance(
      'Pat took keep chat think ship. We walk through this rural park.',
      { voice: 'female' }
    );

    for (const [lang, comp] of [
      ['zh', zh],
      ['ja', ja],
      ['en', en],
    ]) {
      const { knots } = comp.plan;
      for (let i = 1; i < knots.length; i++) {
        const dt = knots[i].t - knots[i - 1].t;
        assert.ok(dt > 0, `${lang}: non-monotonic knot at ${i} (${knots[i - 1].t} -> ${knots[i].t})`);
        if (dt <= 0.0032) {
          const df1 = Math.abs(knots[i].f1 - knots[i - 1].f1);
          const df2 = Math.abs(knots[i].f2 - knots[i - 1].f2);
          assert.ok(
            df1 < 220 && df2 < 300,
            `${lang}: abrupt <=3ms formant jump at t=${knots[i].t.toFixed(4)}s (dt=${(dt * 1000).toFixed(2)}ms, dF1=${df1.toFixed(0)}, dF2=${df2.toFixed(0)} Hz)`
          );
        }
      }
    }

    const patAsp = en.groundTruth.phones.find((p) => p.role === 'aspiration' && p.text === 'pʰ');
    const patVowel = en.groundTruth.phones.find(
      (p) => patAsp && Math.abs(p.xmin - patAsp.xmax) < 1e-4 && p.role === 'vowel'
    );
    assert.ok(patAsp && patVowel, 'expected pʰ + æ in "Pat"');
    const patAspKnots = knotsInRange(en.plan.knots, patAsp.xmin, patAsp.xmax);
    const patVStartKnot = en.plan.knots.find((k) => Math.abs(k.t - patVowel.xmin) < 0.002);
    assert.ok(patAspKnots.length >= 3 && patVStartKnot);
    const patF2Span =
      Math.max(...patAspKnots.map((k) => k.f2)) - Math.min(...patAspKnots.map((k) => k.f2));
    assert.ok(patF2Span > 80, `expected active F2 coarticulation across English [pʰ] VOT, got ${patF2Span.toFixed(1)} Hz`);
    const lastAspF2 = patAspKnots[patAspKnots.length - 1].f2;
    assert.ok(
      Math.abs(patVStartKnot.f2 - lastAspF2) < 65,
      `expected C0/C1 F2 handoff at pʰ->æ boundary without backward jump (${lastAspF2.toFixed(0)} -> ${patVStartKnot.f2.toFixed(0)} Hz)`
    );

    const jaS = ja.groundTruth.phones.find((p) => p.role === 'fricative' && p.text === 's');
    const jaSaV = ja.groundTruth.phones.find(
      (p) => jaS && Math.abs(p.xmin - jaS.xmax) < 1e-4 && p.role === 'vowel'
    );
    assert.ok(jaS && jaSaV);
    const jaSKnots = knotsInRange(ja.plan.knots, jaS.xmin, jaS.xmax);
    const jaSaStartKnot = ja.plan.knots.find((k) => Math.abs(k.t - jaSaV.xmin) < 0.002);
    assert.ok(jaSKnots.length >= 3 && jaSaStartKnot);
    const jaSF2Span =
      Math.max(...jaSKnots.map((k) => k.f2)) - Math.min(...jaSKnots.map((k) => k.f2));
    assert.ok(jaSF2Span > 35, `expected non-frozen F2 across Japanese [s], got ${jaSF2Span.toFixed(1)} Hz`);
    assert.ok(Math.abs(jaSaStartKnot.f2 - jaSKnots[jaSKnots.length - 1].f2) < 50);

    const zhTh = zh.groundTruth.phones.find((p) => p.role === 'aspiration' && p.text === 'tʰ');
    assert.ok(zhTh);
    const zhThKnots = knotsInRange(zh.plan.knots, zhTh.xmin, zhTh.xmax);
    const zhThF2Span =
      Math.max(...zhThKnots.map((k) => k.f2)) - Math.min(...zhThKnots.map((k) => k.f2));
    assert.ok(zhThF2Span > 90, `expected continuous F2 glide across Mandarin [tʰ] VOT, got ${zhThF2Span.toFixed(1)} Hz`);
  });

  it('implements linear-in-dB CV/VC voicing ramps, simultaneous ah/av crossfades, and voice-onset Rd relaxation', () => {
    const zh = compileMandarinUtterance('pa1 sha1', { voice: 'female' });
    const paV = zh.groundTruth.phones.find((p) => p.role === 'vowel');
    assert.ok(paV);
    const paOnsetKnots = knotsInRange(zh.plan.knots, paV.xmin - 0.005, paV.xmin + 0.020);
    assert.ok(paOnsetKnots.length >= 4);
    const paAtVoi = zh.plan.knots.find((k) => Math.abs(k.t - paV.xmin) < 0.001);
    const paCoreKnot = zh.plan.knots.find(
      (k) => k.t >= paV.xmin + (paV.xmax - paV.xmin) * 0.40 && k.t <= paV.xmin + (paV.xmax - paV.xmin) * 0.60
    );
    assert.ok(paAtVoi && paCoreKnot && paAtVoi.av > 0.15 && paAtVoi.ah > 0.01);
    assert.ok(paAtVoi.rd > paCoreKnot.rd + 0.06);

    const shaV = zh.groundTruth.phones.filter((p) => p.role === 'vowel')[1];
    assert.ok(shaV);
    const shaOffKnots = knotsInRange(zh.plan.knots, shaV.xmax - 0.024, shaV.xmax);
    assert.ok(shaOffKnots.length >= 4 && shaOffKnots.some((k) => k.av > 0.02 && k.av < 0.35));

    const en = compileEnglishUtterance('keep ship', { voice: 'female' });
    const keepV = en.groundTruth.phones.find((p) => p.role === 'vowel');
    assert.ok(keepV);
    const keepAtVoi = en.plan.knots.find((k) => Math.abs(k.t - keepV.xmin) < 0.001);
    const keepCore = en.plan.knots.find(
      (k) => k.t >= keepV.xmin + (keepV.xmax - keepV.xmin) * 0.40 && k.t <= keepV.xmin + (keepV.xmax - keepV.xmin) * 0.65
    );
    assert.ok(keepAtVoi && keepCore && keepAtVoi.av > 0.15 && keepAtVoi.ah > 0.02);
    assert.ok(keepAtVoi.rd > keepCore.rd + 0.06);

    const ja = compileJapaneseUtterance('かき', { voice: 'female', devoicing: false });
    const jaV = ja.groundTruth.phones.find((p) => p.role === 'vowel');
    assert.ok(jaV);
    const jaPreKnot = ja.plan.knots.find((k) => k.t < jaV.xmin && k.t >= jaV.xmin - 0.008 && k.av > 0);
    const jaVoiKnot = ja.plan.knots.find((k) => Math.abs(k.t - jaV.xmin) < 0.001);
    const jaCoreKnot = ja.plan.knots.find(
      (k) => k.t >= jaV.xmin + (jaV.xmax - jaV.xmin) * 0.40 && k.t <= jaV.xmin + (jaV.xmax - jaV.xmin) * 0.65
    );
    assert.ok(jaPreKnot && jaVoiKnot && jaCoreKnot);
    assert.ok(jaPreKnot.av <= 0.05 && jaVoiKnot.av > 0.18 && jaVoiKnot.av < 0.40);
    assert.ok(jaVoiKnot.rd > jaCoreKnot.rd + 0.03);
  });

  it('maintains uninterrupted av and F0 flow across connected voiced-to-voiced sonorant & hiatus boundaries', () => {
    const zh = compileMandarinUtterance('我们永远来南阳游玩', { voice: 'female' });
    const zhDsp = synthesizeFromPlan(zh.plan);
    const zhSyls = zh.groundTruth.syllables.filter((s) => s.tone > 0);
    for (let i = 0; i < zhDsp.curves.times.length; i++) {
      const t = zhDsp.curves.times[i];
      if (t >= zhSyls[0].xmin + 0.035 && t <= zhSyls[zhSyls.length - 1].xmax - 0.030) {
        assert.ok(zhDsp.curves.f0[i] > 120, `Mandarin sonorant phrase dropped voicing at t=${t.toFixed(3)}s`);
      }
    }

    const ja = compileJapaneseUtterance('へやがかわいい', { voice: 'female', devoicing: false });
    const glidePhones = ja.groundTruth.phones.filter((p) => p.role === 'glide');
    assert.ok(glidePhones.length >= 2);
    for (const gp of glidePhones) {
      for (const k of knotsInRange(ja.plan.knots, gp.xmin, gp.xmax)) {
        assert.ok(k.av >= 0.66, `expected smooth intervocalic glide av >= 0.66, got ${k.av.toFixed(3)}`);
      }
    }

    const en = compileEnglishUtterance('every morning', { voice: 'female' });
    const enDsp = synthesizeFromPlan(en.plan);
    const enSyls = en.groundTruth.syllables.filter((s) => s.text !== '');
    for (let i = 0; i < enDsp.curves.times.length; i++) {
      const t = enDsp.curves.times[i];
      if (t >= enSyls[0].xmin + 0.030 && t <= enSyls[enSyls.length - 1].xmax - 0.035) {
        assert.ok(enDsp.curves.f0[i] > 110, `English "every morning" dropped voicing at t=${t.toFixed(3)}s`);
      }
    }
  });

  it('applies smooth anticipatory/carryover velopharyngeal wNas ramps and open-glottis BW1/BW2 widening', () => {
    const enH = compileEnglishUtterance('hello pat', { voice: 'female' });
    const hPhone = enH.groundTruth.phones.find((p) => p.text === 'h');
    const hVowel = enH.groundTruth.phones.find((p) => p.role === 'vowel');
    assert.ok(hPhone && hVowel);
    const hKnots = knotsInRange(enH.plan.knots, hPhone.xmin, hPhone.xmax - 0.005);
    const vCoreKnots = knotsInRange(
      enH.plan.knots,
      hVowel.xmin + (hVowel.xmax - hVowel.xmin) * 0.35,
      hVowel.xmax - 0.015
    );
    assert.ok(
      Math.max(...hKnots.map((k) => k.bw1 ?? 0)) >= 180 &&
        Math.max(...hKnots.map((k) => k.bw2 ?? 0)) >= 145
    );
    assert.ok(vCoreKnots.every((k) => (k.bw1 ?? 0) <= 95));

    const jaDev = compileJapaneseUtterance('好きです', { voice: 'female', devoicing: true });
    const devV = jaDev.groundTruth.phones.find((p) => p.text.includes('̥'));
    assert.ok(devV);
    const devKnots = knotsInRange(jaDev.plan.knots, devV.xmin, devV.xmax);
    assert.ok(Math.max(...devKnots.map((k) => k.bw1 ?? 0)) >= 170);
  });
});
