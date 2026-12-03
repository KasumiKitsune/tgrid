import type { TextGrid, Tier } from '../bridge/types';
import type { EditorSelection } from '../render/renderScoreSvg';
import type { AlignMicroResult } from '../store/useEditorStore';

export function formatAlignMicroFeedback(
  res: AlignMicroResult,
  tierName?: string
): { message: string; isError: boolean } {
  if (res.aligned > 0) {
    return {
      message: tierName
        ? `已对齐「${tierName}」${res.aligned} 处微偏边界`
        : `已对齐 ${res.aligned} 处跨层微偏边界 (< 5 ms)`,
      isError: false
    };
  }
  if (res.skippedPointCollision > 0 && res.skippedBoundConstraint > 0) {
    return {
      message: '存在同层标点碰撞及区间边界重叠约束，建议先清理冲突或点击「一键整理边界」',
      isError: true
    };
  }
  if (res.skippedPointCollision > 0) {
    return {
      message: '目标时刻已存在同层标点，已跳过对齐以免重叠覆盖',
      isError: true
    };
  }
  if (res.skippedBoundConstraint > 0) {
    return {
      message: '附近存在重叠或极短区间约束，建议先点击「一键整理边界」后再对齐',
      isError: true
    };
  }
  return {
    message: tierName ? `未发现「${tierName}」可对齐的微偏边界` : '未发现可安全对齐的跨层微偏边界',
    isError: false
  };
}

export type QaIssueKind = 'gap' | 'overlap' | 'zero' | 'micro' | 'space' | 'ood';

export type QaFixableKind =
  | 'gap-fill'
  | 'overlap-resolve'
  | 'zero-delete'
  | 'micro-cross'
  | 'space-interval'
  | 'space-point'
  | 'ood-tier';

export interface QaIssue {
  id: string;
  kind: QaIssueKind;
  badge: string;
  tierIndex: number;
  tierName: string;
  time: number;
  detail: string;
  targetSelection: EditorSelection;
  fixableKind?: QaFixableKind;
  itemIndex?: number;
  gapStart?: number;
  gapEnd?: number;
}

export interface QaCounts {
  gaps: number;
  overlaps: number;
  zeros: number;
  microSegments: number;
  crossMicros: number;
  spaces: number;
  outOfDomain: number;
  nonFinite: number;
  total: number;
}

export interface QaScanResult {
  counts: QaCounts;
  issues: QaIssue[];
  totalFound: number;
}

export interface QaFixApplyResult {
  changed: boolean;
  nextSelection?: EditorSelection;
  toastMessage: string;
  isError: boolean;
}

export const QA_ISSUE_CAP = 120;
const QA_EPS = 1e-9;
const QA_ZERO_EPS = 1e-12;
const QA_MICRO_THRESHOLD = 0.005 - 1e-9;

function safeIssueTime(...candidates: number[]): number {
  for (const c of candidates) {
    if (Number.isFinite(c)) return c;
  }
  return 0;
}

/**
 * Single source of truth for TextGrid structural, micro-offset, space, and domain QA diagnostics.
 * Structural thresholds mirror Rust `tg_core::ops::scan_diagnostics`, with explicit non-finite
 * (`NaN`/`±Infinity`) isolation, inverted negative-duration vs zero-length distinction,
 * progressive `maxXmax` containing-overlap detection, and item-vs-tier domain checks.
 */
