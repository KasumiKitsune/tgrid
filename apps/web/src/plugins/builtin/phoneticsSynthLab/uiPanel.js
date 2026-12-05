/**
 * Phonetics Synth Lab — Right Sidebar Workspace Panel & Declarative Ribbon Groups
 *
 * Modes:
 *  1. 发音示范 (Demo Synthesis): quick audition, curated minimal-pair chips, canvas export, Acoustic Lab modal
 *  2. 标注练习 (Segmentation Practice): tiered quiz generation, hidden ground-truth persistence,
 *     one-click grading with spectrogram warning overlays & clickable boundary review list
 */

import {
  DEFAULT_PRINCIPLES,
  SUPPORTED_VOICES,
  VOICE_PROFILES,
  isSupportedVoice,
  resolveVoiceProfile,
} from 'klatt-lf-synth/dsp';
import {
  SUPPORTED_LANGUAGES,
  getLanguageFrontend,
} from 'klatt-lf-synth/frontends';
import {
  getLanguagePresets,
  extractPresetInput,
  extractPresetDisplaySub,
} from 'klatt-lf-synth/presets';
import {
  containsHanzi,
  installHanziResolver,
  resolveUtteranceInput,
} from 'klatt-lf-synth/hanzi';
import {
  synthesizeAsync,
  playPcm,
  stop,
  isPlaying,
  getPlayGeneration,
  disposeAudioRuntime,
} from 'klatt-lf-synth/browser';
import {
  gradeAnnotation,
  buildGradingOverlayStyle,
  buildDiffIntervals,
} from './gradingEngine.js';
import { RIBBON_ICONS, renderIcon } from './icons.js';
import {
  IPA_QUICK_SYMBOLS,
  XSAMPA_QUICK_SYMBOLS,
  insertSymbolAtCursor,
  openAcousticLabModal,
  importDemoToCanvas,
  writeDemoReferenceTiers,
  bindUtteranceControls,
  synthesizeUtteranceAsync,
} from './labModal.js';
import { getLanguagePracticeBank } from './practiceBank.js';

installHanziResolver();

const STORAGE_SESSIONS_KEY = 'practiceSessions';
const MAX_STORED_SESSIONS = 15;
const ALL_LANGUAGES = ['zh', 'ja', 'en', 'ipa'];
const VISIBLE_LANGUAGES = ALL_LANGUAGES.filter(
  (l) => SUPPORTED_LANGUAGES.includes(l) || Boolean(getLanguageFrontend(l))
);
const LANG_LIST = VISIBLE_LANGUAGES.length > 0 ? VISIBLE_LANGUAGES : ALL_LANGUAGES;

function normalizeLang(lang) {
  return lang === 'ja' || lang === 'en' || lang === 'ipa' ? lang : 'zh';
}

function normalizePracticeLang(lang) {
  return lang === 'ja' || lang === 'en' ? lang : 'zh';
}

