import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { TextGrid } from '../../../bridge/types';
import { useEditorStore } from '../../../store/useEditorStore';
import { alignSplitBoundariesAcoustically } from '../../../utils/acousticSplitClient';
import type { PluginContext, PluginDocumentSnapshot } from '../../types';
import {
  applyMandarinConversionPlan,
  buildMandarinConversionPlan,
  type MandarinConversionPlan
} from './tierBuilder';
import {
  getPresetIpaGranular,
  type IpaPreset,
  type IpaToneStyle,
  type PinyinFormat
} from 'mandarin-ipa';
import {
  createDefaultMandarinConfig,
  type ConversionPreviewRow,
  type ConvertedSyllableUnit,
  type MandarinPluginConfig
} from './types';

export const MANDARIN_CONFIG_SYNC_EVENT = 'tgrid-mandarin-config-sync';
export const MANDARIN_POLYPHONE_SYNC_EVENT = 'tgrid-mandarin-polyphone-sync';
export const MANDARIN_POLYPHONE_OVERRIDES_SYNC_EVENT = 'tgrid-mandarin-polyphone-overrides-sync';

const HANZI_TIER_NAME_RE = /汉字|hanzi|orth|word|text|字|词/i;

export interface IntervalTierSummary {
  index: number;
  name: string;
  totalCount: number;
  nonEmptyCount: number;
}

export function collectIntervalTiers(tg: TextGrid): IntervalTierSummary[] {
  const out: IntervalTierSummary[] = [];
  tg.tiers.forEach((tier, idx) => {
    if (tier.kind !== 'intervalTier') return;
    let nonEmpty = 0;
    for (const iv of tier.intervals) {
      if (iv.text.trim().length > 0) nonEmpty++;
    }
    out.push({
      index: idx,
      name: tier.name.trim() || `层 ${idx + 1}`,
      totalCount: tier.intervals.length,
      nonEmptyCount: nonEmpty
    });
  });
  return out;
}

export function findDefaultHanziTierIndex(tiers: readonly IntervalTierSummary[]): number {
  if (tiers.length === 0) return 0;
  const preferred = tiers.find((t) => HANZI_TIER_NAME_RE.test(t.name));
  return preferred ? preferred.index : tiers[0].index;
}

export function getSelectedIndicesForTier(
  snapshot: PluginDocumentSnapshot,
  tierIndex: number
): number[] {
  const tier = snapshot.tg.tiers[tierIndex];
  if (!tier || tier.kind !== 'intervalTier') return [];
  const maxLen = tier.intervals.length;

  if (snapshot.multiSelection.length > 0) {
    const set = new Set<number>();
    for (const ref of snapshot.multiSelection) {
      if (ref.tierIndex === tierIndex && ref.itemIndex >= 0 && ref.itemIndex < maxLen) {
        set.add(ref.itemIndex);
      }
    }
    if (set.size > 0) {
      return Array.from(set).sort((a, b) => a - b);
    }
  }

  if (
    snapshot.selection?.kind === 'interval' &&
    snapshot.selection.tierIndex === tierIndex &&
    snapshot.selection.itemIndex >= 0 &&
    snapshot.selection.itemIndex < maxLen
  ) {
    return [snapshot.selection.itemIndex];
  }

  return [];
}

export function countMandarinTargets(
  snapshot: PluginDocumentSnapshot,
  config: MandarinPluginConfig,
  effectiveSourceTierIndex: number,
  selectedIntervalIndices: readonly number[]
): number {
  if (config.inputMode === 'manual') {
    return config.manualText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean).length;
  }
  const tier = snapshot.tg.tiers[effectiveSourceTierIndex];
  if (!tier || tier.kind !== 'intervalTier') return 0;
  if (config.tierScope === 'selected') {
    let count = 0;
    for (const idx of selectedIntervalIndices) {
      const iv = tier.intervals[idx];
      if (iv && iv.text.trim().length > 0) count++;
    }
    return count;
  }
  if (config.tierScope === 'playRange' && snapshot.playRange) {
    const { start, end } = snapshot.playRange;
    let count = 0;
    for (const iv of tier.intervals) {
      if (iv.xmax > start + 1e-6 && iv.xmin < end - 1e-6 && iv.text.trim().length > 0) {
        count++;
      }
    }
    return count;
  }
  let count = 0;
  for (const iv of tier.intervals) {
    if (iv.text.trim().length > 0) count++;
  }
  return count;
}

