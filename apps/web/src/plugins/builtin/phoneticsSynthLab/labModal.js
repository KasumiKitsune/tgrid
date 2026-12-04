/**
 * Phonetics Synth Lab — Interactive 3-Column Acoustic Laboratory Modal
 *
 * Renders inside ctx.ui.openModal(...) using .psl-* design tokens from style.css.
 * Zero CS jargon in visible copy; pure phonetics terminology for teachers & students.
 */

import { DEFAULT_PRINCIPLES } from 'klatt-lf-synth/dsp';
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
import { synthesizeAsync, playPcm, stop, isPlaying } from 'klatt-lf-synth/browser';
import { renderIcon } from './icons.js';

installHanziResolver();

const VISIBLE_LANGUAGES = SUPPORTED_LANGUAGES.filter((l) => l === 'zh' || l === 'ja' || l === 'en');
const LANG_LIST = VISIBLE_LANGUAGES.length > 0 ? VISIBLE_LANGUAGES : ['zh', 'ja', 'en'];

function normalizeLang(lang) {
  return lang === 'ja' || lang === 'en' ? lang : 'zh';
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
});

const CURATED_LAB_PRESET_IDS = Object.freeze({
  zh: ['ba-pa', 'tian-qian', 'si-shi-xi', 'ni-hao', 'ban-bang', 'shuang-lv'],
  ja: ['ja-u-contrast', 'ja-kite-kitte', 'ja-ame-pair', 'ja-kaki-gaki', 'ja-fu-hi-ha', 'ja-devoicing-trio'],
  en: ['en-sheep-ship', 'en-pat-bat-spy', 'en-think-sink-fink', 'en-light-right', 'en-bait-bite-boy', 'en-banana-support'],
});

function getLabQuickExamples(lang) {
  const normLang = normalizeLang(lang);
  const presetPack = getLanguagePresets(normLang);
  const groups = Array.isArray(presetPack?.presets) ? presetPack.presets : [];
  const allItems = [];
  const byId = new Map();
  for (const grp of groups) {
    for (const item of grp?.items || []) {
      if (!item) continue;
      allItems.push(item);
      if (item.id) byId.set(item.id, item);
    }
  }

  const picked = [];
  const seen = new Set();
  for (const id of CURATED_LAB_PRESET_IDS[normLang] || []) {
    const found = byId.get(id);
    if (found && !seen.has(found)) {
      picked.push(found);
      seen.add(found);
    }
  }
  if (picked.length < 6) {
    for (const grp of groups) {
      if (picked.length >= 6) break;
      const first = (grp?.items || []).find((it) => it && !seen.has(it));
      if (first) {
        picked.push(first);
        seen.add(first);
      }
    }
  }
  if (picked.length < 6) {
    for (const item of allItems) {
      if (picked.length >= 6) break;
      if (!seen.has(item)) {
        picked.push(item);
        seen.add(item);
      }
    }
  }

  return picked.slice(0, 6).map((item) => {
    const input = String(extractPresetInput(item, normLang) || item.text || '').trim();
    const rawSub = String(extractPresetDisplaySub(item, normLang) || '').trim();
    const text = String(item.text || input).trim();
    const sub = rawSub && rawSub !== text ? rawSub : '';
    return {
      id: String(item.id || ''),
      text,
      input,
      sub,
      title: String(item.title || text),
    };
  });
}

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
  const synth = await synthesizeAsync(inputObj, { ...overrides, lang }, {
    sampleRate: 44100,
    oversample: 4,
    principles,
  });

  const cleanTag = String(inputObj?.text || inputObj?.pinyin || '示范音频')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const voiceTag = overrides?.voice === 'male' ? '男声' : '女声';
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
  };
  if (initial?.draftsByLang && typeof initial.draftsByLang === 'object') {
    for (const l of ['zh', 'ja', 'en']) {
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
    voice: initial?.voice === 'male' ? 'male' : 'female',
    toneSandhi: initial?.toneSandhi !== false,
    jaDevoicing: initial?.jaDevoicing !== false,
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
});

export function getLanguageF0RefBase(lang, voice) {
  const entry = LANG_F0_REF_BASE[normalizeLang(lang)] || LANG_F0_REF_BASE.zh;
  return voice === 'male' ? entry.male : entry.female;
}

