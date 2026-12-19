import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getPlatformBridge, isTauriRuntime } from '../bridge/PlatformBridge';
import { useEditorStore } from '../store/useEditorStore';
import {
  applyBackupRestore,
  collectBackupInventory,
  createBackupFile,
  getStorageProtectionStatus,
  inspectBackupBytes,
  requestPersistentStorage,
  type BackupInventory,
  type BackupRestoreMode,
  type BackupRestoreResult,
  type ParsedBackupBundle,
  type StorageProtectionStatus
} from '../utils/backupManager';
import { UiIcon } from './Icons';
import { ToggleSwitch } from './ToggleSwitch';

function formatBytesReadable(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatBackupTime(ts: number): string {
  try {
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${day} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

export interface BackupSettingsViewProps {
  /** Optional Escape-interception hook for parent PreferencesModal so secondary restore confirmation dismisses before closing modal */
  escapeGuardRef?: React.MutableRefObject<(() => boolean) | null>;
}

export const BackupSettingsView: React.FC<BackupSettingsViewProps> = ({ escapeGuardRef }) => {
  const showToast = useEditorStore((s) => s.showToast);
  const isDesktop = isTauriRuntime();

  const [inventory, setInventory] = useState<BackupInventory | null>(null);
  const [loadingInv, setLoadingInv] = useState(false);
  const [storageStatus, setStorageStatus] = useState<StorageProtectionStatus | null>(null);
  const [requestingPersist, setRequestingPersist] = useState(false);

  // Export options
  const [includeSettings, setIncludeSettings] = useState(true);
  const [includeAssets, setIncludeAssets] = useState(true);
  const [exporting, setExporting] = useState(false);

  // Restore state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingBundle, setPendingBundle] = useState<ParsedBackupBundle | null>(null);
  const [restoreMode, setRestoreMode] = useState<BackupRestoreMode>('merge');
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreSuccess, setRestoreSuccess] = useState<BackupRestoreResult | null>(null);

  const pendingBundleRef = useRef<ParsedBackupBundle | null>(null);
  pendingBundleRef.current = pendingBundle;
  const restoringRef = useRef(false);
  restoringRef.current = restoring;

  useEffect(() => {
    if (!escapeGuardRef) return;
    escapeGuardRef.current = () => {
      if (restoringRef.current) return true;
      if (pendingBundleRef.current) {
        setPendingBundle(null);
        return true;
      }
      return false;
    };
    return () => {
      escapeGuardRef.current = null;
    };
  }, [escapeGuardRef]);

  const refreshInventory = useCallback(async () => {
    setLoadingInv(true);
    try {
      const [inv, status] = await Promise.all([
        collectBackupInventory(),
        getStorageProtectionStatus()
      ]);
      setInventory(inv);
      setStorageStatus(status);
    } finally {
      setLoadingInv(false);
    }
  }, []);

  useEffect(() => {
    void refreshInventory();
  }, [refreshInventory]);

  const handleRequestPersist = useCallback(async () => {
    if (requestingPersist) return;
    setRequestingPersist(true);
    try {
      const granted = await requestPersistentStorage();
      const nextStatus = await getStorageProtectionStatus();
      const effectivePersisted =
        nextStatus.persisted === true || (nextStatus.persisted === null && granted === true)
          ? true
          : nextStatus.persisted;
      setStorageStatus({ ...nextStatus, persisted: effectivePersisted });
      if (effectivePersisted === true || granted === true) {
        showToast('已向浏览器开启防清理保护');
      } else {
        showToast('当前浏览器未授予防清理豁免，建议定期导出备份文件');
      }
    } finally {
      setRequestingPersist(false);
    }
  }, [requestingPersist, showToast]);

  const handleExportBackup = useCallback(async () => {
    if (!includeSettings && !includeAssets) {
      showToast('请至少选择一项要备份的内容', true);
      return;
    }
    setExporting(true);
    try {
      const result = await createBackupFile({ includeSettings, includeAssets });
      const bridge = getPlatformBridge();

      if (isDesktop) {
        const filters =
          result.format === 'archive'
            ? [{ name: 'TGrid 备份包', extensions: ['tgrid-backup'] }]
            : [{ name: 'TGrid 配置文件', extensions: ['json'] }];
        const savedPath = await bridge.saveNativeFileDialog(result.fileName, filters, result.bytes, {
          title: '导出 TGrid 备份文件'
        });
        if (savedPath) {
          showToast(`已导出备份：${result.fileName}`);
        }
      } else {
        const blobBytes = new Uint8Array(result.bytes.byteLength);
        blobBytes.set(result.bytes);
        const blob = new Blob([blobBytes], { type: result.mimeType });
        const url = URL.createObjectURL(blob);
        try {
          const a = document.createElement('a');
          a.href = url;
          a.download = result.fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        showToast(`已导出备份：${result.fileName}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导出备份失败，请重试', true);
    } finally {
      setExporting(false);
    }
  }, [includeAssets, includeSettings, isDesktop, showToast]);

  const handleReadCandidateBytes = useCallback(async (bytes: Uint8Array, name: string) => {
    setRestoreError(null);
    setRestoreSuccess(null);
    try {
      const parsed = await inspectBackupBytes(bytes, name);
      setPendingBundle(parsed);
      setRestoreMode('merge');
    } catch (err) {
      setPendingBundle(null);
      setRestoreError(err instanceof Error ? err.message : '无法读取该备份文件');
    }
  }, []);

  const handlePickBackupFile = useCallback(async () => {
    setRestoreError(null);
    if (isDesktop) {
      try {
        const bridge = getPlatformBridge();
        const files = await bridge.openNativeFileDialog(
          [{ name: 'TGrid 备份文件', extensions: ['tgrid-backup', 'json', 'zip'] }],
          { title: '选择 TGrid 备份文件', multiple: false }
        );
        if (files && files.length > 0) {
          await handleReadCandidateBytes(files[0].bytes, files[0].name);
        }
        return;
      } catch {
        // Fallback to hidden file input
      }
    }
    fileInputRef.current?.click();
  }, [handleReadCandidateBytes, isDesktop]);

  const handleFileInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const buf = new Uint8Array(await file.arrayBuffer());
      await handleReadCandidateBytes(buf, file.name);
    },
    [handleReadCandidateBytes]
  );

  const handleConfirmRestore = useCallback(async () => {
    if (!pendingBundle) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const res = await applyBackupRestore(pendingBundle, restoreMode);
      (useEditorStore.getState() as { rehydrateFromStorage?: () => void }).rehydrateFromStorage?.();
      setPendingBundle(null);
      setRestoreSuccess(res);
      await refreshInventory();

      const parts: string[] = [];
      if (res.restoredAppSettings > 0 || res.restoredPluginSettings > 0) {
        parts.push('设置与词典');
      }
      if (res.restoredModels > 0) {
        parts.push(`${res.restoredModels} 个方言模型`);
      }
      if (res.restoredLocalPlugins > 0) {
        parts.push(`${res.restoredLocalPlugins} 个本地插件`);
      }
      showToast(parts.length > 0 ? `已恢复：${parts.join('、')}` : '恢复完成');
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : '恢复失败，请重试');
    } finally {
      setRestoring(false);
    }
  }, [pendingBundle, refreshInventory, restoreMode, showToast]);

  const assetsTotalBytes = (inventory?.modelBytes ?? 0) + (inventory?.localPluginBytes ?? 0);
  const assetsSummaryText = inventory
    ? inventory.modelCount > 0 || inventory.localPluginCount > 0
      ? `${inventory.modelCount} 个方言模型 · ${inventory.localPluginCount} 个本地插件（共 ${formatBytesReadable(assetsTotalBytes)}）`
      : '当前暂无自定义方言模型或本地插件'
    : '正在统计…';

  const isStorageDegraded =
    !isDesktop &&
    storageStatus !== null &&
    (!storageStatus.indexedDbAvailable || storageStatus.isFileProtocol);

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".tgrid-backup,.json,.zip"
        className="hidden-file-input"
        onChange={(e) => void handleFileInputChange(e)}
      />

      {/* Card 1: Local Data Overview & Storage Protection */}
      <section className="prefs-card" aria-label="本地数据概览">
        <div className="prefs-card-hd">
          <span className="prefs-card-title">当前已保存内容</span>
          <span className="prefs-card-meta">
            {isDesktop
              ? '桌面端本地保存'
              : storageStatus?.persisted
                ? '已开启防清理保护'
                : '浏览器本地保存'}
          </span>
        </div>

        <div className="prefs-backup-stats">
          <div className="prefs-backup-stat">
            <span className="prefs-backup-stat-num">
              {loadingInv && !inventory ? '…' : (inventory?.appSettingsCount ?? 0)}
            </span>
            <span className="prefs-backup-stat-label">偏好与快捷键项</span>
          </div>
          <div className="prefs-backup-stat">
            <span className="prefs-backup-stat-num">
              {loadingInv && !inventory ? '…' : (inventory?.customDictCount ?? 0)}
            </span>
            <span className="prefs-backup-stat-label">自定义词典词条</span>
          </div>
          <div className="prefs-backup-stat">
            <span className="prefs-backup-stat-num">
              {loadingInv && !inventory ? '…' : (inventory?.modelCount ?? 0)}
            </span>
            <span className="prefs-backup-stat-label">我的方言模型</span>
          </div>
          <div className="prefs-backup-stat">
            <span className="prefs-backup-stat-num">
              {loadingInv && !inventory ? '…' : (inventory?.localPluginCount ?? 0)}
            </span>
            <span className="prefs-backup-stat-label">已安装本地插件</span>
          </div>
        </div>

        {isStorageDegraded ? (
          <div className="prefs-backup-notice is-warn">
            当前以离线单文件或受限方式打开，关闭页面后部分数据可能不会保留，建议每次修改词典或优化方言模型后导出备份。
          </div>
        ) : !isDesktop && storageStatus && !storageStatus.persisted ? (
          <div className="prefs-corpus-cache-box">
            <div className="prefs-corpus-cache-info">
              <span className="prefs-corpus-cache-title">防止浏览器自动清理</span>
              <span className="prefs-corpus-cache-meta">
                浏览器磁盘紧张或清空缓存时可能会清除本地数据，建议开启防清理保护并定期导出备份。
              </span>
            </div>
            <div className="prefs-corpus-cache-actions">
              <button
                type="button"
                className="compact"
                disabled={requestingPersist}
                onClick={() => void handleRequestPersist()}
              >
                {requestingPersist ? '申请中…' : '开启防清理保护'}
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {/* Card 2: Export Backup */}
      <section className="prefs-card" aria-label="导出备份文件">
        <div className="prefs-card-hd">
          <span className="prefs-card-title">导出备份</span>
          <span className="prefs-card-meta">用于换电脑、清缓存前留存或跨端迁移</span>
        </div>

        <div className={`pvc-toggle-card ${includeSettings ? 'is-on' : ''}`}>
          <div className="pvc-toggle-foot">
            <ToggleSwitch
              label="界面、快捷键、浮动栏与插件设置（含自定义词典）"
              checked={includeSettings}
              onChange={setIncludeSettings}
            />
            <span className="pvc-toggle-sub">
              包含显示缩放、快捷键重绑、浮动工具栏排版、常用音标以及各插件配置与多音字自定义词典。
            </span>
          </div>
        </div>

        <div className={`pvc-toggle-card ${includeAssets ? 'is-on' : ''}`}>
          <div className="pvc-toggle-foot">
            <ToggleSwitch
              label="我的方言模型与本地插件"
              checked={includeAssets}
              onChange={setIncludeAssets}
            />
            <span className="pvc-toggle-sub">{assetsSummaryText}</span>
          </div>
        </div>

        <div className="prefs-backup-footer">
          <span className="prefs-backup-note">
            注：词表中的未保存草稿不包含在此备份中，可在词表栏单独导出。
          </span>
          <button
            type="button"
            className="prefs-backup-primary-btn"
            disabled={exporting || (!includeSettings && !includeAssets)}
            onClick={() => void handleExportBackup()}
          >
            <UiIcon name="export" size={13} />
            <span>{exporting ? '正在打包…' : '导出备份文件'}</span>
          </button>
        </div>
      </section>

      {/* Card 3: Restore from Backup */}
      <section className="prefs-card" aria-label="从备份恢复">
        <div className="prefs-card-hd">
          <span className="prefs-card-title">从备份恢复</span>
          <span className="prefs-card-meta">支持网页端与桌面端互通</span>
        </div>

        <div className="prefs-corpus-cache-box">
          <div className="prefs-corpus-cache-info">
            <span className="prefs-corpus-cache-title">导入此前导出的备份文件</span>
            <span className="prefs-corpus-cache-meta">
              选择文件后会先展示包含内容清单，确认后再写入，不会直接覆盖当前设置。
            </span>
          </div>
          <div className="prefs-corpus-cache-actions">
            <button
              type="button"
              className="compact"
              disabled={restoring}
              onClick={() => void handlePickBackupFile()}
            >
              <UiIcon name="folder" size={12} />
              <span>选择备份文件…</span>
            </button>
          </div>
        </div>

        {restoreError && <div className="prefs-backup-notice is-error">{restoreError}</div>}

        {pendingBundle && (
          <div className="prefs-backup-preview">
            <div className="prefs-backup-preview-hd">
              <span className="prefs-backup-preview-name" title={pendingBundle.fileName}>
                已读取：{pendingBundle.fileName}
              </span>
              <span className="prefs-backup-preview-time">
                备份于 {formatBackupTime(pendingBundle.createdAt)}
              </span>
            </div>

            <ul className="prefs-backup-preview-list">
              {pendingBundle.includesSettings && (
                <li>
                  界面、快捷键与插件设置（{pendingBundle.appSettingsCount} 项偏好
                  {pendingBundle.customDictCount > 0
                    ? `，含 ${pendingBundle.customDictCount} 条自定义词典`
                    : ''}
                  ）
                </li>
              )}
              {pendingBundle.modelCount > 0 && (
                <li>
                  方言模型：{pendingBundle.modelCount} 个（
                  {formatBytesReadable(pendingBundle.modelBytes)}）
                </li>
              )}
              {pendingBundle.localPluginCount > 0 && (
                <li>本地插件：{pendingBundle.localPluginCount} 个（恢复后需在插件中心重新确认启用）</li>
              )}
              {!pendingBundle.includesSettings &&
                pendingBundle.modelCount === 0 &&
                pendingBundle.localPluginCount === 0 && <li>该备份文件中没有可恢复的内容</li>}
            </ul>

            <div className="prefs-backup-mode-row">
              <span className="prefs-backup-mode-label">恢复方式</span>
              <div className="prefs-backup-seg" role="radiogroup" aria-label="恢复方式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={restoreMode === 'merge'}
                  className={restoreMode === 'merge' ? 'is-active' : ''}
                  onClick={() => setRestoreMode('merge')}
                >
                  合并保留现有（推荐）
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={restoreMode === 'overwrite'}
                  className={restoreMode === 'overwrite' ? 'is-active' : ''}
                  onClick={() => setRestoreMode('overwrite')}
                >
                  完全覆盖
                </button>
              </div>
            </div>

            {restoreMode === 'overwrite' && (
              <div className="prefs-backup-notice is-warn">
                完全覆盖会清空当前浏览器中未包含在备份里的方言模型、自定义词典与本地插件。
              </div>
            )}

            <div className="prefs-backup-preview-actions">
              <button
                type="button"
                className="compact"
                disabled={restoring}
                onClick={() => setPendingBundle(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="prefs-backup-primary-btn"
                disabled={restoring}
                onClick={() => void handleConfirmRestore()}
              >
                {restoring ? '正在恢复…' : '确认恢复'}
              </button>
            </div>
          </div>
        )}

        {restoreSuccess && (
          <div className="prefs-backup-notice is-ok">
            <div className="prefs-backup-ok-text">
              恢复成功！
              {restoreSuccess.restoredModels > 0
                ? ` 已导入 ${restoreSuccess.restoredModels} 个方言模型。`
                : ''}
              {restoreSuccess.restoredLocalPlugins > 0
                ? ` 已导入 ${restoreSuccess.restoredLocalPlugins} 个本地插件（请前往右侧插件中心确认启用）。`
                : ''}
              {restoreSuccess.needsReloadHint
                ? ' 界面、快捷键与插件设置将在刷新页面后全部生效。'
                : ''}
            </div>
            {restoreSuccess.needsReloadHint && (
              <button
                type="button"
                className="compact"
                onClick={() => window.location.reload()}
              >
                立即刷新页面
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
};
