import React, { useMemo } from 'react';
import type { DocumentRecoveryState, ParseRepairIssue } from '../bridge/types';
import {
  CloseIcon,
  CodeDiffIcon,
  EncodingCharsetIcon,
  FileRepairIcon,
  UiIcon
} from './Icons';

export interface ParseRecoveryBannerProps {
  /** 当前打开的文件名 */
  filename: string;
  /** 文档解析恢复状态 */
  recovery: DocumentRecoveryState;
  /** 打开后的 QA 质检发现的问题数量（>0 时展示「QA 精修」快捷按钮） */
  qaIssueCount?: number;
  /** 正在保存或重载时禁用操作 */
  busy?: boolean;
  /** 打开「修复详情与兼容诊断」弹窗 */
  onOpenDetails: () => void;
  /** 当处于只读兼容查看模式时，切换为可编辑模式 */
  onSwitchToEdit?: () => void;
  /** 将当前已修复内容另存为标准 Praat 副本 */
  onSaveRepairedCopy?: () => void;
  /** 打开 QA 精修面板 */
  onOpenQa?: () => void;
  /** 暂时收起顶部提示条 */
  onDismiss: () => void;
}

function summarizeIssueCounts(issues: ParseRepairIssue[]): {
  safeAuto: number;
  reviewable: number;
  heuristicLossy: number;
} {
  let safeAuto = 0;
  let reviewable = 0;
  let heuristicLossy = 0;
  for (const issue of issues) {
    if (!issue.applied) continue;
    if (issue.severity === 'safeAuto') safeAuto++;
    else if (issue.severity === 'reviewable') reviewable++;
    else if (issue.severity === 'heuristicLossy') heuristicLossy++;
  }
  return { safeAuto, reviewable, heuristicLossy };
}

function isPlainUtf8Encoding(encoding: string): boolean {
  const norm = encoding.trim().toLowerCase().replace(/[_\s-]+/g, '');
  return norm === '' || norm === 'utf8' || norm === 'ascii';
}

export function formatParseRecoveryAnnouncement(
  filename: string,
  recovery: DocumentRecoveryState
): string {
  const counts = summarizeIssueCounts(recovery.issues);
  const isReadOnly = recovery.readOnlyInspect;
  const isResolved = !isReadOnly && recovery.saveGuard === 'resolved';

  const countParts: string[] = [];
  if (counts.safeAuto > 0) countParts.push(`自动兼容 ${counts.safeAuto}`);
  if (counts.reviewable > 0) countParts.push(`结构修正 ${counts.reviewable}`);
  if (counts.heuristicLossy > 0) countParts.push(`有损挽救 ${counts.heuristicLossy}`);
  if (countParts.length === 0 && recovery.issues.length > 0) {
    countParts.push(`检出兼容项 ${recovery.issues.length}`);
  }

  const stateText = isReadOnly
    ? '正以兼容只读模式预览'
    : isResolved
      ? '已保存为标准 Praat 副本'
      : '已通过容错修复载入';
  const detailText = countParts.length > 0 ? `（${countParts.join('，')}）` : '';
  return `「${filename}」${stateText}${detailText}。`;
}

