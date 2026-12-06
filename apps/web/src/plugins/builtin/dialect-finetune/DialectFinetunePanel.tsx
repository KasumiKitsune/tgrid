import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPlatformBridge } from '../../../bridge/PlatformBridge';
import { ensureBuiltinNnWeights } from '../../../utils/nnWeightDownloader';
import type {
  FinetuneIntensity,
  FinetuneOutputResult
} from '../../../bridge/types';
import { CustomSelect, type CustomSelectOption } from '../../../components/CustomSelect';
import { UiIcon } from '../../../components/Icons';
import { ToggleSwitch } from '../../../components/ToggleSwitch';
import { CollapsibleSection } from '../../../components/sidebar/CollapsibleSection';
import { useEditorStore } from '../../../store/useEditorStore';
import '../../../styles/vadPanel.css';
import {
  useModelProfileStore,
  type CustomModelProfile,
  type ModelKind
} from '../../modelStore';
import type { PluginDocumentSnapshot, PluginPanelProps } from '../../types';
import {
  collectAndFeedSamples,
  collectIntervalTiers,
  computeCurrentDocReadiness,
  formatDurationPlain,
  inferDefaultTierNames,
  scanCorpusReadiness,
  yieldToUi,
  type ReadinessStats
} from './datasetCollector';

const NONE_TIER_VALUE = '__none__';

type SourceMode = 'current' | 'corpus';
type ModelFilterKind = 'all' | ModelKind;

interface StoredPrefs {
  targetSeg: boolean;
  targetVad: boolean;
  blankIsSilence: boolean;
  intensity: FinetuneIntensity;
  sylTierName: string | null;
  phoneTierName: string | null;
}

interface RunBannerResult {
  improved: boolean;
  items: Array<{
    kind: ModelKind;
    name: string;
    beforeScore: number;
    afterScore: number;
    improved: boolean;
  }>;
}

function suggestModelName(rawName: string | null | undefined): string {
  const base = (rawName ?? '')
    .trim()
    .replace(/\.(TextGrid|wav|mp3|flac|ogg|m4a|aac|opus)$/i, '')
    .replace(/[_-]+$/g, '')
    .trim();
  if (!base || base === '新建空白标注' || base === '未命名') {
    return '';
  }
  return base.slice(0, 24);
}

function formatCreatedAt(ts: number): string {
  try {
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return '';
  }
}

function formatScorePct(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(100, Math.round(score)));
}

function formatProfileSummaryPlain(profile: CustomModelProfile): string {
  const s = profile.summary;
  if (!s) {
    return profile.source === 'imported' ? '已导入方言模型' : '已适配方言模型';
  }
  const before = formatScorePct(s.beforeScore);
  const after = formatScorePct(s.afterScore);
  if (profile.kind === 'seg') {
    return `匹配度 ${before}%→${after}% · ${s.boundaryCount} 个边界`;
  }
  return `匹配度 ${before}%→${after}% · ${formatDurationPlain(s.speechSec)}`;
}

function sanitizeExportFilename(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\.tgnn$/i, '');
  return cleaned || 'dialect-model';
}

function triggerWebBlobDownload(filename: string, bytes: Uint8Array): void {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function toFriendlyFinetuneError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();

  if (lower.includes('too short') || lower.includes('50 ms') || lower.includes('60 ms')) {
    return '音频片段太短，请使用更长的录音再试';
  }
  if (lower.includes('invalid audio') || lower.includes('sample_rate')) {
    return '录音格式或采样率暂不支持，请更换清晰录音后重试';
  }
  if (
    lower.includes('no annotated phone or syllable boundaries') ||
    lower.includes('boundary') ||
    lower.includes('boundaries')
  ) {
    return '所选层级中没有找到有效的切分边界，请检查层级选择';
  }
  if (
    lower.includes('no valid training frames') ||
    lower.includes('no valid') ||
    lower.includes('0 samples')
  ) {
    return '可用标注内容不足，请补充标注后再试';
  }
  if (lower.includes('session not found') || lower.includes('not prepared')) {
    return '优化任务已中断或过期，请重新开始';
  }
  if (lower.includes('model') && (lower.includes('crc') || lower.includes('header') || lower.includes('arch'))) {
    return '生成的模型文件校验未通过，请重试';
  }

  const trimmed = raw.trim();
  const hasChinese = /[\u4e00-\u9fff]/.test(trimmed);
  const strippedBenign = trimmed.replace(
    /(?:\.(?:wav|mp3|flac|ogg|m4a|aac|opus|textgrid|tgnn)|\b(?:wav|textgrid|tgnn|pcm|ipa|vad|seg|f0|hz|khz|ms)\b)/gi,
    ''
  );
  const hasTechnicalEnglish =
    /(?:\b(?:error|exception|typeerror|rangeerror|syntaxerror|panic|unwrap|undefined|null|nan|wasm|tauri|invoke|failed|cannot|invalid)\b|[a-z]+_[a-z_]+)/i.test(
      strippedBenign
    );
  if (hasChinese && !hasTechnicalEnglish) {
    return trimmed;
  }
  return '模型优化未完成，请检查音频与标注后重试';
}