// ============================================================================
// Composite Document Identity (Tab + .Collection item + Corpus item)
// ============================================================================

export function getMandarinDocKey(
  tabId: string,
  collectionActiveIdx: number,
  corpusActiveItemId: string | null | undefined
): string {
  return `${tabId}:${collectionActiveIdx}:${corpusActiveItemId ?? ''}`;
}

export function getCurrentMandarinDocKey(tabIdOverride?: string): string {
  const state = useEditorStore.getState();
  const tabId = tabIdOverride ?? state.activeTabId;
  const tab = state.tabs.find((t) => t.id === tabId);
  const collectionActiveIdx = tab ? tab.collectionActiveIdx : state.collectionActiveIdx;
  const corpusActiveItemId = tab ? (tab.corpus?.activeItemId ?? null) : state.corpusActiveEntryId;
  return getMandarinDocKey(tabId, collectionActiveIdx, corpusActiveItemId);
}

export function useMandarinDocKey(tabId: string): string {
  return useEditorStore((s) => {
    const tab = s.tabs.find((t) => t.id === tabId);
    const collectionActiveIdx = tab ? tab.collectionActiveIdx : s.collectionActiveIdx;
    const corpusActiveItemId = tab ? (tab.corpus?.activeItemId ?? null) : s.corpusActiveEntryId;
    return getMandarinDocKey(tabId, collectionActiveIdx, corpusActiveItemId);
  });
}

// ============================================================================
// Reactive Document Snapshot Hook (shared by Ribbon & Sidebar)
// ============================================================================

export function useMandarinDocumentSnapshot(ctx: PluginContext): {
  snapshot: PluginDocumentSnapshot;
  docKey: string;
  hasAudio: boolean;
} {
  const [snapshot, setSnapshot] = useState<PluginDocumentSnapshot>(() =>
    ctx.document.getSnapshot()
  );
  const storeSelection = useEditorStore((s) => s.selection);
  const storeMultiSelection = useEditorStore((s) => s.multiSelection);
  const storePlayRange = useEditorStore((s) => s.playRange);
  const storeMode = useEditorStore((s) => s.mode);
  const storeAudioDuration = useEditorStore((s) => s.audioDuration);
  const storeAudioName = useEditorStore((s) => s.audioName);
  const storeCollectionActiveIdx = useEditorStore((s) => s.collectionActiveIdx);
  const storeCorpusActiveEntryId = useEditorStore((s) => s.corpusActiveEntryId);
  const docKey = useMandarinDocKey(snapshot.tabId);

  useEffect(() => {
    const disp = ctx.document.onDidChange(() => {
      setSnapshot(ctx.document.getSnapshot());
    });
    return () => disp.dispose();
  }, [ctx]);

  useEffect(() => {
    setSnapshot(ctx.document.getSnapshot());
  }, [
    ctx,
    storeSelection,
    storeMultiSelection,
    storePlayRange,
    storeMode,
    storeAudioDuration,
    storeAudioName,
    storeCollectionActiveIdx,
    storeCorpusActiveEntryId
  ]);

  const hasAudio = useMemo(() => {
    void storeAudioDuration;
    void storeAudioName;
    void snapshot.tabId;
    return Boolean(ctx.audio.getAudioBuffer());
  }, [ctx, snapshot.tabId, storeAudioDuration, storeAudioName]);

  return { snapshot, docKey, hasAudio };
}

// ============================================================================
// Config Persistence & Cross-View Synchronization
// ============================================================================

export interface SchemaDefaultsSnapshot {
  defaultIpaPreset: IpaPreset;
  defaultIpaToneStyle: IpaToneStyle;
  defaultPinyinFormat: PinyinFormat;
}

export function readMandarinSchemaDefaults(ctx: PluginContext): SchemaDefaultsSnapshot {
  return {
    defaultIpaPreset: ctx.storage.getSetting<IpaPreset>('defaultIpaPreset', 'sinological'),
    defaultIpaToneStyle: ctx.storage.getSetting<IpaToneStyle>(
      'defaultIpaToneStyle',
      'chao-contour'
    ),
    defaultPinyinFormat: ctx.storage.getSetting<PinyinFormat>('defaultPinyinFormat', 'tone-marks')
  };
}