export function scanTextGridQa(tg: TextGrid): QaScanResult {
  const counts: QaCounts = {
    gaps: 0,
    overlaps: 0,
    zeros: 0,
    microSegments: 0,
    crossMicros: 0,
    spaces: 0,
    outOfDomain: 0,
    nonFinite: 0,
    total: 0
  };
  const issues: QaIssue[] = [];

  const pushIssue = (issue: QaIssue) => {
    if (issues.length < QA_ISSUE_CAP) {
      issues.push({
        ...issue,
        time: safeIssueTime(issue.time, tg.xmin)
      });
    }
  };

  if (!Number.isFinite(tg.xmin) || !Number.isFinite(tg.xmax)) {
    counts.outOfDomain++;
    counts.nonFinite++;
    pushIssue({
      id: 'nan-doc-domain',
      kind: 'ood',
      badge: '非有限值',
      tierIndex: 0,
      tierName: tg.name || '文档',
      time: safeIssueTime(tg.xmin, tg.xmax),
      detail: `文档全局起止含 NaN/Infinity 非法时间戳`,
      targetSelection: null
    });
  }

  interface BoundaryRef {
    t: number;
    tierIndex: number;
    tierName: string;
    kind: 'boundary' | 'point';
    itemIndex?: number;
  }

  const boundaryRefs: BoundaryRef[] = [];

  for (let ti = 0; ti < tg.tiers.length; ti++) {
    const tier = tg.tiers[ti];
    const tierName = tier.name || `第 ${ti + 1} 层`;
    const tierDomainFinite = Number.isFinite(tier.xmin) && Number.isFinite(tier.xmax);

    if (!tierDomainFinite) {
      counts.outOfDomain++;
      counts.nonFinite++;
      pushIssue({
        id: `nan-tier-${ti}`,
        kind: 'ood',
        badge: '非有限值',
        tierIndex: ti,
        tierName,
        time: safeIssueTime(tier.xmin, tier.xmax, tg.xmin),
        detail: `${tierName} · 层域含 NaN/Infinity 非法时间戳`,
        targetSelection: { kind: 'tier', tierIndex: ti }
      });
    } else if (
      Number.isFinite(tg.xmin) &&
      Number.isFinite(tg.xmax) &&
      (Math.abs(tier.xmin - tg.xmin) > QA_EPS || Math.abs(tier.xmax - tg.xmax) > QA_EPS)
    ) {
      counts.outOfDomain++;
      pushIssue({
        id: `ood-${ti}`,
        kind: 'ood',
        badge: '越界',
        tierIndex: ti,
        tierName,
        time: Math.abs(tier.xmin - tg.xmin) > QA_EPS ? tier.xmin : tier.xmax,
        detail: `${tierName} · 层域 [${tier.xmin.toFixed(3)}, ${tier.xmax.toFixed(3)}] ≠ 全局 [${tg.xmin.toFixed(3)}, ${tg.xmax.toFixed(3)}]`,
        targetSelection: { kind: 'tier', tierIndex: ti },
        fixableKind: 'ood-tier'
      });
    }

    if (tier.kind === 'intervalTier') {
      const ivs = tier.intervals;
      if (ivs.length === 0) {
        if (tierDomainFinite && tier.xmax > tier.xmin + QA_EPS) {
          counts.gaps++;
          pushIssue({
            id: `gap-empty-${ti}`,
            kind: 'gap',
            badge: '空隙',
            tierIndex: ti,
            tierName,
            time: tier.xmin,
            detail: `${tierName} · 无区间覆盖`,
            targetSelection: { kind: 'tier', tierIndex: ti },
            fixableKind: 'gap-fill',
            gapStart: tier.xmin,
            gapEnd: tier.xmax
          });
        }
        continue;
      }

      if (tierDomainFinite && Number.isFinite(ivs[0].xmin) && ivs[0].xmin > tier.xmin + QA_EPS) {
        const ms = (ivs[0].xmin - tier.xmin) * 1000;
        counts.gaps++;
        pushIssue({
          id: `gap-lead-${ti}`,
          kind: 'gap',
          badge: '空隙',
          tierIndex: ti,
          tierName,
          time: tier.xmin,
          detail: `${tierName} · 首段前空隙 (${ms.toFixed(1)} ms)`,
          targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: 0 },
          fixableKind: 'gap-fill',
          itemIndex: 0,
          gapStart: tier.xmin,
          gapEnd: ivs[0].xmin
        });
      }

      const seenInterior = new Set<number>();
      let maxXmax = -Infinity;
      let maxXmaxIdx = -1;
      let prevFiniteIdx = -1;

      for (let ii = 0; ii < ivs.length; ii++) {
        const iv = ivs[ii];

        // 1. Explicit NaN / ±Infinity check on interval bounds
        if (!Number.isFinite(iv.xmin) || !Number.isFinite(iv.xmax)) {
          counts.outOfDomain++;
          counts.nonFinite++;
          pushIssue({
            id: `nan-iv-${ti}-${ii}`,
            kind: 'ood',
            badge: '非有限值',
            tierIndex: ti,
            tierName,
            time: safeIssueTime(iv.xmin, iv.xmax, tier.xmin, tg.xmin),
            detail: `${tierName} · #${ii + 1} 含 NaN/Infinity 非法时间戳`,
            targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
            itemIndex: ii
          });
          if (iv.text.length > 0 && iv.text !== iv.text.trim()) {
            counts.spaces++;
            pushIssue({
              id: `space-iv-${ti}-${ii}`,
              kind: 'space',
              badge: '空格',
              tierIndex: ti,
              tierName,
              time: safeIssueTime(iv.xmin, iv.xmax, tier.xmin, tg.xmin),
              detail: `${tierName} · #${ii + 1} 首尾含空格`,
              targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
              fixableKind: 'space-interval',
              itemIndex: ii
            });
          }
          continue;
        }

        // 2. Interval out of tier.xmin .. tier.xmax domain check
        if (
          tierDomainFinite &&
          (iv.xmin < tier.xmin - QA_EPS || iv.xmax > tier.xmax + QA_EPS)
        ) {
          counts.outOfDomain++;
          pushIssue({
            id: `ood-iv-${ti}-${ii}`,
            kind: 'ood',
            badge: '越界',
            tierIndex: ti,
            tierName,
            time: iv.xmin < tier.xmin - QA_EPS ? iv.xmin : iv.xmax,
            detail: `${tierName} · #${ii + 1} 区间 [${iv.xmin.toFixed(3)}, ${iv.xmax.toFixed(3)}] 越出层域 [${tier.xmin.toFixed(3)}, ${tier.xmax.toFixed(3)}]`,
            targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
            itemIndex: ii
          });
        }

        const dur = iv.xmax - iv.xmin;

        // 3. Distinguish negative-duration inverted interval (overlap) vs true zero-length interval
        if (dur < -QA_ZERO_EPS) {
          counts.overlaps++;
          pushIssue({
            id: `inv-iv-${ti}-${ii}`,
            kind: 'overlap',
            badge: '反转',
            tierIndex: ti,
            tierName,
            time: iv.xmin,
            detail: `${tierName} · #${ii + 1} 负时长反转区间 (${(dur * 1000).toFixed(1)} ms)`,
            targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
            itemIndex: ii
          });
        } else if (dur <= QA_ZERO_EPS) {
          counts.zeros++;
          pushIssue({
            id: `zero-${ti}-${ii}`,
            kind: 'zero',
            badge: '零长',
            tierIndex: ti,
            tierName,
            time: iv.xmin,
            detail: `${tierName} · #${ii + 1} 零时长区间`,
            targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
            fixableKind: 'zero-delete',
            itemIndex: ii
          });
        } else if (dur < QA_MICRO_THRESHOLD) {
          counts.microSegments++;
          pushIssue({
            id: `micro-iv-${ti}-${ii}`,
            kind: 'micro',
            badge: '极短',
            tierIndex: ti,
            tierName,
            time: iv.xmin,
            detail: `${tierName} · #${ii + 1} 极短段 (${(dur * 1000).toFixed(1)} ms)`,
            targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii }
          });
        }

        // 4. Adjacent gap/overlap + progressive maxXmax non-adjacent containing overlap check
        if (prevFiniteIdx !== -1) {
          const prev = ivs[prevFiniteIdx];
          const isImmediatePrev = prevFiniteIdx === ii - 1;
          const diffPrev = iv.xmin - prev.xmax;
          const diffMax = iv.xmin - maxXmax;

          if (isImmediatePrev && diffPrev < -QA_EPS) {
            const ms = -diffPrev * 1000;
            counts.overlaps++;
            pushIssue({
              id: `overlap-${ti}-${ii}`,
              kind: 'overlap',
              badge: '重叠',
              tierIndex: ti,
              tierName,
              time: iv.xmin,
              detail: `${tierName} · #${ii}–#${ii + 1} 重叠 (${ms.toFixed(1)} ms)`,
              targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
              fixableKind: 'overlap-resolve',
              itemIndex: ii
            });
          } else if (diffMax < -QA_EPS && maxXmaxIdx !== -1) {
            const ms = -diffMax * 1000;
            counts.overlaps++;
            pushIssue({
              id: `overlap-contain-${ti}-${ii}`,
              kind: 'overlap',
              badge: '重叠',
              tierIndex: ti,
              tierName,
              time: iv.xmin,
              detail: `${tierName} · #${maxXmaxIdx + 1} 包含重叠 #${ii + 1} (${ms.toFixed(1)} ms)`,
              targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
              itemIndex: ii
            });
          } else if (isImmediatePrev && diffPrev > QA_EPS) {
            const ms = diffPrev * 1000;
            counts.gaps++;
            pushIssue({
              id: `gap-${ti}-${ii}`,
              kind: 'gap',
              badge: '空隙',
              tierIndex: ti,
              tierName,
              time: prev.xmax,
              detail: `${tierName} · #${ii}–#${ii + 1} 空隙 (${ms.toFixed(1)} ms)`,
              targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
              fixableKind: 'gap-fill',
              itemIndex: ii,
              gapStart: prev.xmax,
              gapEnd: iv.xmin
            });
          }
        }

        const effectiveEnd = Math.max(iv.xmin, iv.xmax);
        if (effectiveEnd > maxXmax) {
          maxXmax = effectiveEnd;
          maxXmaxIdx = ii;
        }
        prevFiniteIdx = ii;

        if (iv.text.length > 0 && iv.text !== iv.text.trim()) {
          counts.spaces++;
          pushIssue({
            id: `space-iv-${ti}-${ii}`,
            kind: 'space',
            badge: '空格',
            tierIndex: ti,
            tierName,
            time: iv.xmin,
            detail: `${tierName} · #${ii + 1} 首尾含空格`,
            targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
            fixableKind: 'space-interval',
            itemIndex: ii
          });
        }

        if (
          tierDomainFinite &&
          iv.xmin > tier.xmin + QA_EPS &&
          iv.xmin < tier.xmax - QA_EPS &&
          !seenInterior.has(iv.xmin)
        ) {
          seenInterior.add(iv.xmin);
          boundaryRefs.push({ t: iv.xmin, tierIndex: ti, tierName, kind: 'boundary' });
        }
        if (
          tierDomainFinite &&
          iv.xmax > tier.xmin + QA_EPS &&
          iv.xmax < tier.xmax - QA_EPS &&
          !seenInterior.has(iv.xmax)
        ) {
          seenInterior.add(iv.xmax);
          boundaryRefs.push({ t: iv.xmax, tierIndex: ti, tierName, kind: 'boundary' });
        }
      }

      const last = ivs[ivs.length - 1];
      const coveredTail = Number.isFinite(last.xmax) ? Math.max(last.xmax, maxXmax) : maxXmax;
      if (tierDomainFinite && Number.isFinite(coveredTail) && coveredTail < tier.xmax - QA_EPS) {
        const ms = (tier.xmax - coveredTail) * 1000;
        counts.gaps++;
        pushIssue({
          id: `gap-trail-${ti}`,
          kind: 'gap',
          badge: '空隙',
          tierIndex: ti,
          tierName,
          time: coveredTail,
          detail: `${tierName} · 末段后空隙 (${ms.toFixed(1)} ms)`,
          targetSelection: { kind: 'interval', tierIndex: ti, itemIndex: ivs.length - 1 },
          fixableKind: Number.isFinite(last.xmax) && Math.abs(coveredTail - last.xmax) <= QA_EPS ? 'gap-fill' : undefined,
          itemIndex: ivs.length,
          gapStart: coveredTail,
          gapEnd: tier.xmax
        });
      }
    } else {
      for (let pi = 0; pi < tier.points.length; pi++) {
        const pt = tier.points[pi];

        if (!Number.isFinite(pt.number)) {
          counts.outOfDomain++;
          counts.nonFinite++;
          pushIssue({
            id: `nan-pt-${ti}-${pi}`,
            kind: 'ood',
            badge: '非有限值',
            tierIndex: ti,
            tierName,
            time: safeIssueTime(tier.xmin, tg.xmin),
            detail: `${tierName} · 点 #${pi + 1} 含 NaN/Infinity 非法时间戳`,
            targetSelection: { kind: 'point', tierIndex: ti, itemIndex: pi },
            itemIndex: pi
          });
          continue;
        }

        if (
          tierDomainFinite &&
          (pt.number < tier.xmin - QA_EPS || pt.number > tier.xmax + QA_EPS)
        ) {
          counts.outOfDomain++;
          pushIssue({
            id: `ood-pt-${ti}-${pi}`,
            kind: 'ood',
            badge: '越界',
            tierIndex: ti,
            tierName,
            time: pt.number,
            detail: `${tierName} · 点 #${pi + 1} (${pt.number.toFixed(3)} s) 越出层域 [${tier.xmin.toFixed(3)}, ${tier.xmax.toFixed(3)}]`,
            targetSelection: { kind: 'point', tierIndex: ti, itemIndex: pi },
            itemIndex: pi
          });
        }

        if (pt.mark.length > 0 && pt.mark !== pt.mark.trim()) {
          counts.spaces++;
          pushIssue({
            id: `space-pt-${ti}-${pi}`,
            kind: 'space',
            badge: '空格',
            tierIndex: ti,
            tierName,
            time: pt.number,
            detail: `${tierName} · 点 #${pi + 1} 首尾含空格`,
            targetSelection: { kind: 'point', tierIndex: ti, itemIndex: pi },
            fixableKind: 'space-point',
            itemIndex: pi
          });
        }

        boundaryRefs.push({
          t: pt.number,
          tierIndex: ti,
          tierName,
          kind: 'point',
          itemIndex: pi
        });
      }
    }
  }

  // Filter strictly finite boundary timestamps before sorting so a single NaN can never corrupt V8 TimSort
  const finiteRefs = boundaryRefs.filter((r) => Number.isFinite(r.t));

  // Cross-tier micro boundary misalignment (0 < |t1 - t2| < 5 ms)
  if (finiteRefs.length > 1) {
    finiteRefs.sort((a, b) => a.t - b.t || a.tierIndex - b.tierIndex);
    const reportedKeys = new Set<string>();

    for (let i = 0; i < finiteRefs.length; i++) {
      const b = finiteRefs[i];
      let bestRef: BoundaryRef | null = null;
      let bestDist = QA_MICRO_THRESHOLD;

      for (let j = i - 1; j >= 0; j--) {
        const a = finiteRefs[j];
        const diff = b.t - a.t;
        if (diff >= QA_MICRO_THRESHOLD) break;
        if (diff <= QA_EPS || a.tierIndex === b.tierIndex) continue;
        const isPriorityRef =
          (a.kind === 'boundary' && b.kind === 'point') ||
          (a.kind === b.kind && a.tierIndex < b.tierIndex);
        if (isPriorityRef && diff < bestDist) {
          bestDist = diff;
          bestRef = a;
        }
      }
      for (let j = i + 1; j < finiteRefs.length; j++) {
        const a = finiteRefs[j];
        const diff = a.t - b.t;
        if (diff >= QA_MICRO_THRESHOLD) break;
        if (diff <= QA_EPS || a.tierIndex === b.tierIndex) continue;
        const isPriorityRef =
          (a.kind === 'boundary' && b.kind === 'point') ||
          (a.kind === b.kind && a.tierIndex < b.tierIndex);
        if (isPriorityRef && diff < bestDist) {
          bestDist = diff;
          bestRef = a;
        }
      }

      if (bestRef) {
        const key = `${b.tierIndex}:${b.t.toFixed(9)}`;
        if (reportedKeys.has(key)) continue;
        reportedKeys.add(key);
        counts.crossMicros++;
        pushIssue({
          id: `micro-x-${b.tierIndex}-${i}`,
          kind: 'micro',
          badge: '微偏',
          tierIndex: b.tierIndex,
          tierName: b.tierName,
          time: b.t,
          detail: `${b.tierName} ↔ ${bestRef.tierName} 偏 ${(bestDist * 1000).toFixed(1)} ms`,
          targetSelection:
            b.kind === 'point' && b.itemIndex !== undefined
              ? { kind: 'point', tierIndex: b.tierIndex, itemIndex: b.itemIndex }
              : { kind: 'boundary', tierIndex: b.tierIndex, time: b.t },
          fixableKind: 'micro-cross'
        });
      }
    }
  }

  counts.total =
    counts.gaps +
    counts.overlaps +
    counts.zeros +
    counts.microSegments +
    counts.crossMicros +
    counts.spaces +
    counts.outOfDomain;

  return {
    counts,
    issues,
    totalFound: counts.total
  };
}