export const DialectFinetunePanel: React.FC<PluginPanelProps> = ({ ctx }) => {
  // Reactive document & corpus snapshot
  const [snapshot, setSnapshot] = useState<PluginDocumentSnapshot>(() =>
    ctx.document.getSnapshot()
  );
  const storeTabs = useEditorStore((s) => s.tabs);
  const storeActiveTabId = useEditorStore((s) => s.activeTabId);
  const storeAudioDuration = useEditorStore((s) => s.audioDuration);
  const storeAudioName = useEditorStore((s) => s.audioName);
  const storeDocVersion = useEditorStore((s) => s.docVersion);
  const acousticEngineMode = useEditorStore((s) => s.acousticEngineMode);
  const setAcousticEngineMode = useEditorStore((s) => s.setAcousticEngineMode);

  useEffect(() => {
    const disp = ctx.document.onDidChange(() => {
      setSnapshot(ctx.document.getSnapshot());
    });
    return () => disp.dispose();
  }, [ctx]);

  useEffect(() => {
    setSnapshot(ctx.document.getSnapshot());
  }, [ctx, storeTabs, storeActiveTabId, storeAudioDuration, storeAudioName, storeDocVersion]);

  // Reactive Model Profile Store
  const hydrated = useModelProfileStore((s) => s.hydrated);
  const profiles = useModelProfileStore((s) => s.profiles);
  const activeSegId = useModelProfileStore((s) => s.activeSegId);
  const activeVadId = useModelProfileStore((s) => s.activeVadId);
  const modelStoreBusy = useModelProfileStore((s) => s.busy);

  useEffect(() => {
    if (!hydrated) {
      void ctx.models.hydrate();
    }
  }, [ctx, hydrated]);

  // Active corpus detection
  const activeCorpus = useMemo(() => {
    void storeTabs;
    void storeActiveTabId;
    return ctx.corpus.getActiveCorpus();
  }, [ctx, storeTabs, storeActiveTabId]);

  const corpusItems = useMemo(() => {
    if (!activeCorpus) return [];
    return ctx.corpus.listItems().filter((it) => !it.missing && it.status !== 'trash');
  }, [ctx, activeCorpus]);

  const hasCorpus = Boolean(activeCorpus && corpusItems.length > 0);

  // Persistent panel preferences
  const [prefs, setPrefs] = useState<StoredPrefs>(() => ({
    targetSeg: ctx.storage.getSetting<boolean>('targetSeg', true),
    targetVad: ctx.storage.getSetting<boolean>('targetVad', false),
    blankIsSilence: ctx.storage.getSetting<boolean>('blankIsSilence', false),
    intensity: ctx.storage.getSetting<FinetuneIntensity>('intensity', 'balanced'),
    sylTierName: ctx.storage.getSetting<string | null>('sylTierName', null),
    phoneTierName: ctx.storage.getSetting<string | null>('phoneTierName', null)
  }));

  const updatePrefs = useCallback(
    (updater: (prev: StoredPrefs) => StoredPrefs) => {
      setPrefs((prev) => {
        const next = updater(prev);
        ctx.storage.setSetting('targetSeg', next.targetSeg);
        ctx.storage.setSetting('targetVad', next.targetVad);
        ctx.storage.setSetting('blankIsSilence', next.blankIsSilence);
        ctx.storage.setSetting('intensity', next.intensity);
        ctx.storage.setSetting('sylTierName', next.sylTierName);
        ctx.storage.setSetting('phoneTierName', next.phoneTierName);
        return next;
      });
    },
    [ctx]
  );

  // Source mode: auto-selects corpus when opened unless user explicitly picked current
  const [sourceMode, setSourceMode] = useState<SourceMode>(() =>
    hasCorpus ? 'corpus' : 'current'
  );
  const userPickedSourceRef = useRef(false);
  const prevCorpusIdRef = useRef<string | null>(activeCorpus?.projectId ?? null);

  useEffect(() => {
    const nextCorpusId = activeCorpus?.projectId ?? null;
    if (nextCorpusId !== prevCorpusIdRef.current) {
      prevCorpusIdRef.current = nextCorpusId;
      userPickedSourceRef.current = false;
      setSourceMode(nextCorpusId && corpusItems.length > 0 ? 'corpus' : 'current');
    } else if (!hasCorpus && sourceMode === 'corpus') {
      setSourceMode('current');
    } else if (hasCorpus && !userPickedSourceRef.current && sourceMode !== 'corpus') {
      setSourceMode('corpus');
    }
  }, [activeCorpus?.projectId, corpusItems.length, hasCorpus, sourceMode]);

  // Model name suggestion (non-overwriting once edited by user)
  const suggestedName = useMemo(() => {
    if (sourceMode === 'corpus' && activeCorpus?.projectName) {
      return suggestModelName(activeCorpus.projectName);
    }
    return suggestModelName(snapshot.filename || storeAudioName);
  }, [activeCorpus?.projectName, snapshot.filename, sourceMode, storeAudioName]);

  const [modelName, setModelName] = useState<string>(() => suggestedName);
  const nameEditedRef = useRef(false);
  useEffect(() => {
    if (!nameEditedRef.current) {
      setModelName(suggestedName);
    }
  }, [suggestedName]);

  // Available tier names & auto-inference
  const currentDocTierNames = useMemo(
    () => collectIntervalTiers(snapshot.tg).map((t) => t.name),
    [snapshot.tg]
  );

  const [corpusTierNames, setCorpusTierNames] = useState<string[]>([]);
  const availableTierNames = useMemo(() => {
    if (sourceMode === 'corpus' && corpusTierNames.length > 0) {
      const merged = [...corpusTierNames];
      for (const n of currentDocTierNames) {
        if (!merged.includes(n)) merged.push(n);
      }
      return merged;
    }
    return currentDocTierNames;
  }, [corpusTierNames, currentDocTierNames, sourceMode]);

  const inferredTiers = useMemo(
    () => inferDefaultTierNames(availableTierNames),
    [availableTierNames]
  );

  const tierChoiceEditedRef = useRef(false);
  const effectiveSylTierName = useMemo(() => {
    if (tierChoiceEditedRef.current) {
      if (prefs.sylTierName === null) return null;
      if (availableTierNames.includes(prefs.sylTierName)) return prefs.sylTierName;
    }
    if (prefs.sylTierName && availableTierNames.includes(prefs.sylTierName)) {
      return prefs.sylTierName;
    }
    return inferredTiers.sylTierName;
  }, [availableTierNames, inferredTiers.sylTierName, prefs.sylTierName]);

  const effectivePhoneTierName = useMemo(() => {
    if (tierChoiceEditedRef.current) {
      if (prefs.phoneTierName === null) return null;
      if (availableTierNames.includes(prefs.phoneTierName)) return prefs.phoneTierName;
    }
    if (prefs.phoneTierName && availableTierNames.includes(prefs.phoneTierName)) {
      return prefs.phoneTierName;
    }
    return inferredTiers.phoneTierName;
  }, [availableTierNames, inferredTiers.phoneTierName, prefs.phoneTierName]);

  const vadOnlyMode = !prefs.targetSeg && prefs.targetVad;
  const activeSylTierName = vadOnlyMode
    ? (effectiveSylTierName ?? effectivePhoneTierName)
    : effectiveSylTierName;
  const activePhoneTierName = vadOnlyMode ? null : effectivePhoneTierName;

  // Readiness calculation
  const [corpusReadiness, setCorpusReadiness] = useState<ReadinessStats | null>(null);
  const [scanningCorpus, setScanningCorpus] = useState(false);

  useEffect(() => {
    if (sourceMode !== 'corpus' || !hasCorpus) {
      setCorpusReadiness(null);
      setScanningCorpus(false);
      return;
    }
    const ac = new AbortController();
    setScanningCorpus(true);
    const timer = window.setTimeout(() => {
      void scanCorpusReadiness(
        ctx,
        activeSylTierName,
        activePhoneTierName,
        ac.signal,
        prefs.blankIsSilence
      )
        .then((stats) => {
          if (ac.signal.aborted) return;
          setCorpusReadiness(stats);
          if (stats.tierNames.length > 0) {
            setCorpusTierNames(stats.tierNames);
          }
          setScanningCorpus(false);
        })
        .catch(() => {
          if (!ac.signal.aborted) {
            setScanningCorpus(false);
          }
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [
    ctx,
    activePhoneTierName,
    activeSylTierName,
    hasCorpus,
    prefs.blankIsSilence,
    sourceMode,
    storeDocVersion,
    activeCorpus?.activeItemId
  ]);

  const readiness: ReadinessStats = useMemo(() => {
    if (sourceMode === 'corpus') {
      return (
        corpusReadiness ?? {
          fileCount: corpusItems.length,
          annotatedFileCount: 0,
          speechSec: 0,
          sylSpeechSec: 0,
          phoneSpeechSec: 0,
          tierCoverageImbalance: false,
          boundaryCount: 0,
          spanCount: 0,
          hasAudio: false,
          tierNames: availableTierNames
        }
      );
    }
    return computeCurrentDocReadiness(
      ctx,
      snapshot,
      activeSylTierName,
      activePhoneTierName,
      prefs.blankIsSilence
    );
  }, [
    activePhoneTierName,
    activeSylTierName,
    availableTierNames,
    corpusItems.length,
    corpusReadiness,
    ctx,
    prefs.blankIsSilence,
    snapshot,
    sourceMode
  ]);

  const anyTierChosen = activeSylTierName !== null || activePhoneTierName !== null;
  const anyTargetChosen = prefs.targetSeg || prefs.targetVad;

  const enoughData = useMemo(() => {
    if (!readiness.hasAudio || !anyTierChosen || !anyTargetChosen) return false;
    if (prefs.targetSeg && !prefs.targetVad) {
      return readiness.boundaryCount >= 5;
    }
    if (!prefs.targetSeg && prefs.targetVad) {
      return readiness.spanCount >= 2;
    }
    return readiness.boundaryCount >= 5 || readiness.spanCount >= 2;
  }, [
    anyTargetChosen,
    anyTierChosen,
    prefs.targetSeg,
    prefs.targetVad,
    readiness.boundaryCount,
    readiness.hasAudio,
    readiness.spanCount
  ]);

  const isSparseData =
    enoughData &&
    readiness.speechSec < 60 &&
    readiness.spanCount < 30 &&
    readiness.boundaryCount < 30;

  // Optimization running state
  const [running, setRunning] = useState(false);
  const [runProgress, setRunProgress] = useState<{
    stage: string;
    ratio: number;
    detail?: string;
  } | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<RunBannerResult | null>(null);
  const activeJobCancelRef = useRef<(() => void) | null>(null);
  const localJobIdRef = useRef<string | null>(null);

  // Sync with any running job for this plugin on mount (prevents concurrent double-training after sidebar switch)
  useEffect(() => {
    const syncRunningJob = (): boolean => {
      const activeJob = ctx.jobs
        .listJobs()
        .find((j) => j.pluginId === ctx.pluginId && j.status === 'running');
      if (activeJob) {
        if (localJobIdRef.current !== activeJob.id) {
          setRunning(true);
          setRunProgress({
            stage: activeJob.stage || '正在优化方言模型…',
            ratio: typeof activeJob.ratio === 'number' ? activeJob.ratio : 0.1,
            detail: activeJob.detail
          });
          activeJobCancelRef.current = () => ctx.jobs.cancelJob(activeJob.id);
        }
        return true;
      }
      if (!localJobIdRef.current) {
        setRunning(false);
        setRunProgress(null);
        activeJobCancelRef.current = null;
      }
      return false;
    };

    if (!syncRunningJob()) return;
    const timer = window.setInterval(() => {
      if (!syncRunningJob()) {
        window.clearInterval(timer);
      }
    }, 300);
    return () => window.clearInterval(timer);
  }, [ctx]);

  // Model list filter & delete confirmation
  const [modelFilter, setModelFilter] = useState<ModelFilterKind>('all');
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filteredProfiles = useMemo(() => {
    if (modelFilter === 'all') return profiles;
    return profiles.filter((p) => p.kind === modelFilter);
  }, [modelFilter, profiles]);

  const isBuiltinActiveForFilter = useMemo(() => {
    if (modelFilter === 'seg') return activeSegId === null;
    if (modelFilter === 'vad') return activeVadId === null;
    return activeSegId === null && activeVadId === null;
  }, [activeSegId, activeVadId, modelFilter]);

  // Tier select options
  const tierSelectOptions = useMemo<CustomSelectOption<string>[]>(() => {
    const opts: CustomSelectOption<string>[] = [{ value: NONE_TIER_VALUE, label: '不使用' }];
    for (const name of availableTierNames) {
      opts.push({ value: name, label: name });
    }
    return opts;
  }, [availableTierNames]);

  // Start optimization handler
  const handleStartAdaptation = useCallback(() => {
    if (
      running ||
      ctx.jobs.listJobs().some((j) => j.pluginId === ctx.pluginId && j.status === 'running')
    ) {
      return;
    }
    if (!anyTargetChosen) {
      ctx.ui.showToast('请至少选择一项要优化的功能', true);
      return;
    }
    if (!anyTierChosen) {
      ctx.ui.showToast('请至少选择一个标注层作为学习依据', true);
      return;
    }
    if (!readiness.hasAudio) {
      ctx.ui.showToast('请先载入对应的录音文件', true);
      return;
    }
    if (!enoughData) {
      ctx.ui.showToast('当前标注还太少，请至少标注 5 个边界或 2 段有声区间', true);
      return;
    }

    const baseDisplayName =
      modelName.trim() ||
      suggestedName ||
      (prefs.targetSeg && !prefs.targetVad
        ? '我的方言切分模型'
        : !prefs.targetSeg && prefs.targetVad
          ? '我的方言语音检测'
          : '我的方言模型');

    setRunning(true);
    setRunError(null);
    setLastResult(null);
    setRunProgress({ stage: '正在准备方言适配…', ratio: 0.02 });

    const jobTitle = `方言适配：${baseDisplayName}`;
    const handle = ctx.jobs.runJob(jobTitle, async ({ signal, report }) => {
      const bridge = getPlatformBridge();
      const createdSessionIds: number[] = [];
      let segSessionId: number | null = null;
      let vadSessionId: number | null = null;

      const checkAborted = () => {
        if (signal.aborted) {
          throw new DOMException('Cancelled', 'AbortError');
        }
      };

      const updateStage = (stage: string, ratio: number, detail?: string) => {
        const clamped = Math.max(0, Math.min(1, ratio));
        report({ stage, ratio: clamped, detail });
        setRunProgress({ stage, ratio: clamped, detail });
      };

      const sessionKinds: Record<number, 'seg' | 'vad'> = {};

      try {
        checkAborted();
        if (prefs.targetSeg) {
          updateStage('正在准备内置切分权重…', 0.04);
          await ensureBuiltinNnWeights('seg');
          checkAborted();
          segSessionId = await bridge.finetuneCreateSession('seg', {
            intensity: prefs.intensity,
            blankIsSilence: prefs.blankIsSilence,
            trainPhone: activePhoneTierName !== null,
            trainSyl: activeSylTierName !== null
          });
          createdSessionIds.push(segSessionId);
          sessionKinds[segSessionId] = 'seg';
        }
        if (prefs.targetVad) {
          updateStage('正在准备内置有声段检测权重…', 0.06);
          await ensureBuiltinNnWeights('vad');
          checkAborted();
          vadSessionId = await bridge.finetuneCreateSession('vad', {
            intensity: prefs.intensity,
            blankIsSilence: prefs.blankIsSilence
          });
          createdSessionIds.push(vadSessionId);
          sessionKinds[vadSessionId] = 'vad';
        }

        await collectAndFeedSamples({
          ctx,
          sessionIds: createdSessionIds,
          sessionKinds,
          sourceMode,
          sylTierName: activeSylTierName,
          phoneTierName: activePhoneTierName,
          blankIsSilence: prefs.blankIsSilence,
          signal,
          onProgress: (stage, ratio) => updateStage(stage, ratio)
        });

        checkAborted();
        updateStage('正在分析方言语音特征…', 0.3);
        await yieldToUi();

        const segSummary =
          segSessionId !== null ? await bridge.finetunePrepareSession(segSessionId) : null;
        checkAborted();
        const vadSummary =
          vadSessionId !== null ? await bridge.finetunePrepareSession(vadSessionId) : null;
        checkAborted();

        const segEpochs = segSummary?.totalEpochs ?? 0;
        const vadEpochs = vadSummary?.totalEpochs ?? 0;
        const totalEpochs = Math.max(1, segEpochs + vadEpochs);
        let doneEpochs = 0;

        const formatEpochMetricsDetail = (
          epochIdx: number,
          epochTotal: number,
          trainLoss: number,
          valScore: number
        ): string => {
          const lossStr = Number.isFinite(trainLoss) ? trainLoss.toFixed(3) : '-';
          const valStr = `${formatScorePct(valScore)}%`;
          return `轮次 ${epochIdx}/${epochTotal} · 损失 ${lossStr} · 验证匹配度 ${valStr}`;
        };

        if (segSessionId !== null && segEpochs > 0) {
          for (let e = 0; e < segEpochs; e++) {
            checkAborted();
            const metrics = await bridge.finetuneStepEpoch(segSessionId);
            doneEpochs++;
            const pct = Math.round((doneEpochs / totalEpochs) * 100);
            const ratio = 0.34 + (doneEpochs / totalEpochs) * 0.58;
            const detail = formatEpochMetricsDetail(
              metrics.epoch || e + 1,
              metrics.totalEpochs || segEpochs,
              metrics.trainLoss,
              metrics.valScore
            );
            updateStage(`正在学习你的切分习惯… ${pct}%`, ratio, detail);
            await yieldToUi();
          }
        }

        if (vadSessionId !== null && vadEpochs > 0) {
          for (let e = 0; e < vadEpochs; e++) {
            checkAborted();
            const metrics = await bridge.finetuneStepEpoch(vadSessionId);
            doneEpochs++;
            const pct = Math.round((doneEpochs / totalEpochs) * 100);
            const ratio = 0.34 + (doneEpochs / totalEpochs) * 0.58;
            const detail = formatEpochMetricsDetail(
              metrics.epoch || e + 1,
              metrics.totalEpochs || vadEpochs,
              metrics.trainLoss,
              metrics.valScore
            );
            updateStage(`正在学习你的有声段习惯… ${pct}%`, ratio, detail);
            await yieldToUi();
          }
        }

        checkAborted();
        updateStage('正在保存模型…', 0.96);
        await yieldToUi();

        const results: RunBannerResult['items'] = [];

        const finishAndSave = async (
          sid: number,
          kind: ModelKind,
          displayName: string
        ): Promise<FinetuneOutputResult> => {
          const out = await bridge.finetuneFinishSession(sid, displayName);
          const trainedSummary = {
            speechSec: out.speechSec,
            boundaryCount: out.boundaryCount,
            fileCount: out.fileCount,
            beforeScore: out.beforeScore,
            afterScore: out.afterScore
          };
          if (out.improved) {
            await ctx.models.saveAndActivateProfile({
              name: displayName,
              kind,
              source: 'trained',
              bytes: out.tgnnBytes,
              modelTag: displayName,
              summary: trainedSummary
            });
          } else {
            const rand = Math.random().toString(36).slice(2, 8);
            await useModelProfileStore.getState().restoreModelProfile(
              {
                id: `mdl_${kind}_${Date.now().toString(36)}_${rand}`,
                name: displayName,
                kind,
                createdAt: Date.now(),
                sizeBytes: out.tgnnBytes.byteLength,
                source: 'trained',
                modelTag: displayName,
                summary: trainedSummary
              },
              out.tgnnBytes
            );
          }
          results.push({
            kind,
            name: displayName,
            beforeScore: out.beforeScore,
            afterScore: out.afterScore,
            improved: out.improved
          });
          return out;
        };

        if (segSessionId !== null) {
          await finishAndSave(segSessionId, 'seg', baseDisplayName);
        }
        checkAborted();
        if (vadSessionId !== null) {
          const vadName =
            segSessionId !== null ? `${baseDisplayName}（有声段）` : baseDisplayName;
          await finishAndSave(vadSessionId, 'vad', vadName);
        }

        return results;
      } finally {
        for (const sid of createdSessionIds) {
          await bridge.finetuneDropSession(sid).catch(() => {});
        }
      }
    });

    localJobIdRef.current = handle.jobId;
    activeJobCancelRef.current = handle.cancel;

    void handle.promise
      .then((items) => {
        const anyImproved = items.some((it) => it.improved);
        setLastResult({ improved: anyImproved, items });

        if (anyImproved) {
          const bestItem = items.find((it) => it.improved) ?? items[0];
          const b = formatScorePct(bestItem.beforeScore);
          const a = formatScorePct(bestItem.afterScore);
          ctx.ui.showToast(`优化完成，已自动启用「${bestItem.name}」· 匹配度 ${b}% → ${a}%`);
        } else {
          ctx.ui.showToast('本次适配未明显提升，已保存但未自动启用，可在下方手动试用');
        }
      })
      .catch((err) => {
        const aborted = err instanceof DOMException && err.name === 'AbortError';
        if (aborted) {
          ctx.ui.showToast('已取消模型优化');
        } else {
          const msg = toFriendlyFinetuneError(err);
          setRunError(msg);
          ctx.ui.showToast(msg, true);
        }
      })
      .finally(() => {
        localJobIdRef.current = null;
        activeJobCancelRef.current = null;
        setRunning(false);
        setRunProgress(null);
      });
  }, [
    activePhoneTierName,
    activeSylTierName,
    anyTargetChosen,
    anyTierChosen,
    ctx,
    enoughData,
    modelName,
    prefs.blankIsSilence,
    prefs.intensity,
    prefs.targetSeg,
    prefs.targetVad,
    readiness.hasAudio,
    running,
    sourceMode,
    suggestedName
  ]);

  // Model Library actions
  const handleResetBuiltin = useCallback(async () => {
    try {
      if (modelFilter === 'seg') {
        await ctx.models.resetToBuiltin('seg');
      } else if (modelFilter === 'vad') {
        await ctx.models.resetToBuiltin('vad');
      } else {
        if (activeSegId !== null) await ctx.models.resetToBuiltin('seg');
        if (activeVadId !== null) await ctx.models.resetToBuiltin('vad');
      }
      ctx.ui.showToast('已恢复使用内置通用模型');
    } catch {
      ctx.ui.showToast('恢复默认模型失败，请重试', true);
    }
  }, [activeSegId, activeVadId, ctx, modelFilter]);

  const handleActivateProfile = useCallback(
    async (profile: CustomModelProfile) => {
      try {
        await ctx.models.activateProfile(profile.id);
        ctx.ui.showToast(`已启用「${profile.name}」`);
      } catch {
        ctx.ui.showToast('启用模型失败，请检查模型文件是否完整', true);
      }
    },
    [ctx]
  );

  const handleExportProfile = useCallback(
    async (profile: CustomModelProfile) => {
      try {
        const bytes = await ctx.models.readProfileBytes(profile.id);
        if (!bytes) {
          ctx.ui.showToast('未找到该模型的数据', true);
          return;
        }
        const fileName = `${sanitizeExportFilename(profile.name)}.tgnn`;
        const bridge = getPlatformBridge();
        const savedPath = await bridge.saveNativeFileDialog(
          fileName,
          [{ name: 'TGrid 方言模型', extensions: ['tgnn'] }],
          bytes,
          { title: '导出方言模型文件' }
        );
        if (savedPath === null) {
          // On Web/Singlefile, trigger browser download; on Tauri, null can mean cancelled too
          if (!ctx.capabilities.hasNativeFs) {
            triggerWebBlobDownload(fileName, bytes);
            ctx.ui.showToast(`已导出「${fileName}」`);
          }
          return;
        }
        ctx.ui.showToast(`已导出「${fileName}」`);
      } catch {
        ctx.ui.showToast('导出模型文件失败', true);
      }
    },
    [ctx]
  );

  const handleDeleteProfile = useCallback(
    async (profile: CustomModelProfile) => {
      try {
        await ctx.models.deleteProfile(profile.id);
        setPendingDeleteId(null);
        ctx.ui.showToast(`已删除「${profile.name}」`);
      } catch {
        ctx.ui.showToast('删除模型失败', true);
      }
    },
    [ctx]
  );

  const importBytesAndNotify = useCallback(
    async (bytes: Uint8Array, rawName: string) => {
      try {
        const profile = await ctx.models.importTgnnBytes(bytes, rawName, { activate: true });
        ctx.ui.showToast(`已导入并启用「${profile.name}」`);
      } catch {
        ctx.ui.showToast('无法导入该文件，请确认选择正确的 .tgnn 方言模型文件', true);
      }
    },
    [ctx]
  );

  const handleImportClick = useCallback(async () => {
    if (ctx.capabilities.hasNativeFs) {
      try {
        const bridge = getPlatformBridge();
        const picked = await bridge.openNativeFileDialog(
          [{ name: 'TGrid 方言模型', extensions: ['tgnn'] }],
          { title: '导入方言模型文件', multiple: false }
        );
        if (picked !== null) {
          if (picked.length === 0) return;
          const file = picked[0];
          await importBytesAndNotify(file.bytes, file.name);
          return;
        }
      } catch {
        // Fall back to standard file input below
      }
    }
    fileInputRef.current?.click();
  }, [ctx.capabilities.hasNativeFs, importBytesAndNotify]);

  const handleFileInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const buf = await file.arrayBuffer();
      await importBytesAndNotify(new Uint8Array(buf), file.name);
    },
    [importBytesAndNotify]
  );

  // Readiness badge label
  const readinessBadge = useMemo(() => {
    if (scanningCorpus) return '统计中…';
    if (!readiness.hasAudio) return '缺录音';
    if (!anyTierChosen) return '未选层';
    if (!enoughData) return '标注不足';
    if (isSparseData) return '标注较少';
    return '已就绪';
  }, [anyTierChosen, enoughData, isSparseData, readiness.hasAudio, scanningCorpus]);

  const canStart = !running && !modelStoreBusy && enoughData && !scanningCorpus;

  return (
    <div className="vad-panel">
      <div className="vad-scroll">
        {/* 传统声学算法提示条 */}
        {acousticEngineMode === 'classic' && (
          <div className="vad-warn-box" role="status" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <UiIcon name="warning" size={14} className="vad-warn-icon" />
            <span style={{ flex: '1 1 auto' }}>
              当前设置为传统声学算法，自定义方言模型暂未生效
            </span>
            <button
              type="button"
              className="vad-inline-btn"
              onClick={() => {
                setAcousticEngineMode('neural');
                ctx.ui.showToast('已切回智能声学模型');
              }}
            >
              切回智能声学模型
            </button>
          </div>
        )}

        {/* 运行进度条 */}
        {running && runProgress && (
          <div className="vad-progress-banner" role="status" aria-live="polite">
            <div className="vad-progress-top">
              <span className="vad-progress-text">{runProgress.stage}</span>
              <button
                type="button"
                className="vad-inline-btn"
                onClick={() => activeJobCancelRef.current?.()}
              >
                取消
              </button>
            </div>
            <div className="vad-progress-track">
              <div
                className="vad-progress-fill"
                style={{ width: `${Math.round(runProgress.ratio * 100)}%` }}
              />
            </div>
            {runProgress.detail && (
              <div
                style={{
                  fontSize: 10.5,
                  color: 'var(--vad-teal-dark)',
                  fontVariantNumeric: 'tabular-nums'
                }}
              >
                {runProgress.detail}
              </div>
            )}
          </div>
        )}

        {/* 最近一次完成结果 */}
        {!running && lastResult && (
          lastResult.improved ? (
            <div
              className="vad-progress-banner"
              role="status"
              style={{ gap: 4 }}
            >
              <div className="vad-progress-top">
                <span className="vad-progress-text">
                  优化完成，已自动启用
                </span>
                <button
                  type="button"
                  className="vad-row-icon-btn"
                  aria-label="关闭提示"
                  onClick={() => setLastResult(null)}
                >
                  ×
                </button>
              </div>
              {lastResult.items.map((it) => (
                <div
                  key={`${it.kind}-${it.name}`}
                  style={{ fontSize: 11, color: 'var(--vad-teal-dark)' }}
                >
                  「{it.name}」· 匹配度 {formatScorePct(it.beforeScore)}% →{' '}
                  {formatScorePct(it.afterScore)}%
                </div>
              ))}
            </div>
          ) : (
            <div className="vad-warn-box" role="status" style={{ flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7, width: '100%' }}>
                <UiIcon name="warning" size={14} className="vad-warn-icon" />
                <span style={{ flex: '1 1 auto' }}>
                  本次适配未明显提升，已保存但未自动启用，可在下方手动试用
                </span>
                <button
                  type="button"
                  className="vad-row-icon-btn"
                  aria-label="关闭提示"
                  onClick={() => setLastResult(null)}
                >
                  ×
                </button>
              </div>
              {lastResult.items.map((it) => (
                <div
                  key={`${it.kind}-${it.name}`}
                  style={{ fontSize: 11, paddingLeft: 21 }}
                >
                  「{it.name}」· 匹配度 {formatScorePct(it.beforeScore)}% →{' '}
                  {formatScorePct(it.afterScore)}%
                </div>
              ))}
            </div>
          )
        )}

        {/* 运行报错提示 */}
        {!running && runError && (
          <div className="vad-error-box" role="alert">
            <UiIcon name="warning" size={14} className="vad-warn-icon" />
            <span style={{ flex: '1 1 auto' }}>{runError}</span>
            <button
              type="button"
              className="vad-row-icon-btn"
              aria-label="关闭错误提示"
              onClick={() => setRunError(null)}
            >
              ×
            </button>
          </div>
        )}

        {/* 1. 适配目标与标注数据卡片 */}
        <section className="vad-card">
          <div className="vad-card-head">
            <span className="vad-card-title">从方言标注学习</span>
            <span className={`vad-badge${enoughData && !isSparseData ? ' is-teal' : ''}`}>
              {readinessBadge}
            </span>
          </div>

          {/* 目标选择 */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <ToggleSwitch
              label={
                <span>
                  优化自动切分{' '}
                  <span style={{ fontSize: 10.5, color: 'var(--ink-faint)' }}>
                    字/音素边界
                  </span>
                </span>
              }
              checked={prefs.targetSeg}
              disabled={running}
              onChange={(checked) => updatePrefs((p) => ({ ...p, targetSeg: checked }))}
            />
            <ToggleSwitch
              label={
                <span>
                  优化有声段检测{' '}
                  <span style={{ fontSize: 10.5, color: 'var(--ink-faint)' }}>
                    语音与静音区分
                  </span>
                </span>
              }
              checked={prefs.targetVad}
              disabled={running}
              onChange={(checked) => updatePrefs((p) => ({ ...p, targetVad: checked }))}
            />
          </div>

          {/* 数据来源 */}
          <div className="vad-seg-group" role="group" aria-label="标注数据来源">
            <button
              type="button"
              className={`vad-seg-btn${sourceMode === 'current' ? ' is-active' : ''}`}
              aria-pressed={sourceMode === 'current'}
              disabled={running}
              onClick={() => {
                userPickedSourceRef.current = true;
                setSourceMode('current');
              }}
            >
              当前文档
            </button>
            <button
              type="button"
              className={`vad-seg-btn${sourceMode === 'corpus' ? ' is-active' : ''}`}
              aria-pressed={sourceMode === 'corpus'}
              disabled={running || !hasCorpus}
              title={hasCorpus ? '使用当前打开的整个语料库' : '打开语料库项目后可用'}
              onClick={() => {
                userPickedSourceRef.current = true;
                setSourceMode('corpus');
              }}
            >
              {hasCorpus ? `当前语料库 (${corpusItems.length} 条)` : '当前语料库'}
            </button>
          </div>

          {/* 层级选择 */}
          {vadOnlyMode ? (
            <div
              className="vad-field-row"
              style={{ gridTemplateColumns: '78px minmax(0, 1fr)' }}
            >
              <span className="vad-field-label">有声参考层</span>
              <CustomSelect<string>
                size="compact"
                ariaLabel="选择有声段参考标注层"
                disabled={running}
                value={activeSylTierName ?? NONE_TIER_VALUE}
                options={tierSelectOptions}
                onChange={(val) => {
                  tierChoiceEditedRef.current = true;
                  updatePrefs((p) => ({
                    ...p,
                    sylTierName: val === NONE_TIER_VALUE ? null : val,
                    phoneTierName: null
                  }));
                }}
              />
            </div>
          ) : (
            <>
              <div
                className="vad-field-row"
                style={{ gridTemplateColumns: '78px minmax(0, 1fr)' }}
              >
                <span className="vad-field-label">音节 / 汉字层</span>
                <CustomSelect<string>
                  size="compact"
                  ariaLabel="选择音节或汉字标注层"
                  disabled={running}
                  value={effectiveSylTierName ?? NONE_TIER_VALUE}
                  options={tierSelectOptions}
                  onChange={(val) => {
                    tierChoiceEditedRef.current = true;
                    updatePrefs((p) => ({
                      ...p,
                      sylTierName: val === NONE_TIER_VALUE ? null : val
                    }));
                  }}
                />
              </div>

              <div
                className="vad-field-row"
                style={{ gridTemplateColumns: '78px minmax(0, 1fr)' }}
              >
                <span className="vad-field-label">音素 / IPA 层</span>
                <CustomSelect<string>
                  size="compact"
                  ariaLabel="选择音素或 IPA 标注层"
                  disabled={running}
                  value={effectivePhoneTierName ?? NONE_TIER_VALUE}
                  options={tierSelectOptions}
                  onChange={(val) => {
                    tierChoiceEditedRef.current = true;
                    updatePrefs((p) => ({
                      ...p,
                      phoneTierName: val === NONE_TIER_VALUE ? null : val
                    }));
                  }}
                />
              </div>
            </>
          )}

          {/* 空白区间规则 */}
          <div className="vad-mini-field">
            <span className="vad-mini-label">空白区间含义</span>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                border: '1px solid var(--rule)',
                background: 'var(--bg-subtle)'
              }}
              role="group"
              aria-label="空白区间处理方式"
            >
              <button
                type="button"
                className={`vad-seg-btn${prefs.blankIsSilence ? ' is-active' : ''}`}
                aria-pressed={prefs.blankIsSilence}
                disabled={running}
                style={{
                  borderRight: 'none',
                  borderBottom: '1px solid var(--rule)',
                  justifyContent: 'flex-start',
                  padding: '0 8px'
                }}
                onClick={() => updatePrefs((p) => ({ ...p, blankIsSilence: true }))}
              >
                空白处表示静音停顿
              </button>
              <button
                type="button"
                className={`vad-seg-btn${!prefs.blankIsSilence ? ' is-active' : ''}`}
                aria-pressed={!prefs.blankIsSilence}
                disabled={running}
                style={{
                  borderRight: 'none',
                  justifyContent: 'flex-start',
                  padding: '0 8px'
                }}
                onClick={() => updatePrefs((p) => ({ ...p, blankIsSilence: false }))}
              >
                空白处表示还没标完（跳过）
              </button>
            </div>
            {prefs.targetVad && !prefs.blankIsSilence && (
              <div className="vad-warn-box" role="status" style={{ marginTop: 4, alignItems: 'center' }}>
                <UiIcon name="warning" size={14} className="vad-warn-icon" />
                <span style={{ flex: '1 1 auto' }}>
                  优化有声段检测时，建议勾选「空白处表示静音停顿」，效果更准确
                </span>
                <button
                  type="button"
                  className="vad-inline-btn"
                  disabled={running}
                  onClick={() => updatePrefs((p) => ({ ...p, blankIsSilence: true }))}
                >
                  切换
                </button>
              </div>
            )}
            {prefs.targetSeg && !prefs.blankIsSilence && readiness.tierCoverageImbalance && (
              <div className="vad-warn-box" role="status" style={{ marginTop: 4, alignItems: 'center' }}>
                <UiIcon name="warning" size={14} className="vad-warn-icon" />
                <span style={{ flex: '1 1 auto' }}>
                  音素层覆盖时长明显少于音节层（{formatDurationPlain(readiness.phoneSpeechSec)} /{' '}
                  {formatDurationPlain(readiness.sylSpeechSec)}），切分训练将仅在音素已标注区间内学习以避免污染；如暂不优化音素边界，可将音素层设为「不使用」
                </span>
              </div>
            )}
          </div>

          {/* 数据准备度摘要 */}
          {scanningCorpus ? (
            <div className="vad-scope-meta">
              <span>正在统计已标注内容…</span>
            </div>
          ) : !anyTargetChosen ? (
            <div className="vad-warn-box" role="status">
              <UiIcon name="warning" size={14} className="vad-warn-icon" />
              <span>请至少开启「优化自动切分」或「优化有声段检测」。</span>
            </div>
          ) : !readiness.hasAudio ? (
            <div className="vad-zero-box">
              <div className="vad-zero-title">请先载入当前文档对应的录音文件。</div>
            </div>
          ) : !anyTierChosen ? (
            <div className="vad-zero-box">
              <div className="vad-zero-title">请在上方选择至少一个已标注的层级。</div>
            </div>
          ) : !enoughData ? (
            <div className="vad-zero-box">
              <div className="vad-zero-title">
                当前可用标注较少（{readiness.boundaryCount} 个切分点，{readiness.spanCount}{' '}
                段有声区间），请先标注至少 5 个边界或 2 段有声区间。
              </div>
            </div>
          ) : isSparseData ? (
            <div className="vad-warn-box" role="status">
              <UiIcon name="warning" size={14} className="vad-warn-icon" />
              <span>
                当前标注较少（{formatDurationPlain(readiness.speechSec)}，
                {readiness.boundaryCount} 个切分点），建议至少标注 1 分钟或 30 个以上区间效果更稳
              </span>
            </div>
          ) : (
            <div
              style={{
                padding: '5px 8px',
                background: 'var(--vad-teal-soft)',
                border: '1px solid var(--vad-teal-border)',
                color: 'var(--vad-teal-dark)',
                fontSize: 11.5,
                fontVariantNumeric: 'tabular-nums'
              }}
            >
              已就绪 · {formatDurationPlain(readiness.speechSec)}，{readiness.boundaryCount}{' '}
              个切分点
              {sourceMode === 'corpus' && readiness.annotatedFileCount > 0
                ? `（${readiness.annotatedFileCount} 条）`
                : ''}
            </div>
          )}

          {/* 模型名称输入 */}
          <div
            className="vad-field-row"
            style={{ gridTemplateColumns: '62px minmax(0, 1fr)' }}
          >
            <span className="vad-field-label">模型名称</span>
            <input
              type="text"
              className="vad-text-input"
              aria-label="自定义方言模型名称"
              placeholder="例如：苏州话-田野录音"
              disabled={running}
              value={modelName}
              onChange={(e) => {
                nameEditedRef.current = true;
                setModelName(e.target.value);
              }}
            />
          </div>
        </section>

        {/* 2. 更多选项（默认折叠） */}
        <CollapsibleSection
          id="dialect-finetune-more"
          title="更多选项"
          defaultOpen={false}
        >
          <div className="vad-mini-field">
            <span className="vad-mini-label">适配程度</span>
            <div className="vad-seg-group" role="group" aria-label="适配程度">
              {(
                [
                  { value: 'conservative', label: '保守' },
                  { value: 'balanced', label: '标准' },
                  { value: 'thorough', label: '充分' }
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`vad-seg-btn${prefs.intensity === opt.value ? ' is-active' : ''}`}
                  aria-pressed={prefs.intensity === opt.value}
                  disabled={running}
                  onClick={() => updatePrefs((p) => ({ ...p, intensity: opt.value }))}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div style={{ fontSize: 11, color: 'var(--ink-muted)', lineHeight: 1.4 }}>
            数据少时建议选保守或标准，避免过度贴合单条录音
          </div>
        </CollapsibleSection>

        {/* 3. 我的方言模型卡片 */}
        <section className="vad-card">
          <div className="vad-card-head">
            <span className="vad-card-title">我的方言模型</span>
            <button
              type="button"
              className="vad-inline-btn"
              disabled={running || modelStoreBusy}
              onClick={() => void handleImportClick()}
            >
              导入模型文件
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".tgnn"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileInputChange(e)}
            />
          </div>

          {/* 分类筛选 */}
          <div className="vad-seg-group" role="group" aria-label="筛选方言模型类型">
            {(
              [
                { value: 'all', label: '全部' },
                { value: 'seg', label: '自动切分' },
                { value: 'vad', label: '有声段检测' }
              ] as const
            ).map((tab) => (
              <button
                key={tab.value}
                type="button"
                className={`vad-seg-btn${modelFilter === tab.value ? ' is-active' : ''}`}
                aria-pressed={modelFilter === tab.value}
                onClick={() => setModelFilter(tab.value)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* 永久置顶：内置通用模型 */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '6px 8px',
              background: isBuiltinActiveForFilter ? 'var(--vad-teal-soft)' : 'var(--bg-subtle)',
              border: `1px solid ${isBuiltinActiveForFilter ? 'var(--vad-teal-border)' : 'var(--rule)'}`
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
              <span style={{ fontWeight: 600, color: 'var(--ink)', fontSize: 11.5 }}>
                内置通用模型
              </span>
              <span style={{ fontSize: 10.5, color: 'var(--ink-muted)' }}>
                {activeSegId === null && activeVadId === null
                  ? '出厂默认，随时可一键切回'
                  : [
                      activeSegId !== null ? '切分已自定义' : null,
                      activeVadId !== null ? '有声段已自定义' : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
              </span>
            </div>
            {isBuiltinActiveForFilter ? (
              <span className="vad-badge is-teal">使用中</span>
            ) : (
              <button
                type="button"
                className="vad-inline-btn"
                disabled={running || modelStoreBusy}
                onClick={() => void handleResetBuiltin()}
              >
                恢复默认
              </button>
            )}
          </div>

          {/* 已保存的自定义模型列表 */}
          {filteredProfiles.length === 0 ? (
            <div className="vad-zero-box" style={{ padding: '8px 9px' }}>
              <div className="vad-zero-title">
                还没有保存的方言模型，完成上方优化或导入同事分享的模型文件即可使用。
              </div>
            </div>
          ) : (
            <div className="vad-seg-list" role="list" aria-label="已保存的方言模型">
              {filteredProfiles.map((profile) => {
                const isActive =
                  profile.kind === 'seg'
                    ? activeSegId === profile.id
                    : activeVadId === profile.id;
                const confirmingDelete = pendingDeleteId === profile.id;

                return (
                  <div
                    key={profile.id}
                    role="listitem"
                    className={`vad-seg-row${isActive ? ' is-active' : ''}`}
                    style={{
                      flexDirection: 'column',
                      alignItems: 'stretch',
                      gap: 4,
                      padding: '6px 7px',
                      cursor: 'default'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                          minWidth: 0,
                          flex: '1 1 auto'
                        }}
                      >
                        <span className="vad-badge">
                          {profile.kind === 'seg' ? '自动切分' : '有声段'}
                        </span>
                        <span
                          style={{
                            fontWeight: 600,
                            color: 'var(--ink)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}
                          title={profile.name}
                        >
                          {profile.name}
                        </span>
                      </div>

                      {isActive ? (
                        <span className="vad-badge is-teal">使用中</span>
                      ) : (
                        <button
                          type="button"
                          className="vad-inline-btn"
                          disabled={running || modelStoreBusy}
                          onClick={() => void handleActivateProfile(profile)}
                        >
                          启用
                        </button>
                      )}
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                        flexWrap: 'wrap'
                      }}
                    >
                      <span
                        style={{
                          fontSize: 10.5,
                          color: 'var(--ink-muted)',
                          fontVariantNumeric: 'tabular-nums'
                        }}
                      >
                        {formatCreatedAt(profile.createdAt)} · {formatProfileSummaryPlain(profile)}
                      </span>

                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              className="vad-inline-btn"
                              style={{
                                color: 'var(--accent-red)',
                                borderColor: '#FECACA',
                                background: 'var(--accent-red-soft)'
                              }}
                              disabled={running || modelStoreBusy}
                              onClick={() => void handleDeleteProfile(profile)}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              className="vad-inline-btn"
                              disabled={running || modelStoreBusy}
                              onClick={() => setPendingDeleteId(null)}
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="vad-inline-btn"
                              disabled={running || modelStoreBusy}
                              title="导出为 .tgnn 文件分享给同事"
                              onClick={() => void handleExportProfile(profile)}
                            >
                              导出
                            </button>
                            <button
                              type="button"
                              className="vad-inline-btn"
                              disabled={running || modelStoreBusy}
                              onClick={() => setPendingDeleteId(profile.id)}
                            >
                              删除
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 固定底栏 */}
      <div className="vad-footer">
        {running ? (
          <button
            type="button"
            className="vad-btn"
            style={{ flex: '1 1 auto' }}
            onClick={() => activeJobCancelRef.current?.()}
          >
            取消优化
          </button>
        ) : (
          <button
            type="button"
            className="vad-btn vad-btn-primary"
            disabled={!canStart}
            onClick={handleStartAdaptation}
          >
            开始优化模型
          </button>
        )}
      </div>
    </div>
  );
};
