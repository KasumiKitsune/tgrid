import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as nodeModule from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let hooksInstalled = false;

function ensureDevFallbackHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  const modAny = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (nodeModule));
  if (typeof modAny.registerHooks !== 'function') return;

  const registerHooks = /** @type {(hooks: { resolve: (specifier: string, context: { parentURL?: string }, nextResolve: (s: string, c: { parentURL?: string }) => unknown) => unknown }) => void} */ (
    modAny.registerHooks
  );
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        specifier.endsWith('.js') &&
        context.parentURL?.startsWith('file:')
      ) {
        const candidateJs = new URL(specifier, context.parentURL);
        const candidatePath = fileURLToPath(candidateJs);
        if (!existsSync(candidatePath)) {
          // 1. Direct .ts counterpart in src/
          const candidateTs = `${candidatePath.slice(0, -3)}.ts`;
          if (existsSync(candidateTs)) {
            return nextResolve(pathToFileURL(candidateTs).href, context);
          }
          // 2. Partial isolated build (`dist-s1/`) referencing untouched JS siblings in `src/`
          const distS1Prefix = path.join(pkgRoot, 'dist-s1') + path.sep;
          if (candidatePath.startsWith(distS1Prefix)) {
            const rel = candidatePath.slice(distS1Prefix.length);
            const srcJs = path.join(pkgRoot, 'src', rel);
            if (existsSync(srcJs)) {
              return nextResolve(pathToFileURL(srcJs).href, context);
            }
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

/**
 * Resolve s1 target modules across:
 *  1. Temporary isolated TypeScript build (`../dist-s1/`)
 *  2. Standard package build (`../dist/`)
 *  3. Direct Node v22 TypeScript source execution (`../src/`)
 */
async function loadModules() {
  const distS1Export = new URL('../dist-s1/export.js', import.meta.url);
  if (existsSync(distS1Export)) {
    ensureDevFallbackHooks();
    const [dsp, exp, browser, frontends] = await Promise.all([
      import(new URL('../dist-s1/dsp.js', import.meta.url).href),
      import(distS1Export.href),
      import(new URL('../dist-s1/browser.js', import.meta.url).href),
      import(new URL('../src/frontends.js', import.meta.url).href),
    ]);
    return { dsp, exp, browser, frontends };
  }

  const distExport = new URL('../dist/export.js', import.meta.url);
  if (existsSync(distExport)) {
    const [dsp, exp, browser, frontends] = await Promise.all([
      import(new URL('../dist/dsp.js', import.meta.url).href),
      import(distExport.href),
      import(new URL('../dist/browser.js', import.meta.url).href),
      import(new URL('../dist/frontends.js', import.meta.url).href),
    ]);
    return { dsp, exp, browser, frontends };
  }

  ensureDevFallbackHooks();
  const [dsp, exp, browser, frontends] = await Promise.all([
    import(new URL('../src/dsp.ts', import.meta.url).href),
    import(new URL('../src/export.ts', import.meta.url).href),
    import(new URL('../src/browser.ts', import.meta.url).href),
    import(new URL('../src/frontends.js', import.meta.url).href),
  ]);
  return { dsp, exp, browser, frontends };
}

/**
 * Parse a Praat Long-Format TextGrid string to verify structural and domain invariants.
 * @param {string} text
 */
function parseLongTextGrid(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  assert.equal(lines[0], 'File type = "ooTextFile"');
  assert.equal(lines[1], 'Object class = "TextGrid"');
  assert.equal(lines[2], '');

  const xminMatch = /^xmin = ([-+0-9.eE]+)$/.exec(lines[3] ?? '');
  const xmaxMatch = /^xmax = ([-+0-9.eE]+)$/.exec(lines[4] ?? '');
  assert.ok(xminMatch, `Invalid global xmin line: ${lines[3]}`);
  assert.ok(xmaxMatch, `Invalid global xmax line: ${lines[4]}`);
  const xmin = Number(xminMatch[1]);
  const xmax = Number(xmaxMatch[1]);
  assert.ok(xmax > xmin, 'TextGrid xmax must exceed xmin');
  assert.equal(lines[5], 'tiers? <exists>');

  const sizeMatch = /^size = (\d+)$/.exec(lines[6] ?? '');
  assert.ok(sizeMatch, `Invalid size line: ${lines[6]}`);
  const tierCount = Number(sizeMatch[1]);
  assert.equal(lines[7], 'item []:');

  /** @param {string} rawQuoted */
  const unquotePraat = (rawQuoted) => {
    assert.ok(
      rawQuoted.startsWith('"') && rawQuoted.endsWith('"'),
      `Expected Praat quoted string, got: ${rawQuoted}`
    );
    const inner = rawQuoted.slice(1, -1);
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '"') {
        assert.equal(inner[i + 1], '"', `Unescaped quote in Praat string: ${rawQuoted}`);
        i++;
      }
    }
    return inner.replace(/""/g, '"');
  };

  let cursor = 8;
  /** @type {Array<{ className: string; name: string; xmin: number; xmax: number; intervals?: Array<{ xmin: number; xmax: number; text: string }>; points?: Array<{ number: number; mark: string }> }>} */
  const tiers = [];

  for (let tIdx = 1; tIdx <= tierCount; tIdx++) {
    assert.equal(lines[cursor++], `    item [${tIdx}]:`);
    const clsMatch = /^ {8}class = (".*")$/.exec(lines[cursor++] ?? '');
    const nameMatch = /^ {8}name = (".*")$/.exec(lines[cursor++] ?? '');
    const tMinMatch = /^ {8}xmin = ([-+0-9.eE]+)$/.exec(lines[cursor++] ?? '');
    const tMaxMatch = /^ {8}xmax = ([-+0-9.eE]+)$/.exec(lines[cursor++] ?? '');
    assert.ok(clsMatch && nameMatch && tMinMatch && tMaxMatch, 'Malformed tier header');

    const className = unquotePraat(clsMatch[1]);
    const name = unquotePraat(nameMatch[1]);
    const tMin = Number(tMinMatch[1]);
    const tMax = Number(tMaxMatch[1]);
    assert.equal(tMin, xmin);
    assert.equal(tMax, xmax);

    if (className === 'IntervalTier') {
      const ivSizeMatch = /^ {8}intervals: size = (\d+)$/.exec(lines[cursor++] ?? '');
      assert.ok(ivSizeMatch, 'Missing intervals: size');
      const ivCount = Number(ivSizeMatch[1]);
      assert.ok(ivCount >= 1, 'IntervalTier must contain at least 1 interval');
      /** @type {Array<{ xmin: number; xmax: number; text: string }>} */
      const intervals = [];
      for (let j = 1; j <= ivCount; j++) {
        assert.equal(lines[cursor++], `        intervals [${j}]:`);
        const iMinM = /^ {12}xmin = ([-+0-9.eE]+)$/.exec(lines[cursor++] ?? '');
        const iMaxM = /^ {12}xmax = ([-+0-9.eE]+)$/.exec(lines[cursor++] ?? '');
        const txtM = /^ {12}text = (".*")$/.exec(lines[cursor++] ?? '');
        assert.ok(iMinM && iMaxM && txtM, `Malformed interval [${j}]`);
        intervals.push({
          xmin: Number(iMinM[1]),
          xmax: Number(iMaxM[1]),
          text: unquotePraat(txtM[1]),
        });
      }
      tiers.push({ className, name, xmin: tMin, xmax: tMax, intervals });
    } else if (className === 'TextTier') {
      const ptSizeMatch = /^ {8}points: size = (\d+)$/.exec(lines[cursor++] ?? '');
      assert.ok(ptSizeMatch, 'Missing points: size');
      const ptCount = Number(ptSizeMatch[1]);
      /** @type {Array<{ number: number; mark: string }>} */
      const points = [];
      for (let j = 1; j <= ptCount; j++) {
        assert.equal(lines[cursor++], `        points [${j}]:`);
        const numM = /^ {12}number = ([-+0-9.eE]+)$/.exec(lines[cursor++] ?? '');
        const mrkM = /^ {12}mark = (".*")$/.exec(lines[cursor++] ?? '');
        assert.ok(numM && mrkM, `Malformed point [${j}]`);
        points.push({
          number: Number(numM[1]),
          mark: unquotePraat(mrkM[1]),
        });
      }
      tiers.push({ className, name, xmin: tMin, xmax: tMax, points });
    } else {
      assert.fail(`Unexpected TextGrid tier class: ${className}`);
    }
  }

  return { xmin, xmax, tiers };
}

test('modular TypeScript /dsp kernel preserves deterministic waveform synthesis, resonators, and safety bounds', async () => {
  const { dsp, frontends } = await loadModules();
  const {
    DEFAULT_PRINCIPLES,
    MAX_SYNTH_DURATION_SEC,
    runNormalFormResonator,
    runPoleZeroBranch,
    synthesizeFromPlan,
  } = dsp;

  assert.equal(MAX_SYNTH_DURATION_SEC, 25.0);
  assert.equal(Object.isFrozen(DEFAULT_PRINCIPLES), true);
  assert.deepEqual(DEFAULT_PRINCIPLES, {
    openPhaseBreath: true,
    fastLandmarks: true,
    piriformNotch: true,
    unvoicedPostMix: false,
    eddyFlutter: true,
    allPassPhase: false,
  });

  const cases = [
    frontends.compileMandarinUtterance('ba1 pa1 ma1 la1 zhi1 chi1 shi1 ri4', {
      voice: 'female',
      seed: 202601,
    }),
    frontends.compileJapaneseUtterance('さくら きょうと', {
      voice: 'male',
      seed: 202602,
    }),
    frontends.compileEnglishUtterance('sheep ship light', {
      voice: 'female',
      seed: 202603,
    }),
  ];

  for (const compiled of cases) {
    const out1 = synthesizeFromPlan(compiled.plan, { sampleRate: 24000, oversample: 4 });
    const out2 = synthesizeFromPlan(compiled.plan, { sampleRate: 24000, oversample: 4 });

    assert.ok(out1.pcm instanceof Float32Array && out1.pcm.length > 4000);
    assert.equal(out1.sampleRate, 24000);
    assert.equal(out1.pcm.length, out2.pcm.length);

    let energy = 0;
    let peak = 0;
    for (let i = 0; i < out1.pcm.length; i++) {
      assert.equal(Object.is(out1.pcm[i], out2.pcm[i]), true, `Non-deterministic sample at ${i}`);
      assert.ok(Number.isFinite(out1.pcm[i]));
      energy += out1.pcm[i] * out1.pcm[i];
      peak = Math.max(peak, Math.abs(out1.pcm[i]));
    }
    const rms = Math.sqrt(energy / out1.pcm.length);
    assert.ok(rms > 0.02 && rms < 0.6, `Unexpected RMS: ${rms}`);
    assert.ok(peak <= 0.97, `Lookahead limiter ceiling exceeded: ${peak}`);
    assert.equal(out1.curves.times.length, out1.curves.f0.length);
    assert.equal(out1.curves.times.length, out1.curves.f3.length);
  }

  const customPlan = {
    ...cases[0].plan,
    noiseFloorDb: -38,
    knots: cases[0].plan.knots.map(
      /**
       * @param {Record<string, unknown>} k
       * @param {number} idx
       */
      (k, idx) => (idx % 3 === 0 ? { ...k, creak: 0.45, voicedStop: 0.3 } : k)
    ),
  };
  const customOut = synthesizeFromPlan(customPlan, {
    sampleRate: 22050,
    principles: { unvoicedPostMix: false },
  });
  assert.ok(customOut.pcm.every((/** @type {number} */ v) => Number.isFinite(v)));

  const n = 512;
  const nyq = new Float64Array(n);
  for (let i = 0; i < n; i++) nyq[i] = i & 1 ? -1.0 : 1.0;
  const uBuf = new Float64Array(n);
  const pzOut = new Float64Array(n);
  runPoleZeroBranch(nyq, 2400, 140, 120, 40, 44100, uBuf, pzOut);
  for (let i = 0; i < n; i++) {
    assert.ok(Number.isFinite(pzOut[i]) && Math.abs(pzOut[i]) < 4.0);
  }

  const imp = new Float64Array(128);
  imp[0] = 1.0;
  const resOut = new Float64Array(128);
  const openEnv = new Float64Array(128).fill(0.7);
  const avArr = new Float64Array(128).fill(0.8);
  runNormalFormResonator(imp, 600, 90, 24000, resOut, openEnv, avArr, 40);
  assert.ok(resOut.some((v) => Math.abs(v) > 1e-4));
});

test('encodeWav encodes canonical 16-bit PCM and lossless 32-bit IEEE Float RIFF WAVE byte streams', async () => {
  const { dsp, exp, frontends } = await loadModules();
  const { encodeWav } = exp;

  const testSamples = new Float32Array([0.0, 0.5, -0.5, 1.0, -1.0, 2.25, -3.5, Number.NaN]);
  const wav16 = encodeWav(testSamples);
  assert.ok(wav16 instanceof Uint8Array);
  assert.equal(wav16.byteLength, 44 + testSamples.length * 2);

  const v16 = new DataView(wav16.buffer, wav16.byteOffset, wav16.byteLength);
  /**
   * @param {number} off
   * @param {number} len
   */
  const ascii = (off, len) => String.fromCharCode(...wav16.subarray(off, off + len));

  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(v16.getUint32(4, true), 36 + testSamples.length * 2);
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(v16.getUint32(16, true), 16);
  assert.equal(v16.getUint16(20, true), 1);
  assert.equal(v16.getUint16(22, true), 1);
  assert.equal(v16.getUint32(24, true), 44100);
  assert.equal(v16.getUint32(28, true), 44100 * 2);
  assert.equal(v16.getUint16(32, true), 2);
  assert.equal(v16.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), 'data');
  assert.equal(v16.getUint32(40, true), testSamples.length * 2);

  assert.equal(v16.getInt16(44 + 0, true), 0);
  assert.equal(v16.getInt16(44 + 2, true), Math.round(0.5 * 32767));
  assert.equal(v16.getInt16(44 + 4, true), -Math.round(0.5 * 32767));
  assert.equal(v16.getInt16(44 + 6, true), 32767);
  assert.equal(v16.getInt16(44 + 8, true), -32767);
  assert.equal(v16.getInt16(44 + 10, true), 32767);
  assert.equal(v16.getInt16(44 + 12, true), -32767);
  assert.equal(v16.getInt16(44 + 14, true), 0);

  const sine = new Float64Array(256);
  for (let i = 0; i < sine.length; i++) sine[i] = 0.7 * Math.sin((2 * Math.PI * i) / 32);
  const wav16Dither = encodeWav(sine, { sampleRate: 16000, bitDepth: 16, dither: true });
  const vd = new DataView(wav16Dither.buffer, wav16Dither.byteOffset, wav16Dither.byteLength);
  assert.equal(vd.getUint32(24, true), 16000);
  const wav16NumSr = encodeWav(sine, 24000, { bitDepth: 16, dither: false });
  const vdNum = new DataView(wav16NumSr.buffer, wav16NumSr.byteOffset, wav16NumSr.byteLength);
  assert.equal(vdNum.getUint32(24, true), 24000);
  for (let i = 0; i < sine.length; i++) {
    const decoded = vd.getInt16(44 + i * 2, true) / 32767;
    assert.ok(Math.abs(decoded - sine[i]) <= 1.5 / 32767);
  }

  const compiled = frontends.compileMandarinUtterance('ni3 hao3', { voice: 'female' });
  const synth = dsp.synthesizeFromPlan(compiled.plan, { sampleRate: 24000 });
  const wav32 = encodeWav(synth.pcm, { sampleRate: synth.sampleRate, bitDepth: 32 });

  assert.equal(wav32.byteLength, 44 + synth.pcm.length * 4);
  const v32 = new DataView(wav32.buffer, wav32.byteOffset, wav32.byteLength);
  assert.equal(v32.getUint32(4, true), 36 + synth.pcm.length * 4);
  assert.equal(v32.getUint16(20, true), 3);
  assert.equal(v32.getUint16(22, true), 1);
  assert.equal(v32.getUint32(24, true), 24000);
  assert.equal(v32.getUint32(28, true), 24000 * 4);
  assert.equal(v32.getUint16(32, true), 4);
  assert.equal(v32.getUint16(34, true), 32);
  assert.equal(v32.getUint32(40, true), synth.pcm.length * 4);

  for (let i = 0; i < synth.pcm.length; i++) {
    const roundTrip = v32.getFloat32(44 + i * 4, true);
    assert.equal(Object.is(roundTrip, synth.pcm[i]), true, `Float32 mismatch at sample ${i}`);
  }

  assert.throws(() => encodeWav(testSamples, { sampleRate: 0 }), RangeError);
  assert.throws(() => encodeWav(testSamples, { sampleRate: Number.NaN }), RangeError);
  assert.throws(
    () => encodeWav(testSamples, { bitDepth: /** @type {16} */ (24) }),
    RangeError
  );
});

