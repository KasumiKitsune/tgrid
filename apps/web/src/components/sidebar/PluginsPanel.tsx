import React, { Component, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPlatformBridge } from '../../bridge/PlatformBridge';
import {
  MAX_PINNED_PLUGINS,
  PLUGIN_PERMISSION_LABELS,
  getPluginSetting,
  isArchiveOrSingleFilePath,
  pluginHost,
  setPluginSetting,
  usePluginStore,
  type Disposable,
  type PluginContext,
  type PluginJob,
  type PluginManifest,
  type PluginPermission,
  type PluginRuntimeEntry,
  type PluginSettingField
} from '../../plugins';
import { useEditorStore } from '../../store/useEditorStore';
import { CustomSelect } from '../CustomSelect';
import { SubmenuChevronIcon, UiIcon } from '../Icons';
import { ToggleSwitch } from '../ToggleSwitch';
import { PluginIcon } from './PluginIcon';
import '../../styles/pluginsPanel.css';

export interface PluginsPanelProps {
  openedFromHub: boolean;
  foldedPinCount: number;
  onOpenPlugin: (pluginId: string, fromHub: boolean) => void;
  onBackToHub: () => void;
}

export function getPluginBadgeChar(manifest: PluginManifest): string {
  if (manifest.badgeChar && manifest.badgeChar.trim()) {
    return manifest.badgeChar.trim().slice(0, 2);
  }
  const src = (manifest.shortTitle || manifest.name || '?').trim();
  return src.slice(0, 1) || '?';
}

function getPermissionInfo(perm: PluginPermission): {
  label: string;
  description: string;
  sensitive?: boolean;
} {
  return (
    PLUGIN_PERMISSION_LABELS[perm] ?? {
      label: perm,
      description: perm
    }
  );
}

function resolvePluginDisplayPath(entry: PluginRuntimeEntry): string {
  if (entry.source === 'builtin') {
    return `builtin://${entry.id}`;
  }
  if (entry.originPath && !isArchiveOrSingleFilePath(entry.originPath)) {
    return entry.originPath;
  }
  if (entry.installPath) {
    return entry.installPath;
  }
  return `浏览器本地存储 (IndexedDB · ${entry.id})`;
}

// ============================================================================
// Error Boundary for Active Plugin Workspace
// ============================================================================

interface PluginErrorBoundaryProps {
  pluginId: string;
  pluginName: string;
  resetKey: number;
  onRetry: () => void;
  onDisable: () => void;
  onBackToHub: () => void;
  children: React.ReactNode;
}

interface PluginErrorBoundaryState {
  error: Error | null;
}

class PluginErrorBoundary extends Component<PluginErrorBoundaryProps, PluginErrorBoundaryState> {
  state: PluginErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): PluginErrorBoundaryState {
    return { error };
  }

  componentDidUpdate(prevProps: PluginErrorBoundaryProps) {
    if (
      prevProps.pluginId !== this.props.pluginId ||
      prevProps.resetKey !== this.props.resetKey
    ) {
      if (this.state.error) {
        this.setState({ error: null });
      }
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="plugin-error-box" role="alert">
          <div className="plugin-error-title">
            <UiIcon name="warning" size={14} />
            <span>插件「{this.props.pluginName}」运行异常</span>
          </div>
          <div className="plugin-error-msg">
            {this.state.error.message || String(this.state.error)}
          </div>
          <div className="plugin-error-actions">
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                this.props.onRetry();
              }}
            >
              重试
            </button>
            <button type="button" className="is-danger" onClick={this.props.onDisable}>
              停用此插件
            </button>
            <button type="button" onClick={this.props.onBackToHub}>
              返回列表
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// ============================================================================
// Schema-Driven Settings Form
// ============================================================================

function clampSettingNumber(n: number, min?: number, max?: number): number {
  let out = n;
  if (typeof min === 'number' && Number.isFinite(min)) {
    out = Math.max(min, out);
  }
  if (typeof max === 'number' && Number.isFinite(max)) {
    out = Math.min(max, out);
  }
  return out;
}

interface PluginNumberSettingInputProps {
  value: number;
  min?: number;
  max?: number;
  placeholder?: string;
  onCommit: (next: number) => void;
}