function joinPreservedTexts(left: string, right: string): string {
  const l = left.trim();
  const r = right.trim();
  if (!l) return right;
  if (!r) return left;
  return `${l} ${r}`;
}

/**
 * Pure, data-preserving single-issue QA auto-fix mutator used by `InspectorPanel`
 * (and directly verifiable in unit tests):
 * - `zero-delete`: deletes empty zero-length intervals; merges non-empty text safely into an adjacent interval.
 * - `overlap-resolve`: splits overlapping non-empty intervals at boundary/midpoint to keep BOTH cells' text
 *   (or joins texts with space if total span < 2 µs); never discards user annotation text.
 * - `ood-tier`: aligns tier domain to [tg.xmin, tg.xmax], pads leading/trailing empty intervals to avoid new gaps,
 *   and refuses destructive truncation whenever non-empty annotations or points lie outside [tg.xmin, tg.xmax].
 */
export function applyQaIssueFixToDraft(
  draft: TextGrid,
  editTier: (tierIndex: number) => Tier | undefined,
  issue: QaIssue
): QaFixApplyResult {
  const ti = issue.tierIndex;
  const eps = QA_EPS;

  if (issue.fixableKind === 'space-interval' && issue.itemIndex !== undefined) {
    const dTier = editTier(ti);
    const target = dTier?.kind === 'intervalTier' ? dTier.intervals[issue.itemIndex] : undefined;
    if (!target) return { changed: false, toastMessage: '', isError: false };
    const trimmed = target.text.trim();
    if (trimmed === target.text) return { changed: false, toastMessage: '', isError: false };
    target.text = trimmed;
    return {
      changed: true,
      toastMessage: '已清理该区间首尾空格',
      isError: false
    };
  }

  if (issue.fixableKind === 'space-point' && issue.itemIndex !== undefined) {
    const dTier = editTier(ti);
    const target = dTier?.kind === 'textTier' ? dTier.points[issue.itemIndex] : undefined;
    if (!target) return { changed: false, toastMessage: '', isError: false };
    const trimmed = target.mark.trim();
    if (trimmed === target.mark) return { changed: false, toastMessage: '', isError: false };
    target.mark = trimmed;
    return {
      changed: true,
      toastMessage: '已清理该标点首尾空格',
      isError: false
    };
  }

  if (issue.fixableKind === 'zero-delete' && issue.itemIndex !== undefined) {
    const ii = issue.itemIndex;
    const dTier = editTier(ti);
    if (!dTier || dTier.kind !== 'intervalTier') {
      return { changed: false, toastMessage: '', isError: false };
    }
    const iv = dTier.intervals[ii];
    if (
      !iv ||
      !Number.isFinite(iv.xmin) ||
      !Number.isFinite(iv.xmax) ||
      Math.abs(iv.xmax - iv.xmin) > QA_ZERO_EPS
    ) {
      return { changed: false, toastMessage: '', isError: false };
    }

    const hasText = iv.text.trim().length > 0;
    if (!hasText) {
      dTier.intervals.splice(ii, 1);
      if (
        dTier.intervals.length === 0 &&
        Number.isFinite(dTier.xmin) &&
        Number.isFinite(dTier.xmax) &&
        dTier.xmax > dTier.xmin + eps
      ) {
        dTier.intervals.push({ xmin: dTier.xmin, xmax: dTier.xmax, text: '' });
      }
      return {
        changed: true,
        nextSelection: null,
        toastMessage: '已删除该零时长区间',
        isError: false
      };
    }

    // Zero-length interval carries non-empty text -> merge into adjacent interval without losing text!
    const prev = ii > 0 ? dTier.intervals[ii - 1] : undefined;
    const next = ii + 1 < dTier.intervals.length ? dTier.intervals[ii + 1] : undefined;
    const prevContig = Boolean(prev && Math.abs(prev.xmax - iv.xmin) <= 1e-6);
    const nextContig = Boolean(next && Math.abs(next.xmin - iv.xmax) <= 1e-6);

    if (nextContig && next && next.text.trim().length === 0) {
      next.text = iv.text;
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
        toastMessage: '零长区间含标注文本，已安全移入右侧空白区间',
        isError: false
      };
    }
    if (prevContig && prev && prev.text.trim().length === 0) {
      prev.text = iv.text;
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
        toastMessage: '零长区间含标注文本，已安全移入左侧空白区间',
        isError: false
      };
    }
    if (nextContig && next) {
      next.text = joinPreservedTexts(iv.text, next.text);
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
        toastMessage: '零长区间含标注文本，已安全合并至右侧相邻区间',
        isError: false
      };
    }
    if (prevContig && prev) {
      prev.text = joinPreservedTexts(prev.text, iv.text);
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
        toastMessage: '零长区间含标注文本，已安全合并至左侧相邻区间',
        isError: false
      };
    }
    if (next) {
      next.text = joinPreservedTexts(iv.text, next.text);
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
        toastMessage: '零长区间含标注文本，已安全合并至相邻区间',
        isError: false
      };
    }
    if (prev) {
      prev.text = joinPreservedTexts(prev.text, iv.text);
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
        toastMessage: '零长区间含标注文本，已安全合并至相邻区间',
        isError: false
      };
    }
    if (
      dTier.intervals.length === 1 &&
      Number.isFinite(dTier.xmin) &&
      Number.isFinite(dTier.xmax) &&
      dTier.xmax > dTier.xmin + eps
    ) {
      iv.xmin = dTier.xmin;
      iv.xmax = dTier.xmax;
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: 0 },
        toastMessage: '已将该零长区间扩展至层域以保留标注文本',
        isError: false
      };
    }

    return {
      changed: false,
      toastMessage: '该零长区间含非空标注且无法安全合并，已拒绝删除',
      isError: true
    };
  }

  if (issue.fixableKind === 'gap-fill') {
    const dTier = editTier(ti);
    if (!dTier || dTier.kind !== 'intervalTier') {
      return { changed: false, toastMessage: '', isError: false };
    }
    const ivs = dTier.intervals;
    let insertedIdx = 0;
    let didInsert = false;
    if (ivs.length === 0) {
      if (dTier.xmax > dTier.xmin + eps) {
        ivs.push({ xmin: dTier.xmin, xmax: dTier.xmax, text: '' });
        insertedIdx = 0;
        didInsert = true;
      }
    } else if (issue.itemIndex === 0 && ivs[0].xmin > dTier.xmin + eps) {
      ivs.unshift({ xmin: dTier.xmin, xmax: ivs[0].xmin, text: '' });
      insertedIdx = 0;
      didInsert = true;
    } else if (issue.itemIndex === ivs.length && ivs[ivs.length - 1].xmax < dTier.xmax - eps) {
      ivs.push({ xmin: ivs[ivs.length - 1].xmax, xmax: dTier.xmax, text: '' });
      insertedIdx = ivs.length - 1;
      didInsert = true;
    } else {
      const ii = issue.itemIndex;
      if (ii !== undefined && ii > 0 && ii < ivs.length) {
        const prev = ivs[ii - 1];
        const cur = ivs[ii];
        if (cur.xmin > prev.xmax + eps) {
          ivs.splice(ii, 0, { xmin: prev.xmax, xmax: cur.xmin, text: '' });
          insertedIdx = ii;
          didInsert = true;
        }
      }
    }
    if (!didInsert) return { changed: false, toastMessage: '', isError: false };
    return {
      changed: true,
      nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: insertedIdx },
      toastMessage: '已插入空白区间填补空隙',
      isError: false
    };
  }

  if (issue.fixableKind === 'overlap-resolve' && issue.itemIndex !== undefined) {
    const ii = issue.itemIndex;
    const dTier = editTier(ti);
    if (!dTier || dTier.kind !== 'intervalTier' || ii < 1 || ii >= dTier.intervals.length) {
      return { changed: false, toastMessage: '', isError: false };
    }
    const prev = dTier.intervals[ii - 1];
    const cur = dTier.intervals[ii];
    if (
      !Number.isFinite(prev.xmin) ||
      !Number.isFinite(prev.xmax) ||
      !Number.isFinite(cur.xmin) ||
      !Number.isFinite(cur.xmax) ||
      !(prev.xmax > cur.xmin + eps)
    ) {
      return { changed: false, toastMessage: '', isError: false };
    }

    const oldPrevXmin = prev.xmin;
    const oldPrevXmax = prev.xmax;
    const oldCurXmin = cur.xmin;
    const oldCurXmax = cur.xmax;

    const tierLo = Number.isFinite(dTier.xmin) ? dTier.xmin : Math.min(oldPrevXmin, oldCurXmin);
    const tierHi = Number.isFinite(dTier.xmax) ? dTier.xmax : Math.max(oldPrevXmax, oldCurXmax);
    const rawPairLo = Math.max(tierLo, Math.min(oldPrevXmin, oldCurXmin));
    const rawPairHi = Math.min(tierHi, Math.max(oldPrevXmax, oldCurXmax));

    let spanLo =
      ii >= 2 && Number.isFinite(dTier.intervals[ii - 2].xmax)
        ? Math.max(rawPairLo, dTier.intervals[ii - 2].xmax)
        : rawPairLo;
    let spanHi =
      ii + 1 < dTier.intervals.length && Number.isFinite(dTier.intervals[ii + 1].xmin)
        ? Math.min(rawPairHi, dTier.intervals[ii + 1].xmin)
        : rawPairHi;
    if (spanHi <= spanLo + 2e-6 && rawPairHi > rawPairLo + 2e-6) {
      spanLo = rawPairLo;
      spanHi = rawPairHi;
    }
    if (spanHi <= spanLo + QA_ZERO_EPS) {
      return {
        changed: false,
        toastMessage: '受相邻区间边界限制无法直接切分该处重叠',
        isError: true
      };
    }

    const prevHasText = prev.text.trim().length > 0;
    const curHasText = cur.text.trim().length > 0;

    // BOTH sides carry non-empty user text -> NEVER splice away either text!
    if (prevHasText && curHasText) {
      if (spanHi - spanLo >= 2e-6) {
        let cut: number;
        if (oldPrevXmin < oldCurXmin - 1e-6 && oldPrevXmax < oldCurXmax - 1e-6) {
          cut = Number(((oldCurXmin + oldPrevXmax) * 0.5).toFixed(6));
        } else if (oldCurXmin > spanLo + 1e-6 && oldCurXmin < spanHi - 1e-6) {
          cut = Number(oldCurXmin.toFixed(6));
        } else if (oldPrevXmax > spanLo + 1e-6 && oldPrevXmax < spanHi - 1e-6) {
          cut = Number(oldPrevXmax.toFixed(6));
        } else {
          cut = Number(((spanLo + spanHi) * 0.5).toFixed(6));
        }
        cut = Math.max(spanLo + 1e-6, Math.min(spanHi - 1e-6, cut));
        if (!(cut > spanLo + eps && cut < spanHi - eps)) {
          cut = (spanLo + spanHi) * 0.5;
        }
        prev.xmin = spanLo;
        prev.xmax = cut;
        cur.xmin = cut;
        cur.xmax = spanHi;
        return {
          changed: true,
          nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
          toastMessage: '已消解该处重叠边界并保留两侧文本',
          isError: false
        };
      }

      // Span < 2µs cannot fit 2 distinct cells -> join texts with space so zero text is lost
      prev.xmin = spanLo;
      prev.xmax = spanHi;
      prev.text = joinPreservedTexts(prev.text, cur.text);
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
        toastMessage: '重叠跨度极短，已合并保留两侧标注文本',
        isError: false
      };
    }

    // At least one side is empty
    if (!prevHasText && !curHasText) {
      prev.xmin = spanLo;
      prev.xmax = spanHi;
      prev.text = '';
      dTier.intervals.splice(ii, 1);
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
        toastMessage: '已消解该处重叠边界',
        isError: false
      };
    }

    if (prevHasText && !curHasText) {
      const keepPrevEnd = Math.max(spanLo + 1e-6, Math.min(spanHi, oldPrevXmax));
      prev.xmin = spanLo;
      prev.xmax = keepPrevEnd;
      if (spanHi > keepPrevEnd + 1e-6) {
        cur.xmin = keepPrevEnd;
        cur.xmax = spanHi;
        cur.text = '';
      } else {
        dTier.intervals.splice(ii, 1);
      }
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
        toastMessage: '已消解该处重叠边界',
        isError: false
      };
    }

    // !prevHasText && curHasText
    const keepCurStart = Math.max(spanLo, Math.min(spanHi - 1e-6, oldCurXmin));
    const keepCurEnd = Math.max(keepCurStart + 1e-6, Math.min(spanHi, oldCurXmax));
    if (keepCurStart > spanLo + 1e-6) {
      prev.xmin = spanLo;
      prev.xmax = keepCurStart;
      prev.text = '';
      cur.xmin = keepCurStart;
      cur.xmax = keepCurEnd;
      if (spanHi > keepCurEnd + 1e-6) {
        dTier.intervals.splice(ii + 1, 0, {
          xmin: keepCurEnd,
          xmax: spanHi,
          text: ''
        });
      }
      return {
        changed: true,
        nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii },
        toastMessage: '已消解该处重叠边界',
        isError: false
      };
    }

    prev.xmin = spanLo;
    prev.xmax = keepCurEnd;
    prev.text = cur.text;
    if (spanHi > keepCurEnd + 1e-6) {
      cur.xmin = keepCurEnd;
      cur.xmax = spanHi;
      cur.text = '';
    } else {
      dTier.intervals.splice(ii, 1);
    }
    return {
      changed: true,
      nextSelection: { kind: 'interval', tierIndex: ti, itemIndex: ii - 1 },
      toastMessage: '已消解该处重叠边界',
      isError: false
    };
  }

  if (issue.fixableKind === 'ood-tier') {
    const dTier = editTier(ti);
    const gMin = draft.xmin;
    const gMax = draft.xmax;
    if (!dTier || !Number.isFinite(gMin) || !Number.isFinite(gMax) || gMax <= gMin + eps) {
      return { changed: false, toastMessage: '', isError: false };
    }

    if (dTier.kind === 'intervalTier') {
      // Refuse destructive truncation if any non-empty interval lies outside [gMin, gMax]
      for (const iv of dTier.intervals) {
        if (!Number.isFinite(iv.xmin) || !Number.isFinite(iv.xmax)) {
          return {
            changed: false,
            toastMessage: '该层存在非法时间戳，请先检查异常区间',
            isError: true
          };
        }
        if (
          iv.text.trim().length > 0 &&
          (iv.xmin < gMin - 1e-6 || iv.xmax > gMax + 1e-6)
        ) {
          return {
            changed: false,
            toastMessage: '全局范围外存在非空标注文本，已拒绝截断以免丢失标注',
            isError: true
          };
        }
      }

      dTier.xmin = gMin;
      dTier.xmax = gMax;

      const kept: Array<{ xmin: number; xmax: number; text: string }> = [];
      for (const iv of dTier.intervals) {
        const a = Math.max(gMin, Math.min(gMax, iv.xmin));
        const b = Math.max(a, Math.min(gMax, iv.xmax));
        if (b > a + 1e-6 || iv.text.trim().length > 0) {
          kept.push({ xmin: a, xmax: b, text: iv.text });
        }
      }

      // Pad leading & trailing empty intervals so aligning tier domain never introduces new gaps
      if (kept.length === 0) {
        kept.push({ xmin: gMin, xmax: gMax, text: '' });
      } else {
        if (kept[0].xmin <= gMin + 1e-6) {
          kept[0].xmin = gMin;
        } else {
          kept.unshift({ xmin: gMin, xmax: kept[0].xmin, text: '' });
        }
        const last = kept[kept.length - 1];
        if (last.xmax >= gMax - 1e-6) {
          last.xmax = gMax;
        } else {
          kept.push({ xmin: last.xmax, xmax: gMax, text: '' });
        }
      }

      dTier.intervals = kept;
      return {
        changed: true,
        nextSelection: { kind: 'tier', tierIndex: ti },
        toastMessage: `已将「${issue.tierName}」起止范围对齐至文档全局范围`,
        isError: false
      };
    }

    // textTier: refuse truncation if any non-empty point falls outside [gMin, gMax]
    for (const pt of dTier.points) {
      if (!Number.isFinite(pt.number)) {
        return {
          changed: false,
          toastMessage: '该层存在非法标点时间戳，请先检查异常标点',
          isError: true
        };
      }
      if (
        pt.mark.trim().length > 0 &&
        (pt.number < gMin - 1e-6 || pt.number > gMax + 1e-6)
      ) {
        return {
          changed: false,
          toastMessage: '全局范围外存在非空标点标注，已拒绝截断删除',
          isError: true
        };
      }
    }

    dTier.xmin = gMin;
    dTier.xmax = gMax;
    dTier.points = dTier.points
      .filter((pt) => pt.mark.trim().length > 0 || (pt.number >= gMin - 1e-6 && pt.number <= gMax + 1e-6))
      .map((pt) => ({
        ...pt,
        number: Math.max(gMin, Math.min(gMax, pt.number))
      }));
    return {
      changed: true,
      nextSelection: { kind: 'tier', tierIndex: ti },
      toastMessage: `已将「${issue.tierName}」起止范围对齐至文档全局范围`,
      isError: false
    };
  }

  return { changed: false, toastMessage: '', isError: false };
}
