import { decodeAudioPure } from '../../../audio/AudioPlayer';
import { getPlatformBridge } from '../../../bridge/PlatformBridge';
import type { TextGrid, Tier } from '../../../bridge/types';
import { corpusDraftManager } from '../../../corpus/draftManager';
import { getCorpusAdapter } from '../../../corpus/workspaceAdapter';
import { useEditorStore } from '../../../store/useEditorStore';
import type { PluginContext, PluginDocumentSnapshot } from '../../types';

// ============================================================================
// Tier & Silence Heuristics
// ============================================================================

const SYL_TIER_NAME_RE = /汉字|字|音节|词|word|syl|syllable|orth|hanzi|text/i;
const PHONE_TIER_NAME_RE = /音素|音标|声韵|phone|phoneme|ipa|seg|segment/i;

const SILENCE_MARKERS = new Set([
  '',
  'sil',
  'sp',
  'spn',
  'nsn',
  'pau',
  '<pau>',
  '<sil>',
  '<sp>',
  '[sil]',
  '[pau]',
  '[pause]',
  'silence',
  'pause',
  '静音',
  '停顿',
  '空白',
  '#'
]);

export interface IntervalTierInfo {
  index: number;
  name: string;
  totalCount: number;
  nonEmptyCount: number;
}

export interface ExtractedAnnotationTargets {
  phoneBoundsSec: number[];
  sylBoundsSec: number[];
  speechSpansSec: Array<[number, number]>;
  speechSec: number;
  boundaryCount: number;
  spanCount: number;
  usedAnyTier: boolean;
}

export interface ReadinessStats {
  fileCount: number;
  annotatedFileCount: number;
  speechSec: number;
  boundaryCount: number;
  spanCount: number;
  hasAudio: boolean;
  /** 可用的层级名称列表（按出现频次/顺序整理） */
  tierNames: string[];
}

export interface FeedSessionsResult {
  fedSamples: number;
  skippedNoAudio: number;
  skippedEmpty: number;
  speechSec: number;
  boundaryCount: number;
  spanCount: number;
}

export function isSilenceOrEmptyMarker(raw: string): boolean {
  const norm = raw.trim().toLowerCase();
  return SILENCE_MARKERS.has(norm);
}

export function collectIntervalTiers(tg: TextGrid): IntervalTierInfo[] {
  const out: IntervalTierInfo[] = [];
  tg.tiers.forEach((tier, index) => {
    if (tier.kind !== 'intervalTier') return;
    let nonEmptyCount = 0;
    for (const iv of tier.intervals) {
      if (!isSilenceOrEmptyMarker(iv.text)) nonEmptyCount++;
    }
    out.push({
      index,
      name: tier.name.trim() || `层 ${index + 1}`,
      totalCount: tier.intervals.length,
      nonEmptyCount
    });
  });
  return out;
}

export function inferDefaultTierNames(tierNames: readonly string[]): {
  sylTierName: string | null;
  phoneTierName: string | null;
} {
  if (tierNames.length === 0) {
    return { sylTierName: null, phoneTierName: null };
  }

  const sylMatch = tierNames.find((n) => SYL_TIER_NAME_RE.test(n)) ?? null;
  const phoneMatch =
    tierNames.find((n) => PHONE_TIER_NAME_RE.test(n) && n !== sylMatch) ?? null;

  if (sylMatch || phoneMatch) {
    return { sylTierName: sylMatch, phoneTierName: phoneMatch };
  }

  return { sylTierName: tierNames[0], phoneTierName: null };
}

function findTierByName(tg: TextGrid, targetName: string | null): Tier | undefined {
  if (!targetName) return undefined;
  const wanted = targetName.trim();
  if (!wanted) return undefined;

  let exact: Tier | undefined;
  let ciMatch: Tier | undefined;
  const wantedLower = wanted.toLowerCase();

  for (let i = 0; i < tg.tiers.length; i++) {
    const tier = tg.tiers[i];
    if (tier.kind !== 'intervalTier') continue;
    const rawName = tier.name.trim() || `层 ${i + 1}`;
    if (rawName === wanted) {
      exact = tier;
      break;
    }
    if (!ciMatch && rawName.toLowerCase() === wantedLower) {
      ciMatch = tier;
    }
  }
  return exact ?? ciMatch;
}

function dedupeSortedBounds(raw: number[], epsSec = 1e-4): number[] {
  if (raw.length === 0) return [];
  const sorted = raw.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (sorted.length === 0) return [];
  const out: number[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] - out[out.length - 1] > epsSec) {
      out.push(sorted[i]);
    }
  }
  return out;
}

