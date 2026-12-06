import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ParseOutcome, ParseRepairIssue } from '../bridge/types';
import {
  CloseIcon,
  CodeDiffIcon,
  FileRepairIcon,
  ShieldBackupIcon,
  UiIcon
} from './Icons';
import { ModalShell } from './ModalShell';

/* ============================================================================
 * 1. Types & Batch Report Formatters
 * ============================================================================ */

export type BatchRepairItemStatus =
  | 'autoFixable'
  | 'reviewable'
  | 'heuristicLossy'
  | 'unrecoverable';

export type BatchRepairFilter = 'all' | BatchRepairItemStatus;

export interface CorpusBatchRepairItem {
  id: string;
  relPath: string;
  status: BatchRepairItemStatus;
  detectedEncoding?: string;
  hadEncodingReplacements?: boolean;
  issues: ParseRepairIssue[];
  strictError?: string | null;
  outcome?: ParseOutcome | null;
  repairResult?: 'pending' | 'repaired' | 'skipped' | 'failed';
  repairError?: string | null;
  backupPath?: string | null;
}

export interface CorpusBatchRepairProgress {
  processed: number;
  total: number;
  succeeded?: number;
  failed?: number;
  currentFile?: string;
}

export interface CorpusBatchRepairModalProps {
  open: boolean;
  corpusName: string;
  phase: 'idle' | 'scanning' | 'ready' | 'repairing' | 'done';
  scanProgress?: CorpusBatchRepairProgress;
  repairProgress?: CorpusBatchRepairProgress;
  items: CorpusBatchRepairItem[];
  /** 备份目录展示文本（默认 .tgrid-repair-backup/<时间戳>/） */
  backupDirLabel?: string;
  onClose: () => void;
  onRescan?: () => void;
  /** 打开单个文件的详细修复弹窗 */
  onInspectItem?: (item: CorpusBatchRepairItem) => void;
  /** 执行批量修复勾选的文件 ID 列表 */
  onRepairSelected: (itemIds: string[]) => void;
  /** 导出 Markdown 报告（未传入时自动触发浏览器下载） */
  onExportMarkdownReport?: (markdownText: string) => void;
  /** 导出 JSON 报告（未传入时自动触发浏览器下载） */
  onExportJsonReport?: (jsonText: string) => void;
}

const STATUS_META: Record<
  BatchRepairItemStatus,
  { label: string; chipClass: string; tabTone: string }
> = {
  autoFixable: { label: '可自动修复', chipClass: 'is-safe', tabTone: 'tone-safe' },
  reviewable: { label: '需审阅', chipClass: 'is-review', tabTone: 'tone-review' },
  heuristicLossy: { label: '有损挽救', chipClass: 'is-lossy', tabTone: 'tone-lossy' },
  unrecoverable: { label: '不可恢复', chipClass: 'is-encoding-warn', tabTone: 'tone-unrec' }
};

function summarizeBatchItem(item: CorpusBatchRepairItem): string {
  if (item.repairResult === 'failed' && item.repairError) {
    return `写入失败：${item.repairError}`;
  }
  if (item.status === 'unrecoverable') {
    return item.strictError?.trim() || '无法识别为有效的 Praat TextGrid / Collection 文件';
  }
  if (item.issues.length === 0) {
    return '格式兼容归一化';
  }
  const first = item.issues[0].summary;
  if (item.issues.length === 1) return first;
  return `${first}（等共 ${item.issues.length} 项）`;
}