test('groundTruthToTextGrid and groundTruthToTsv export valid Praat Long TextGrid and Audacity/MFA TSV across zh/ja/en and edge cases', async () => {
  const { exp, frontends } = await loadModules();
  const { groundTruthToTextGrid, groundTruthToTsv } = exp;

  const utterances = [
    frontends.compileMandarinUtterance('ba1 ma3', { voice: 'female' }),
    frontends.compileJapaneseUtterance('さくら', { voice: 'female' }),
    frontends.compileEnglishUtterance('sheep / ship', { voice: 'male' }),
  ];

  for (const res of utterances) {
    const tg2 = groundTruthToTextGrid(res.groundTruth);
    const parsed2 = parseLongTextGrid(tg2);
    assert.equal(parsed2.tiers.length, 2);
    assert.equal(parsed2.tiers[0].name, 'syllables');
    assert.equal(parsed2.tiers[1].name, 'phones');

    for (const tier of parsed2.tiers) {
      const ivs = tier.intervals ?? [];
      assert.ok(ivs.length >= 2);
      assert.equal(ivs[0].xmin, parsed2.xmin);
      assert.equal(ivs[ivs.length - 1].xmax, parsed2.xmax);
      for (let i = 0; i < ivs.length; i++) {
        assert.ok(ivs[i].xmax > ivs[i].xmin, 'Every interval must have positive duration');
        if (i > 0) {
          assert.equal(ivs[i].xmin, ivs[i - 1].xmax, 'Adjacent intervals must share exact boundary');
        }
      }
    }

    const tg3 = groundTruthToTextGrid(res.groundTruth, {
      includeEventsTier: true,
      syllableTierName: 'utterance_units',
      phoneTierName: 'segments',
      eventTierName: 'landmarks',
    });
    const parsed3 = parseLongTextGrid(tg3);
    assert.equal(parsed3.tiers.length, 3);
    assert.equal(parsed3.tiers[0].name, 'utterance_units');
    assert.equal(parsed3.tiers[1].name, 'segments');
    assert.equal(parsed3.tiers[2].className, 'TextTier');
    assert.equal(parsed3.tiers[2].name, 'landmarks');
    const pts = parsed3.tiers[2].points ?? [];
    assert.ok(pts.length >= 1);
    for (let i = 0; i < pts.length; i++) {
      assert.ok(pts[i].number >= parsed3.xmin && pts[i].number <= parsed3.xmax);
      if (i > 0) {
        assert.ok(pts[i].number > pts[i - 1].number, 'TextTier points must strictly increase');
      }
    }

    const tsvPhones = groundTruthToTsv(res.groundTruth);
    const phoneLines = tsvPhones.trim().split('\n');
    assert.ok(phoneLines.length >= 2);
    let prevStart = -1;
    for (const line of phoneLines) {
      const cols = line.split('\t');
      assert.equal(cols.length, 3, `Expected 3 TSV columns in line: ${line}`);
      const s = Number(cols[0]);
      const e = Number(cols[1]);
      assert.ok(Number.isFinite(s) && Number.isFinite(e) && e > s);
      assert.ok(s >= prevStart);
      assert.ok(cols[2].length > 0);
      prevStart = s;
    }

    const tsvUnits = groundTruthToTsv(res.groundTruth, { tier: 'units' });
    const unitLines = tsvUnits.trim().split('\n');
    assert.ok(unitLines.length >= 1);
  }

  const syntheticGt = {
    duration: 1.0,
    moras: [
      { start: 0.12, end: 0.45, text: 'ka "quote"' },
      { start: 0.6, end: 0.88, text: 'na' },
    ],
    phones: [{ xmin: 0.12, xmax: 0.22, text: 'k\t"asp"' }],
    events: [
      { t: 0.22, label: 'release "burst"' },
      { t: 0.22, label: 'vot_start' },
    ],
  };

  const tgMora = groundTruthToTextGrid(syntheticGt, { includeEventsTier: true });
  assert.ok(tgMora.includes('text = "ka ""quote"""'));
  assert.ok(tgMora.includes('mark = "release ""burst"" / vot_start"'));

  const parsedMora = parseLongTextGrid(tgMora);
  assert.equal(parsedMora.tiers[0].name, 'moras');
  assert.equal(parsedMora.tiers[0].intervals?.length, 5);
  assert.equal(parsedMora.tiers[0].intervals?.[1].text, 'ka "quote"');
  assert.equal(parsedMora.tiers[2].points?.length, 1);
  assert.equal(parsedMora.tiers[2].points?.[0].mark, 'release "burst" / vot_start');

  const parsedWords = parseLongTextGrid(
    groundTruthToTextGrid({
      words: [{ xmin: 0.1, xmax: 0.5, word: 'hello' }],
    })
  );
  assert.equal(parsedWords.tiers[0].name, 'words');
  assert.equal(parsedWords.tiers[1].intervals?.length, 1);
  assert.equal(parsedWords.tiers[1].intervals?.[0].text, '');

  const sanitizedTsv = groundTruthToTsv(syntheticGt, { tier: 'phones' });
  assert.equal(sanitizedTsv, '0.120000\t0.220000\tk "asp"\n');
});

