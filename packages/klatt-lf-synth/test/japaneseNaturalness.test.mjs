import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import { synthesizeFromPlan } from 'klatt-lf-synth/dsp';

const useS3Build = existsSync(new URL('../dist-s3/frontends/japanese.js', import.meta.url));

/** @type {typeof import('../src/frontends/japanese.js')} */
const jaFrontend = await import(
  useS3Build ? '../dist-s3/frontends/japanese.js' : '../dist/frontends/japanese.js'
);

const {
  compileJapaneseUtterance,
  JAPANESE_VOWEL_FORMANTS,
  CONSONANT_SPECS_FEMALE,
} = jaFrontend;

/**
 * @param {Float32Array} pcm
 * @param {number} sr
 * @param {number} t0
 * @param {number} t1
 */
function rmsDbInRange(pcm, sr, t0, t1) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  let sq = 0;
  for (let i = i0; i < i1; i++) {
    const v = pcm[i] ?? 0;
    sq += v * v;
  }
  return 10 * Math.log10(sq / Math.max(1, i1 - i0) + 1e-12);
}

/**
 * @param {Float32Array} pcm
 * @param {number} sr
 * @param {number} t0
 * @param {number} t1
 * @param {number} [fLo]
 * @param {number} [fHi]
 */
function spectralCentroidInRange(pcm, sr, t0, t1, fLo = 500, fHi = 11000) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(pcm.length, Math.ceil(t1 * sr));
  const n = i1 - i0;
  if (n < 64) return 0;
  let num = 0;
  let den = 0;
  for (let f = fLo; f <= fHi; f += 60) {
    const w = (2 * Math.PI * f) / sr;
    let re = 0;
    let im = 0;
    for (let k = 0; k < n; k++) {
      const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1));
      const x = (pcm[i0 + k] ?? 0) * win;
      re += x * Math.cos(w * k);
      im -= x * Math.sin(w * k);
    }
    const p = re * re + im * im;
    num += f * p;
    den += p;
  }
  return den > 0 ? num / den : 0;
}

/**
 * @param {Float32Array} a
 * @param {Float32Array} b
 */
function computeDiffRms(a, b) {
  const n = Math.min(a.length, b.length);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    sq += d * d;
  }
  return Math.sqrt(sq / Math.max(1, n));
}