function getKnobDefs(voice, lang = 'zh') {
  const baseF0 = getLanguageF0RefBase(lang, voice);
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
      format: (v) => `${Math.round(baseF0 * v)} Hz`,
    },
    {
      key: 'f0Span',
      label: '调域宽窄',
      sub: '声调起伏幅度',
      min: 0.50,
      max: 1.60,
      step: 0.05,
      defaultVal: 1.0,
      bipolar: false,
      decimals: 2,
      format: (v) => `${Math.round(v * 100)}%`,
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
      format: (v) => `${v.toFixed(2)}×`,
    },
    {
      key: 'votBiasMs',
      label: '送气 VOT',
      sub: '清塞音与塞擦音送气微调',
      min: -25,
      max: 35,
      step: 1,
      defaultVal: 0,
      bipolar: true,
      decimals: 0,
      format: (v) => formatVotText(v),
    },
    {
      key: 'nasalBias',
      label: '鼻音耦合',
      sub: '软腭开启与鼻腔共鸣',
      min: -0.30,
      max: 0.40,
      step: 0.05,
      defaultVal: 0.0,
      bipolar: true,
      decimals: 2,
      format: (v) => formatNasalText(v),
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
});

function drawVowelCanvas(canvas, state) {
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const cssW = Math.max(240, canvas.clientWidth || 326);
  const cssH = 220;
  const pxW = Math.round(cssW * dpr);
  const pxH = Math.round(cssH * dpr);
  canvas.style.width = '100%';
  canvas.style.height = `${cssH}px`;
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
  const spec = VOWEL_SPACE_SPECS[lang] || VOWEL_SPACE_SPECS.zh;
  const fe = getLanguageFrontend(lang);
  const formants = fe?.vowelFormants || {};
  const table = formants[state.voice] || formants.female || {};
  const invVt = 1.0 / state.vtScale;

  // Pre-compute reference & shifted formant frequencies so plot bounds always keep >=16px inset
  let dataMinF1 = Infinity;
  let dataMaxF1 = -Infinity;
  let dataMinF2 = Infinity;
  let dataMaxF2 = -Infinity;
  const vowelFreqs = new Map();

  for (const v of spec.points) {
    const base = table[v.key] || [500, 1500, 2600, 3800];
    const refF1 = base[0] * invVt;
    const refF2 = base[1] * invVt;
    const curF1 = refF1 * state.f1Scale;
    const curF2 = refF2 * state.f2Scale;
    vowelFreqs.set(v.key, { refF1, refF2, curF1, curF2 });

    dataMinF1 = Math.min(dataMinF1, refF1, curF1);
    dataMaxF1 = Math.max(dataMaxF1, refF1, curF1);
    dataMinF2 = Math.min(dataMinF2, refF2, curF2);
    dataMaxF2 = Math.max(dataMaxF2, refF2, curF2);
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

  const hasShift = Math.abs(state.f1Scale - 1.0) > 0.005 || Math.abs(state.f2Scale - 1.0) > 0.005;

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

  // Interactive central drag handle representing (f2Scale, f1Scale)
  const cxBase = pad.left + plotW * 0.5;
  const cyBase = pad.top + plotH * 0.5;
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
  return { pad, plotW, plotH, cxBase, cyBase, bounds: { f1Min, f1Max, f2Left, f2Right }, points: plottedPoints };
  } finally {
    g.restore();
  }
}

// ---------------------------------------------------------------------------
// Waveform + Phoneme Shading + Events + F0 / F1-F3 + Host Measured Overlay Canvas
// ---------------------------------------------------------------------------