test('TypeScript /browser runtime preserves click-free WebAudio state machine and async multilingual scheduler', async () => {
  const { browser } = await loadModules();
  const {
    activateAudioRuntime,
    disposeAudioRuntime,
    getPlayGeneration,
    isPlaying,
    playPcm,
    stop,
    synthesizeAsync,
    synthesizeMultilingualAsync,
  } = browser;

  const zhAsync = await synthesizeAsync('ba1 pa1', { voice: 'female' }, { sampleRate: 24000 });
  assert.equal(zhAsync.meta.lang, 'zh');
  assert.equal(zhAsync.sampleRate, 24000);
  assert.ok(zhAsync.pcm instanceof Float32Array && zhAsync.pcm.length > 2000);

  const jaAsync = await synthesizeMultilingualAsync('ja', 'さくら', {}, { sampleRate: 22050 });
  assert.equal(jaAsync.meta.lang, 'ja');
  assert.equal(jaAsync.sampleRate, 22050);

  const enAsync = await synthesizeMultilingualAsync('en', 'sheep', { voice: 'male' });
  assert.equal(enAsync.meta.lang, 'en');
  assert.equal(enAsync.meta.voice, 'male');

  /** @type {Array<{ method: string; args: unknown[] }>} */
  const rampCalls = [];
  /** @type {{ onended: null | (() => void); stopTime: number | undefined }} */
  let lastSource = { onended: null, stopTime: undefined };

  class MockAudioContext {
    constructor() {
      this.state = 'suspended';
      this.currentTime = 1.25;
      this.destination = {};
    }
    async resume() {
      this.state = 'running';
    }
    async close() {
      this.state = 'closed';
    }
    /**
     * @param {number} _ch
     * @param {number} length
     * @param {number} sampleRate
     */
    createBuffer(_ch, length, sampleRate) {
      const buf = new Float32Array(length);
      return {
        length,
        sampleRate,
        getChannelData() {
          return buf;
        },
      };
    }
    createBufferSource() {
      const src = {
        /** @type {unknown} */
        buffer: null,
        /** @type {null | (() => void)} */
        onended: null,
        /** @type {number | undefined} */
        stopTime: undefined,
        connect() {},
        disconnect() {},
        start() {},
        /** @param {number} [when] */
        stop(when) {
          src.stopTime = when;
          if (typeof src.onended === 'function') {
            src.onended();
          }
        },
      };
      lastSource = src;
      return src;
    }
    createGain() {
      return {
        gain: {
          value: 1.0,
          /** @param {...unknown} args */
          cancelScheduledValues(...args) {
            rampCalls.push({ method: 'cancelScheduledValues', args });
          },
          /** @param {...unknown} args */
          setValueAtTime(...args) {
            rampCalls.push({ method: 'setValueAtTime', args });
          },
          /** @param {...unknown} args */
          linearRampToValueAtTime(...args) {
            rampCalls.push({ method: 'linearRampToValueAtTime', args });
          },
        },
        connect() {},
        disconnect() {},
      };
    }
  }

  const g = /** @type {Record<string, unknown>} */ (globalThis);
  const prevCtx = g.AudioContext;
  g.AudioContext = MockAudioContext;

  try {
    activateAudioRuntime();
    assert.equal(isPlaying(), false);
    const genStart = getPlayGeneration();

    /** @type {boolean[]} */
    const stateEvents = [];
    const pNatural = playPcm(
      zhAsync.pcm.subarray(0, 512),
      24000,
      (/** @type {boolean} */ s) => stateEvents.push(s)
    );
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(isPlaying(), true);
    assert.ok(getPlayGeneration() > genStart);

    if (lastSource.onended) lastSource.onended();
    assert.equal(await pNatural, true);
    assert.equal(isPlaying(), false);
    assert.deepEqual(stateEvents, [true, false]);

    rampCalls.length = 0;
    const pInterrupted = playPcm(zhAsync.pcm.subarray(0, 512), 24000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(isPlaying(), true);
    stop();
    assert.equal(await pInterrupted, false);
    assert.equal(isPlaying(), false);
    assert.ok(
      rampCalls.some((c) => c.method === 'linearRampToValueAtTime'),
      'Expected 4 ms click-free linearRampToValueAtTime on stop()'
    );

    assert.equal(await playPcm(new Float32Array(0), 24000), false);
    disposeAudioRuntime();
    assert.equal(await playPcm(zhAsync.pcm.subarray(0, 256), 24000), false);
  } finally {
    if (prevCtx === undefined) {
      delete g.AudioContext;
    } else {
      g.AudioContext = prevCtx;
    }
  }
});