const PluginNumberSettingInput: React.FC<PluginNumberSettingInputProps> = ({
  value,
  min,
  max,
  placeholder,
  onCommit
}) => {
  const [draft, setDraft] = useState<string>(() => (Number.isFinite(value) ? String(value) : ''));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(Number.isFinite(value) ? String(value) : '');
    }
  }, [value]);

  const commitDraft = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) {
        setDraft(Number.isFinite(value) ? String(value) : '');
        return;
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        setDraft(Number.isFinite(value) ? String(value) : '');
        return;
      }
      const clamped = clampSettingNumber(parsed, min, max);
      setDraft(String(clamped));
      if (clamped !== value) {
        onCommit(clamped);
      }
    },
    [max, min, onCommit, value]
  );

  return (
    <input
      type="text"
      inputMode="decimal"
      className="plugin-setting-input"
      value={draft}
      placeholder={placeholder}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={() => {
        focusedRef.current = false;
        commitDraft(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
      onChange={(e) => {
        const nextText = e.target.value;
        // Allow intermediate empty, sign, or decimal typing without jumping to 0
        if (!/^-?\d*\.?\d*$/.test(nextText.trim())) {
          return;
        }
        setDraft(nextText);
        const trimmed = nextText.trim();
        if (
          trimmed === '' ||
          trimmed === '-' ||
          trimmed === '.' ||
          trimmed === '-.' ||
          trimmed.endsWith('.')
        ) {
          return;
        }
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) return;
        const clamped = clampSettingNumber(parsed, min, max);
        // Only live-commit while typing if already inside [min, max] so multi-digit input isn't clobbered
        if (clamped === parsed) {
          onCommit(clamped);
        }
      }}
    />
  );
};

interface PluginSettingsFormProps {
  pluginId: string;
  schema: PluginSettingField[];
}

const PluginSettingsForm: React.FC<PluginSettingsFormProps> = ({ pluginId, schema }) => {
  const [values, setValues] = useState<Record<string, boolean | string | number>>(() => {
    const init: Record<string, boolean | string | number> = {};
    for (const field of schema) {
      init[field.key] = getPluginSetting(pluginId, field.key, field.defaultValue);
    }
    return init;
  });

  useEffect(() => {
    const syncFromStorage = () => {
      const next: Record<string, boolean | string | number> = {};
      for (const field of schema) {
        next[field.key] = getPluginSetting(pluginId, field.key, field.defaultValue);
      }
      setValues(next);
    };
    syncFromStorage();
    const onSettingChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pluginId?: string }>).detail;
      if (!detail || !detail.pluginId || detail.pluginId === pluginId) {
        syncFromStorage();
      }
    };
    window.addEventListener('tgrid-plugin-setting-changed', onSettingChange);
    return () => {
      window.removeEventListener('tgrid-plugin-setting-changed', onSettingChange);
    };
  }, [pluginId, schema]);

  const updateField = useCallback(
    (key: string, value: boolean | string | number) => {
      setPluginSetting(pluginId, key, value);
      setValues((prev) => ({ ...prev, [key]: value }));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('tgrid-plugin-setting-changed', {
            detail: { pluginId, key, value }
          })
        );
      }
    },
    [pluginId]
  );

  if (schema.length === 0) return null;

  return (
    <div className="plugin-settings-form">
      {schema.map((field) => {
        const curVal = values[field.key] ?? field.defaultValue;
        if (field.type === 'boolean') {
          return (
            <div key={field.key} className="plugin-setting-item">
              <ToggleSwitch
                label={field.label}
                checked={Boolean(curVal)}
                onChange={(checked) => updateField(field.key, checked)}
              />
              {field.description && <div className="plugin-setting-desc">{field.description}</div>}
            </div>
          );
        }

        if (field.type === 'select') {
          const opts = (field.options ?? []).map((o) => ({ value: o.value, label: o.label }));
          return (
            <div key={field.key} className="plugin-setting-item">
              <div className="plugin-setting-row">
                <span className="plugin-setting-label">{field.label}</span>
                <CustomSelect
                  size="compact"
                  ariaLabel={field.label}
                  value={String(curVal)}
                  options={opts}
                  onChange={(v) => updateField(field.key, v)}
                />
              </div>
              {field.description && <div className="plugin-setting-desc">{field.description}</div>}
            </div>
          );
        }

        if (field.type === 'textarea') {
          return (
            <div key={field.key} className="plugin-setting-item">
              <span className="plugin-setting-label">{field.label}</span>
              <textarea
                className="plugin-setting-textarea"
                value={String(curVal)}
                placeholder={field.placeholder}
                rows={3}
                onChange={(e) => updateField(field.key, e.target.value)}
              />
              {field.description && <div className="plugin-setting-desc">{field.description}</div>}
            </div>
          );
        }

        if (field.type === 'number') {
          const numericVal =
            typeof curVal === 'number' && Number.isFinite(curVal)
              ? curVal
              : typeof field.defaultValue === 'number' && Number.isFinite(field.defaultValue)
                ? field.defaultValue
                : 0;
          return (
            <div key={field.key} className="plugin-setting-item">
              <div className="plugin-setting-row">
                <span className="plugin-setting-label">{field.label}</span>
                <PluginNumberSettingInput
                  value={numericVal}
                  min={field.min}
                  max={field.max}
                  placeholder={field.placeholder}
                  onCommit={(n) => updateField(field.key, n)}
                />
              </div>
              {field.description && <div className="plugin-setting-desc">{field.description}</div>}
            </div>
          );
        }

        return (
          <div key={field.key} className="plugin-setting-item">
            <div className="plugin-setting-row">
              <span className="plugin-setting-label">{field.label}</span>
              <input
                type="text"
                className="plugin-setting-input"
                value={String(curVal)}
                placeholder={field.placeholder}
                onChange={(e) => updateField(field.key, e.target.value)}
              />
            </div>
            {field.description && <div className="plugin-setting-desc">{field.description}</div>}
          </div>
        );
      })}
    </div>
  );
};

// ============================================================================
// Local ESM Imperative DOM Mount Host
// ============================================================================

interface LocalPluginMountHostProps {
  pluginId: string;
  entry: PluginRuntimeEntry;
  ctx: PluginContext;
  mode: 'panel' | 'settings';
  resetKey: number;
  onRetry: () => void;
  onDisable: () => void;
  onBackToHub: () => void;
}

const LocalPluginMountHost: React.FC<LocalPluginMountHostProps> = ({
  pluginId,
  entry,
  ctx,
  mode,
  resetKey,
  onRetry,
  onDisable,
  onBackToHub
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [mountError, setMountError] = useState<string | null>(null);
  const [hasMountHook, setHasMountHook] = useState(true);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setMountError(null);

    const instance = pluginHost.getPluginInstance(pluginId);
    const hook = mode === 'settings' ? instance?.mountSettings : instance?.mount;
    if (typeof hook !== 'function') {
      setHasMountHook(false);
      el.innerHTML = '';
      return;
    }

    setHasMountHook(true);
    let cleanup: Disposable | (() => void) | void;
    try {
      cleanup = hook.call(instance, el, ctx);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : String(err));
      el.innerHTML = '';
    }

    return () => {
      try {
        if (typeof cleanup === 'function') {
          cleanup();
        } else if (cleanup && typeof cleanup.dispose === 'function') {
          cleanup.dispose();
        }
      } catch {
        // Ignore plugin disposal errors
      }
      if (containerRef.current) {
        containerRef.current.innerHTML = '';
      }
    };
  }, [pluginId, ctx, mode, resetKey, entry.activated]);

  if (entry.loadError && !entry.activated) {
    return (
      <div className="plugin-error-box" role="alert">
        <div className="plugin-error-title">
          <UiIcon name="warning" size={14} />
          <span>插件「{entry.manifest.name}」加载失败</span>
        </div>
        <div className="plugin-error-msg">{entry.loadError}</div>
        <div className="plugin-error-actions">
          <button type="button" onClick={onRetry}>
            重试
          </button>
          <button type="button" className="is-danger" onClick={onDisable}>
            停用此插件
          </button>
          <button type="button" onClick={onBackToHub}>
            返回列表
          </button>
        </div>
      </div>
    );
  }

  if (mountError) {
    return (
      <div className="plugin-error-box" role="alert">
        <div className="plugin-error-title">
          <UiIcon name="warning" size={14} />
          <span>插件界面挂载失败</span>
        </div>
        <div className="plugin-error-msg">{mountError}</div>
        <div className="plugin-error-actions">
          <button type="button" onClick={onRetry}>
            重试
          </button>
          <button type="button" className="is-danger" onClick={onDisable}>
            停用此插件
          </button>
          <button type="button" onClick={onBackToHub}>
            返回列表
          </button>
        </div>
      </div>
    );
  }

  if (!hasMountHook && mode === 'panel') {
    return (
      <div className="plugin-settings-scroll">
        <div className="plugin-settings-card">
          <div className="plugin-settings-card-head">
            <span className="plugin-settings-card-title">{entry.manifest.name}</span>
            <span className="sidebar-head-badge">v{entry.manifest.version}</span>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
            {entry.manifest.description || '该本地插件已启用，未提供自定义侧边栏界面。'}
          </div>
          <div className="hub-meta-line">
            <span>{resolvePluginDisplayPath(entry)}</span>
          </div>
        </div>
      </div>
    );
  }

  return <div ref={containerRef} className="plugin-esm-mount" />;
};

