import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CustomSelect, type CustomSelectOption } from '../../../components/CustomSelect';
import { TGridIcon, UiIcon } from '../../../components/Icons';
import { ToggleSwitch } from '../../../components/ToggleSwitch';
import '../../../styles/vadPanel.css';
import { usePluginStore } from '../../host';
import type { PluginPanelProps } from '../../types';
import {
  collectIntervalTiers,
  countMandarinTargets,
  findDefaultHanziTierIndex,
  getSelectedIndicesForTier,
  publishMandarinPolyphoneCount,
  runMandarinGeneration,
  useMandarinConfigSync,
  useMandarinDocumentSnapshot,
  useMandarinPolyphoneOverrides
} from './configSync';
import {
  convertMandarinText,
  getPresetIpaGranular,
  parseCustomDictWithDiagnostics,
  type ApicalVowelStyle,
  type DigitMode,
  type IpaPreset,
  type IpaToneStyle,
  type LatinInIpaMode,
  type NeutralToneMark,
  type PinyinFormat,
  type PolyphoneCandidate,
  type PunctuationMode,
  type RInitialStyle
} from 'mandarin-ipa';
import { buildMandarinConversionPlan, type MandarinConversionPlan } from './tierBuilder';
import type {
  AlignMode,
  MandarinPluginConfig,
  ManualTargetMode,
  WriteMode
} from './types';

const SAMPLE_SENTENCE = '我说妈这个词';
const MAX_PREVIEW_ROWS = 40;
const MAX_POLYPHONE_ROWS = 50;
const CUSTOM_DICT_DEBOUNCE_MS = 300;
const SECTIONS_STORAGE_KEY = 'tgrid_sidebar_sections_v1';
const ADVANCED_SECTION_ID = 'mandarin-ipa-advanced';

function readAdvancedSectionOpen(): boolean {
  try {
    const raw = JSON.parse(localStorage.getItem(SECTIONS_STORAGE_KEY) || 'null');
    if (raw && typeof raw === 'object' && typeof (raw as Record<string, unknown>)[ADVANCED_SECTION_ID] === 'boolean') {
      return (raw as Record<string, boolean>)[ADVANCED_SECTION_ID];
    }
  } catch {
    // ignore storage errors
  }
  return false;
}

