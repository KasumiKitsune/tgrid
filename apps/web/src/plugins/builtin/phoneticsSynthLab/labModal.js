/**
 * Phonetics Synth Lab — Interactive 3-Column Acoustic Laboratory Modal
 *
 * Renders inside ctx.ui.openModal(...) using .psl-* design tokens from style.css.
 * Zero CS jargon in visible copy; pure phonetics terminology for teachers & students.
 */

import {
  DEFAULT_PRINCIPLES,
  MAX_SYNTH_DURATION_SEC,
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
  synthesizeFromPlan,
} from 'klatt-lf-synth/dsp';
import {
  SUPPORTED_LANGUAGES,
  compileMultilingualUtterance,
  getLanguageFrontend,
} from 'klatt-lf-synth/frontends';
import {
  containsHanzi,
  installHanziResolver,
  resolveUtteranceInput,
} from 'klatt-lf-synth/hanzi';
import { synthesizeAsync, playPcm, stop, isPlaying } from 'klatt-lf-synth/browser';
import { renderIcon } from './icons.js';
import { renderPrincipleGlyph } from './principleIcons.js';

installHanziResolver();

const ALL_LANGUAGES = ['zh', 'ja', 'en', 'ipa'];
const VISIBLE_LANGUAGES = ALL_LANGUAGES.filter(
  (l) => SUPPORTED_LANGUAGES.includes(l) || Boolean(getLanguageFrontend(l))
);
const LANG_LIST = VISIBLE_LANGUAGES.length > 0 ? VISIBLE_LANGUAGES : ALL_LANGUAGES;

function normalizeLang(lang) {
  return lang === 'ja' || lang === 'en' || lang === 'ipa' ? lang : 'zh';
}

export const IPA_QUICK_SYMBOLS = Object.freeze([
  { char: 'ʰ', label: 'ʰ', title: '送气（如 pʰ, tʰ, kʰ）' },
  { char: 'ʱ', label: 'ʱ', title: '浊送气 / 吴语弛声（如 bʱ, dʑʱ）' },
  { char: 'ː', label: 'ː', title: '长音（如 aː, iː）' },
  { char: '\u0303', label: '◌̃', title: '鼻化附加符（加在元音后，如 ɔ̃）' },
  { char: '\u0324', label: '◌̤', title: '气声附加符（加在音段后，如 a̤）' },
  { char: '\u0330', label: '◌̰', title: '嘎裂声附加符（加在音段后，如 a̰）' },
  { char: '\u031A', label: '◌̚', title: '唯闭塞音 / 入声尾（如 p̚, t̚, k̚）' },
  { char: 'ʔ', label: 'ʔ', title: '喉塞音（如吴语入声尾 -ʔ）' },
  { char: 'ŋ', label: 'ŋ', title: '软腭鼻音（如 aŋ, ɔːŋ）' },
  { char: '˥', label: '˥', title: '五度调号 · 高 5' },
  { char: '˦', label: '˦', title: '五度调号 · 半高 4' },
  { char: '˧', label: '˧', title: '五度调号 · 中 3' },
  { char: '˨', label: '˨', title: '五度调号 · 半低 2' },
  { char: '˩', label: '˩', title: '五度调号 · 低 1' },
  { char: 'ˈ', label: 'ˈ', title: '主重音符号（置于音节前）' },
  { char: '/', label: '/', title: '音标斜线定界或语流停顿' },
]);

export const XSAMPA_QUICK_SYMBOLS = Object.freeze([
  { char: '_h', label: '_h', title: '送气（X-SAMPA，等价于 ʰ）' },
  { char: '_t', label: '_t', title: '气声（X-SAMPA，等价于 ◌̤）' },
  { char: ':', label: ':', title: '长音（X-SAMPA，等价于 ː）' },
  { char: '_~', label: '_~', title: '鼻化（X-SAMPA，等价于 ◌̃）' },
  { char: '_k', label: '_k', title: '嘎裂声（X-SAMPA，等价于 ◌̰）' },
  { char: '_}', label: '_}', title: '唯闭入声尾（X-SAMPA，等价于 ◌̚）' },
  { char: '?', label: '?', title: '喉塞音（X-SAMPA，等价于 ʔ）' },
  { char: 'N', label: 'N', title: '软腭鼻音（X-SAMPA，等价于 ŋ）' },
  { char: 'S', label: 'S', title: '齿龈后清擦音（X-SAMPA，等价于 ʃ）' },
  { char: '@', label: '@', title: '央元音 schwa（X-SAMPA，等价于 ə）' },
  { char: '_T', label: '_T', title: '五度调号 · 高 5（˥）' },
  { char: '_H', label: '_H', title: '五度调号 · 半高 4（˦）' },
  { char: '_M', label: '_M', title: '五度调号 · 中 3（˧）' },
  { char: '_L', label: '_L', title: '五度调号 · 半低 2（˨）' },
  { char: '_B', label: '_B', title: '五度调号 · 低 1（˩）' },
  { char: '||', label: '||', title: '短语停顿分隔符（‖）' },
]);

