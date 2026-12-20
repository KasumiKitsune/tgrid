import type { TextGrid, Tier, TierKind } from '../bridge/types.ts';
import type { CorpusTierTemplateItem } from './types.ts';

export interface BatchDeleteTierSpec {
  /** 源层级名称 */
  tierName: string;
  /** 源层级类型 */
  tierKind: TierKind;
  /** 源层级在发起词条中的索引 */
  tierIndex: number;
}

export type BatchDeleteTierOutcome =
  | {
      status: 'deleted';
      tg: TextGrid;
      deletedIndex: number;
      deletedTierName: string;
    }
  | {
      status: 'skipped-last-tier';
    }
  | {
      status: 'skipped-not-found';
    };

export type BatchInsertPosition = 'above' | 'below' | 'end';

export interface BatchInsertTierSpec {
  kind: TierKind;
  /** 可选指定层名；若为空则按默认命名生成 */
  name?: string;
  /** 插入位置：锚点上方 / 锚点下方 / 末尾追加 */
  position: BatchInsertPosition;
  /** 锚点层级信息（position 为 above/below 时用于跨词条定位） */
  anchorTierName?: string;
  anchorTierKind?: TierKind;
  anchorTierIndex?: number;
}

export interface BatchInsertTierResult {
  tg: TextGrid;
  insertedIndex: number;
  tierName: string;
}

export interface BatchDeleteTierSummary {
  tierLabel: string;
  deletedCount: number;
  skippedLastTierCount: number;
  skippedNotFoundCount: number;
  skippedErrorCount: number;
  updatedTemplate: boolean;
}

export interface BatchInsertTierSummary {
  tierName: string;
  kind: TierKind;
  insertedCount: number;
  skippedErrorCount: number;
  updatedTemplate: boolean;
}

function normalizeTierName(name: string | undefined | null): string {
  return (name ?? '').normalize('NFC').trim().toLowerCase();
}

function pickClosestIndex(indices: number[], preferredIndex: number): number {
  let best = indices[0];
  let bestDist = Math.abs(best - preferredIndex);
  for (let i = 1; i < indices.length; i++) {
    const idx = indices[i];
    const dist = Math.abs(idx - preferredIndex);
    if (dist < bestDist || (dist === bestDist && idx < best)) {
      best = idx;
      bestDist = dist;
    }
  }
  return best;
}

function findMatchingIndexInList(
  tiers: ReadonlyArray<{ name: string; kind: TierKind }>,
  spec: { tierName?: string; tierKind?: TierKind; tierIndex?: number }
): number {
  const normTarget = normalizeTierName(spec.tierName);
  const preferredIdx =
    typeof spec.tierIndex === 'number' && Number.isInteger(spec.tierIndex) && spec.tierIndex >= 0
      ? spec.tierIndex
      : 0;

  if (normTarget) {
    // Priority 1: same normalized name + same kind
    if (spec.tierKind) {
      const sameNameAndKind: number[] = [];
      for (let i = 0; i < tiers.length; i++) {
        if (normalizeTierName(tiers[i].name) === normTarget && tiers[i].kind === spec.tierKind) {
          sameNameAndKind.push(i);
        }
      }
      if (sameNameAndKind.length > 0) {
        return pickClosestIndex(sameNameAndKind, preferredIdx);
      }
    }

    // Priority 2: same normalized name (any kind)
    const sameName: number[] = [];
    for (let i = 0; i < tiers.length; i++) {
      if (normalizeTierName(tiers[i].name) === normTarget) {
        sameName.push(i);
      }
    }
    if (sameName.length > 0) {
      return pickClosestIndex(sameName, preferredIdx);
    }

    // Priority 3: safe index fallback ONLY when the candidate tier at the same index is unnamed
    // and has the same kind (avoid accidentally deleting a differently named tier)
    if (
      typeof spec.tierIndex === 'number' &&
      spec.tierIndex >= 0 &&
      spec.tierIndex < tiers.length &&
      normalizeTierName(tiers[spec.tierIndex].name) === '' &&
      (!spec.tierKind || tiers[spec.tierIndex].kind === spec.tierKind)
    ) {
      return spec.tierIndex;
    }

    return -1;
  }

  // Unnamed source tier: fallback to same index + same kind
  if (
    typeof spec.tierIndex === 'number' &&
    spec.tierIndex >= 0 &&
    spec.tierIndex < tiers.length &&
    (!spec.tierKind || tiers[spec.tierIndex].kind === spec.tierKind)
  ) {
    return spec.tierIndex;
  }

  return -1;
}