export function loadMandarinConfig(ctx: PluginContext): MandarinPluginConfig {
  const schema = readMandarinSchemaDefaults(ctx);
  const saved = ctx.storage.getSetting<Partial<MandarinPluginConfig> | null>('config', null);
  const lastSchema = ctx.storage.getSetting<Partial<SchemaDefaultsSnapshot> | null>(
    'schemaSyncSnapshot',
    null
  );
  ctx.storage.setSetting('schemaSyncSnapshot', schema);

  if (saved && typeof saved === 'object') {
    const merged = createDefaultMandarinConfig(saved);
    let changed = false;
    if (lastSchema && lastSchema.defaultIpaPreset !== schema.defaultIpaPreset) {
      merged.ipaPreset = schema.defaultIpaPreset;
      merged.ipaGranular = getPresetIpaGranular(schema.defaultIpaPreset);
      changed = true;
    }
    if (lastSchema && lastSchema.defaultIpaToneStyle !== schema.defaultIpaToneStyle) {
      merged.ipaToneStyle = schema.defaultIpaToneStyle;
      changed = true;
    }
    if (lastSchema && lastSchema.defaultPinyinFormat !== schema.defaultPinyinFormat) {
      merged.pinyinFormat = schema.defaultPinyinFormat;
      changed = true;
    }
    if (changed) {
      ctx.storage.setSetting('config', merged);
    }
    return merged;
  }

  return createDefaultMandarinConfig({
    ipaPreset: schema.defaultIpaPreset,
    ipaToneStyle: schema.defaultIpaToneStyle,
    pinyinFormat: schema.defaultPinyinFormat
  });
}

interface MandarinConfigSyncDetail {
  pluginId: string;
  config: MandarinPluginConfig;
  senderId?: string;
}

export function saveMandarinConfig(
  ctx: PluginContext,
  next: MandarinPluginConfig,
  senderId?: string
): void {
  ctx.storage.setSetting('config', next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<MandarinConfigSyncDetail>(MANDARIN_CONFIG_SYNC_EVENT, {
        detail: {
          pluginId: ctx.pluginId,
          config: next,
          senderId
        }
      })
    );
  }
}

export function useMandarinConfigSync(ctx: PluginContext): {
  config: MandarinPluginConfig;
  updateConfig: (updater: (prev: MandarinPluginConfig) => MandarinPluginConfig) => void;
  resetToSchemaDefaults: () => MandarinPluginConfig;
} {
  const instanceId = useId();
  const [config, setConfig] = useState<MandarinPluginConfig>(() => loadMandarinConfig(ctx));
  const configRef = useRef<MandarinPluginConfig>(config);
  configRef.current = config;

  const updateConfig = useCallback(
    (updater: (prev: MandarinPluginConfig) => MandarinPluginConfig) => {
      const next = updater(configRef.current);
      configRef.current = next;
      setConfig(next);
      saveMandarinConfig(ctx, next, instanceId);
    },
    [ctx, instanceId]
  );

  const resetToSchemaDefaults = useCallback(() => {
    const schema = readMandarinSchemaDefaults(ctx);
    ctx.storage.setSetting('schemaSyncSnapshot', schema);
    const next = createDefaultMandarinConfig({
      ipaPreset: schema.defaultIpaPreset,
      ipaToneStyle: schema.defaultIpaToneStyle,
      pinyinFormat: schema.defaultPinyinFormat
    });
    configRef.current = next;
    setConfig(next);
    saveMandarinConfig(ctx, next, instanceId);
    return next;
  }, [ctx, instanceId]);

  useEffect(() => {
    const handleConfigSync = (ev: Event) => {
      const detail = (ev as CustomEvent<MandarinConfigSyncDetail>).detail;
      if (!detail || detail.pluginId !== ctx.pluginId) return;
      if (detail.senderId && detail.senderId === instanceId) return;
      const merged = createDefaultMandarinConfig(detail.config);
      configRef.current = merged;
      setConfig(merged);
    };

    const handleSettingChanged = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ pluginId?: string; key?: string; value?: unknown }>
      ).detail;
      if (!detail || detail.pluginId !== ctx.pluginId) return;
      const { key, value } = detail;
      if (key === 'defaultIpaPreset' && typeof value === 'string') {
        const preset = value as IpaPreset;
        const prevSnap = ctx.storage.getSetting<Partial<SchemaDefaultsSnapshot>>(
          'schemaSyncSnapshot',
          {}
        );
        ctx.storage.setSetting('schemaSyncSnapshot', { ...prevSnap, defaultIpaPreset: preset });
        if (configRef.current.ipaPreset !== preset) {
          updateConfig((c) => ({
            ...c,
            ipaPreset: preset,
            ipaGranular: getPresetIpaGranular(preset)
          }));
        }
      } else if (key === 'defaultIpaToneStyle' && typeof value === 'string') {
        const toneStyle = value as IpaToneStyle;
        const prevSnap = ctx.storage.getSetting<Partial<SchemaDefaultsSnapshot>>(
          'schemaSyncSnapshot',
          {}
        );
        ctx.storage.setSetting('schemaSyncSnapshot', {
          ...prevSnap,
          defaultIpaToneStyle: toneStyle
        });
        if (configRef.current.ipaToneStyle !== toneStyle) {
          updateConfig((c) => ({ ...c, ipaToneStyle: toneStyle }));
        }
      } else if (key === 'defaultPinyinFormat' && typeof value === 'string') {
        const pinyinFormat = value as PinyinFormat;
        const prevSnap = ctx.storage.getSetting<Partial<SchemaDefaultsSnapshot>>(
          'schemaSyncSnapshot',
          {}
        );
        ctx.storage.setSetting('schemaSyncSnapshot', {
          ...prevSnap,
          defaultPinyinFormat: pinyinFormat
        });
        if (configRef.current.pinyinFormat !== pinyinFormat) {
          updateConfig((c) => ({ ...c, pinyinFormat }));
        }
      }
    };

    window.addEventListener(MANDARIN_CONFIG_SYNC_EVENT, handleConfigSync);
    window.addEventListener('tgrid-plugin-setting-changed', handleSettingChanged);
    return () => {
      window.removeEventListener(MANDARIN_CONFIG_SYNC_EVENT, handleConfigSync);
      window.removeEventListener('tgrid-plugin-setting-changed', handleSettingChanged);
    };
  }, [ctx, instanceId, updateConfig]);

  return { config, updateConfig, resetToSchemaDefaults };
}