export function insertSymbolAtCursor(inputEl, symbol) {
  if (!inputEl || !symbol) return '';
  const val = String(inputEl.value ?? '');
  const start = typeof inputEl.selectionStart === 'number' ? inputEl.selectionStart : val.length;
  const end = typeof inputEl.selectionEnd === 'number' ? inputEl.selectionEnd : start;
  const nextVal = val.slice(0, start) + symbol + val.slice(end);
  inputEl.value = nextVal;
  const caret = start + symbol.length;
  try {
    inputEl.focus({ preventScroll: true });
    inputEl.setSelectionRange(caret, caret);
  } catch {
    // Ignore unsupported selection APIs in headless/DOM shims
  }
  if (typeof Event === 'function') {
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return nextVal;
}

const LANG_META = Object.freeze({
  zh: {
    label: '普通话',
    defaultRawInput: 'ba1 / pa1',
    defaultPinyin: 'ba1 / pa1',
    defaultText: '八 趴',
    defaultPresetId: 'ba-pa',
    placeholder: '输入汉字或拼音，如：你好世界、ba1 / pa1',
    ariaLabel: '发音内容（汉字或拼音）',
    errorHint: '未能识别当前输入，请尝试输入汉字（如 你好世界）或带调拼音（如 ba1 / pa1）。',
    vowelTag: '普通话 · 5 元音',
  },
  ja: {
    label: '日语',
    defaultRawInput: "は'し / はし'",
    defaultPinyin: "は'し / はし'",
    defaultText: '箸 / 橋',
    defaultPresetId: '',
    placeholder: "输入假名或罗马字（' 标音调核），如：は'し / はし'",
    ariaLabel: '发音内容（日语假名或罗马字）',
    errorHint: "未能识别当前输入，请尝试输入假名或罗马字（如 は'し / はし'、sakura）。",
    vowelTag: '日语 5 元音 · 展唇 /ɯ/',
  },
  en: {
    label: '英语',
    defaultRawInput: 'sheep / ship',
    defaultPinyin: 'sheep / ship',
    defaultText: 'sheep / ship',
    defaultPresetId: 'en-sheep-ship',
    placeholder: '输入英文单词、IPA 或音标，如：sheep / ship、/ˈθɪŋk/',
    ariaLabel: '发音内容（英文单词或 IPA）',
    errorHint: '未能识别当前输入，请尝试输入英文单词或 IPA（如 sheep / ship、/ˈθɪŋk/）。',
    vowelTag: '英语 · 紧/松双圈',
  },
  ipa: {
    label: 'IPA',
    defaultRawInput: '/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/',
    defaultPinyin: '/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/',
    defaultText: '今天天气',
    defaultPresetId: 'ipa-cmn-jintian',
    placeholder: '输入任意 IPA（如 /ma˥˥ ma˧˥/、[pʰa˥]）或切 X-SAMPA',
    xsampaPlaceholder: '输入 X-SAMPA（如 p_ha_T_T || t_ha_M_T）',
    ariaLabel: '发音内容（国际音标 IPA 或 X-SAMPA）',
    errorHint: '未能识别当前 IPA / X-SAMPA 输入，请检查音标符号或格式切换（IPA / X-SAMPA）。',
    vowelTag: 'IPA · 36 元音表',
  },
});

const PRINCIPLE_ITEMS = Object.freeze([
  {
    key: 'openPhaseBreath',
    title: '声带张开时的自然漏气',
    desc: '关掉后会发闷，像对着塑料管说话',
  },
  {
    key: 'fastLandmarks',
    title: '塞音除阻的瞬间清脆感',
    desc: '关掉后爆破过渡变慢，吐字会发糊',
  },
  {
    key: 'piriformNotch',
    title: '喉腔高频柔和衰减',
    desc: '关掉后高频发尖，听感偏刺耳',
  },
  {
    key: 'unvoicedPostMix',
    title: '清擦音独立混音',
    desc: '关掉后 s / sh / x 容易被元音盖住',
  },
  {
    key: 'eddyFlutter',
    title: '摩擦气流的自然起伏',
    desc: '关掉后擦音变成呆板的机械沙沙声',
  },
  {
    key: 'allPassPhase',
    title: '声波相位自然扩散',
    desc: '关掉后声音偏硬，不够温润',
  },
]);

function clampVal(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

const MAX_LONG_SYNTH_DURATION_SEC = 180.0;
const LONG_CHUNK_PAD_SEC = 0.08;
const LONG_CHUNK_XFADE_SEC = 0.006;

function interpolatePlanKnot(a, b, targetT) {
  if (!a) return { ...b, t: targetT };
  if (!b || Math.abs(b.t - a.t) < 1e-9) return { ...a, t: targetT };
  const u = clampVal((targetT - a.t) / (b.t - a.t), 0, 1);
  const out = { t: targetT };
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (k === 't') continue;
    const va = a[k];
    const vb = b[k];
    if (typeof va === 'number' && typeof vb === 'number' && Number.isFinite(va) && Number.isFinite(vb)) {
      out[k] = va + (vb - va) * u;
    } else if (va !== undefined) {
      out[k] = va;
    } else if (vb !== undefined) {
      out[k] = vb;
    }
  }
  return out;
}

function chooseLongSynthSplitPoints(totalDur, groundTruth, maxChunkSec) {
  const safeMax = Math.max(6.0, maxChunkSec);
  const minStep = Math.min(8.0, safeMax * 0.45);
  const phones = Array.isArray(groundTruth?.phones) ? groundTruth.phones : [];
  const syllables = Array.isArray(groundTruth?.syllables) ? groundTruth.syllables : [];
  const splits = [0];
  let cur = 0;

  while (totalDur - cur > safeMax) {
    const winLo = cur + minStep;
    const winHi = cur + safeMax;
    let bestT = null;

    // Priority 1: latest substantial silence pause midpoint inside [winLo, winHi]
    for (let i = phones.length - 1; i >= 0; i--) {
      const ph = phones[i];
      if (!ph || ph.role !== 'silence') continue;
      if ((Number(ph.xmax) || 0) - (Number(ph.xmin) || 0) < 0.03) continue;
      const mid = (Number(ph.xmin) + Number(ph.xmax)) * 0.5;
      if (mid >= winLo && mid <= winHi) {
        bestT = mid;
        break;
      }
    }

    // Priority 2: latest stop_closure midpoint or syllable boundary inside [winLo, winHi]
    if (bestT === null) {
      for (let i = phones.length - 1; i >= 0; i--) {
        const ph = phones[i];
        if (!ph || ph.role !== 'stop_closure') continue;
        const mid = (Number(ph.xmin) + Number(ph.xmax)) * 0.5;
        if (mid >= winLo && mid <= winHi) {
          bestT = mid;
          break;
        }
      }
    }

    if (bestT === null) {
      for (let i = syllables.length - 1; i >= 0; i--) {
        const tEnd = Number(syllables[i]?.xmax);
        if (Number.isFinite(tEnd) && tEnd >= winLo && tEnd <= winHi) {
          bestT = tEnd;
          break;
        }
      }
    }

    if (bestT === null || bestT <= cur + 1.0) {
      bestT = Math.min(totalDur - 0.5, cur + safeMax * 0.88);
    }
    splits.push(bestT);
    cur = bestT;
  }

  splits.push(totalDur);
  return splits;
}

function slicePlanForWindow(plan, sortedKnots, extStart, extEnd, chunkIndex) {
  const chunkDur = Math.max(0.05, extEnd - extStart);
  const knots = [];

  if (sortedKnots.length > 0) {
    let lo = 0;
    while (lo < sortedKnots.length && sortedKnots[lo].t < extStart - 1e-6) lo++;
    if (lo === 0) {
      knots.push({ ...sortedKnots[0], t: 0 });
    } else if (lo >= sortedKnots.length) {
      knots.push({ ...sortedKnots[sortedKnots.length - 1], t: 0 });
    } else if (Math.abs(sortedKnots[lo].t - extStart) <= 1e-6) {
      knots.push({ ...sortedKnots[lo], t: 0 });
      lo++;
    } else {
      knots.push({ ...interpolatePlanKnot(sortedKnots[lo - 1], sortedKnots[lo], extStart), t: 0 });
    }

    let hi = lo;
    while (hi < sortedKnots.length && sortedKnots[hi].t < extEnd - 1e-6) {
      knots.push({ ...sortedKnots[hi], t: sortedKnots[hi].t - extStart });
      hi++;
    }

    if (hi < sortedKnots.length) {
      if (Math.abs(sortedKnots[hi].t - extEnd) <= 1e-6) {
        knots.push({ ...sortedKnots[hi], t: chunkDur });
      } else if (hi > 0) {
        knots.push({ ...interpolatePlanKnot(sortedKnots[hi - 1], sortedKnots[hi], extEnd), t: chunkDur });
      } else {
        knots.push({ ...sortedKnots[0], t: chunkDur });
      }
    } else {
      knots.push({ ...sortedKnots[sortedKnots.length - 1], t: chunkDur });
    }
  }

  const landmarks = (plan.landmarks || [])
    .filter((t) => Number.isFinite(t) && t >= extStart && t <= extEnd)
    .map((t) => t - extStart);

  const stopClosures = (plan.stopClosures || [])
    .filter((sc) => sc && sc.end > extStart && sc.start < extEnd)
    .map((sc) => ({
      start: Math.max(0, sc.start - extStart),
      end: Math.min(chunkDur, sc.end - extStart),
    }))
    .filter((sc) => sc.end > sc.start + 1e-5);

  const consonants = (plan.consonants || [])
    .filter((c) => c && Number(c.end) > extStart && Number(c.start) < extEnd)
    .map((c) => {
      const shifted = {
        ...c,
        start: Math.max(0, Number(c.start) - extStart),
        end: Math.min(chunkDur, Number(c.end) - extStart),
      };
      if (typeof c.glideStart === 'number' && Number.isFinite(c.glideStart)) {
        shifted.glideStart = clampVal(c.glideStart - extStart, shifted.start, shifted.end);
      }
      return shifted;
    })
    .filter((c) => c.end > c.start + 1e-5);

  return {
    ...plan,
    duration: chunkDur,
    seed: ((plan.seed ?? 202604) + chunkIndex * 7919) | 0,
    knots,
    landmarks,
    stopClosures,
    consonants,
  };
}

/**
 * Synthesize arbitrarily long utterances (up to 180 s) without hitting the
 * 25 s single-pass cap (`MAX_SYNTH_DURATION_SEC`) in `klatt-lf-synth/dsp`.
 * Short utterances (<= ~24.9 s) delegate directly to `synthesizeAsync`.
 */
function applyVowelFormantShiftToPlan(plan, f1Scale, f2Scale) {
  if (!plan || !Array.isArray(plan.knots)) return { plan, shifted: false };
  const s1 = Number.isFinite(Number(f1Scale)) ? clampVal(Number(f1Scale), 0.72, 1.35) : 1.0;
  const s2 = Number.isFinite(Number(f2Scale)) ? clampVal(Number(f2Scale), 0.72, 1.35) : 1.0;
  if (Math.abs(s1 - 1.0) <= 1e-4 && Math.abs(s2 - 1.0) <= 1e-4) {
    return { plan, shifted: false };
  }
  const shiftedKnots = plan.knots.map((k) => {
    if (!k || typeof k !== 'object') return k;
    const hasF1 = typeof k.f1 === 'number' && Number.isFinite(k.f1) && k.f1 > 0;
    const hasF2 = typeof k.f2 === 'number' && Number.isFinite(k.f2) && k.f2 > 0;
    if (!hasF1 && !hasF2) return k;
    const nextF1 = hasF1 ? clampVal(k.f1 * s1, 180, 1180) : k.f1;
    const minF2 = typeof nextF1 === 'number' && Number.isFinite(nextF1) ? nextF1 + 80 : 520;
    const nextF2 = hasF2 ? clampVal(k.f2 * s2, minF2, 3450) : k.f2;
    let nextF3 = k.f3;
    if (
      typeof nextF3 === 'number' &&
      Number.isFinite(nextF3) &&
      typeof nextF2 === 'number' &&
      Number.isFinite(nextF2) &&
      nextF3 < nextF2 + 120
    ) {
      nextF3 = Math.min(4400, nextF2 + 120);
    }
    return { ...k, f1: nextF1, f2: nextF2, f3: nextF3 };
  });
  return { plan: { ...plan, knots: shiftedKnots }, shifted: true };
}

export async function synthesizeUtteranceAsync(inputObj, overrides = {}, options = {}) {
  installHanziResolver();
  const safeOpts = {
    sampleRate: options.sampleRate ?? 24000,
    oversample: options.oversample ?? 4,
    principles: { ...DEFAULT_PRINCIPLES, ...(options.principles || {}) },
  };
  let normalizedInput = inputObj;
  if (
    overrides?.lang === 'ipa' &&
    inputObj &&
    typeof inputObj === 'object' &&
    !Array.isArray(inputObj) &&
    !inputObj.ipa &&
    !inputObj.xsampa &&
    typeof inputObj.pinyin === 'string' &&
    inputObj.pinyin.trim()
  ) {
    normalizedInput =
      overrides.format === 'xsampa'
        ? { ...inputObj, xsampa: inputObj.pinyin }
        : { ...inputObj, ipa: inputObj.pinyin };
  }
  const compiled = compileMultilingualUtterance(normalizedInput, overrides);
  let activePlan = compiled.plan;
  let ipaPlanShifted = false;
  if (overrides?.lang === 'ipa' && overrides?.vowelFormantShift) {
    const resShift = applyVowelFormantShiftToPlan(
      compiled.plan,
      overrides.vowelFormantShift.f1Scale,
      overrides.vowelFormantShift.f2Scale
    );
    activePlan = resShift.plan;
    ipaPlanShifted = resShift.shifted;
  }
  const fullPlanDur = Math.max(0.05, Number(activePlan?.duration) || 0.5);
  const singlePassLimit = Math.max(5.0, (Number(MAX_SYNTH_DURATION_SEC) || 25.0) - 0.1);

  const synthVoiceProf = resolveVoiceProfile(overrides?.voice);
  const vowelRenderMeta = {
    f1Scale: clampVal(Number(overrides?.vowelFormantShift?.f1Scale) || 1.0, 0.72, 1.35),
    f2Scale: clampVal(Number(overrides?.vowelFormantShift?.f2Scale) || 1.0, 0.72, 1.35),
    vtScale: Number(overrides?.vtScale) > 0 ? Number(overrides.vtScale) : 1.0,
    voiceFormantScale: [
      Number(synthVoiceProf?.formantScale?.[0]) || 1.0,
      Number(synthVoiceProf?.formantScale?.[1]) || 1.0,
    ],
    gender: synthVoiceProf?.gender === 'male' ? 'male' : 'female',
  };

  if (fullPlanDur <= singlePassLimit) {
    if (ipaPlanShifted) {
      await new Promise((r) => setTimeout(r, 0));
      const synthOut = synthesizeFromPlan(activePlan, safeOpts);
      return {
        pcm: synthOut.pcm,
        sampleRate: synthOut.sampleRate,
        duration: synthOut.duration,
        curves: synthOut.curves,
        plan: activePlan,
        groundTruth: compiled.groundTruth,
        tokens: compiled.tokens,
        meta: compiled.meta,
        vowelRenderMeta,
        truncated: false,
        fullPlanDuration: fullPlanDur,
      };
    }
    const res = await synthesizeAsync(normalizedInput, overrides, safeOpts);
    return { ...res, vowelRenderMeta, truncated: false, fullPlanDuration: fullPlanDur };
  }

  const targetDur = Math.min(fullPlanDur, MAX_LONG_SYNTH_DURATION_SEC);
  const truncated = fullPlanDur > MAX_LONG_SYNTH_DURATION_SEC + 1e-3;
  const maxChunkSec = Math.max(6.0, singlePassLimit - 2.0 * LONG_CHUNK_PAD_SEC - 1.5);
  const splits = chooseLongSynthSplitPoints(targetDur, compiled.groundTruth, maxChunkSec);
  const sortedKnots = Array.isArray(activePlan.knots)
    ? activePlan.knots.slice().sort((a, b) => a.t - b.t)
    : [];

  const sr = Math.round(clampVal(Number(safeOpts.sampleRate) || 24000, 16000, 96000));
  const totalSamples = Math.max(64, Math.round(targetDur * sr));
  const outPcm = new Float32Array(totalSamples);
  const xfadeN = Math.max(1, Math.round(LONG_CHUNK_XFADE_SEC * sr));

  const mergedTimes = [];
  const mergedF0 = [];
  const mergedF1 = [];
  const mergedF2 = [];
  const mergedF3 = [];
  let lastCurveT = -1;

  for (let cIdx = 0; cIdx < splits.length - 1; cIdx++) {
    await new Promise((r) => setTimeout(r, 0));
    const t0 = splits[cIdx];
    const t1 = splits[cIdx + 1];
    const hasPrev = cIdx > 0;
    const hasNext = cIdx < splits.length - 2;
    const extStart = hasPrev ? Math.max(0, t0 - LONG_CHUNK_PAD_SEC) : 0;
    const extEnd = hasNext ? Math.min(targetDur, t1 + LONG_CHUNK_PAD_SEC) : targetDur;

    const chunkPlan = slicePlanForWindow(activePlan, sortedKnots, extStart, extEnd, cIdx);
    const chunkSynth = synthesizeFromPlan(chunkPlan, safeOpts);

    const outStartIdx = Math.round(t0 * sr);
    const splitEndIdx = Math.round(t1 * sr);
    const outEndIdx = hasNext ? Math.min(totalSamples, splitEndIdx + xfadeN) : totalSamples;
    const srcOffset = Math.round((t0 - extStart) * sr);
    const cPcm = chunkSynth.pcm;

    for (let outIdx = outStartIdx; outIdx < outEndIdx; outIdx++) {
      const srcIdx = srcOffset + (outIdx - outStartIdx);
      const sample = srcIdx >= 0 && srcIdx < cPcm.length ? cPcm[srcIdx] : 0;
      const inPos = outIdx - outStartIdx;
      if (hasPrev && inPos < xfadeN) {
        const wIn = 0.5 * (1 - Math.cos((Math.PI * inPos) / xfadeN));
        outPcm[outIdx] += sample * wIn;
      } else if (hasNext && outIdx >= splitEndIdx) {
        const outPos = outIdx - splitEndIdx;
        const wOut = 0.5 * (1 + Math.cos((Math.PI * outPos) / xfadeN));
        outPcm[outIdx] = sample * wOut;
      } else {
        outPcm[outIdx] = sample;
      }
    }

    const cCurves = chunkSynth.curves;
    if (cCurves && Array.isArray(cCurves.times)) {
      for (let i = 0; i < cCurves.times.length; i++) {
        const origT = extStart + cCurves.times[i];
        if (origT < t0 - 1e-4) continue;
        if (hasNext && origT > t1 + 1e-4) break;
        if (origT > targetDur + 1e-4) break;
        if (origT <= lastCurveT + 1e-4) continue;
        lastCurveT = origT;
        mergedTimes.push(Number(Math.min(targetDur, origT).toFixed(4)));
        mergedF0.push(cCurves.f0[i]);
        mergedF1.push(cCurves.f1[i]);
        mergedF2.push(cCurves.f2[i]);
        mergedF3.push(cCurves.f3[i]);
      }
    }
  }

  return {
    pcm: outPcm,
    sampleRate: sr,
    duration: outPcm.length / sr,
    curves: {
      times: mergedTimes,
      f0: mergedF0,
      f1: mergedF1,
      f2: mergedF2,
      f3: mergedF3,
    },
    plan: compiled.plan,
    groundTruth: compiled.groundTruth,
    tokens: compiled.tokens,
    meta: compiled.meta,
    vowelRenderMeta,
    truncated,
    fullPlanDuration: fullPlanDur,
  };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function extractHanziChars(str) {
  return Array.from(String(str ?? '')).filter((ch) => containsHanzi(ch));
}

function sanitizeOverridesForText(rawInput, prevChars, prevOverrides) {
  if (!containsHanzi(rawInput)) return {};
  const nextChars = extractHanziChars(rawInput);
  const nextOverrides = {};
  if (prevOverrides && typeof prevOverrides === 'object') {
    for (const [k, val] of Object.entries(prevOverrides)) {
      const idx = Number(k);
      if (!Number.isInteger(idx) || idx < 0 || idx >= nextChars.length) continue;
      if (prevChars.length === 0 || prevChars[idx] === nextChars[idx]) {
        if (typeof val === 'string' && val.trim()) {
          nextOverrides[idx] = val.trim();
        }
      }
    }
  }
  return nextOverrides;
}

/**
 * Shared progressive-disclosure Hanzi auto-pinyin & polyphone switcher binder.
 * Preserves Chinese IME composition and never destroys the active input element.
 */
export function bindUtteranceControls({
  inputEl,
  clearBtnEl = null,
  previewEl,
  getState,
  setState,
  getLang = () => normalizeLang(getState()?.lang),
  compact = false,
  onChange = null,
  onEnter = null,
  onCompositionEnd = null,
  isDisposed = () => false,
}) {
  installHanziResolver();
  let composing = false;
  let activePolyphoneIndex = -1;
  let prevHanziChars =
    normalizeLang(getLang()) === 'zh' ? extractHanziChars(getState().rawInput) : [];

  function syncClearBtn(raw) {
    if (!clearBtnEl) return;
    clearBtnEl.hidden = !String(raw ?? '');
  }

  function renderPreview(resolved) {
    if (!previewEl) return;
    if (!resolved || !resolved.hasHanzi || !Array.isArray(resolved.items) || resolved.items.length === 0) {
      activePolyphoneIndex = -1;
      previewEl.hidden = true;
      previewEl.innerHTML = '';
      return;
    }

    const activeItem =
      activePolyphoneIndex >= 0
        ? resolved.items.find(
            (it) => it.kind === 'hanzi' && it.index === activePolyphoneIndex && it.isPolyphone
          ) || null
        : null;
    if (!activeItem) {
      activePolyphoneIndex = -1;
    }

    const hasAnyOverride = resolved.items.some((it) => it.overridden);
    const showHeader = resolved.polyphoneCount > 0 || hasAnyOverride || !compact;

    const headHtml = showHeader
      ? `<div class="psl-hz-head">
          <span class="psl-hz-head-left">
            <span class="psl-hz-head-tag">自动注音</span>
            ${resolved.polyphoneCount > 0 ? '<span class="psl-hz-poly-tip">· 点击蓝字切多音</span>' : ''}
          </span>
          ${
            hasAnyOverride
              ? '<button type="button" class="psl-hz-reset-btn" title="恢复多音字默认读音">复原读音</button>'
              : ''
          }
        </div>`
      : '';

    const flowHtml = resolved.items
      .map((it) => {
        if (it.kind === 'pause') {
          const sym = String(it.char || '/').trim() || '/';
          return `<span class="psl-hz-pause" title="停顿">${escapeHtml(sym)}</span>`;
        }
        if (it.kind === 'pinyin') {
          const pyText = it.pinyinMarked || it.char;
          const rawTok = it.char;
          if (pyText && rawTok && pyText !== rawTok) {
            return `<span class="psl-hz-tile is-pinyin"><span class="psl-hz-py">${escapeHtml(pyText)}</span><span class="psl-hz-ch is-py-token">${escapeHtml(rawTok)}</span></span>`;
          }
          return `<span class="psl-hz-tile is-pinyin"><span class="psl-hz-py">&nbsp;</span><span class="psl-hz-ch is-py-token">${escapeHtml(pyText)}</span></span>`;
        }
        const pyDisp = it.pinyinMarked || it.pinyinNum;
        if (!it.isPolyphone) {
          return `<span class="psl-hz-tile"><span class="psl-hz-py">${escapeHtml(pyDisp)}</span><span class="psl-hz-ch">${escapeHtml(it.char)}</span></span>`;
        }
        const isOpen = activePolyphoneIndex === it.index;
        return `<button
          type="button"
          class="psl-hz-tile is-poly${it.overridden ? ' is-overridden' : ''}${isOpen ? ' is-open' : ''}"
          data-hz-index="${it.index}"
          aria-expanded="${isOpen ? 'true' : 'false'}"
          title="多音字「${escapeHtml(it.char)}」，点击切换读音"
        >
          <span class="psl-hz-py"><span>${escapeHtml(pyDisp)}</span><span class="psl-hz-caret" aria-hidden="true">▾</span></span>
          <span class="psl-hz-ch">${escapeHtml(it.char)}</span>
        </button>`;
      })
      .join('');

    const trayHtml = activeItem
      ? `<div class="psl-hz-tray" role="group" aria-label="「${escapeHtml(activeItem.char)}」的读音">
          <span class="psl-hz-tray-label">「${escapeHtml(activeItem.char)}」读音：</span>
          <div class="psl-hz-cands">
            ${activeItem.candidates
              .map((cand) => {
                const isCur = cand.num === activeItem.pinyinNum;
                return `<button
                  type="button"
                  class="psl-hz-cand-btn${isCur ? ' is-active' : ''}"
                  data-cand-index="${activeItem.index}"
                  data-cand-num="${escapeHtml(cand.num)}"
                >${escapeHtml(cand.marked || cand.num)}</button>`;
              })
              .join('')}
          </div>
        </div>`
      : '';

    previewEl.hidden = false;
    previewEl.innerHTML = `${headHtml}<div class="psl-hz-flow">${flowHtml}</div>${trayHtml}`;
  }

  function resolveAndApply(rawInput, overrides, reason) {
    const raw = String(rawInput ?? '');
    const lang = normalizeLang(getLang());
    const hasHz = lang === 'zh' && containsHanzi(raw);
    let resolved = null;
    if (hasHz) {
      resolved = resolveUtteranceInput(raw, overrides);
      setState({
        rawInput: raw,
        pinyin: resolved.pinyin,
        text: resolved.displayText,
        polyphoneOverrides: overrides,
      });
    } else {
      const cur = getState();
      setState({
        rawInput: raw,
        pinyin: raw,
        text: reason === 'sync' ? String(cur.text || '') : '',
        polyphoneOverrides: {},
      });
    }
    prevHanziChars = lang === 'zh' ? extractHanziChars(raw) : [];
    syncClearBtn(raw);
    renderPreview(resolved);
    if (typeof onChange === 'function' && reason !== 'sync') {
      onChange({ resolved, reason });
    }
    return resolved;
  }

  function commitFromInputValue() {
    if (!inputEl) return;
    const nextRaw = inputEl.value;
    activePolyphoneIndex = -1;
    const lang = normalizeLang(getLang());
    const nextOverrides =
      lang === 'zh'
        ? sanitizeOverridesForText(nextRaw, prevHanziChars, getState().polyphoneOverrides)
        : {};
    resolveAndApply(nextRaw, nextOverrides, 'input');
  }

  const onCompStart = () => {
    composing = true;
  };

  const onCompEnd = () => {
    if (!composing) return;
    composing = false;
    if (inputEl && inputEl.value !== getState().rawInput) {
      commitFromInputValue();
    } else {
      syncClearBtn(inputEl?.value ?? '');
    }
    if (typeof onCompositionEnd === 'function') {
      onCompositionEnd();
    }
  };

  const onInput = (ev) => {
    if (composing || ev.isComposing) {
      syncClearBtn(inputEl?.value ?? '');
      return;
    }
    if (inputEl && inputEl.value === getState().rawInput) {
      syncClearBtn(inputEl.value);
      return;
    }
    commitFromInputValue();
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Enter' && !composing && !ev.isComposing && ev.keyCode !== 229) {
      ev.preventDefault();
      if (typeof onEnter === 'function') onEnter();
    }
  };

  const onClearClick = () => {
    if (!inputEl) return;
    activePolyphoneIndex = -1;
    inputEl.value = '';
    resolveAndApply('', {}, 'clear');
    inputEl.focus();
  };

  const onPreviewClick = (ev) => {
    if (normalizeLang(getLang()) !== 'zh') return;
    const resetBtn = ev.target.closest('.psl-hz-reset-btn');
    if (resetBtn) {
      activePolyphoneIndex = -1;
      resolveAndApply(getState().rawInput, {}, 'reset');
      return;
    }

    const tileBtn = ev.target.closest('.psl-hz-tile.is-poly');
    if (tileBtn) {
      const idx = Number(tileBtn.dataset.hzIndex);
      if (!Number.isInteger(idx)) return;
      activePolyphoneIndex = activePolyphoneIndex === idx ? -1 : idx;
      const cur = getState();
      const resolved = containsHanzi(cur.rawInput)
        ? resolveUtteranceInput(cur.rawInput, cur.polyphoneOverrides)
        : null;
      renderPreview(resolved);
      return;
    }

    const candBtn = ev.target.closest('.psl-hz-cand-btn');
    if (candBtn) {
      const idx = Number(candBtn.dataset.candIndex);
      const candNum = candBtn.dataset.candNum;
      if (!Number.isInteger(idx) || !candNum) return;
      const cur = getState();
      const resolvedBefore = containsHanzi(cur.rawInput)
        ? resolveUtteranceInput(cur.rawInput, cur.polyphoneOverrides)
        : null;
      const item = resolvedBefore?.items?.find((it) => it.kind === 'hanzi' && it.index === idx);
      const nextOverrides = { ...(cur.polyphoneOverrides || {}) };
      if (item && candNum === item.defaultNum) {
        delete nextOverrides[idx];
      } else {
        nextOverrides[idx] = candNum;
      }
      activePolyphoneIndex = -1;
      resolveAndApply(cur.rawInput, nextOverrides, 'polyphone');
    }
  };

  const onPreviewKeyDown = (ev) => {
    if (ev.key === 'Escape' && activePolyphoneIndex !== -1) {
      ev.preventDefault();
      ev.stopPropagation();
      const prevIdx = activePolyphoneIndex;
      activePolyphoneIndex = -1;
      const cur = getState();
      const resolved = containsHanzi(cur.rawInput)
        ? resolveUtteranceInput(cur.rawInput, cur.polyphoneOverrides)
        : null;
      renderPreview(resolved);
      const tile = previewEl?.querySelector(`.psl-hz-tile.is-poly[data-hz-index="${prevIdx}"]`);
      tile?.focus();
    }
  };

  const doc = previewEl?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const onDocPointerDown = (ev) => {
    if (isDisposed() || activePolyphoneIndex === -1 || !previewEl) return;
    if (previewEl.contains(ev.target)) return;
    activePolyphoneIndex = -1;
    const cur = getState();
    const resolved = containsHanzi(cur.rawInput)
      ? resolveUtteranceInput(cur.rawInput, cur.polyphoneOverrides)
      : null;
    renderPreview(resolved);
  };

  inputEl?.addEventListener('compositionstart', onCompStart);
  inputEl?.addEventListener('compositionend', onCompEnd);
  inputEl?.addEventListener('input', onInput);
  inputEl?.addEventListener('keydown', onKeyDown);
  clearBtnEl?.addEventListener('click', onClearClick);
  previewEl?.addEventListener('click', onPreviewClick);
  previewEl?.addEventListener('keydown', onPreviewKeyDown);
  doc?.addEventListener('pointerdown', onDocPointerDown);

  return {
    isComposing: () => composing,
    syncFromState(preserveTray = false) {
      if (!preserveTray) activePolyphoneIndex = -1;
      const cur = getState();
      const lang = normalizeLang(getLang());
      const raw = String(cur.rawInput ?? cur.pinyin ?? '');
      if (inputEl && inputEl.value !== raw) {
        inputEl.value = raw;
      }
      const cleanOverrides =
        lang === 'zh' ? sanitizeOverridesForText(raw, [], cur.polyphoneOverrides) : {};
      resolveAndApply(raw, cleanOverrides, 'sync');
    },
    dispose() {
      inputEl?.removeEventListener('compositionstart', onCompStart);
      inputEl?.removeEventListener('compositionend', onCompEnd);
      inputEl?.removeEventListener('input', onInput);
      inputEl?.removeEventListener('keydown', onKeyDown);
      clearBtnEl?.removeEventListener('click', onClearClick);
      previewEl?.removeEventListener('click', onPreviewClick);
      previewEl?.removeEventListener('keydown', onPreviewKeyDown);
      doc?.removeEventListener('pointerdown', onDocPointerDown);
    },
  };
}

// ---------------------------------------------------------------------------
// Precision SVG Rotary Knob Geometry Helpers
// ---------------------------------------------------------------------------

const KNOB_CX = 26;
const KNOB_CY = 26;
const KNOB_ARC_R = 20.5;
const KNOB_MIN_DEG = -135;
const KNOB_MAX_DEG = 135;

function knobPolar(cx, cy, r, deg) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeKnobArc(cx, cy, r, startDeg, endDeg) {
  if (Math.abs(endDeg - startDeg) < 0.5) return '';
  const a1 = Math.min(startDeg, endDeg);
  const a2 = Math.max(startDeg, endDeg);
  const p1 = knobPolar(cx, cy, r, a1);
  const p2 = knobPolar(cx, cy, r, a2);
  const largeArc = a2 - a1 > 180 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

const KNOB_TRACK_PATH = describeKnobArc(KNOB_CX, KNOB_CY, KNOB_ARC_R, KNOB_MIN_DEG, KNOB_MAX_DEG);
const KNOB_TICK_ANGLES = [-135, -67.5, 0, 67.5, 135];
const KNOB_TICKS_SVG = KNOB_TICK_ANGLES.map((deg) => {
  const isCenter = deg === 0;
  const pOut = knobPolar(KNOB_CX, KNOB_CY, isCenter ? 25.0 : 24.4, deg);
  const pIn = knobPolar(KNOB_CX, KNOB_CY, 22.8, deg);
  return `<line x1="${pIn.x.toFixed(2)}" y1="${pIn.y.toFixed(2)}" x2="${pOut.x.toFixed(2)}" y2="${pOut.y.toFixed(2)}" class="psl-knob-tick${isCenter ? ' is-center' : ''}" />`;
}).join('');

function computeKnobAngle(def, value) {
  const v = clampVal(Number(value), def.min, def.max);
  if (def.bipolar) {
    const mid = def.defaultVal;
    if (v >= mid) {
      const span = Math.max(1e-6, def.max - mid);
      return ((v - mid) / span) * KNOB_MAX_DEG;
    }
    const span = Math.max(1e-6, mid - def.min);
    return -((mid - v) / span) * Math.abs(KNOB_MIN_DEG);
  }
  const t = (v - def.min) / Math.max(1e-6, def.max - def.min);
  return KNOB_MIN_DEG + t * (KNOB_MAX_DEG - KNOB_MIN_DEG);
}

function computeKnobArcPath(def, value) {
  const ang = computeKnobAngle(def, value);
  if (def.bipolar) {
    return describeKnobArc(KNOB_CX, KNOB_CY, KNOB_ARC_R, 0, ang);
  }
  return describeKnobArc(KNOB_CX, KNOB_CY, KNOB_ARC_R, KNOB_MIN_DEG, ang);
}

function quantizeKnobValue(def, rawVal) {
  const clamped = clampVal(rawVal, def.min, def.max);
  const steps = Math.round((clamped - def.min) / def.step);
  const snapped = clampVal(def.min + steps * def.step, def.min, def.max);
  return Number(snapped.toFixed(def.decimals));
}

function buildReferenceTiersFromGroundTruth(groundTruth, duration) {
  const dur = Math.max(0.05, Number(duration) || Number(groundTruth?.duration) || 0.5);

  const normalizeIntervals = (list, mapText) => {
    const out = [];
    let cur = 0;
    for (const item of list || []) {
      const x1 = Math.max(cur, Math.min(dur, Number(item.xmin) || 0));
      const x2 = Math.max(x1, Math.min(dur, Number(item.xmax) || 0));
      if (x2 - x1 < 1e-4) continue;
      if (x1 > cur + 1e-4) {
        out.push({ xmin: cur, xmax: x1, text: '' });
      }
      const start = out.length > 0 ? out[out.length - 1].xmax : 0;
      if (x2 > start + 1e-4) {
        out.push({ xmin: start, xmax: x2, text: mapText(item) });
        cur = x2;
      }
    }
    if (out.length === 0) {
      out.push({ xmin: 0, xmax: dur, text: '' });
    } else if (out[out.length - 1].xmax < dur - 1e-4) {
      out.push({ xmin: out[out.length - 1].xmax, xmax: dur, text: '' });
    } else {
      out[out.length - 1].xmax = dur;
    }
    out[0].xmin = 0;
    return out;
  };

  const sylIntervals = normalizeIntervals(groundTruth?.syllables, (s) => {
    const hz = String(s.text || '').trim();
    const py = String(s.pinyin || '').trim();
    if (!hz && !py) return '';
    if (hz && py && hz !== py) return `${hz} ${py}`;
    return py || hz;
  });

  const phoneIntervals = normalizeIntervals(groundTruth?.phones, (p) => String(p.text || ''));

  const pts = [];
  let lastT = -1;
  for (const ev of groundTruth?.events || []) {
    let t = clampVal(Number(ev.t) || 0, 0.0005, Math.max(0.001, dur - 0.0005));
    if (t <= lastT + 1e-4) t = Math.min(dur - 0.0002, lastT + 0.0002);
    if (t <= lastT) continue;
    lastT = t;
    pts.push({ number: Number(t.toFixed(5)), mark: String(ev.label || ev.kind || '') });
  }

  return [
    { kind: 'intervalTier', name: '音节与声调', xmin: 0, xmax: dur, intervals: sylIntervals, points: [] },
    { kind: 'intervalTier', name: '音素', xmin: 0, xmax: dur, intervals: phoneIntervals, points: [] },
    { kind: 'textTier', name: '声学事件', xmin: 0, xmax: dur, intervals: [], points: pts },
  ];
}

function alignTierToDomain(tier, domainXmin, domainXmax) {
  const cloned = { ...tier, xmin: domainXmin, xmax: domainXmax };
  if (tier.kind === 'intervalTier') {
    const ivs = Array.isArray(tier.intervals) ? tier.intervals.map((iv) => ({ ...iv })) : [];
    if (ivs.length === 0) {
      cloned.intervals = [{ xmin: domainXmin, xmax: domainXmax, text: '' }];
    } else {
      if (ivs[0].xmin > domainXmin + 1e-6) {
        ivs.unshift({ xmin: domainXmin, xmax: ivs[0].xmin, text: '' });
      } else {
        ivs[0].xmin = domainXmin;
      }
      const last = ivs[ivs.length - 1];
      if (last.xmax < domainXmax - 1e-6) {
        ivs.push({ xmin: last.xmax, xmax: domainXmax, text: '' });
      } else if (last.xmax > domainXmax) {
        last.xmax = domainXmax;
      }
      cloned.intervals = ivs;
    }
  }
  return cloned;
}

export async function writeDemoReferenceTiers(ctx, groundTruth, duration, expectedTabId = null) {
  if (expectedTabId) {
    const curTabId = ctx.document.getSnapshot()?.tabId;
    if (curTabId && curTabId !== expectedTabId) {
      return { ok: false, reason: 'tab-mismatch' };
    }
  }
  const dur = Math.max(0.05, Number(duration) || Number(groundTruth?.duration) || 0.5);
  return ctx.document.commitMutation(
    (draft) => {
      if (expectedTabId) {
        const curTabId = ctx.document.getSnapshot()?.tabId;
        if (curTabId && curTabId !== expectedTabId) {
          return false;
        }
      }
      const prevTiers = Array.isArray(draft.tiers) ? draft.tiers : [];
      const keepTiersRaw = prevTiers.filter(
        (t) =>
          t.name !== '音节与声调' &&
          t.name !== '音素' &&
          t.name !== '声学事件' &&
          !(
            prevTiers.length === 1 &&
            t.kind === 'intervalTier' &&
            t.intervals.length <= 1 &&
            !String(t.intervals[0]?.text || '').trim()
          )
      );

      let domainXmin = Number.isFinite(draft.xmin) ? Math.min(0, draft.xmin) : 0;
      let domainXmax = Math.max(dur, Number.isFinite(draft.xmax) ? draft.xmax : 0);
      for (const kt of keepTiersRaw) {
        if (Number.isFinite(kt.xmin) && kt.xmin < domainXmin) domainXmin = kt.xmin;
        if (Number.isFinite(kt.xmax) && kt.xmax > domainXmax) domainXmax = kt.xmax;
      }

      draft.xmin = domainXmin;
      draft.xmax = domainXmax;

      const refTiers = buildReferenceTiersFromGroundTruth(groundTruth, dur).map((rt) =>
        alignTierToDomain(rt, domainXmin, domainXmax)
      );
      const keepTiers = keepTiersRaw.map((kt) => alignTierToDomain(kt, domainXmin, domainXmax));
      draft.tiers = [...refTiers, ...keepTiers];
      return true;
    },
    {
      title: '写入语音示范参考标注层',
      detail: '音节与声调、音素、声学事件',
      focusTime: 0,
    }
  );
}

export async function importDemoToCanvas(ctx, inputObj, overrides, principles, onPendingWrite) {
  installHanziResolver();
  const lang = normalizeLang(overrides?.lang);
  const synth = await synthesizeUtteranceAsync(inputObj, { ...overrides, lang }, {
    sampleRate: 44100,
    oversample: 4,
    principles,
  });

  const cleanTag = String(
    inputObj?.text || inputObj?.ipa || inputObj?.xsampa || inputObj?.pinyin || '示范音频'
  )
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const voiceTag = resolveVoiceProfile(overrides?.voice).labelZh;
  const langTag = LANG_META[lang].label;
  const fileName = `示范_${langTag}_${cleanTag || '发音示范'}_${voiceTag}.wav`;

  const importRes = await ctx.audio.importAudio({
    pcm: synth.pcm,
    sampleRate: synth.sampleRate,
    name: fileName,
    target: 'new-tab',
    syncBlankDuration: true,
  });

  if (!importRes || !importRes.ok) {
    ctx.ui.showToast(importRes?.error || '未能将示范音频导入画布，请重试', true);
    return { ok: false, synth };
  }

  const targetTabId = importRes.tabId || ctx.document.getSnapshot()?.tabId || null;
  const mutRes = await writeDemoReferenceTiers(ctx, synth.groundTruth, synth.duration, targetTabId);
  if (mutRes.ok) {
    ctx.ui.showToast(`已生成「${fileName}」并写入音节、音素与声学事件三层参考标注`);
    if (typeof onPendingWrite === 'function') onPendingWrite(null);
    return { ok: true, wroteTiers: true, tabId: targetTabId, synth };
  }

  if (mutRes.reason === 'tab-mismatch') {
    ctx.ui.showToast('检测到已切换标签页，已取消写入参考标注层以避免覆盖当前标签页', true);
    if (typeof onPendingWrite === 'function') {
      onPendingWrite({
        tabId: targetTabId,
        groundTruth: synth.groundTruth,
        duration: synth.duration,
        label: fileName,
      });
    }
    return { ok: true, wroteTiers: false, tabMismatch: true, tabId: targetTabId, synth };
  }

  if (mutRes.reason === 'read-only') {
    ctx.ui.showToast('音频已导入画布；当前为只读视图，按 E 切换编辑模式后可一键补写参考标注层');
    if (typeof onPendingWrite === 'function') {
      onPendingWrite({
        tabId: targetTabId,
        groundTruth: synth.groundTruth,
        duration: synth.duration,
        label: fileName,
      });
    }
    return { ok: true, wroteTiers: false, readOnly: true, tabId: targetTabId, synth };
  }

  ctx.ui.showToast('音频已导入画布，写入参考标注层时遇到限制', true);
  return { ok: true, wroteTiers: false, tabId: importRes.tabId, synth };
}

function createDefaultDraftForLang(lang) {
  const m = LANG_META[normalizeLang(lang)];
  return {
    rawInput: m.defaultRawInput,
    pinyin: m.defaultPinyin,
    text: m.defaultText,
    selectedPresetId: m.defaultPresetId,
    polyphoneOverrides: {},
  };
}

function createDefaultLabState(initial) {
  const lang = normalizeLang(initial?.lang);
  const draftsByLang = {
    zh: createDefaultDraftForLang('zh'),
    ja: createDefaultDraftForLang('ja'),
    en: createDefaultDraftForLang('en'),
    ipa: createDefaultDraftForLang('ipa'),
  };
  if (initial?.draftsByLang && typeof initial.draftsByLang === 'object') {
    for (const l of ALL_LANGUAGES) {
      const src = initial.draftsByLang[l];
      if (src && typeof src === 'object') {
        draftsByLang[l] = {
          rawInput: String(src.rawInput ?? draftsByLang[l].rawInput),
          pinyin: String(src.pinyin ?? src.rawInput ?? draftsByLang[l].pinyin),
          text: String(src.text ?? ''),
          selectedPresetId: String(src.selectedPresetId ?? ''),
          polyphoneOverrides:
            l === 'zh' && src.polyphoneOverrides && typeof src.polyphoneOverrides === 'object'
              ? { ...src.polyphoneOverrides }
              : {},
        };
      }
    }
  }

  const hasInitialInput =
    initial?.rawInput !== undefined ||
    initial?.pinyin !== undefined ||
    initial?.text !== undefined;
  const activeDraft = draftsByLang[lang];
  const rawInput = hasInitialInput
    ? String(initial?.rawInput ?? (initial?.pinyin || initial?.text || activeDraft.rawInput))
    : activeDraft.rawInput;
  const polyphoneOverrides =
    lang === 'zh' && initial?.polyphoneOverrides && typeof initial.polyphoneOverrides === 'object'
      ? { ...initial.polyphoneOverrides }
      : lang === 'zh'
        ? { ...activeDraft.polyphoneOverrides }
        : {};
  const resolved =
    lang === 'zh' && containsHanzi(rawInput)
      ? resolveUtteranceInput(rawInput, polyphoneOverrides)
      : null;

  const pinyin = resolved
    ? resolved.pinyin
    : hasInitialInput
      ? String(initial?.pinyin || rawInput)
      : activeDraft.pinyin;
  const text = resolved
    ? resolved.displayText
    : hasInitialInput
      ? String(initial?.text ?? '')
      : activeDraft.text;
  const selectedPresetId =
    initial?.selectedPresetId !== undefined
      ? String(initial.selectedPresetId || '')
      : activeDraft.selectedPresetId;

  draftsByLang[lang] = {
    rawInput,
    pinyin,
    text,
    selectedPresetId,
    polyphoneOverrides: { ...polyphoneOverrides },
  };

  return {
    lang,
    draftsByLang,
    rawInput,
    pinyin,
    text,
    selectedPresetId,
    polyphoneOverrides,
    voice: isSupportedVoice(initial?.voice) ? initial.voice : 'female',
    toneSandhi: initial?.toneSandhi !== false,
    jaDevoicing: initial?.jaDevoicing !== false,
    ipaFormat: initial?.ipaFormat === 'xsampa' ? 'xsampa' : 'auto',
    f0Scale: Number.isFinite(Number(initial?.f0Scale)) ? clampVal(Number(initial.f0Scale), 0.70, 1.40) : 1.0,
    f0Span: Number.isFinite(Number(initial?.f0Span)) ? clampVal(Number(initial.f0Span), 0.50, 1.60) : 1.0,
    rdBias: Number.isFinite(Number(initial?.rdBias)) ? clampVal(Number(initial.rdBias), -0.45, 0.65) : 0.0,
    vtScale: Number.isFinite(Number(initial?.vtScale)) ? clampVal(Number(initial.vtScale), 0.78, 1.28) : 1.0,
    speed: Number.isFinite(Number(initial?.speed)) ? clampVal(Number(initial.speed), 0.55, 1.60) : 1.0,
    votBiasMs: Number.isFinite(Number(initial?.votBiasMs)) ? clampVal(Number(initial.votBiasMs), -35, 65) : 0,
    nasalBias: Number.isFinite(Number(initial?.nasalBias)) ? clampVal(Number(initial.nasalBias), -0.5, 0.5) : 0.0,
    f1Scale: Number.isFinite(Number(initial?.f1Scale)) ? clampVal(Number(initial.f1Scale), 0.72, 1.35) : 1.0,
    f2Scale: Number.isFinite(Number(initial?.f2Scale)) ? clampVal(Number(initial.f2Scale), 0.72, 1.35) : 1.0,
    principles: {
      ...DEFAULT_PRINCIPLES,
      ...(initial?.principles && typeof initial.principles === 'object' ? initial.principles : {}),
    },
    showHostAnalysis: false,
  };
}

function formatPhonationText(rdBias) {
  if (rdBias <= -0.25) return `紧喉 ${rdBias.toFixed(2)}`;
  if (rdBias <= -0.08) return `偏紧 ${rdBias.toFixed(2)}`;
  if (rdBias >= 0.30) return `气声 +${rdBias.toFixed(2)}`;
  if (rdBias >= 0.08) return `偏松 +${rdBias.toFixed(2)}`;
  return '常态';
}

function formatNasalText(nasalBias) {
  const pct = Math.round(nasalBias * 100);
  if (pct === 0) return '标准';
  return `${pct > 0 ? '+' : ''}${pct}%`;
}

function formatVotText(votBiasMs) {
  const v = Math.round(votBiasMs);
  if (v === 0) return '标准';
  return `${v > 0 ? '+' : ''}${v} ms`;
}

const LANG_F0_REF_BASE = Object.freeze({
  zh: Object.freeze({ male: 136, female: 232 }),
  ja: Object.freeze({ male: 132, female: 228 }),
  en: Object.freeze({ male: 122, female: 212 }),
  ipa: Object.freeze({ male: 132, female: 225 }),
});

export function getLanguageF0RefBase(lang, voice) {
  const entry = LANG_F0_REF_BASE[normalizeLang(lang)] || LANG_F0_REF_BASE.zh;
  const prof = resolveVoiceProfile(voice);
  const genderBase = prof.gender === 'male' ? entry.male : entry.female;
  return Math.round(genderBase * prof.f0Scale);
}

function getKnobDefs(voice, lang = 'zh') {
  const normLang = normalizeLang(lang);
  const isIpa = normLang === 'ipa';
  const baseF0 = getLanguageF0RefBase(normLang, voice);
  return [
    {
      key: 'f0Scale',
      label: '基频音高',
      sub: '声带振动快慢',
      min: 0.70,
      max: 1.40,
      step: 0.01,
      defaultVal: 1.0,
      bipolar: false,
      decimals: 2,
      disabled: false,
      format: (v) => `${Math.round(baseF0 * v)} Hz`,
    },
    {
      key: 'f0Span',
      label: '调域宽窄',
      sub: isIpa ? '五度声调与音高跨度（半音）' : '声调起伏幅度',
      min: 0.50,
      max: 1.60,
      step: 0.05,
      defaultVal: 1.0,
      bipolar: false,
      decimals: 2,
      disabled: false,
      format: (v) => (isIpa ? `${(11.0 * v).toFixed(0)} st` : `${Math.round(v * 100)}%`),
    },
    {
      key: 'rdBias',
      label: '发声态',
      sub: '紧喉 ↔ 常态 ↔ 气声',
      min: -0.45,
      max: 0.65,
      step: 0.05,
      defaultVal: 0.0,
      bipolar: true,
      decimals: 2,
      disabled: false,
      format: (v) => formatPhonationText(v),
    },
    {
      key: 'vtScale',
      label: '声道大小',
      sub: '共振腔长短缩放',
      min: 0.82,
      max: 1.18,
      step: 0.01,
      defaultVal: 1.0,
      bipolar: false,
      decimals: 2,
      disabled: false,
      format: (v) => `×${v.toFixed(2)}`,
    },
    {
      key: 'speed',
      label: '语速',
      sub: '音段整体快慢',
      min: 0.65,
      max: 1.35,
      step: 0.05,
      defaultVal: 1.0,
      bipolar: false,
      decimals: 2,
      disabled: false,
      format: (v) => `${v.toFixed(2)}×`,
    },
    {
      key: 'votBiasMs',
      label: '送气 VOT',
      sub: isIpa ? 'IPA 模式下请用 [p / pʰ / b / bʱ] 音标符号控制' : '清塞音与塞擦音送气微调',
      min: -25,
      max: 35,
      step: 1,
      defaultVal: 0,
      bipolar: true,
      decimals: 0,
      disabled: isIpa,
      format: (v) => (isIpa ? '音标控制' : formatVotText(v)),
    },
    {
      key: 'nasalBias',
      label: '鼻音耦合',
      sub: isIpa ? 'IPA 模式下请用鼻化符 [◌̃] 直接标记' : '软腭开启与鼻腔共鸣',
      min: -0.30,
      max: 0.40,
      step: 0.05,
      defaultVal: 0.0,
      bipolar: true,
      decimals: 2,
      disabled: isIpa,
      format: (v) => (isIpa ? '音标控制' : formatNasalText(v)),
    },
  ];
}

// ---------------------------------------------------------------------------
// 2D Vowel Quadrilateral Drawing (F1 vertical top->bottom, F2 horizontal left->right)
// ---------------------------------------------------------------------------

const VOWEL_PLOT_BOUNDS = {
  f1Min: 90,
  f1Max: 1340,
  f2Left: 3960, // High F2 (front vowels) on the left per phonetics convention
  f2Right: 280, // Low F2 (back vowels) on the right
};

function fitAxisBounds(baseMin, baseMax, dataMin, dataMax, axisPx, insetPx) {
  const frac = clampVal(insetPx / Math.max(60, axisPx), 0.04, 0.22);
  const baseSpan = baseMax - baseMin;
  const needLo = dataMin < baseMin + frac * baseSpan;
  const needHi = dataMax > baseMax - frac * baseSpan;
  if (!needLo && !needHi) return [baseMin, baseMax];
  if (needLo && !needHi) {
    const candLo = (dataMin - frac * baseMax) / (1 - frac);
    if (dataMax <= baseMax - frac * (baseMax - candLo)) return [candLo, baseMax];
  } else if (needHi && !needLo) {
    const candHi = (dataMax - frac * baseMin) / (1 - frac);
    if (dataMin >= baseMin + frac * (candHi - baseMin)) return [baseMin, candHi];
  }
  const span = Math.max(100, (dataMax - dataMin) / (1 - 2 * frac));
  return [dataMin - frac * span, dataMax + frac * span];
}

const VOWEL_SPACE_SPECS = Object.freeze({
  zh: {
    outerPoly: ['i', 'u', 'eng_e', 'a_back'],
    innerPoly: null,
    points: [
      { key: 'i', ipa: 'i', tier: 'outer', dx: 7, dy: 0, align: 'left' },
      { key: 'v', ipa: 'y', tier: 'outer', dx: 7, dy: 0, align: 'left' },
      { key: 'u', ipa: 'u', tier: 'outer', dx: -7, dy: 0, align: 'right' },
      { key: 'eng_e', ipa: 'ɤ', tier: 'outer', dx: -7, dy: 0, align: 'right' },
      { key: 'a_back', ipa: 'a', tier: 'outer', dx: 7, dy: 0, align: 'left' },
    ],
    font: '600 11px "TGrid IPA Sans", "Inter", system-ui, sans-serif',
  },
  ja: {
    outerPoly: ['i', 'u', 'o', 'a', 'e'],
    innerPoly: null,
    points: [
      { key: 'i', ipa: 'i', tier: 'outer', dx: -7, dy: -2, align: 'right' },
      { key: 'e', ipa: 'e', tier: 'outer', dx: -8, dy: 0, align: 'right' },
      { key: 'a', ipa: 'a', tier: 'outer', dx: 0, dy: 11, align: 'center' },
      { key: 'o', ipa: 'o', tier: 'outer', dx: 7, dy: 0, align: 'left' },
      { key: 'u', ipa: 'ɯ', tier: 'outer', dx: 0, dy: -10, align: 'center' },
    ],
    font: '600 11px "TGrid IPA Sans", "Inter", system-ui, sans-serif',
  },
  en: {
    outerPoly: ['IY', 'UW', 'AO', 'AA', 'AE'],
    innerPoly: ['IH', 'UH', 'AH', 'EH'],
    points: [
      { key: 'IY', ipa: 'iː', tier: 'outer', dx: -7, dy: 0, align: 'right' },
      { key: 'UW', ipa: 'uː', tier: 'outer', dx: 7, dy: -2, align: 'left' },
      { key: 'AO', ipa: 'ɔ', tier: 'outer', dx: 7, dy: 0, align: 'left' },
      { key: 'AA', ipa: 'ɑ', tier: 'outer', dx: 5, dy: 9, align: 'left' },
      { key: 'AE', ipa: 'æ', tier: 'outer', dx: -5, dy: 9, align: 'right' },
      { key: 'IH', ipa: 'ɪ', tier: 'inner', dx: -7, dy: -2, align: 'right' },
      { key: 'UH', ipa: 'ʊ', tier: 'inner', dx: 7, dy: -2, align: 'left' },
      { key: 'AH', ipa: 'ʌ', tier: 'inner', dx: -5, dy: 7, align: 'right' },
      { key: 'EH', ipa: 'ɛ', tier: 'inner', dx: -8, dy: -2, align: 'right' },
      { key: 'AX', ipa: 'ə', tier: 'anchor', dx: -6, dy: 3, align: 'right' },
      { key: 'ER', ipa: 'ɝ', tier: 'anchor', dx: 0, dy: -9, align: 'center' },
    ],
    font: '600 10.5px "TGrid IPA Sans", "Inter", system-ui, sans-serif',
  },
  ipa: {
    outerPoly: ['i', 'u', 'o', 'ɔ', 'ɑ', 'a', 'ɛ', 'e'],
    innerPoly: null,
    points: [
      { key: 'i', ipa: 'i', tier: 'outer', dx: -7, dy: -2, align: 'right' },
      { key: 'e', ipa: 'e', tier: 'outer', dx: -8, dy: 0, align: 'right' },
      { key: 'ɛ', ipa: 'ɛ', tier: 'outer', dx: -8, dy: 0, align: 'right' },
      { key: 'a', ipa: 'a', tier: 'outer', dx: -6, dy: 9, align: 'right' },
      { key: 'ɑ', ipa: 'ɑ', tier: 'outer', dx: 6, dy: 9, align: 'left' },
      { key: 'ɔ', ipa: 'ɔ', tier: 'outer', dx: 8, dy: 0, align: 'left' },
      { key: 'o', ipa: 'o', tier: 'outer', dx: 8, dy: 0, align: 'left' },
      { key: 'u', ipa: 'u', tier: 'outer', dx: 7, dy: -2, align: 'left' },
      { key: 'y', ipa: 'y', tier: 'inner', dx: 0, dy: -9, align: 'center' },
      { key: 'ɯ', ipa: 'ɯ', tier: 'inner', dx: 0, dy: -9, align: 'center' },
      { key: 'ə', ipa: 'ə', tier: 'anchor', dx: 7, dy: 0, align: 'left' },
    ],
    font: '600 10.5px "TGrid IPA Sans", "Inter", system-ui, sans-serif',
  },
});

function resolveVowelEntryFormants(rawEntry) {
  if (Array.isArray(rawEntry) && rawEntry.length >= 2) {
    return rawEntry;
  }
  if (rawEntry && typeof rawEntry === 'object' && Array.isArray(rawEntry.f) && rawEntry.f.length >= 2) {
    return rawEntry.f;
  }
  return [500, 1500, 2600, 3800];
}

function extractIpaVowelTrajectory(synth, ratioF1 = 1.0, ratioF2 = 1.0) {
  const curves = synth?.curves;
  if (!curves || !Array.isArray(curves.times) || curves.times.length === 0) {
    return { strokes: [], targets: [], avgF1: null, avgF2: null };
  }
  const times = curves.times;
  const f0s = curves.f0 || [];
  const f1s = curves.f1 || [];
  const f2s = curves.f2 || [];
  const phones = Array.isArray(synth?.groundTruth?.phones) ? synth.groundTruth.phones : [];
  const hasLiveRatio =
    (Number.isFinite(ratioF1) && Math.abs(ratioF1 - 1.0) > 1e-4) ||
    (Number.isFinite(ratioF2) && Math.abs(ratioF2 - 1.0) > 1e-4);
  const scalePoint = (rawF1, rawF2) => {
    if (!hasLiveRatio) return { f1: rawF1, f2: rawF2 };
    const f1 = clampVal(rawF1 * ratioF1, 180, 1180);
    const f2 = clampVal(rawF2 * ratioF2, f1 + 80, 3450);
    return { f1, f2 };
  };

  const strokes = [];
  const targets = [];
  let sumF1 = 0;
  let sumF2 = 0;
  let sumN = 0;

  const vowelPhones = phones.filter(
    (ph) => ph && (ph.role === 'vowel' || ph.role === 'final') && Number(ph.xmax) > Number(ph.xmin) + 0.008
  );

  for (const ph of vowelPhones) {
    const t0 = Number(ph.xmin);
    const t1 = Number(ph.xmax);
    const tMid = (t0 + t1) * 0.5;
    const pts = [];
    let bestIdx = -1;
    let bestDist = Infinity;

    for (let i = 0; i < times.length; i++) {
      const t = times[i];
      if (t < t0 || t > t1) continue;
      if (!Number.isFinite(f0s[i]) || f0s[i] <= 10) continue;
      const rawF1 = f1s[i];
      const rawF2 = f2s[i];
      if (!Number.isFinite(rawF1) || !Number.isFinite(rawF2) || rawF1 < 120 || rawF1 > 1400 || rawF2 < 300 || rawF2 > 3900) {
        continue;
      }
      pts.push(scalePoint(rawF1, rawF2));
      const d = Math.abs(t - tMid);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (pts.length >= 2) {
      strokes.push(pts);
    }
    if (bestIdx >= 0) {
      const pt = scalePoint(f1s[bestIdx], f2s[bestIdx]);
      targets.push({ f1: pt.f1, f2: pt.f2, label: String(ph.text || '').trim() });
      sumF1 += pt.f1;
      sumF2 += pt.f2;
      sumN++;
    }
  }

  return {
    strokes,
    targets,
    avgF1: sumN > 0 ? Math.round(sumF1 / sumN) : null,
    avgF2: sumN > 0 ? Math.round(sumF2 / sumN) : null,
  };
}

function drawVowelCanvas(canvas, state, synth = null) {
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const host = canvas.parentElement || canvas;
  const cssW = Math.max(240, Math.round(host.clientWidth || canvas.clientWidth || 326));
  const cssH = Math.max(200, Math.round(host.clientHeight || canvas.clientHeight || 220));
  const pxW = Math.round(cssW * dpr);
  const pxH = Math.round(cssH * dpr);
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const g = canvas.getContext('2d');
  if (!g) return null;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, pxW, pxH);
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  try {

  // Generous left gutter separates outer F1 caption column (x=12) from numeric ticks (x=28..45)
  const pad = { left: 50, right: 14, top: 20, bottom: 22 };
  const plotW = cssW - pad.left - pad.right;
  const plotH = cssH - pad.top - pad.bottom;

  const lang = normalizeLang(state.lang);
  const isIpa = lang === 'ipa';
  const spec = VOWEL_SPACE_SPECS[lang] || VOWEL_SPACE_SPECS.zh;
  const fe = getLanguageFrontend(lang);
  const formants = fe?.vowelFormants || {};
  const voiceProf = resolveVoiceProfile(state.voice);
  const genderKey = voiceProf.gender === 'male' ? 'male' : 'female';
  const hasGenderBuckets = Boolean(formants && (formants.female || formants.male));
  const table = hasGenderBuckets ? formants[genderKey] || formants.female || {} : formants || {};
  const invVt = 1.0 / state.vtScale;
  const effF1Scale = state.f1Scale;
  const effF2Scale = state.f2Scale;
  let liveRatioF1 = 1.0;
  let liveRatioF2 = 1.0;
  if (isIpa && synth?.vowelRenderMeta) {
    const vm = synth.vowelRenderMeta;
    const curMaleF1 = !hasGenderBuckets && voiceProf.gender === 'male' ? 0.865 : 1.0;
    const prevMaleF1 = !hasGenderBuckets && vm.gender === 'male' ? 0.865 : 1.0;
    const curMaleF2 = !hasGenderBuckets && voiceProf.gender === 'male' ? 0.855 : 1.0;
    const prevMaleF2 = !hasGenderBuckets && vm.gender === 'male' ? 0.855 : 1.0;
    liveRatioF1 =
      (effF1Scale / (vm.f1Scale || 1.0)) *
      ((vm.vtScale || 1.0) / (state.vtScale || 1.0)) *
      (((voiceProf.formantScale?.[0] || 1.0) * curMaleF1) /
        ((vm.voiceFormantScale?.[0] || 1.0) * prevMaleF1 || 1.0));
    liveRatioF2 =
      (effF2Scale / (vm.f2Scale || 1.0)) *
      ((vm.vtScale || 1.0) / (state.vtScale || 1.0)) *
      (((voiceProf.formantScale?.[1] || 1.0) * curMaleF2) /
        ((vm.voiceFormantScale?.[1] || 1.0) * prevMaleF2 || 1.0));
  }
  const ipaTraj = isIpa && synth ? extractIpaVowelTrajectory(synth, liveRatioF1, liveRatioF2) : null;

  // Pre-compute reference & shifted formant frequencies so plot bounds always keep >=16px inset
  let dataMinF1 = Infinity;
  let dataMaxF1 = -Infinity;
  let dataMinF2 = Infinity;
  let dataMaxF2 = -Infinity;
  const vowelFreqs = new Map();

  for (const v of spec.points) {
    const base = resolveVowelEntryFormants(table[v.key]);
    const isBackRounded = !hasGenderBuckets && (v.key === 'u' || v.key === 'o');
    const maleScaleF1 = !hasGenderBuckets && voiceProf.gender === 'male' ? 0.865 : 1.0;
    const maleScaleF2 =
      !hasGenderBuckets && voiceProf.gender === 'male' ? (isBackRounded ? 0.89 : 0.848) : 1.0;
    const refF1 = base[0] * maleScaleF1 * invVt * voiceProf.formantScale[0];
    const refF2 = base[1] * maleScaleF2 * invVt * voiceProf.formantScale[1];
    const curF1 = refF1 * effF1Scale;
    const curF2 = refF2 * effF2Scale;
    vowelFreqs.set(v.key, { refF1, refF2, curF1, curF2 });

    dataMinF1 = Math.min(dataMinF1, refF1, curF1);
    dataMaxF1 = Math.max(dataMaxF1, refF1, curF1);
    dataMinF2 = Math.min(dataMinF2, refF2, curF2);
    dataMaxF2 = Math.max(dataMaxF2, refF2, curF2);
  }
  if (ipaTraj) {
    for (const t of ipaTraj.targets) {
      dataMinF1 = Math.min(dataMinF1, t.f1);
      dataMaxF1 = Math.max(dataMaxF1, t.f1);
      dataMinF2 = Math.min(dataMinF2, t.f2);
      dataMaxF2 = Math.max(dataMaxF2, t.f2);
    }
  }

  const [f1Min, f1Max] = fitAxisBounds(
    VOWEL_PLOT_BOUNDS.f1Min,
    VOWEL_PLOT_BOUNDS.f1Max,
    dataMinF1,
    dataMaxF1,
    plotH,
    18
  );
  const [f2Right, f2Left] = fitAxisBounds(
    VOWEL_PLOT_BOUNDS.f2Right,
    VOWEL_PLOT_BOUNDS.f2Left,
    dataMinF2,
    dataMaxF2,
    plotW,
    18
  );

  const xOfF2 = (f2) => pad.left + ((f2Left - f2) / (f2Left - f2Right)) * plotW;
  const yOfF1 = (f1) => pad.top + ((f1 - f1Min) / (f1Max - f1Min)) * plotH;

  // Warm paper background
  g.fillStyle = '#FCFBF8';
  g.fillRect(0, 0, cssW, cssH);

  // Subtle grid lines & crisp numeric ticks aligned tightly to the Y axis
  g.strokeStyle = '#E5E2DA';
  g.lineWidth = 1;
  for (const f1 of [300, 600, 900, 1200]) {
    if (f1 < f1Min + 15 || f1 > f1Max - 15) continue;
    const y = Math.round(yOfF1(f1)) + 0.5;
    g.beginPath();
    g.moveTo(pad.left, y);
    g.lineTo(cssW - pad.right, y);
    g.stroke();
    g.fillStyle = '#767269';
    g.font = '9.5px "JetBrains Mono", Consolas, monospace';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.fillText(String(f1), pad.left - 5, y);
  }
  for (const f2 of [3200, 2400, 1600, 800]) {
    if (f2 < f2Right + 30 || f2 > f2Left - 30) continue;
    const x = Math.round(xOfF2(f2)) + 0.5;
    g.beginPath();
    g.moveTo(x, pad.top);
    g.lineTo(x, cssH - pad.bottom);
    g.stroke();
    g.fillStyle = '#767269';
    g.font = '9.5px "JetBrains Mono", Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'top';
    g.fillText(String(f2), x, cssH - pad.bottom + 5);
  }

  // Axis captions (top horizontal F2 + far-left upright F1 labels, zero collision with ticks)
  g.fillStyle = '#57544D';
  g.font = '600 10px "Noto Sans SC", system-ui, sans-serif';
  g.textAlign = 'left';
  g.textBaseline = 'top';
  g.fillText('F2 前 ←', pad.left, 4);
  g.textAlign = 'right';
  g.fillText('→ 后 (Hz)', cssW - pad.right, 4);

  const axisCapX = 12;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#57544D';
  g.font = '600 9.5px "Noto Sans SC", system-ui, sans-serif';
  g.fillText('闭↑', axisCapX, pad.top + 10);
  g.fillStyle = '#767269';
  g.font = '600 9.5px "JetBrains Mono", Consolas, monospace';
  g.fillText('F1', axisCapX, pad.top + plotH * 0.5);
  g.fillStyle = '#57544D';
  g.font = '600 9.5px "Noto Sans SC", system-ui, sans-serif';
  g.fillText('开↓', axisCapX, pad.top + plotH - 10);

  // Crisp coordinate frame around plot area
  g.strokeStyle = '#D3CFC5';
  g.lineWidth = 1;
  g.strokeRect(pad.left + 0.5, pad.top + 0.5, plotW - 1, plotH - 1);

  const getPt = (key, shifted) => {
    const vf = vowelFreqs.get(key);
    const f1 = shifted ? vf.curF1 : vf.refF1;
    const f2 = shifted ? vf.curF2 : vf.refF2;
    return { x: xOfF2(f2), y: yOfF1(f1), f1, f2 };
  };

  const tracePoly = (keys, shifted) => {
    g.beginPath();
    keys.forEach((k, idx) => {
      const p = getPt(k, shifted);
      if (idx === 0) g.moveTo(p.x, p.y);
      else g.lineTo(p.x, p.y);
    });
    g.closePath();
  };

  // Clip all interior polygons, points, labels, and handle strictly inside the coordinate axes
  g.save();
  g.beginPath();
  g.rect(pad.left + 1, pad.top + 1, plotW - 2, plotH - 2);
  g.clip();

  const hasShift =
    Math.abs(state.f1Scale - 1.0) > 0.005 || Math.abs(state.f2Scale - 1.0) > 0.005;

  // Standard reference outer polygon (dashed gray)
  g.save();
  g.setLineDash([4, 3]);
  g.strokeStyle = '#A8A49B';
  g.lineWidth = 1.2;
  tracePoly(spec.outerPoly, false);
  g.stroke();
  if (spec.innerPoly && hasShift) {
    g.setLineDash([3, 3]);
    g.strokeStyle = 'rgba(168, 164, 155, 0.65)';
    g.lineWidth = 1.0;
    tracePoly(spec.innerPoly, false);
    g.stroke();
  }
  g.restore();

  // Current shifted outer polygon (solid Cobalt blue)
  g.save();
  g.fillStyle = hasShift ? 'rgba(29, 78, 216, 0.09)' : 'rgba(29, 78, 216, 0.05)';
  g.strokeStyle = '#1D4ED8';
  g.lineWidth = 1.6;
  tracePoly(spec.outerPoly, true);
  g.fill();
  g.stroke();
  g.restore();

  // Optional inner lax polygon (English: soft dashed Cobalt)
  if (spec.innerPoly) {
    g.save();
    g.setLineDash([4, 3]);
    g.fillStyle = hasShift ? 'rgba(96, 165, 250, 0.09)' : 'rgba(96, 165, 250, 0.06)';
    g.strokeStyle = 'rgba(29, 78, 216, 0.48)';
    g.lineWidth = 1.3;
    tracePoly(spec.innerPoly, true);
    g.fill();
    g.stroke();
    g.restore();
  }

  // Draw vowel points & collision-free IPA labels
  const plottedPoints = {};
  for (const v of spec.points) {
    const pRef = getPt(v.key, false);
    const pCur = getPt(v.key, true);
    const drawShiftVector = hasShift && v.tier !== 'anchor';
    if (drawShiftVector) {
      g.strokeStyle = v.tier === 'inner' ? 'rgba(96, 165, 250, 0.45)' : 'rgba(29, 78, 216, 0.38)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(pRef.x, pRef.y);
      g.lineTo(pCur.x, pCur.y);
      g.stroke();

      g.fillStyle = '#B8B3A8';
      g.beginPath();
      g.arc(pRef.x, pRef.y, v.tier === 'inner' ? 2.1 : 2.5, 0, Math.PI * 2);
      g.fill();
    }

    if (v.tier === 'anchor') {
      g.fillStyle = '#F0FDFA';
      g.strokeStyle = '#0F766E';
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(pCur.x, pCur.y, 3.4, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    } else if (v.tier === 'inner') {
      g.fillStyle = '#EFF6FF';
      g.strokeStyle = '#60A5FA';
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(pCur.x, pCur.y, 3.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    } else {
      g.fillStyle = '#FFFFFF';
      g.strokeStyle = '#1D4ED8';
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(pCur.x, pCur.y, 4, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }

    g.fillStyle = v.tier === 'anchor' ? '#0F766E' : v.tier === 'inner' ? '#334155' : '#141413';
    g.font = spec.font;

    let dx = v.dx;
    let dy = v.dy;
    let align = v.align;
    if (align === 'left' && pCur.x > pad.left + plotW - 22) {
      dx = -7;
      align = 'right';
    } else if (align === 'right' && pCur.x < pad.left + 22) {
      dx = 7;
      align = 'left';
    }
    if (pCur.y + dy > pad.top + plotH - 8) {
      dy = Math.min(dy, -9);
    } else if (pCur.y + dy < pad.top + 8) {
      dy = Math.max(dy, 9);
    }
    const labelX = clampVal(pCur.x + dx, pad.left + 4, pad.left + plotW - 4);
    const labelY = clampVal(pCur.y + dy, pad.top + 8, pad.top + plotH - 8);

    g.textAlign = align;
    g.textBaseline = 'middle';
    g.fillText(v.ipa, labelX, labelY);

    plottedPoints[v.key] = {
      ref: pRef,
      cur: pCur,
      labelX,
      labelY,
      align,
    };
  }

  // Interactive central drag handle (all languages) + live synthesized vowel trajectory overlay for IPA
  const cxBase = pad.left + plotW * 0.5;
  const cyBase = pad.top + plotH * 0.5;
  if (isIpa && ipaTraj) {
    // Dynamic vowel trajectory strokes
    g.save();
    g.strokeStyle = 'rgba(217, 119, 6, 0.58)';
    g.lineWidth = 1.7;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    for (const stroke of ipaTraj.strokes) {
      g.beginPath();
      for (let i = 0; i < stroke.length; i++) {
        const sx = xOfF2(stroke[i].f2);
        const sy = yOfF1(stroke[i].f1);
        if (i === 0) g.moveTo(sx, sy);
        else g.lineTo(sx, sy);
      }
      g.stroke();
    }
    g.restore();

    // Vowel nucleus midpoint targets (amber dots + non-colliding IPA labels)
    const placedLabels = [];
    for (const tgt of ipaTraj.targets) {
      const tx = xOfF2(tgt.f2);
      const ty = yOfF1(tgt.f1);
      g.fillStyle = 'rgba(217, 119, 6, 0.18)';
      g.beginPath();
      g.arc(tx, ty, 7.5, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = '#D97706';
      g.strokeStyle = '#FFFFFF';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(tx, ty, 4.0, 0, Math.PI * 2);
      g.fill();
      g.stroke();

      if (tgt.label && placedLabels.length < 10) {
        const tooClose = placedLabels.some((p) => Math.hypot(p.x - tx, p.y - ty) < 18);
        if (!tooClose) {
          placedLabels.push({ x: tx, y: ty });
          const lx = clampVal(tx, pad.left + 8, pad.left + plotW - 8);
          const ly = clampVal(ty - 10, pad.top + 8, pad.top + plotH - 8);
          g.fillStyle = '#B45309';
          g.font = '700 10.5px "TGrid IPA Sans", "Inter", system-ui, sans-serif';
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText(tgt.label, lx, ly);
        }
      }
    }
  }

  // Map f2Scale in [0.72..1.35] -> left/right (higher F2 = more front = left)
  // Map f1Scale in [0.72..1.35] -> up/down (higher F1 = more open = down)
  const rawHx = cxBase - ((state.f2Scale - 1.0) / 0.35) * (plotW * 0.38);
  const rawHy = cyBase + ((state.f1Scale - 1.0) / 0.35) * (plotH * 0.38);
  const hx = clampVal(rawHx, pad.left + 12, pad.left + plotW - 12);
  const hy = clampVal(rawHy, pad.top + 12, pad.top + plotH - 12);

  // Anchor crosshair at center (1.0, 1.0)
  g.strokeStyle = 'rgba(87, 84, 77, 0.35)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(cxBase - 5, cyBase);
  g.lineTo(cxBase + 5, cyBase);
  g.moveTo(cxBase, cyBase - 5);
  g.lineTo(cxBase, cyBase + 5);
  g.stroke();

  if (hasShift) {
    g.strokeStyle = '#D97706';
    g.lineWidth = 1.4;
    g.setLineDash([3, 2]);
    g.beginPath();
    g.moveTo(cxBase, cyBase);
    g.lineTo(hx, hy);
    g.stroke();
    g.setLineDash([]);
  }

  // Handle ring
  g.fillStyle = 'rgba(217, 119, 6, 0.16)';
  g.beginPath();
  g.arc(hx, hy, 11, 0, Math.PI * 2);
  g.fill();

  g.fillStyle = '#D97706';
  g.strokeStyle = '#FFFFFF';
  g.lineWidth = 2;
  g.beginPath();
  g.arc(hx, hy, 6.2, 0, Math.PI * 2);
  g.fill();
  g.stroke();

  g.restore(); // end plot clip
  return {
    cssW,
    cssH,
    pad,
    plotW,
    plotH,
    cxBase,
    cyBase,
    bounds: { f1Min, f1Max, f2Left, f2Right },
    points: plottedPoints,
    ipaSummary: ipaTraj
      ? { count: ipaTraj.targets.length, avgF1: ipaTraj.avgF1, avgF2: ipaTraj.avgF2 }
      : null,
  };
  } finally {
    g.restore();
  }
}

// ---------------------------------------------------------------------------
// Waveform + Phoneme Shading + Events + F0 / F1-F3 + Host Measured Overlay Canvas
// ---------------------------------------------------------------------------

function computeNiceTimeTicks(viewStart, viewEnd, plotW) {
  const span = Math.max(1e-4, viewEnd - viewStart);
  const targetCount = Math.max(3, Math.min(8, Math.floor(plotW / 74)));
  const candidates = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20];
  let step = candidates[candidates.length - 1];
  for (const c of candidates) {
    if (span / c <= targetCount) {
      step = c;
      break;
    }
  }
  const decimals = step < 0.01 ? 3 : step < 1 ? 2 : 1;
  const firstIdx = Math.ceil(viewStart / step - 1e-9);
  const lastIdx = Math.floor(viewEnd / step + 1e-9);
  const ticks = [];
  for (let i = firstIdx; i <= lastIdx; i++) {
    const t = i * step;
    if (t >= viewStart - 1e-9 && t <= viewEnd + 1e-9) {
      ticks.push(Math.max(0, t));
    }
  }
  return { ticks, decimals, step };
}

function drawAcousticCanvas(canvas, synth, hostAnalysis, showHostAnalysis, viewRange = null) {
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const host = canvas.parentElement || canvas;
  const cssW = Math.max(320, Math.round(host.clientWidth || canvas.clientWidth || 480));
  const cssH = Math.max(300, Math.round(host.clientHeight || canvas.clientHeight || 330));
  const pxW = Math.round(cssW * dpr);
  const pxH = Math.round(cssH * dpr);
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const g = canvas.getContext('2d');
  if (!g) return null;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, pxW, pxH);
  g.save();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  try {
    g.fillStyle = '#FCFBF8';
    g.fillRect(0, 0, cssW, cssH);

    if (!synth || !synth.pcm || synth.pcm.length === 0) {
      g.fillStyle = '#767269';
      g.font = '12px "Noto Sans SC", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('正在合成声学轨迹…', cssW / 2, cssH / 2);
      return null;
    }

    const pad = { left: 42, right: 38, top: 20, bottom: 22 };
    const plotW = Math.max(80, cssW - pad.left - pad.right);
    const gapY = 22;
    const availH = Math.max(160, cssH - pad.top - pad.bottom - gapY);
    const waveTop = pad.top;
    const waveH = Math.round(clampVal(availH * 0.37, 94, 148));
    const trackTop = waveTop + waveH + gapY;
    const trackH = Math.max(80, cssH - trackTop - pad.bottom);
    const dur = Math.max(0.05, synth.duration || 0.5);

    const viewStart = clampVal(Number(viewRange?.start) || 0, 0, dur);
    const rawEnd = Number.isFinite(Number(viewRange?.end)) && Number(viewRange?.end) > 0 ? Number(viewRange.end) : dur;
    const viewEnd = clampVal(rawEnd, Math.min(dur, viewStart + 0.005), dur);
    const viewSpan = Math.max(1e-4, viewEnd - viewStart);

    const xOfT = (t) => pad.left + ((t - viewStart) / viewSpan) * plotW;

    // --- Top Region: Phoneme Background Bands + Waveform + Key Acoustic Events ---
    const phones = synth.groundTruth?.phones || [];
    const fills = {
      vowel: 'rgba(29, 78, 216, 0.065)',
      devoiced_vowel: 'rgba(100, 116, 139, 0.07)',
      aspiration: 'rgba(217, 119, 6, 0.09)',
      stop_release: 'rgba(217, 119, 6, 0.09)',
      coda_stop_release: 'rgba(217, 119, 6, 0.09)',
      voiced_stop: 'rgba(217, 119, 6, 0.065)',
      coda_voiced_stop: 'rgba(217, 119, 6, 0.065)',
      fricative: 'rgba(147, 51, 234, 0.08)',
      voiced_fricative: 'rgba(147, 51, 234, 0.065)',
      coda_fricative: 'rgba(147, 51, 234, 0.08)',
      coda_voiced_fricative: 'rgba(147, 51, 234, 0.065)',
      affricate_release: 'rgba(147, 51, 234, 0.08)',
      voiced_affricate: 'rgba(147, 51, 234, 0.065)',
      coda_nasal: 'rgba(21, 128, 61, 0.085)',
      moraic_nasal: 'rgba(21, 128, 61, 0.085)',
      coda_lateral: 'rgba(21, 128, 61, 0.075)',
      coda_approximant: 'rgba(21, 128, 61, 0.075)',
      sonorant_initial: 'rgba(21, 128, 61, 0.075)',
      tap: 'rgba(13, 148, 136, 0.09)',
      stop_closure: 'rgba(100, 116, 139, 0.08)',
    };

    g.save();
    g.beginPath();
    g.rect(pad.left, waveTop, plotW, waveH);
    g.clip();

    let shadeIdx = 0;
    let lastDivX = -100;
    g.font = '600 10px "TGrid IPA Sans", "Inter", system-ui, sans-serif';
    for (const ph of phones) {
      if (ph.xmax <= viewStart || ph.xmin >= viewEnd) continue;
      const rawX1 = xOfT(ph.xmin);
      const rawX2 = xOfT(ph.xmax);
      const rx1 = Math.max(pad.left, rawX1);
      const rx2 = Math.min(pad.left + plotW, rawX2);
      const w = rx2 - rx1;
      if (w < 0.5) continue;

      if (ph.role !== 'silence') {
        g.fillStyle = fills[ph.role] || (shadeIdx % 2 === 0 ? 'rgba(20,20,19,0.035)' : 'rgba(20,20,19,0.015)');
        g.fillRect(rx1, waveTop, w, waveH);
        shadeIdx++;
      }

      // Subtle vertical divider (thinned when dense so long utterances stay clean)
      if (rawX1 > pad.left + 1 && rawX1 < pad.left + plotW - 1 && rawX1 - lastDivX >= 4) {
        lastDivX = rawX1;
        g.strokeStyle = 'rgba(140, 136, 127, 0.25)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(Math.round(rawX1) + 0.5, waveTop);
        g.lineTo(Math.round(rawX1) + 0.5, waveTop + waveH);
        g.stroke();
      }

      // Phoneme label (only draw when cell is wide enough for the text)
      if (ph.text && w >= 14) {
        const textW = g.measureText(ph.text).width;
        if (w >= textW + 4) {
          g.fillStyle = '#44403C';
          g.textAlign = 'center';
          g.textBaseline = 'top';
          g.fillText(ph.text, rx1 + w * 0.5, waveTop + 3);
        }
      }
    }

    const waveMid = waveTop + waveH * 0.54;
    g.strokeStyle = 'rgba(140, 136, 127, 0.35)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(pad.left, Math.round(waveMid) + 0.5);
    g.lineTo(pad.left + plotW, Math.round(waveMid) + 0.5);
    g.stroke();

    // Waveform strictly within [viewStart, viewEnd]
    const pcm = synth.pcm;
    const totalN = pcm.length;
    const sr = synth.sampleRate || totalN / dur;
    const sStart = clampVal(Math.floor((viewStart / dur) * totalN), 0, Math.max(0, totalN - 1));
    const sEnd = clampVal(Math.ceil((viewEnd / dur) * totalN), Math.min(totalN, sStart + 1), totalN);
    const visN = Math.max(1, sEnd - sStart);
    const cols = Math.max(1, Math.floor(plotW));
    const ampH = waveH * 0.40;

    if (visN <= cols * 2.5) {
      // High-zoom polyline reveals individual glottal cycles & stop bursts crisply
      g.strokeStyle = '#1E3A8A';
      g.lineWidth = 1.25;
      g.lineJoin = 'round';
      g.beginPath();
      const firstI = Math.max(0, sStart - 1);
      const lastI = Math.min(totalN - 1, sEnd);
      for (let i = firstI; i <= lastI; i++) {
        const x = xOfT(i / sr);
        const y = waveMid - pcm[i] * ampH;
        if (i === firstI) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
    } else {
      // Per-pixel-column min/max envelope over visible slice
      g.fillStyle = '#1E3A8A';
      let prevTop = null;
      let prevBot = null;
      for (let c = 0; c < cols; c++) {
        const i0 = sStart + Math.floor((c / cols) * visN);
        const i1 = Math.max(i0 + 1, sStart + Math.floor(((c + 1) / cols) * visN));
        let mn = 1;
        let mx = -1;
        for (let i = i0; i < i1 && i < totalN; i++) {
          const v = pcm[i];
          if (v < mn) mn = v;
          if (v > mx) mx = v;
        }
        let yTop = waveMid - mx * ampH;
        let yBot = waveMid - mn * ampH;
        if (prevTop !== null && prevBot !== null) {
          if (yTop > prevBot) yTop = prevBot;
          if (yBot < prevTop) yBot = prevTop;
        }
        prevTop = waveMid - mx * ampH;
        prevBot = waveMid - mn * ampH;
        const h = Math.max(1, yBot - yTop);
        g.fillRect(pad.left + c, yTop, 1, h);
      }
    }

    // Key acoustic event vertical lines (clipped & density-thinned)
    const events = synth.groundTruth?.events || [];
    const visibleEvents = [];
    let lastEvtLineX = -100;
    for (const ev of events) {
      if (ev.kind !== '除阻' && ev.kind !== '浊音起振') continue;
      if (ev.t < viewStart || ev.t > viewEnd) continue;
      const ex = xOfT(ev.t);
      const isRelease = ev.kind === '除阻';
      visibleEvents.push({ ex, isRelease });
      if (ex - lastEvtLineX < 3) continue;
      lastEvtLineX = ex;
      g.save();
      g.strokeStyle = isRelease ? '#DC2626' : '#0D9488';
      g.lineWidth = 1.1;
      g.setLineDash(isRelease ? [3, 2] : [2, 2]);
      g.beginPath();
      g.moveTo(Math.round(ex) + 0.5, waveTop);
      g.lineTo(Math.round(ex) + 0.5, waveTop + waveH);
      g.stroke();
      g.restore();
    }

    g.restore(); // end wave region clip

    // Event top labels (outside waveTop, thinned so labels never collide)
    let lastEvtLabelX = -100;
    for (const ev of visibleEvents) {
      if (ev.ex < pad.left + 10 || ev.ex > pad.left + plotW - 10) continue;
      if (ev.ex - lastEvtLabelX < 28) continue;
      lastEvtLabelX = ev.ex;
      g.fillStyle = ev.isRelease ? '#B91C1C' : '#0F766E';
      g.font = '600 9.5px "Noto Sans SC", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'bottom';
      g.fillText(ev.isRelease ? '除阻' : '起振', ev.ex, waveTop - 3);
    }

    // Wave frame
    g.strokeStyle = '#D3CFC5';
    g.lineWidth = 1;
    g.strokeRect(pad.left + 0.5, waveTop + 0.5, plotW - 1, waveH - 1);

    // Top section left label
    g.fillStyle = '#57544D';
    g.font = '600 10px "Noto Sans SC", system-ui, sans-serif';
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    g.fillText('波形', pad.left - 6, waveMid);

    // --- Bottom Region: Theoretical F1-F3 + F0 + Optional Host Measured Overlay ---
    g.fillStyle = '#FFFFFF';
    g.fillRect(pad.left, trackTop, plotW, trackH);
    g.strokeStyle = '#D3CFC5';
    g.lineWidth = 1;
    g.strokeRect(pad.left + 0.5, trackTop + 0.5, plotW - 1, trackH - 1);

    const fMaxFormant = 4200;
    let peakF0 = 0;
    let floorF0 = Infinity;
    if (Array.isArray(synth.curves?.f0)) {
      for (let i = 0; i < synth.curves.f0.length; i++) {
        const v = synth.curves.f0[i];
        if (Number.isFinite(v) && v > 0) {
          if (v > peakF0) peakF0 = v;
          if (v < floorF0) floorF0 = v;
        }
      }
    }
    if (showHostAnalysis && hostAnalysis && Array.isArray(hostAnalysis.pitchTrack)) {
      for (let i = 0; i < hostAnalysis.pitchTrack.length; i++) {
        const pt = hostAnalysis.pitchTrack[i];
        const v = pt?.f0 ?? pt?.hz ?? 0;
        if (Number.isFinite(v) && v > 0) {
          if (v > peakF0) peakF0 = v;
          if (v < floorF0) floorF0 = v;
        }
      }
    }
    const isMalePlot = resolveVoiceProfile(synth.meta?.voice || synth.plan?.voice).gender === 'male';
    const baseFMinF0 = isMalePlot ? 60 : 100;
    const baseFMaxF0 = isMalePlot ? 280 : 420;
    const fMinF0 = floorF0 < baseFMinF0 ? Math.max(40, Math.floor((floorF0 * 0.9) / 10) * 10) : baseFMinF0;
    const fMaxF0 = peakF0 > baseFMaxF0 - 15 ? Math.ceil((peakF0 * 1.12) / 20) * 20 : baseFMaxF0;
    const yOfFormant = (hz) => trackTop + trackH - clampVal(hz / fMaxFormant, 0, 1) * trackH;
    const yOfF0 = (hz) => trackTop + trackH - clampVal((hz - fMinF0) / (fMaxF0 - fMinF0), 0, 1) * trackH;

    // Horizontal grid for formant frequency (left axis) & F0 ticks (right axis)
    g.strokeStyle = '#ECE9E1';
    g.lineWidth = 1;
    for (const hz of [1000, 2000, 3000, 4000]) {
      const y = Math.round(yOfFormant(hz)) + 0.5;
      g.beginPath();
      g.moveTo(pad.left, y);
      g.lineTo(pad.left + plotW, y);
      g.stroke();

      g.fillStyle = '#767269';
      g.font = '9.5px "JetBrains Mono", Consolas, monospace';
      g.textAlign = 'right';
      g.textBaseline = 'middle';
      g.fillText(`${hz / 1000}k`, pad.left - 5, y);
    }

    // Right axis F0 scale ticks
    const f0Mid = Math.round((fMinF0 + fMaxF0) * 0.5);
    for (const hz of [fMinF0, f0Mid, fMaxF0]) {
      const y = yOfF0(hz);
      g.fillStyle = '#1D4ED8';
      g.font = '9.5px "JetBrains Mono", Consolas, monospace';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText(`${hz}`, pad.left + plotW + 5, clampVal(y, trackTop + 6, trackTop + trackH - 6));
    }

    // Axis headers
    g.fillStyle = '#57544D';
    g.font = '600 9.5px "Noto Sans SC", system-ui, sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'bottom';
    g.fillText('共振峰 (Hz)', pad.left, trackTop - 4);
    g.fillStyle = '#1D4ED8';
    g.textAlign = 'right';
    g.fillText('基频 F0 (Hz)', pad.left + plotW, trackTop - 4);

    // Clip all theoretical & measured curves strictly inside track plot box
    g.save();
    g.beginPath();
    g.rect(pad.left + 1, trackTop + 1, plotW - 2, trackH - 2);
    g.clip();

    const curves = synth.curves;
    if (curves && Array.isArray(curves.times) && curves.times.length > 1) {
      const times = curves.times;
      const nPts = times.length;
      // Locate index slice spanning [viewStart, viewEnd] plus 1 neighbor on each side
      let lo = 0;
      let hi = nPts - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] < viewStart) lo = mid + 1;
        else hi = mid;
      }
      const iStart = Math.max(0, lo - 1);

      let lo2 = iStart;
      let hi2 = nPts - 1;
      while (lo2 < hi2) {
        const mid = (lo2 + hi2) >> 1;
        if (times[mid] <= viewEnd) lo2 = mid + 1;
        else hi2 = mid;
      }
      const iEnd = Math.min(nPts - 1, lo2);

      const drawCurve = (vals, color, lineWidth, yMapper, voicedOnly = true) => {
        g.save();
        g.strokeStyle = color;
        g.lineWidth = lineWidth;
        g.lineJoin = 'round';
        g.lineCap = 'round';
        g.beginPath();
        let started = false;
        for (let i = iStart; i <= iEnd; i++) {
          const isVoiced = curves.f0[i] > 10;
          const v = vals[i];
          if ((voicedOnly && !isVoiced) || !Number.isFinite(v) || v <= 0) {
            started = false;
            continue;
          }
          const x = xOfT(times[i]);
          const y = yMapper(v);
          if (!started) {
            g.moveTo(x, y);
            started = true;
          } else {
            g.lineTo(x, y);
          }
        }
        g.stroke();
        g.restore();
      };

      // Theoretical F1, F2, F3
      drawCurve(curves.f1, '#DC2626', 1.8, yOfFormant, true);
      drawCurve(curves.f2, '#D97706', 1.8, yOfFormant, true);
      drawCurve(curves.f3, '#059669', 1.5, yOfFormant, true);

      // Theoretical F0
      drawCurve(curves.f0, '#1D4ED8', 2.0, yOfF0, true);
    }

    // Optional T·Grid host measured overlay
    if (showHostAnalysis && hostAnalysis) {
      const offset = Number(hostAnalysis.offset) || 0;
      const fColors = ['#991B1B', '#92400E', '#065F46'];
      const fTrack = Array.isArray(hostAnalysis.formantTrack) ? hostAnalysis.formantTrack : [];
      for (const frame of fTrack) {
        const t = frame.t - offset;
        if (t < viewStart || t > viewEnd) continue;
        const x = xOfT(t);
        const freqs = Array.isArray(frame.freqs) ? frame.freqs : [];
        for (let fi = 0; fi < Math.min(3, freqs.length); fi++) {
          const hz = freqs[fi];
          if (!Number.isFinite(hz) || hz <= 50 || hz > fMaxFormant) continue;
          const y = yOfFormant(hz);
          g.fillStyle = fColors[fi];
          g.beginPath();
          g.arc(x, y, 2.0, 0, Math.PI * 2);
          g.fill();
        }
      }

      const pTrack = Array.isArray(hostAnalysis.pitchTrack) ? hostAnalysis.pitchTrack : [];
      if (pTrack.length > 0) {
        g.save();
        g.strokeStyle = '#0F172A';
        g.lineWidth = 1.6;
        g.setLineDash([4, 3]);
        g.beginPath();
        let started = false;
        let prevPt = null;
        for (let i = 0; i < pTrack.length; i++) {
          const pt = pTrack[i];
          const t = pt.t - offset;
          if (pt.f0 == null || !Number.isFinite(pt.f0) || pt.f0 <= 20) {
            started = false;
            prevPt = null;
            continue;
          }
          if (t < viewStart) {
            prevPt = { t, f0: pt.f0 };
            continue;
          }
          if (t > viewEnd) {
            if (started) {
              g.lineTo(xOfT(t), yOfF0(pt.f0));
            }
            break;
          }
          if (!started && prevPt) {
            g.moveTo(xOfT(prevPt.t), yOfF0(prevPt.f0));
            started = true;
            prevPt = null;
          }
          const x = xOfT(t);
          const y = yOfF0(pt.f0);
          if (!started) {
            g.moveTo(x, y);
            started = true;
          } else {
            g.lineTo(x, y);
          }
        }
        g.stroke();
        g.restore();
      }
    }

    g.restore(); // end track plot clip

    // Dynamic nice time axis ticks & labels
    const { ticks, decimals } = computeNiceTimeTicks(viewStart, viewEnd, plotW);
    g.strokeStyle = '#B8B3A8';
    g.lineWidth = 1;
    g.fillStyle = '#767269';
    g.font = '9.5px "JetBrains Mono", Consolas, monospace';
    g.textBaseline = 'top';
    let lastTickLabelX = -100;
    for (let i = 0; i < ticks.length; i++) {
      const t = ticks[i];
      const x = xOfT(t);
      if (x < pad.left - 1 || x > pad.left + plotW + 1) continue;
      const tickX = Math.round(x) + 0.5;
      g.beginPath();
      g.moveTo(tickX, trackTop + trackH);
      g.lineTo(tickX, trackTop + trackH + 3.5);
      g.stroke();

      if (x - lastTickLabelX < 38) continue;
      lastTickLabelX = x;
      if (x <= pad.left + 16) g.textAlign = 'left';
      else if (x >= pad.left + plotW - 16) g.textAlign = 'right';
      else g.textAlign = 'center';
      g.fillText(`${t.toFixed(decimals)}s`, x, trackTop + trackH + 5);
    }

    return { cssW, cssH, pad, plotW, waveTop, waveH, trackTop, trackH, viewStart, viewEnd, duration: dur };
  } finally {
    g.restore();
  }
}

// ---------------------------------------------------------------------------
// Public Modal Opener
// ---------------------------------------------------------------------------

/**
 * Open the 3-column Interactive Acoustic Lab modal.
 *
 * @param {object} ctx - T·Grid PluginContext
 * @param {object} [initialState]
 * @param {{ onPendingWrite?: (info: object | null) => void, onClosed?: () => void }} [callbacks]
 * @returns {{ dispose: () => void }}
 */
export function openAcousticLabModal(ctx, initialState = {}, callbacks = {}) {
  installHanziResolver();
  const state = createDefaultLabState(initialState);
  let mountGeneration = 0;
  let explicitlyDisposed = false;
  let closedNotified = false;

  function notifyClosedOnce() {
    if (closedNotified) return;
    closedNotified = true;
    if (typeof callbacks.onClosed === 'function') {
      callbacks.onClosed();
    }
  }

  const modalHandle = ctx.ui.openModal({
    title: '声学发音实验室',
    subtitle: '旋钮调参 · 元音舌位空间 · 声学原理对照',
    width: 1180,
    maxHeight: 700,
    mount(rootEl) {
      const myGen = ++mountGeneration;
      let currentSynth = null;
      let hostAnalysis = null;
      let synthReqSeq = 0;
      let debounceTimer = null;
      let initRafId = null;
      let initTimerId = null;
      let resizeObserver = null;
      let abToken = 0;
      let abActiveToken = 0;
      let abDelayTimer = null;
      let abDelayResolve = null;

      function cancelAbCompare() {
        abToken++;
        abActiveToken = 0;
        if (abDelayTimer !== null) {
          clearTimeout(abDelayTimer);
          abDelayTimer = null;
        }
        if (abDelayResolve) {
          const r = abDelayResolve;
          abDelayResolve = null;
          r();
        }
      }
      let mountDisposed = false;

      const initMeta = LANG_META[state.lang] || LANG_META.zh;
      const initPlaceholder =
        state.lang === 'ipa' && state.ipaFormat === 'xsampa' && initMeta.xsampaPlaceholder
          ? initMeta.xsampaPlaceholder
          : initMeta.placeholder;
      rootEl.innerHTML = `
        <div class="psl-lab-shell">
          <!-- 左栏：语音输入与声学原理对照实验 -->
          <div class="psl-lab-col-left">
            <div class="psl-card psl-lab-input-card">
              <div class="psl-card-head">
                <span class="psl-card-title">${renderIcon('wave', 14)} 发音内容与声道</span>
                <div class="psl-seg is-xs psl-lab-lang-seg" id="psl-lab-lang-seg" role="group" aria-label="语言选择">
                  ${LANG_LIST.map(
                    (l) => `
                      <button type="button" class="psl-seg-btn ${state.lang === l ? 'is-active' : ''}" data-lang="${l}">
                        <span class="psl-seg-btn-text">${escapeHtml(LANG_META[l].label)}</span>
                      </button>`
                  ).join('')}
                </div>
              </div>
              <div class="psl-field">
                <div class="psl-input-wrap">
                  <input
                    id="psl-lab-pinyin"
                    class="psl-input has-clear ${state.lang === 'ipa' ? 'is-ipa' : ''}"
                    type="text"
                    value="${escapeHtml(state.rawInput)}"
                    placeholder="${escapeHtml(initPlaceholder)}"
                    aria-label="${escapeHtml(initMeta.ariaLabel)}"
                  />
                  <button
                    type="button"
                    class="psl-input-clear"
                    id="psl-lab-clear"
                    title="清空输入"
                    aria-label="清空输入"
                    ${state.rawInput ? '' : 'hidden'}
                  >${renderIcon('close', 11)}</button>
                </div>
                <div id="psl-lab-reading-preview" class="psl-hanzi-strip" hidden></div>
                <div id="psl-lab-ipa-bar" class="psl-ipa-bar is-lab" ${state.lang === 'ipa' ? '' : 'hidden'}>
                  <div class="psl-ipa-bar-head">
                    <span class="psl-ipa-bar-label">快插符号</span>
                    <div class="psl-seg is-xs psl-ipa-fmt-seg" id="psl-lab-ipa-fmt" role="group" aria-label="音标格式">
                      <button type="button" class="psl-seg-btn ${state.ipaFormat !== 'xsampa' ? 'is-active' : ''}" data-ipa-format="auto" title="国际音标 Unicode（自动识别）">
                        <span class="psl-seg-btn-text">IPA</span>
                      </button>
                      <button type="button" class="psl-seg-btn ${state.ipaFormat === 'xsampa' ? 'is-active' : ''}" data-ipa-format="xsampa" title="X-SAMPA ASCII 转写格式">
                        <span class="psl-seg-btn-text">X-SAMPA</span>
                      </button>
                    </div>
                  </div>
                  <div class="psl-ipa-keys" id="psl-lab-ipa-keys"></div>
                </div>
              </div>
              <div
                id="psl-lab-voice-seg"
                role="group"
                aria-label="人声音色"
                style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;"
              >
                ${SUPPORTED_VOICES.map((v) => {
                  const vp = VOICE_PROFILES[v] || resolveVoiceProfile(v);
                  const shortVoiceLabels = {
                    female: '标准女声',
                    female_warm: '女中音',
                    female_bright: '女高音',
                    male: '标准男声',
                    male_bright: '男高音',
                    male_deep: '男低音',
                  };
                  const btnLabel = shortVoiceLabels[v] || vp.labelZh;
                  const active = state.voice === v;
                  return `<button
                    type="button"
                    class="psl-btn psl-btn-sm psl-btn-block ${active ? 'is-active' : ''}"
                    style="padding:0 4px;gap:3px;height:24px;font-size:11px;"
                    data-voice="${escapeHtml(v)}"
                    aria-pressed="${active ? 'true' : 'false'}"
                    title="${escapeHtml(`${vp.labelZh} (${vp.labelEn})`)}"
                  >${renderIcon(vp.gender === 'male' ? 'male' : 'female', 11)}<span class="psl-btn-text">${escapeHtml(btnLabel)}</span></button>`;
                }).join('')}
              </div>
              <label
                class="psl-switch-row is-slim tg-switch ${state.jaDevoicing ? 'is-on' : ''}"
                id="psl-lab-devoicing-row"
                ${state.lang === 'ja' ? '' : 'hidden'}
              >
                <span class="psl-switch-info tg-switch-label">
                  <span class="psl-switch-title">高元音清化（i̥ / ɯ̥）</span>
                </span>
                <span class="tg-switch-ctrl">
                  <input type="checkbox" role="switch" class="tg-switch-in" id="psl-lab-devoicing" ${state.jaDevoicing ? 'checked' : ''} />
                  <span class="tg-switch-track" aria-hidden="true">
                    <span class="tg-switch-mark-i"></span>
                    <span class="tg-switch-mark-o"></span>
                    <span class="tg-switch-thumb"></span>
                  </span>
                </span>
              </label>
            </div>

            <div class="psl-card psl-lab-principles-card">
              <div class="psl-card-head psl-pcard-head">
                <span class="psl-card-title">${renderIcon('hint', 14)} 声学原理对照实验</span>
                <div class="psl-pcard-actions">
                  <span class="psl-pcard-status" id="psl-lab-principles-status" aria-live="polite">${PRINCIPLE_ITEMS.length}/${PRINCIPLE_ITEMS.length} 开启</span>
                  <button type="button" class="psl-btn psl-btn-sm psl-btn-ghost psl-pcard-reset" id="psl-lab-reset" title="恢复全部旋钮、元音舌位与 6 项原理开关为默认标准">
                    ${renderIcon('reset', 12)}<span class="psl-btn-text">全部复原</span>
                  </button>
                </div>
              </div>
              <div class="psl-pgrid" id="psl-lab-principles" role="group" aria-label="声学原理对照实验">
                ${PRINCIPLE_ITEMS.map((item, idx) => {
                  const isOn = Boolean(state.principles[item.key]);
                  const chIdx = String(idx + 1).padStart(2, '0');
                  return `
                    <button
                      type="button"
                      class="psl-ptile ${isOn ? 'is-on' : 'is-bypass'}"
                      role="switch"
                      aria-checked="${isOn ? 'true' : 'false'}"
                      data-principle="${item.key}"
                      title="${escapeHtml(item.title)}：${escapeHtml(item.desc)}"
                    >
                      <span class="psl-ptile-top">
                        <span class="psl-ptile-visual">
                          <span class="psl-ptile-idx">${chIdx}</span>
                          <span class="psl-ptile-glyph" data-principle-glyph>${renderPrincipleGlyph(item.key, isOn)}</span>
                        </span>
                        <span class="psl-ptile-state" data-principle-state>
                          <span class="psl-ptile-led" aria-hidden="true"></span>
                          <span class="psl-ptile-badge-text">${isOn ? 'ON' : '旁路'}</span>
                        </span>
                      </span>
                      <span class="psl-ptile-body">
                        <span class="psl-ptile-title">${escapeHtml(item.title)}</span>
                        <span class="psl-ptile-desc">${escapeHtml(item.desc)}</span>
                      </span>
                    </button>`;
                }).join('')}
              </div>
            </div>
          </div>

          <!-- 中栏：精密旋钮仪表盘 + 交互式 2D 元音四边形 -->
          <div class="psl-lab-col-mid">
            <div class="psl-card">
              <div class="psl-card-head">
                <span class="psl-card-title">${renderIcon('sliders', 14)} 声源与声道旋钮</span>
                <span class="psl-hint">拖拽调节 · 双击复位</span>
              </div>
              <div class="psl-knob-grid" id="psl-lab-knobs"></div>
            </div>

            <div class="psl-vowel-box">
              <div class="psl-card-head">
                <span class="psl-card-title" id="psl-lab-vowel-title">${renderIcon('jump', 14)} ${state.lang === 'ipa' ? '元音舌位空间（实时轨迹）' : '元音舌位空间（拖拽调节）'}</span>
                <span class="psl-hint" id="psl-lab-vowel-hint">双击复位</span>
              </div>
              <div class="psl-vowel-stage" id="psl-lab-vowel-stage">
                <canvas id="psl-lab-vowel-canvas" width="326" height="220"></canvas>
              </div>
              <div class="psl-vowel-readout">
                <span id="psl-lab-vowel-val">F1 ×1.00 · F2 ×1.00</span>
                <span class="psl-hint" id="psl-lab-vowel-tag">${escapeHtml(initMeta.vowelTag)}</span>
              </div>
            </div>
          </div>

          <!-- 右栏：波形与共振峰轨迹画布 + 4 格读数 + 试听/对比/导入操作条 -->
          <div class="psl-lab-col-right">
            <div class="psl-plot-box">
              <div class="psl-canvas-head">
                <span class="psl-card-title">${renderIcon('lab', 14)} 波形与声学轨迹</span>
                <label class="tg-switch is-compact psl-host-switch">
                  <span class="tg-switch-label psl-hint" style="color:var(--psl-ink-muted);font-weight:500;">叠加 T·Grid 实测轨迹</span>
                  <span class="tg-switch-ctrl">
                    <input type="checkbox" role="switch" class="tg-switch-in" id="psl-lab-host-toggle" ${state.showHostAnalysis ? 'checked' : ''} />
                    <span class="tg-switch-track" aria-hidden="true">
                      <span class="tg-switch-mark-i"></span>
                      <span class="tg-switch-mark-o"></span>
                      <span class="tg-switch-thumb"></span>
                    </span>
                  </span>
                </label>
              </div>
              <div class="psl-canvas-legend">
                <span class="psl-legend-item"><span class="psl-legend-line" style="background:#1D4ED8"></span>基频 F0</span>
                <span class="psl-legend-item"><span class="psl-legend-line" style="background:#DC2626"></span>F1</span>
                <span class="psl-legend-item"><span class="psl-legend-line" style="background:#D97706"></span>F2</span>
                <span class="psl-legend-item"><span class="psl-legend-line" style="background:#059669"></span>F3</span>
                <span class="psl-legend-item" id="psl-lab-host-legend" style="display:${state.showHostAnalysis ? 'inline-flex' : 'none'};">
                  <span class="psl-legend-line is-dashed" style="color:#0F172A"></span>T·Grid 实测
                </span>
              </div>
              <div class="psl-canvas-stage">
                <div class="psl-plot-canvas-box" id="psl-lab-plot-wrap">
                  <canvas id="psl-lab-plot-canvas" width="480" height="330" title="滚轮缩放时间轴 · 放大后拖拽平移 · 双击显示全部"></canvas>
                </div>
                <div class="psl-plot-nav" id="psl-lab-plot-nav">
                  <div class="psl-plot-nav-track" id="psl-lab-plot-track" title="点击或拖拽滑块平移时间轴">
                    <div class="psl-plot-nav-thumb" id="psl-lab-plot-thumb"></div>
                  </div>
                  <span class="psl-plot-nav-meta" id="psl-lab-plot-meta">滚轮缩放 · 拖拽平移 · 双击复原</span>
                </div>
              </div>
              <div class="psl-readout-grid">
                <div class="psl-readout-cell">
                  <span class="psl-readout-val" id="psl-ro-dur">--</span>
                  <span class="psl-readout-label">总时长</span>
                </div>
                <div class="psl-readout-cell">
                  <span class="psl-readout-val" id="psl-ro-f0">--</span>
                  <span class="psl-readout-label">平均音高</span>
                </div>
                <div class="psl-readout-cell">
                  <span class="psl-readout-val" id="psl-ro-vot">标准</span>
                  <span class="psl-readout-label">送气微调</span>
                </div>
                <div class="psl-readout-cell">
                  <span class="psl-readout-val" id="psl-ro-mode">标准全开</span>
                  <span class="psl-readout-label">音色模式</span>
                </div>
              </div>
              <div class="psl-ab-bar">
                <div class="psl-ab-group">
                  <button type="button" class="psl-btn psl-btn-primary" id="psl-lab-play">
                    ${renderIcon('play', 13)}<span id="psl-lab-play-text" class="psl-btn-text">试听当前</span>
                  </button>
                  <button type="button" class="psl-btn psl-btn-soft" id="psl-lab-ab">
                    ${renderIcon('compare', 13)}<span id="psl-lab-ab-text" class="psl-btn-text">与标准音色对比</span>
                  </button>
                </div>
                <button type="button" class="psl-btn" id="psl-lab-import">
                  ${renderIcon('toCanvas', 13)}<span class="psl-btn-text">生成到画布看语谱图</span>
                </button>
              </div>
              <div class="psl-hint" id="psl-lab-status">上下拖拽任意旋钮或元音舌位点即可实时刷新声学轨迹，点击试听立即听辨变化。</div>
            </div>
          </div>
        </div>
      `;

      const langSeg = rootEl.querySelector('#psl-lab-lang-seg');
      const pinyinInput = rootEl.querySelector('#psl-lab-pinyin');
      const clearInputBtn = rootEl.querySelector('#psl-lab-clear');
      const readingPreviewEl = rootEl.querySelector('#psl-lab-reading-preview');
      const ipaBarEl = rootEl.querySelector('#psl-lab-ipa-bar');
      const ipaFmtSeg = rootEl.querySelector('#psl-lab-ipa-fmt');
      const ipaKeysWrap = rootEl.querySelector('#psl-lab-ipa-keys');
      const voiceSeg = rootEl.querySelector('#psl-lab-voice-seg');
      const devoicingRow = rootEl.querySelector('#psl-lab-devoicing-row');
      const devoicingToggle = rootEl.querySelector('#psl-lab-devoicing');
      const principlesWrap = rootEl.querySelector('#psl-lab-principles');
      const principlesStatusEl = rootEl.querySelector('#psl-lab-principles-status');
      const resetBtn = rootEl.querySelector('#psl-lab-reset');
      const knobsWrap = rootEl.querySelector('#psl-lab-knobs');
      const vowelTitleEl = rootEl.querySelector('#psl-lab-vowel-title');
      const vowelHintEl = rootEl.querySelector('#psl-lab-vowel-hint');
      const vowelStage = rootEl.querySelector('#psl-lab-vowel-stage');
      const vowelCanvas = rootEl.querySelector('#psl-lab-vowel-canvas');
      const vowelValEl = rootEl.querySelector('#psl-lab-vowel-val');
      const vowelTagEl = rootEl.querySelector('#psl-lab-vowel-tag');
      const plotWrap = rootEl.querySelector('#psl-lab-plot-wrap');
      const plotCanvas = rootEl.querySelector('#psl-lab-plot-canvas');
      const plotNavTrack = rootEl.querySelector('#psl-lab-plot-track');
      const plotNavThumb = rootEl.querySelector('#psl-lab-plot-thumb');
      const plotNavMeta = rootEl.querySelector('#psl-lab-plot-meta');
      const hostToggle = rootEl.querySelector('#psl-lab-host-toggle');
      const hostLegend = rootEl.querySelector('#psl-lab-host-legend');
      const playBtn = rootEl.querySelector('#psl-lab-play');
      const playText = rootEl.querySelector('#psl-lab-play-text');
      const abBtn = rootEl.querySelector('#psl-lab-ab');
      const abText = rootEl.querySelector('#psl-lab-ab-text');
      const importBtn = rootEl.querySelector('#psl-lab-import');
      const statusEl = rootEl.querySelector('#psl-lab-status');
      const roDur = rootEl.querySelector('#psl-ro-dur');
      const roF0 = rootEl.querySelector('#psl-ro-f0');
      const roVot = rootEl.querySelector('#psl-ro-vot');
      const roMode = rootEl.querySelector('#psl-ro-mode');

      let vowelLayout = null;
      const knobEls = new Map();
      const plotView = {
        start: 0,
        end: 0,
        duration: 0,
        utteranceKey: '',
        layout: null,
      };

      function getUtteranceKey() {
        return `${state.lang}\0${state.ipaFormat}\0${String(state.rawInput || '').trim()}`;
      }

      function getMinPlotSpan(dur) {
        const safeDur = Math.max(0.05, Number(dur) || 0.5);
        return Math.min(safeDur, 0.05);
      }

      function clampPlotRange(rawStart, rawEnd, dur) {
        const safeDur = Math.max(0.05, Number(dur) || 0.5);
        const minSpan = getMinPlotSpan(safeDur);
        const rawSpan = Number.isFinite(rawEnd - rawStart) ? rawEnd - rawStart : safeDur;
        const span = clampVal(rawSpan, minSpan, safeDur);
        let s = Number.isFinite(rawStart) ? rawStart : 0;
        s = clampVal(s, 0, Math.max(0, safeDur - span));
        let e = s + span;
        if (e > safeDur) {
          e = safeDur;
          s = Math.max(0, e - span);
        }
        if (safeDur - (e - s) < 1e-4) {
          return { start: 0, end: safeDur };
        }
        return { start: s, end: e };
      }

      function isPlotZoomed() {
        return plotView.duration > 0 && plotView.end - plotView.start < plotView.duration - 1e-4;
      }

      function syncPlotZoomUi() {
        const dur = plotView.duration;
        if (!dur || dur <= 0) {
          if (plotNavThumb) {
            plotNavThumb.style.left = '0%';
            plotNavThumb.style.width = '100%';
            plotNavThumb.classList.remove('is-zoomed');
          }
          if (plotNavMeta) {
            plotNavMeta.textContent = '滚轮缩放 · 拖拽平移 · 双击复原';
            plotNavMeta.classList.remove('is-resettable');
            plotNavMeta.removeAttribute('title');
          }
          plotCanvas?.classList.remove('is-pannable');
          return;
        }
        const span = Math.max(1e-4, plotView.end - plotView.start);
        const zoomed = isPlotZoomed();

        if (plotNavThumb) {
          const leftPct = clampVal((plotView.start / dur) * 100, 0, 100);
          const widthPct = clampVal((span / dur) * 100, 3, 100 - leftPct);
          plotNavThumb.style.left = `${leftPct.toFixed(3)}%`;
          plotNavThumb.style.width = `${widthPct.toFixed(3)}%`;
          plotNavThumb.classList.toggle('is-zoomed', zoomed);
        }
        if (plotNavMeta) {
          if (zoomed) {
            const dec = span < 0.2 ? 3 : 2;
            plotNavMeta.textContent = `${plotView.start.toFixed(dec)}–${plotView.end.toFixed(dec)}s / ${dur.toFixed(2)}s`;
            plotNavMeta.classList.add('is-resettable');
            plotNavMeta.title = '点击显示全部时间轴';
          } else {
            plotNavMeta.textContent = '滚轮缩放 · 拖拽平移 · 双击复原';
            plotNavMeta.classList.remove('is-resettable');
            plotNavMeta.removeAttribute('title');
          }
        }
        plotCanvas?.classList.toggle('is-pannable', zoomed);
      }

      function redrawPlotCanvas() {
        const showHost = Boolean(state.showHostAnalysis && hostAnalysis);
        plotView.layout = drawAcousticCanvas(
          plotCanvas,
          currentSynth,
          showHost ? hostAnalysis : null,
          showHost,
          plotView.duration > 0 ? { start: plotView.start, end: plotView.end } : null
        );
      }

      function syncPlotViewForSynth(result) {
        const dur = Math.max(0.05, Number(result?.duration) || 0.5);
        const key = getUtteranceKey();
        const prevDur = plotView.duration;
        const wasFull = prevDur <= 0 || plotView.end - plotView.start >= prevDur - 1e-4;
        if (plotView.utteranceKey !== key || wasFull) {
          plotView.utteranceKey = key;
          plotView.duration = dur;
          plotView.start = 0;
          plotView.end = dur;
        } else {
          const clamped = clampPlotRange(plotView.start, plotView.end, dur);
          plotView.duration = dur;
          plotView.start = clamped.start;
          plotView.end = clamped.end;
        }
        syncPlotZoomUi();
      }

      function setPlotRange(rawStart, rawEnd) {
        if (!currentSynth || plotView.duration <= 0) return;
        const clamped = clampPlotRange(rawStart, rawEnd, plotView.duration);
        if (Math.abs(clamped.start - plotView.start) < 1e-6 && Math.abs(clamped.end - plotView.end) < 1e-6) {
          return;
        }
        plotView.start = clamped.start;
        plotView.end = clamped.end;
        syncPlotZoomUi();
        redrawPlotCanvas();
      }

      function resetPlotZoom() {
        if (!currentSynth || plotView.duration <= 0) return;
        setPlotRange(0, plotView.duration);
      }

      function zoomPlotByFactor(factor, anchorFrac = 0.5) {
        if (!currentSynth || plotView.duration <= 0) return;
        const dur = plotView.duration;
        const curSpan = Math.max(1e-4, plotView.end - plotView.start);
        const f = clampVal(anchorFrac, 0, 1);
        const tAnchor = plotView.start + f * curSpan;
        const nextSpan = clampVal(curSpan * factor, getMinPlotSpan(dur), dur);
        const nextStart = tAnchor - f * nextSpan;
        setPlotRange(nextStart, nextStart + nextSpan);
      }

      function saveCurrentDraftToLang() {
        const l = normalizeLang(state.lang);
        state.draftsByLang[l] = {
          rawInput: String(state.rawInput ?? ''),
          pinyin: String(state.pinyin ?? ''),
          text: String(state.text ?? ''),
          selectedPresetId: String(state.selectedPresetId ?? ''),
          polyphoneOverrides:
            l === 'zh' && state.polyphoneOverrides && typeof state.polyphoneOverrides === 'object'
              ? { ...state.polyphoneOverrides }
              : {},
        };
      }

      function restoreDraftFromLang(lang) {
        const l = normalizeLang(lang);
        const draft = state.draftsByLang[l] || createDefaultDraftForLang(l);
        state.rawInput = String(draft.rawInput ?? '');
        state.pinyin = String(draft.pinyin ?? draft.rawInput ?? '');
        state.text = String(draft.text ?? '');
        state.selectedPresetId = String(draft.selectedPresetId ?? '');
        state.polyphoneOverrides =
          l === 'zh' && draft.polyphoneOverrides && typeof draft.polyphoneOverrides === 'object'
            ? { ...draft.polyphoneOverrides }
            : {};
      }

      function notifyStateSync() {
        if (mountDisposed || typeof callbacks.onStateSync !== 'function') return;
        const draftsCopy = {};
        for (const l of ALL_LANGUAGES) {
          const d = state.draftsByLang[l] || createDefaultDraftForLang(l);
          draftsCopy[l] = {
            rawInput: d.rawInput,
            pinyin: d.pinyin,
            text: d.text,
            selectedPresetId: d.selectedPresetId,
            polyphoneOverrides: { ...(d.polyphoneOverrides || {}) },
          };
        }
        callbacks.onStateSync({
          lang: state.lang,
          voice: state.voice,
          toneSandhi: state.toneSandhi,
          jaDevoicing: state.jaDevoicing,
          ipaFormat: state.ipaFormat,
          rawInput: state.rawInput,
          pinyin: state.pinyin,
          text: state.text,
          selectedPresetId: state.selectedPresetId,
          polyphoneOverrides: { ...(state.polyphoneOverrides || {}) },
          draftsByLang: draftsCopy,
          f0Scale: state.f0Scale,
          f0Span: state.f0Span,
          rdBias: state.rdBias,
          vtScale: state.vtScale,
          speed: state.speed,
          votBiasMs: state.votBiasMs,
          nasalBias: state.nasalBias,
          f1Scale: state.f1Scale,
          f2Scale: state.f2Scale,
          principles: { ...state.principles },
        });
      }

      function buildLabInputPayload() {
        const meta = LANG_META[state.lang] || LANG_META.zh;
        const raw = state.pinyin.trim() || meta.defaultPinyin;
        if (state.lang === 'ipa') {
          return state.ipaFormat === 'xsampa'
            ? { xsampa: raw, pinyin: raw, text: state.text }
            : { ipa: raw, pinyin: raw, text: state.text };
        }
        return { pinyin: raw, text: state.text };
      }

      function buildCurrentOverrides() {
        const out = {
          lang: state.lang,
          voice: state.voice,
          f0Scale: state.f0Scale,
          f0Span: state.f0Span,
          rdBias: state.rdBias,
          vtScale: state.vtScale,
          speed: state.speed,
          votBiasMs: state.votBiasMs,
          nasalBias: state.nasalBias,
          toneSandhi: state.toneSandhi,
          devoicing: state.jaDevoicing,
          vowelFormantShift: {
            f1Scale: state.f1Scale,
            f2Scale: state.f2Scale,
          },
        };
        if (state.lang === 'ipa') {
          out.format = state.ipaFormat === 'xsampa' ? 'xsampa' : 'auto';
          out.toneRangeSt = clampVal(11.0 * state.f0Span, 3.0, 20.0);
        }
        return out;
      }

      function renderIpaQuickKeys() {
        if (!ipaKeysWrap) return;
        const syms = state.ipaFormat === 'xsampa' ? XSAMPA_QUICK_SYMBOLS : IPA_QUICK_SYMBOLS;
        ipaKeysWrap.innerHTML = syms
          .map(
            (s) =>
              `<button type="button" class="psl-ipa-key" data-insert="${escapeHtml(s.char)}" title="${escapeHtml(s.title)}">${escapeHtml(s.label)}</button>`
          )
          .join('');
      }

      function redrawVowelCanvasAndReadout() {
        vowelLayout = drawVowelCanvas(vowelCanvas, state, state.lang === 'ipa' ? currentSynth : null);
        const scaleTxt = `F1 ×${state.f1Scale.toFixed(2)} · F2 ×${state.f2Scale.toFixed(2)}`;
        if (state.lang === 'ipa') {
          const sum = vowelLayout?.ipaSummary;
          if (sum && sum.count > 0 && sum.avgF1 && sum.avgF2) {
            vowelValEl.textContent = `${scaleTxt} · 均 ${sum.avgF1}/${sum.avgF2} Hz`;
          } else {
            vowelValEl.textContent = scaleTxt;
          }
        } else {
          vowelValEl.textContent = scaleTxt;
        }
      }

      function updateKnobVisual(entry, def, value) {
        const isDisabled = Boolean(def.disabled);
        const effVal = isDisabled ? def.defaultVal : value;
        const ang = computeKnobAngle(def, effVal);
        const arcPath = isDisabled ? '' : computeKnobArcPath(def, effVal);
        const formatted = def.format(value);
        const isModified = !isDisabled && Math.abs(value - def.defaultVal) > def.step * 0.4;
        const tip = isDisabled
          ? `${def.label}：${def.sub}`
          : `${def.label}（${def.sub}）：按住上下拖拽调节（按住 Shift 微调），滚轮微调，双击复原`;

        entry.arcEl.setAttribute('d', arcPath);
        entry.rotorEl.setAttribute('transform', `rotate(${ang.toFixed(2)} ${KNOB_CX} ${KNOB_CY})`);
        entry.valEl.textContent = formatted;
        entry.itemEl.classList.toggle('is-modified', isModified);
        entry.itemEl.classList.toggle('is-disabled', isDisabled);
        entry.itemEl.setAttribute('aria-disabled', isDisabled ? 'true' : 'false');
        entry.itemEl.setAttribute('tabindex', isDisabled ? '-1' : '0');
        entry.itemEl.setAttribute('aria-valuenow', String(effVal));
        entry.itemEl.setAttribute('aria-valuetext', formatted);
        entry.itemEl.setAttribute('title', tip);
      }

      function applyKnobValue(key, rawValue) {
        const defs = getKnobDefs(state.voice, state.lang);
        const def = defs.find((d) => d.key === key);
        const entry = knobEls.get(key);
        if (!def || !entry || def.disabled) return;
        const nextVal = quantizeKnobValue(def, rawValue);
        if (Math.abs(nextVal - state[key]) < 1e-9) return;
        state[key] = nextVal;
        updateKnobVisual(entry, def, nextVal);
        if (key === 'vtScale') {
          redrawVowelCanvasAndReadout();
        }
        updateReadouts();
        notifyStateSync();
        scheduleSynthesis(false);
      }

      function resetAllKnobsAndVowel() {
        state.f0Scale = 1.0;
        state.f0Span = 1.0;
        state.rdBias = 0.0;
        state.vtScale = 1.0;
        state.speed = 1.0;
        state.votBiasMs = 0;
        state.nasalBias = 0.0;
        state.f1Scale = 1.0;
        state.f2Scale = 1.0;
        syncAllControlsFromState();
        notifyStateSync();
        void runSynthesis(false);
      }

      function renderKnobs() {
        const defs = getKnobDefs(state.voice, state.lang);
        const knobCellsHtml = defs
          .map((d) => {
            const val = state[d.key];
            const ang = computeKnobAngle(d, val);
            const arcPath = computeKnobArcPath(d, val);
            const tip = `${d.label}（${d.sub}）：按住上下拖拽调节（按住 Shift 微调），滚轮微调，双击复原`;
            return `
              <div
                class="psl-knob-item"
                data-knob-key="${d.key}"
                role="slider"
                tabindex="0"
                aria-label="${escapeHtml(d.label)}"
                aria-valuemin="${d.min}"
                aria-valuemax="${d.max}"
                aria-valuenow="${val}"
                aria-valuetext="${escapeHtml(d.format(val))}"
                title="${escapeHtml(tip)}"
              >
                <svg class="psl-knob-svg" viewBox="0 0 52 52" aria-hidden="true">
                  ${KNOB_TICKS_SVG}
                  <path d="${KNOB_TRACK_PATH}" class="psl-knob-track" />
                  <path d="${arcPath}" class="psl-knob-arc" data-knob-arc />
                  <circle cx="${KNOB_CX}" cy="${KNOB_CY}" r="15.6" class="psl-knob-well" />
                  <circle cx="${KNOB_CX}" cy="${KNOB_CY}" r="13.4" class="psl-knob-cap" />
                  <g data-knob-rotor transform="rotate(${ang.toFixed(2)} ${KNOB_CX} ${KNOB_CY})">
                    <line x1="${KNOB_CX}" y1="19.5" x2="${KNOB_CX}" y2="14.8" class="psl-knob-needle" />
                    <circle cx="${KNOB_CX}" cy="15.2" r="2.0" class="psl-knob-dot" />
                  </g>
                </svg>
                <span class="psl-knob-label">${escapeHtml(d.label)}</span>
                <span class="psl-knob-val" data-knob-val>${escapeHtml(d.format(val))}</span>
              </div>`;
          })
          .join('');

        const resetCellHtml = `
          <button
            type="button"
            class="psl-knob-reset-btn"
            id="psl-lab-knobs-reset"
            title="一键复原全部 7 枚旋钮与元音舌位为标准默认值"
          >
            <span class="psl-knob-reset-dial">${renderIcon('reset', 16)}</span>
            <span class="psl-knob-label">一键复原</span>
            <span class="psl-knob-reset-sub">恢复默认</span>
          </button>`;

        knobsWrap.innerHTML = knobCellsHtml + resetCellHtml;

        knobEls.clear();
        for (const d of defs) {
          const itemEl = knobsWrap.querySelector(`[data-knob-key="${d.key}"]`);
          const arcEl = itemEl?.querySelector('[data-knob-arc]');
          const rotorEl = itemEl?.querySelector('[data-knob-rotor]');
          const valEl = itemEl?.querySelector('[data-knob-val]');
          if (!itemEl || !arcEl || !rotorEl || !valEl) continue;

          const entry = { itemEl, arcEl, rotorEl, valEl };
          knobEls.set(d.key, entry);
          updateKnobVisual(entry, d, state[d.key]);

          let dragging = false;
          let startY = 0;
          let startVal = state[d.key];

          itemEl.addEventListener('pointerdown', (ev) => {
            if (ev.button !== 0 && ev.pointerType === 'mouse') return;
            if (itemEl.classList.contains('is-disabled')) return;
            ev.preventDefault();
            dragging = true;
            startY = ev.clientY;
            startVal = state[d.key];
            itemEl.classList.add('is-dragging');
            itemEl.focus({ preventScroll: true });
            try {
              itemEl.setPointerCapture(ev.pointerId);
            } catch {
              // Ignore unsupported capture
            }
          });

          itemEl.addEventListener('pointermove', (ev) => {
            if (!dragging) return;
            const dy = startY - ev.clientY;
            const rangePx = ev.shiftKey ? 420 : 140;
            const deltaVal = (dy / rangePx) * (d.max - d.min);
            applyKnobValue(d.key, startVal + deltaVal);
          });

          const endDrag = (ev) => {
            if (!dragging) return;
            dragging = false;
            itemEl.classList.remove('is-dragging');
            try {
              itemEl.releasePointerCapture(ev.pointerId);
            } catch {
              // Ignore
            }
          };

          itemEl.addEventListener('pointerup', endDrag);
          itemEl.addEventListener('pointercancel', endDrag);

          itemEl.addEventListener(
            'wheel',
            (ev) => {
              if (itemEl.classList.contains('is-disabled')) return;
              ev.preventDefault();
              const dir = ev.deltaY < 0 ? 1 : -1;
              const mult = ev.shiftKey ? 1 : d.step <= 0.01 ? 2 : 1;
              applyKnobValue(d.key, state[d.key] + dir * d.step * mult);
            },
            { passive: false }
          );

          itemEl.addEventListener('dblclick', () => {
            if (itemEl.classList.contains('is-disabled')) return;
            applyKnobValue(d.key, d.defaultVal);
          });

          itemEl.addEventListener('keydown', (ev) => {
            if (itemEl.classList.contains('is-disabled')) return;
            const mult = ev.shiftKey ? 5 : 1;
            if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') {
              ev.preventDefault();
              applyKnobValue(d.key, state[d.key] + d.step * mult);
            } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') {
              ev.preventDefault();
              applyKnobValue(d.key, state[d.key] - d.step * mult);
            } else if (ev.key === 'Home') {
              ev.preventDefault();
              applyKnobValue(d.key, d.min);
            } else if (ev.key === 'End') {
              ev.preventDefault();
              applyKnobValue(d.key, d.max);
            } else if (ev.key === 'Backspace' || ev.key === 'Delete' || ev.key === '0') {
              ev.preventDefault();
              applyKnobValue(d.key, d.defaultVal);
            }
          });
        }

        const knobsResetBtn = knobsWrap.querySelector('#psl-lab-knobs-reset');
        knobsResetBtn?.addEventListener('click', () => {
          resetAllKnobsAndVowel();
        });
      }

      function syncPrincipleTile(tile, key, isOn) {
        if (!tile) return;
        tile.classList.toggle('is-on', isOn);
        tile.classList.toggle('is-bypass', !isOn);
        tile.setAttribute('aria-checked', isOn ? 'true' : 'false');
        const glyphEl = tile.querySelector('[data-principle-glyph]');
        if (glyphEl) {
          glyphEl.innerHTML = renderPrincipleGlyph(key, isOn);
        }
        const badgeTextEl = tile.querySelector('.psl-ptile-badge-text');
        if (badgeTextEl) {
          badgeTextEl.textContent = isOn ? 'ON' : '旁路';
        }
      }

      function syncPrinciplesHeader() {
        const total = PRINCIPLE_ITEMS.length;
        const offCount = PRINCIPLE_ITEMS.reduce(
          (acc, item) => acc + (state.principles[item.key] ? 0 : 1),
          0
        );
        if (principlesStatusEl) {
          principlesStatusEl.textContent =
            offCount === 0 ? `${total}/${total} 开启` : `已旁路 ${offCount}/${total}`;
          principlesStatusEl.classList.toggle('is-bypass', offCount > 0);
        }
        if (resetBtn) {
          resetBtn.classList.toggle('has-bypass', offCount > 0);
        }
      }

      function syncPrinciplesUi() {
        principlesWrap?.querySelectorAll('.psl-ptile[data-principle]').forEach((tile) => {
          const k = tile.dataset.principle;
          if (!k) return;
          syncPrincipleTile(tile, k, Boolean(state.principles[k]));
        });
        syncPrinciplesHeader();
      }

      function syncAllControlsFromState() {
        const meta = LANG_META[state.lang] || LANG_META.zh;
        const isIpa = state.lang === 'ipa';
        langSeg?.querySelectorAll('.psl-seg-btn').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.lang === state.lang);
        });
        if (pinyinInput) {
          pinyinInput.classList.toggle('is-ipa', isIpa);
          pinyinInput.placeholder =
            isIpa && state.ipaFormat === 'xsampa' && meta.xsampaPlaceholder
              ? meta.xsampaPlaceholder
              : meta.placeholder;
          pinyinInput.setAttribute('aria-label', meta.ariaLabel);
        }
        if (ipaBarEl) {
          ipaBarEl.hidden = !isIpa;
        }
        if (ipaFmtSeg) {
          ipaFmtSeg.querySelectorAll('.psl-seg-btn').forEach((btn) => {
            const fmt = btn.dataset.ipaFormat === 'xsampa' ? 'xsampa' : 'auto';
            btn.classList.toggle('is-active', fmt === state.ipaFormat);
          });
        }
        if (isIpa) {
          renderIpaQuickKeys();
        }
        if (devoicingRow) {
          devoicingRow.hidden = state.lang !== 'ja';
          devoicingRow.classList.toggle('is-on', Boolean(state.jaDevoicing));
        }
        if (devoicingToggle) {
          devoicingToggle.checked = Boolean(state.jaDevoicing);
        }
        utteranceCtrl.syncFromState();
        voiceSeg.querySelectorAll('[data-voice]').forEach((btn) => {
          const active = btn.dataset.voice === state.voice;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const defs = getKnobDefs(state.voice, state.lang);
        for (const d of defs) {
          const entry = knobEls.get(d.key);
          if (!entry) continue;
          updateKnobVisual(entry, d, state[d.key]);
        }
        syncPrinciplesUi();
        hostToggle.checked = Boolean(state.showHostAnalysis);
        hostLegend.style.display = state.showHostAnalysis ? 'inline-flex' : 'none';
        if (vowelTitleEl) {
          vowelTitleEl.innerHTML = `${renderIcon('jump', 14)} 元音舌位空间（拖拽调节）`;
        }
        if (vowelHintEl) {
          vowelHintEl.textContent = '双击复位';
        }
        vowelStage?.classList.remove('is-readonly');
        if (vowelTagEl) {
          vowelTagEl.textContent = meta.vowelTag;
        }
        redrawVowelCanvasAndReadout();
        updateReadouts();
      }

      function updateReadouts() {
        const isIpa = state.lang === 'ipa';
        roVot.textContent = isIpa ? `${(11.0 * state.f0Span).toFixed(0)} st` : formatVotText(state.votBiasMs);
        const roVotLabel = roVot?.nextElementSibling;
        if (roVotLabel) {
          roVotLabel.textContent = isIpa ? '调域跨度' : '送气微调';
        }
        const offCount = Object.values(state.principles).filter((v) => !v).length;
        const paramChanged = isIpa
          ? Math.abs(state.f0Scale - 1.0) > 0.005 ||
            Math.abs(state.f0Span - 1.0) > 0.01 ||
            Math.abs(state.rdBias) > 0.01 ||
            Math.abs(state.vtScale - 1.0) > 0.005 ||
            Math.abs(state.speed - 1.0) > 0.01
          : Math.abs(state.f0Scale - 1.0) > 0.005 ||
            Math.abs(state.f0Span - 1.0) > 0.01 ||
            Math.abs(state.rdBias) > 0.01 ||
            Math.abs(state.vtScale - 1.0) > 0.005 ||
            Math.abs(state.speed - 1.0) > 0.01 ||
            Math.abs(state.votBiasMs) >= 1 ||
            Math.abs(state.nasalBias) > 0.01 ||
            Math.abs(state.f1Scale - 1.0) > 0.01 ||
            Math.abs(state.f2Scale - 1.0) > 0.01;

        if (offCount > 0) {
          roMode.textContent = `关 ${offCount} 项原理`;
        } else if (state.lang === 'ja' && !state.jaDevoicing) {
          roMode.textContent = paramChanged ? '自定义 · 关清化' : '关闭清化';
        } else if (paramChanged) {
          roMode.textContent = '自定义调节';
        } else {
          roMode.textContent = '标准全开';
        }

        if (currentSynth) {
          roDur.textContent = `${currentSynth.duration.toFixed(2)} 秒`;
          const f0Vals = (currentSynth.curves?.f0 || []).filter((v) => v > 40);
          if (f0Vals.length > 0) {
            const avg = f0Vals.reduce((a, b) => a + b, 0) / f0Vals.length;
            roF0.textContent = `${Math.round(avg)} Hz`;
          } else {
            roF0.textContent = '--';
          }
        }
      }

      function setPlayUi(playing) {
        if (mountDisposed) return;
        const activeStandardPlay = playing && abActiveToken === 0;
        playBtn.classList.toggle('is-active', activeStandardPlay);
        playText.textContent = activeStandardPlay ? '停止试听' : '试听当前';
      }

      async function runSynthesis(autoPlay = false) {
        if (mountDisposed) return null;
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        const reqId = ++synthReqSeq;
        const meta = LANG_META[state.lang] || LANG_META.zh;
        const inputPayload = buildLabInputPayload();
        statusEl.textContent = '正在更新声学模型与轨迹…';
        try {
          const result = await synthesizeUtteranceAsync(inputPayload, buildCurrentOverrides(), {
            sampleRate: 24000,
            oversample: 4,
            principles: { ...state.principles },
          });
          if (mountDisposed || reqId !== synthReqSeq) return null;
          currentSynth = result;
          hostAnalysis = null;
          syncPlotViewForSynth(result);
          updateReadouts();
          redrawPlotCanvas();
          if (state.lang === 'ipa') {
            redrawVowelCanvasAndReadout();
          }

          if (state.showHostAnalysis && typeof ctx.audio?.analyzePcm === 'function') {
            statusEl.textContent = '正在提取 T·Grid 实测基频与共振峰轨迹…';
            try {
              const summary = await ctx.audio.analyzePcm(result.pcm, result.sampleRate);
              if (!mountDisposed && reqId === synthReqSeq && state.showHostAnalysis) {
                hostAnalysis = summary;
                redrawPlotCanvas();
                statusEl.textContent = result.truncated
                  ? `已叠加 T·Grid 实测轨迹（文段超过 ${MAX_LONG_SYNTH_DURATION_SEC} 秒上限，当前显示前 ${result.duration.toFixed(1)} 秒）。`
                  : '已叠加 T·Grid 实测轨迹（虚线与散点），可与理论曲线直接比对。';
              }
            } catch {
              if (!mountDisposed && reqId === synthReqSeq) {
                statusEl.textContent = '理论声学轨迹已更新（当前环境暂无法叠加实测分析）。';
              }
            }
          } else {
            statusEl.textContent = result.truncated
              ? `文段总时长约 ${result.fullPlanDuration.toFixed(1)} 秒，超过单次 ${MAX_LONG_SYNTH_DURATION_SEC} 秒上限，已截取前 ${result.duration.toFixed(1)} 秒合成。`
              : '声学轨迹已就绪，点击「试听当前」即可听辨调节效果。';
          }

          if (autoPlay && !mountDisposed && reqId === synthReqSeq) {
            cancelAbCompare();
            await playPcm(result.pcm, result.sampleRate, setPlayUi);
          }
          return result;
        } catch {
          if (!mountDisposed && reqId === synthReqSeq) {
            statusEl.textContent = meta.errorHint;
          }
          return null;
        }
      }

      function scheduleSynthesis(autoPlay = false) {
        if (mountDisposed) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          void runSynthesis(autoPlay);
        }, 70);
      }

      // --- Event Wiring ---

      const utteranceCtrl = bindUtteranceControls({
        inputEl: pinyinInput,
        clearBtnEl: clearInputBtn,
        previewEl: readingPreviewEl,
        compact: true,
        getLang: () => state.lang,
        getState: () => state,
        setState: (patch) => {
          Object.assign(state, patch);
        },
        onChange: ({ reason }) => {
          if (reason === 'input' || reason === 'clear') {
            state.selectedPresetId = '';
          }
          saveCurrentDraftToLang();
          notifyStateSync();
          if (reason === 'polyphone' || reason === 'reset') {
            void runSynthesis(false);
          } else {
            scheduleSynthesis(false);
          }
        },
        onEnter: () => {
          void runSynthesis(true);
        },
        isDisposed: () => mountDisposed,
      });

      langSeg?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.psl-seg-btn');
        if (!btn || !btn.dataset.lang) return;
        const targetLang = normalizeLang(btn.dataset.lang);
        if (targetLang === state.lang) return;
        saveCurrentDraftToLang();
        state.lang = targetLang;
        restoreDraftFromLang(targetLang);
        currentSynth = null;
        syncAllControlsFromState();
        notifyStateSync();
        void runSynthesis(false);
      });

      ipaFmtSeg?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.psl-seg-btn');
        if (!btn || !btn.dataset.ipaFormat) return;
        const nextFmt = btn.dataset.ipaFormat === 'xsampa' ? 'xsampa' : 'auto';
        if (nextFmt === state.ipaFormat) return;
        state.ipaFormat = nextFmt;
        syncAllControlsFromState();
        notifyStateSync();
        scheduleSynthesis(false);
      });

      ipaKeysWrap?.addEventListener('mousedown', (ev) => {
        if (ev.target.closest('.psl-ipa-key')) {
          ev.preventDefault();
        }
      });

      ipaKeysWrap?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.psl-ipa-key');
        if (!btn || !btn.dataset.insert) return;
        insertSymbolAtCursor(pinyinInput, btn.dataset.insert);
      });

      voiceSeg.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-voice]');
        if (!btn || !btn.dataset.voice) return;
        const nextVoice = isSupportedVoice(btn.dataset.voice) ? btn.dataset.voice : 'female';
        if (nextVoice === state.voice) return;
        state.voice = nextVoice;
        syncAllControlsFromState();
        notifyStateSync();
        scheduleSynthesis(false);
      });

      devoicingToggle?.addEventListener('change', () => {
        state.jaDevoicing = Boolean(devoicingToggle.checked);
        devoicingRow?.classList.toggle('is-on', state.jaDevoicing);
        updateReadouts();
        notifyStateSync();
        void runSynthesis(false);
      });

      principlesWrap?.addEventListener('click', (ev) => {
        const tile = ev.target.closest('.psl-ptile[data-principle]');
        if (!tile) return;
        const key = tile.dataset.principle;
        if (!key) return;
        const nextVal = !Boolean(state.principles[key]);
        state.principles[key] = nextVal;
        syncPrincipleTile(tile, key, nextVal);
        syncPrinciplesHeader();
        updateReadouts();
        notifyStateSync();
        scheduleSynthesis(false);
      });

      resetBtn.addEventListener('click', () => {
        state.f0Scale = 1.0;
        state.f0Span = 1.0;
        state.rdBias = 0.0;
        state.vtScale = 1.0;
        state.speed = 1.0;
        state.votBiasMs = 0;
        state.nasalBias = 0.0;
        state.f1Scale = 1.0;
        state.f2Scale = 1.0;
        state.jaDevoicing = true;
        state.principles = { ...DEFAULT_PRINCIPLES };
        syncAllControlsFromState();
        notifyStateSync();
        void runSynthesis(false);
      });

      // 2D Vowel Canvas pointer dragging + double-click reset
      let draggingVowel = false;
      const updateVowelFromPointer = (ev) => {
        const rect = vowelCanvas.getBoundingClientRect();
        if (
          !vowelLayout ||
          Math.abs(rect.width - vowelLayout.cssW) > 1.5 ||
          Math.abs(rect.height - vowelLayout.cssH) > 1.5
        ) {
          vowelLayout = drawVowelCanvas(vowelCanvas, state, state.lang === 'ipa' ? currentSynth : null);
        }
        if (!vowelLayout) return;
        const x = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * vowelLayout.cssW;
        const y = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * vowelLayout.cssH;
        const { cxBase, cyBase, plotW, plotH } = vowelLayout;
        const f2Norm = (cxBase - x) / Math.max(1, plotW * 0.38);
        const f1Norm = (y - cyBase) / Math.max(1, plotH * 0.38);
        state.f2Scale = Number(clampVal(1.0 + f2Norm * 0.35, 0.72, 1.35).toFixed(2));
        state.f1Scale = Number(clampVal(1.0 + f1Norm * 0.35, 0.72, 1.35).toFixed(2));
        redrawVowelCanvasAndReadout();
        updateReadouts();
        notifyStateSync();
        scheduleSynthesis(false);
      };

      vowelStage.addEventListener('pointerdown', (ev) => {
        draggingVowel = true;
        try {
          vowelStage.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore unsupported capture
        }
        updateVowelFromPointer(ev);
      });
      vowelStage.addEventListener('pointermove', (ev) => {
        if (!draggingVowel) return;
        updateVowelFromPointer(ev);
      });
      const endVowelDrag = (ev) => {
        if (!draggingVowel) return;
        draggingVowel = false;
        try {
          vowelStage.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore
        }
      };
      vowelStage.addEventListener('pointerup', endVowelDrag);
      vowelStage.addEventListener('pointercancel', endVowelDrag);
      vowelStage.addEventListener('dblclick', () => {
        state.f1Scale = 1.0;
        state.f2Scale = 1.0;
        redrawVowelCanvasAndReadout();
        updateReadouts();
        notifyStateSync();
        scheduleSynthesis(false);
      });

      // Acoustic Plot Canvas timeline zoom (wheel) + pan (drag) + double-click reset + scrollbar scrubbing
      plotCanvas.addEventListener(
        'wheel',
        (ev) => {
          if (!currentSynth || plotView.duration <= 0) return;
          ev.preventDefault();
          const layout = plotView.layout;
          if (!layout) return;
          const rect = plotCanvas.getBoundingClientRect();
          const relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * layout.cssW;
          const frac = clampVal((relX - layout.pad.left) / Math.max(1, layout.plotW), 0, 1);

          // Horizontal swipe or Shift+Wheel pans smoothly when zoomed in
          if (!ev.ctrlKey && (Math.abs(ev.deltaX) > Math.abs(ev.deltaY) || ev.shiftKey)) {
            if (!isPlotZoomed()) return;
            const deltaPx = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
            const span = plotView.end - plotView.start;
            const dt = (deltaPx / Math.max(1, layout.plotW)) * span * 0.9;
            setPlotRange(plotView.start + dt, plotView.end + dt);
            return;
          }

          const clampedDelta = clampVal(ev.deltaY, -140, 140);
          const factor = Math.pow(1.0028, clampedDelta);
          zoomPlotByFactor(factor, frac);
        },
        { passive: false }
      );

      let panningPlot = false;
      let panStartClientX = 0;
      let panStartViewStart = 0;
      let panStartViewSpan = 0;
      let panPlotPxW = 1;

      plotCanvas.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        if (!currentSynth || !isPlotZoomed() || !plotView.layout) return;
        ev.preventDefault();
        panningPlot = true;
        panStartClientX = ev.clientX;
        panStartViewStart = plotView.start;
        panStartViewSpan = plotView.end - plotView.start;
        const rect = plotCanvas.getBoundingClientRect();
        panPlotPxW = Math.max(1, (plotView.layout.plotW / Math.max(1, plotView.layout.cssW)) * rect.width);
        plotCanvas.classList.add('is-panning');
        try {
          plotCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore unsupported capture
        }
      });

      plotCanvas.addEventListener('pointermove', (ev) => {
        if (!panningPlot) return;
        const dx = ev.clientX - panStartClientX;
        const dt = -(dx / panPlotPxW) * panStartViewSpan;
        setPlotRange(panStartViewStart + dt, panStartViewStart + dt + panStartViewSpan);
      });

      const endPlotPan = (ev) => {
        if (!panningPlot) return;
        panningPlot = false;
        plotCanvas.classList.remove('is-panning');
        try {
          plotCanvas.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore
        }
      };
      plotCanvas.addEventListener('pointerup', endPlotPan);
      plotCanvas.addEventListener('pointercancel', endPlotPan);
      plotCanvas.addEventListener('dblclick', () => {
        resetPlotZoom();
      });

      plotNavMeta?.addEventListener('click', () => {
        if (isPlotZoomed()) resetPlotZoom();
      });

      // Mini-scrollbar track click & thumb drag scrubbing
      let scrubbingNav = false;
      let scrubGrabOffsetSec = 0;
      let scrubSpan = 0;

      const applyScrubPointer = (ev) => {
        if (!plotNavTrack || plotView.duration <= 0) return;
        const rect = plotNavTrack.getBoundingClientRect();
        const frac = clampVal((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const tClick = frac * plotView.duration;
        const nextStart = tClick - scrubGrabOffsetSec;
        setPlotRange(nextStart, nextStart + scrubSpan);
      };

      plotNavTrack?.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        if (!currentSynth || !isPlotZoomed()) return;
        ev.preventDefault();
        scrubbingNav = true;
        scrubSpan = plotView.end - plotView.start;
        const rect = plotNavTrack.getBoundingClientRect();
        const frac = clampVal((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const tClick = frac * plotView.duration;
        if (tClick >= plotView.start && tClick <= plotView.end) {
          scrubGrabOffsetSec = tClick - plotView.start;
        } else {
          scrubGrabOffsetSec = scrubSpan * 0.5;
        }
        plotNavTrack.classList.add('is-dragging');
        try {
          plotNavTrack.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore
        }
        applyScrubPointer(ev);
      });

      plotNavTrack?.addEventListener('pointermove', (ev) => {
        if (!scrubbingNav) return;
        applyScrubPointer(ev);
      });

      const endScrubNav = (ev) => {
        if (!scrubbingNav) return;
        scrubbingNav = false;
        plotNavTrack?.classList.remove('is-dragging');
        try {
          plotNavTrack?.releasePointerCapture(ev.pointerId);
        } catch {
          // Ignore
        }
      };
      plotNavTrack?.addEventListener('pointerup', endScrubNav);
      plotNavTrack?.addEventListener('pointercancel', endScrubNav);

      hostToggle.addEventListener('change', async () => {
        state.showHostAnalysis = hostToggle.checked;
        hostLegend.style.display = state.showHostAnalysis ? 'inline-flex' : 'none';
        if (!state.showHostAnalysis) {
          redrawPlotCanvas();
          statusEl.textContent = '已隐藏实测轨迹，当前仅显示物理模型理论曲线。';
          return;
        }
        if (typeof ctx.audio?.analyzePcm !== 'function') {
          statusEl.textContent = '当前环境暂不支持实测分析叠加，仅显示物理模型理论曲线。';
          return;
        }
        if (!currentSynth) {
          statusEl.textContent = '声学轨迹生成后将自动叠加 T·Grid 实测轨迹…';
          return;
        }
        const targetSynth = currentSynth;
        const targetSeq = synthReqSeq;
        statusEl.textContent = '正在提取 T·Grid 实测基频与共振峰轨迹…';
        try {
          const summary = await ctx.audio.analyzePcm(targetSynth.pcm, targetSynth.sampleRate);
          if (!mountDisposed && state.showHostAnalysis && currentSynth === targetSynth && synthReqSeq === targetSeq) {
            hostAnalysis = summary;
            redrawPlotCanvas();
            statusEl.textContent = '已叠加 T·Grid 实测轨迹（虚线与散点），可与理论曲线直接比对。';
          }
        } catch {
          if (!mountDisposed && currentSynth === targetSynth && synthReqSeq === targetSeq) {
            statusEl.textContent = '暂未能获取实测分析结果，请先确认音频分析引擎已就绪。';
          }
        }
      });

      playBtn.addEventListener('click', async () => {
        if (isPlaying()) {
          cancelAbCompare();
          stop();
          setPlayUi(false);
          abBtn.classList.remove('is-active');
          abText.textContent = '与标准音色对比';
          return;
        }
        const synth = currentSynth || (await runSynthesis(false));
        if (!synth || mountDisposed) return;
        cancelAbCompare();
        await playPcm(synth.pcm, synth.sampleRate, setPlayUi);
      });

      abBtn.addEventListener('click', async () => {
        if (abActiveToken !== 0) {
          cancelAbCompare();
          stop();
          abBtn.classList.remove('is-active');
          abText.textContent = '与标准音色对比';
          statusEl.textContent = '已停止对照试听。';
          return;
        }
        cancelAbCompare();
        stop();
        const myAbToken = ++abToken;
        abActiveToken = myAbToken;
        abBtn.classList.add('is-active');
        abText.textContent = '正在对照…';
        try {
          const inputPayload = buildLabInputPayload();
          statusEl.textContent = '对照第 1 段：正在播放「标准音色（全部原理开启）」…';
          const standardOverrides = {
            lang: state.lang,
            voice: state.voice,
            toneSandhi: state.toneSandhi,
            devoicing: true,
          };
          if (state.lang === 'ipa') {
            standardOverrides.format = state.ipaFormat === 'xsampa' ? 'xsampa' : 'auto';
          }
          const standardSynth = await synthesizeUtteranceAsync(
            inputPayload,
            standardOverrides,
            { sampleRate: 24000, oversample: 4, principles: { ...DEFAULT_PRINCIPLES } }
          );
          if (abActiveToken !== myAbToken || mountDisposed) return;
          const finishedFirst = await playPcm(standardSynth.pcm, standardSynth.sampleRate);
          if (!finishedFirst || abActiveToken !== myAbToken || mountDisposed) return;

          await new Promise((r) => {
            abDelayResolve = r;
            abDelayTimer = setTimeout(() => {
              abDelayTimer = null;
              abDelayResolve = null;
              r();
            }, 280);
          });
          if (abActiveToken !== myAbToken || mountDisposed) return;

          const curSynth = currentSynth || (await runSynthesis(false));
          if (!curSynth || abActiveToken !== myAbToken || mountDisposed) return;
          statusEl.textContent = '对照第 2 段：正在播放「当前调节效果」…';
          await playPcm(curSynth.pcm, curSynth.sampleRate);
          if (!mountDisposed && abActiveToken === myAbToken) {
            statusEl.textContent = '两段对照播放完成：先标准原声，后当前调节效果。';
          }
        } finally {
          if (abActiveToken === myAbToken) {
            abActiveToken = 0;
          }
          if (!mountDisposed && abActiveToken === 0) {
            abBtn.classList.remove('is-active');
            abText.textContent = '与标准音色对比';
          }
        }
      });

      importBtn.addEventListener('click', async () => {
        importBtn.disabled = true;
        statusEl.textContent = '正在生成高保真示范音频并导入 T·Grid 画布…';
        try {
          const inputPayload = buildLabInputPayload();
          await importDemoToCanvas(
            ctx,
            inputPayload,
            buildCurrentOverrides(),
            { ...state.principles },
            callbacks.onPendingWrite
          );
          if (!mountDisposed) {
            statusEl.textContent = '已导入新标签页，可关闭实验室并在主画布细看语谱图。';
          }
        } catch {
          if (!mountDisposed) {
            statusEl.textContent = '导入画布失败，请检查输入内容后重试。';
          }
          ctx.ui.showToast('生成音频到画布时遇到异常，请重试', true);
        } finally {
          if (!mountDisposed) importBtn.disabled = false;
        }
      });

      // Initialize UI and first synthesis (resilient under React StrictMode remounts)
      renderKnobs();
      syncAllControlsFromState();
      syncPlotZoomUi();
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          if (mountDisposed) return;
          redrawVowelCanvasAndReadout();
          if (currentSynth) {
            redrawPlotCanvas();
          }
        });
        resizeObserver.observe(vowelStage);
        if (plotWrap) {
          resizeObserver.observe(plotWrap);
        }
      }

      const startInitialRender = () => {
        if (mountDisposed) return;
        redrawVowelCanvasAndReadout();
        void runSynthesis(false);
      };
      if (typeof requestAnimationFrame === 'function') {
        initRafId = requestAnimationFrame(() => {
          initRafId = null;
          startInitialRender();
        });
      } else {
        initTimerId = setTimeout(() => {
          initTimerId = null;
          startInitialRender();
        }, 0);
      }

      return () => {
        if (mountDisposed) return;
        mountDisposed = true;
        cancelAbCompare();
        if (initRafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(initRafId);
          initRafId = null;
        }
        if (initTimerId !== null) {
          clearTimeout(initTimerId);
          initTimerId = null;
        }
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        utteranceCtrl.dispose();
        if (resizeObserver) {
          try {
            resizeObserver.disconnect();
          } catch {
            // Ignore
          }
          resizeObserver = null;
        }
        stop();
        if (explicitlyDisposed) {
          notifyClosedOnce();
        } else if (typeof callbacks.onClosed === 'function') {
          queueMicrotask(() => {
            if (mountGeneration === myGen) {
              notifyClosedOnce();
            }
          });
        }
      };
    },
  });

  return {
    dispose() {
      explicitlyDisposed = true;
      if (modalHandle && typeof modalHandle.dispose === 'function') {
        modalHandle.dispose();
      }
      notifyClosedOnce();
    },
  };
}
