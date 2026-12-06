import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CollectionItem,
  ParseOptions,
  ParseOutcome,
  ParseRepairIssue,
  RepairCategory,
  RepairSeverity,
  SourceSpan,
  TextGrid,
  Tier
} from '../bridge/types';
import { CustomSelect, type CustomSelectOption } from './CustomSelect';
import {
  CloseIcon,
  CodeDiffIcon,
  EncodingCharsetIcon,
  FileRepairIcon,
  UiIcon
} from './Icons';
import { ModalShell } from './ModalShell';

/* ============================================================================
 * 1. Labels, Strategy Mappings & Diagnostic Report Formatter
 * ============================================================================ */

const SEVERITY_META: Record<RepairSeverity, { label: string; chipClass: string }> = {
  safeAuto: { label: '自动兼容', chipClass: 'is-safe' },
  reviewable: { label: '结构修正', chipClass: 'is-review' },
  heuristicLossy: { label: '有损挽救', chipClass: 'is-lossy' }
};

const CATEGORY_LABEL: Record<RepairCategory, string> = {
  encoding: '编码',
  hygiene: '文本清理',
  syntax: '语法',
  semantic: '语义',
  container: '封装'
};

const STRATEGY_LABELS: Record<string, string> = {
  fillToTierMax: '补齐至层尾',
  dropTruncated: '丢弃残缺段',
  swapBounds: '交换起止时间',
  keepRaw: '保留原始值',
  clampToDomain: '裁剪至有效域',
  deduplicate: '合并重复项',
  synthesizeGap: '补齐空隙区间',
  trimOverlap: '截断重叠边界'
};

export function getStrategyLabel(strategy: string): string {
  return STRATEGY_LABELS[strategy] ?? strategy;
}