function drawAcousticCanvas(canvas, synth, hostAnalysis, showHostAnalysis) {
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const cssW = Math.max(320, canvas.clientWidth || 480);
  const cssH = 330;
  const pxW = Math.round(cssW * dpr);
  const pxH = Math.round(cssH * dpr);
  canvas.style.width = '100%';
  canvas.style.height = `${cssH}px`;
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }

  const g = canvas.getContext('2d');
  if (!g) return;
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
      return;
    }

  const pad = { left: 42, right: 38, top: 20, bottom: 22 };
  const plotW = cssW - pad.left - pad.right;
  const waveTop = pad.top;
  const waveH = 104;
  const gapY = 22;
  const trackTop = waveTop + waveH + gapY;
  const trackH = cssH - trackTop - pad.bottom;
  const dur = Math.max(0.05, synth.duration || 0.5);

  const xOfT = (t) => pad.left + clampVal(t / dur, 0, 1) * plotW;

  // --- Top Region: Phoneme Background Bands + Waveform + Key Acoustic Events ---
  const phones = synth.groundTruth?.phones || [];
  let shadeIdx = 0;
  for (const ph of phones) {
    const x1 = xOfT(ph.xmin);
    const x2 = xOfT(ph.xmax);
    const w = Math.max(0, x2 - x1);
    if (w < 1) continue;
    if (ph.role !== 'silence') {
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
      g.fillStyle = fills[ph.role] || (shadeIdx % 2 === 0 ? 'rgba(20,20,19,0.035)' : 'rgba(20,20,19,0.015)');
      g.fillRect(x1, waveTop, w, waveH);
      shadeIdx++;
    }
    // Subtle vertical divider
    g.strokeStyle = 'rgba(140, 136, 127, 0.25)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(Math.round(x1) + 0.5, waveTop);
    g.lineTo(Math.round(x1) + 0.5, waveTop + waveH);
    g.stroke();

    // Phoneme label
    if (ph.text && w >= 14) {
      g.fillStyle = '#44403C';
      g.font = '600 10px "TGrid IPA Sans", "Inter", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'top';
      g.fillText(ph.text, x1 + w * 0.5, waveTop + 3);
    }
  }

  // Wave frame & zero line
  g.strokeStyle = '#D3CFC5';
  g.lineWidth = 1;
  g.strokeRect(pad.left + 0.5, waveTop + 0.5, plotW - 1, waveH - 1);

  const waveMid = waveTop + waveH * 0.54;
  g.strokeStyle = 'rgba(140, 136, 127, 0.35)';
  g.beginPath();
  g.moveTo(pad.left, Math.round(waveMid) + 0.5);
  g.lineTo(pad.left + plotW, Math.round(waveMid) + 0.5);
  g.stroke();

  // Waveform min/max envelope per pixel column
  const pcm = synth.pcm;
  const totalN = pcm.length;
  const cols = Math.max(1, Math.floor(plotW));
  const ampH = waveH * 0.40;

  g.fillStyle = '#1E3A8A';
  g.strokeStyle = '#1D4ED8';
  g.lineWidth = 1;
  for (let c = 0; c < cols; c++) {
    const i0 = Math.floor((c / cols) * totalN);
    const i1 = Math.max(i0 + 1, Math.floor(((c + 1) / cols) * totalN));
    let mn = 1;
    let mx = -1;
    for (let i = i0; i < i1 && i < totalN; i++) {
      const v = pcm[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    const yTop = waveMid - mx * ampH;
    const yBot = waveMid - mn * ampH;
    const h = Math.max(1, yBot - yTop);
    g.fillRect(pad.left + c, yTop, 1, h);
  }

  // Key acoustic event markers (除阻 / 浊音起振)
  const events = synth.groundTruth?.events || [];
  let lastEvtLabelX = -100;
  for (const ev of events) {
    if (ev.kind !== '除阻' && ev.kind !== '浊音起振') continue;
    const ex = xOfT(ev.t);
    const isRelease = ev.kind === '除阻';
    g.save();
    g.strokeStyle = isRelease ? '#DC2626' : '#0D9488';
    g.lineWidth = 1.1;
    g.setLineDash(isRelease ? [3, 2] : [2, 2]);
    g.beginPath();
    g.moveTo(Math.round(ex) + 0.5, waveTop);
    g.lineTo(Math.round(ex) + 0.5, waveTop + waveH);
    g.stroke();
    g.restore();

    if (ex - lastEvtLabelX >= 28) {
      lastEvtLabelX = ex;
      g.fillStyle = isRelease ? '#B91C1C' : '#0F766E';
      g.font = '600 9.5px "Noto Sans SC", system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'bottom';
      g.fillText(isRelease ? '除阻' : '起振', ex, waveTop - 3);
    }
  }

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
  const baseFMinF0 = synth.meta?.voice === 'male' ? 60 : 100;
  const baseFMaxF0 = synth.meta?.voice === 'male' ? 280 : 420;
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

  const curves = synth.curves;
  if (curves && Array.isArray(curves.times) && curves.times.length > 1) {
    const drawCurve = (vals, color, lineWidth, yMapper, voicedOnly = true) => {
      g.save();
      g.strokeStyle = color;
      g.lineWidth = lineWidth;
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.beginPath();
      let started = false;
      for (let i = 0; i < curves.times.length; i++) {
        const isVoiced = curves.f0[i] > 10;
        const v = vals[i];
        if ((voicedOnly && !isVoiced) || !Number.isFinite(v) || v <= 0) {
          started = false;
          continue;
        }
        const x = xOfT(curves.times[i]);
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
    // Measured formants as crisp hollow/filled dots
    const fColors = ['#991B1B', '#92400E', '#065F46'];
    const fTrack = Array.isArray(hostAnalysis.formantTrack) ? hostAnalysis.formantTrack : [];
    for (const frame of fTrack) {
      const t = frame.t - offset;
      if (t < 0 || t > dur) continue;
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

    // Measured F0 as high-contrast dashed line
    const pTrack = Array.isArray(hostAnalysis.pitchTrack) ? hostAnalysis.pitchTrack : [];
    g.save();
    g.strokeStyle = '#0F172A';
    g.lineWidth = 1.6;
    g.setLineDash([4, 3]);
    g.beginPath();
    let started = false;
    for (const pt of pTrack) {
      if (pt.f0 == null || !Number.isFinite(pt.f0) || pt.f0 <= 20) {
        started = false;
        continue;
      }
      const t = pt.t - offset;
      if (t < 0 || t > dur) {
        started = false;
        continue;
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

  // Time axis labels
  const tickCount = 5;
  g.fillStyle = '#767269';
  g.font = '9.5px "JetBrains Mono", Consolas, monospace';
  g.textBaseline = 'top';
  for (let i = 0; i <= tickCount; i++) {
    const t = (i / tickCount) * dur;
    const x = xOfT(t);
    g.textAlign = i === 0 ? 'left' : i === tickCount ? 'right' : 'center';
    g.fillText(`${t.toFixed(2)}s`, x, trackTop + trackH + 5);
  }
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

      const initMeta = LANG_META[state.lang];
      rootEl.innerHTML = `
        <div class="psl-lab-shell">
          <!-- 左栏：语音输入、例词与声学原理对照实验 -->
          <div class="psl-lab-col-left">
            <div class="psl-card">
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
                    class="psl-input has-clear"
                    type="text"
                    value="${escapeHtml(state.rawInput)}"
                    placeholder="${escapeHtml(initMeta.placeholder)}"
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
              </div>
              <div class="psl-seg is-sm" id="psl-lab-voice-seg" role="group" aria-label="声道类型">
                <button type="button" class="psl-seg-btn ${state.voice === 'female' ? 'is-active' : ''}" data-voice="female">
                  ${renderIcon('female', 13)}<span class="psl-seg-btn-text">女声</span>
                </button>
                <button type="button" class="psl-seg-btn ${state.voice === 'male' ? 'is-active' : ''}" data-voice="male">
                  ${renderIcon('male', 13)}<span class="psl-seg-btn-text">男声</span>
                </button>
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
              <div class="psl-chip-group">
                <div class="psl-chip-group-title">快捷最小对立对</div>
                <div class="psl-chip-grid" id="psl-lab-chips"></div>
              </div>
            </div>

            <div class="psl-card psl-lab-principles-card">
              <div class="psl-card-head">
                <span class="psl-card-title">${renderIcon('hint', 14)} 声学原理对照实验</span>
                <button type="button" class="psl-btn psl-btn-sm psl-btn-ghost" id="psl-lab-reset" title="恢复全部旋钮、元音舌位与 6 项原理开关为默认标准">
                  ${renderIcon('reset', 12)}<span class="psl-btn-text">全部复原</span>
                </button>
              </div>
              <div class="psl-switch-list" id="psl-lab-principles">
                ${PRINCIPLE_ITEMS.map(
                  (item) => `
                    <label class="psl-switch-row tg-switch ${state.principles[item.key] ? 'is-on' : ''}" data-principle="${item.key}">
                      <span class="psl-switch-info tg-switch-label">
                        <span class="psl-switch-title">${item.title}</span>
                        <span class="psl-switch-desc">${item.desc}</span>
                      </span>
                      <span class="tg-switch-ctrl">
                        <input type="checkbox" role="switch" class="tg-switch-in" data-principle-input="${item.key}" ${state.principles[item.key] ? 'checked' : ''} />
                        <span class="tg-switch-track" aria-hidden="true">
                          <span class="tg-switch-mark-i"></span>
                          <span class="tg-switch-mark-o"></span>
                          <span class="tg-switch-thumb"></span>
                        </span>
                      </span>
                    </label>`
                ).join('')}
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
                <span class="psl-card-title">${renderIcon('jump', 14)} 元音舌位空间（拖拽调节）</span>
                <span class="psl-hint">双击复位</span>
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
                <canvas id="psl-lab-plot-canvas" width="480" height="330"></canvas>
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
      const voiceSeg = rootEl.querySelector('#psl-lab-voice-seg');
      const devoicingRow = rootEl.querySelector('#psl-lab-devoicing-row');
      const devoicingToggle = rootEl.querySelector('#psl-lab-devoicing');
      const chipsWrap = rootEl.querySelector('#psl-lab-chips');
      const principlesWrap = rootEl.querySelector('#psl-lab-principles');
      const resetBtn = rootEl.querySelector('#psl-lab-reset');
      const knobsWrap = rootEl.querySelector('#psl-lab-knobs');
      const vowelStage = rootEl.querySelector('#psl-lab-vowel-stage');
      const vowelCanvas = rootEl.querySelector('#psl-lab-vowel-canvas');
      const vowelValEl = rootEl.querySelector('#psl-lab-vowel-val');
      const vowelTagEl = rootEl.querySelector('#psl-lab-vowel-tag');
      const plotCanvas = rootEl.querySelector('#psl-lab-plot-canvas');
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
        for (const l of ['zh', 'ja', 'en']) {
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

      function buildCurrentOverrides() {
        return {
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
      }

      function renderLabChips() {
        const examples = getLabQuickExamples(state.lang);
        chipsWrap.innerHTML = examples
          .map(
            (ex) => `
              <button
                type="button"
                class="psl-chip"
                data-preset-id="${escapeHtml(ex.id)}"
                data-input="${escapeHtml(ex.input)}"
                data-text="${escapeHtml(ex.text)}"
                title="${escapeHtml(ex.title)}"
              >
                <span class="psl-chip-hz">${escapeHtml(ex.text)}</span>
                ${ex.sub ? `<span class="psl-chip-py">${escapeHtml(ex.sub)}</span>` : ''}
              </button>`
          )
          .join('');
      }

      function updateKnobVisual(entry, def, value) {
        const ang = computeKnobAngle(def, value);
        const arcPath = computeKnobArcPath(def, value);
        const formatted = def.format(value);
        const isModified = Math.abs(value - def.defaultVal) > def.step * 0.4;

        entry.arcEl.setAttribute('d', arcPath);
        entry.rotorEl.setAttribute('transform', `rotate(${ang.toFixed(2)} ${KNOB_CX} ${KNOB_CY})`);
        entry.valEl.textContent = formatted;
        entry.itemEl.classList.toggle('is-modified', isModified);
        entry.itemEl.setAttribute('aria-valuenow', String(value));
        entry.itemEl.setAttribute('aria-valuetext', formatted);
      }

      function applyKnobValue(key, rawValue) {
        const defs = getKnobDefs(state.voice, state.lang);
        const def = defs.find((d) => d.key === key);
        const entry = knobEls.get(key);
        if (!def || !entry) return;
        const nextVal = quantizeKnobValue(def, rawValue);
        if (Math.abs(nextVal - state[key]) < 1e-9) return;
        state[key] = nextVal;
        updateKnobVisual(entry, def, nextVal);
        if (key === 'vtScale') {
          vowelLayout = drawVowelCanvas(vowelCanvas, state);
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
              ev.preventDefault();
              const dir = ev.deltaY < 0 ? 1 : -1;
              const mult = ev.shiftKey ? 1 : d.step <= 0.01 ? 2 : 1;
              applyKnobValue(d.key, state[d.key] + dir * d.step * mult);
            },
            { passive: false }
          );

          itemEl.addEventListener('dblclick', () => {
            applyKnobValue(d.key, d.defaultVal);
          });

          itemEl.addEventListener('keydown', (ev) => {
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

      function syncLabChipActiveState(explicitChip = null) {
        const rawTrim = String(state.rawInput || '').trim();
        const canMatchInput = state.lang !== 'zh' || !containsHanzi(rawTrim);
        chipsWrap.querySelectorAll('.psl-chip').forEach((c) => {
          const active = explicitChip
            ? c === explicitChip
            : Boolean(
                (state.selectedPresetId && c.dataset.presetId === state.selectedPresetId) ||
                  (canMatchInput && rawTrim && c.dataset.input === rawTrim)
              );
          c.classList.toggle('is-active', active);
        });
      }

      function syncAllControlsFromState() {
        const meta = LANG_META[state.lang] || LANG_META.zh;
        langSeg?.querySelectorAll('.psl-seg-btn').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.lang === state.lang);
        });
        if (pinyinInput) {
          pinyinInput.placeholder = meta.placeholder;
          pinyinInput.setAttribute('aria-label', meta.ariaLabel);
        }
        if (devoicingRow) {
          devoicingRow.hidden = state.lang !== 'ja';
          devoicingRow.classList.toggle('is-on', Boolean(state.jaDevoicing));
        }
        if (devoicingToggle) {
          devoicingToggle.checked = Boolean(state.jaDevoicing);
        }
        utteranceCtrl.syncFromState();
        syncLabChipActiveState();
        voiceSeg.querySelectorAll('.psl-seg-btn').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.voice === state.voice);
        });
        const defs = getKnobDefs(state.voice, state.lang);
        for (const d of defs) {
          const entry = knobEls.get(d.key);
          if (!entry) continue;
          updateKnobVisual(entry, d, state[d.key]);
        }
        principlesWrap.querySelectorAll('[data-principle-input]').forEach((cb) => {
          const k = cb.dataset.principleInput;
          cb.checked = Boolean(state.principles[k]);
          const row = cb.closest('.psl-switch-row');
          if (row) row.classList.toggle('is-on', cb.checked);
        });
        hostToggle.checked = Boolean(state.showHostAnalysis);
        hostLegend.style.display = state.showHostAnalysis ? 'inline-flex' : 'none';
        vowelValEl.textContent = `F1 ×${state.f1Scale.toFixed(2)} · F2 ×${state.f2Scale.toFixed(2)}`;
        if (vowelTagEl) {
          vowelTagEl.textContent = meta.vowelTag;
        }
        vowelLayout = drawVowelCanvas(vowelCanvas, state);
        updateReadouts();
      }

      function updateReadouts() {
        roVot.textContent = formatVotText(state.votBiasMs);
        const offCount = Object.values(state.principles).filter((v) => !v).length;
        const paramChanged =
          Math.abs(state.f0Scale - 1.0) > 0.005 ||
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
        playBtn.classList.toggle('is-active', playing && !abComparing);
        playText.textContent = playing && !abComparing ? '停止试听' : '试听当前';
      }

      async function runSynthesis(autoPlay = false) {
        if (mountDisposed) return null;
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        const reqId = ++synthReqSeq;
        const meta = LANG_META[state.lang] || LANG_META.zh;
        const inputPayload = { pinyin: state.pinyin.trim() || meta.defaultPinyin, text: state.text };
        statusEl.textContent = '正在更新声学模型与轨迹…';
        try {
          const result = await synthesizeAsync(inputPayload, buildCurrentOverrides(), {
            sampleRate: 24000,
            oversample: 4,
            principles: { ...state.principles },
          });
          if (mountDisposed || reqId !== synthReqSeq) return null;
          currentSynth = result;
          hostAnalysis = null;
          updateReadouts();
          drawAcousticCanvas(plotCanvas, currentSynth, null, false);

          if (state.showHostAnalysis && typeof ctx.audio?.analyzePcm === 'function') {
            statusEl.textContent = '正在提取 T·Grid 实测基频与共振峰轨迹…';
            try {
              const summary = await ctx.audio.analyzePcm(result.pcm, result.sampleRate);
              if (!mountDisposed && reqId === synthReqSeq && state.showHostAnalysis) {
                hostAnalysis = summary;
                drawAcousticCanvas(plotCanvas, currentSynth, hostAnalysis, true);
                statusEl.textContent = '已叠加 T·Grid 实测轨迹（虚线与散点），可与理论曲线直接比对。';
              }
            } catch {
              if (!mountDisposed && reqId === synthReqSeq) {
                statusEl.textContent = '理论声学轨迹已更新（当前环境暂无法叠加实测分析）。';
              }
            }
          } else {
            statusEl.textContent = '声学轨迹已就绪，点击「试听当前」即可听辨调节效果。';
          }

          if (autoPlay && !mountDisposed && reqId === synthReqSeq) {
            abComparing = false;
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
          syncLabChipActiveState();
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
        renderLabChips();
        syncAllControlsFromState();
        notifyStateSync();
        void runSynthesis(false);
      });

      voiceSeg.addEventListener('click', (ev) => {
        const btn = ev.target.closest('.psl-seg-btn');
        if (!btn || !btn.dataset.voice) return;
        state.voice = btn.dataset.voice === 'male' ? 'male' : 'female';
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

      chipsWrap.addEventListener('click', (ev) => {
        const chip = ev.target.closest('.psl-chip');
        if (!chip) return;
        const fallbackInput = (LANG_META[state.lang] || LANG_META.zh).defaultRawInput;
        const nextInput = chip.dataset.input || fallbackInput;
        state.rawInput = nextInput;
        state.pinyin = nextInput;
        state.text = chip.dataset.text || '';
        state.selectedPresetId = chip.dataset.presetId || '';
        state.polyphoneOverrides = {};
        saveCurrentDraftToLang();
        utteranceCtrl.syncFromState();
        syncLabChipActiveState(chip);
        notifyStateSync();
        void runSynthesis(true);
      });

      principlesWrap.addEventListener('change', (ev) => {
        const cb = ev.target.closest('[data-principle-input]');
        if (!cb) return;
        const key = cb.dataset.principleInput;
        state.principles[key] = cb.checked;
        const row = cb.closest('.psl-switch-row');
        if (row) row.classList.toggle('is-on', cb.checked);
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
        if (!vowelLayout) vowelLayout = drawVowelCanvas(vowelCanvas, state);
        if (!vowelLayout) return;
        const rect = vowelCanvas.getBoundingClientRect();
        const x = ev.clientX - rect.left;
        const y = ev.clientY - rect.top;
        const { cxBase, cyBase, plotW, plotH } = vowelLayout;
        const f2Norm = (cxBase - x) / Math.max(1, plotW * 0.38);
        const f1Norm = (y - cyBase) / Math.max(1, plotH * 0.38);
        state.f2Scale = Number(clampVal(1.0 + f2Norm * 0.35, 0.72, 1.35).toFixed(2));
        state.f1Scale = Number(clampVal(1.0 + f1Norm * 0.35, 0.72, 1.35).toFixed(2));
        vowelValEl.textContent = `F1 ×${state.f1Scale.toFixed(2)} · F2 ×${state.f2Scale.toFixed(2)}`;
        vowelLayout = drawVowelCanvas(vowelCanvas, state);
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
        vowelValEl.textContent = 'F1 ×1.00 · F2 ×1.00';
        vowelLayout = drawVowelCanvas(vowelCanvas, state);
        updateReadouts();
        notifyStateSync();
        scheduleSynthesis(false);
      });

      hostToggle.addEventListener('change', async () => {
        state.showHostAnalysis = hostToggle.checked;
        hostLegend.style.display = state.showHostAnalysis ? 'inline-flex' : 'none';
        if (!state.showHostAnalysis) {
          drawAcousticCanvas(plotCanvas, currentSynth, null, false);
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
            drawAcousticCanvas(plotCanvas, currentSynth, hostAnalysis, true);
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
          const meta = LANG_META[state.lang] || LANG_META.zh;
          const inputPayload = { pinyin: state.pinyin.trim() || meta.defaultPinyin, text: state.text };
          statusEl.textContent = '对照第 1 段：正在播放「标准音色（全部原理开启）」…';
          const standardSynth = await synthesizeAsync(
            inputPayload,
            {
              lang: state.lang,
              voice: state.voice,
              toneSandhi: state.toneSandhi,
              devoicing: true,
            },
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
          const meta = LANG_META[state.lang] || LANG_META.zh;
          const inputPayload = { pinyin: state.pinyin.trim() || meta.defaultPinyin, text: state.text };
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
      renderLabChips();
      syncAllControlsFromState();
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(() => {
          if (mountDisposed) return;
          vowelLayout = drawVowelCanvas(vowelCanvas, state);
          if (currentSynth) {
            drawAcousticCanvas(plotCanvas, currentSynth, hostAnalysis, Boolean(state.showHostAnalysis && hostAnalysis));
          }
        });
        resizeObserver.observe(vowelStage);
        if (plotCanvas.parentElement) {
          resizeObserver.observe(plotCanvas.parentElement);
        }
      }

      const startInitialRender = () => {
        if (mountDisposed) return;
        vowelLayout = drawVowelCanvas(vowelCanvas, state);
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