function persistAdvancedSectionOpen(open: boolean): void {
  try {
    const raw = JSON.parse(localStorage.getItem(SECTIONS_STORAGE_KEY) || 'null');
    const next = raw && typeof raw === 'object' ? { ...(raw as Record<string, boolean>) } : {};
    next[ADVANCED_SECTION_ID] = open;
    localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function serializeCustomDict(dict: Record<string, string>): string {
  return Object.entries(dict)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function formatPresetBadge(preset: IpaPreset): string {
  switch (preset) {
    case 'sinological':
      return '方言学';
    case 'broad':
      return '教学宽式';
    case 'strict':
      return '严式 IPA';
  }
}

export const MandarinPinyinIpaPanel: React.FC<PluginPanelProps> = ({ ctx }) => {
  // Reactive document snapshot + composite identity + audio availability (shared with Ribbon)
  const { snapshot, docKey, hasAudio } = useMandarinDocumentSnapshot(ctx);

  // Persistent plugin configuration synced live with Ribbon & Hub settings
  const { config, updateConfig, resetToSchemaDefaults } = useMandarinConfigSync(ctx);

  const [customDictText, setCustomDictText] = useState<string>(() =>
    serializeCustomDict(config.customDict)
  );
  const customDictTextRef = useRef(customDictText);
  customDictTextRef.current = customDictText;
  const customDictDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (customDictDebounceRef.current !== null) {
        window.clearTimeout(customDictDebounceRef.current);
      }
    };
  }, []);

  const customDictDiagnostics = useMemo(
    () => parseCustomDictWithDiagnostics(customDictText),
    [customDictText]
  );

  // Keep custom dictionary textarea in sync when config.customDict changes externally (e.g. reset)
  useEffect(() => {
    if (customDictDebounceRef.current !== null) return;
    const currentParsed = parseCustomDictWithDiagnostics(customDictTextRef.current).dict;
    const aKeys = Object.keys(currentParsed);
    const bKeys = Object.keys(config.customDict);
    const same =
      aKeys.length === bKeys.length &&
      aKeys.every((k) => currentParsed[k] === config.customDict[k]);
    if (!same) {
      setCustomDictText(serializeCustomDict(config.customDict));
    }
  }, [config.customDict]);

  // Derived tier options & auto-selected source tier
  const intervalTiers = useMemo(() => collectIntervalTiers(snapshot.tg), [snapshot.tg]);

  const effectiveSourceTierIndex = useMemo(() => {
    if (intervalTiers.some((t) => t.index === config.sourceTierIndex)) {
      return config.sourceTierIndex;
    }
    return findDefaultHanziTierIndex(intervalTiers);
  }, [intervalTiers, config.sourceTierIndex]);

  const effectiveConfig = useMemo<MandarinPluginConfig>(() => {
    if (effectiveSourceTierIndex === config.sourceTierIndex) return config;
    return { ...config, sourceTierIndex: effectiveSourceTierIndex };
  }, [config, effectiveSourceTierIndex]);

  const sourceTierSummary = useMemo(
    () => intervalTiers.find((t) => t.index === effectiveSourceTierIndex) ?? null,
    [intervalTiers, effectiveSourceTierIndex]
  );

  const selectedIntervalIndices = useMemo(
    () => getSelectedIndicesForTier(snapshot, effectiveSourceTierIndex),
    [snapshot, effectiveSourceTierIndex]
  );

  const hasPlayRange = Boolean(
    snapshot.playRange && snapshot.playRange.end > snapshot.playRange.start + 1e-6
  );

  const targetCount = useMemo(
    () =>
      countMandarinTargets(
        snapshot,
        effectiveConfig,
        effectiveSourceTierIndex,
        selectedIntervalIndices
      ),
    [effectiveConfig, effectiveSourceTierIndex, selectedIntervalIndices, snapshot]
  );

  // Live 1-line sample conversion preview
  const [samplePreview, setSamplePreview] = useState<{ pinyin: string; ipa: string }>({
    pinyin: '',
    ipa: ''
  });

  useEffect(() => {
    let cancelled = false;
    void convertMandarinText(SAMPLE_SENTENCE, effectiveConfig).then((res) => {
      if (!cancelled) {
        setSamplePreview({ pinyin: res.pinyinText, ipa: res.ipaText });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [effectiveConfig]);

  // Shared polyphone overrides keyed by composite (tabId, collectionActiveIdx, corpusActiveItemId)
  const [polyphoneOverrides, setPolyphoneOverrides] = useMandarinPolyphoneOverrides(docKey);
  const [showAllPolyphones, setShowAllPolyphones] = useState(false);
  useEffect(() => {
    setShowAllPolyphones(false);
  }, [docKey]);

  // Section open states & focus refs (controlled so Ribbon deep-links can expand & scroll)
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(() => readAdvancedSectionOpen());
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPlan, setPreviewPlan] = useState<MandarinConversionPlan | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const previewSeqRef = useRef(0);
  const previewSectionRef = useRef<HTMLElement>(null);
  const advancedSectionRef = useRef<HTMLElement>(null);
  const dictAreaRef = useRef<HTMLDivElement>(null);

  const runPreview = useCallback(
    async (opts?: { openSection?: boolean; overrides?: Record<string, string> }) => {
      const seq = ++previewSeqRef.current;
      setPreviewBusy(true);
      try {
        const activeOverrides = opts?.overrides ?? polyphoneOverrides;
        const plan = await buildMandarinConversionPlan(snapshot.tg, effectiveConfig, {
          selectedIntervalIndices,
          playRange: snapshot.playRange,
          polyphoneOverrides: activeOverrides
        });
        if (seq !== previewSeqRef.current) return;
        setPreviewPlan(plan);
        publishMandarinPolyphoneCount(docKey, plan.polyphones.length);
        if (opts?.openSection || plan.polyphones.length > 0) {
          setPreviewOpen(true);
        }
        if (opts?.openSection) {
          requestAnimationFrame(() => {
            previewSectionRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          });
        }
      } catch (err) {
        if (seq === previewSeqRef.current) {
          ctx.ui.showToast(
            `预览生成失败：${err instanceof Error ? err.message : String(err)}`,
            true
          );
        }
      } finally {
        if (seq === previewSeqRef.current) {
          setPreviewBusy(false);
        }
      }
    },
    [
      ctx,
      docKey,
      effectiveConfig,
      polyphoneOverrides,
      selectedIntervalIndices,
      snapshot.playRange,
      snapshot.tg
    ]
  );

  // React to deep-link sidebar focus requests dispatched from the Ribbon Tab
  const pendingSidebarFocus = usePluginStore(
    (s) =>
      (
        s as {
          pendingSidebarFocus?: { pluginId: string; section: string; seq: number } | null;
        }
      ).pendingSidebarFocus ?? null
  );
  const lastHandledFocusSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!pendingSidebarFocus || pendingSidebarFocus.pluginId !== ctx.pluginId) return;
    if (pendingSidebarFocus.seq === lastHandledFocusSeqRef.current) return;
    lastHandledFocusSeqRef.current = pendingSidebarFocus.seq;

    if (pendingSidebarFocus.section === 'polyphones') {
      setPreviewOpen(true);
      void runPreview({ openSection: true });
    } else if (pendingSidebarFocus.section === 'dict') {
      setAdvancedOpen(true);
      persistAdvancedSectionOpen(true);
      requestAnimationFrame(() => {
        const targetEl = dictAreaRef.current ?? advancedSectionRef.current;
        targetEl?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
    }
  }, [pendingSidebarFocus, ctx.pluginId, runPreview]);

  // Auto-refresh preview when section is already open and document/config changes (for reasonable batch size)
  useEffect(() => {
    if (!previewOpen) return;
    if (targetCount > 250) return;
    const timer = window.setTimeout(() => {
      void runPreview();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [previewOpen, targetCount, runPreview]);

  // Overwrite warning check
  const existingTargetNames = useMemo(() => {
    if (effectiveConfig.writeMode === 'create-new') return [];
    const names: string[] = [];
    const existingSet = new Set(intervalTiers.map((t) => t.name));
    if (effectiveConfig.generatePinyin) {
      const n = (effectiveConfig.pinyinTierName || 'pinyin').trim();
      if (existingSet.has(n)) names.push(n);
    }
    if (effectiveConfig.generateIpa) {
      const n = (effectiveConfig.ipaTierName || 'ipa').trim();
      if (existingSet.has(n) && !names.includes(n)) names.push(n);
    }
    return names;
  }, [effectiveConfig, intervalTiers]);

  // Apply / commit conversion plan via shared generation runner
  const handleApply = useCallback(async () => {
    setApplying(true);
    try {
      await runMandarinGeneration(ctx, effectiveConfig, {
        polyphoneOverrides,
        onPlanBuilt: (finalPlan) => {
          setPreviewPlan(finalPlan);
          if (finalPlan.polyphones.length > 0) {
            setPreviewOpen(true);
          }
        }
      });
    } finally {
      setApplying(false);
    }
  }, [ctx, effectiveConfig, polyphoneOverrides]);

  // Select options
  const tierOptions = useMemo<CustomSelectOption<string>[]>(
    () =>
      intervalTiers.map((t) => ({
        value: String(t.index),
        label: t.name,
        meta: `#${t.index + 1} · ${t.nonEmptyCount}/${t.totalCount}`
      })),
    [intervalTiers]
  );

  const alignOptions = useMemo<CustomSelectOption<AlignMode>[]>(
    () => [
      { value: 'mirror-1to1', label: '1:1 原区间' },
      { value: 'split-equal', label: '按字等分' },
      {
        value: 'split-acoustic',
        label: hasAudio ? '声学对齐切分' : '声学对齐切分（无录音）',
        disabled: !hasAudio,
        title: hasAudio ? '调用声学边界对齐切分多音节区间' : '需先载入配套录音'
      }
    ],
    [hasAudio]
  );

  const manualTargetOptions: ReadonlyArray<CustomSelectOption<ManualTargetMode>> = [
    { value: 'selected-interval', label: '当前选区' },
    {
      value: 'non-empty-intervals',
      label: '参考层非空区间',
      disabled: intervalTiers.length === 0
    },
    { value: 'full-span', label: '全时段' }
  ];

  const writeModeOptions: ReadonlyArray<CustomSelectOption<WriteMode>> = [
    { value: 'create-new', label: '新建层（自动防重名）' },
    { value: 'overwrite-existing', label: '覆写已有同名层' },
    { value: 'fill-empty-only', label: '仅填充空区间' }
  ];

  const ipaToneOptions: ReadonlyArray<CustomSelectOption<IpaToneStyle>> = [
    { value: 'chao-contour', label: '五度连字 ˥˥' },
    { value: 'chao-single', label: '单符 ˥' },
    { value: 'superscript', label: '上标 ⁵⁵' },
    { value: 'digits', label: '数字 55' },
    { value: 'none', label: '无调' }
  ];

  const pinyinFormatOptions: ReadonlyArray<CustomSelectOption<PinyinFormat>> = [
    { value: 'tone-marks', label: '标调 pīn' },
    { value: 'tone-numbers', label: '数字 pin1' },
    { value: 'tone-numbers-v', label: 'MFA v 替 ü' },
    { value: 'toneless', label: '无调' }
  ];

  const neutralMarkOptions: ReadonlyArray<CustomSelectOption<NeutralToneMark>> = [
    { value: 'none', label: '无记号' },
    { value: 'dot', label: '轻声点 ·' },
    { value: 'zero', label: '数字 0' }
  ];

  const apicalOptions: ReadonlyArray<CustomSelectOption<ApicalVowelStyle>> = [
    { value: 'sinological', label: '汉学 ɿ / ʅ' },
    { value: 'strict-fricative', label: '严式擦音 z̩ / ʐ̩' },
    { value: 'strict-approximant', label: '近音 ɹ̩ / ɻ̩' }
  ];

  const punctOptions: ReadonlyArray<CustomSelectOption<PunctuationMode>> = [
    { value: 'ignore', label: '忽略标点' },
    { value: 'attach-prev', label: '附着前字' },
    { value: 'keep', label: '保留独立区间' }
  ];

  const digitOptions: ReadonlyArray<CustomSelectOption<DigitMode>> = [
    { value: 'verbalize', label: '转汉字读音' },
    { value: 'keep', label: '保留原数字' }
  ];

  const latinOptions: ReadonlyArray<CustomSelectOption<LatinInIpaMode>> = [
    { value: 'keep', label: 'IPA 保留原词' },
    { value: 'skip', label: 'IPA 跳过拉丁字母' }
  ];

  const sandhiEnabled =
    effectiveConfig.sandhi.thirdTone ||
    effectiveConfig.sandhi.yiSandhi ||
    effectiveConfig.sandhi.buSandhi;

  const noTargetSelected = !effectiveConfig.generatePinyin && !effectiveConfig.generateIpa;
  const isWriteDisabled =
    snapshot.mode === 'read' ||
    noTargetSelected ||
    applying ||
    (effectiveConfig.inputMode === 'tier' && !sourceTierSummary) ||
    (effectiveConfig.inputMode === 'manual' && !effectiveConfig.manualText.trim());

  const polyphones = previewPlan?.polyphones ?? [];
  const shownPolyphones = showAllPolyphones ? polyphones : polyphones.slice(0, MAX_POLYPHONE_ROWS);
  const previewRows = useMemo(
    () => (previewPlan?.rows ?? []).filter((r) => r.sourceText.trim().length > 0),
    [previewPlan]
  );
  const shownPreviewRows = previewRows.slice(0, MAX_PREVIEW_ROWS);
  const customDictCount = Object.keys(effectiveConfig.customDict).length;

  const handlePolyphoneSelect = (cand: PolyphoneCandidate, reading: string) => {
    const key = `${cand.intervalIndex}:${cand.charIndex}`;
    const nextOverrides = { ...polyphoneOverrides, [key]: reading };
    setPolyphoneOverrides(nextOverrides);
    void runPreview({ overrides: nextOverrides });
  };

  return (
    <div className="vad-panel">
      <div className="vad-scroll">
        {/* 1. 输入来源卡片 */}
        <section className="vad-card">
          <div className="vad-card-head">
            <span className="vad-card-title">输入来源</span>
            <span className="vad-badge">
              {effectiveConfig.inputMode === 'tier'
                ? `${targetCount} 区间`
                : `${targetCount} 行`}
            </span>
          </div>

          <div className="vad-seg-group" role="group" aria-label="输入模式">
            <button
              type="button"
              className={`vad-seg-btn${effectiveConfig.inputMode === 'tier' ? ' is-active' : ''}`}
              aria-pressed={effectiveConfig.inputMode === 'tier'}
              onClick={() => updateConfig((c) => ({ ...c, inputMode: 'tier' }))}
            >
              从汉字层派生
            </button>
            <button
              type="button"
              className={`vad-seg-btn${effectiveConfig.inputMode === 'manual' ? ' is-active' : ''}`}
              aria-pressed={effectiveConfig.inputMode === 'manual'}
              onClick={() => updateConfig((c) => ({ ...c, inputMode: 'manual' }))}
            >
              手动输入汉字
            </button>
          </div>

          {effectiveConfig.inputMode === 'tier' ? (
            <>
              <div className="vad-field-row">
                <span className="vad-field-label">来源层</span>
                <CustomSelect<string>
                  size="compact"
                  ariaLabel="选择来源汉字区间层"
                  placeholder="无可用区间层"
                  disabled={tierOptions.length === 0}
                  value={tierOptions.length > 0 ? String(effectiveSourceTierIndex) : ''}
                  options={tierOptions}
                  onChange={(val) =>
                    updateConfig((c) => ({ ...c, sourceTierIndex: Number(val) }))
                  }
                />
              </div>

              <div className="vad-field-row">
                <span className="vad-field-label">范围</span>
                <div className="vad-seg-group" role="group" aria-label="区间范围">
                  <button
                    type="button"
                    className={`vad-seg-btn${effectiveConfig.tierScope === 'all' ? ' is-active' : ''}`}
                    aria-pressed={effectiveConfig.tierScope === 'all'}
                    onClick={() => updateConfig((c) => ({ ...c, tierScope: 'all' }))}
                  >
                    全部区间
                  </button>
                  <button
                    type="button"
                    className={`vad-seg-btn${effectiveConfig.tierScope === 'selected' ? ' is-active' : ''}`}
                    aria-pressed={effectiveConfig.tierScope === 'selected'}
                    disabled={selectedIntervalIndices.length === 0 && effectiveConfig.tierScope !== 'selected'}
                    title={
                      selectedIntervalIndices.length > 0
                        ? `已选中 ${selectedIntervalIndices.length} 个区间`
                        : '请先在来源层选中至少一个区间'
                    }
                    onClick={() => updateConfig((c) => ({ ...c, tierScope: 'selected' }))}
                  >
                    当前选区
                  </button>
                  <button
                    type="button"
                    className={`vad-seg-btn${effectiveConfig.tierScope === 'playRange' ? ' is-active' : ''}`}
                    aria-pressed={effectiveConfig.tierScope === 'playRange'}
                    disabled={!hasPlayRange && effectiveConfig.tierScope !== 'playRange'}
                    title={hasPlayRange ? '仅转写播放/框选范围内的区间' : '请先在谱面框选时间范围'}
                    onClick={() => updateConfig((c) => ({ ...c, tierScope: 'playRange' }))}
                  >
                    播放区间
                  </button>
                </div>
              </div>

              {effectiveConfig.tierScope === 'selected' && selectedIntervalIndices.length === 0 && (
                <div className="vad-warn-box" role="status">
                  <UiIcon name="warning" size={14} className="vad-warn-icon" />
                  <span>当前来源层未选中区间，请在谱面点击目标区间或切回「全部区间」。</span>
                </div>
              )}

              <div className="vad-field-row">
                <span className="vad-field-label">对齐方式</span>
                <CustomSelect<AlignMode>
                  size="compact"
                  ariaLabel="对齐切分方式"
                  value={effectiveConfig.alignMode}
                  options={alignOptions}
                  onChange={(alignMode) => updateConfig((c) => ({ ...c, alignMode }))}
                />
              </div>
            </>
          ) : (
            <>
              <textarea
                className="sb-textarea"
                rows={3}
                aria-label="手动输入普通话汉字文本"
                placeholder="输入普通话汉字文本（多行可逐行映射到参考非空区间）…"
                value={effectiveConfig.manualText}
                onChange={(e) =>
                  updateConfig((c) => ({ ...c, manualText: e.target.value }))
                }
              />

              <div className="vad-field-row">
                <span className="vad-field-label">填入目标</span>
                <CustomSelect<ManualTargetMode>
                  size="compact"
                  ariaLabel="手动文本填入目标"
                  value={effectiveConfig.manualTargetMode}
                  options={manualTargetOptions}
                  onChange={(manualTargetMode) =>
                    updateConfig((c) => ({ ...c, manualTargetMode }))
                  }
                />
              </div>

              {effectiveConfig.manualTargetMode !== 'full-span' && tierOptions.length > 0 && (
                <div className="vad-field-row">
                  <span className="vad-field-label">参考层</span>
                  <CustomSelect<string>
                    size="compact"
                    ariaLabel="参考区间层"
                    value={String(effectiveSourceTierIndex)}
                    options={tierOptions}
                    onChange={(val) =>
                      updateConfig((c) => ({ ...c, sourceTierIndex: Number(val) }))
                    }
                  />
                </div>
              )}

              <div className="vad-field-row">
                <span className="vad-field-label">对齐方式</span>
                <CustomSelect<AlignMode>
                  size="compact"
                  ariaLabel="对齐切分方式"
                  value={effectiveConfig.alignMode}
                  options={alignOptions}
                  onChange={(alignMode) => updateConfig((c) => ({ ...c, alignMode }))}
                />
              </div>
            </>
          )}
        </section>

        {/* 2. 输出目标卡片 */}
        <section className="vad-card">
          <div className="vad-card-head">
            <span className="vad-card-title">输出目标</span>
            <span className={`vad-badge${noTargetSelected ? '' : ' is-teal'}`}>
              {effectiveConfig.generatePinyin && effectiveConfig.generateIpa
                ? '拼音 + IPA'
                : effectiveConfig.generatePinyin
                  ? '仅拼音'
                  : effectiveConfig.generateIpa
                    ? '仅 IPA'
                    : '未选层'}
            </span>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto minmax(0, 1fr)',
              alignItems: 'center',
              gap: 8
            }}
          >
            <ToggleSwitch
              compact
              label="生成拼音层"
              checked={effectiveConfig.generatePinyin}
              onChange={(generatePinyin) => updateConfig((c) => ({ ...c, generatePinyin }))}
            />
            <input
              type="text"
              className="vad-text-input"
              aria-label="拼音目标层名称"
              placeholder="pinyin"
              disabled={!effectiveConfig.generatePinyin}
              value={effectiveConfig.pinyinTierName}
              onChange={(e) =>
                updateConfig((c) => ({ ...c, pinyinTierName: e.target.value }))
              }
            />
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto minmax(0, 1fr)',
              alignItems: 'center',
              gap: 8
            }}
          >
            <ToggleSwitch
              compact
              label="生成 IPA 层"
              checked={effectiveConfig.generateIpa}
              onChange={(generateIpa) => updateConfig((c) => ({ ...c, generateIpa }))}
            />
            <input
              type="text"
              className="vad-text-input"
              aria-label="IPA 目标层名称"
              placeholder="ipa"
              disabled={!effectiveConfig.generateIpa}
              value={effectiveConfig.ipaTierName}
              onChange={(e) =>
                updateConfig((c) => ({ ...c, ipaTierName: e.target.value }))
              }
            />
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">写入策略</span>
            <CustomSelect<WriteMode>
              size="compact"
              ariaLabel="写入策略"
              value={effectiveConfig.writeMode}
              options={writeModeOptions}
              onChange={(writeMode) => updateConfig((c) => ({ ...c, writeMode }))}
            />
          </div>

          {noTargetSelected && (
            <div className="vad-warn-box" role="status">
              <UiIcon name="warning" size={14} className="vad-warn-icon" />
              <span>请至少开启「生成拼音层」或「生成 IPA 层」。</span>
            </div>
          )}

          {!noTargetSelected && existingTargetNames.length > 0 && (
            <div className="vad-warn-box" role="status">
              <UiIcon name="warning" size={14} className="vad-warn-icon" />
              <span>
                {effectiveConfig.writeMode === 'overwrite-existing'
                  ? `将覆写已有层「${existingTargetNames.join('、')}」，写入后可 Ctrl+Z 撤销。`
                  : `将仅填充「${existingTargetNames.join('、')}」内的空白区间，保留已有文本。`}
              </span>
            </div>
          )}
        </section>

        {/* 3. 转写规范卡片 */}
        <section className="vad-card">
          <div className="vad-card-head">
            <span className="vad-card-title">转写规范</span>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span className="vad-badge is-teal">{formatPresetBadge(effectiveConfig.ipaPreset)}</span>
              <button
                type="button"
                className="vad-inline-btn"
                title="恢复默认转写参数与清空多音字选择"
                onClick={() => {
                  if (customDictDebounceRef.current !== null) {
                    window.clearTimeout(customDictDebounceRef.current);
                    customDictDebounceRef.current = null;
                  }
                  resetToSchemaDefaults();
                  setCustomDictText('');
                  setPolyphoneOverrides({});
                  ctx.ui.showToast('已恢复默认转写参数');
                }}
              >
                重置默认
              </button>
            </div>
          </div>

          <div className="vad-seg-group" role="group" aria-label="IPA 转写规范预设">
            <button
              type="button"
              className={`vad-seg-btn${effectiveConfig.ipaPreset === 'sinological' ? ' is-active' : ''}`}
              aria-pressed={effectiveConfig.ipaPreset === 'sinological'}
              title="汉学传统音标：舌尖元音 ɿ/ʅ、清不送气 ʈʂ、脚本体 ɡ"
              onClick={() =>
                updateConfig((c) => ({
                  ...c,
                  ipaPreset: 'sinological',
                  ipaGranular: getPresetIpaGranular('sinological')
                }))
              }
            >
              方言学
            </button>
            <button
              type="button"
              className={`vad-seg-btn${effectiveConfig.ipaPreset === 'broad' ? ' is-active' : ''}`}
              aria-pressed={effectiveConfig.ipaPreset === 'broad'}
              title="国际语音学会教学宽式音标"
              onClick={() =>
                updateConfig((c) => ({
                  ...c,
                  ipaPreset: 'broad',
                  ipaGranular: getPresetIpaGranular('broad')
                }))
              }
            >
              教学宽式
            </button>
            <button
              type="button"
              className={`vad-seg-btn${effectiveConfig.ipaPreset === 'strict' ? ' is-active' : ''}`}
              aria-pressed={effectiveConfig.ipaPreset === 'strict'}
              title="严式音位变体转写：拱线连符 t͡s、擦音化舌尖元音、窄元音"
              onClick={() =>
                updateConfig((c) => ({
                  ...c,
                  ipaPreset: 'strict',
                  ipaGranular: getPresetIpaGranular('strict')
                }))
              }
            >
              严式 IPA
            </button>
          </div>

          {/* 1-line live sample preview */}
          <div
            style={{
              padding: '5px 7px',
              background: 'var(--bg-bar)',
              border: '1px solid var(--rule)',
              borderLeft: '2px solid var(--vad-teal)',
              fontSize: 11,
              lineHeight: 1.45,
              display: 'flex',
              flexDirection: 'column',
              gap: 2
            }}
          >
            <span style={{ color: 'var(--ink-muted)', fontSize: 10.5 }}>
              示例：{SAMPLE_SENTENCE}
            </span>
            <span
              style={{
                fontFamily: 'var(--font-ipa)',
                color: 'var(--ink)',
                wordBreak: 'break-word',
                userSelect: 'text'
              }}
            >
              {effectiveConfig.generateIpa
                ? samplePreview.ipa || '…'
                : samplePreview.pinyin || '…'}
            </span>
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">IPA 声调</span>
            <CustomSelect<IpaToneStyle>
              size="compact"
              ariaLabel="IPA 声调格式"
              value={effectiveConfig.ipaToneStyle}
              options={ipaToneOptions}
              onChange={(ipaToneStyle) => updateConfig((c) => ({ ...c, ipaToneStyle }))}
            />
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">拼音格式</span>
            <CustomSelect<PinyinFormat>
              size="compact"
              ariaLabel="拼音输出格式"
              value={effectiveConfig.pinyinFormat}
              options={pinyinFormatOptions}
              onChange={(pinyinFormat) => updateConfig((c) => ({ ...c, pinyinFormat }))}
            />
          </div>

          <ToggleSwitch
            compact
            label="连读变调 (上声/一/不)"
            checked={sandhiEnabled}
            onChange={(checked) =>
              updateConfig((c) => ({
                ...c,
                sandhi: {
                  ...c.sandhi,
                  thirdTone: checked,
                  yiSandhi: checked,
                  buSandhi: checked
                }
              }))
            }
          />

          <ToggleSwitch
            compact
            label="词级儿化音"
            checked={effectiveConfig.erhua === 'auto'}
            onChange={(checked) =>
              updateConfig((c) => ({ ...c, erhua: checked ? 'auto' : 'off' }))
            }
          />
        </section>

        {/* 4. 进阶语音学与词典 (collapsed by default; controlled for Ribbon deep-link) */}
        <section
          ref={advancedSectionRef}
          className={`sb-acc ${advancedOpen ? 'open' : ''}`}
        >
          <button
            type="button"
            className="sb-acc-head"
            aria-expanded={advancedOpen}
            onClick={() => {
              setAdvancedOpen((prev) => {
                const next = !prev;
                persistAdvancedSectionOpen(next);
                return next;
              });
            }}
          >
            <span className="sb-acc-left">
              <TGridIcon name="section-chevron" size={12} className="sb-acc-chev" />
              <span className="sb-acc-title">进阶语音学与词典</span>
            </span>
            {customDictCount > 0 && (
              <span className="sb-acc-badge">{customDictCount} 词</span>
            )}
          </button>
          <div className="sb-acc-collapse">
            <div className="sb-acc-collapse-inner">
              <div className="sb-acc-body">
          <ToggleSwitch
            compact
            label="半上 ˨˩"
            title="上声在非三声前的半上调处理"
            checked={effectiveConfig.sandhi.halfThirdTone}
            onChange={(checked) =>
              updateConfig((c) => ({
                ...c,
                sandhi: { ...c.sandhi, halfThirdTone: checked }
              }))
            }
          />

          <ToggleSwitch
            compact
            label="轻声元音央化"
            checked={effectiveConfig.neutralTone.reduceVowel}
            onChange={(checked) =>
              updateConfig((c) => ({
                ...c,
                neutralTone: { ...c.neutralTone, reduceVowel: checked }
              }))
            }
          />

          <ToggleSwitch
            compact
            label="轻声清塞音/塞擦音浊化"
            title="轻声不送气清塞音/塞擦音声母弱化浊化（b/d/g/z/zh/j）"
            checked={Boolean(effectiveConfig.neutralTone.voicingInNeutral)}
            onChange={(checked) =>
              updateConfig((c) => ({
                ...c,
                neutralTone: { ...c.neutralTone, voicingInNeutral: checked }
              }))
            }
          />

          <ToggleSwitch
            compact
            label="零声母喉塞 ʔ"
            checked={effectiveConfig.zeroInitial === 'glottal'}
            onChange={(checked) =>
              updateConfig((c) => ({
                ...c,
                zeroInitial: checked ? 'glottal' : 'bare'
              }))
            }
          />

          <ToggleSwitch
            compact
            label="拱线连符 t͡s"
            checked={effectiveConfig.ipaGranular.tieBar}
            onChange={(checked) =>
              updateConfig((c) => ({
                ...c,
                ipaGranular: { ...c.ipaGranular, tieBar: checked }
              }))
            }
          />

          <div className="vad-field-row">
            <span className="vad-field-label">轻声记法</span>
            <CustomSelect<NeutralToneMark>
              size="compact"
              ariaLabel="轻声记法"
              value={effectiveConfig.neutralTone.mark}
              options={neutralMarkOptions}
              onChange={(mark) =>
                updateConfig((c) => ({
                  ...c,
                  neutralTone: { ...c.neutralTone, mark }
                }))
              }
            />
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">舌尖元音</span>
            <CustomSelect<ApicalVowelStyle>
              size="compact"
              ariaLabel="舌尖元音记法"
              value={effectiveConfig.ipaGranular.apicalVowel}
              options={apicalOptions}
              onChange={(apicalVowel) =>
                updateConfig((c) => ({
                  ...c,
                  ipaGranular: { ...c.ipaGranular, apicalVowel }
                }))
              }
            />
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">r- 声母</span>
            <div className="vad-seg-group" role="group" aria-label="r 声母音标">
              {(['ʐ', 'ɻ'] as const satisfies readonly RInitialStyle[]).map((sym) => (
                <button
                  key={sym}
                  type="button"
                  className={`vad-seg-btn${effectiveConfig.ipaGranular.rInitial === sym ? ' is-active' : ''}`}
                  aria-pressed={effectiveConfig.ipaGranular.rInitial === sym}
                  onClick={() =>
                    updateConfig((c) => ({
                      ...c,
                      ipaGranular: { ...c.ipaGranular, rInitial: sym }
                    }))
                  }
                >
                  {sym}
                </button>
              ))}
            </div>
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">标点处理</span>
            <CustomSelect<PunctuationMode>
              size="compact"
              ariaLabel="标点符号处理"
              value={effectiveConfig.punctuationMode}
              options={punctOptions}
              onChange={(punctuationMode) =>
                updateConfig((c) => ({ ...c, punctuationMode }))
              }
            />
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">数字转读</span>
            <CustomSelect<DigitMode>
              size="compact"
              ariaLabel="数字处理方式"
              value={effectiveConfig.digitMode}
              options={digitOptions}
              onChange={(digitMode) => updateConfig((c) => ({ ...c, digitMode }))}
            />
          </div>

          <div className="vad-field-row">
            <span className="vad-field-label">拉丁字母</span>
            <CustomSelect<LatinInIpaMode>
              size="compact"
              ariaLabel="IPA 中拉丁字母处理"
              value={effectiveConfig.latinInIpa}
              options={latinOptions}
              onChange={(latinInIpa) => updateConfig((c) => ({ ...c, latinInIpa }))}
            />
          </div>

          <div ref={dictAreaRef} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span className="vad-mini-label">
              自定义词典覆写（每行 <code>词=pīn yīn</code>，空格分隔音节）
            </span>
            <textarea
              className="sb-textarea"
              rows={3}
              aria-label="自定义词典覆写"
              placeholder={'银行=yín háng\n行长=háng zhǎng\n花儿=huār'}
              value={customDictText}
              onChange={(e) => {
                const text = e.target.value;
                setCustomDictText(text);
                if (customDictDebounceRef.current !== null) {
                  window.clearTimeout(customDictDebounceRef.current);
                }
                customDictDebounceRef.current = window.setTimeout(() => {
                  customDictDebounceRef.current = null;
                  const { dict } = parseCustomDictWithDiagnostics(text);
                  updateConfig((c) => ({ ...c, customDict: dict }));
                }, CUSTOM_DICT_DEBOUNCE_MS);
              }}
            />
            {customDictDiagnostics.errors.length > 0 && (
              <div className="vad-warn-box" role="status" style={{ flexDirection: 'column', gap: 2 }}>
                {customDictDiagnostics.errors.slice(0, 3).map((err) => (
                  <span key={`${err.line}-${err.text}`} style={{ fontSize: 11 }}>
                    {err.message}
                  </span>
                ))}
                {customDictDiagnostics.errors.length > 3 && (
                  <span style={{ fontSize: 10.5 }}>
                    另有 {customDictDiagnostics.errors.length - 3} 行格式有误，暂未生效
                  </span>
                )}
              </div>
            )}
          </div>
              </div>
            </div>
          </div>
        </section>

        {/* 5. 多音字与实时预览 (auto-expands on preview click or polyphone detection) */}
        <section
          ref={previewSectionRef}
          className={`sb-acc ${previewOpen ? 'open' : ''}`}
        >
          <button
            type="button"
            className="sb-acc-head"
            aria-expanded={previewOpen}
            onClick={() => setPreviewOpen((v) => !v)}
          >
            <span className="sb-acc-left">
              <TGridIcon name="section-chevron" size={12} className="sb-acc-chev" />
              <span className="sb-acc-title">多音字与实时预览</span>
            </span>
            {previewPlan && (
              <span className="sb-acc-badge">
                {polyphones.length > 0
                  ? `${polyphones.length} 多音字 · ${previewRows.length} 条`
                  : `${previewRows.length} 条`}
              </span>
            )}
          </button>

          <div className="sb-acc-collapse">
            <div className="sb-acc-collapse-inner">
              <div className="sb-acc-body">
                {!previewPlan ? (
                  <div className="vad-zero-box">
                    <div className="vad-zero-title">
                      点击下方「预览」生成转写对照并检测多音字。
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Polyphone confirmation list */}
                    {polyphones.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div className="vad-seg-toolbar">
                          <span>多音字待确认 ({polyphones.length})</span>
                          {Object.keys(polyphoneOverrides).length > 0 && (
                            <button
                              type="button"
                              className="vad-inline-btn"
                              onClick={() => {
                                setPolyphoneOverrides({});
                                void runPreview({ overrides: {} });
                              }}
                            >
                              重置选择
                            </button>
                          )}
                        </div>

                        <div className="vad-seg-list" role="list" aria-label="多音字校对列表">
                          {shownPolyphones.map((cand) => {
                            const key = `${cand.intervalIndex}:${cand.charIndex}`;
                            const candOptions: CustomSelectOption<string>[] =
                              cand.candidates.map((reading) => ({
                                value: reading,
                                label: reading
                              }));
                            return (
                              <div
                                key={key}
                                role="listitem"
                                style={{
                                  display: 'grid',
                                  gridTemplateColumns: 'auto minmax(0, 1fr) minmax(78px, auto) auto',
                                  alignItems: 'center',
                                  gap: 5,
                                  padding: '4px 6px',
                                  borderBottom: '1px solid var(--rule)',
                                  background: 'var(--bg-sheet)'
                                }}
                              >
                                <span
                                  className="vad-badge is-teal"
                                  style={{ fontWeight: 700 }}
                                >
                                  {cand.char}
                                </span>
                                <span
                                  style={{
                                    fontSize: 11,
                                    color: 'var(--ink-muted)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap'
                                  }}
                                  title={cand.context}
                                >
                                  {cand.context}
                                </span>
                                <CustomSelect<string>
                                  size="compact"
                                  ariaLabel={`选择「${cand.char}」的读音`}
                                  value={cand.selectedPinyin}
                                  options={candOptions}
                                  onChange={(reading) => handlePolyphoneSelect(cand, reading)}
                                />
                                {cand.timeSec !== undefined && (
                                  <button
                                    type="button"
                                    className="vad-row-icon-btn"
                                    title={`跳转到 ${cand.timeSec.toFixed(2)}s`}
                                    aria-label={`跳转到多音字「${cand.char}」所在时间`}
                                    onClick={() =>
                                      ctx.ui.jumpToTime(
                                        cand.timeSec!,
                                        effectiveConfig.inputMode === 'tier' ||
                                          effectiveConfig.manualTargetMode ===
                                            'non-empty-intervals'
                                          ? effectiveSourceTierIndex
                                          : undefined
                                      )
                                    }
                                  >
                                    ↗
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        {polyphones.length > MAX_POLYPHONE_ROWS && (
                          <button
                            type="button"
                            className="vad-inline-btn"
                            style={{ alignSelf: 'flex-start' }}
                            onClick={() => setShowAllPolyphones((v) => !v)}
                          >
                            {showAllPolyphones ? '收起多音字列表' : `展开全部 (${polyphones.length})`}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Sample preview rows */}
                    {previewRows.length === 0 ? (
                      <div className="vad-zero-box">
                        <div className="vad-zero-title">当前范围内没有非空文本可预览。</div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                        <div className="vad-seg-toolbar">
                          <span>
                            转写对照
                            {previewRows.length > MAX_PREVIEW_ROWS
                              ? `（前 ${MAX_PREVIEW_ROWS} / ${previewRows.length} 条）`
                              : `（${previewRows.length} 条）`}
                          </span>
                          {effectiveConfig.alignMode === 'split-acoustic' && (
                            <span style={{ color: 'var(--vad-teal-dark)' }}>
                              写入时声学对齐
                            </span>
                          )}
                        </div>

                        <div
                          className="vad-seg-list"
                          role="list"
                          aria-label="转写预览列表"
                          style={{ maxHeight: 220 }}
                        >
                          {shownPreviewRows.map((row) => (
                            <div
                              key={`${row.intervalIndex}-${row.xmin}`}
                              role="listitem"
                              className="vad-seg-row"
                              style={{
                                flexDirection: 'column',
                                alignItems: 'stretch',
                                gap: 2,
                                padding: '5px 7px'
                              }}
                              title="点击定位到该区间"
                              onClick={() =>
                                ctx.ui.jumpToTime(
                                  (row.xmin + row.xmax) / 2,
                                  effectiveConfig.inputMode === 'tier' ||
                                    effectiveConfig.manualTargetMode === 'non-empty-intervals'
                                    ? effectiveSourceTierIndex
                                    : undefined
                                )
                              }
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 6
                                }}
                              >
                                <span
                                  style={{
                                    fontWeight: 600,
                                    color: 'var(--ink)',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap'
                                  }}
                                >
                                  {row.sourceText}
                                </span>
                                <span className="vad-seg-dur">
                                  {row.xmin.toFixed(2)}–{row.xmax.toFixed(2)}s
                                </span>
                              </div>
                              {effectiveConfig.generatePinyin && row.pinyinText && (
                                <div
                                  style={{
                                    fontFamily: 'var(--font-mono)',
                                    fontSize: 10.5,
                                    color: 'var(--ink-muted)',
                                    wordBreak: 'break-word',
                                    userSelect: 'text'
                                  }}
                                >
                                  {row.pinyinText}
                                </div>
                              )}
                              {effectiveConfig.generateIpa && row.ipaText && (
                                <div
                                  style={{
                                    fontFamily: 'var(--font-ipa)',
                                    fontSize: 11,
                                    color: 'var(--vad-teal-dark)',
                                    wordBreak: 'break-word',
                                    userSelect: 'text'
                                  }}
                                >
                                  {row.ipaText}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* 6. 固定底栏 */}
      <div className="vad-footer">
        <button
          type="button"
          className="vad-btn"
          disabled={previewBusy || applying}
          onClick={() => void runPreview({ openSection: true })}
        >
          {previewBusy ? '计算中…' : '预览'}
        </button>
        <button
          type="button"
          className="vad-btn vad-btn-primary"
          disabled={isWriteDisabled}
          title={
            snapshot.mode === 'read'
              ? '只读模式下不可写入标注层'
              : noTargetSelected
                ? '请至少选择一个输出目标层'
                : '将转写结果原子化写入目标层（支持 Ctrl+Z 撤销）'
          }
          onClick={() => void handleApply()}
        >
          {applying ? '写入中…' : '写入目标层'}
        </button>
      </div>
    </div>
  );
};