describe('Japanese Naturalness & Tokyo Prosody Calibration', () => {
  it('models [ɾ] (ら行) as an agile ~18-26 ms apico-alveolar tap distinct from voiced stop [d]', () => {
    const tapSpec = CONSONANT_SPECS_FEMALE['ɾ'];
    assert.ok(tapSpec && tapSpec.locus, 'expected tap spec with alveolar locus');
    assert.ok(
      tapSpec.locus[1] >= 1850 && tapSpec.locus[2] >= 2800,
      `expected high apico-alveolar F2/F3 on [ɾ] without velar pinch, got ${tapSpec.locus.join(', ')}`
    );

    const sakuraComp = compileJapaneseUtterance('さくら', { voice: 'female' });
    const sakuraDsp = synthesizeFromPlan(sakuraComp.plan);
    const sakudaComp = compileJapaneseUtterance('さくだ', { voice: 'female' });
    const sakudaDsp = synthesizeFromPlan(sakudaComp.plan);

    const tapPhone = sakuraComp.groundTruth.phones.find((p) => p.role === 'tap');
    const dPhone = sakudaComp.groundTruth.phones.find((p) => p.role === 'voiced_stop');
    assert.ok(tapPhone, 'expected tap phone in さくら');
    assert.ok(dPhone, 'expected voiced_stop phone in さくだ');

    const tapDurMs = (tapPhone.xmax - tapPhone.xmin) * 1000;
    const dDurMs = (dPhone.xmax - dPhone.xmin) * 1000;
    assert.ok(
      tapDurMs >= 18 && tapDurMs <= 25,
      `expected intervocalic [ɾ] duration in 18..25 ms, got ${tapDurMs.toFixed(2)} ms`
    );
    assert.ok(
      dDurMs > tapDurMs * 1.85,
      `expected [d] closure+VOT (${dDurMs.toFixed(1)} ms) > 1.85x tap [ɾ] (${tapDurMs.toFixed(1)} ms)`
    );

    // Tap [ɾ] maintains partial voicing continuity without full stopClosures occlusion
    assert.equal(
      sakuraComp.plan.stopClosures.length,
      1,
      'さくら should only have 1 stopClosure (/k/), never a stopClosure on tap [ɾ]'
    );

    const tapIdx = sakuraComp.groundTruth.phones.indexOf(tapPhone);
    const prevV = sakuraComp.groundTruth.phones[tapIdx - 1];
    const nextV = sakuraComp.groundTruth.phones[tapIdx + 1];
    assert.ok(prevV && nextV);
    const vowelRmsDb =
      0.5 *
      (rmsDbInRange(sakuraDsp.pcm, sakuraDsp.sampleRate, prevV.xmin, prevV.xmax) +
        rmsDbInRange(sakuraDsp.pcm, sakuraDsp.sampleRate, nextV.xmin, nextV.xmax));
    const tapRmsDb = rmsDbInRange(sakuraDsp.pcm, sakuraDsp.sampleRate, tapPhone.xmin, tapPhone.xmax);
    const dClosureRmsDb = rmsDbInRange(
      sakudaDsp.pcm,
      sakudaDsp.sampleRate,
      dPhone.xmin,
      dPhone.xmax - 0.008
    );

    const tapDipDb = vowelRmsDb - tapRmsDb;
    assert.ok(
      tapDipDb >= 5.0 && tapDipDb <= 13.5,
      `expected nimble 5..13.5 dB V-dip on [ɾ], got ${tapDipDb.toFixed(2)} dB`
    );
    assert.ok(
      tapRmsDb > dClosureRmsDb + 4.5,
      `expected [ɾ] (${tapRmsDb.toFixed(1)} dB) to remain significantly more open than [d] occlusion (${dClosureRmsDb.toFixed(1)} dB)`
    );
  });

  it('produces crisp alveolo-palatal [tɕ, ɕ], alveolar [ts], diffuse bilabial [ɸ], and compressed [ɯᵝ]', () => {
    const uFem = JAPANESE_VOWEL_FORMANTS.female['u'];
    assert.ok(uFem);
    assert.ok(
      uFem[0] >= 310 && uFem[0] <= 370 && uFem[1] >= 1320 && uFem[1] <= 1580,
      `expected compressed Tokyo [ɯᵝ] formants (F1 ~338, F2 ~1445), got F1=${uFem[0]}, F2=${uFem[1]}`
    );

    const chiComp = compileJapaneseUtterance('ちず', { voice: 'female' });
    const chiDsp = synthesizeFromPlan(chiComp.plan);
    const chiPh = chiComp.groundTruth.phones.find((p) => p.role === 'affricate_release');
    assert.ok(chiPh);
    const chiCent = spectralCentroidInRange(chiDsp.pcm, chiDsp.sampleRate, chiPh.xmin, chiPh.xmax);

    const shiComp = compileJapaneseUtterance('しちじ', { voice: 'female' });
    const shiDsp = synthesizeFromPlan(shiComp.plan);
    const shiPh = shiComp.groundTruth.phones.find((p) => p.role === 'fricative');
    assert.ok(shiPh);
    const shiCent = spectralCentroidInRange(shiDsp.pcm, shiDsp.sampleRate, shiPh.xmin, shiPh.xmax);

    const tsuComp = compileJapaneseUtterance('つなみ', { voice: 'female' });
    const tsuDsp = synthesizeFromPlan(tsuComp.plan);
    const tsuPh = tsuComp.groundTruth.phones.find((p) => p.role === 'affricate_release');
    assert.ok(tsuPh);
    const tsuCent = spectralCentroidInRange(tsuDsp.pcm, tsuDsp.sampleRate, tsuPh.xmin, tsuPh.xmax);

    const fuComp = compileJapaneseUtterance('ふゆ', { voice: 'female' });
    const fuDsp = synthesizeFromPlan(fuComp.plan);
    const fuPh = fuComp.groundTruth.phones.find((p) => p.role === 'fricative');
    assert.ok(fuPh);
    const fuCent = spectralCentroidInRange(fuDsp.pcm, fuDsp.sampleRate, fuPh.xmin, fuPh.xmax);

    assert.ok(
      chiCent >= 5200 && chiCent <= 7200,
      `expected crisp alveolo-palatal [tɕ] centroid in 5.2..7.2 kHz, got ${chiCent.toFixed(0)} Hz`
    );
    assert.ok(
      shiCent >= 5200 && shiCent <= 7200,
      `expected crisp alveolo-palatal [ɕ] centroid in 5.2..7.2 kHz, got ${shiCent.toFixed(0)} Hz`
    );
    assert.ok(
      tsuCent > chiCent + 600,
      `expected alveolar [ts] centroid (${tsuCent.toFixed(0)} Hz) > alveolo-palatal [tɕ] (${chiCent.toFixed(0)} Hz) + 600 Hz`
    );
    assert.ok(
      fuCent >= 1500 && fuCent <= 3400,
      `expected diffuse bilabial [ɸ] centroid in 1.5..3.4 kHz, got ${fuCent.toFixed(0)} Hz`
    );
  });

  it('renders smooth devoicing [i̥, ɯ̥] with gentle です breathy tail while preserving A/B devoicing contrast', () => {
    const devOn = compileJapaneseUtterance('好きです', { voice: 'female', devoicing: true });
    const dspOn = synthesizeFromPlan(devOn.plan);
    const devOff = compileJapaneseUtterance('好きです', { voice: 'female', devoicing: false });
    const dspOff = synthesizeFromPlan(devOff.plan);

    const devPhonesOn = devOn.groundTruth.phones.filter((p) => p.role === 'devoiced_vowel');
    const devPhonesOff = devOff.groundTruth.phones.filter((p) => p.role === 'devoiced_vowel');
    assert.equal(devPhonesOn.length, 2, '好きです with devoicing:true should devoice す and final す');
    assert.equal(devPhonesOff.length, 0, '好きです with devoicing:false should have 0 devoiced vowels');

    // Sentence-final です [sɯ̥] fades gently rather than cutting off abruptly or collapsing immediately
    const finalSu = devPhonesOn[devPhonesOn.length - 1];
    assert.ok(finalSu);
    const midT = 0.5 * (finalSu.xmin + finalSu.xmax);
    const firstHalfDb = rmsDbInRange(dspOn.pcm, dspOn.sampleRate, finalSu.xmin, midT);
    const secondHalfDb = rmsDbInRange(dspOn.pcm, dspOn.sampleRate, midT, finalSu.xmax);
    assert.ok(firstHalfDb > -32.0, `expected audible breathy whisper onset in です tail, got ${firstHalfDb.toFixed(1)} dB`);
    assert.ok(
      firstHalfDb - secondHalfDb >= 5.0 && firstHalfDb - secondHalfDb <= 18.0,
      `expected smooth gentle fade-out across です [ɯ̥] tail, got Δ=${(firstHalfDb - secondHalfDb).toFixed(1)} dB`
    );

    // Interior of devoiced vowel has f0 === 0, whereas devoicing:false is voiced
    for (let i = 0; i < dspOn.curves.times.length; i++) {
      const t = dspOn.curves.times[i] ?? 0;
      if (t >= finalSu.xmin + 0.008 && t <= finalSu.xmax - 0.008) {
        assert.equal(dspOn.curves.f0[i], 0, `expected f0 === 0 inside devoiced vowel at t=${t.toFixed(3)}s`);
      }
    }
    assert.ok(
      computeDiffRms(dspOn.pcm, dspOff.pcm) > 0.015,
      'expected strong measurable waveform contrast between devoicing:true and devoicing:false'
    );
  });

  it('maintains natural sokuon closure ratio and clean 12-17 ms post-geminate VOT on 来て vs 切手', () => {
    const kite = compileJapaneseUtterance('来て', { voice: 'female' });
    const kitte = compileJapaneseUtterance('切手', { voice: 'female' });

    const kiteCl = kite.plan.stopClosures[1];
    const kitteCl = kitte.plan.stopClosures[1];
    assert.ok(kiteCl && kitteCl);
    const kiteClDur = kiteCl.end - kiteCl.start;
    const kitteClDur = kitteCl.end - kitteCl.start;
    assert.ok(
      kitteClDur > kiteClDur * 2.4,
      `expected geminate closure (${(kitteClDur * 1000).toFixed(1)} ms) > 2.4x singleton (${(kiteClDur * 1000).toFixed(1)} ms)`
    );

    const kitteReleases = kitte.groundTruth.phones.filter((p) => p.role === 'stop_release');
    const postGemRel = kitteReleases[1];
    assert.ok(postGemRel);
    const votMs = (postGemRel.xmax - postGemRel.xmin) * 1000;
    assert.ok(
      votMs >= 11.5 && votMs <= 17.5,
      `expected clean unaspirated post-geminate VOT in 11.5..17.5 ms, got ${votMs.toFixed(1)} ms`
    );
  });

  it('attaches enclitic particles into Accentual Phrases, converts particle は->wa, and shapes smooth Fujisaki F0 contours', () => {
    // 1. こんにちは -> L H H H H with は pronounced wa
    const konnichiwa = compileJapaneseUtterance('こんにちは', { voice: 'female' });
    const konSyls = konnichiwa.groundTruth.syllables.filter((s) => s.text !== '');
    assert.deepEqual(
      konSyls.map((s) => s.romaji),
      ['ko', 'n', 'ni', 'chi', 'wa']
    );
    assert.deepEqual(
      konSyls.map((s) => s.pitch),
      ['L', 'H', 'H', 'H', 'H']
    );

    // 2. Three-way Tokyo pitch-accent contrast with enclitic particle が:
    //    箸が (Atamadaka H* L L) vs 橋が (Odaka L H* L) vs 端が (Heiban L H H) vs 桜が (Heiban L H H H)
    const getPitches = (text) =>
      compileJapaneseUtterance(text, { voice: 'female' })
        .groundTruth.syllables.filter((s) => s.text !== '')
        .map((s) => s.pitch);

    assert.deepEqual(getPitches('箸が'), ['H*', 'L', 'L']);
    assert.deepEqual(getPitches('橋が'), ['L', 'H*', 'L']);
    assert.deepEqual(getPitches('端が'), ['L', 'H', 'H']);
    assert.deepEqual(getPitches('桜が'), ['L', 'H', 'H', 'H']);
    assert.deepEqual(getPitches('さくらが'), ['L', 'H', 'H', 'H']);

    // Acoustic F0 verification on 橋が (Odaka drop onto が) vs 端が (Heiban sustained high on が)
    const hashiBridge = compileJapaneseUtterance('橋が', { voice: 'female', devoicing: false });
    const hashiEdge = compileJapaneseUtterance('端が', { voice: 'female', devoicing: false });
    const dspBridge = synthesizeFromPlan(hashiBridge.plan);
    const dspEdge = synthesizeFromPlan(hashiEdge.plan);

    const gaBridge = hashiBridge.groundTruth.syllables.filter((s) => s.text !== '')[2];
    const gaEdge = hashiEdge.groundTruth.syllables.filter((s) => s.text !== '')[2];
    assert.ok(gaBridge && gaEdge);

    const meanVoicedF0 = (curves, t0, t1) => {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < curves.times.length; i++) {
        const t = curves.times[i] ?? 0;
        const f0 = curves.f0[i] ?? 0;
        if (t >= t0 + 0.025 && t <= t1 - 0.015 && f0 > 80) {
          sum += f0;
          cnt++;
        }
      }
      return cnt > 0 ? sum / cnt : 0;
    };

    const f0GaBridge = meanVoicedF0(dspBridge.curves, gaBridge.xmin, gaBridge.xmax);
    const f0GaEdge = meanVoicedF0(dspEdge.curves, gaEdge.xmin, gaEdge.xmax);
    assert.ok(
      f0GaEdge > f0GaBridge + 22,
      `expected Heiban 端が particle F0 (${f0GaEdge.toFixed(1)} Hz) > Odaka 橋が particle F0 (${f0GaBridge.toFixed(1)} Hz) + 22 Hz`
    );

    // 3. Full benchmark sentence (both female & male) compiles cleanly with calibrated clause pauses & smooth F0
    const benchmark =
      'こんにちは。桜がきれいに咲きました。箸、橋。来て、切手。好きです。富士山と東京の天気はいいです。';
    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const comp = compileJapaneseUtterance(benchmark, { voice });
      const dsp = synthesizeFromPlan(comp.plan);

      const commaPause = comp.tokens.find((t) => t.kind === 'pause' && !t.isMajor);
      const periodPause = comp.tokens.find((t) => t.kind === 'pause' && t.isMajor);
      assert.ok(commaPause && typeof commaPause.durationSec === 'number');
      assert.ok(periodPause && typeof periodPause.durationSec === 'number');
      assert.ok(commaPause.durationSec >= 0.22 && commaPause.durationSec <= 0.26);
      assert.ok(periodPause.durationSec >= 0.32 && periodPause.durationSec <= 0.36);

      // Check Fujisaki continuous F0 span (>= 6.5 st) and frame-to-frame smoothness (no staircase jumps)
      const voicedF0 = [];
      let maxAdjJumpSt = 0;
      for (let i = 0; i < dsp.curves.f0.length; i++) {
        const f0 = dsp.curves.f0[i] ?? 0;
        if (f0 > 60) {
          voicedF0.push(f0);
          const prev = i > 0 ? (dsp.curves.f0[i - 1] ?? 0) : 0;
          if (prev > 60) {
            const dSt = Math.abs(12 * Math.log2(f0 / prev));
            if (dSt > maxAdjJumpSt) maxAdjJumpSt = dSt;
          }
        }
      }
      voicedF0.sort((a, b) => a - b);
      const p05 = voicedF0[Math.floor(voicedF0.length * 0.05)] ?? 100;
      const p95 = voicedF0[Math.floor(voicedF0.length * 0.95)] ?? 100;
      const spanSt = 12 * Math.log2(p95 / p05);
      assert.ok(
        spanSt >= 6.5,
        `${voice}: expected sentence F0 p05..p95 span >= 6.5 st, got ${spanSt.toFixed(2)} st`
      );
      assert.ok(
        maxAdjJumpSt < 1.2,
        `${voice}: expected smooth continuous Fujisaki F0 without staircase jumps (< 1.2 st / frame), got ${maxAdjJumpSt.toFixed(3)} st`
      );
    }
  });

  it('maintains pure modal phonation (zero creak, bounded Rd), strict [i̥, ɯ̥] ah isolation, and clean は行 vowel nuclei', () => {
    const benchmark =
      'こんにちは。桜がきれいに咲きました。箸、橋。来て、切手。好きです。富士山と東京の天気はいいです。';

    for (const voice of /** @type {const} */ (['female', 'male'])) {
      const comp = compileJapaneseUtterance(benchmark, { voice });
      const baseRd = voice === 'male' ? 0.92 : 0.965;
      const knots = comp.plan.knots;

      // 1. Strictly increasing knot timestamps (no out-of-order tTaper double-bounce) & zero laryngeal creak
      for (let i = 0; i < knots.length; i++) {
        const k = knots[i];
        assert.ok(k);
        if (i > 0) {
          assert.ok(
            k.t > knots[i - 1].t,
            `${voice}: expected strictly monotonic knot timestamps at ${i} (${knots[i - 1].t} -> ${k.t})`
          );
        }
        assert.ok(
          (k.creak ?? 0) < 0.015,
          `${voice}: expected sentence/phrase-final creak < 0.015 (pure modal phonation), got ${k.creak} at t=${k.t.toFixed(3)}s`
        );
        if ((k.av ?? 0) > 0.05) {
          assert.ok(
            Math.abs((k.rd ?? baseRd) - baseRd) <= 0.08,
            `${voice}: expected voiced Rd tightly bounded around modal baseRd (${baseRd}), got ${k.rd?.toFixed(3)} at t=${k.t.toFixed(3)}s`
          );
        }
      }

      // 2. Every voiced vowel (including ま/た around [i̥] in 咲きました and き/で around [ɯ̥] in 好きです)
      //    has zero ah knots inside its span AND >= 5.5 ms zero-ah guard margins on both sides
      for (const ph of comp.groundTruth.phones) {
        if (ph.role === 'vowel') {
          for (const k of knots) {
            if (k.t > ph.xmin - 0.0054 && k.t < ph.xmax + 0.0054) {
              assert.equal(
                k.ah ?? 0,
                0,
                `${voice}: expected ah === 0 throughout voiced vowel '${ph.text}' [${ph.xmin.toFixed(3)}, ${ph.xmax.toFixed(3)}] (incl. ±5.4ms smoothing margin), got ah=${k.ah} at t=${k.t.toFixed(3)}s`
              );
            }
          }
        } else if (ph.role === 'devoiced_vowel') {
          const innerAh = knots
            .filter((k) => k.t >= ph.xmin && k.t <= ph.xmax)
            .map((k) => k.ah ?? 0);
          assert.ok(
            Math.max(0, ...innerAh) >= 0.14,
            `${voice}: expected audible whispered ah inside devoiced vowel '${ph.text}'`
          );
        }
      }
    }

    // 3. Word-initial & word-medial は行 (は、ひ、ふ、へ、ほ) transitions shut ah cleanly to 0 before vowel nucleus
    const haSuite = compileJapaneseUtterance(
      'はひふへほ。はな、あさひ、とうふ、へや、ほし。',
      { voice: 'female', devoicing: false }
    );
    const haPhones = haSuite.groundTruth.phones;
    for (let i = 0; i < haPhones.length; i++) {
      const ph = haPhones[i];
      if (!ph || ph.role !== 'fricative') continue;
      if (ph.text !== 'h' && ph.text !== 'ç' && ph.text !== 'ɸ') continue;

      const fricAh = haSuite.plan.knots
        .filter((k) => k.t >= ph.xmin && k.t <= ph.xmax)
        .map((k) => k.ah ?? 0);
      assert.ok(
        Math.max(0, ...fricAh) >= 0.10,
        `expected clear voiceless aspiration inside '${ph.text}', got max ah=${Math.max(0, ...fricAh)}`
      );

      for (const c of haSuite.plan.consonants) {
        if (Number(c.start) >= ph.xmin - 1e-4 && Number(c.start) < ph.xmax) {
          assert.ok(
            Number(c.end) <= ph.xmax + 1e-4,
            `expected '${ph.text}' consonant noise to terminate by vowel onset (${ph.xmax.toFixed(3)}s), got end=${Number(c.end).toFixed(3)}s`
          );
        }
      }

      const nextV = haPhones[i + 1];
      assert.ok(nextV && nextV.role === 'vowel', `expected voiced vowel after '${ph.text}'`);
      for (const k of haSuite.plan.knots) {
        if (k.t > nextV.xmin - 0.0054 && k.t < nextV.xmax + 0.0054) {
          assert.equal(
            k.ah ?? 0,
            0,
            `expected 100% pure ah === 0 across vowel '${nextV.text}' following '${ph.text}', got ah=${k.ah} at t=${k.t.toFixed(3)}s`
          );
        }
      }
    }
  });
});