const ENCODING_OPTIONS: ReadonlyArray<CustomSelectOption<string>> = [
  { value: 'auto', label: '自动检测', meta: '推荐' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: 'GB18030 (简体中文)' },
  { value: 'big5', label: 'Big5 (繁体中文)' },
  { value: 'shift_jis', label: 'Shift_JIS (日文)' },
  { value: 'euc-kr', label: 'EUC-KR (韩文)' },
  { value: 'windows-1252', label: 'Windows-1252 (西欧)' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
  { value: 'utf-16be', label: 'UTF-16 BE' }
];

function isPlainUtf8(encoding: string): boolean {
  const norm = encoding.trim().toLowerCase().replace(/[_\s-]+/g, '');
  return norm === '' || norm === 'utf8' || norm === 'ascii';
}

function formatSpanText(span?: SourceSpan | null, tierIndex?: number | null): string {
  const parts: string[] = [];
  if (span && Number.isFinite(span.lineStart) && span.lineStart > 0) {
    if (span.lineEnd > span.lineStart) {
      parts.push(`第 ${span.lineStart}–${span.lineEnd} 行`);
    } else {
      parts.push(`第 ${span.lineStart} 行`);
    }
    if (span.colStart != null && span.colStart > 0) {
      parts.push(`第 ${span.colStart} 列`);
    }
  }
  if (tierIndex != null && tierIndex >= 0) {
    parts.push(`层 ${tierIndex + 1}`);
  }
  return parts.join(' · ');
}

function isMandatoryIssue(issue: ParseRepairIssue): boolean {
  return (
    issue.severity === 'safeAuto' &&
    issue.configurableStrategies.length === 0 &&
    (issue.category === 'encoding' ||
      issue.category === 'container' ||
      issue.category === 'hygiene')
  );
}

interface DocumentStats {
  textGridCount: number;
  soundCount: number;
  tierCount: number;
  intervalCount: number;
  pointCount: number;
  tiers: Array<{ tgName: string; index: number; tier: Tier }>;
}

function computeDocumentStats(items: CollectionItem[]): DocumentStats {
  let textGridCount = 0;
  let soundCount = 0;
  let tierCount = 0;
  let intervalCount = 0;
  let pointCount = 0;
  const tiers: Array<{ tgName: string; index: number; tier: Tier }> = [];

  for (const item of items) {
    if (item.type === 'Sound') {
      soundCount++;
      continue;
    }
    textGridCount++;
    const tg = item as TextGrid;
    tg.tiers.forEach((tier, idx) => {
      tierCount++;
      intervalCount += tier.intervals.length;
      pointCount += tier.points.length;
      tiers.push({ tgName: tg.name, index: idx, tier });
    });
  }

  return { textGridCount, soundCount, tierCount, intervalCount, pointCount, tiers };
}

function getTierSampleLabels(tier: Tier, limit = 3): string[] {
  const out: string[] = [];
  if (tier.kind === 'intervalTier') {
    for (const seg of tier.intervals) {
      const text = seg.text.trim();
      if (!text) continue;
      out.push(text);
      if (out.length >= limit) break;
    }
  } else {
    for (const pt of tier.points) {
      const mark = pt.mark.trim();
      if (!mark) continue;
      out.push(mark);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * 生成结构化 Markdown 修复诊断报告（便于复制留档或反馈）。
 */
export function formatRecoveryDiagnosticReport(
  filename: string,
  outcome: ParseOutcome
): string {
  const stats = computeDocumentStats(outcome.document.items);
  const confidencePct = Math.round(
    Math.max(0, Math.min(1, outcome.encodingConfidence)) * 100
  );
  const modeLabel =
    outcome.mode === 'strict'
      ? '严格解析 (strict)'
      : outcome.mode === 'compatible'
        ? '兼容模式 (compatible)'
        : '容错修复 (repaired)';

  const lines: string[] = [
    `# T·Grid 文件兼容与修复诊断报告`,
    '',
    `- **文件名**：\`${filename}\``,
    `- **解析模式**：${modeLabel}`,
    `- **来源格式**：\`${outcome.document.sourceFormat || 'unknown'}\``,
    `- **检测编码**：\`${outcome.detectedEncoding}\`（置信度 ${confidencePct}%${
      outcome.hadEncodingReplacements ? '，含 U+FFFD 替换字符' : ''
    }）`,
    `- **原始字节指纹**：\`${outcome.originalBytesHash}\``,
    `- **挽救统计**：${stats.tierCount} 层 · ${stats.intervalCount} 个区间 · ${stats.pointCount} 个标点`,
    ''
  ];

  if (outcome.strictError) {
    lines.push('## 严格解析失败原因', '', '```text', outcome.strictError.trim(), '```', '');
  }

  lines.push(`## 兼容与修复清单（共 ${outcome.issues.length} 项）`, '');

  if (outcome.issues.length === 0) {
    lines.push('（无修复项）', '');
  } else {
    outcome.issues.forEach((issue, idx) => {
      const sev = SEVERITY_META[issue.severity]?.label ?? issue.severity;
      const cat = CATEGORY_LABEL[issue.category] ?? issue.category;
      const loc = formatSpanText(issue.span, issue.tierIndex);
      const status = issue.applied ? '已应用' : '未应用';
      const strat = issue.selectedStrategy
        ? ` | 策略：${getStrategyLabel(issue.selectedStrategy)} (\`${issue.selectedStrategy}\`)`
        : '';
      lines.push(
        `### ${idx + 1}. [${sev} · ${cat}] ${issue.summary}`,
        `- 代码：\`${issue.code}\` | 状态：${status}${loc ? ` | 位置：${loc}` : ''}${strat}`,
        `- 说明：${issue.detail}`
      );
      if (issue.beforeSnippet) {
        lines.push('- 修复前：', '```text', issue.beforeSnippet, '```');
      }
      if (issue.afterSnippet) {
        lines.push('- 修复后：', '```text', issue.afterSnippet, '```');
      }
      lines.push('');
    });
  }

  if (stats.tiers.length > 0) {
    lines.push('## 已挽救层级摘要', '', '| # | 层名称 | 类型 | 数量 | 示例文本 |', '| --- | --- | --- | --- | --- |');
    stats.tiers.forEach((entry, idx) => {
      const kind = entry.tier.kind === 'intervalTier' ? '区间层' : '标点层';
      const count =
        entry.tier.kind === 'intervalTier'
          ? entry.tier.intervals.length
          : entry.tier.points.length;
      const samples = getTierSampleLabels(entry.tier, 3)
        .map((s) => `「${s.replace(/\|/g, '\\|')}」`)
        .join(' ');
      lines.push(
        `| ${idx + 1} | ${entry.tier.name.replace(/\|/g, '\\|')} | ${kind} | ${count} | ${
          samples || '（空）'
        } |`
      );
    });
    lines.push('');
  }

  return lines.join('\n');
}

async function copyTextSafe(
  text: string,
  onCopyText?: (text: string) => Promise<void> | void
): Promise<boolean> {
  try {
    if (onCopyText) {
      await onCopyText(text);
      return true;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    return false;
  }
  return false;
}

/* ============================================================================
 * 2. OpenRepairModal — Word-Style "Open & Optional Repair" Dialog
 * ============================================================================ */

export interface OpenRepairModalProps {
  open: boolean;
  filename: string;
  outcome: ParseOutcome | null;
  /** 'open' = 打开新文件前的修复确认；'inspect' = 从已打开标签页顶部提示条查看详情 */
  dialogMode?: 'open' | 'inspect';
  /** 当前生效的解析选项 */
  parseOptions?: ParseOptions;
  /** 正在重新解析（例如切换编码或策略） */
  reparsing?: boolean;
  /** 正在执行打开/保存 */
  busy?: boolean;
  /** 用户调整编码、勾选开关或修复策略时触发重新解析 */
  onReparse?: (nextOptions: ParseOptions) => void;
  /** 以兼容只读查看方式打开（不开启直接覆盖保存） */
  onOpenReadOnly?: (options: ParseOptions) => void;
  /** 应用当前所选修复选项并打开 / 重载文档 */
  onApplyAndOpen: (options: ParseOptions) => void;
  /** 在 inspect 模式下快捷触发另存为标准副本 */
  onSaveRepairedCopy?: () => void;
  /** 可选剪贴板写入回调（桌面端可走 native clipboard） */
  onCopyText?: (text: string) => Promise<void> | void;
  onCancel: () => void;
}

function renderDiffBlock(
  kind: 'before' | 'after',
  snippet: string,
  span?: SourceSpan | null
): React.ReactElement {
  const startLine = span && span.lineStart > 0 ? span.lineStart : 1;
  const rows = snippet.replace(/\r\n/g, '\n').split('\n');
  const gutterChar = kind === 'before' ? '-' : '+';
  return (
    <div className={`repair-diff-panel is-${kind}`}>
      <div className="repair-diff-head">
        <span>{kind === 'before' ? '修复前（原文件片段）' : '修复后（兼容结果）'}</span>
        {span && span.lineStart > 0 && (
          <span className="repair-pane-count">
            L{span.lineStart}
            {span.lineEnd > span.lineStart ? `–${span.lineEnd}` : ''}
          </span>
        )}
      </div>
      <div className="repair-diff-lines">
        {rows.map((line, i) => (
          <div key={i} className="repair-diff-line">
            <span className="repair-diff-lno">{startLine + i}</span>
            <span className="repair-diff-gutter">{gutterChar}</span>
            <span className="repair-diff-code">{line || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export const OpenRepairModal: React.FC<OpenRepairModalProps> = ({
  open,
  filename,
  outcome,
  dialogMode = 'open',
  parseOptions,
  reparsing = false,
  busy = false,
  onReparse,
  onOpenReadOnly,
  onApplyAndOpen,
  onSaveRepairedCopy,
  onCopyText,
  onCancel
}) => {
  const primaryBtnRef = useRef<HTMLButtonElement>(null);
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [encodingBarManuallyToggled, setEncodingBarManuallyToggled] = useState(false);
  const [copiedReport, setCopiedReport] = useState(false);

  // Local editable options mirrored with incoming parseOptions
  const [forcedEncoding, setForcedEncoding] = useState<string>('auto');
  const [disabledIssueIds, setDisabledIssueIds] = useState<string[]>([]);
  const [strategyOverrides, setStrategyOverrides] = useState<Record<string, string>>({});
  const [optionsChangedInInspect, setOptionsChangedInInspect] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForcedEncoding(parseOptions?.forcedEncoding || 'auto');
    setDisabledIssueIds(parseOptions?.disabledIssueIds ? [...parseOptions.disabledIssueIds] : []);
    setStrategyOverrides(
      parseOptions?.strategyOverrides ? { ...parseOptions.strategyOverrides } : {}
    );
    setOptionsChangedInInspect(false);
    setEncodingBarManuallyToggled(false);
    setCopiedReport(false);
    requestAnimationFrame(() => {
      primaryBtnRef.current?.focus();
    });
  }, [open, filename, parseOptions?.forcedEncoding]);

  useEffect(() => {
    if (!outcome) {
      setSelectedIssueId(null);
      return;
    }
    setSelectedIssueId((prev) => {
      if (prev && outcome.issues.some((it) => it.id === prev)) return prev;
      return outcome.issues[0]?.id ?? null;
    });
  }, [outcome]);

  const docStats = useMemo(
    () => (outcome ? computeDocumentStats(outcome.document.items) : null),
    [outcome]
  );

  const severityCounts = useMemo(() => {
    const res = { safeAuto: 0, reviewable: 0, heuristicLossy: 0 };
    if (!outcome) return res;
    for (const issue of outcome.issues) {
      res[issue.severity]++;
    }
    return res;
  }, [outcome]);

  if (!open || !outcome || !docStats) return null;

  const selectedIssue =
    outcome.issues.find((it) => it.id === selectedIssueId) ?? outcome.issues[0] ?? null;

  const autoShowEncodingBar =
    !isPlainUtf8(outcome.detectedEncoding) ||
    outcome.hadEncodingReplacements ||
    forcedEncoding !== 'auto';
  const showEncodingBar = autoShowEncodingBar || encodingBarManuallyToggled;

  const buildNextOptions = (patch?: {
    forcedEncoding?: string;
    disabledIssueIds?: string[];
    strategyOverrides?: Record<string, string>;
  }): ParseOptions => {
    const enc = patch?.forcedEncoding ?? forcedEncoding;
    const disabled = patch?.disabledIssueIds ?? disabledIssueIds;
    const overrides = patch?.strategyOverrides ?? strategyOverrides;
    return {
      allowRecovery: true,
      includeSnippets: true,
      forcedEncoding: enc === 'auto' ? null : enc,
      disabledIssueIds: disabled,
      strategyOverrides: overrides
    };
  };

  const emitReparse = (next: ParseOptions) => {
    setOptionsChangedInInspect(true);
    onReparse?.(next);
  };

  const handleEncodingChange = (nextEnc: string) => {
    setForcedEncoding(nextEnc);
    emitReparse(buildNextOptions({ forcedEncoding: nextEnc }));
  };

  const handleToggleIssue = (issue: ParseRepairIssue) => {
    if (busy || reparsing || isMandatoryIssue(issue)) return;
    const isCurrentlyDisabled = disabledIssueIds.includes(issue.id);
    const nextDisabled = isCurrentlyDisabled
      ? disabledIssueIds.filter((id) => id !== issue.id)
      : [...disabledIssueIds, issue.id];
    setDisabledIssueIds(nextDisabled);
    emitReparse(buildNextOptions({ disabledIssueIds: nextDisabled }));
  };

  const handleStrategyChange = (issueId: string, strategy: string) => {
    if (busy || reparsing) return;
    const nextOverrides = { ...strategyOverrides, [issueId]: strategy };
    setStrategyOverrides(nextOverrides);
    emitReparse(buildNextOptions({ strategyOverrides: nextOverrides }));
  };

  const handleCopyReport = async () => {
    const report = formatRecoveryDiagnosticReport(filename, outcome);
    const ok = await copyTextSafe(report, onCopyText);
    if (ok) {
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 1800);
    }
  };

  const confidencePct = Math.round(
    Math.max(0, Math.min(1, outcome.encodingConfidence)) * 100
  );
  const modeBadge =
    severityCounts.heuristicLossy > 0
      ? { label: '有损挽救', cls: 'is-lossy' }
      : outcome.mode === 'repaired'
        ? { label: '结构修复', cls: 'is-review' }
        : { label: '兼容打开', cls: 'is-safe' };

  const disabledAll = busy || reparsing;
  const currentOptions = buildNextOptions();

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      ariaLabelledBy="open-repair-modal-title"
      closeOnBackdropClick={!busy}
      closeOnEscape={!busy}
    >
      <div className="modal-card repair-modal-card">
        {/* Header */}
        <div className="modal-head">
          <div className="repair-head-left">
            <span id="open-repair-modal-title" className="modal-title">
              <FileRepairIcon size={15} />
              <span>{dialogMode === 'inspect' ? '修复详情与兼容诊断' : '打开并修复'}</span>
            </span>
            <span className={`repair-chip ${modeBadge.cls}`}>{modeBadge.label}</span>
          </div>
          <button
            type="button"
            className="icon-btn compact"
            title="关闭 (Esc)"
            aria-label="关闭"
            disabled={busy}
            onClick={onCancel}
          >
            <CloseIcon />
          </button>
        </div>

        {/* Top Telemetry Strip */}
        <div className="repair-telemetry-strip">
          <div className="repair-telemetry-row">
            <div className="repair-file-identity">
              <span className="repair-file-name" title={filename}>
                {filename}
              </span>
              <span className="repair-file-stats">
                {docStats.tierCount} 层 · {docStats.intervalCount} 个区间 · {docStats.pointCount} 个标点
                {docStats.soundCount > 0 ? ` · ${docStats.soundCount} 个音频对象` : ''}
              </span>
            </div>

            <div className="repair-telemetry-chips">
              <span
                className={`repair-chip ${
                  outcome.hadEncodingReplacements ? 'is-encoding-warn' : 'is-encoding'
                }`}
                title={`检测编码：${outcome.detectedEncoding}，置信度 ${confidencePct}%`}
              >
                <EncodingCharsetIcon size={11} />
                <span>
                  {outcome.detectedEncoding} · {confidencePct}%
                </span>
              </span>
              {outcome.hadEncodingReplacements && (
                <span className="repair-chip is-lossy">含替换字符 U+FFFD</span>
              )}
              {onReparse && !autoShowEncodingBar && (
                <button
                  type="button"
                  className="compact"
                  disabled={disabledAll}
                  onClick={() => setEncodingBarManuallyToggled((v) => !v)}
                >
                  <EncodingCharsetIcon size={12} />
                  <span>{showEncodingBar ? '收起编码' : '切换编码'}</span>
                </button>
              )}
            </div>
          </div>

          {outcome.strictError && (
            <details className="repair-strict-details">
              <summary>为什么原格式无法直接读取？（点击查看严格解析器原始报错）</summary>
              <pre className="repair-strict-error-pre">{outcome.strictError}</pre>
            </details>
          )}
        </div>

        {/* Interactive Encoding Re-Decode Bar */}
        {showEncodingBar && (
          <div
            className={`repair-encoding-bar${
              outcome.hadEncodingReplacements ? ' has-replacements' : ''
            }`}
          >
            <div className="repair-encoding-controls">
              <span className="repair-encoding-label">
                <EncodingCharsetIcon size={13} />
                <span>文本编码重解码</span>
              </span>
              <CustomSelect
                value={forcedEncoding}
                options={ENCODING_OPTIONS}
                disabled={disabledAll || !onReparse}
                size="compact"
                ariaLabel="选择文本编码重新解析"
                className="repair-encoding-select"
                onChange={handleEncodingChange}
              />
              {reparsing && <span className="repair-reparse-indicator">正在重新解析…</span>}
            </div>
            <span className="repair-encoding-hint">
              {outcome.hadEncodingReplacements
                ? '检测到无法解码字节（U+FFFD），建议切换为 GB18030 / Shift_JIS / UTF-16 后核对右侧层级预览。'
                : '若右侧层级预览中的中文或国际音标出现乱码，可切换编码即时重解。'}
            </span>
          </div>
        )}

        {/* Main Split-Pane Workspace */}
        <div className="repair-split-body">
          {/* Left Pane: Categorized Checkable Issue List */}
          <div className="repair-issues-pane">
            <div className="repair-pane-head">
              <span className="repair-pane-title">
                <span>兼容与修复项</span>
                <span className="repair-pane-count">({outcome.issues.length})</span>
              </span>
              <span className="repair-telemetry-chips">
                {severityCounts.safeAuto > 0 && (
                  <span className="repair-chip is-safe is-mono">
                    兼容 {severityCounts.safeAuto}
                  </span>
                )}
                {severityCounts.reviewable > 0 && (
                  <span className="repair-chip is-review is-mono">
                    修正 {severityCounts.reviewable}
                  </span>
                )}
                {severityCounts.heuristicLossy > 0 && (
                  <span className="repair-chip is-lossy is-mono">
                    有损 {severityCounts.heuristicLossy}
                  </span>
                )}
              </span>
            </div>

            {outcome.issues.length === 0 ? (
              <div className="repair-empty-pane">
                当前选项下未检测到需要干预的结构问题，可直接打开查看。
              </div>
            ) : (
              <ul className="repair-issue-list" role="listbox" aria-label="修复项清单">
                {outcome.issues.map((issue) => {
                  const isSelected = selectedIssue?.id === issue.id;
                  const sevMeta = SEVERITY_META[issue.severity];
                  const catLabel = CATEGORY_LABEL[issue.category] ?? issue.category;
                  const locText = formatSpanText(issue.span, issue.tierIndex);
                  const mandatory = isMandatoryIssue(issue);
                  const checked = mandatory ? true : !disabledIssueIds.includes(issue.id);
                  const activeStrategy =
                    strategyOverrides[issue.id] ??
                    issue.selectedStrategy ??
                    issue.configurableStrategies[0] ??
                    '';
                  const strategyOpts: CustomSelectOption<string>[] =
                    issue.configurableStrategies.map((s) => ({
                      value: s,
                      label: getStrategyLabel(s)
                    }));

                  return (
                    <li
                      key={issue.id}
                      role="option"
                      aria-selected={isSelected}
                      className={`repair-issue-item sev-${issue.severity}${
                        isSelected ? ' is-selected' : ''
                      }${!checked ? ' is-unchecked' : ''}`}
                      onClick={() => setSelectedIssueId(issue.id)}
                    >
                      <div className="repair-issue-top">
                        <input
                          type="checkbox"
                          className="repair-checkbox"
                          checked={checked}
                          disabled={disabledAll || !onReparse || mandatory}
                          aria-label={issue.summary}
                          title={
                            mandatory
                              ? '基础兼容读取项（必需）'
                              : checked
                                ? '取消勾选以跳过此修复项'
                                : '勾选以应用此修复项'
                          }
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => handleToggleIssue(issue)}
                        />
                        <span className={`repair-chip ${sevMeta.chipClass}`}>
                          {sevMeta.label}
                        </span>
                        <span className="repair-chip">{catLabel}</span>
                        {locText && <span className="repair-issue-loc">{locText}</span>}
                      </div>

                      <div className="repair-issue-summary">{issue.summary}</div>

                      {issue.configurableStrategies.length > 1 && (
                        <div
                          className="repair-issue-strategy-row"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span className="repair-issue-strategy-label">修复策略</span>
                          <CustomSelect
                            value={activeStrategy}
                            options={strategyOpts}
                            disabled={disabledAll || !onReparse || !checked}
                            size="compact"
                            ariaLabel={`${issue.summary} 的修复策略`}
                            className="repair-issue-strategy-select"
                            onChange={(val) => handleStrategyChange(issue.id, val)}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Right Pane: Archival Source Diff & Recovered Tier Preview */}
          <div className="repair-inspector-pane">
            {/* Section A: Selected Issue Explanation & Diff */}
            <div className="repair-inspector-section">
              <div className="repair-inspector-head">
                <span className="repair-inspector-title">
                  <CodeDiffIcon size={13} />
                  <span>修复前后源码对照</span>
                </span>
                {selectedIssue && (
                  <span className="repair-code-tag">{selectedIssue.code}</span>
                )}
              </div>

              {selectedIssue ? (
                <>
                  <p className="repair-detail-text">{selectedIssue.detail}</p>
                  {selectedIssue.beforeSnippet || selectedIssue.afterSnippet ? (
                    <div className="repair-diff-grid">
                      {selectedIssue.beforeSnippet &&
                        renderDiffBlock(
                          'before',
                          selectedIssue.beforeSnippet,
                          selectedIssue.span
                        )}
                      {selectedIssue.afterSnippet &&
                        renderDiffBlock(
                          'after',
                          selectedIssue.afterSnippet,
                          selectedIssue.span
                        )}
                    </div>
                  ) : (
                    <div className="repair-diff-none">
                      此兼容项属于整文件编码归一化或结构元数据补全，无局部文本对照片段。
                    </div>
                  )}
                </>
              ) : (
                <div className="repair-diff-none">请从左侧选择一项以查看修复说明与源码对照。</div>
              )}
            </div>

            {/* Section B: Recovered Tier Summary Preview */}
            <div className="repair-inspector-section">
              <div className="repair-inspector-head">
                <span className="repair-inspector-title">
                  <UiIcon name="layers" size={13} />
                  <span>已挽救层级摘要</span>
                </span>
                <span className="repair-pane-count">核验中文 / 国际音标解码结果</span>
              </div>

              {docStats.tiers.length === 0 ? (
                <div className="repair-diff-none">
                  当前文档未包含可显示的 TextGrid 标注层。
                </div>
              ) : (
                <div className="repair-tier-table-wrap">
                  <table className="repair-tier-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>层名称</th>
                        <th>类型</th>
                        <th>数量</th>
                        <th>前 3 条文本示例</th>
                      </tr>
                    </thead>
                    <tbody>
                      {docStats.tiers.map((entry, idx) => {
                        const isInterval = entry.tier.kind === 'intervalTier';
                        const count = isInterval
                          ? entry.tier.intervals.length
                          : entry.tier.points.length;
                        const samples = getTierSampleLabels(entry.tier, 3);
                        return (
                          <tr key={`${entry.tgName}-${entry.index}-${idx}`}>
                            <td className="repair-tier-idx">{idx + 1}</td>
                            <td className="repair-tier-name" title={entry.tier.name}>
                              {entry.tier.name || '（未命名层）'}
                            </td>
                            <td>
                              <span className="repair-chip">
                                {isInterval ? '区间' : '标点'}
                              </span>
                            </td>
                            <td className="repair-tier-count">{count}</td>
                            <td>
                              {samples.length > 0 ? (
                                <div className="repair-tier-samples">
                                  {samples.map((s, si) => {
                                    const hasReplacement = s.includes('\uFFFD');
                                    return (
                                      <span
                                        key={si}
                                        className={`repair-sample-pill${
                                          hasReplacement ? ' has-replacement' : ''
                                        }`}
                                        title={s}
                                      >
                                        {s}
                                      </span>
                                    );
                                  })}
                                </div>
                              ) : (
                                <span className="repair-sample-empty">（暂无非空标注）</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="repair-modal-foot">
          <div className="repair-foot-left">
            <button
              type="button"
              disabled={busy}
              title="将本次完整诊断与修复清单以 Markdown 格式复制到剪贴板"
              onClick={handleCopyReport}
            >
              <UiIcon name={copiedReport ? 'check' : 'copy'} size={13} />
              <span>{copiedReport ? '已复制诊断报告' : '复制诊断报告'}</span>
            </button>
          </div>

          <div className="repair-foot-right">
            <button type="button" disabled={busy} onClick={onCancel}>
              {dialogMode === 'inspect' ? '关闭' : '取消'}
            </button>

            {dialogMode === 'open' ? (
              <>
                {onOpenReadOnly && (
                  <button
                    type="button"
                    disabled={disabledAll}
                    title="以只读兼容方式浏览内容，不改动原文件"
                    onClick={() => onOpenReadOnly(currentOptions)}
                  >
                    <UiIcon name="readMode" size={13} />
                    <span>兼容只读查看</span>
                  </button>
                )}
                <button
                  ref={primaryBtnRef}
                  type="button"
                  className="primary"
                  disabled={disabledAll}
                  onClick={() => onApplyAndOpen(currentOptions)}
                >
                  <FileRepairIcon size={13} />
                  <span>{busy ? '正在打开…' : '应用所选修复并打开'}</span>
                </button>
              </>
            ) : optionsChangedInInspect ? (
              <button
                ref={primaryBtnRef}
                type="button"
                className="primary"
                disabled={disabledAll}
                onClick={() => onApplyAndOpen(currentOptions)}
              >
                <FileRepairIcon size={13} />
                <span>{busy ? '正在更新…' : '更新修复选项'}</span>
              </button>
            ) : onSaveRepairedCopy ? (
              <button
                ref={primaryBtnRef}
                type="button"
                className="primary"
                disabled={disabledAll}
                onClick={onSaveRepairedCopy}
              >
                <UiIcon name="saveAs" size={13} />
                <span>另存标准副本</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};

/* ============================================================================
 * 3. UnrecoverableFileModal — Tier 3 Completely Unparseable File Dialog
 * ============================================================================ */

export interface UnrecoverableFileModalProps {
  open: boolean;
  filename: string;
  fileSizeBytes?: number;
  reason: string;
  /** 文件头部前 128 字节（用于安全 Hex / ASCII 诊断预览） */
  rawHeadBytes?: Uint8Array | null;
  onCopyText?: (text: string) => Promise<void> | void;
  onClose: () => void;
}

function formatHexPreview(bytes: Uint8Array, maxLen = 128): string {
  const len = Math.min(bytes.length, maxLen);
  const lines: string[] = [];
  for (let offset = 0; offset < len; offset += 16) {
    const slice = bytes.subarray(offset, Math.min(offset + 16, len));
    const addr = offset.toString(16).padStart(4, '0').toUpperCase();
    const hexParts: string[] = [];
    let ascii = '';
    for (let i = 0; i < 16; i++) {
      if (i < slice.length) {
        const b = slice[i];
        hexParts.push(b.toString(16).padStart(2, '0').toUpperCase());
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
        ascii += ' ';
      }
    }
    lines.push(
      `${addr}  ${hexParts.slice(0, 8).join(' ')}  ${hexParts.slice(8).join(' ')}  |${ascii}|`
    );
  }
  return lines.join('\n');
}

function formatBytesShort(n?: number): string {
  if (n == null || !Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export const UnrecoverableFileModal: React.FC<UnrecoverableFileModalProps> = ({
  open,
  filename,
  fileSizeBytes,
  reason,
  rawHeadBytes,
  onCopyText,
  onClose
}) => {
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (open) {
      setCopied(false);
      requestAnimationFrame(() => {
        closeBtnRef.current?.focus();
      });
    }
  }, [open]);

  const hexDump = useMemo(() => {
    if (!rawHeadBytes || rawHeadBytes.length === 0) return '';
    return formatHexPreview(rawHeadBytes, 128);
  }, [rawHeadBytes]);

  if (!open) return null;

  const sizeLabel = formatBytesShort(fileSizeBytes);

  const handleCopyError = async () => {
    const parts = [
      `# T·Grid 无法解析文件报告`,
      `- 文件名：${filename}${sizeLabel ? ` (${sizeLabel})` : ''}`,
      `- 错误原因：${reason}`
    ];
    if (hexDump) {
      parts.push('', '## 文件头前 128 字节预览', '```text', hexDump, '```');
    }
    const ok = await copyTextSafe(parts.join('\n'), onCopyText);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      ariaLabelledBy="unrecoverable-modal-title"
    >
      <div className="modal-card unrecoverable-modal-card">
        <div className="modal-head">
          <span id="unrecoverable-modal-title" className="modal-title">
            <UiIcon name="warning" size={14} />
            <span>无法解析此文件</span>
          </span>
          <button
            type="button"
            className="icon-btn compact"
            title="关闭 (Esc)"
            aria-label="关闭"
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body">
          <p className="unsaved-desc">
            无法从「<strong className="unsaved-fname">{filename}</strong>」
            {sizeLabel ? `（${sizeLabel}）` : ''}中识别出有效的 Praat TextGrid 或 Collection 结构，容错恢复亦未能提取可用标注层。
          </p>

          <div className="unrecoverable-reason-box">
            <div className="unrecoverable-reason-label">解析诊断详情</div>
            <div>{reason}</div>
          </div>

          {hexDump && (
            <div className="unrecoverable-hex-box">
              <div className="unrecoverable-hex-head">
                <span>文件头字节预览（前 {Math.min(rawHeadBytes!.length, 128)} 字节）</span>
                <span className="repair-pane-count">HEX / ASCII</span>
              </div>
              <pre className="unrecoverable-hex-pre">{hexDump}</pre>
            </div>
          )}

          <ul className="unrecoverable-tips">
            <li>确认文件并非被错误重命名的音频、压缩包、Word 文档或空文件。</li>
            <li>若由第三方脚本生成，请检查是否缺少 Praat 文件头或遭到截断。</li>
            <li>原磁盘文件未被修改，可复制错误详情以便排查或向作者反馈。</li>
          </ul>
        </div>

        <div className="unsaved-modal-foot">
          <button type="button" onClick={handleCopyError}>
            <UiIcon name={copied ? 'check' : 'copy'} size={13} />
            <span>{copied ? '已复制错误详情' : '复制错误详情'}</span>
          </button>
          <button
            ref={closeBtnRef}
            type="button"
            className="primary"
            onClick={onClose}
          >
            关闭
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