// ============================================================================
// Polyphone Badge Count & Overrides Sync (keyed by composite docKey)
// ============================================================================

const polyphoneCountByDoc = new Map<string, number>();
const polyphoneOverridesByDoc = new Map<string, Record<string, string>>();
const EMPTY_POLYPHONE_OVERRIDES: Record<string, string> = {};

interface PolyphoneSyncDetail {
  docKey: string;
  count: number;
}

interface PolyphoneOverridesSyncDetail {
  docKey: string;
  overrides: Record<string, string>;
}

export function publishMandarinPolyphoneCount(docKey: string, count: number): void {
  const safe = Math.max(0, Math.floor(count));
  polyphoneCountByDoc.set(docKey, safe);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<PolyphoneSyncDetail>(MANDARIN_POLYPHONE_SYNC_EVENT, {
        detail: { docKey, count: safe }
      })
    );
  }
}

export function getCachedMandarinPolyphoneCount(docKey: string): number {
  return polyphoneCountByDoc.get(docKey) ?? 0;
}

export function useMandarinPolyphoneCount(docKey: string): number {
  const [count, setCount] = useState<number>(() => getCachedMandarinPolyphoneCount(docKey));

  useEffect(() => {
    setCount(getCachedMandarinPolyphoneCount(docKey));
    const onSync = (ev: Event) => {
      const detail = (ev as CustomEvent<PolyphoneSyncDetail>).detail;
      if (!detail || detail.docKey !== docKey) return;
      setCount(detail.count);
    };
    window.addEventListener(MANDARIN_POLYPHONE_SYNC_EVENT, onSync);
    return () => window.removeEventListener(MANDARIN_POLYPHONE_SYNC_EVENT, onSync);
  }, [docKey]);

  return count;
}

export function getMandarinPolyphoneOverrides(docKey: string): Record<string, string> {
  return polyphoneOverridesByDoc.get(docKey) ?? EMPTY_POLYPHONE_OVERRIDES;
}

export function setMandarinPolyphoneOverrides(
  docKey: string,
  next: Record<string, string>
): void {
  const clean = Object.keys(next).length > 0 ? { ...next } : EMPTY_POLYPHONE_OVERRIDES;
  if (clean === EMPTY_POLYPHONE_OVERRIDES) {
    polyphoneOverridesByDoc.delete(docKey);
  } else {
    polyphoneOverridesByDoc.set(docKey, clean);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<PolyphoneOverridesSyncDetail>(MANDARIN_POLYPHONE_OVERRIDES_SYNC_EVENT, {
        detail: { docKey, overrides: clean }
      })
    );
  }
}