const LANG_UI_META = Object.freeze({
  zh: {
    label: '普通话',
    demoTitle: '普通话发音示范',
    inputSub: '汉字或拼音 · 回车试听',
    placeholder: '输入汉字或拼音，如：你好世界、ba1 / pa1',
    emptyToast: '请先输入汉字、带调拼音或点选下方示范词',
    errorToast: '未能合成当前输入，请检查汉字或拼音声调（1–5）',
    guideStep3: '清塞音从「除阻竖条」切到「元音首条周期竖纹」；不用填文字也能直接点「核对答案」。',
    practiceEmptyHint:
      '点击上方「出一道新题」，系统将自动生成普通话音频与空白「我的切分」层，完成切分后即可一键批改与声学复盘。',
    badgePrefix: '',
    fileLangTag: '普通话',
    defaultDraft: {
      rawInput: 'ba1 / pa1',
      pinyin: 'ba1 / pa1',
      text: '八 趴',
      selectedPresetId: 'ba-pa',
      polyphoneOverrides: {},
    },
  },
  ja: {
    label: '日语',
    demoTitle: '日语发音示范',
    inputSub: '假名或罗马字 · 回车试听',
    placeholder: "输入假名或罗马字（' 标音调核），如：は'し / はし'",
    emptyToast: '请先输入日语假名、罗马字或点选下方示范词',
    errorToast: '未能合成当前输入，请检查假名、罗马字或音调核记号',
    guideStep3: '促音闭塞留空，长音与拨音可对照语谱图共振峰拐点切分；不用填文字也能直接点「核对答案」。',
    practiceEmptyHint:
      '点击上方「出一道新题」，系统将自动生成日语音频与空白「我的切分」层，完成切分后即可一键批改与声学复盘。',
    badgePrefix: '日语',
    fileLangTag: '日语',
    defaultDraft: {
      rawInput: "は'し / はし'",
      pinyin: "は'し / はし'",
      text: '箸 / 橋',
      selectedPresetId: '',
      polyphoneOverrides: {},
    },
  },
  en: {
    label: '英语',
    demoTitle: '英语发音示范',
    inputSub: '单词或 IPA · 回车试听',
    placeholder: '输入英文单词、IPA 或音标，如：sheep / ship、/ˈθɪŋk/',
    emptyToast: '请先输入英文单词、IPA 音标或点选下方示范词',
    errorToast: '未能合成当前输入，请检查英文单词或 IPA 音标格式',
    guideStep3: '清塞音留意除阻后送气段，浊塞音留意低频声杠与浊尾前元音拉长；不用填文字也能直接点「核对答案」。',
    practiceEmptyHint:
      '点击上方「出一道新题」，系统将自动生成英语音频与空白「我的切分」层，完成切分后即可一键批改与声学复盘。',
    badgePrefix: '英语',
    fileLangTag: '英语',
    defaultDraft: {
      rawInput: 'sheep / ship',
      pinyin: 'sheep / ship',
      text: 'sheep / ship',
      selectedPresetId: 'en-sheep-ship',
      polyphoneOverrides: {},
    },
  },
  ipa: {
    label: 'IPA',
    demoTitle: '国际音标 IPA 发音示范',
    inputSub: '任意 IPA 或 X-SAMPA · 回车试听',
    placeholder: '输入任意 IPA 或 X-SAMPA，如：/ma˥˥ ma˧˥/、[pʰa˥]',
    xsampaPlaceholder: '输入 X-SAMPA，如：p_ha_T_T || t_ha_M_T',
    emptyToast: '请先输入 IPA / X-SAMPA 音标或点选下方示范词',
    errorToast: '未能合成当前 IPA / X-SAMPA 输入，请检查音标符号或格式切换',
    guideStep3: '清塞音从「除阻竖条」切到「元音首条周期竖纹」；不用填文字也能直接点「核对答案」。',
    practiceEmptyHint:
      '点击上方「出一道新题」，系统将自动生成普通话音频与空白「我的切分」层，完成切分后即可一键批改与声学复盘。',
    badgePrefix: 'IPA',
    fileLangTag: 'IPA',
    defaultDraft: {
      rawInput: '/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/',
      pinyin: '/tɕin˥ tʰjɛn˥ tʰjɛn˥ tɕʰi˥˩/',
      text: '今天天气',
      selectedPresetId: 'ipa-cmn-jintian',
      polyphoneOverrides: {},
    },
  },
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDisplaySub(inputStr, lang = 'zh') {
  const normLang = normalizeLang(lang);
  const fe = getLanguageFrontend(normLang);
  const parseFn = fe?.parseSequence;
  if (typeof parseFn !== 'function') {
    return String(inputStr || '').trim();
  }
  try {
    const toks = parseFn(inputStr) || [];
    const parts = [];
    for (const tk of toks) {
      if (!tk) continue;
      if (tk.kind === 'pause') {
        parts.push('/');
      } else if (normLang === 'zh' && tk.marked) {
        parts.push(tk.marked);
      } else if (normLang === 'ja' && tk.romaji) {
        parts.push(tk.romaji);
      } else if ((normLang === 'en' || normLang === 'ipa') && tk.ipa) {
        parts.push(tk.ipa);
      }
    }
    return parts.join(' ') || String(inputStr || '').trim();
  } catch {
    return String(inputStr || '').trim();
  }
}

function normalizePhoneIntervals(phones, duration) {
  const dur = Math.max(0.05, Number(duration) || 0.5);
  const out = [];
  let cur = 0;
  for (const ph of phones || []) {
    const x1 = Math.max(cur, Math.min(dur, Number(ph.xmin) || 0));
    const x2 = Math.max(x1, Math.min(dur, Number(ph.xmax) || 0));
    if (x2 - x1 < 1e-4) continue;
    if (x1 > cur + 1e-4) out.push({ xmin: cur, xmax: x1, text: '' });
    const start = out.length > 0 ? out[out.length - 1].xmax : 0;
    if (x2 > start + 1e-4) {
      out.push({ xmin: start, xmax: x2, text: String(ph.text || '') });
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
}

function countInternalBoundaries(phones, duration) {
  if (!Array.isArray(phones) || phones.length < 2) return 0;
  const dur = Number(duration) || 0;
  let lastT = -1;
  let count = 0;
  for (let i = 0; i < phones.length - 1; i++) {
    const t = Number(phones[i]?.xmax);
    if (!Number.isFinite(t) || t <= 0.002 || (dur > 0 && t >= dur - 0.002)) continue;
    if (lastT >= 0 && t - lastT <= 0.001) continue;
    lastT = t;
    count++;
  }
  return count;
}

function formatGuideSegment(seg) {
  if (typeof seg === 'string') {
    const label = seg.trim();
    return label ? { label, role: '' } : null;
  }
  if (!seg || typeof seg !== 'object') return null;
  const role = String(seg.role || '');
  if (seg.display) return { label: String(seg.display).trim(), role };
  if (seg.label) return { label: String(seg.label).trim(), role };
  const ipa = String(seg.ipa || '').trim();
  const py = String(seg.pinyin || '').trim();
  const txt = String(seg.text || '').trim();
  if (ipa && py && ipa !== py) return { label: `${ipa} (${py})`, role };
  const label = ipa || txt || py;
  return label ? { label, role } : null;
}

function resolveTargetGuide(groundTruth) {
  if (!groundTruth || typeof groundTruth !== 'object') return null;
  const tg = groundTruth.targetGuide;
  const fallbackBoundaries = countInternalBoundaries(groundTruth.phones, groundTruth.duration);

  if (tg && typeof tg === 'object') {
    const rawList = Array.isArray(tg)
      ? tg
      : Array.isArray(tg.segments)
        ? tg.segments
        : Array.isArray(tg.items)
          ? tg.items
          : Array.isArray(tg.phones)
            ? tg.phones
            : null;
    if (rawList && rawList.length > 0) {
      const segments = rawList.map(formatGuideSegment).filter((x) => x && x.label);
      if (segments.length > 0) {
        const segmentCount =
          Number.isFinite(Number(tg.segmentCount)) && Number(tg.segmentCount) > 0
            ? Number(tg.segmentCount)
            : segments.length;
        const boundaryCount =
          Number.isFinite(Number(tg.boundaryCount)) && Number(tg.boundaryCount) > 0
            ? Number(tg.boundaryCount)
            : fallbackBoundaries;
        const summary =
          typeof tg.summary === 'string' && tg.summary.trim()
            ? tg.summary.trim()
            : `本题目标：切出 ${segmentCount} 个音段（共 ${boundaryCount} 条边界），静音与闭塞留空`;
        return { segments, segmentCount, boundaryCount, summary };
      }
    }
  }

  const phones = Array.isArray(groundTruth.phones) ? groundTruth.phones : [];
  const visiblePhones = phones.filter(
    (p) => p && String(p.text || '').trim() !== '' && p.role !== 'silence' && p.role !== 'stop_closure'
  );
  if (visiblePhones.length === 0) return null;

  const segments = visiblePhones.map((p) => ({
    label: String(p.text).trim(),
    role: String(p.role || ''),
  }));
  const segmentCount = segments.length;
  const boundaryCount = fallbackBoundaries;
  return {
    segments,
    segmentCount,
    boundaryCount,
    summary: `本题目标：切出 ${segmentCount} 个音段（共 ${boundaryCount} 条边界），静音与闭塞留空`,
  };
}

function roleToBlockClass(role, label = '') {
  if (role === 'vowel' || role === 'final' || role === 'devoiced_vowel') return 'is-vowel';
  if (
    role === 'aspiration' ||
    role === 'stop_burst' ||
    role === 'stop_release' ||
    role === 'coda_stop_release' ||
    role === 'voiced_stop' ||
    role === 'coda_voiced_stop'
  ) {
    return 'is-asp';
  }
  if (
    role === 'fricative' ||
    role === 'voiced_fricative' ||
    role === 'coda_fricative' ||
    role === 'coda_voiced_fricative' ||
    role === 'affricate_release' ||
    role === 'voiced_affricate'
  ) {
    return 'is-fric';
  }
  if (
    role === 'coda_nasal' ||
    role === 'moraic_nasal' ||
    role === 'coda' ||
    role === 'sonorant_initial' ||
    role === 'coda_lateral' ||
    role === 'coda_approximant' ||
    role === 'tap'
  ) {
    return 'is-nasal';
  }
  if ((role === 'initial' || role === 'onset') && label) {
    if (
      label.includes('ʰ') ||
      ['p', 't', 'k', 'b', 'd', 'ɡ', 'g', 'pʲ', 'bʲ', 'kʲ', 'gʲ'].includes(label)
    ) {
      return 'is-asp';
    }
    if (
      [
        'f', 'v', 'θ', 'ð', 's', 'z', 'ʃ', 'ʒ',
        'ʂ', 'ɕ', 'ç', 'ɸ', 'x', 'h',
        'ts', 'dz', 'tʂ', 'tɕ', 'dʑ', 'tʃ', 'dʒ',
      ].includes(label)
    ) {
      return 'is-fric';
    }
    if (
      ['m', 'mʲ', 'n', 'ɲ', 'ŋ', 'ɰ̃', 'l', 'ɫ', 'ɾ', 'ɾʲ', 'ɹ', 'ʐ', 'ɻ', 'j', 'ɥ', 'w'].includes(label)
    ) {
      return 'is-nasal';
    }
  }
  return '';
}

function buildShuffledQuizDeck(length, keepFirstZero, avoidIndex) {
  const indices = Array.from({ length }, (_, i) => i);
  const start = keepFirstZero ? 1 : 0;
  for (let i = indices.length - 1; i > start; i--) {
    const j = start + Math.floor(Math.random() * (i - start + 1));
    const tmp = indices[i];
    indices[i] = indices[j];
    indices[j] = tmp;
  }
  if (!keepFirstZero && length > 1 && indices[0] === avoidIndex) {
    const swapIdx = 1 + Math.floor(Math.random() * (length - 1));
    const tmp = indices[0];
    indices[0] = indices[swapIdx];
    indices[swapIdx] = tmp;
  }
  return indices;
}

function applySliceEdgeFade(pcm, sampleRate, fadeSec = 0.006) {
  if (!pcm || pcm.length === 0) return pcm;
  const nFade = Math.min(Math.floor(fadeSec * sampleRate), Math.floor(pcm.length / 4));
  if (nFade <= 1) return pcm;
  const out = new Float32Array(pcm);
  for (let i = 0; i < nFade; i++) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * i) / nFade);
    out[i] *= w;
    out[out.length - 1 - i] *= w;
  }
  return out;
}

export function buildPracticeDiagItems(gradeResult, studentTierIdx) {
  if (!gradeResult) return [];
  const items = [];
  for (const m of gradeResult.matches || []) {
    let badgeCls = 'psl-badge-warn';
    let badgeTxt = '';
    let iconName = 'warn';
    let tone = 'warn';
    if (m.status === 'strict') {
      badgeCls = 'psl-badge-ok';
      const signed = m.deltaMs > 0 ? `+${m.deltaMs}` : `${m.deltaMs}`;
      badgeTxt = `精准 ${signed} ms`;
      iconName = 'check';
      tone = 'ok';
    } else if (m.status === 'pass') {
      badgeCls = 'psl-badge-warn';
      badgeTxt = m.deltaMs > 0 ? `偏晚 +${m.deltaMs} ms` : `偏早 ${m.deltaMs} ms`;
      iconName = 'warn';
      tone = 'warn';
    } else if (m.status === 'missed') {
      badgeCls = 'psl-badge-err';
      badgeTxt = '漏切';
      iconName = 'miss';
      tone = 'err';
    } else {
      badgeCls = 'psl-badge-err';
      badgeTxt = m.deltaMs > 0 ? `偏晚 +${m.deltaMs} ms` : `偏早 ${m.deltaMs} ms`;
      iconName = 'warn';
      tone = 'err';
    }

    const refStr = `${m.refTime.toFixed(3)}s`;
    const sub =
      m.studentTime !== null
        ? `${m.kind || '边界'} · 参考 ${refStr}（实切 ${m.studentTime.toFixed(3)}s）`
        : `${m.kind || '边界'} · 参考 ${refStr}`;

    items.push({
      diagKey: `m-${m.refIndex}`,
      jumpTime: m.refTime,
      tierIndex: studentTierIdx,
      status: m.status,
      isIssue: m.status !== 'strict',
      tone,
      title: m.label || `${m.leftPhone} → ${m.rightPhone}`,
      sub,
      badgeCls,
      badgeTxt,
      iconName,
      diagnosis: m.diagnosis || '',
      visualCue: m.visualCue || '',
      fixAction: m.fixAction || '',
    });
  }

  const extras = gradeResult.extraBoundaries || [];
  for (let exIdx = 0; exIdx < extras.length; exIdx++) {
    const ex = extras[exIdx];
    const inside = ex.insidePhone;
    let title = '多余边界（多切）';
    let sub = `切于 ${ex.time.toFixed(3)}s`;
    if (inside) {
      if (inside.kind === 'closure' || inside.kind === 'silence') {
        title = '多余边界（切在静音/闭塞内）';
      } else if (inside.label) {
        title = `多余边界（切在「${inside.label}」内）`;
      }
      sub = `${inside.xmin.toFixed(3)}–${inside.xmax.toFixed(3)}s · 切于 ${ex.time.toFixed(3)}s`;
    }
    items.push({
      diagKey: `ex-${exIdx}`,
      jumpTime: ex.time,
      tierIndex: studentTierIdx,
      status: 'extra',
      isIssue: true,
      tone: 'err',
      title,
      sub,
      badgeCls: 'psl-badge-err',
      badgeTxt: '多切',
      iconName: 'warn',
      diagnosis: ex.diagnosis || `多余边界位于 ${ex.time.toFixed(3)}s，建议选中并删除此边界以合并区间。`,
      visualCue: ex.visualCue || '检查语谱图对应位置前后是否处于同一连续音段内部',
      fixAction: ex.fixAction || '选中并删除此多余边界',
    });
  }

  items.sort((a, b) => a.jumpTime - b.jumpTime);
  return items;
}

// ---------------------------------------------------------------------------
// Shared Plugin Controller (coordinates Sidebar, Ribbon & Acoustic Lab Modal)
// ---------------------------------------------------------------------------

function createPracticeProgressBucket() {
  return {
    levelCursor: { L1: 0, L2: 0, L3: 0 },
    levelDecks: { L1: [], L2: [], L3: [] },
    levelLastIndex: { L1: -1, L2: -1, L3: -1 },
    levelPassCount: { L1: 0, L2: 0, L3: 0 },
  };
}

function cloneDraft(d) {
  return {
    rawInput: String(d?.rawInput ?? ''),
    pinyin: String(d?.pinyin ?? ''),
    text: String(d?.text ?? ''),
    selectedPresetId: String(d?.selectedPresetId ?? ''),
    polyphoneOverrides:
      d?.polyphoneOverrides && typeof d.polyphoneOverrides === 'object'
        ? { ...d.polyphoneOverrides }
        : {},
  };
}

export function createPluginController() {
  installHanziResolver();
  const listeners = new Set();

  const state = {
    lang: 'zh', // 'zh' | 'ja' | 'en' | 'ipa'
    tabMode: 'demo', // 'demo' | 'practice'
    voice: 'female',
    jaDevoicing: true,
    ipaFormat: 'auto', // 'auto' | 'xsampa'
    labParams: {
      f0Scale: 1.0,
      f0Span: 1.0,
      rdBias: 0.0,
      vtScale: 1.0,
      speed: 1.0,
      votBiasMs: 0,
      nasalBias: 0.0,
      f1Scale: 1.0,
      f2Scale: 1.0,
    },
    labPrinciples: { ...DEFAULT_PRINCIPLES },
    draftsByLang: {
      zh: cloneDraft(LANG_UI_META.zh.defaultDraft),
      ja: cloneDraft(LANG_UI_META.ja.defaultDraft),
      en: cloneDraft(LANG_UI_META.en.defaultDraft),
      ipa: cloneDraft(LANG_UI_META.ipa.defaultDraft),
    },
    rawInput: LANG_UI_META.zh.defaultDraft.rawInput,
    pinyin: LANG_UI_META.zh.defaultDraft.pinyin,
    text: LANG_UI_META.zh.defaultDraft.text,
    selectedPresetId: LANG_UI_META.zh.defaultDraft.selectedPresetId,
    polyphoneOverrides: {},
    busyDemo: false,
    busyQuiz: false,
    playingKind: null, // null | 'demo' | 'quiz' | 'clip'
    playingClipTime: null,
    pendingDemoWrite: null, // { tabId, groundTruth, duration, label } | null
    pendingQuizInit: null, // { tabId, promptText, duration } | null
    level: 'L1',
    addAmbient: false,
    practiceProgressByLang: {
      zh: createPracticeProgressBucket(),
      ja: createPracticeProgressBucket(),
      en: createPracticeProgressBucket(),
    },
    get levelCursor() {
      return this.practiceProgressByLang[normalizePracticeLang(this.lang)].levelCursor;
    },
    get levelDecks() {
      return this.practiceProgressByLang[normalizePracticeLang(this.lang)].levelDecks;
    },
    get levelLastIndex() {
      return this.practiceProgressByLang[normalizePracticeLang(this.lang)].levelLastIndex;
    },
    get levelPassCount() {
      return this.practiceProgressByLang[normalizePracticeLang(this.lang)].levelPassCount;
    },
    gradeResultsByTab: new Map(),
    quizAudioCacheByTab: new Map(),
    activeDiagKeyByTab: new Map(),
    diagFilterByTab: new Map(),
    activeDiagIndex: -1,
    activeModal: null,
  };

  function cacheQuizAudio(tabId, pcm, sampleRate) {
    if (!tabId || !pcm || pcm.length === 0) return;
    if (state.quizAudioCacheByTab.has(tabId)) {
      state.quizAudioCacheByTab.delete(tabId);
    }
    state.quizAudioCacheByTab.set(tabId, { pcm, sampleRate });
    while (state.quizAudioCacheByTab.size > MAX_STORED_SESSIONS) {
      const oldestKey = state.quizAudioCacheByTab.keys().next().value;
      if (oldestKey === undefined) break;
      state.quizAudioCacheByTab.delete(oldestKey);
    }
  }

  async function ensureQuizAudio(ctx, tabId, session) {
    if (tabId && state.quizAudioCacheByTab.has(tabId)) {
      return state.quizAudioCacheByTab.get(tabId);
    }
    const sessionLang = normalizePracticeLang(session.lang);
    const replayInput = {
      pinyin: session.pinyin,
      text: session.text,
      ...(session.kana ? { kana: session.kana } : {}),
      ...(session.romaji ? { romaji: session.romaji } : {}),
      ...(session.ipa ? { ipa: session.ipa } : {}),
    };
    const replayOverrides = {
      lang: sessionLang,
      voice: isSupportedVoice(session.voice) ? session.voice : 'female',
      speed: session.speed ?? 1.0,
      noiseFloorDb: session.addAmbient ? -33 : null,
    };
    if (sessionLang === 'zh') {
      replayOverrides.toneSandhi = getToneSandhi(ctx);
    } else if (sessionLang === 'ja') {
      replayOverrides.devoicing = session.devoicing !== false;
    }

    const synth = await synthesizeAsync(
      replayInput,
      replayOverrides,
      { sampleRate: 44100, oversample: 4, principles: { ...DEFAULT_PRINCIPLES } }
    );
    const entry = { pcm: synth.pcm, sampleRate: synth.sampleRate };
    cacheQuizAudio(tabId, entry.pcm, entry.sampleRate);
    return entry;
  }

  function saveActiveDraftToLang() {
    const lang = normalizeLang(state.lang);
    state.draftsByLang[lang] = {
      rawInput: String(state.rawInput ?? ''),
      pinyin: String(state.pinyin ?? ''),
      text: String(state.text ?? ''),
      selectedPresetId: String(state.selectedPresetId ?? ''),
      polyphoneOverrides:
        lang === 'zh' && state.polyphoneOverrides && typeof state.polyphoneOverrides === 'object'
          ? { ...state.polyphoneOverrides }
          : {},
    };
  }

  function setLanguage(nextLang) {
    const targetLang = normalizeLang(nextLang);
    if (targetLang === state.lang) return;
    saveActiveDraftToLang();
    state.lang = targetLang;
    const nextDraft = state.draftsByLang[targetLang] || LANG_UI_META[targetLang].defaultDraft;
    state.rawInput = String(nextDraft.rawInput ?? '');
    state.pinyin = String(nextDraft.pinyin ?? nextDraft.rawInput ?? '');
    state.text = String(nextDraft.text ?? '');
    state.selectedPresetId = String(nextDraft.selectedPresetId ?? '');
    state.polyphoneOverrides =
      targetLang === 'zh' && nextDraft.polyphoneOverrides
        ? { ...nextDraft.polyphoneOverrides }
        : {};
    notify();
  }

  function notify() {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // Never allow view listener errors to interrupt controller
      }
    }
  }

  function initFromSettings(ctx) {
    const defVoice = ctx.storage.getSetting('defaultVoice', 'female');
    state.voice = isSupportedVoice(defVoice) ? defVoice : 'female';
  }

  function getToneSandhi(ctx) {
    return ctx.storage.getSetting('autoToneSandhi', true) !== false;
  }

  let sessionsCache = null;
  let demoPlaySeq = 0;

  function readSessions(ctx, forceReload = false) {
    if (!forceReload && sessionsCache !== null) {
      return sessionsCache;
    }
    const raw = ctx.storage.getSetting(STORAGE_SESSIONS_KEY, null);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      sessionsCache = { ...raw };
    } else {
      sessionsCache = {};
    }
    return sessionsCache;
  }

  function saveSession(ctx, tabId, sessionData) {
    if (!tabId) return;
    const all = { ...readSessions(ctx) };
    all[tabId] = { ...sessionData, createdAt: Date.now() };
    const keys = Object.keys(all);
    if (keys.length > MAX_STORED_SESSIONS) {
      keys
        .sort((a, b) => (all[a]?.createdAt || 0) - (all[b]?.createdAt || 0))
        .slice(0, keys.length - MAX_STORED_SESSIONS)
        .forEach((oldKey) => {
          delete all[oldKey];
        });
    }
    sessionsCache = all;
    ctx.storage.setSetting(STORAGE_SESSIONS_KEY, all);
  }

  function getActiveTabSession(ctx) {
    const snap = ctx.document.getSnapshot();
    const tabId = snap?.tabId;
    if (!tabId) return null;
    const all = readSessions(ctx);
    return all[tabId] || null;
  }

  function resolveDemoPayload() {
    const lang = normalizeLang(state.lang);
    if (lang === 'zh' && containsHanzi(state.rawInput)) {
      const resolved = resolveUtteranceInput(state.rawInput, state.polyphoneOverrides);
      state.pinyin = resolved.pinyin;
      state.text = resolved.displayText;
      saveActiveDraftToLang();
      return { pinyin: resolved.pinyin.trim(), text: resolved.displayText };
    }
    saveActiveDraftToLang();
    const cleaned = String(state.pinyin || '').trim();
    const text = String(state.text || '');
    if (lang === 'ipa') {
      return state.ipaFormat === 'xsampa'
        ? { xsampa: cleaned, pinyin: cleaned, text }
        : { ipa: cleaned, pinyin: cleaned, text };
    }
    return { pinyin: cleaned, text };
  }

  function buildDemoOverrides(ctx) {
    const lang = normalizeLang(state.lang);
    const lp = state.labParams || {};
    const out = {
      lang,
      voice: state.voice,
      f0Scale: lp.f0Scale ?? 1.0,
      f0Span: lp.f0Span ?? 1.0,
      rdBias: lp.rdBias ?? 0.0,
      vtScale: lp.vtScale ?? 1.0,
      speed: lp.speed ?? 1.0,
      votBiasMs: lp.votBiasMs ?? 0,
      nasalBias: lp.nasalBias ?? 0.0,
      vowelFormantShift: {
        f1Scale: lp.f1Scale ?? 1.0,
        f2Scale: lp.f2Scale ?? 1.0,
      },
    };
    if (lang === 'zh') {
      out.toneSandhi = getToneSandhi(ctx);
    } else if (lang === 'ja') {
      out.devoicing = state.jaDevoicing;
    } else if (lang === 'ipa') {
      out.format = state.ipaFormat === 'xsampa' ? 'xsampa' : 'auto';
      out.toneRangeSt = Math.max(3.0, Math.min(20.0, 11.0 * (lp.f0Span ?? 1.0)));
    }
    return out;
  }

  async function auditionDemo(ctx, options = {}) {
    const forcePlay = Boolean(options && options.forcePlay);
    if (state.playingKind === 'demo' && isPlaying()) {
      stop();
      state.playingKind = null;
      if (!forcePlay) {
        notify();
        return;
      }
    }
    const lang = normalizeLang(state.lang);
    const meta = LANG_UI_META[lang];
    const payload = resolveDemoPayload();
    if (!payload.pinyin) {
      ctx.ui.showToast(meta.emptyToast, true);
      return;
    }
    const mySeq = ++demoPlaySeq;
    const genBefore = getPlayGeneration();
    state.busyDemo = true;
    notify();
    try {
      const res = await synthesizeUtteranceAsync(
        payload,
        buildDemoOverrides(ctx),
        { sampleRate: 24000, oversample: 4, principles: { ...DEFAULT_PRINCIPLES, ...state.labPrinciples } }
      );
      if (mySeq !== demoPlaySeq || getPlayGeneration() !== genBefore) {
        return;
      }
      state.busyDemo = false;
      state.playingKind = 'demo';
      state.playingClipTime = null;
      notify();
      await playPcm(res.pcm, res.sampleRate, (playing) => {
        if (!playing && mySeq === demoPlaySeq && state.playingKind === 'demo') {
          state.playingKind = null;
          notify();
        }
      });
    } catch {
      if (mySeq === demoPlaySeq) {
        state.busyDemo = false;
        state.playingKind = null;
        notify();
        ctx.ui.showToast(meta.errorToast, true);
      }
    }
  }

  async function sendDemoToCanvas(ctx) {
    const lang = normalizeLang(state.lang);
    const meta = LANG_UI_META[lang];
    const payload = resolveDemoPayload();
    if (!payload.pinyin) {
      ctx.ui.showToast(meta.emptyToast, true);
      return;
    }
    state.busyDemo = true;
    notify();
    try {
      await importDemoToCanvas(
        ctx,
        payload,
        buildDemoOverrides(ctx),
        { ...DEFAULT_PRINCIPLES, ...state.labPrinciples },
        (pending) => {
          state.pendingDemoWrite = pending;
        }
      );
    } catch {
      ctx.ui.showToast('生成示范音频到画布时出现异常，请重试', true);
    } finally {
      state.busyDemo = false;
      notify();
    }
  }

  async function retryPendingDemoWrite(ctx) {
    const pending = state.pendingDemoWrite;
    if (!pending) return;
    const curTabId = ctx.document.getSnapshot()?.tabId;
    if (pending.tabId && curTabId && curTabId !== pending.tabId) {
      ctx.ui.showToast('请先切换回原示范音频标签页后再补写参考标注层', true);
      return;
    }
    const res = await writeDemoReferenceTiers(ctx, pending.groundTruth, pending.duration, pending.tabId || null);
    if (res.ok) {
      state.pendingDemoWrite = null;
      ctx.ui.showToast('已补写音节、音素与声学事件三层参考标注');
      notify();
    } else if (res.reason === 'tab-mismatch') {
      ctx.ui.showToast('当前标签页与原示范音频不匹配，已取消补写以避免覆盖其他标签页', true);
    } else if (res.reason === 'read-only') {
      ctx.ui.showToast('当前仍为只读视图，请先按 E 键切换为编辑模式', true);
    } else {
      ctx.ui.showToast('写入参考标注层未完成，请确认当前标签页可编辑', true);
    }
  }

  function openLab(ctx) {
    if (state.activeModal) {
      try {
        state.activeModal.dispose();
      } catch {
        // Ignore
      }
      state.activeModal = null;
    }
    const payload = resolveDemoPayload();
    const draftsSnapshot = {};
    for (const l of ALL_LANGUAGES) {
      draftsSnapshot[l] = cloneDraft(state.draftsByLang[l] || LANG_UI_META[l].defaultDraft);
    }
    const modal = openAcousticLabModal(
      ctx,
      {
        lang: normalizeLang(state.lang),
        rawInput: state.rawInput,
        pinyin: payload.pinyin,
        text: payload.text,
        selectedPresetId: state.selectedPresetId,
        polyphoneOverrides: { ...state.polyphoneOverrides },
        draftsByLang: draftsSnapshot,
        voice: state.voice,
        toneSandhi: getToneSandhi(ctx),
        jaDevoicing: state.jaDevoicing,
        ipaFormat: state.ipaFormat,
        ...state.labParams,
        principles: { ...DEFAULT_PRINCIPLES, ...state.labPrinciples },
      },
      {
        onPendingWrite: (pending) => {
          state.pendingDemoWrite = pending;
          notify();
        },
        onStateSync: (patch) => {
          if (!patch || typeof patch !== 'object') return;
          if (patch.draftsByLang && typeof patch.draftsByLang === 'object') {
            for (const l of ALL_LANGUAGES) {
              if (patch.draftsByLang[l]) {
                state.draftsByLang[l] = cloneDraft(patch.draftsByLang[l]);
              }
            }
          }
          if (patch.lang) {
            state.lang = normalizeLang(patch.lang);
          }
          if (isSupportedVoice(patch.voice)) {
            state.voice = patch.voice;
          }
          if (typeof patch.jaDevoicing === 'boolean') {
            state.jaDevoicing = patch.jaDevoicing;
          }
          if (patch.ipaFormat === 'xsampa' || patch.ipaFormat === 'auto') {
            state.ipaFormat = patch.ipaFormat;
          }
          if (patch.rawInput !== undefined) state.rawInput = String(patch.rawInput);
          if (patch.pinyin !== undefined) state.pinyin = String(patch.pinyin);
          if (patch.text !== undefined) state.text = String(patch.text);
          if (patch.selectedPresetId !== undefined) {
            state.selectedPresetId = String(patch.selectedPresetId);
          }
          if (patch.polyphoneOverrides && typeof patch.polyphoneOverrides === 'object') {
            state.polyphoneOverrides = { ...patch.polyphoneOverrides };
          }
          const numericKeys = ['f0Scale', 'f0Span', 'rdBias', 'vtScale', 'speed', 'votBiasMs', 'nasalBias', 'f1Scale', 'f2Scale'];
          for (const k of numericKeys) {
            if (typeof patch[k] === 'number' && Number.isFinite(patch[k])) {
              state.labParams[k] = patch[k];
            }
          }
          if (patch.principles && typeof patch.principles === 'object') {
            state.labPrinciples = { ...DEFAULT_PRINCIPLES, ...patch.principles };
          }
          saveActiveDraftToLang();
          notify();
        },
        onClosed: () => {
          if (state.activeModal === modal) {
            state.activeModal = null;
          }
        },
      }
    );
    state.activeModal = modal;
  }

  async function writeQuizInitialTiers(ctx, promptText, duration, expectedTabId = null) {
    if (expectedTabId) {
      const curTabId = ctx.document.getSnapshot()?.tabId;
      if (curTabId && curTabId !== expectedTabId) {
        return { ok: false, reason: 'tab-mismatch' };
      }
    }
    const dur = Math.max(0.05, Number(duration) || 0.5);
    return ctx.document.commitMutation(
      (draft) => {
        if (expectedTabId) {
          const curTabId = ctx.document.getSnapshot()?.tabId;
          if (curTabId && curTabId !== expectedTabId) {
            return false;
          }
        }
        draft.xmin = 0;
        draft.xmax = dur;
        draft.tiers = [
          {
            kind: 'intervalTier',
            name: '题干提示',
            xmin: 0,
            xmax: dur,
            intervals: [{ xmin: 0, xmax: dur, text: promptText }],
            points: [],
          },
          {
            kind: 'intervalTier',
            name: '我的切分',
            xmin: 0,
            xmax: dur,
            intervals: [{ xmin: 0, xmax: dur, text: '' }],
            points: [],
          },
        ];
        return true;
      },
      {
        title: '创建标注练习层',
        detail: '题干提示与空白练习层',
        focusTime: 0,
        nextSelection: { kind: 'interval', tierIndex: 1, itemIndex: 0, bandIndex: 0 },
      }
    );
  }

  async function startNewPracticeQuiz(ctx) {
    if (state.busyQuiz) return;
    const lang = normalizePracticeLang(state.lang);
    const meta = LANG_UI_META[lang];
    const bankRoot = getLanguagePracticeBank(lang) || {};
    const levelKey = bankRoot[state.level] ? state.level : 'L1';
    const bank = bankRoot[levelKey];
    if (!bank || bank.length === 0) return;

    const bucket = state.practiceProgressByLang[lang] || createPracticeProgressBucket();
    state.practiceProgressByLang[lang] = bucket;

    let deck = bucket.levelDecks[levelKey];
    if (!Array.isArray(deck) || deck.length !== bank.length) {
      deck = buildShuffledQuizDeck(
        bank.length,
        (bucket.levelPassCount[levelKey] || 0) === 0,
        bucket.levelLastIndex[levelKey] ?? -1
      );
      bucket.levelDecks[levelKey] = deck;
      bucket.levelCursor[levelKey] = 0;
    }

    const pos = bucket.levelCursor[levelKey] % bank.length;
    const quizIdx = deck[pos];
    const quiz = bank[quizIdx];
    const quizIndex = pos + 1;
    const quizTotal = bank.length;

    state.tabMode = 'practice';
    state.busyQuiz = true;
    state.activeDiagIndex = -1;
    notify();

    try {
      const defVoice = ctx.storage.getSetting('defaultVoice', 'female');
      const baseOverrides = { ...(quiz.overrides || {}), lang };
      if (!isSupportedVoice(baseOverrides.voice)) {
        baseOverrides.voice = isSupportedVoice(defVoice) ? defVoice : 'female';
      }
      if (lang === 'zh') {
        baseOverrides.toneSandhi = getToneSandhi(ctx);
      } else if (lang === 'ja' && baseOverrides.devoicing === undefined) {
        baseOverrides.devoicing = state.jaDevoicing;
      }
      baseOverrides.noiseFloorDb = state.addAmbient ? -33 : null;

      const canonicalInput = String(extractPresetInput(quiz, lang) || quiz.text || '').trim();
      const displayText = String(quiz.text || canonicalInput).trim();
      const synthInput = {
        pinyin: canonicalInput,
        text: displayText,
        ...(quiz.kana ? { kana: quiz.kana } : {}),
        ...(quiz.romaji ? { romaji: quiz.romaji } : {}),
        ...(quiz.ipa ? { ipa: quiz.ipa } : {}),
      };

      const synth = await synthesizeAsync(synthInput, baseOverrides, {
        sampleRate: 44100,
        oversample: 4,
        principles: { ...DEFAULT_PRINCIPLES },
      });

      const safeTitle = String(displayText || '练习题')
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 18);
      const fileName = `标注练习_${meta.fileLangTag}_${quiz.level}_${safeTitle || '练习题'}.wav`;

      const importRes = await ctx.audio.importAudio({
        pcm: synth.pcm,
        sampleRate: synth.sampleRate,
        name: fileName,
        target: 'new-tab',
        syncBlankDuration: true,
      });

      if (!importRes || !importRes.ok) {
        ctx.ui.showToast(importRes?.error || '未能创建标注练习标签页，请重试', true);
        return;
      }

      bucket.levelLastIndex[levelKey] = quizIdx;
      if (pos + 1 >= bank.length) {
        bucket.levelPassCount[levelKey] = (bucket.levelPassCount[levelKey] || 0) + 1;
        bucket.levelCursor[levelKey] = 0;
        bucket.levelDecks[levelKey] = buildShuffledQuizDeck(bank.length, false, quizIdx);
      } else {
        bucket.levelCursor[levelKey] = pos + 1;
      }

      const tabId = importRes.tabId || ctx.document.getSnapshot()?.tabId;
      const subFromExtractor = String(extractPresetDisplaySub(quiz, lang) || '').trim();
      const markedPinyin =
        subFromExtractor || formatDisplaySub(canonicalInput, lang) || canonicalInput;
      const promptText =
        markedPinyin && markedPinyin !== displayText
          ? `${displayText} · ${markedPinyin}`
          : displayText;

      saveSession(ctx, tabId, {
        lang,
        quizId: quiz.id,
        level: quiz.level,
        quizIndex,
        quizTotal,
        title: quiz.title,
        text: displayText,
        pinyin: canonicalInput,
        markedPinyin,
        kana: quiz.kana || '',
        romaji: quiz.romaji || '',
        ipa: quiz.ipa || '',
        focusHint: quiz.focusHint,
        voice: baseOverrides.voice,
        speed: baseOverrides.speed ?? 1.0,
        devoicing: baseOverrides.devoicing,
        addAmbient: state.addAmbient,
        duration: synth.duration,
        groundTruth: synth.groundTruth,
      });
      state.gradeResultsByTab.delete(tabId);
      state.activeDiagKeyByTab.delete(tabId);
      state.diagFilterByTab.delete(tabId);
      cacheQuizAudio(tabId, synth.pcm, synth.sampleRate);

      const mutRes = await writeQuizInitialTiers(ctx, promptText, synth.duration, tabId || null);
      if (mutRes.ok) {
        state.pendingQuizInit = null;
        ctx.ui.showToast(`已出题「${displayText}」，请在「我的切分」层切出音段边界`);
      } else if (mutRes.reason === 'tab-mismatch') {
        state.pendingQuizInit = { tabId, promptText, duration: synth.duration };
        ctx.ui.showToast('检测到已切换标签页，已取消写入练习层以避免覆盖当前标签页；切回练习页后可点击「补写练习层」', true);
      } else if (mutRes.reason === 'read-only') {
        state.pendingQuizInit = { tabId, promptText, duration: synth.duration };
        ctx.ui.showToast('练习音频已载入；当前为只读视图，按 E 切换编辑模式后点击「补写练习层」');
      }
    } catch {
      ctx.ui.showToast('生成练习题时遇到异常，请重试', true);
    } finally {
      state.busyQuiz = false;
      notify();
    }
  }

  async function retryPendingQuizInit(ctx) {
    const pending = state.pendingQuizInit;
    if (!pending) return;
    const curTabId = ctx.document.getSnapshot()?.tabId;
    if (pending.tabId && curTabId && curTabId !== pending.tabId) {
      ctx.ui.showToast('请先切换回原练习题标签页后再补写练习层', true);
      return;
    }
    const res = await writeQuizInitialTiers(ctx, pending.promptText, pending.duration, pending.tabId || null);
    if (res.ok) {
      state.pendingQuizInit = null;
      ctx.ui.showToast('已创建「题干提示」与空白「我的切分」层，可以开始切分');
      notify();
    } else if (res.reason === 'tab-mismatch') {
      ctx.ui.showToast('当前标签页与原练习题不匹配，已取消补写以避免覆盖其他标签页', true);
    } else if (res.reason === 'read-only') {
      ctx.ui.showToast('当前仍为只读视图，请先按 E 键切换为编辑模式', true);
    }
  }

  async function replayCurrentQuiz(ctx) {
    if (state.playingKind === 'quiz' && isPlaying()) {
      stop();
      state.playingKind = null;
      state.playingClipTime = null;
      notify();
      return;
    }
    const snap = ctx.document.getSnapshot();
    const tabId = snap?.tabId;
    const session = getActiveTabSession(ctx);
    if (!session) {
      ctx.ui.showToast('当前标签页没有进行中的练习题，请先点击「出一道新题」', true);
      return;
    }
    state.busyQuiz = true;
    notify();
    try {
      const audioEntry = await ensureQuizAudio(ctx, tabId, session);
      state.busyQuiz = false;
      state.playingKind = 'quiz';
      state.playingClipTime = null;
      notify();
      await playPcm(audioEntry.pcm, audioEntry.sampleRate, (playing) => {
        if (!playing && state.playingKind === 'quiz') {
          state.playingKind = null;
          notify();
        }
      });
    } catch {
      state.busyQuiz = false;
      state.playingKind = null;
      state.playingClipTime = null;
      notify();
      ctx.ui.showToast('重听本题音频失败', true);
    }
  }

  async function playQuizSlice(ctx, centerSec) {
    if (!Number.isFinite(centerSec)) return;
    if (
      state.playingKind === 'clip' &&
      isPlaying() &&
      state.playingClipTime !== null &&
      Math.abs(state.playingClipTime - centerSec) < 0.002
    ) {
      stop();
      state.playingKind = null;
      state.playingClipTime = null;
      notify();
      return;
    }

    const snap = ctx.document.getSnapshot();
    const tabId = snap?.tabId;
    const session = getActiveTabSession(ctx);
    if (!session) {
      ctx.ui.showToast('当前标签页没有进行中的练习题，请先点击「出一道新题」', true);
      return;
    }

    stop();
    try {
      const audioEntry = await ensureQuizAudio(ctx, tabId, session);
      const { pcm, sampleRate } = audioEntry;
      const totalDur = pcm.length / Math.max(8000, sampleRate);
      const startSec = Math.max(0, centerSec - 0.18);
      const endSec = Math.min(totalDur, centerSec + 0.24);
      const i0 = Math.max(0, Math.floor(startSec * sampleRate));
      const i1 = Math.min(pcm.length, Math.ceil(endSec * sampleRate));
      if (i1 <= i0) return;

      const slice = applySliceEdgeFade(pcm.slice(i0, i1), sampleRate);
      const gradeEntry = tabId ? state.gradeResultsByTab.get(tabId) : null;
      ctx.ui.jumpToTime(centerSec, gradeEntry?.studentTierIdx);

      state.playingKind = 'clip';
      state.playingClipTime = centerSec;
      notify();
      await playPcm(slice, sampleRate, (playing) => {
        if (!playing && state.playingKind === 'clip') {
          state.playingKind = null;
          state.playingClipTime = null;
          notify();
        }
      });
    } catch {
      state.playingKind = null;
      state.playingClipTime = null;
      notify();
      ctx.ui.showToast('局部片段试听失败', true);
    }
  }

  async function gradeCurrentQuiz(ctx) {
    const snap = ctx.document.getSnapshot();
    const tabId = snap?.tabId;
    const session = getActiveTabSession(ctx);
    if (!session || !session.groundTruth) {
      ctx.ui.showToast('当前标签页未关联标注练习题，请先点击「出一道新题」', true);
      return;
    }

    const tiers = snap?.tg?.tiers || [];
    let studentTierIdx = tiers.findIndex(
      (t) => t.kind === 'intervalTier' && String(t.name || '').trim() === '我的切分'
    );
    if (studentTierIdx < 0) {
      // Fallback: pick first interval tier other than 题干提示 / 参考答案 / 误差提示
      studentTierIdx = tiers.findIndex(
        (t) =>
          t.kind === 'intervalTier' &&
          !['题干提示', '参考答案', '误差提示'].includes(String(t.name || '').trim())
      );
    }
    if (studentTierIdx < 0) {
      ctx.ui.showToast('未在当前画布找到「我的切分」标注层', true);
      return;
    }

    const studentTier = tiers[studentTierIdx];
    const studentIntervals = Array.isArray(studentTier.intervals)
      ? studentTier.intervals.map((iv) => ({ ...iv }))
      : [];

    const exactMs = Number(ctx.storage.getSetting('exactToleranceMs', 10)) || 10;
    const passMs = Math.max(exactMs, Number(ctx.storage.getSetting('passToleranceMs', 20)) || 20);

    const gradeResult = gradeAnnotation({
      studentIntervals,
      groundTruth: session.groundTruth,
      toleranceStrict: exactMs / 1000,
      tolerancePass: passMs / 1000,
      lang: normalizeLang(session.lang),
      level: session.level,
      speed: session.speed,
    });

    const dur = Math.max(
      0.05,
      Number(snap.tg?.xmax) || Number(session.groundTruth.duration) || 0.5
    );
    const refIntervals = normalizePhoneIntervals(session.groundTruth.phones, dur);
    const diffIntervals = buildDiffIntervals(gradeResult);

    let computedStuIdx = studentTierIdx;
    let computedGtIdx = -1;
    let computedDiffIdx = -1;

    const padIntervalsToDomain = (ivs, dMin, dMax) => {
      const list = Array.isArray(ivs) && ivs.length > 0 ? ivs.map((iv) => ({ ...iv })) : [{ xmin: dMin, xmax: dMax, text: '' }];
      if (list[0].xmin > dMin + 1e-6) {
        list.unshift({ xmin: dMin, xmax: list[0].xmin, text: '' });
      } else {
        list[0].xmin = dMin;
      }
      const last = list[list.length - 1];
      if (last.xmax < dMax - 1e-6) {
        list.push({ xmin: last.xmax, xmax: dMax, text: '' });
      } else if (last.xmax > dMax) {
        last.xmax = dMax;
      }
      return list;
    };

    const mutRes = await ctx.document.commitMutation(
      (draft) => {
        if (tabId) {
          const curTabId = ctx.document.getSnapshot()?.tabId;
          if (curTabId && curTabId !== tabId) return false;
        }
        const cleaned = (draft.tiers || []).filter(
          (t) => t.name !== '参考答案' && t.name !== '误差提示'
        );
        computedStuIdx = cleaned.findIndex(
          (t) => t.kind === 'intervalTier' && String(t.name || '').trim() === studentTier.name
        );
        if (computedStuIdx < 0) computedStuIdx = Math.max(0, cleaned.length - 1);

        let domainXmin = Number.isFinite(draft.xmin) ? Math.min(0, draft.xmin) : 0;
        let domainXmax = Math.max(dur, Number.isFinite(draft.xmax) ? draft.xmax : dur);
        for (const t of cleaned) {
          if (Number.isFinite(t.xmin) && t.xmin < domainXmin) domainXmin = t.xmin;
          if (Number.isFinite(t.xmax) && t.xmax > domainXmax) domainXmax = t.xmax;
        }
        draft.xmin = domainXmin;
        draft.xmax = domainXmax;

        const gtTier = {
          kind: 'intervalTier',
          name: '参考答案',
          xmin: domainXmin,
          xmax: domainXmax,
          intervals: padIntervalsToDomain(refIntervals, domainXmin, domainXmax),
          points: [],
        };
        const diffTier = {
          kind: 'intervalTier',
          name: '误差提示',
          xmin: domainXmin,
          xmax: domainXmax,
          intervals: padIntervalsToDomain(diffIntervals, domainXmin, domainXmax),
          points: [],
        };

        computedGtIdx = cleaned.length;
        computedDiffIdx = cleaned.length + 1;
        draft.tiers = [...cleaned, gtTier, diffTier];
        return true;
      },
      {
        title: '批改标注并写入参考答案与误差提示',
        detail: `平均误差 ${gradeResult.meanAbsErrorMs} ms，合格率 ${Math.round(gradeResult.passRate * 100)}%`,
        styleUpdater: (prevStyle) =>
          buildGradingOverlayStyle(
            prevStyle,
            computedStuIdx,
            computedGtIdx,
            computedDiffIdx,
            gradeResult,
            {
              studentTierName: studentTier.name || '我的切分',
              gtTierName: '参考答案',
              diffTierName: '误差提示',
              warnBoundaryMs: Math.max(15, gradeResult.effectiveStrictMs ?? gradeResult.toleranceStrictMs ?? 15),
              studentIntervals,
            }
          ),
      }
    );

    state.gradeResultsByTab.set(tabId, {
      gradeResult,
      studentTierIdx: computedStuIdx,
      gtTierIdx: computedGtIdx,
      readOnlyNotice: mutRes.reason === 'read-only',
    });

    const diagItems = buildPracticeDiagItems(gradeResult, computedStuIdx);
    const issueItems = diagItems.filter((it) => it.isIssue);
    const defaultFilter = issueItems.length > 0 && diagItems.length > 5 ? 'issues' : 'all';
    const firstIssue = issueItems[0] || null;
    if (tabId) {
      state.diagFilterByTab.set(tabId, defaultFilter);
      state.activeDiagKeyByTab.set(tabId, firstIssue ? firstIssue.diagKey : null);
    }
    state.activeDiagIndex = firstIssue ? diagItems.indexOf(firstIssue) : -1;
    state.tabMode = 'practice';

    if (mutRes.ok) {
      ctx.ui.showToast(
        `批改完成：平均误差 ${gradeResult.meanAbsErrorMs} 毫秒，合格率 ${Math.round(gradeResult.passRate * 100)}%`
      );
    } else if (mutRes.reason === 'read-only') {
      ctx.ui.showToast('已完成评分；当前为只读视图，按 E 切换编辑模式后再次点击「核对答案」即可在画布叠加参考层与警示线');
    }
    notify();
  }

  function disposeAll() {
    if (state.activeModal) {
      try {
        state.activeModal.dispose();
      } catch {
        // Ignore
      }
      state.activeModal = null;
    }
    demoPlaySeq++;
    disposeAudioRuntime();
    state.playingKind = null;
    state.playingClipTime = null;
    state.pendingDemoWrite = null;
    state.pendingQuizInit = null;
    state.gradeResultsByTab.clear();
    state.quizAudioCacheByTab.clear();
    state.activeDiagKeyByTab.clear();
    state.diagFilterByTab.clear();
    sessionsCache = null;
    listeners.clear();
  }

  return {
    state,
    listeners,
    notify,
    initFromSettings,
    saveActiveDraftToLang,
    setLanguage,
    getActiveTabSession,
    auditionDemo,
    sendDemoToCanvas,
    retryPendingDemoWrite,
    openLab,
    startNewPracticeQuiz,
    retryPendingQuizInit,
    replayCurrentQuiz,
    playQuizSlice,
    gradeCurrentQuiz,
    disposeAll,
  };
}