/**
 * 在目标 TextGrid 中查找待批量删除的层级索引。
 * 匹配顺序：同名同类型 > 同名 > 同索引同类型安全回退（仅当源层或目标层无名时）。
 */
export function findMatchingTierIndexForDelete(
  tg: TextGrid,
  spec: BatchDeleteTierSpec
): number {
  return findMatchingIndexInList(tg.tiers, spec);
}

/**
 * 对单个词条的 TextGrid 执行批量删除层操作（纯函数，不修改原对象）。
 * 安全护栏：若该词条仅剩 1 层，跳过不删光。
 */
export function applyBatchDeleteTierToTg(
  tg: TextGrid,
  spec: BatchDeleteTierSpec
): BatchDeleteTierOutcome {
  if (!tg.tiers || tg.tiers.length <= 1) {
    return { status: 'skipped-last-tier' };
  }
  const matchedIdx = findMatchingTierIndexForDelete(tg, spec);
  if (matchedIdx < 0 || matchedIdx >= tg.tiers.length) {
    return { status: 'skipped-not-found' };
  }
  const deletedTier = tg.tiers[matchedIdx];
  const nextTiers = tg.tiers.filter((_, i) => i !== matchedIdx);
  return {
    status: 'deleted',
    tg: {
      ...tg,
      tiers: nextTiers
    },
    deletedIndex: matchedIdx,
    deletedTierName: deletedTier.name || `第 ${matchedIdx + 1} 层`
  };
}

/**
 * 同步更新语料库的新建层模板（仅剩 1 层时保留不删光）。
 */
export function applyBatchDeleteTierToTemplate(
  template: readonly CorpusTierTemplateItem[],
  spec: BatchDeleteTierSpec
): { template: CorpusTierTemplateItem[]; changed: boolean } {
  if (template.length <= 1) {
    return { template: template.map((t) => ({ ...t })), changed: false };
  }
  const idx = findMatchingIndexInList(template, spec);
  if (idx < 0 || idx >= template.length) {
    return { template: template.map((t) => ({ ...t })), changed: false };
  }
  return {
    template: template.filter((_, i) => i !== idx).map((t) => ({ ...t })),
    changed: true
  };
}

export function resolveDefaultBatchTierName(kind: TierKind, referenceTierCount: number): string {
  const n = Math.max(1, referenceTierCount + 1);
  return kind === 'intervalTier' ? `区间层 ${n}` : `点层 ${n}`;
}

/**
 * 计算新层在目标 TextGrid 中的插入位置索引。
 */
export function resolveBatchInsertIndex(
  tiers: ReadonlyArray<{ name: string; kind: TierKind }>,
  spec: BatchInsertTierSpec
): number {
  if (spec.position === 'end') {
    return tiers.length;
  }
  const anchorIdx = findMatchingIndexInList(tiers, {
    tierName: spec.anchorTierName,
    tierKind: spec.anchorTierKind,
    tierIndex: spec.anchorTierIndex
  });
  if (anchorIdx >= 0) {
    return spec.position === 'above' ? anchorIdx : anchorIdx + 1;
  }
  const fallbackBase =
    typeof spec.anchorTierIndex === 'number' && Number.isInteger(spec.anchorTierIndex)
      ? spec.anchorTierIndex
      : tiers.length;
  const rawIdx = spec.position === 'above' ? fallbackBase : fallbackBase + 1;
  return Math.max(0, Math.min(tiers.length, rawIdx));
}

/**
 * 为单个词条的 TextGrid 插入新层（纯函数，不修改原对象）。
 * 新层时间范围严格匹配该词条自身的 [tg.xmin, tg.xmax]：
 * - 区间层初始含 1 个覆盖 [xmin, xmax] 的空区间
 * - 点层初始 points: []
 */