export function useMandarinPolyphoneOverrides(docKey: string): [
  Record<string, string>,
  (
    updater:
      | Record<string, string>
      | ((prev: Record<string, string>) => Record<string, string>)
  ) => void
] {
  const [overrides, setOverridesState] = useState<Record<string, string>>(() =>
    getMandarinPolyphoneOverrides(docKey)
  );

  useEffect(() => {
    setOverridesState(getMandarinPolyphoneOverrides(docKey));
    const onSync = (ev: Event) => {
      const detail = (ev as CustomEvent<PolyphoneOverridesSyncDetail>).detail;
      if (!detail || detail.docKey !== docKey) return;
      setOverridesState(detail.overrides);
    };
    window.addEventListener(MANDARIN_POLYPHONE_OVERRIDES_SYNC_EVENT, onSync);
    return () => window.removeEventListener(MANDARIN_POLYPHONE_OVERRIDES_SYNC_EVENT, onSync);
  }, [docKey]);

  const updateOverrides = useCallback(
    (
      updater:
        | Record<string, string>
        | ((prev: Record<string, string>) => Record<string, string>)
    ) => {
      const prev = getMandarinPolyphoneOverrides(docKey);
      const next = typeof updater === 'function' ? updater(prev) : updater;
      setMandarinPolyphoneOverrides(docKey, next);
    },
    [docKey]
  );

  return [overrides, updateOverrides];
}

// ============================================================================
// Shared Generation Runner (Undoable, Read-Mode-Guarded, Acoustic-Align-Ready)
// ============================================================================

export type RunMandarinGenerationOverrides = Partial<MandarinPluginConfig> & {
  polyphoneOverrides?: Record<string, string>;
  onPlanBuilt?: (plan: MandarinConversionPlan) => void;
};

export interface RunMandarinGenerationResult {
  ok: boolean;
  plan?: MandarinConversionPlan;
  reason?:
    | 'read-only'
    | 'no-target'
    | 'no-source-tier'
    | 'empty-manual'
    | 'empty-rows'
    | 'no-change'
    | 'cancelled'
    | 'error';
}