// ============================================================================
// Main PluginsPanel Component (Hub Mode + Active Plugin Workspace Mode)
// ============================================================================

export const PluginsPanel: React.FC<PluginsPanelProps> = ({
  openedFromHub,
  foldedPinCount,
  onOpenPlugin,
  onBackToHub
}) => {
  const capabilities = usePluginStore((s) => s.capabilities);
  const plugins = usePluginStore((s) => s.plugins);
  const pluginOrder = usePluginStore((s) => s.pluginOrder);
  const pinnedIds = usePluginStore((s) => s.pinnedIds);
  const activePluginId = usePluginStore((s) => s.activePluginId);
  const inPlaceSettingsPluginId = usePluginStore((s) => s.inPlaceSettingsPluginId);
  const jobs = usePluginStore((s) => s.jobs);

  const togglePluginEnabled = usePluginStore((s) => s.togglePluginEnabled);
  const enablePlugin = usePluginStore((s) => s.enablePlugin);
  const disablePlugin = usePluginStore((s) => s.disablePlugin);
  const togglePinPlugin = usePluginStore((s) => s.togglePinPlugin);
  const reorderPinned = usePluginStore((s) => s.reorderPinned);
  const setPluginRibbonTabVisible = usePluginStore((s) => s.setPluginRibbonTabVisible);
  const setInPlaceSettingsPluginId = usePluginStore((s) => s.setInPlaceSettingsPluginId);
  const importLocalPluginFromFiles = usePluginStore((s) => s.importLocalPluginFromFiles);
  const importLocalPluginNativeFile = usePluginStore((s) => s.importLocalPluginNativeFile);
  const importLocalPluginNativeFolder = usePluginStore((s) => s.importLocalPluginNativeFolder);
  const trustAndEnableLocalPlugin = usePluginStore((s) => s.trustAndEnableLocalPlugin);
  const reloadLocalPlugin = usePluginStore((s) => s.reloadLocalPlugin);
  const uninstallLocalPlugin = usePluginStore((s) => s.uninstallLocalPlugin);

  const editorMode = useEditorStore((s) => s.mode);
  const setEditorMode = useEditorStore((s) => s.setMode);
  const showToast = useEditorStore((s) => s.showToast);

  // Hub local UI state
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'enabled'>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmTrustId, setConfirmTrustId] = useState<string | null>(null);
  const [reorderMode, setReorderMode] = useState(false);
  const [inlineNotice, setInlineNotice] = useState<{ text: string; isError?: boolean } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [reloadingAll, setReloadingAll] = useState(false);
  const [workspaceResetKey, setWorkspaceResetKey] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (!confirmTrustId || activePluginId !== null) return;
    const raf = window.requestAnimationFrame(() => {
      const el = rowRefs.current.get(confirmTrustId);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [confirmTrustId, activePluginId]);

  const showInlineNotice = useCallback((text: string, isError = false) => {
    setInlineNotice({ text, isError });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setInlineNotice(null);
      noticeTimerRef.current = null;
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Map active running jobs by pluginId
  const runningJobByPlugin = useMemo(() => {
    const map = new Map<string, PluginJob>();
    for (const j of jobs) {
      if (j.status === 'running' && !map.has(j.pluginId)) {
        map.set(j.pluginId, j);
      }
    }
    return map;
  }, [jobs]);

  const handlePinToggle = useCallback(
    (pluginId: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const entry = usePluginStore.getState().plugins[pluginId];
      if (!entry) return;
      const wasPinned = entry.pinned;
      const res = togglePinPlugin(pluginId);
      if (!res.ok) {
        if (res.reason === 'max-pinned') {
          const msg = `工具栏最多固定 ${MAX_PINNED_PLUGINS} 个插件，请先取消一个`;
          showInlineNotice(msg);
          showToast(msg);
        }
        return;
      }
      if (wasPinned) {
        showToast(`已取消固定「${entry.manifest.shortTitle || entry.manifest.name}」`);
      } else {
        const slotIdx = usePluginStore.getState().pinnedIds.indexOf(pluginId);
        const shortcutHint = slotIdx >= 0 ? ` (Alt+${7 + slotIdx})` : '';
        showToast(`已固定「${entry.manifest.shortTitle || entry.manifest.name}」至右侧工具栏${shortcutHint}`);
      }
    },
    [showInlineNotice, showToast, togglePinPlugin]
  );

  const handleRibbonTabToggle = useCallback(
    (entry: PluginRuntimeEntry, checked: boolean) => {
      if (!entry.hasRibbonTab) return;
      setPluginRibbonTabVisible(entry.id, checked);
      const label =
        entry.manifest.contributes?.ribbonTab?.label ||
        entry.manifest.shortTitle ||
        entry.manifest.name;
      showToast(checked ? `已在顶部工具栏显示「${label}」页签` : `已隐藏「${label}」顶部页签`);
    },
    [setPluginRibbonTabVisible, showToast]
  );

  const handleImportResult = useCallback(
    (res: { ok: boolean; pluginId?: string; cancelled?: boolean; error?: string }) => {
      if (res.cancelled) return;
      if (!res.ok) {
        const msg = res.error || '导入本地插件失败';
        showInlineNotice(msg, true);
        showToast(msg, true);
        return;
      }
      if (res.pluginId) {
        setSearch('');
        setFilter('all');
        const entry = usePluginStore.getState().plugins[res.pluginId];
        if (entry && entry.trustState === 'pending-trust') {
          setConfirmTrustId(res.pluginId);
          setExpandedId(null);
          showToast(`已导入「${entry.manifest.name}」，请确认权限后启用`);
        } else if (entry) {
          showToast(`已更新本地插件「${entry.manifest.name}」`);
        }
      }
    },
    [showInlineNotice, showToast]
  );

  const handleImportClick = useCallback(async () => {
    if (capabilities.hasNativeFs) {
      const res = await importLocalPluginNativeFile();
      handleImportResult(res);
      return;
    }
    fileInputRef.current?.click();
  }, [capabilities.hasNativeFs, handleImportResult, importLocalPluginNativeFile]);

  const handleImportFolderClick = useCallback(async () => {
    if (!capabilities.hasNativeFs) return;
    const res = await importLocalPluginNativeFolder();
    handleImportResult(res);
  }, [capabilities.hasNativeFs, handleImportResult, importLocalPluginNativeFolder]);

  const handleFileInputChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      const list = Array.from(files);
      e.target.value = '';
      const res = await importLocalPluginFromFiles(list);
      handleImportResult(res);
    },
    [handleImportResult, importLocalPluginFromFiles]
  );

  const handleReloadAllLocal = useCallback(async () => {
    if (reloadingAll) return;
    const localEntries = pluginOrder
      .map((id) => plugins[id])
      .filter((p): p is PluginRuntimeEntry => Boolean(p && p.source === 'local'));
    if (localEntries.length === 0) {
      showToast('当前无已安装的本地插件');
      return;
    }
    setReloadingAll(true);
    let okCount = 0;
    let pendingCount = 0;
    let errCount = 0;
    try {
      for (const item of localEntries) {
        const r = await reloadLocalPlugin(item.id);
        if (r.ok) {
          okCount++;
          if (r.trustState === 'pending-trust') {
            pendingCount++;
            setConfirmTrustId(item.id);
          }
        } else {
          errCount++;
        }
      }
      if (errCount > 0) {
        showToast(`本地插件重载完成：${okCount} 成功，${errCount} 失败`, true);
      } else if (pendingCount > 0) {
        showToast(`已重载 ${okCount} 个本地插件（${pendingCount} 个权限变更待确认）`);
      } else {
        showToast(`已热重载 ${okCount} 个本地插件`);
      }
    } finally {
      setReloadingAll(false);
    }
  }, [pluginOrder, plugins, reloadLocalPlugin, reloadingAll, showToast]);

  const handleReloadSingle = useCallback(
    async (entry: PluginRuntimeEntry) => {
      const res = await reloadLocalPlugin(entry.id);
      if (!res.ok) {
        const msg = res.error || `重载「${entry.manifest.name}」失败`;
        showInlineNotice(msg, true);
        showToast(msg, true);
        return;
      }
      if (res.trustState === 'pending-trust') {
        setConfirmTrustId(entry.id);
        setExpandedId(null);
        showToast(`「${entry.manifest.name}」申请了新权限，请重新确认`);
      } else {
        setWorkspaceResetKey((k) => k + 1);
        showToast(`已热重载「${entry.manifest.name}」`);
      }
    },
    [reloadLocalPlugin, showInlineNotice, showToast]
  );

  const handleUninstallSingle = useCallback(
    async (entry: PluginRuntimeEntry) => {
      await uninstallLocalPlugin(entry.id);
      if (expandedId === entry.id) setExpandedId(null);
      if (confirmTrustId === entry.id) setConfirmTrustId(null);
      showToast(`已移除本地插件「${entry.manifest.name}」`);
    },
    [confirmTrustId, expandedId, showToast, uninstallLocalPlugin]
  );

  const handleRevealLocation = useCallback(
    async (entry: PluginRuntimeEntry) => {
      const bridge = getPlatformBridge();
      const linkedDir =
        entry.originPath && !isArchiveOrSingleFilePath(entry.originPath) ? entry.originPath : null;
      if (linkedDir) {
        try {
          const ok = await bridge.revealInExplorer(linkedDir);
          if (ok) return;
        } catch {
          // Linked dev folder may have been moved/deleted; fall back to managed install dir
        }
      }
      if (typeof bridge.revealManagedPluginDir === 'function') {
        try {
          const ok = await bridge.revealManagedPluginDir(entry.id);
          if (ok) return;
        } catch {
          // Fall through to toast
        }
      }
      showToast('无法打开插件所在路径', true);
    },
    [showToast]
  );

  // ============================================================================
  // Mode 2: Active Plugin Workspace Mode (activePluginId !== null)
  // ============================================================================
  const activeEntry = activePluginId ? plugins[activePluginId] : undefined;

  if (activePluginId && activeEntry && activeEntry.enabled) {
    const isSettingsView = inPlaceSettingsPluginId === activePluginId;
    const ctx = pluginHost.getPluginContext(activePluginId);
    const PanelComp = pluginHost.getPanelComponent(activePluginId);
    const localInstance = pluginHost.getPluginInstance(activePluginId);
    const showBackStrip = openedFromHub || !activeEntry.pinned;
    const needsWriteAccess = activeEntry.manifest.permissions.includes('document:write');
    const showReadonlyBanner = !isSettingsView && editorMode === 'read' && needsWriteAccess;

    return (
      <div className="plugins-panel">
        {showBackStrip && (
          <div className="plugin-back-strip">
            <button type="button" className="plugin-back-btn" onClick={onBackToHub}>
              <UiIcon name="arrow-left" size={12} />
              <span>全部插件</span>
            </button>
            <span className="plugin-back-hint">
              {activeEntry.pinned
                ? foldedPinCount > 0
                  ? '已固定（工具栏部分折叠）'
                  : '已固定在工具栏'
                : '未固定 · 点击右上固定'}
            </span>
          </div>
        )}

        {isSettingsView ? (
          <>
            <div className="plugin-settings-scroll">
              <div className="plugin-settings-card">
                <div className="plugin-settings-card-head">
                  <span className="plugin-settings-card-title">插件信息与来源</span>
                  <span className="sidebar-head-badge">v{activeEntry.manifest.version}</span>
                </div>
                <div className="hub-meta-line">
                  <span>类型：{activeEntry.source === 'builtin' ? '内置插件' : '本地插件'}</span>
                  <span>ID：{activeEntry.id}</span>
                  {activeEntry.manifest.author && <span>作者：{activeEntry.manifest.author}</span>}
                  <span>
                    位置：
                    {resolvePluginDisplayPath(activeEntry)}
                  </span>
                </div>
                <div className="hub-perm-list">
                  {activeEntry.manifest.permissions.length > 0 ? (
                    activeEntry.manifest.permissions.map((perm) => {
                      const info = getPermissionInfo(perm);
                      return (
                        <span
                          key={perm}
                          className={`hub-perm-chip${info.sensitive ? ' is-elevated' : ''}`}
                          title={info.description}
                        >
                          {info.sensitive && <UiIcon name="warning" size={11} />}
                          {info.label}
                        </span>
                      );
                    })
                  ) : (
                    <span className="hub-perm-chip">无特殊权限</span>
                  )}
                </div>
              </div>

              <div className="plugin-settings-card">
                <div className="plugin-settings-card-head">
                  <span className="plugin-settings-card-title">工具栏与参数</span>
                </div>
                <ToggleSwitch
                  label="固定在右侧 38px 工具栏"
                  checked={activeEntry.pinned}
                  onChange={() => handlePinToggle(activeEntry.id)}
                />
                {activeEntry.hasRibbonTab && (
                  <ToggleSwitch
                    label="在顶部工具栏显示专属页签"
                    checked={activeEntry.ribbonVisible}
                    onChange={(checked) => handleRibbonTabToggle(activeEntry, checked)}
                  />
                )}
                {activeEntry.manifest.settingsSchema &&
                  activeEntry.manifest.settingsSchema.length > 0 && (
                    <PluginSettingsForm
                      pluginId={activeEntry.id}
                      schema={activeEntry.manifest.settingsSchema}
                    />
                  )}
              </div>

              {ctx && typeof localInstance?.mountSettings === 'function' && (
                <div className="plugin-settings-card">
                  <div className="plugin-settings-card-head">
                    <span className="plugin-settings-card-title">插件自定义设置</span>
                  </div>
                  <LocalPluginMountHost
                    pluginId={activeEntry.id}
                    entry={activeEntry}
                    ctx={ctx}
                    mode="settings"
                    resetKey={workspaceResetKey}
                    onRetry={() => setWorkspaceResetKey((k) => k + 1)}
                    onDisable={() => void disablePlugin(activeEntry.id)}
                    onBackToHub={onBackToHub}
                  />
                </div>
              )}

              <div className="plugin-settings-actions-row">
                {activeEntry.source === 'local' && (
                  <button type="button" onClick={() => void handleReloadSingle(activeEntry)}>
                    热重载
                  </button>
                )}
                {activeEntry.source === 'local' && (
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => void handleUninstallSingle(activeEntry)}
                  >
                    移除
                  </button>
                )}
                <button type="button" onClick={onBackToHub}>
                  前往插件中心
                </button>
              </div>
            </div>

            <div className="plugin-settings-footer">
              <button
                type="button"
                className="plugin-primary-btn"
                onClick={() => setInPlaceSettingsPluginId(null)}
              >
                返回插件功能面板
              </button>
            </div>
          </>
        ) : (
          <>
            {showReadonlyBanner && (
              <div className="sb-readonly-banner" role="status">
                <span className="sb-readonly-text">只读模式：不可写入标注层级</span>
                <button
                  type="button"
                  className="compact sb-readonly-btn"
                  onClick={() => setEditorMode('edit')}
                >
                  切换至编辑
                </button>
              </div>
            )}

            {!activeEntry.platformSupported && (
              <div className="hub-perm-confirm" style={{ margin: '8px 8px 0' }} role="status">
                <div className="hub-perm-confirm-title">当前运行环境受限</div>
                <div>该插件仅支持在受支持的平台环境运行（当前：{capabilities.platform}）。</div>
              </div>
            )}

            <div className="plugin-workspace-host">
              {activeEntry.loadError && !activeEntry.activated ? (
                <div className="plugin-error-box" role="alert">
                  <div className="plugin-error-title">
                    <UiIcon name="warning" size={14} />
                    <span>插件「{activeEntry.manifest.name}」加载失败</span>
                  </div>
                  <div className="plugin-error-msg">{activeEntry.loadError}</div>
                  <div className="plugin-error-actions">
                    <button
                      type="button"
                      onClick={() => {
                        if (activeEntry.source === 'local') {
                          void handleReloadSingle(activeEntry);
                        } else {
                          void enablePlugin(activeEntry.id).then(() =>
                            setWorkspaceResetKey((k) => k + 1)
                          );
                        }
                      }}
                    >
                      重试
                    </button>
                    <button
                      type="button"
                      className="is-danger"
                      onClick={() => void disablePlugin(activeEntry.id)}
                    >
                      停用此插件
                    </button>
                    <button type="button" onClick={onBackToHub}>
                      返回列表
                    </button>
                  </div>
                </div>
              ) : ctx ? (
                <PluginErrorBoundary
                  pluginId={activeEntry.id}
                  pluginName={activeEntry.manifest.name}
                  resetKey={workspaceResetKey}
                  onRetry={() => {
                    if (activeEntry.source === 'local') {
                      void handleReloadSingle(activeEntry);
                    } else {
                      setWorkspaceResetKey((k) => k + 1);
                    }
                  }}
                  onDisable={() => void disablePlugin(activeEntry.id)}
                  onBackToHub={onBackToHub}
                >
                  {PanelComp ? (
                    <PanelComp
                      ctx={ctx}
                      manifest={activeEntry.manifest}
                      viewMode="panel"
                      onCloseSettings={() => setInPlaceSettingsPluginId(null)}
                    />
                  ) : (
                    <LocalPluginMountHost
                      pluginId={activeEntry.id}
                      entry={activeEntry}
                      ctx={ctx}
                      mode="panel"
                      resetKey={workspaceResetKey}
                      onRetry={() => {
                        if (activeEntry.source === 'local') {
                          void handleReloadSingle(activeEntry);
                        } else {
                          setWorkspaceResetKey((k) => k + 1);
                        }
                      }}
                      onDisable={() => void disablePlugin(activeEntry.id)}
                      onBackToHub={onBackToHub}
                    />
                  )}
                </PluginErrorBoundary>
              ) : (
                <div className="hub-empty">
                  <div className="hub-empty-title">插件上下文尚未就绪</div>
                  <button type="button" className="compact" onClick={onBackToHub}>
                    返回插件列表
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  }

  // ============================================================================
  // Mode 1: Plugin Hub Mode (activePluginId === null)
  // ============================================================================
  const allEntries = pluginOrder
    .map((id) => plugins[id])
    .filter((entry): entry is PluginRuntimeEntry => Boolean(entry));

  const query = search.trim().toLowerCase();
  const isSearching = query.length > 0;
  const effectiveReorderMode = reorderMode && !isSearching;
  const filtered = allEntries.filter((entry) => {
    if (filter === 'enabled' && !entry.enabled) return false;
    if (!query) return true;
    const m = entry.manifest;
    return (
      m.name.toLowerCase().includes(query) ||
      m.shortTitle.toLowerCase().includes(query) ||
      m.description.toLowerCase().includes(query) ||
      m.id.toLowerCase().includes(query)
    );
  });

  const pinnedList = pinnedIds
    .map((id) => filtered.find((e) => e.id === id))
    .filter((e): e is PluginRuntimeEntry => Boolean(e));
  const enabledUnpinned = filtered.filter((e) => e.enabled && !e.pinned);
  const disabledList = filtered.filter((e) => !e.enabled);

  const renderPluginRow = (
    entry: PluginRuntimeEntry,
    isPinnedGroup: boolean,
    idxInPinned: number
  ) => {
    const m = entry.manifest;
    const isExpanded = expandedId === entry.id;
    const isConfirming =
      entry.trustState === 'pending-trust' && confirmTrustId === entry.id;
    const activeJob = runningJobByPlugin.get(entry.id);

    let subText = m.description || m.id;
    let subCls = '';
    let showRunningDot = false;
    if (entry.loadError) {
      subText = `错误：${entry.loadError}`;
      subCls = ' is-error';
    } else if (isConfirming) {
      subText = '待授权 · 请在下方确认权限后启用';
      subCls = ' is-warn';
    } else if (activeJob) {
      const pct =
        typeof activeJob.ratio === 'number'
          ? ` ${Math.round(activeJob.ratio * 100)}%`
          : '';
      subText = `运行中${pct} · ${activeJob.stage}`;
      subCls = ' is-running';
      showRunningDot = true;
    } else if (!entry.platformSupported) {
      subText = '需桌面端运行';
      subCls = ' is-warn';
    } else if (entry.trustState === 'pending-trust') {
      subText = '待授权 · 启用前需确认权限';
      subCls = ' is-warn';
    }

    const slotIdx = pinnedIds.indexOf(entry.id);

    const handleRowMainClick = () => {
      if (entry.enabled) {
        onOpenPlugin(entry.id, true);
        return;
      }
      if (entry.trustState === 'pending-trust') {
        setConfirmTrustId((prev) => (prev === entry.id ? null : entry.id));
        setExpandedId(null);
      } else {
        setExpandedId((prev) => (prev === entry.id ? null : entry.id));
      }
    };

    const handleEnableSwitchChange = async (checked: boolean) => {
      if (checked && entry.source === 'local' && entry.trustState === 'pending-trust') {
        setConfirmTrustId(entry.id);
        setExpandedId(null);
        return;
      }
      const res = await togglePluginEnabled(entry.id);
      if (!res.ok && res.error) {
        showInlineNotice(res.error, true);
        showToast(res.error, true);
      }
    };

    return (
      <div
        key={entry.id}
        ref={(el) => {
          if (el) {
            rowRefs.current.set(entry.id, el);
          } else {
            rowRefs.current.delete(entry.id);
          }
        }}
        className={`hub-row-wrap${entry.enabled ? '' : ' is-disabled'}`}
      >
        <div className="hub-row">
          <div
            className="hub-row-main"
            role="button"
            tabIndex={0}
            title={entry.enabled ? `点击打开「${m.name}」` : '请先启用此插件'}
            onClick={handleRowMainClick}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleRowMainClick();
              }
            }}
          >
            <div
              className={`hub-row-icon${entry.enabled ? '' : ' is-disabled'}${m.iconSvg ? ' has-custom-svg' : ''}`}
            >
              <PluginIcon
                manifest={m}
                size={15}
                customSize={22}
                fallbackClassName="hub-row-icon-char"
              />
            </div>
            <div className="hub-row-info">
              <div className="hub-row-title-line">
                <span className="hub-row-title">{m.name}</span>
                <span className="hub-src-tag">
                  {entry.source === 'builtin' ? '内置' : '本地'}
                </span>
              </div>
              <div className={`hub-row-sub${subCls}`} title={subText}>
                {showRunningDot && <UiIcon name="status-dot" size={8} />}
                <span>{subText}</span>
              </div>
            </div>
          </div>

          <div className="hub-row-actions">
            {isPinnedGroup && effectiveReorderMode && pinnedIds.length > 1 ? (
              <>
                <button
                  type="button"
                  className="hub-mini-btn"
                  disabled={idxInPinned <= 0}
                  title="上移（调整工具栏与 Alt+7~9 顺序）"
                  aria-label={`上移 ${m.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    reorderPinned(idxInPinned, idxInPinned - 1);
                  }}
                >
                  <UiIcon name="up" size={12} />
                </button>
                <button
                  type="button"
                  className="hub-mini-btn"
                  disabled={idxInPinned < 0 || idxInPinned >= pinnedIds.length - 1}
                  title="下移（调整工具栏与 Alt+7~9 顺序）"
                  aria-label={`下移 ${m.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    reorderPinned(idxInPinned, idxInPinned + 1);
                  }}
                >
                  <UiIcon name="down" size={12} />
                </button>
              </>
            ) : (
              <>
                {entry.enabled && (
                  <button
                    type="button"
                    className={`hub-mini-btn${entry.pinned ? ' is-pinned' : ' hub-pin-unpinned'}`}
                    title={
                      entry.pinned
                        ? `已固定 (Alt+${7 + slotIdx}) · 点击取消固定`
                        : '固定到右侧工具栏'
                    }
                    aria-label={entry.pinned ? `取消固定 ${m.name}` : `固定 ${m.name} 到工具栏`}
                    aria-pressed={entry.pinned}
                    onClick={(e) => handlePinToggle(entry.id, e)}
                  >
                    <UiIcon name="pin" size={13} />
                  </button>
                )}

                <button
                  type="button"
                  className={`hub-mini-btn${isExpanded ? ' is-open' : ''}`}
                  title="展开插件设置与权限"
                  aria-label={`展开 ${m.name} 设置`}
                  aria-expanded={isExpanded}
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedId((prev) => (prev === entry.id ? null : entry.id));
                    if (confirmTrustId === entry.id) setConfirmTrustId(null);
                  }}
                >
                  <UiIcon name="gear" size={13} />
                </button>

                <span className="hub-switch-wrap" onClick={(e) => e.stopPropagation()}>
                  <ToggleSwitch
                    compact
                    label=""
                    ariaLabel={`启用或停用 ${m.name}`}
                    checked={entry.enabled}
                    disabled={!entry.platformSupported && !entry.enabled}
                    onChange={(checked) => void handleEnableSwitchChange(checked)}
                  />
                </span>

                {entry.enabled && (
                  <button
                    type="button"
                    className="hub-mini-btn is-open-chev"
                    title={`打开「${m.name}」工作区`}
                    aria-label={`打开 ${m.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenPlugin(entry.id, true);
                    }}
                  >
                    <SubmenuChevronIcon size={11} />
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {/* Inline Amber Permission Confirmation Card */}
        {isConfirming && (
          <div className="hub-perm-confirm" role="region" aria-label="插件权限确认">
            <div className="hub-perm-confirm-title">
              本地插件「{m.name}」申请以下权限：
            </div>
            {entry.originPath && (
              <div className="hub-perm-confirm-origin">来源：{entry.originPath}</div>
            )}
            {m.permissions.length > 0 ? (
              m.permissions.map((perm) => {
                const info = getPermissionInfo(perm);
                return (
                  <div key={perm} className="perm-bullet">
                    {info.sensitive ? (
                      <UiIcon name="warning" size={12} />
                    ) : (
                      <UiIcon name="status-dot" size={7} />
                    )}
                    <span>
                      <strong>{info.label}</strong>
                      {info.sensitive && <span className="perm-risk-tag">敏感</span>}
                      <span className="perm-bullet-desc"> — {info.description}</span>
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="perm-bullet">
                <span aria-hidden="true">·</span>
                <span>未申请敏感或文档写入权限</span>
              </div>
            )}
            <div className="perm-actions">
              <button
                type="button"
                className="perm-cancel-btn"
                onClick={() => setConfirmTrustId(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="perm-trust-btn"
                onClick={async () => {
                  const res = await trustAndEnableLocalPlugin(entry.id);
                  setConfirmTrustId(null);
                  if (res.ok) {
                    showToast(`已信任并启用本地插件「${m.name}」`);
                  } else if (res.error) {
                    showInlineNotice(res.error, true);
                    showToast(res.error, true);
                  }
                }}
              >
                信任并启用
              </button>
            </div>
          </div>
        )}

        {/* Inline Accordion Drawer */}
        {isExpanded && (
          <div className="hub-accordion">
            <div className="hub-meta-line">
              <span>v{m.version}</span>
              {m.author && <span>{m.author}</span>}
              <span>{resolvePluginDisplayPath(entry)}</span>
            </div>

            <div className="hub-perm-list">
              {m.permissions.length > 0 ? (
                m.permissions.map((perm) => {
                  const info = getPermissionInfo(perm);
                  return (
                    <span
                      key={perm}
                      className={`hub-perm-chip${info.sensitive ? ' is-elevated' : ''}`}
                      title={info.description}
                    >
                      {info.sensitive && <UiIcon name="warning" size={11} />}
                      {info.label}
                    </span>
                  );
                })
              ) : (
                <span className="hub-perm-chip">无特殊权限</span>
              )}
            </div>

            {entry.enabled && (
              <div className="hub-acc-pin-row">
                <span>工具栏固定状态</span>
                <button
                  type="button"
                  className="compact"
                  style={{ height: 22, background: 'var(--bg-sheet)' }}
                  onClick={() => handlePinToggle(entry.id)}
                >
                  {entry.pinned ? '取消固定' : '固定到工具栏'}
                </button>
              </div>
            )}

            {entry.hasRibbonTab && (
              <ToggleSwitch
                label="在顶部工具栏显示专属页签"
                checked={entry.ribbonVisible}
                disabled={!entry.enabled}
                onChange={(checked) => handleRibbonTabToggle(entry, checked)}
              />
            )}

            {m.settingsSchema && m.settingsSchema.length > 0 && (
              <PluginSettingsForm pluginId={entry.id} schema={m.settingsSchema} />
            )}

            <div className="hub-acc-footer">
              {entry.source === 'local' ? (
                <>
                  <button type="button" onClick={() => void handleReloadSingle(entry)}>
                    热重载
                  </button>
                  {capabilities.hasNativeFs && (entry.installPath || entry.originPath) && (
                    <button
                      type="button"
                      onClick={() => void handleRevealLocation(entry)}
                    >
                      打开位置
                    </button>
                  )}
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => void handleUninstallSingle(entry)}
                  >
                    移除
                  </button>
                </>
              ) : (
                <span className="hub-acc-builtin-note">内置核心插件</span>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="plugins-panel">
      {/* Hidden Web/Singlefile file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".tgplugin,.zip,.js,.mjs"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => void handleFileInputChange(e)}
      />

      {/* Obsidian-style Sticky Top Bar */}
      <div className="hub-toolbar">
        <div className="hub-actions-row">
          <button
            type="button"
            className="hub-import-btn"
            title="导入本地插件包 (.tgplugin / .zip / .js / .mjs)"
            onClick={() => void handleImportClick()}
          >
            <span>+ 导入</span>
            <span className="hub-btn-text-narrow-hide">.tgplugin</span>
          </button>

          {capabilities.hasNativeFs && (
            <button
              type="button"
              className="hub-tool-btn"
              title="从本地插件文件夹导入（含 manifest.json）"
              onClick={() => void handleImportFolderClick()}
            >
              <UiIcon name="folder" size={13} />
              <span className="hub-btn-text-narrow-hide">目录</span>
            </button>
          )}

          <button
            type="button"
            className="hub-tool-btn is-icon-only"
            disabled={reloadingAll}
            title="重新加载全部本地插件"
            aria-label="重新加载本地插件"
            onClick={() => void handleReloadAllLocal()}
          >
            <UiIcon name="reset" size={13} />
          </button>
        </div>

        <div className="hub-search-row">
          <div className="hub-search-wrap">
            <span className="hub-search-ico" aria-hidden="true">
              <UiIcon name="search" size={12} />
            </span>
            <input
              type="search"
              className="hub-search-input"
              placeholder="筛选插件名或功能…"
              aria-label="筛选插件"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <button
            type="button"
            className={`hub-filter-btn${filter === 'enabled' ? ' is-active' : ''}`}
            title="切换显示全部插件或仅已启用插件"
            aria-pressed={filter === 'enabled'}
            onClick={() => setFilter((prev) => (prev === 'all' ? 'enabled' : 'all'))}
          >
            {filter === 'enabled' ? '已启用' : '全部'}
          </button>
        </div>
      </div>

      {/* Inline Amber / Error Notice */}
      {inlineNotice && (
        <div
          className={`hub-inline-toast${inlineNotice.isError ? ' is-error' : ''}`}
          role="status"
          aria-live="polite"
        >
          {inlineNotice.text}
        </div>
      )}

      {/* Hub List + Drag-and-drop Target */}
      <div
        className="hub-list-shell"
        onDragEnter={(e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current += 1;
          setDragOver(true);
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) {
            setDragOver(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = 0;
          setDragOver(false);
          const droppedFiles = e.dataTransfer?.files;
          if (droppedFiles && droppedFiles.length > 0) {
            void importLocalPluginFromFiles(Array.from(droppedFiles)).then(handleImportResult);
          }
        }}
      >
        {dragOver && (
          <div className="hub-drop-overlay" aria-hidden="true">
            <UiIcon name="plugins" size={20} />
            <div className="hub-drop-title">松开以导入本地插件</div>
            <div className="hub-drop-sub">支持 .tgplugin / .zip / .js / .mjs</div>
          </div>
        )}

        <div className="hub-list">
          {pinnedList.length > 0 && (
            <>
              <div className="hub-group-head">
                <span>
                  已固定 ({pinnedIds.length}/{MAX_PINNED_PLUGINS})
                </span>
                {pinnedIds.length > 1 ? (
                  <button
                    type="button"
                    className="hub-group-action"
                    disabled={isSearching}
                    title={isSearching ? '清空搜索关键词后可调整固定顺序' : '调整已固定插件顺序'}
                    onClick={() => setReorderMode((prev) => !prev)}
                  >
                    {effectiveReorderMode ? (
                      '完成排序'
                    ) : foldedPinCount > 0 ? (
                      `${foldedPinCount}个已折叠 · 排序`
                    ) : (
                      <>
                        <span>排序</span>
                        <UiIcon name="sort-vertical" size={12} />
                      </>
                    )}
                  </button>
                ) : foldedPinCount > 0 ? (
                  <span>{foldedPinCount}个已折叠</span>
                ) : null}
              </div>
              {pinnedList.map((entry) =>
                renderPluginRow(entry, true, pinnedIds.indexOf(entry.id))
              )}
            </>
          )}

          {enabledUnpinned.length > 0 && (
            <>
              <div className="hub-group-head">
                <span>已启用 ({enabledUnpinned.length})</span>
              </div>
              {enabledUnpinned.map((entry) => renderPluginRow(entry, false, -1))}
            </>
          )}

          {disabledList.length > 0 && (
            <>
              <div className="hub-group-head">
                <span>未启用 ({disabledList.length})</span>
              </div>
              {disabledList.map((entry) => renderPluginRow(entry, false, -1))}
            </>
          )}

          {filtered.length === 0 && (
            <div className="hub-empty">
              <UiIcon name="plugins" size={22} />
              <div className="hub-empty-title">
                {allEntries.length === 0 ? '暂无已安装的插件' : '没有匹配的插件'}
              </div>
              <div className="hub-empty-desc">
                {allEntries.length === 0
                  ? '点击上方「导入 .tgplugin」或将插件包直接拖入此处。'
                  : '请调整关键词或切换筛选状态。'}
              </div>
              {allEntries.length > 0 && (search || filter !== 'all') && (
                <button
                  type="button"
                  className="compact"
                  onClick={() => {
                    setSearch('');
                    setFilter('all');
                  }}
                >
                  清空筛选
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