// ---------------------------------------------------------------------------
// Sidebar Panel Mount
// ---------------------------------------------------------------------------

export function mountSidebarPanel(el, ctx, ctrl) {
  installHanziResolver();
  el.innerHTML = `
    <div class="psl-root">
      <div class="psl-topbar">
        <div class="psl-seg" id="psl-mode-seg" role="tablist">
          <button type="button" class="psl-seg-btn is-active" data-mode="demo" role="tab">
            ${renderIcon('wave', 13)}<span class="psl-seg-btn-text">发音示范</span>
          </button>
          <button type="button" class="psl-seg-btn" data-mode="practice" role="tab">
            ${renderIcon('practice', 13)}<span class="psl-seg-btn-text">标注练习</span>
          </button>
        </div>
        <div class="psl-seg is-sm psl-lang-seg" id="psl-lang-seg" role="group" aria-label="语言选择">
          ${LANG_LIST.map(
            (l) => `
              <button type="button" class="psl-seg-btn ${ctrl.state.lang === l ? 'is-active' : ''}" data-lang="${l}">
                <span class="psl-seg-btn-text">${escapeHtml(LANG_UI_META[l].label)}</span>
              </button>`
          ).join('')}
        </div>
      </div>
      <div class="psl-scroll" id="psl-scroll-body"></div>
    </div>
  `;

  const modeSeg = el.querySelector('#psl-mode-seg');
  const langSeg = el.querySelector('#psl-lang-seg');
  const bodyEl = el.querySelector('#psl-scroll-body');
  let cleanupDemoBinder = null;
  let isDemoComposing = () => false;
  let pendingRenderAfterCompose = false;
  let panelDisposed = false;
  let lastPracticeTabId = null;

  function renderDemoView() {
    const s = ctrl.state;
    const lang = normalizeLang(s.lang);
    const meta = LANG_UI_META[lang];
    const presetPack = getLanguagePresets(lang);
    const presetGroups = Array.isArray(presetPack?.presets) ? presetPack.presets : [];
    const snap = ctx.document.getSnapshot();
    const showPendingWrite =
      s.pendingDemoWrite && (!s.pendingDemoWrite.tabId || s.pendingDemoWrite.tabId === snap?.tabId);
    const isDemoPlaying = s.playingKind === 'demo' && isPlaying();

    const prevInput = bodyEl.querySelector('#psl-demo-pinyin');
    const hadInputFocus = Boolean(
      prevInput && typeof document !== 'undefined' && document.activeElement === prevInput
    );
    const selStart = hadInputFocus ? prevInput.selectionStart : null;
    const selEnd = hadInputFocus ? prevInput.selectionEnd : null;

    const activeVoiceProfile = resolveVoiceProfile(s.voice);
    const isIpa = lang === 'ipa';
    const isXsampa = isIpa && s.ipaFormat === 'xsampa';
    const inputPlaceholder = isXsampa && meta.xsampaPlaceholder ? meta.xsampaPlaceholder : meta.placeholder;
    const quickSymbols = isXsampa ? XSAMPA_QUICK_SYMBOLS : IPA_QUICK_SYMBOLS;

    bodyEl.innerHTML = `
      <div class="psl-card">
        <div class="psl-card-head">
          <span class="psl-card-title">${renderIcon('wave', 14)} ${escapeHtml(meta.demoTitle)}</span>
          <span class="psl-badge-info" title="${escapeHtml(`${activeVoiceProfile.labelZh} (${activeVoiceProfile.labelEn})`)}">${escapeHtml(({ female: '标准女声', female_warm: '女中音', female_bright: '女高音', male: '标准男声', male_bright: '男高音', male_deep: '男低音' })[s.voice] || activeVoiceProfile.labelZh)}</span>
        </div>

        <div
          id="psl-demo-voice"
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
            const active = s.voice === v;
            return `<button
              type="button"
              class="psl-btn psl-btn-sm psl-btn-block ${active ? 'is-active' : ''}"
              style="padding:0 5px;gap:3px;"
              data-voice="${escapeHtml(v)}"
              aria-pressed="${active ? 'true' : 'false'}"
              title="${escapeHtml(`${vp.labelZh} (${vp.labelEn})`)}"
            >${renderIcon(vp.gender === 'male' ? 'male' : 'female', 12)}<span class="psl-btn-text">${escapeHtml(btnLabel)}</span></button>`;
          }).join('')}
        </div>

        <div class="psl-field">
          <div class="psl-field-head">
            <label class="psl-field-label" for="psl-demo-pinyin">发音内容</label>
            <span class="psl-field-sub">${escapeHtml(meta.inputSub)}</span>
          </div>
          <div class="psl-input-wrap">
            <input
              id="psl-demo-pinyin"
              class="psl-input is-lg has-clear ${isIpa ? 'is-ipa' : ''}"
              type="text"
              value="${escapeHtml(s.rawInput)}"
              placeholder="${escapeHtml(inputPlaceholder)}"
            />
            <button
              type="button"
              class="psl-input-clear"
              id="psl-demo-clear"
              title="清空输入"
              aria-label="清空输入"
              ${s.rawInput ? '' : 'hidden'}
            >${renderIcon('close', 11)}</button>
          </div>
          <div id="psl-demo-reading-preview" class="psl-hanzi-strip" hidden></div>
          ${
            isIpa
              ? `<div class="psl-ipa-bar" id="psl-demo-ipa-bar">
                  <div class="psl-ipa-bar-head">
                    <span class="psl-ipa-bar-label">快插符号</span>
                    <div class="psl-seg is-xs psl-ipa-fmt-seg" id="psl-demo-ipa-fmt" role="group" aria-label="音标格式">
                      <button type="button" class="psl-seg-btn ${!isXsampa ? 'is-active' : ''}" data-ipa-format="auto" title="国际音标 Unicode（自动识别）">
                        <span class="psl-seg-btn-text">IPA</span>
                      </button>
                      <button type="button" class="psl-seg-btn ${isXsampa ? 'is-active' : ''}" data-ipa-format="xsampa" title="X-SAMPA ASCII 转写格式">
                        <span class="psl-seg-btn-text">X-SAMPA</span>
                      </button>
                    </div>
                  </div>
                  <div class="psl-ipa-keys" id="psl-demo-ipa-keys">
                    ${quickSymbols
                      .map(
                        (sym) =>
                          `<button type="button" class="psl-ipa-key" data-insert="${escapeHtml(sym.char)}" title="${escapeHtml(sym.title)}">${escapeHtml(sym.label)}</button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </div>

        ${
          lang === 'ja'
            ? `<label class="psl-switch-row is-slim tg-switch ${s.jaDevoicing ? 'is-on' : ''}">
                <span class="psl-switch-info tg-switch-label">
                  <span class="psl-switch-title">高元音清化（i̥ / ɯ̥）</span>
                  <span class="psl-switch-desc">清辅音间及句末自动减弱声带振动</span>
                </span>
                <span class="tg-switch-ctrl">
                  <input type="checkbox" role="switch" class="tg-switch-in" id="psl-demo-devoicing" ${s.jaDevoicing ? 'checked' : ''} />
                  <span class="tg-switch-track" aria-hidden="true">
                    <span class="tg-switch-mark-i"></span>
                    <span class="tg-switch-mark-o"></span>
                    <span class="tg-switch-thumb"></span>
                  </span>
                </span>
              </label>`
            : ''
        }

        <div class="psl-btn-row is-stretch">
          <button type="button" class="psl-btn psl-btn-primary ${isDemoPlaying ? 'is-active' : ''}" id="psl-btn-audition" ${s.busyDemo ? 'disabled' : ''}>
            ${renderIcon(isDemoPlaying ? 'stop' : 'play', 13)}<span class="psl-btn-text">${isDemoPlaying ? '停止' : s.busyDemo ? '合成中…' : '试听'}</span>
          </button>
          <button type="button" class="psl-btn" id="psl-btn-to-canvas" ${s.busyDemo ? 'disabled' : ''}>
            ${renderIcon('toCanvas', 13)}<span class="psl-btn-text">生成到画布</span>
          </button>
        </div>

        <button
          type="button"
          class="psl-btn psl-btn-soft psl-btn-block"
          id="psl-btn-open-lab"
          title="打开仪表盘式声学实验室：旋钮调参、元音舌位图与声学原理对照"
        >
          ${renderIcon('lab', 14)}<span class="psl-btn-text">打开声学实验室</span>
        </button>

        ${
          showPendingWrite
            ? `<div class="psl-notice is-warn">
                <div class="psl-stack" style="flex:1;">
                  <div>当前为只读视图，按 E 切换编辑模式后可一键写入参考标注层。</div>
                  <div>
                    <button type="button" class="psl-btn psl-btn-sm" id="psl-btn-retry-demo-tiers">
                      ${renderIcon('check', 12)}<span class="psl-btn-text">补写参考标注层</span>
                    </button>
                  </div>
                </div>
              </div>`
            : ''
        }
      </div>

      <div class="psl-card">
        <div class="psl-card-head">
          <span class="psl-card-title">${renderIcon('hint', 14)} 精选教学示范词</span>
          <span class="psl-hint">点选即听</span>
        </div>
        <div class="psl-stack">
          ${presetGroups
            .map((grp) => {
              const prepared = (grp.items || []).map((item) => {
                const inputStr = String(extractPresetInput(item, lang) || item.text || '').trim();
                const rawSub = String(extractPresetDisplaySub(item, lang) || '').trim();
                const mainText = String(item.text || inputStr).trim();
                const subStr = rawSub && rawSub !== mainText ? rawSub : '';
                return { item, inputStr, mainText, subStr };
              });
              const isLongItem = (x) =>
                x.subStr.length >= 13 ||
                x.mainText.length >= 16 ||
                x.mainText.length + x.subStr.length >= 22;
              const isVeryLongItem = (x) =>
                x.subStr.length >= 15 ||
                x.mainText.length >= 19 ||
                x.mainText.length + x.subStr.length >= 26;
              const allLong = prepared.length > 0 && prepared.every(isLongItem);
              const wideIdx = !allLong ? prepared.findIndex(isVeryLongItem) : -1;
              const hasBalancedWide = wideIdx >= 0 && (prepared.length - 1) % 2 === 0;
              const gridCls = allLong
                ? 'psl-chip-grid is-single-col'
                : hasBalancedWide
                  ? 'psl-chip-grid has-wide-item'
                  : 'psl-chip-grid';
              return `
                <div class="psl-chip-group">
                  <div class="psl-chip-group-title">${escapeHtml(grp.group)}</div>
                  <div class="${gridCls}">
                    ${prepared
                      .map(
                        ({ item, inputStr, mainText, subStr }, idx) => `
                          <button
                            type="button"
                            class="psl-chip ${s.selectedPresetId === item.id ? 'is-active' : ''} ${hasBalancedWide && idx === wideIdx ? 'is-wide' : ''}"
                            data-preset-id="${escapeHtml(item.id)}"
                            data-input="${escapeHtml(inputStr)}"
                            data-text="${escapeHtml(mainText)}"
                            title="${escapeHtml(item.title || mainText)}"
                          >
                            <span class="psl-chip-hz">${escapeHtml(mainText)}</span>
                            ${subStr ? `<span class="psl-chip-py">${escapeHtml(subStr)}</span>` : ''}
                          </button>`
                      )
                      .join('')}
                  </div>
                </div>`;
            })
            .join('')}
        </div>
      </div>
    `;

    // Bind Demo events
    const voiceSeg = bodyEl.querySelector('#psl-demo-voice');
    const pinyinInput = bodyEl.querySelector('#psl-demo-pinyin');
    const clearInputBtn = bodyEl.querySelector('#psl-demo-clear');
    const readingPreviewEl = bodyEl.querySelector('#psl-demo-reading-preview');
    const ipaFmtSeg = bodyEl.querySelector('#psl-demo-ipa-fmt');
    const ipaKeysWrap = bodyEl.querySelector('#psl-demo-ipa-keys');
    const devoicingToggle = bodyEl.querySelector('#psl-demo-devoicing');
    const btnAudition = bodyEl.querySelector('#psl-btn-audition');
    const btnToCanvas = bodyEl.querySelector('#psl-btn-to-canvas');
    const btnOpenLab = bodyEl.querySelector('#psl-btn-open-lab');
    const btnRetryDemo = bodyEl.querySelector('#psl-btn-retry-demo-tiers');

    voiceSeg?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-voice]');
      if (!btn || !btn.dataset.voice) return;
      s.voice = isSupportedVoice(btn.dataset.voice) ? btn.dataset.voice : 'female';
      render();
    });

    ipaFmtSeg?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.psl-seg-btn');
      if (!btn || !btn.dataset.ipaFormat) return;
      const nextFmt = btn.dataset.ipaFormat === 'xsampa' ? 'xsampa' : 'auto';
      if (nextFmt === s.ipaFormat) return;
      s.ipaFormat = nextFmt;
      render();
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

    devoicingToggle?.addEventListener('change', () => {
      s.jaDevoicing = Boolean(devoicingToggle.checked);
      render();
    });

    const utteranceCtrl = bindUtteranceControls({
      inputEl: pinyinInput,
      clearBtnEl: clearInputBtn,
      previewEl: readingPreviewEl,
      compact: false,
      getLang: () => s.lang,
      getState: () => s,
      setState: (patch) => {
        Object.assign(s, patch);
      },
      onChange: ({ reason }) => {
        if (reason === 'input' || reason === 'clear') {
          s.selectedPresetId = '';
          bodyEl.querySelectorAll('.psl-chip.is-active').forEach((c) => c.classList.remove('is-active'));
        }
        ctrl.saveActiveDraftToLang();
      },
      onEnter: () => {
        void ctrl.auditionDemo(ctx, { forcePlay: true });
      },
      onCompositionEnd: () => {
        if (pendingRenderAfterCompose && !panelDisposed) {
          pendingRenderAfterCompose = false;
          render();
        }
      },
      isDisposed: () => panelDisposed,
    });
    utteranceCtrl.syncFromState();
    cleanupDemoBinder = () => utteranceCtrl.dispose();
    isDemoComposing = () => utteranceCtrl.isComposing();

    if (hadInputFocus && pinyinInput) {
      pinyinInput.focus({ preventScroll: true });
      if (typeof selStart === 'number' && typeof selEnd === 'number') {
        try {
          pinyinInput.setSelectionRange(selStart, selEnd);
        } catch {
          // Ignore unsupported selection restore
        }
      }
    }

    btnAudition?.addEventListener('click', () => void ctrl.auditionDemo(ctx));
    btnToCanvas?.addEventListener('click', () => void ctrl.sendDemoToCanvas(ctx));
    btnOpenLab?.addEventListener('click', () => ctrl.openLab(ctx));
    btnRetryDemo?.addEventListener('click', () => void ctrl.retryPendingDemoWrite(ctx));

    bodyEl.querySelectorAll('.psl-chip[data-preset-id]').forEach((chip) => {
      chip.addEventListener('click', () => {
        const nextInput = chip.dataset.input || '';
        s.selectedPresetId = chip.dataset.presetId || '';
        s.rawInput = nextInput;
        s.pinyin = nextInput;
        s.text = chip.dataset.text || '';
        s.polyphoneOverrides = {};
        if (lang === 'ipa') {
          s.ipaFormat = 'auto';
        }
        ctrl.saveActiveDraftToLang();
        render();
        void ctrl.auditionDemo(ctx, { forcePlay: true });
      });
    });
  }

  function renderPracticeView() {
    const s = ctrl.state;
    const snap = ctx.document.getSnapshot();
    const tabId = snap?.tabId;
    const isSameTab = Boolean(tabId && lastPracticeTabId === tabId);
    const prevBodyScroll = isSameTab ? bodyEl.scrollTop : 0;
    const prevDiagListEl = isSameTab ? bodyEl.querySelector('#psl-diag-list') : null;
    const prevDiagScroll = prevDiagListEl ? prevDiagListEl.scrollTop : 0;
    const prevDetailsOpen = new Map();
    if (isSameTab) {
      bodyEl.querySelectorAll('details[data-details-key]').forEach((el) => {
        const k = el.getAttribute('data-details-key');
        if (k) prevDetailsOpen.set(k, Boolean(el.open));
      });
    }
    lastPracticeTabId = tabId || null;

    const session = ctrl.getActiveTabSession(ctx);
    const gradeEntry = tabId ? s.gradeResultsByTab.get(tabId) : null;
    const showPendingQuizInit =
      s.pendingQuizInit && (!s.pendingQuizInit.tabId || s.pendingQuizInit.tabId === tabId);
    const isQuizPlaying = s.playingKind === 'quiz' && isPlaying();

    const levelLabels = { L1: '入门', L2: '进阶', L3: '综合' };

    let gradingHtml = '';
    let diagItems = [];
    if (gradeEntry && gradeEntry.gradeResult) {
      const g = gradeEntry.gradeResult;
      const exactPct = Math.round(g.strictRate * 100);
      const passPct = Math.round(g.passRate * 100);
      const effStrictMs = g.effectiveStrictMs ?? g.toleranceStrictMs ?? 10;
      const effPassMs = g.effectivePassMs ?? g.tolerancePassMs ?? 20;
      const fmtTolMs = (v) => (Number.isInteger(v) ? String(v) : String(Number(v.toFixed(1))));
      const activeLevel = g.level || session?.level || null;
      const toleranceHintText =
        activeLevel === 'L3'
          ? `综合模式放宽标准：精准 ≤${fmtTolMs(effStrictMs)} ms · 合格 ≤${fmtTolMs(effPassMs)} ms`
          : `标准：精准 ≤${fmtTolMs(effStrictMs)} ms · 合格 ≤${fmtTolMs(effPassMs)} ms`;
      const toleranceHintTitle =
        activeLevel === 'L3'
          ? '综合模式针对连续语流适当放宽；鼻尾、流音、浊塞音、清化元音与元音过渡等边界还会额外宽容'
          : activeLevel === 'L2'
            ? '进阶模式已针对双音节连读微幅放宽，并给予协同过渡边界额外宽容'
            : '当前按设置中的精准与合格容差判定';
      const errClass =
        g.matchedCount === 0
          ? 'is-err'
          : g.meanAbsErrorMs <= effStrictMs
            ? 'is-ok'
            : g.meanAbsErrorMs <= effPassMs
              ? 'is-warn'
              : 'is-err';
      const exactClass = exactPct >= 80 ? 'is-ok' : exactPct >= 50 ? 'is-warn' : 'is-err';
      const passClass = passPct >= 85 ? 'is-ok' : passPct >= 60 ? 'is-warn' : 'is-err';

      diagItems = buildPracticeDiagItems(g, gradeEntry.studentTierIdx);
      const issueCount = diagItems.filter((it) => it.isIssue).length;
      const savedFilter = tabId ? s.diagFilterByTab.get(tabId) : null;
      const defaultFilter = issueCount > 0 && diagItems.length > 5 ? 'issues' : 'all';
      const effectiveFilter =
        issueCount === 0 ? 'all' : savedFilter === 'issues' || savedFilter === 'all' ? savedFilter : defaultFilter;
      const visibleItems =
        effectiveFilter === 'issues' ? diagItems.filter((it) => it.isIssue) : diagItems;

      const activeDiagKey = tabId && s.activeDiagKeyByTab.has(tabId)
        ? s.activeDiagKeyByTab.get(tabId)
        : null;
      const noticeTone = g.stars >= 4 ? 'is-ok' : g.stars === 3 ? 'is-warn' : 'is-err';

      gradingHtml = `
        <div class="psl-card">
          <div class="psl-card-head">
            <span class="psl-card-title">${renderIcon('grade', 14)} 批改结果与诊断</span>
            <span class="${g.stars >= 4 ? 'psl-badge-ok' : g.stars === 3 ? 'psl-badge-warn' : 'psl-badge-err'}">${g.score} 分</span>
          </div>

          <div class="psl-score-strip">
            <div class="psl-score-cell ${errClass}">
              <span class="psl-score-val">${g.matchedCount > 0 ? `${g.meanAbsErrorMs} ms` : '--'}</span>
              <span class="psl-score-label">平均误差</span>
            </div>
            <div class="psl-score-cell ${exactClass}">
              <span class="psl-score-val">${exactPct}%</span>
              <span class="psl-score-label">精准率</span>
            </div>
            <div class="psl-score-cell ${passClass}">
              <span class="psl-score-val">${passPct}%</span>
              <span class="psl-score-label">合格率</span>
            </div>
          </div>

          <div class="psl-hint" title="${escapeHtml(toleranceHintTitle)}">${escapeHtml(g.evaluationMode || '声学边界切分精测（时间轴对齐）')} · ${escapeHtml(toleranceHintText)}</div>

          <div class="psl-notice ${noticeTone}">
            <div class="psl-stack" style="gap:4px;">
              <span>${escapeHtml(g.summary)}</span>
              ${
                g.topMistakeSummary
                  ? `<span class="psl-coach-priority">${escapeHtml(g.topMistakeSummary)}</span>`
                  : ''
              }
            </div>
          </div>

          ${
            g.biasDiagnosis
              ? `<div class="psl-bias-callout">
                  <span class="psl-bias-tag">习惯偏移提醒</span>
                  <span>${escapeHtml(g.biasDiagnosis)}</span>
                </div>`
              : ''
          }

          ${
            gradeEntry.readOnlyNotice
              ? `<div class="psl-notice is-warn">当前为只读视图，按 E 切换编辑模式后再次点击「核对答案」，即可在画布写入参考答案层与警示虚线。</div>`
              : ''
          }

          <div class="psl-diag-head">
            <div class="psl-diag-head-left">
              <span class="psl-section-label">逐边界错因复盘</span>
              <span class="psl-mono psl-hint">${g.matchedCount}/${g.totalRef} 匹配</span>
            </div>
            ${
              diagItems.length > 0
                ? `<div class="psl-seg is-xs psl-diag-filter" id="psl-diag-filter" role="group" aria-label="错因筛选">
                    <button type="button" class="psl-seg-btn ${effectiveFilter === 'issues' ? 'is-active' : ''}" data-diag-filter="issues" ${issueCount === 0 ? 'disabled' : ''}>
                      <span class="psl-seg-btn-text">仅看问题 (${issueCount})</span>
                    </button>
                    <button type="button" class="psl-seg-btn ${effectiveFilter === 'all' ? 'is-active' : ''}" data-diag-filter="all">
                      <span class="psl-seg-btn-text">全部边界</span>
                    </button>
                  </div>`
                : ''
            }
          </div>

          <div class="psl-diag-list" id="psl-diag-list">
            ${visibleItems
              .map((item) => {
                const origIdx = diagItems.indexOf(item);
                const isExpanded = activeDiagKey === item.diagKey;
                const isClipPlayingHere =
                  s.playingKind === 'clip' &&
                  isPlaying() &&
                  s.playingClipTime !== null &&
                  Math.abs(s.playingClipTime - item.jumpTime) < 0.002;
                const fixToneCls =
                  item.status === 'strict'
                    ? 'is-ok'
                    : item.status === 'pass'
                      ? 'is-warn'
                      : 'is-err';
                const reasonLabel = item.status === 'strict' ? '切分判定' : '错在哪里';
                return `
                  <div class="psl-diag-entry is-${item.tone} ${isExpanded ? 'is-expanded' : ''}">
                    <button
                      type="button"
                      class="psl-diag-item ${isExpanded ? 'is-active' : ''}"
                      data-diag-key="${escapeHtml(item.diagKey)}"
                      data-diag-idx="${origIdx}"
                      data-jump-time="${item.jumpTime}"
                      data-jump-tier="${item.tierIndex}"
                      aria-expanded="${isExpanded ? 'true' : 'false'}"
                    >
                      <span class="psl-diag-main">
                        <span class="psl-diag-title">${renderIcon(item.iconName, 13)} ${escapeHtml(item.title)}</span>
                        <span class="psl-diag-sub">${escapeHtml(item.sub)}</span>
                      </span>
                      <span class="psl-diag-right">
                        <span class="${item.badgeCls}">${escapeHtml(item.badgeTxt)}</span>
                        ${renderIcon('jump', 12)}
                      </span>
                    </button>
                    ${
                      isExpanded
                        ? `<div class="psl-diag-detail">
                            <div class="psl-diag-detail-row">
                              <span class="psl-diag-k">${reasonLabel}</span>
                              <span class="psl-diag-v">${escapeHtml(item.diagnosis)}</span>
                            </div>
                            <div class="psl-diag-detail-row">
                              <span class="psl-diag-k">看图线索</span>
                              <span class="psl-diag-v">${escapeHtml(item.visualCue)}</span>
                            </div>
                            <div class="psl-diag-detail-actions">
                              <span class="psl-diag-fix-badge ${fixToneCls}">${escapeHtml(item.fixAction)}</span>
                              <button
                                type="button"
                                class="psl-btn psl-btn-sm psl-btn-soft psl-clip-play-btn ${isClipPlayingHere ? 'is-active' : ''}"
                                data-clip-time="${item.jumpTime}"
                                title="跳转并试听该边界前后约 0.4 秒声学细节"
                              >
                                ${renderIcon(isClipPlayingHere ? 'stop' : 'play', 12)}<span class="psl-btn-text">${isClipPlayingHere ? '停止片段' : '听这附近'}</span>
                              </button>
                            </div>
                          </div>`
                        : ''
                    }
                  </div>`;
              })
              .join('')}
          </div>

          ${
            g.categoryFeedback && g.categoryFeedback.length > 0
              ? `<details class="psl-guide-card psl-advice-details" data-details-key="advice">
                  <summary class="psl-guide-summary">声学纠偏建议（${g.categoryFeedback.length} 类）</summary>
                  <ul class="psl-advice-list psl-advice-list-compact">
                    ${g.categoryFeedback
                      .map(
                        (fb) =>
                          `<li><strong>${escapeHtml(fb.title)}：</strong>${escapeHtml(fb.advice)}</li>`
                      )
                      .join('')}
                  </ul>
                </details>`
              : ''
          }
        </div>
      `;
    }

    const activeLang = normalizePracticeLang(s.lang);
    const activeMeta = LANG_UI_META[activeLang];
    const activeBankRoot = getLanguagePracticeBank(activeLang) || {};
    const targetGuide = session ? resolveTargetGuide(session.groundTruth) : null;
    const bankCount = (activeBankRoot[s.level] || activeBankRoot.L1 || []).length;
    const activeLevelLabel = levelLabels[s.level] || '入门';
    const settingsBadgeText = `${activeMeta.badgePrefix}${activeLevelLabel} · ${bankCount}题`;

    const sessionLang = session ? normalizePracticeLang(session.lang) : activeLang;
    const sessionMeta = LANG_UI_META[sessionLang];
    const sessionLevelLabel = session ? levelLabels[session.level] || session.level : '';
    const sessionBadgeText =
      session &&
      Number.isFinite(session.quizIndex) &&
      Number.isFinite(session.quizTotal) &&
      session.quizTotal > 0
        ? `${sessionMeta.badgePrefix}${sessionLevelLabel} ${session.quizIndex}/${session.quizTotal}`
        : `${sessionMeta.badgePrefix}${sessionLevelLabel}`;
    const sessionSubText = session
      ? String(session.markedPinyin || formatDisplaySub(session.pinyin, sessionLang) || '').trim()
      : '';

    bodyEl.innerHTML = `
      <div class="psl-card">
        <div class="psl-card-head">
          <span class="psl-card-title">${renderIcon('practice', 14)} 标注训练设置</span>
          <span class="psl-badge-muted">${escapeHtml(settingsBadgeText)}</span>
        </div>

        <div class="psl-seg is-sm" id="psl-level-seg" role="group" aria-label="练习难度">
          <button type="button" class="psl-seg-btn ${s.level === 'L1' ? 'is-active' : ''}" data-level="L1">
            <span class="psl-seg-btn-text">入门</span>
          </button>
          <button type="button" class="psl-seg-btn ${s.level === 'L2' ? 'is-active' : ''}" data-level="L2">
            <span class="psl-seg-btn-text">进阶</span>
          </button>
          <button type="button" class="psl-seg-btn ${s.level === 'L3' ? 'is-active' : ''}" data-level="L3">
            <span class="psl-seg-btn-text">综合</span>
          </button>
        </div>

        <label class="psl-switch-row tg-switch ${s.addAmbient ? 'is-on' : ''}">
          <span class="psl-switch-info tg-switch-label">
            <span class="psl-switch-title">加入轻度环境声</span>
            <span class="psl-switch-desc">叠加轻微教室背景声，锻炼抗干扰识图</span>
          </span>
          <span class="tg-switch-ctrl">
            <input type="checkbox" role="switch" class="tg-switch-in" id="psl-ambient-toggle" ${s.addAmbient ? 'checked' : ''} />
            <span class="tg-switch-track" aria-hidden="true">
              <span class="tg-switch-mark-i"></span>
              <span class="tg-switch-mark-o"></span>
              <span class="tg-switch-thumb"></span>
            </span>
          </span>
        </label>

        <button type="button" class="psl-btn psl-btn-primary psl-btn-block" id="psl-btn-new-quiz" ${s.busyQuiz ? 'disabled' : ''}>
          ${renderIcon('newQuiz', 13)}<span class="psl-btn-text">${s.busyQuiz ? '正在生成练习题…' : '出一道新题'}</span>
        </button>
      </div>

      ${
        session
          ? `<div class="psl-quiz-card">
              <div class="psl-quiz-head">
                <span class="psl-card-title">${renderIcon('hint', 14)} 当前练习题</span>
                <span class="psl-badge-info">${escapeHtml(sessionBadgeText)}</span>
              </div>

              <div class="psl-quiz-prompt">
                <div class="psl-quiz-hz">${escapeHtml(session.text)}</div>
                ${
                  sessionSubText && sessionSubText !== session.text
                    ? `<div class="psl-quiz-py">${escapeHtml(sessionSubText)}</div>`
                    : ''
                }
                <div class="psl-quiz-goal">${escapeHtml(session.focusHint || '')}</div>
              </div>

              ${
                targetGuide
                  ? `<div class="psl-target-guide" id="psl-target-guide">
                      <div class="psl-target-guide-head">
                        ${renderIcon('check', 12)}<span>${escapeHtml(targetGuide.summary)}</span>
                      </div>
                      <div class="psl-target-blocks">
                        ${targetGuide.segments
                          .map(
                            (seg) =>
                              `<span class="psl-target-block ${roleToBlockClass(seg.role, seg.label)}">${escapeHtml(seg.label)}</span>`
                          )
                          .join('')}
                      </div>
                    </div>`
                  : ''
              }

              ${
                snap?.mode === 'read'
                  ? `<div class="psl-notice is-warn">
                      <span>当前处于「只读模式」，无法划选或插边界——请先按 <kbd class="psl-kbd">E</kbd> 键切换为「编辑模式」。</span>
                    </div>`
                  : ''
              }

              <details class="psl-guide-card" data-details-key="guide" open>
                <summary class="psl-guide-summary">新手切分引导</summary>
                <div class="psl-guide-steps">
                  <div>① 在「编辑模式」（按 <kbd class="psl-kbd">E</kbd> 切换）下，直接<strong>横向拖拽</strong>第 2 层「我的切分」的空白区间即可划出音段；</div>
                  <div>② 也可在上方语谱图框选后按 <kbd class="psl-kbd">I</kbd> 落区间，或按住 <kbd class="psl-kbd">Shift</kbd> 单击「我的切分」插入边界（播放时按 <kbd class="psl-kbd">B</kbd> 可在红线处打点）；</div>
                  <div>③ ${escapeHtml(sessionMeta.guideStep3)}</div>
                </div>
              </details>

              ${
                showPendingQuizInit
                  ? `<div class="psl-notice is-warn">
                      <div class="psl-stack" style="flex:1;">
                        <div>当前为只读视图，按 E 切换编辑模式后可补写练习层。</div>
                        <div>
                          <button type="button" class="psl-btn psl-btn-sm" id="psl-btn-retry-quiz-init">
                            ${renderIcon('check', 12)}<span class="psl-btn-text">补写练习层</span>
                          </button>
                        </div>
                      </div>
                    </div>`
                  : ''
              }

              <div class="psl-btn-row is-stretch">
                <button type="button" class="psl-btn psl-btn-primary" id="psl-btn-grade" ${s.busyQuiz ? 'disabled' : ''}>
                  ${renderIcon('grade', 13)}<span class="psl-btn-text">核对答案</span>
                </button>
                <button type="button" class="psl-btn ${isQuizPlaying ? 'is-active' : ''}" id="psl-btn-replay" ${s.busyQuiz ? 'disabled' : ''}>
                  ${renderIcon(isQuizPlaying ? 'stop' : 'play', 13)}<span class="psl-btn-text">${isQuizPlaying ? '停止' : '重听本题'}</span>
                </button>
              </div>
            </div>`
          : `<div class="psl-empty">
              ${renderIcon('practice', 20)}
              <div>${escapeHtml(activeMeta.practiceEmptyHint)}</div>
            </div>`
      }

      ${gradingHtml}
    `;

    if (isSameTab) {
      bodyEl.querySelectorAll('details[data-details-key]').forEach((el) => {
        const k = el.getAttribute('data-details-key');
        if (k && prevDetailsOpen.has(k)) {
          el.open = Boolean(prevDetailsOpen.get(k));
        }
      });
      bodyEl.scrollTop = prevBodyScroll;
      const nextDiagListEl = bodyEl.querySelector('#psl-diag-list');
      if (nextDiagListEl && prevDiagScroll > 0) {
        nextDiagListEl.scrollTop = prevDiagScroll;
      }
    }

    // Bind Practice events
    const levelSeg = bodyEl.querySelector('#psl-level-seg');
    const ambientToggle = bodyEl.querySelector('#psl-ambient-toggle');
    const btnNewQuiz = bodyEl.querySelector('#psl-btn-new-quiz');
    const btnGrade = bodyEl.querySelector('#psl-btn-grade');
    const btnReplay = bodyEl.querySelector('#psl-btn-replay');
    const btnRetryQuizInit = bodyEl.querySelector('#psl-btn-retry-quiz-init');
    const diagFilterSeg = bodyEl.querySelector('#psl-diag-filter');
    const diagList = bodyEl.querySelector('#psl-diag-list');

    levelSeg?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.psl-seg-btn');
      if (!btn || !btn.dataset.level) return;
      s.level = btn.dataset.level;
      render();
    });

    ambientToggle?.addEventListener('change', () => {
      s.addAmbient = ambientToggle.checked;
      render();
    });

    btnNewQuiz?.addEventListener('click', () => void ctrl.startNewPracticeQuiz(ctx));
    btnGrade?.addEventListener('click', () => void ctrl.gradeCurrentQuiz(ctx));
    btnReplay?.addEventListener('click', () => void ctrl.replayCurrentQuiz(ctx));
    btnRetryQuizInit?.addEventListener('click', () => void ctrl.retryPendingQuizInit(ctx));

    diagFilterSeg?.addEventListener('click', (ev) => {
      const btn = ev.target.closest('.psl-seg-btn');
      if (!btn || btn.disabled || !btn.dataset.diagFilter || !tabId) return;
      const nextFilter = btn.dataset.diagFilter === 'issues' ? 'issues' : 'all';
      s.diagFilterByTab.set(tabId, nextFilter);
      if (nextFilter === 'issues') {
        const curKey = s.activeDiagKeyByTab.get(tabId);
        const curItem = diagItems.find((it) => it.diagKey === curKey);
        if (!curItem || !curItem.isIssue) {
          const firstIssue = diagItems.find((it) => it.isIssue);
          s.activeDiagKeyByTab.set(tabId, firstIssue ? firstIssue.diagKey : null);
        }
      }
      render();
    });

    diagList?.addEventListener('click', (ev) => {
      const clipBtn = ev.target.closest('.psl-clip-play-btn');
      if (clipBtn) {
        const clipTime = Number(clipBtn.dataset.clipTime);
        if (Number.isFinite(clipTime)) {
          void ctrl.playQuizSlice(ctx, clipTime);
        }
        return;
      }

      const itemBtn = ev.target.closest('.psl-diag-item');
      if (!itemBtn) return;
      const diagKey = itemBtn.dataset.diagKey || '';
      const t = Number(itemBtn.dataset.jumpTime);
      const tierIdx = Number(itemBtn.dataset.jumpTier);
      const curKey = tabId ? s.activeDiagKeyByTab.get(tabId) : null;
      const nextKey = curKey === diagKey ? null : diagKey;
      if (tabId) {
        s.activeDiagKeyByTab.set(tabId, nextKey);
      }
      s.activeDiagIndex = nextKey ? Number(itemBtn.dataset.diagIdx) : -1;
      if (Number.isFinite(t)) {
        ctx.ui.jumpToTime(t, Number.isFinite(tierIdx) && tierIdx >= 0 ? tierIdx : undefined);
      }
      render();
    });
  }

  function render() {
    if (panelDisposed) return;
    if (
      ctrl.state.tabMode === 'demo' &&
      isDemoComposing() &&
      bodyEl.querySelector('#psl-demo-pinyin')
    ) {
      pendingRenderAfterCompose = true;
      return;
    }
    pendingRenderAfterCompose = false;
    if (cleanupDemoBinder) {
      cleanupDemoBinder();
      cleanupDemoBinder = null;
    }
    isDemoComposing = () => false;

    modeSeg.querySelectorAll('.psl-seg-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === ctrl.state.tabMode);
    });
    const isPractice = ctrl.state.tabMode === 'practice';
    const visibleActiveLang = isPractice
      ? normalizePracticeLang(ctrl.state.lang)
      : normalizeLang(ctrl.state.lang);
    langSeg?.classList.toggle('is-practice', isPractice);
    langSeg?.querySelectorAll('.psl-seg-btn').forEach((btn) => {
      btn.hidden = isPractice && btn.dataset.lang === 'ipa';
      btn.classList.toggle('is-active', btn.dataset.lang === visibleActiveLang);
    });
    if (isPractice) {
      renderPracticeView();
    } else {
      renderDemoView();
    }
  }

  modeSeg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.psl-seg-btn');
    if (!btn || !btn.dataset.mode) return;
    ctrl.state.tabMode = btn.dataset.mode === 'practice' ? 'practice' : 'demo';
    render();
  });

  langSeg?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.psl-seg-btn');
    if (!btn || !btn.dataset.lang) return;
    ctrl.setLanguage(btn.dataset.lang);
  });

  ctrl.listeners.add(render);
  const docSub = ctx.document.onDidChange(() => {
    render();
  });

  render();

  return () => {
    panelDisposed = true;
    if (cleanupDemoBinder) {
      cleanupDemoBinder();
      cleanupDemoBinder = null;
    }
    ctrl.listeners.delete(render);
    try {
      docSub?.dispose();
    } catch {
      // Ignore
    }
  };
}