export const ParseRecoveryBanner: React.FC<ParseRecoveryBannerProps> = ({
  filename,
  recovery,
  qaIssueCount = 0,
  busy = false,
  onOpenDetails,
  onSwitchToEdit,
  onSaveRepairedCopy,
  onOpenQa,
  onDismiss
}) => {
  const counts = useMemo(() => summarizeIssueCounts(recovery.issues), [recovery.issues]);

  const isReadOnly = recovery.readOnlyInspect;
  const isResolved = !isReadOnly && recovery.saveGuard === 'resolved';

  const toneClass = isReadOnly
    ? 'is-blue'
    : isResolved
      ? 'is-resolved'
      : 'is-amber';

  const countParts: string[] = [];
  if (counts.safeAuto > 0) countParts.push(`自动兼容 ${counts.safeAuto}`);
  if (counts.reviewable > 0) countParts.push(`结构修正 ${counts.reviewable}`);
  if (counts.heuristicLossy > 0) countParts.push(`有损挽救 ${counts.heuristicLossy}`);
  if (countParts.length === 0 && recovery.issues.length > 0) {
    countParts.push(`检出兼容项 ${recovery.issues.length}`);
  }

  const showEncodingChip =
    !isPlainUtf8Encoding(recovery.detectedEncoding) || recovery.hadEncodingReplacements;

  const modeBadge = isReadOnly
    ? { label: '兼容只读查看', cls: 'is-blue' }
    : isResolved
      ? { label: '已安全保存', cls: 'is-safe' }
      : recovery.mode === 'repaired'
        ? {
            label: counts.heuristicLossy > 0 ? '已修复打开（含有损）' : '已修复打开',
            cls: counts.heuristicLossy > 0 ? 'is-lossy' : 'is-review'
          }
        : { label: '兼容模式', cls: 'is-review' };

  return (
    <div
      className={`parse-recovery-banner ${toneClass}`}
      role="region"
      aria-label="文件兼容与修复提示"
    >
      <div className="parse-recovery-main">
        <span className="parse-recovery-icon" aria-hidden="true">
          {isReadOnly ? (
            <UiIcon name="readMode" size={14} />
          ) : isResolved ? (
            <UiIcon name="check" size={14} />
          ) : (
            <FileRepairIcon size={14} />
          )}
        </span>

        <div className="parse-recovery-copy">
          <div className="parse-recovery-title-row">
            <span className="parse-recovery-title" title={filename}>
              「<span className="parse-recovery-fname">{filename}</span>」
              {isReadOnly
                ? '正以兼容只读模式预览'
                : isResolved
                  ? '已保存为标准 Praat 副本'
                  : '已通过容错修复载入'}
            </span>
            <span className={`repair-chip ${modeBadge.cls}`}>{modeBadge.label}</span>
            {showEncodingChip && (
              <span
                className={`repair-chip ${
                  recovery.hadEncodingReplacements ? 'is-encoding-warn' : 'is-encoding'
                }`}
                title={
                  recovery.hadEncodingReplacements
                    ? `按 ${recovery.detectedEncoding} 解码时出现无法映射字符 (U+FFFD)，建议在修复详情中切换编码`
                    : `检测文本编码：${recovery.detectedEncoding}`
                }
              >
                <EncodingCharsetIcon size={11} />
                <span>
                  {recovery.detectedEncoding}
                  {recovery.hadEncodingReplacements ? ' · 含乱码替换' : ''}
                </span>
              </span>
            )}
          </div>

          <div className="parse-recovery-sub">
            {countParts.length > 0 && (
              <span className="parse-recovery-counts">{countParts.join(' · ')}</span>
            )}
            {countParts.length > 0 && <span className="parse-recovery-sep">·</span>}
            <span>
              {isResolved
                ? '原文件未被覆盖，当前工作区已与标准副本同步。'
                : '磁盘原文件未被修改，保存前会再次确认写入方式。'}
            </span>
          </div>
        </div>
      </div>

      <div className="parse-recovery-actions">
        <button
          type="button"
          className="compact"
          disabled={busy}
          title="查看每处修复详情、修复前后源码对照及重新选择编码"
          onClick={onOpenDetails}
        >
          <CodeDiffIcon size={12} />
          <span>查看修复详情…</span>
        </button>

        {isReadOnly && onSwitchToEdit && (
          <button
            type="button"
            className="compact primary"
            disabled={busy}
            title="退出只读查看，允许在内存中继续编辑标注（原文件仍受保存保护）"
            onClick={onSwitchToEdit}
          >
            <UiIcon name="edit" size={12} />
            <span>转为编辑</span>
          </button>
        )}

        {onSaveRepairedCopy && !isResolved && (
          <button
            type="button"
            className={isReadOnly ? 'compact' : 'compact primary'}
            disabled={busy}
            title="将修复后的标注另存为新的标准 Praat UTF-8 文件，完整保留原件"
            onClick={onSaveRepairedCopy}
          >
            <UiIcon name="saveAs" size={12} />
            <span>另存标准副本</span>
          </button>
        )}

        {qaIssueCount > 0 && onOpenQa && (
          <button
            type="button"
            className="compact"
            disabled={busy}
            title="在质检面板中继续精修区间空隙、重叠或边界对齐问题"
            onClick={onOpenQa}
          >
            <UiIcon name="tools" size={12} />
            <span>QA 精修 ({qaIssueCount})</span>
          </button>
        )}

        <button
          type="button"
          className="icon-btn compact parse-recovery-dismiss"
          disabled={busy}
          title="暂时隐藏此提示条"
          aria-label="隐藏修复提示条"
          onClick={onDismiss}
        >
          <CloseIcon size={11} />
        </button>
      </div>
    </div>
  );
};