export function formatBatchRepairMarkdownReport(
  corpusName: string,
  items: CorpusBatchRepairItem[],
  backupDirLabel: string
): string {
  const repairedCount = items.filter((i) => i.repairResult === 'repaired').length;
  const failedCount = items.filter((i) => i.repairResult === 'failed').length;
  const unrecCount = items.filter((i) => i.status === 'unrecoverable').length;

  const lines: string[] = [
    `# T·Grid 语料库异常文件扫描与批量修复报告`,
    '',
    `- **语料库**：${corpusName}`,
    `- **生成时间**：${new Date().toISOString()}`,
    `- **备份位置**：\`${backupDirLabel}\``,
    `- **异常文件总计**：${items.length}（已修复 ${repairedCount} · 失败 ${failedCount} · 不可恢复 ${unrecCount}）`,
    '',
    '| 文件路径 | 分级 | 编码 | 处理结果 | 问题摘要 |',
    '| --- | --- | --- | --- | --- |'
  ];

  for (const item of items) {
    const statusLabel = STATUS_META[item.status].label;
    const resultLabel =
      item.repairResult === 'repaired'
        ? '已修复'
        : item.repairResult === 'failed'
          ? '失败'
          : item.repairResult === 'skipped'
            ? '已跳过'
            : '待处理';
    const summary = summarizeBatchItem(item).replace(/\|/g, '\\|');
    lines.push(
      `| \`${item.relPath.replace(/\|/g, '\\|')}\` | ${statusLabel} | ${
        item.detectedEncoding || '-'
      } | ${resultLabel} | ${summary} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function formatBatchRepairJsonReport(
  corpusName: string,
  items: CorpusBatchRepairItem[],
  backupDirLabel: string
): string {
  return JSON.stringify(
    {
      corpusName,
      generatedAt: new Date().toISOString(),
      backupDir: backupDirLabel,
      summary: {
        total: items.length,
        autoFixable: items.filter((i) => i.status === 'autoFixable').length,
        reviewable: items.filter((i) => i.status === 'reviewable').length,
        heuristicLossy: items.filter((i) => i.status === 'heuristicLossy').length,
        unrecoverable: items.filter((i) => i.status === 'unrecoverable').length,
        repaired: items.filter((i) => i.repairResult === 'repaired').length,
        failed: items.filter((i) => i.repairResult === 'failed').length
      },
      items: items.map((item) => ({
        relPath: item.relPath,
        status: item.status,
        detectedEncoding: item.detectedEncoding ?? null,
        hadEncodingReplacements: Boolean(item.hadEncodingReplacements),
        repairResult: item.repairResult ?? 'pending',
        repairError: item.repairError ?? null,
        backupPath: item.backupPath ?? null,
        strictError: item.strictError ?? null,
        issues: item.issues.map((iss) => ({
          code: iss.code,
          category: iss.category,
          severity: iss.severity,
          summary: iss.summary,
          span: iss.span ?? null,
          applied: iss.applied,
          selectedStrategy: iss.selectedStrategy ?? null
        }))
      }))
    },
    null,
    2
  );
}

function triggerBrowserDownload(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ============================================================================
 * 2. CorpusBatchRepairModal Component
 * ============================================================================ */

export const CorpusBatchRepairModal: React.FC<CorpusBatchRepairModalProps> = ({
  open,
  corpusName,
  phase,
  scanProgress,
  repairProgress,
  items,
  backupDirLabel = '.tgrid-repair-backup/<时间戳>/',
  onClose,
  onRescan,
  onInspectItem,
  onRepairSelected,
  onExportMarkdownReport,
  onExportJsonReport
}) => {
  const repairBtnRef = useRef<HTMLButtonElement>(null);
  const [activeFilter, setActiveFilter] = useState<BatchRepairFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const counts = useMemo(() => {
    const res = {
      all: items.length,
      autoFixable: 0,
      reviewable: 0,
      heuristicLossy: 0,
      unrecoverable: 0
    };
    for (const it of items) {
      res[it.status]++;
    }
    return res;
  }, [items]);

  const repairableItems = useMemo(
    () => items.filter((it) => it.status !== 'unrecoverable' && it.repairResult !== 'repaired'),
    [items]
  );

  // Default-select safe autoFixable items when scan completes
  useEffect(() => {
    if (!open) return;
    if (phase === 'ready') {
      const next = new Set<string>();
      for (const it of items) {
        if (it.status === 'autoFixable' && it.repairResult !== 'repaired') {
          next.add(it.id);
        }
      }
      setSelectedIds(next);
    }
  }, [open, phase, items]);

  const filteredItems = useMemo(() => {
    if (activeFilter === 'all') return items;
    return items.filter((it) => it.status === activeFilter);
  }, [items, activeFilter]);

  if (!open) return null;

  const isBusy = phase === 'scanning' || phase === 'repairing';

  const toggleItem = (item: CorpusBatchRepairItem) => {
    if (isBusy || item.status === 'unrecoverable' || item.repairResult === 'repaired') return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  };

  const selectSafeOnly = () => {
    if (isBusy) return;
    setSelectedIds(
      new Set(
        repairableItems
          .filter((it) => it.status === 'autoFixable')
          .map((it) => it.id)
      )
    );
  };

  const selectAllRepairable = () => {
    if (isBusy) return;
    setSelectedIds(new Set(repairableItems.map((it) => it.id)));
  };

  const clearSelection = () => {
    if (isBusy) return;
    setSelectedIds(new Set());
  };

  const handleExportMd = () => {
    const md = formatBatchRepairMarkdownReport(corpusName, items, backupDirLabel);
    if (onExportMarkdownReport) {
      onExportMarkdownReport(md);
    } else {
      triggerBrowserDownload(
        `${corpusName}-repair-report.md`,
        md,
        'text/markdown;charset=utf-8'
      );
    }
  };

  const handleExportJson = () => {
    const json = formatBatchRepairJsonReport(corpusName, items, backupDirLabel);
    if (onExportJsonReport) {
      onExportJsonReport(json);
    } else {
      triggerBrowserDownload(
        `${corpusName}-repair-report.json`,
        json,
        'application/json;charset=utf-8'
      );
    }
  };

  const activeProgress = phase === 'repairing' ? repairProgress : scanProgress;
  const progressPct =
    activeProgress && activeProgress.total > 0
      ? Math.min(100, Math.round((activeProgress.processed / activeProgress.total) * 100))
      : 0;

  const doneStats = useMemo(() => {
    let repaired = 0;
    let failed = 0;
    let skipped = 0;
    for (const it of items) {
      if (it.repairResult === 'repaired') repaired++;
      else if (it.repairResult === 'failed') failed++;
      else skipped++;
    }
    return { repaired, failed, skipped };
  }, [items]);

  const tabs: Array<{ key: BatchRepairFilter; label: string; count: number; tone?: string }> = [
    { key: 'all', label: '全部', count: counts.all },
    {
      key: 'autoFixable',
      label: '可自动修复',
      count: counts.autoFixable,
      tone: 'tone-safe'
    },
    { key: 'reviewable', label: '需审阅', count: counts.reviewable, tone: 'tone-review' },
    {
      key: 'heuristicLossy',
      label: '有损挽救',
      count: counts.heuristicLossy,
      tone: 'tone-lossy'
    },
    {
      key: 'unrecoverable',
      label: '不可恢复',
      count: counts.unrecoverable,
      tone: 'tone-unrec'
    }
  ];

  const selectedCount = selectedIds.size;

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!isBusy) onClose();
      }}
      ariaLabelledBy="batch-repair-modal-title"
      closeOnBackdropClick={!isBusy}
      closeOnEscape={!isBusy}
    >
      <div className="modal-card batch-repair-modal-card">
        {/* Header */}
        <div className="modal-head">
          <div className="repair-head-left">
            <span id="batch-repair-modal-title" className="modal-title">
              <FileRepairIcon size={15} />
              <span>语料库异常文件扫描与批量修复</span>
            </span>
            <span className="repair-chip is-mono">{corpusName}</span>
          </div>
          <button
            type="button"
            className="icon-btn compact"
            title="关闭 (Esc)"
            aria-label="关闭"
            disabled={isBusy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        {/* Body */}
        <div className="batch-repair-body">
          {/* Progress Bar during Scan or Batch Repair */}
          {(phase === 'scanning' || phase === 'repairing') && activeProgress && (
            <div className="batch-repair-progress" role="status" aria-live="polite">
              <div className="batch-repair-progress-top">
                <span className="batch-repair-progress-label">
                  {phase === 'scanning' ? '正在扫描异常标注文件' : '正在备份并批量写入修复结果'}
                  {activeProgress.currentFile ? `：${activeProgress.currentFile}` : '…'}
                </span>
                <span className="batch-repair-progress-num">
                  {activeProgress.processed} / {activeProgress.total} ({progressPct}%)
                </span>
              </div>
              <div className="batch-repair-track">
                <div
                  className="batch-repair-fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          )}

          {/* Completion Summary Banner */}
          {phase === 'done' && (
            <div className="batch-repair-done-banner" role="status">
              <div className="batch-repair-done-text">
                <UiIcon name="check" size={14} />
                <span>
                  批量修复已完成：成功 {doneStats.repaired} 个 · 跳过 {doneStats.skipped} 个
                  {doneStats.failed > 0 ? ` · 失败 ${doneStats.failed} 个` : ''}
                </span>
              </div>
              <div className="batch-repair-done-actions">
                <button type="button" className="compact" onClick={handleExportMd}>
                  <UiIcon name="export" size={12} />
                  <span>导出修复报告 (.md)</span>
                </button>
                <button type="button" className="compact" onClick={handleExportJson}>
                  <UiIcon name="export" size={12} />
                  <span>导出 JSON</span>
                </button>
              </div>
            </div>
          )}

          {/* 5-Column Summary Filter Tabs */}
          <div className="batch-repair-tabs" role="tablist" aria-label="按修复分级筛选">
            {tabs.map((tab) => {
              const active = activeFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`batch-repair-tab${tab.tone ? ` ${tab.tone}` : ''}${
                    active ? ' is-active' : ''
                  }`}
                  onClick={() => setActiveFilter(tab.key)}
                >
                  <span>{tab.label}</span>
                  <span className="batch-repair-tab-count">{tab.count}</span>
                </button>
              );
            })}
          </div>

          {/* Selection Toolbar */}
          <div className="batch-repair-toolbar">
            <span className="batch-repair-sel-count">
              已勾选 {selectedCount} / {repairableItems.length} 个可修复文件
              {counts.unrecoverable > 0 ? `（另有 ${counts.unrecoverable} 个不可恢复）` : ''}
            </span>
            <div className="bulk-drop-quick-actions">
              {onRescan && (
                <button
                  type="button"
                  className="bulk-drop-quick-btn"
                  disabled={isBusy}
                  onClick={onRescan}
                >
                  重新扫描
                </button>
              )}
              <button
                type="button"
                className="bulk-drop-quick-btn"
                disabled={isBusy || counts.autoFixable === 0}
                onClick={selectSafeOnly}
              >
                仅选可自动修复
              </button>
              <button
                type="button"
                className="bulk-drop-quick-btn"
                disabled={isBusy || repairableItems.length === 0}
                onClick={selectAllRepairable}
              >
                全选可修复
              </button>
              <button
                type="button"
                className="bulk-drop-quick-btn"
                disabled={isBusy || selectedCount === 0}
                onClick={clearSelection}
              >
                清空
              </button>
            </div>
          </div>

          {/* Checkable File Table */}
          <div className="batch-repair-table-wrap">
            {filteredItems.length === 0 ? (
              <div className="repair-empty-pane">
                {phase === 'scanning'
                  ? '正在扫描语料库中的标注文件…'
                  : items.length === 0
                    ? '未发现需要兼容修复的异常 TextGrid 文件，全部标注符合标准 Praat 格式。'
                    : '当前筛选分类下暂无文件。'}
              </div>
            ) : (
              <table className="batch-repair-table">
                <thead>
                  <tr>
                    <th className="batch-repair-col-check">选</th>
                    <th>文件相对路径</th>
                    <th>诊断分级</th>
                    <th>编码</th>
                    <th>问题摘要</th>
                    <th className="batch-repair-col-act">详情</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((item) => {
                    const isUnrec = item.status === 'unrecoverable';
                    const isRepaired = item.repairResult === 'repaired';
                    const checked = selectedIds.has(item.id);
                    const meta = STATUS_META[item.status];
                    const summaryText = summarizeBatchItem(item);

                    return (
                      <tr
                        key={item.id}
                        className={isUnrec ? 'is-unrecoverable' : undefined}
                        onClick={() => toggleItem(item)}
                      >
                        <td
                          className="batch-repair-col-check"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            className="repair-checkbox"
                            checked={checked}
                            disabled={isBusy || isUnrec || isRepaired}
                            aria-label={item.relPath}
                            onChange={() => toggleItem(item)}
                          />
                        </td>
                        <td>
                          <div className="batch-repair-relpath" title={item.relPath}>
                            {item.relPath}
                          </div>
                        </td>
                        <td>
                          <span className="repair-telemetry-chips">
                            <span className={`repair-chip ${meta.chipClass}`}>
                              {meta.label}
                            </span>
                            {item.repairResult === 'repaired' && (
                              <span className="repair-chip is-blue">已修复</span>
                            )}
                            {item.repairResult === 'failed' && (
                              <span className="repair-chip is-encoding-warn">写入失败</span>
                            )}
                          </span>
                        </td>
                        <td>
                          {item.detectedEncoding ? (
                            <span
                              className={`repair-chip ${
                                item.hadEncodingReplacements
                                  ? 'is-encoding-warn'
                                  : 'is-encoding'
                              }`}
                            >
                              {item.detectedEncoding}
                            </span>
                          ) : (
                            <span className="repair-pane-count">—</span>
                          )}
                        </td>
                        <td>
                          <div className="batch-repair-summary-cell" title={summaryText}>
                            {summaryText}
                          </div>
                        </td>
                        <td
                          className="batch-repair-col-act"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {onInspectItem && (
                            <button
                              type="button"
                              className="compact"
                              disabled={isBusy}
                              title="查看此文件的详细修复对照"
                              onClick={() => onInspectItem(item)}
                            >
                              <CodeDiffIcon size={11} />
                              <span>详情</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Backup Destination Notice */}
          <div className="batch-repair-backup-notice">
            <ShieldBackupIcon size={14} />
            <span>
              批量写入前将自动把所有待修改的原始文件完整备份至{' '}
              <code>{backupDirLabel}</code>，不会丢失任何科研原始语料。
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="repair-modal-foot">
          <div className="repair-foot-left">
            <button
              type="button"
              disabled={isBusy || items.length === 0}
              onClick={handleExportMd}
            >
              <UiIcon name="export" size={13} />
              <span>导出修复报告 (.md)</span>
            </button>
            <button
              type="button"
              disabled={isBusy || items.length === 0}
              onClick={handleExportJson}
            >
              <UiIcon name="export" size={13} />
              <span>导出 JSON</span>
            </button>
          </div>

          <div className="repair-foot-right">
            <button type="button" disabled={isBusy} onClick={onClose}>
              {phase === 'done' ? '完成' : '取消'}
            </button>
            {phase !== 'done' && (
              <button
                ref={repairBtnRef}
                type="button"
                className="primary"
                disabled={isBusy || selectedCount === 0}
                onClick={() => onRepairSelected(Array.from(selectedIds))}
              >
                <FileRepairIcon size={13} />
                <span>
                  {phase === 'repairing'
                    ? '正在批量修复…'
                    : `批量修复所选 (${selectedCount})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