export async function runMandarinGeneration(
  ctx: PluginContext,
  config: MandarinPluginConfig,
  overrides?: RunMandarinGenerationOverrides
): Promise<RunMandarinGenerationResult> {
  const snapshot = ctx.document.getSnapshot();
  if (snapshot.mode === 'read') {
    ctx.ui.showToast('当前为只读模式，请先切换至编辑模式', true);
    return { ok: false, reason: 'read-only' };
  }

  const { polyphoneOverrides, onPlanBuilt, ...configOverrides } = overrides ?? {};
  const originTabId = snapshot.tabId;
  const originDocVersion = snapshot.docVersion;
  const docKey = getCurrentMandarinDocKey(originTabId);
  const resolvedPolyphoneOverrides = polyphoneOverrides ?? getMandarinPolyphoneOverrides(docKey);
  const merged = createDefaultMandarinConfig({
    ...config,
    ...configOverrides
  });

  const intervalTiers = collectIntervalTiers(snapshot.tg);
  const effectiveSourceTierIndex = intervalTiers.some((t) => t.index === merged.sourceTierIndex)
    ? merged.sourceTierIndex
    : findDefaultHanziTierIndex(intervalTiers);
  const effectiveConfig: MandarinPluginConfig =
    effectiveSourceTierIndex === merged.sourceTierIndex
      ? merged
      : { ...merged, sourceTierIndex: effectiveSourceTierIndex };

  const sourceTierSummary =
    intervalTiers.find((t) => t.index === effectiveSourceTierIndex) ?? null;

  if (!effectiveConfig.generatePinyin && !effectiveConfig.generateIpa) {
    ctx.ui.showToast('请至少勾选「生成拼音层」或「生成 IPA 层」', true);
    return { ok: false, reason: 'no-target' };
  }
  if (effectiveConfig.inputMode === 'tier' && !sourceTierSummary) {
    ctx.ui.showToast('当前文档没有可用的区间层', true);
    return { ok: false, reason: 'no-source-tier' };
  }
  if (effectiveConfig.inputMode === 'manual' && !effectiveConfig.manualText.trim()) {
    ctx.ui.showToast('请先输入要转写的汉字文本', true);
    return { ok: false, reason: 'empty-manual' };
  }

  const selectedIntervalIndices = getSelectedIndicesForTier(snapshot, effectiveSourceTierIndex);
  const targetCount = countMandarinTargets(
    snapshot,
    effectiveConfig,
    effectiveSourceTierIndex,
    selectedIntervalIndices
  );

  const useBackgroundJob =
    effectiveConfig.alignMode === 'split-acoustic' || targetCount > 50;

  try {
    const executePipeline = async (
      report?: (p: { stage: string; ratio?: number; detail?: string }) => void,
      signal?: AbortSignal
    ): Promise<MandarinConversionPlan> => {
      report?.({ stage: '汉字转写与变调分析…', ratio: 0.15 });
      const initialPlan = await buildMandarinConversionPlan(snapshot.tg, effectiveConfig, {
        selectedIntervalIndices,
        playRange: snapshot.playRange,
        polyphoneOverrides: resolvedPolyphoneOverrides
      });
      if (signal?.aborted) {
        throw new DOMException('Job cancelled', 'AbortError');
      }

      if (effectiveConfig.alignMode !== 'split-acoustic') {
        report?.({ stage: '准备写入目标层…', ratio: 0.9 });
        return initialPlan;
      }

      const audioBuffer = ctx.audio.getAudioBuffer();
      if (!audioBuffer) {
        return initialPlan;
      }

      interface RowAcousticWork {
        row: ConversionPreviewRow;
        pinyinActive: ConvertedSyllableUnit[];
        ipaActive: ConvertedSyllableUnit[];
        sameUnits: boolean;
      }

      const workItems: RowAcousticWork[] = [];
      for (const row of initialPlan.rows) {
        const syllables = row.syllables ?? [];
        const pinyinActive = effectiveConfig.generatePinyin
          ? syllables.filter((u) => u.pinyin.length > 0)
          : [];
        const ipaActive = effectiveConfig.generateIpa
          ? syllables.filter((u) => u.ipa.length > 0)
          : [];
        const needsPinyin = pinyinActive.length >= 2;
        const needsIpa = ipaActive.length >= 2;
        if (!needsPinyin && !needsIpa) continue;
        const sameUnits =
          needsPinyin &&
          needsIpa &&
          pinyinActive.length === ipaActive.length &&
          pinyinActive.every((u, idx) => u === ipaActive[idx]);
        workItems.push({ row, pinyinActive, ipaActive, sameUnits });
      }

      const pinyinCutsByInterval = new Map<number, number[]>();
      const ipaCutsByInterval = new Map<number, number[]>();
      const audioOffset = ctx.audio.getActiveAudioMeta().offset;

      const runAcousticForUnits = async (
        row: ConversionPreviewRow,
        units: readonly ConvertedSyllableUnit[]
      ): Promise<number[] | null> => {
        if (units.length < 2) return null;
        const res = await alignSplitBoundariesAcoustically({
          audioBuffer,
          xmin: row.xmin,
          xmax: row.xmax,
          granularity: 'syllable',
          durationWeights: units.map((u) => u.durationWeight),
          acousticClasses: units.map((u) => u.acousticClass),
          useNn: useEditorStore.getState().acousticEngineMode === 'neural',
          audioOffset
        });
        return res && res.usedAcoustic && res.cuts.length === units.length - 1
          ? res.cuts
          : null;
      };

      for (let i = 0; i < workItems.length; i++) {
        if (signal?.aborted) {
          throw new DOMException('Job cancelled', 'AbortError');
        }
        const { row, pinyinActive, ipaActive, sameUnits } = workItems[i];
        report?.({
          stage: `声学边界对齐 (${i + 1}/${workItems.length})`,
          ratio: 0.2 + ((i + 1) / Math.max(1, workItems.length)) * 0.68,
          detail: row.sourceText.slice(0, 20)
        });

        if (sameUnits) {
          const cuts = await runAcousticForUnits(row, ipaActive);
          if (cuts) {
            pinyinCutsByInterval.set(row.intervalIndex, cuts);
            ipaCutsByInterval.set(row.intervalIndex, cuts);
          }
        } else {
          if (pinyinActive.length >= 2) {
            const pCuts = await runAcousticForUnits(row, pinyinActive);
            if (pCuts) pinyinCutsByInterval.set(row.intervalIndex, pCuts);
          }
          if (signal?.aborted) {
            throw new DOMException('Job cancelled', 'AbortError');
          }
          if (ipaActive.length >= 2) {
            const iCuts = await runAcousticForUnits(row, ipaActive);
            if (iCuts) ipaCutsByInterval.set(row.intervalIndex, iCuts);
          }
        }
      }

      if (signal?.aborted) {
        throw new DOMException('Job cancelled', 'AbortError');
      }

      report?.({ stage: '生成目标层区间…', ratio: 0.94 });
      return buildMandarinConversionPlan(snapshot.tg, effectiveConfig, {
        selectedIntervalIndices,
        playRange: snapshot.playRange,
        polyphoneOverrides: resolvedPolyphoneOverrides,
        acousticCutsByRole: {
          pinyin: pinyinCutsByInterval,
          ipa: ipaCutsByInterval
        }
      });
    };

    const finalPlan = useBackgroundJob
      ? await ctx.jobs.runJob('拼音与 IPA 转换', (jobCtx) =>
          executePipeline(jobCtx.report, jobCtx.signal)
        ).promise
      : await executePipeline();

    // Guard against cross-tab / cross-document / concurrent-edit write-back after async acoustic alignment
    const latestSnapshot = ctx.document.getSnapshot();
    const latestDocKey = getCurrentMandarinDocKey(latestSnapshot.tabId);
    if (
      latestSnapshot.tabId !== originTabId ||
      latestDocKey !== docKey ||
      latestSnapshot.docVersion !== originDocVersion
    ) {
      ctx.ui.showToast('当前文档已切换或被修改，已取消写入以避免覆盖其他文档', true);
      return { ok: false, plan: finalPlan, reason: 'cancelled' };
    }

    publishMandarinPolyphoneCount(docKey, finalPlan.polyphones.length);
    onPlanBuilt?.(finalPlan);

    if (finalPlan.rows.length === 0) {
      ctx.ui.showToast('当前选定范围内没有可转写的区间', true);
      return { ok: false, plan: finalPlan, reason: 'empty-rows' };
    }

    const targetTierNames = [
      ...finalPlan.summary.createdTierNames,
      ...finalPlan.summary.updatedTierNames
    ];

    const commitRes = await ctx.document.commitMutation(
      (draft, mCtx) => applyMandarinConversionPlan(draft, mCtx, finalPlan),
      {
        title: `普通话拼音/IPA 转写（${finalPlan.summary.convertedRows} 条）`,
        detail: targetTierNames.join(' / '),
        icon: 'ipaMode',
        tierName: targetTierNames[0]
      }
    );

    if (commitRes.ok) {
      ctx.ui.showToast(
        `已写入 ${finalPlan.summary.convertedRows} 条转写至「${targetTierNames.join('、')}」`
      );
      return { ok: true, plan: finalPlan };
    }
    if (commitRes.reason === 'no-change') {
      ctx.ui.showToast('目标层内容无变化');
      return { ok: false, plan: finalPlan, reason: 'no-change' };
    }
    if (commitRes.reason === 'read-only') {
      ctx.ui.showToast('只读模式下不可写入标注层', true);
      return { ok: false, plan: finalPlan, reason: 'read-only' };
    }
    ctx.ui.showToast('写入目标层失败', true);
    return { ok: false, plan: finalPlan, reason: 'error' };
  } catch (err) {
    const isAborted = err instanceof DOMException && err.name === 'AbortError';
    if (isAborted) {
      ctx.ui.showToast('已取消转换任务');
      return { ok: false, reason: 'cancelled' };
    }
    ctx.ui.showToast(
      `转换失败：${err instanceof Error ? err.message : String(err)}`,
      true
    );
    return { ok: false, reason: 'error' };
  }
}