function mergeSpeechSpans(
  raw: Array<[number, number]>,
  epsSec = 1e-4
): Array<[number, number]> {
  if (raw.length === 0) return [];
  const sorted = raw
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a + 1e-6)
    .map(([a, b]): [number, number] => [Math.max(0, a), Math.max(0, b)])
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);

  if (sorted.length === 0) return [];
  const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [s0, s1] = sorted[i];
    const last = merged[merged.length - 1];
    if (s0 <= last[1] + epsSec) {
      if (s1 > last[1]) last[1] = s1;
    } else {
      merged.push([s0, s1]);
    }
  }
  return merged;
}

function extractTierBoundsAndSpans(
  tier: Tier | undefined,
  audioOffsetSec: number
): { bounds: number[]; spans: Array<[number, number]> } {
  if (!tier || tier.kind !== 'intervalTier') {
    return { bounds: [], spans: [] };
  }
  const bounds: number[] = [];
  const spans: Array<[number, number]> = [];
  const offset = Number.isFinite(audioOffsetSec) ? audioOffsetSec : 0;

  for (const iv of tier.intervals) {
    if (!Number.isFinite(iv.xmin) || !Number.isFinite(iv.xmax)) continue;
    if (iv.xmax <= iv.xmin + 1e-6) continue;
    if (isSilenceOrEmptyMarker(iv.text)) continue;

    const s0 = Math.max(0, iv.xmin - offset);
    const s1 = Math.max(0, iv.xmax - offset);
    if (s1 <= s0 + 1e-6) continue;

    bounds.push(s0, s1);
    spans.push([s0, s1]);
  }

  return { bounds, spans };
}

export function extractTargetsFromTextGrid(
  tg: TextGrid,
  opts: {
    sylTierName: string | null;
    phoneTierName: string | null;
    audioOffsetSec?: number;
  }
): ExtractedAnnotationTargets {
  const offset = opts.audioOffsetSec ?? 0;
  const sylTier = findTierByName(tg, opts.sylTierName);
  const phoneTier = findTierByName(tg, opts.phoneTierName);

  const sylRes = extractTierBoundsAndSpans(sylTier, offset);
  const phoneRes = extractTierBoundsAndSpans(phoneTier, offset);

  const sylBoundsSec = dedupeSortedBounds(sylRes.bounds);
  const phoneBoundsSec = dedupeSortedBounds(phoneRes.bounds);
  const speechSpansSec = mergeSpeechSpans([...sylRes.spans, ...phoneRes.spans]);

  let speechSec = 0;
  for (const [s0, s1] of speechSpansSec) {
    speechSec += s1 - s0;
  }

  const allUniqueBounds = dedupeSortedBounds([...sylBoundsSec, ...phoneBoundsSec]);

  return {
    phoneBoundsSec,
    sylBoundsSec,
    speechSpansSec,
    speechSec,
    boundaryCount: allUniqueBounds.length,
    spanCount: speechSpansSec.length,
    usedAnyTier: Boolean(sylTier || phoneTier)
  };
}

export function formatDurationPlain(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  if (mins === 0) return `${rem} 秒`;
  if (rem === 0) return `${mins} 分`;
  return `${mins} 分 ${rem} 秒`;
}

// ============================================================================
// Corpus & Current Document TextGrid Helpers
// ============================================================================

async function readCorpusItemTextGridWithDraft(
  ctx: PluginContext,
  projectId: string,
  activeItemId: string | null,
  itemId: string,
  hasDiskTextGrid: boolean
): Promise<TextGrid | null> {
  if (activeItemId === itemId) {
    return useEditorStore.getState().tg;
  }
  const draft = corpusDraftManager.getDraft(projectId, itemId);
  if (draft) {
    return draft.tg;
  }
  if (!hasDiskTextGrid) {
    return null;
  }
  return ctx.corpus.readItemTextGrid(itemId);
}

export function computeCurrentDocReadiness(
  ctx: PluginContext,
  snapshot: PluginDocumentSnapshot,
  sylTierName: string | null,
  phoneTierName: string | null
): ReadinessStats {
  const audioMeta = ctx.audio.getActiveAudioMeta();
  const hasAudio = Boolean(
    ctx.audio.getAudioBuffer() ||
      (audioMeta.nativePath && audioMeta.nativePath.toLowerCase().endsWith('.wav'))
  );
  const tiers = collectIntervalTiers(snapshot.tg);
  const extracted = extractTargetsFromTextGrid(snapshot.tg, {
    sylTierName,
    phoneTierName,
    audioOffsetSec: audioMeta.offset
  });

  return {
    fileCount: 1,
    annotatedFileCount: extracted.boundaryCount > 0 || extracted.spanCount > 0 ? 1 : 0,
    speechSec: extracted.speechSec,
    boundaryCount: extracted.boundaryCount,
    spanCount: extracted.spanCount,
    hasAudio,
    tierNames: tiers.map((t) => t.name)
  };
}