export function applyBatchInsertTierToTg(
  tg: TextGrid,
  spec: BatchInsertTierSpec
): BatchInsertTierResult {
  const insertedIndex = resolveBatchInsertIndex(tg.tiers, spec);
  const tierName =
    spec.name && spec.name.trim()
      ? spec.name.normalize('NFC').trim()
      : resolveDefaultBatchTierName(spec.kind, tg.tiers.length);
  const xmin = Number.isFinite(tg.xmin) ? tg.xmin : 0;
  const xmax = Number.isFinite(tg.xmax) && tg.xmax > xmin ? tg.xmax : xmin + 1;

  const newTier: Tier =
    spec.kind === 'intervalTier'
      ? {
          kind: 'intervalTier',
          name: tierName,
          xmin,
          xmax,
          intervals: [{ xmin, xmax, text: '' }],
          points: []
        }
      : {
          kind: 'textTier',
          name: tierName,
          xmin,
          xmax,
          intervals: [],
          points: []
        };

  const nextTiers = tg.tiers.slice();
  nextTiers.splice(insertedIndex, 0, newTier);

  return {
    tg: {
      ...tg,
      tiers: nextTiers
    },
    insertedIndex,
    tierName
  };
}

/**
 * 同步更新语料库的新建层模板。
 */
export function applyBatchInsertTierToTemplate(
  template: readonly CorpusTierTemplateItem[],
  spec: BatchInsertTierSpec,
  resolvedName: string
): CorpusTierTemplateItem[] {
  const insertedIndex = resolveBatchInsertIndex(template, spec);
  const next = template.map((t) => ({ ...t }));
  next.splice(insertedIndex, 0, { name: resolvedName.normalize('NFC').trim() || resolvedName, kind: spec.kind });
  return next;
}

export function buildDeleteMap(prevLen: number, delIdx: number): Map<number, number> {
  const m = new Map<number, number>();
  for (let pi = 0; pi < prevLen; pi += 1) {
    if (pi === delIdx) continue;
    m.set(pi, pi < delIdx ? pi : pi - 1);
  }
  return m;
}

export function buildInsertMap(prevLen: number, insIdx: number): Map<number, number> {
  const m = new Map<number, number>();
  for (let pi = 0; pi < prevLen; pi += 1) {
    m.set(pi, pi < insIdx ? pi : pi + 1);
  }
  return m;
}

export function formatBatchDeleteTierToast(summary: BatchDeleteTierSummary): {
  message: string;
  isError: boolean;
} {
  const skippedParts: string[] = [];
  if (summary.skippedLastTierCount > 0) {
    skippedParts.push(`${summary.skippedLastTierCount} 条仅剩最后 1 层`);
  }
  if (summary.skippedNotFoundCount > 0) {
    skippedParts.push(`${summary.skippedNotFoundCount} 条未找到匹配层`);
  }
  if (summary.skippedErrorCount > 0) {
    skippedParts.push(`${summary.skippedErrorCount} 条异常`);
  }
  const skippedText = skippedParts.length > 0 ? `，跳过 ${skippedParts.join('、')}` : '';

  if (summary.deletedCount === 0) {
    return {
      message: `未删除任何词条中的层「${summary.tierLabel}」${skippedText}`,
      isError: true
    };
  }
  return {
    message: `已批量删除层「${summary.tierLabel}」：成功 ${summary.deletedCount} 条${skippedText}`,
    isError: false
  };
}

export function formatBatchInsertTierToast(summary: BatchInsertTierSummary): {
  message: string;
  isError: boolean;
} {
  const kindLabel = summary.kind === 'intervalTier' ? '区间层' : '点层';
  const extras: string[] = [];
  if (summary.skippedErrorCount > 0) {
    extras.push(`跳过 ${summary.skippedErrorCount} 条异常词条`);
  }
  if (summary.updatedTemplate) {
    extras.push('已同步新建模板');
  }
  const extraText = extras.length > 0 ? `（${extras.join('，')}）` : '';
  if (summary.insertedCount === 0) {
    return {
      message: `未能为词条新增${kindLabel}「${summary.tierName}」${extraText}`,
      isError: true
    };
  }
  return {
    message: `已为全部 ${summary.insertedCount} 条词条批量新增${kindLabel}「${summary.tierName}」${extraText}`,
    isError: false
  };
}