// ============================================================================
// Scoped Local Plugin SVG Renderer (Zero Global Style Leakage)
// ============================================================================

const INTERACTIVE_PARENT =
  ':where(button, a, [role="button"]):not(:disabled):not([aria-disabled="true"])';

function splitCssSelectors(selectorList: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < selectorList.length; i++) {
    const ch = selectorList[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function scopeLocalSvgCss(rawCss: string, scopeClass: string): string {
  const stripped = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  let i = 0;
  const n = stripped.length;

  const rewriteRootSelector = (clean: string): string[] | null => {
    if (clean === 'svg') {
      return [`.${scopeClass} > svg`];
    }
    if (clean.startsWith('svg:hover') && /^($|[\s.#:>~+[])/.test(clean.slice(9))) {
      const rest = clean.slice(9);
      return [
        `.${scopeClass}:hover > svg${rest}`,
        `${INTERACTIVE_PARENT}:hover .${scopeClass} > svg${rest}`
      ];
    }
    if (clean.startsWith('svg:active') && /^($|[\s.#:>~+[])/.test(clean.slice(10))) {
      const rest = clean.slice(10);
      return [
        `.${scopeClass}:active > svg${rest}`,
        `${INTERACTIVE_PARENT}:active .${scopeClass} > svg${rest}`
      ];
    }
    if (clean.startsWith('svg') && /^[\s.#:>~+[]/.test(clean.slice(3))) {
      const rest = clean.slice(3);
      return [`.${scopeClass} > svg${rest}`];
    }
    return null;
  };

  while (i < n) {
    while (i < n && /\s/.test(stripped[i])) i++;
    if (i >= n) break;

    const headerStart = i;
    while (i < n && stripped[i] !== '{') i++;
    if (i >= n) break;
    const header = stripped.slice(headerStart, i).trim();

    let depth = 0;
    const bodyStart = i + 1;
    while (i < n) {
      if (stripped[i] === '{') depth++;
      else if (stripped[i] === '}') {
        depth--;
        if (depth === 0) break;
      }
      i++;
    }
    const body = stripped.slice(bodyStart, i).trim();
    i++;

    if (!header || !body) continue;
    if (header.startsWith('@keyframes')) {
      out.push(`${header} { ${body} }`);
      continue;
    }

    const scopedSelectors: string[] = [];
    for (const sel of splitCssSelectors(header)) {
      const clean = sel.replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      const rewritten = rewriteRootSelector(clean);
      if (rewritten) {
        scopedSelectors.push(...rewritten);
      } else {
        scopedSelectors.push(`.${scopeClass} ${clean}`);
      }
    }

    if (scopedSelectors.length > 0) {
      const safeBody = body.replace(/\bcursor\s*:\s*[^;]+;?/gi, '').trim();
      if (safeBody) {
        out.push(`${scopedSelectors.join(', ')} { ${safeBody} }`);
      }
    }
  }

  return out.join('\n');
}

function sanitizeAndScopeLocalSvg(rawSvg: string, scopeClass: string, idPrefix: string): string | null {
  const trimmed = rawSvg.trim();
  const openMatch = trimmed.match(/<svg\b([^>]*)>/i);
  const closeIdx = trimmed.lastIndexOf('</svg>');
  if (!openMatch || closeIdx === -1) return null;

  const openAttrs = openMatch[1];
  const viewBoxMatch = openAttrs.match(/\bviewBox\s*=\s*"([^"]+)"/i);
  const fillMatch = openAttrs.match(/\bfill\s*=\s*"([^"]+)"/i);
  const viewBox = viewBoxMatch ? viewBoxMatch[1] : '0 0 16 16';
  const fillAttr = fillMatch ? ` fill="${fillMatch[1]}"` : '';

  let inner = trimmed.slice(openMatch.index! + openMatch[0].length, closeIdx);
  inner = inner
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:xlink:)?href\s*=\s*["']\s*javascript:[^"']*["']/gi, '');

  const styleChunks: string[] = [];
  inner = inner.replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (_m, cssText: string) => {
    const scoped = scopeLocalSvgCss(cssText, scopeClass);
    if (scoped) styleChunks.push(scoped);
    return '';
  });

  inner = inner
    .replace(/\bid="([^"]+)"/g, `id="${idPrefix}$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${idPrefix}$1)`)
    .replace(/\b((?:xlink:)?href)="#([^"]+)"/g, `$1="#${idPrefix}$2"`);

  const styleBlock = styleChunks.length > 0 ? `<style>${styleChunks.join('\n')}</style>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="100%" height="100%"${fillAttr} aria-hidden="true" style="display:block;overflow:visible">${styleBlock}${inner}</svg>`;
}

export interface LocalPluginSvgProps {
  svg: string;
  size?: number;
  className?: string;
}

export const LocalPluginSvg: React.FC<LocalPluginSvgProps> = ({ svg, size = 16, className }) => {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const scopeClass = `mp-svg-${safeId}`;
  const idPrefix = `mp_${safeId}_`;

  const scopedHtml = useMemo(
    () => sanitizeAndScopeLocalSvg(svg, scopeClass, idPrefix),
    [svg, scopeClass, idPrefix]
  );

  if (!scopedHtml) return null;

  return React.createElement('span', {
    className: `mp-local-svg ${scopeClass}${className ? ` ${className}` : ''}`,
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: size,
      height: size,
      flexShrink: 0,
      lineHeight: 0
    },
    'aria-hidden': true,
    dangerouslySetInnerHTML: { __html: scopedHtml }
  });
};