// ---------------------------------------------------------------------------
// Declarative Top Ribbon Groups
// ---------------------------------------------------------------------------

export function buildRibbonGroups(ctx, ctrl) {
  const hasActiveQuiz = Boolean(ctrl.getActiveTabSession(ctx));
  const langLabel = LANG_UI_META[normalizeLang(ctrl.state.lang)].label;

  return [
    {
      id: 'psl-demo-group',
      label: '发音示范',
      controls: [
        {
          id: 'psl-ribbon-speak',
          kind: 'big-button',
          label: '试听示范',
          title: `立即试听当前输入的${langLabel}示范发音`,
          iconSvg: RIBBON_ICONS.speak,
          active: ctrl.state.playingKind === 'demo' && isPlaying(),
          onClick: () => ctrl.auditionDemo(ctx),
        },
        {
          id: 'psl-ribbon-to-canvas',
          kind: 'small-button',
          label: '生成到画布',
          title: '合成高保真示范音频导入新标签页并写入三层参考标注',
          iconSvg: RIBBON_ICONS.toCanvas,
          onClick: () => ctrl.sendDemoToCanvas(ctx),
        },
        {
          id: 'psl-ribbon-lab',
          kind: 'small-button',
          label: '声学实验室',
          title: '打开仪表盘式声学实验室：旋钮调参、元音舌位图与声学原理对照',
          iconSvg: RIBBON_ICONS.lab,
          onClick: () => ctrl.openLab(ctx),
        },
      ],
    },
    {
      id: 'psl-practice-group',
      label: '标注练习',
      controls: [
        {
          id: 'psl-ribbon-new-quiz',
          kind: 'big-button',
          label: '出一道新题',
          title: '按当前难度合成练习音频并创建空白切分层',
          iconSvg: RIBBON_ICONS.quiz,
          onClick: () => ctrl.startNewPracticeQuiz(ctx),
        },
        {
          id: 'psl-ribbon-grade',
          kind: 'small-button',
          label: '核对答案',
          title: '核对当前标签页「我的切分」层，生成参考答案、误差提示与语谱图警示线',
          iconSvg: RIBBON_ICONS.grade,
          disabled: !hasActiveQuiz,
          onClick: () => ctrl.gradeCurrentQuiz(ctx),
        },
      ],
    },
  ];
}