export async function scanCorpusReadiness(
  ctx: PluginContext,
  sylTierName: string | null,
  phoneTierName: string | null,
  signal?: AbortSignal
): Promise<ReadinessStats> {
  const corpus = ctx.corpus.getActiveCorpus();
  if (!corpus) {
    return {
      fileCount: 0,
      annotatedFileCount: 0,
      speechSec: 0,
      boundaryCount: 0,
      spanCount: 0,
      hasAudio: false,
      tierNames: []
    };
  }

  const items = ctx.corpus
    .listItems()
    .filter((item) => !item.missing && item.status !== 'trash');

  const tierNameCounts = new Map<string, number>();
  let annotatedFileCount = 0;
  let speechSec = 0;
  let boundaryCount = 0;
  let spanCount = 0;

  for (let i = 0; i < items.length; i++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const item = items[i];
    const tg = await readCorpusItemTextGridWithDraft(
      ctx,
      corpus.projectId,
      corpus.activeItemId,
      item.id,
      item.hasTextGrid
    );
    if (!tg) continue;

    for (const t of collectIntervalTiers(tg)) {
      tierNameCounts.set(t.name, (tierNameCounts.get(t.name) ?? 0) + 1);
    }

    const targets = extractTargetsFromTextGrid(tg, {
      sylTierName,
      phoneTierName,
      audioOffsetSec: 0
    });

    if (targets.boundaryCount > 0 || targets.spanCount > 0) {
      annotatedFileCount++;
      speechSec += targets.speechSec;
      boundaryCount += targets.boundaryCount;
      spanCount += targets.spanCount;
    }

    if (i > 0 && i % 16 === 0) {
      await yieldToUi();
    }
  }

  const tierNames = Array.from(tierNameCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  return {
    fileCount: items.length,
    annotatedFileCount,
    speechSec,
    boundaryCount,
    spanCount,
    hasAudio: items.length > 0,
    tierNames
  };
}

// ============================================================================
// Sample Streaming into Finetune Sessions
// ============================================================================

export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, 0);
  });
}

function createDecodeAudioContext(): AudioContext {
  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  return new AC();
}

