import React, { useEffect, useMemo, useRef } from 'react';
import type { DocumentRecoveryState } from '../bridge/types';
import { CloseIcon, ShieldBackupIcon, UiIcon } from './Icons';
import { ModalShell } from './ModalShell';

export interface RecoverySaveGuardModalProps {
  open: boolean;
  filename: string;
  /** 磁盘原文件路径（桌面端展示） */
  filePath?: string | null;
  recovery: DocumentRecoveryState | null;
  /** 是否支持原子备份原件 (.bak) 后再覆盖（通常为桌面原生路径可用） */
  canBackupOverwrite?: boolean;
  busy?: boolean;
  onCancel: () => void;
  /** 直接覆盖磁盘原文件 */
  onOverwriteDirect: () => void;
  /** 先备份为 <name>.bak 再原子覆盖原文件 */
  onBackupAndOverwrite?: () => void;
  /** 另存为新的标准 Praat 副本（推荐） */
  onSaveAsCopy: () => void;
}

export const RecoverySaveGuardModal: React.FC<RecoverySaveGuardModalProps> = ({
  open,
  filename,
  filePath,
  recovery,
  canBackupOverwrite = false,
  busy = false,
  onCancel,
  onOverwriteDirect,
  onBackupAndOverwrite,
  onSaveAsCopy
}) => {
  const saveCopyBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => {
        saveCopyBtnRef.current?.focus();
      });
    }
  }, [open]);

  const counts = useMemo(() => {
    const res = { safeAuto: 0, reviewable: 0, heuristicLossy: 0 };
    if (!recovery) return res;
    for (const issue of recovery.issues) {
      if (!issue.applied) continue;
      res[issue.severity]++;
    }
    return res;
  }, [recovery]);

  if (!open || !recovery) return null;

  const summaryParts: string[] = [];
  if (counts.safeAuto > 0) summaryParts.push(`自动兼容 ${counts.safeAuto} 项`);
  if (counts.reviewable > 0) summaryParts.push(`结构修正 ${counts.reviewable} 项`);
  if (counts.heuristicLossy > 0) summaryParts.push(`有损挽救 ${counts.heuristicLossy} 项`);

  const hasLossy = counts.heuristicLossy > 0;
  const backupName = `${filename}.bak`;

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!busy) onCancel();
      }}
      ariaLabelledBy="save-guard-modal-title"
      closeOnBackdropClick={!busy}
      closeOnEscape={!busy}
    >
      <div className="modal-card save-guard-modal-card">
        <div className="modal-head">
          <span id="save-guard-modal-title" className="modal-title">
            <ShieldBackupIcon size={15} />
            <span>保护原始语料 — 保存确认</span>
          </span>
          <button
            type="button"
            className="icon-btn compact"
            title="取消 (Esc)"
            aria-label="取消"
            disabled={busy}
            onClick={onCancel}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body unsaved-modal-body">
          <p className="unsaved-desc">
            「<strong className="unsaved-fname">{filename}</strong>
            」是通过兼容/修复模式打开的，为防止意外覆盖科研原始语料，请选择保存方式：
          </p>

          <div className="save-guard-meta">
            {filePath && (
              <div className="save-guard-meta-row">
                <span className="save-guard-meta-key">原文件路径</span>
                <span className="save-guard-meta-val is-mono">{filePath}</span>
              </div>
            )}
            <div className="save-guard-meta-row">
              <span className="save-guard-meta-key">已应用修复</span>
              <span className="save-guard-meta-val">
                {summaryParts.length > 0 ? summaryParts.join(' · ') : '兼容读取归一化'}
                {recovery.detectedEncoding &&
                recovery.detectedEncoding.toLowerCase() !== 'utf-8'
                  ? `（原编码 ${recovery.detectedEncoding}）`
                  : ''}
              </span>
            </div>
            {canBackupOverwrite && onBackupAndOverwrite && (
              <div className="save-guard-meta-row">
                <span className="save-guard-meta-key">备份文件</span>
                <span className="save-guard-meta-val is-mono">{backupName}</span>
              </div>
            )}
          </div>

          {hasLossy && (
            <div className="save-guard-callout">
              本次打开包含 <strong>{counts.heuristicLossy}</strong>{' '}
              处有损挽救（如截断段补齐或异常边界推断），强烈建议先「另存为已修复副本」或保留{' '}
              <code>.bak</code> 原件备份。
            </div>
          )}
        </div>

        <div className="unsaved-modal-foot save-guard-foot">
          <button type="button" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <div className="unsaved-foot-right">
            <button
              type="button"
              className="danger"
              disabled={busy}
              title="不创建备份，直接用修复后的内容覆写磁盘原文件"
              onClick={onOverwriteDirect}
            >
              直接覆盖原文件
            </button>

            {canBackupOverwrite && onBackupAndOverwrite && (
              <button
                type="button"
                disabled={busy}
                title={`将磁盘原文件完整复制备份为 ${backupName} 后，再以标准 UTF-8 覆盖原路径`}
                onClick={onBackupAndOverwrite}
              >
                <ShieldBackupIcon size={13} />
                <span>备份原件 (.bak) 并覆盖</span>
              </button>
            )}

            <button
              ref={saveCopyBtnRef}
              type="button"
              className="primary"
              disabled={busy}
              onClick={onSaveAsCopy}
            >
              <UiIcon name="saveAs" size={13} />
              <span>{busy ? '正在保存…' : '另存为已修复副本（推荐）'}</span>
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