export async function collectAndFeedSamples(opts: {
  ctx: PluginContext;
  sessionIds: number[];
  sourceMode: 'current' | 'corpus';
  sylTierName: string | null;
  phoneTierName: string | null;
  signal: AbortSignal;
  onProgress: (stage: string, ratio: number) => void;
}): Promise<FeedSessionsResult> {
  const { ctx, sessionIds, sourceMode, sylTierName, phoneTierName, signal, onProgress } = opts;
  const bridge = getPlatformBridge();

  let decodeCtx: AudioContext | null = null;
  const getDecodeCtx = (): AudioContext => {
    if (!decodeCtx) {
      decodeCtx = createDecodeAudioContext();
    }
    return decodeCtx;
  };

  let fedSamples = 0;
  let skippedNoAudio = 0;
  let skippedEmpty = 0;
  let totalSpeechSec = 0;
  let totalBoundaryCount = 0;
  let totalSpanCount = 0;

  const feedOneSample = async (
    nativeWavPath: string | null,
    getPcm: () => Promise<{ samples: Float32Array; sampleRate: number } | null>,
    targets: ExtractedAnnotationTargets
  ): Promise<boolean> => {
    const canTryWav =
      Boolean(nativeWavPath) && nativeWavPath!.toLowerCase().endsWith('.wav');

    let cachedPcm: { samples: Float32Array; sampleRate: number } | null | undefined;

    for (const sid of sessionIds) {
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      let added = false;
      if (canTryWav && nativeWavPath) {
        try {
          const stats = await bridge.finetuneAddSampleWavFile(
            sid,
            nativeWavPath,
            targets.phoneBoundsSec,
            targets.sylBoundsSec,
            targets.speechSpansSec
          );
          if (stats !== null) {
            added = true;
          }
        } catch {
          // Fall back to decoded PCM below
          added = false;
        }
      }

      if (!added) {
        if (cachedPcm === undefined) {
          cachedPcm = await getPcm();
        }
        if (!cachedPcm || cachedPcm.samples.length === 0) {
          return false;
        }
        await bridge.finetuneAddSamplePcm(
          sid,
          cachedPcm.samples,
          cachedPcm.sampleRate,
          targets.phoneBoundsSec,
          targets.sylBoundsSec,
          targets.speechSpansSec
        );
      }
    }

    return true;
  };

  try {
    if (sourceMode === 'current') {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

      const snap = ctx.document.getSnapshot();
      const audioMeta = ctx.audio.getActiveAudioMeta();
      const targets = extractTargetsFromTextGrid(snap.tg, {
        sylTierName,
        phoneTierName,
        audioOffsetSec: audioMeta.offset
      });

      if (targets.boundaryCount === 0 && targets.spanCount === 0) {
        throw new Error('当前文档选定层级内还没有可用的非空标注区间');
      }

      onProgress('正在读取标注与音频 (1/1)…', 0.12);
      await yieldToUi();

      const ok = await feedOneSample(
        audioMeta.nativePath,
        async () => {
          const slice = await ctx.audio.getMonoPcm();
          return slice ? { samples: slice.samples, sampleRate: slice.sampleRate } : null;
        },
        targets
      );

      if (!ok) {
        throw new Error('当前文档尚未载入录音，无法提取语音特征');
      }

      fedSamples = 1;
      totalSpeechSec = targets.speechSec;
      totalBoundaryCount = targets.boundaryCount;
      totalSpanCount = targets.spanCount;
      return {
        fedSamples,
        skippedNoAudio,
        skippedEmpty,
        speechSec: totalSpeechSec,
        boundaryCount: totalBoundaryCount,
        spanCount: totalSpanCount
      };
    }

    // Corpus mode
    const corpus = ctx.corpus.getActiveCorpus();
    if (!corpus) {
      throw new Error('当前未打开语料库项目');
    }

    const items = ctx.corpus
      .listItems()
      .filter((item) => !item.missing && item.status !== 'trash');

    if (items.length === 0) {
      throw new Error('当前语料库中没有可用词条');
    }

    const adapter = getCorpusAdapter(corpus.projectId);
    const total = items.length;

    for (let i = 0; i < total; i++) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const item = items[i];
      onProgress(`正在读取标注与音频 (${i + 1}/${total})…`, 0.04 + ((i + 1) / total) * 0.24);

      const tg = await readCorpusItemTextGridWithDraft(
        ctx,
        corpus.projectId,
        corpus.activeItemId,
        item.id,
        item.hasTextGrid
      );

      if (!tg) {
        skippedEmpty++;
        await yieldToUi();
        continue;
      }

      const isActiveItem = corpus.activeItemId === item.id;
      const activeOffset = isActiveItem ? ctx.audio.getActiveAudioMeta().offset : 0;
      const targets = extractTargetsFromTextGrid(tg, {
        sylTierName,
        phoneTierName,
        audioOffsetSec: activeOffset
      });

      if (targets.boundaryCount === 0 && targets.spanCount === 0) {
        skippedEmpty++;
        await yieldToUi();
        continue;
      }

      const nativePaths = ctx.corpus.resolveItemNativePaths(item.id);
      const ok = await feedOneSample(
        nativePaths.audioPath,
        async () => {
          if (isActiveItem && ctx.audio.getAudioBuffer()) {
            const slice = await ctx.audio.getMonoPcm();
            if (slice) {
              return { samples: slice.samples, sampleRate: slice.sampleRate };
            }
          }
          const bytes = adapter
            ? await adapter.readFileIfExists(item.audioRelPath)
            : await ctx.corpus.readItemAudioBytes(item.id);
          if (!bytes || bytes.byteLength === 0) return null;
          try {
            const { buffer, mono } = await decodeAudioPure(getDecodeCtx(), bytes);
            return { samples: mono, sampleRate: buffer.sampleRate };
          } catch {
            return null;
          }
        },
        targets
      );

      if (ok) {
        fedSamples++;
        totalSpeechSec += targets.speechSec;
        totalBoundaryCount += targets.boundaryCount;
        totalSpanCount += targets.spanCount;
      } else {
        skippedNoAudio++;
      }

      await yieldToUi();
    }

    if (fedSamples === 0) {
      throw new Error(
        skippedNoAudio > 0
          ? '未能读取到有效的配套音频文件，请检查语料库音频路径'
          : '选定层级内还没有可用于适配的方言标注内容'
      );
    }

    return {
      fedSamples,
      skippedNoAudio,
      skippedEmpty,
      speechSec: totalSpeechSec,
      boundaryCount: totalBoundaryCount,
      spanCount: totalSpanCount
    };
  } finally {
    if (decodeCtx) {
      const toClose: AudioContext = decodeCtx;
      void toClose.close().catch(() => {});
    }
  }
}
