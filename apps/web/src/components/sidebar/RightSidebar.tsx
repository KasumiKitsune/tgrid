import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react';
import { createPortal } from 'react-dom';
import { getTabAudioBuffer } from '../../audio/tabAudioStore';
import { MAX_PINNED_PLUGINS, usePluginStore } from '../../plugins';
import { formatKeyCombo } from '../../shortcuts/registry';
import { useEditorStore, type SidebarTab } from '../../store/useEditorStore';
import { scanTextGridQa } from '../../utils/qaDiagnostics';
import { getLogicalViewportSize, getViewportZoom } from '../../utils/uiScale';
import { CloseIcon, InfoIcon, ShortcutsIcon, UiIcon, type IconName } from '../Icons';
import { useInertCollapse } from '../useInertCollapse';
import { PanelResizer } from '../PanelResizer';
import { HistoryPanel } from './HistoryPanel';
import { InspectorPanel, type InspectorPanelHandle } from './InspectorPanel';
import { PluginIcon } from './PluginIcon';
import { PluginTaskQueueBar } from './PluginTaskQueueBar';
import { PluginsPanel } from './PluginsPanel';
import { SettingsPanel } from './SettingsPanel';
import { StylePanel } from './StylePanel';
import { TiersPanel, type TiersPanelHandle } from './TiersPanel';
import '../../styles/pluginsPanel.css';

export interface RightSidebarHandle {
  insertIpaSymbol: (sym: string, isTieBar?: boolean) => boolean;
  flushDraft: () => void;
}

interface RightSidebarProps {
  onStartPlayback: (startT: number, endT: number) => void;
  onOpenAudioPicker: () => void;
  onClearAudio: () => void;
  onBatchConvertIpa?: (direction: 'toUnicode' | 'toPraat') => void;
  audioBuffer?: AudioBuffer | null;
  onOpenSplitModal?: (tierIndex: number, itemIndex: number) => void;
  /** 按需唤出的语音切分 (VAD) 面板槽位（不占用右侧 Rail 常驻图标格位） */
  vadOpen?: boolean;
  vadPanel?: React.ReactNode;
  vadHeadBadge?: string;
  onCloseVad?: () => void;
}

interface RailContextMenuState {
  pluginId: string;
  left: number;
  top: number;
}

const RAIL_ITEMS: Array<{ tab: SidebarTab; title: string; icon: IconName; tooltip: string }> = [
  { tab: 'inspector', title: '属性', icon: 'inspector', tooltip: '属性检查器 (Alt+1)' },
  { tab: 'style', title: '样式', icon: 'stylePalette', tooltip: '外观与学术样式 (Alt+2)' },
  { tab: 'tiers', title: '层级', icon: 'layers', tooltip: '层级列表与管理 (Alt+3)' },
  { tab: 'history', title: '历史', icon: 'history', tooltip: '操作历史记录 (Alt+4)' },
  { tab: 'settings', title: '画布与声学', icon: 'waveform', tooltip: '谱面排版与声学图谱 (Alt+5)' }
];

function computeVisiblePinSlots(railHeight: number, totalPinned: number): number {
  if (totalPinned <= 0) return 0;
  const isShort =
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-ui-short') === '1';
  // Normal: 12(pad) + 166(5 core) + 9(divider) + 34(hub) + 105(bottom) + 12(gap) = 338px, pitch = 34px
  // Short:   8(pad) + 148(5*28+4*2) + 7(divider) + 30(hub) + 95(bottom) + 10(gap) = 298px, pitch = 30px
  const base = isShort ? 298 : 338;
  const pitch = isShort ? 30 : 34;
  const available = Math.max(0, railHeight - base);
  const slots = Math.floor(available / pitch);
  return Math.max(0, Math.min(totalPinned, slots));
}

export const RightSidebar = forwardRef<RightSidebarHandle, RightSidebarProps>(
  (
    {
      onStartPlayback,
      onOpenAudioPicker,
      onClearAudio,
      audioBuffer,
      onOpenSplitModal,
      vadOpen = false,
      vadPanel,
      vadHeadBadge,
      onCloseVad
    },
    ref
  ) => {
    const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
    const sidebarTab = useEditorStore((s) => s.sidebarTab);
    const sidebarWidth = useEditorStore((s) => s.sidebarWidth);
    const setSidebarOpen = useEditorStore((s) => s.setSidebarOpen);
    const setSidebarTab = useEditorStore((s) => s.setSidebarTab);
    const toggleSidebarTab = useEditorStore((s) => s.toggleSidebarTab);
    const setSidebarWidth = useEditorStore((s) => s.setSidebarWidth);
    const preferencesOpen = useEditorStore((s) => s.preferencesOpen);
    const setPreferencesOpen = useEditorStore((s) => s.setPreferencesOpen);
    const aboutOpen = useEditorStore((s) => s.aboutOpen);
    const setAboutOpen = useEditorStore((s) => s.setAboutOpen);
    const shortcutsOpen = useEditorStore((s) => s.shortcutsOpen);
    const setShortcutsOpen = useEditorStore((s) => s.setShortcutsOpen);
    const showToast = useEditorStore((s) => s.showToast);
    const uiScale = useEditorStore((s) => s.uiScale);
    const tg = useEditorStore((s) => s.tg);
    const tierCount = tg.tiers.length;
    const selection = useEditorStore((s) => s.selection);
    const multiSelection = useEditorStore((s) => s.multiSelection);
    const playRange = useEditorStore((s) => s.playRange);
    const history = useEditorStore((s) => s.history);
    const activeTabId = useEditorStore((s) => s.activeTabId);
    const audioName = useEditorStore((s) => s.audioName);
    const audioDuration = useEditorStore((s) => s.audioDuration);

    // Plugin store bindings
    const plugins = usePluginStore((s) => s.plugins);
    const pluginOrder = usePluginStore((s) => s.pluginOrder);
    const pinnedIds = usePluginStore((s) => s.pinnedIds);
    const activePluginId = usePluginStore((s) => s.activePluginId);
    const inPlaceSettingsPluginId = usePluginStore((s) => s.inPlaceSettingsPluginId);
    const pluginJobs = usePluginStore((s) => s.jobs);
    const openPluginPanel = usePluginStore((s) => s.openPluginPanel);
    const openPluginHub = usePluginStore((s) => s.openPluginHub);
    const togglePinPlugin = usePluginStore((s) => s.togglePinPlugin);
    const unpinPlugin = usePluginStore((s) => s.unpinPlugin);
    const togglePluginRibbonTab = usePluginStore((s) => s.togglePluginRibbonTab);
    const toggleInPlaceSettings = usePluginStore((s) => s.toggleInPlaceSettings);
    const setInPlaceSettingsPluginId = usePluginStore((s) => s.setInPlaceSettingsPluginId);

    const effectiveAudioBuffer = useMemo(() => {
      void audioName;
      void audioDuration;
      return audioBuffer ?? getTabAudioBuffer(activeTabId);
    }, [audioBuffer, activeTabId, audioName, audioDuration]);

    const qaReport = useMemo(() => scanTextGridQa(tg), [tg]);
    const hasQaIssues = qaReport.counts.total > 0;

    const [resizing, setResizing] = useState(false);
    const [openedFromHub, setOpenedFromHub] = useState(false);
    const [railHeight, setRailHeight] = useState(640);
    const [railCtxMenu, setRailCtxMenu] = useState<RailContextMenuState | null>(null);

    const inspectorRef = useRef<InspectorPanelHandle>(null);
    const tiersRef = useRef<TiersPanelHandle>(null);
    const paneRef = useRef<HTMLDivElement>(null);
    const railRef = useRef<HTMLElement>(null);
    const ctxMenuRef = useRef<HTMLDivElement>(null);

    // Observe `.sidebar-rail` height for zero-scrollbar dynamic pin folding
    useEffect(() => {
      const el = railRef.current;
      if (!el) return;
      const measure = () => {
        const h = el.clientHeight;
        if (h > 0) setRailHeight(h);
      };
      measure();
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
      ro?.observe(el);
      window.addEventListener('resize', measure, { passive: true });
      return () => {
        ro?.disconnect();
        window.removeEventListener('resize', measure);
      };
    }, [uiScale]);

    // Dismiss rail context menu on outside click / Esc / scroll
    useEffect(() => {
      if (!railCtxMenu) return;
      const handlePointerDown = (e: PointerEvent) => {
        const target = e.target as Node | null;
        if (target && ctxMenuRef.current?.contains(target)) return;
        setRailCtxMenu(null);
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setRailCtxMenu(null);
        }
      };
      const handleClose = () => setRailCtxMenu(null);
      window.addEventListener('pointerdown', handlePointerDown, true);
      window.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('resize', handleClose);
      window.addEventListener('scroll', handleClose, true);
      return () => {
        window.removeEventListener('pointerdown', handlePointerDown, true);
        window.removeEventListener('keydown', handleKeyDown, true);
        window.removeEventListener('resize', handleClose);
        window.removeEventListener('scroll', handleClose, true);
      };
    }, [railCtxMenu]);

    useImperativeHandle(
      ref,
      () => ({
        insertIpaSymbol: (sym: string, isTieBar?: boolean) => {
          if (!sidebarOpen || sidebarTab !== 'inspector') return false;
          return inspectorRef.current?.insertIpaSymbol(sym, isTieBar) ?? false;
        },
        flushDraft: () => {
          inspectorRef.current?.flushDraft();
          tiersRef.current?.flushDraft();
          const activeEl = document.activeElement as HTMLElement | null;
          if (
            activeEl &&
            paneRef.current?.contains(activeEl) &&
            (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
          ) {
            activeEl.blur();
          }
        }
      }),
      [sidebarOpen, sidebarTab]
    );

    const isVadActive = Boolean(vadOpen && vadPanel);
    const effectiveOpen = sidebarOpen || isVadActive;

    const { collapseProps: paneCollapseProps, collapseClassName: paneCollapseClassName } =
      useInertCollapse<HTMLDivElement>({
        open: effectiveOpen,
        ref: paneRef,
        getReturnFocusTarget: () => {
          const rail = railRef.current;
          if (!rail) return null;
          if (sidebarTab === 'plugins' && activePluginId) {
            const escapedId =
              typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
                ? CSS.escape(activePluginId)
                : activePluginId.replace(/"/g, '\\"');
            const pluginBtn = rail.querySelector<HTMLElement>(
              `button[data-rail-plugin="${escapedId}"]`
            );
            if (pluginBtn) return pluginBtn;
          }
          return (
            rail.querySelector<HTMLElement>(`button[data-rail-tab="${sidebarTab}"]`) ??
            rail.querySelector<HTMLElement>('button.sidebar-rail-btn')
          );
        }
      });

    const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || !effectiveOpen) return;
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = sidebarWidth;
      setResizing(true);
      document.body.style.cursor = 'col-resize';

      let collapsed = false;
      const onMove = (ev: PointerEvent) => {
        const z = getViewportZoom();
        const { width: vw } = getLogicalViewportSize();
        const maxSafeW = Math.max(220, Math.min(460, Math.floor(vw * 0.48 - 42)));
        const rawW = startWidth + (startX - ev.clientX) / z;
        if (rawW < 175) {
          if (!collapsed) {
            collapsed = true;
            if (isVadActive) {
              onCloseVad?.();
            } else {
              setSidebarOpen(false);
            }
          }
          return;
        }
        if (collapsed && !isVadActive) {
          collapsed = false;
          setSidebarOpen(true);
        }
        setSidebarWidth(Math.min(maxSafeW, rawW));
      };

      const onUp = () => {
        setResizing(false);
        document.body.style.cursor = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    };

    // Valid enabled pinned plugin IDs
    const validPinnedIds = useMemo(
      () => pinnedIds.filter((id) => Boolean(plugins[id]?.enabled)),
      [pinnedIds, plugins]
    );
    const visiblePinCount = computeVisiblePinSlots(railHeight, validPinnedIds.length);
    const visiblePinnedIds = validPinnedIds.slice(0, visiblePinCount);
    const foldedPinCount = Math.max(0, validPinnedIds.length - visiblePinCount);

    // Status dots for plugins & Hub (priority: red error > blue running > amber pending-trust/done)
    const { pluginDotMap, hubDotTone } = useMemo(() => {
      const dotMap = new Map<string, 'red' | 'blue' | 'amber'>();
      let anyError = false;
      let anyRunning = false;
      let anyAmber = false;

      for (const id of pluginOrder) {
        const entry = plugins[id];
        if (!entry) continue;
        if (entry.loadError) {
          anyError = true;
          dotMap.set(id, 'red');
        } else if (entry.source === 'local' && entry.trustState === 'pending-trust') {
          anyAmber = true;
        }
      }

      for (const job of pluginJobs) {
        if (job.status === 'error') {
          anyError = true;
          dotMap.set(job.pluginId, 'red');
        } else if (job.status === 'running') {
          anyRunning = true;
          if (dotMap.get(job.pluginId) !== 'red') {
            dotMap.set(job.pluginId, 'blue');
          }
        } else if (job.status === 'done') {
          anyAmber = true;
          if (!dotMap.has(job.pluginId)) {
            dotMap.set(job.pluginId, 'amber');
          }
        }
      }

      const hubTone: 'red' | 'blue' | 'amber' | null = anyError
        ? 'red'
        : anyRunning
          ? 'blue'
          : anyAmber
            ? 'amber'
            : null;
      return { pluginDotMap: dotMap, hubDotTone: hubTone };
    }, [pluginOrder, plugins, pluginJobs]);

    const activePluginEntry =
      !isVadActive && sidebarTab === 'plugins' && activePluginId
        ? plugins[activePluginId]?.enabled
          ? plugins[activePluginId]
          : null
        : null;

    const activePluginRunningJob = useMemo(() => {
      if (!activePluginEntry) return null;
      return (
        pluginJobs.find((j) => j.pluginId === activePluginEntry.id && j.status === 'running') ??
        null
      );
    }, [activePluginEntry, pluginJobs]);

    const totalPluginCount = pluginOrder.filter((id) => Boolean(plugins[id])).length;
    const enabledPluginCount = pluginOrder.filter((id) => Boolean(plugins[id]?.enabled)).length;

    const activeItem = RAIL_ITEMS.find((r) => r.tab === sidebarTab) || RAIL_ITEMS[0];

    let headBadge = '';
    let headBadgeBlue = false;
    if (sidebarTab === 'plugins') {
      if (activePluginEntry) {
        if (activePluginRunningJob) {
          headBadgeBlue = true;
          headBadge =
            typeof activePluginRunningJob.ratio === 'number'
              ? `${Math.round(activePluginRunningJob.ratio * 100)}%`
              : '运行中';
        } else {
          headBadge = activePluginEntry.source === 'builtin' ? '内置' : '本地';
        }
      } else {
        headBadge = `${enabledPluginCount}/${totalPluginCount} 启用`;
      }
    } else if (sidebarTab === 'tiers') {
      headBadge = `${tierCount} 层`;
    } else if (sidebarTab === 'history') {
      headBadge = `${history.cursor + 1} / ${history.entries.length} 步`;
    } else if (sidebarTab === 'style') {
      if (multiSelection.length >= 2) headBadge = `多选 (${multiSelection.length})`;
      else if (selection?.kind === 'interval') headBadge = '区间';
      else if (selection?.kind === 'point') headBadge = '标点';
      else if (selection?.kind === 'boundary') headBadge = '边界';
      else if (selection?.kind === 'spine') headBadge = '对齐时刻';
      else if (selection?.kind === 'tier') headBadge = '层级';
      else headBadge = '主题';
    } else if (sidebarTab === 'inspector') {
      if (multiSelection.length >= 2) headBadge = `多选 (${multiSelection.length})`;
      else if (selection?.kind === 'interval') headBadge = '区间';
      else if (selection?.kind === 'point') headBadge = '标点';
      else if (selection?.kind === 'boundary') headBadge = '边界';
      else if (selection?.kind === 'spine') headBadge = '对齐时刻';
      else if (selection?.kind === 'tier') headBadge = '层级';
      else if (playRange && playRange.end > playRange.start) headBadge = '选区';
      else headBadge = '文档';
    }

    const displayTitle = isVadActive
      ? '语音切分 (VAD)'
      : sidebarTab === 'plugins'
        ? activePluginEntry
          ? activePluginEntry.manifest.name
          : '插件'
        : activeItem.title;
    const displayBadge = isVadActive ? (vadHeadBadge ?? '') : headBadge;

    const handleOpenPluginWorkspace = useCallback(
      (pluginId: string, fromHub: boolean, openSettings = false) => {
        if (isVadActive) {
          onCloseVad?.();
        }
        setOpenedFromHub(fromHub);
        setSidebarTab('plugins');
        setSidebarOpen(true);
        openPluginPanel(pluginId);
        setInPlaceSettingsPluginId(openSettings ? pluginId : null);
      },
      [isVadActive, onCloseVad, openPluginPanel, setInPlaceSettingsPluginId, setSidebarOpen, setSidebarTab]
    );

    const handlePinnedRailClick = useCallback(
      (pluginId: string) => {
        if (isVadActive) {
          onCloseVad?.();
          setOpenedFromHub(false);
          setSidebarTab('plugins');
          setSidebarOpen(true);
          openPluginPanel(pluginId);
          return;
        }
        if (sidebarOpen && sidebarTab === 'plugins' && activePluginId === pluginId) {
          setSidebarOpen(false);
          return;
        }
        setOpenedFromHub(false);
        setSidebarTab('plugins');
        setSidebarOpen(true);
        openPluginPanel(pluginId);
      },
      [
        activePluginId,
        isVadActive,
        onCloseVad,
        openPluginPanel,
        setSidebarOpen,
        setSidebarTab,
        sidebarOpen,
        sidebarTab
      ]
    );

    const handleHubRailClick = useCallback(() => {
      if (isVadActive) {
        onCloseVad?.();
        setOpenedFromHub(false);
        setSidebarTab('plugins');
        setSidebarOpen(true);
        openPluginHub();
        return;
      }
      if (sidebarOpen && sidebarTab === 'plugins' && activePluginId === null) {
        setSidebarOpen(false);
        return;
      }
      setOpenedFromHub(false);
      setSidebarTab('plugins');
      setSidebarOpen(true);
      openPluginHub();
    }, [
      activePluginId,
      isVadActive,
      onCloseVad,
      openPluginHub,
      setSidebarOpen,
      setSidebarTab,
      sidebarOpen,
      sidebarTab
    ]);

    const handleHeaderPinClick = useCallback(() => {
      if (!activePluginEntry) return;
      const wasPinned = activePluginEntry.pinned;
      const res = togglePinPlugin(activePluginEntry.id);
      if (!res.ok) {
        if (res.reason === 'max-pinned') {
          showToast(`工具栏最多固定 ${MAX_PINNED_PLUGINS} 个插件，请先在插件中心取消一个`);
        }
        return;
      }
      if (wasPinned) {
        setOpenedFromHub(true);
        showToast(`已取消固定「${activePluginEntry.manifest.shortTitle || activePluginEntry.manifest.name}」`);
      } else {
        setOpenedFromHub(false);
        const slotIdx = usePluginStore.getState().pinnedIds.indexOf(activePluginEntry.id);
        const sc = slotIdx >= 0 ? ` (Alt+${7 + slotIdx})` : '';
        showToast(
          `已固定「${activePluginEntry.manifest.shortTitle || activePluginEntry.manifest.name}」至右侧工具栏${sc}`
        );
      }
    }, [activePluginEntry, showToast, togglePinPlugin]);

    const handleHeaderRibbonTabClick = useCallback(() => {
      if (!activePluginEntry || !activePluginEntry.hasRibbonTab) return;
      const wasVisible = activePluginEntry.ribbonVisible;
      togglePluginRibbonTab(activePluginEntry.id);
      const label =
        activePluginEntry.manifest.contributes?.ribbonTab?.label ||
        activePluginEntry.manifest.shortTitle ||
        activePluginEntry.manifest.name;
      showToast(
        wasVisible ? `已隐藏「${label}」顶部页签` : `已在顶部工具栏显示「${label}」页签`
      );
    }, [activePluginEntry, showToast, togglePluginRibbonTab]);

    const handlePinnedContextMenu = useCallback(
      (e: React.MouseEvent, pluginId: string) => {
        e.preventDefault();
        e.stopPropagation();
        const z = getViewportZoom();
        const { width: vw, height: vh } = getLogicalViewportSize();
        const menuW = 148;
        const menuH = 66;
        const left = Math.max(8, Math.min(vw - menuW - 8, e.clientX / z - menuW));
        const top = Math.max(8, Math.min(vh - menuH - 8, e.clientY / z));
        setRailCtxMenu({ pluginId, left: Math.round(left), top: Math.round(top) });
      },
      []
    );

    const isHubRailActive =
      !isVadActive &&
      sidebarOpen &&
      sidebarTab === 'plugins' &&
      (activePluginId === null || !visiblePinnedIds.includes(activePluginId));

    const hubTooltip =
      foldedPinCount > 0
        ? `扩展插件 (Alt+6) · 含 ${foldedPinCount} 个已折叠的固定插件`
        : '扩展插件中心 (Alt+6)';

    const isNarrowPane = sidebarWidth <= 258;
    const isFullHeightBody = isVadActive || sidebarTab === 'history' || sidebarTab === 'plugins';

    return (
      <aside
        className={`right-sidebar ${effectiveOpen ? 'open' : 'collapsed'} ${resizing ? 'is-resizing resizing' : ''}`}
        aria-label={`${displayTitle}侧边面板`}
      >
        <div
          ref={paneRef}
          className={`sidebar-pane ${paneCollapseClassName} ${resizing ? 'is-resizing' : ''} ${isNarrowPane ? 'is-narrow' : ''}`}
          style={{ '--sidebar-w': `${sidebarWidth}px` } as React.CSSProperties}
          {...paneCollapseProps}
        >
          <PanelResizer
            className="sidebar-resizer"
            side="right"
            width={sidebarWidth}
            minWidth={240}
            maxWidth={Math.max(
              240,
              Math.min(460, Math.floor(getLogicalViewportSize().width * 0.48 - 42))
            )}
            defaultWidth={300}
            ariaLabel="调整侧边栏宽度"
            panelName="右侧边栏"
            title="左右拖拽或按左右方向键调整宽度，拖窄收起，双击或按回车恢复默认"
            disabled={!effectiveOpen}
            onResize={(nextW) => setSidebarWidth(nextW)}
            onReset={() => setSidebarWidth(300)}
            onPointerDown={handleResizePointerDown}
          />

          <div className="sidebar-pane-inner">
            <div className="sidebar-head">
              <div className="sidebar-head-left">
                <h2 className="sidebar-title" title={displayTitle}>
                  {displayTitle}
                </h2>
                {displayBadge && (
                  <span
                    className={`sidebar-head-badge${headBadgeBlue ? ' is-blue' : ''}${
                      activePluginEntry ? ' hide-narrow' : ''
                    }`}
                  >
                    {displayBadge}
                  </span>
                )}
              </div>

              <div className="sidebar-head-actions">
                {activePluginEntry && (
                  <>
                    {activePluginEntry.hasRibbonTab && (
                      <button
                        type="button"
                        className={`sidebar-head-btn${activePluginEntry.ribbonVisible ? ' is-pinned' : ''}`}
                        title={
                          activePluginEntry.ribbonVisible
                            ? '已在顶部工具栏显示专属页签（点击隐藏）'
                            : '在顶部工具栏显示专属页签'
                        }
                        aria-label={
                          activePluginEntry.ribbonVisible
                            ? '隐藏顶部工具栏专属页签'
                            : '显示顶部工具栏专属页签'
                        }
                        aria-pressed={activePluginEntry.ribbonVisible}
                        onClick={handleHeaderRibbonTabClick}
                      >
                        <UiIcon name="ribbonTab" size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className={`sidebar-head-btn${activePluginEntry.pinned ? ' is-pinned' : ''}`}
                      title={
                        activePluginEntry.pinned
                          ? '已固定至右侧工具栏（点击取消固定）'
                          : '固定至右侧工具栏'
                      }
                      aria-label={activePluginEntry.pinned ? '取消固定插件' : '固定插件到工具栏'}
                      aria-pressed={activePluginEntry.pinned}
                      onClick={handleHeaderPinClick}
                    >
                      <UiIcon name="pin" size={13} />
                    </button>
                    <button
                      type="button"
                      className={`sidebar-head-btn${
                        inPlaceSettingsPluginId === activePluginEntry.id ? ' is-active' : ''
                      }`}
                      title={
                        inPlaceSettingsPluginId === activePluginEntry.id
                          ? '返回插件功能面板'
                          : '就地查看本插件设置与权限'
                      }
                      aria-label="插件设置与权限"
                      aria-pressed={inPlaceSettingsPluginId === activePluginEntry.id}
                      onClick={() => toggleInPlaceSettings(activePluginEntry.id)}
                    >
                      <UiIcon name="gear" size={13} />
                    </button>
                  </>
                )}

                <button
                  type="button"
                  className="icon-btn compact sidebar-close-btn"
                  title={isVadActive ? '退出语音切分预览 (Esc)' : '收起面板 (Ctrl+B)'}
                  aria-label={isVadActive ? '关闭语音切分面板' : '收起面板'}
                  onClick={() => {
                    if (isVadActive) {
                      onCloseVad?.();
                    } else {
                      setSidebarOpen(false);
                    }
                  }}
                >
                  <CloseIcon />
                </button>
              </div>
            </div>

            <div className={`sidebar-body ${isFullHeightBody ? 'is-full-height' : ''}`}>
              {isVadActive ? (
                vadPanel
              ) : (
                <>
                  {sidebarTab === 'inspector' && (
                    <InspectorPanel
                      ref={inspectorRef}
                      onStartPlayback={onStartPlayback}
                      audioBuffer={effectiveAudioBuffer}
                      onOpenSplitModal={onOpenSplitModal}
                      precomputedQa={qaReport}
                    />
                  )}
                  {sidebarTab === 'style' && <StylePanel />}
                  {sidebarTab === 'tiers' && <TiersPanel ref={tiersRef} />}
                  {sidebarTab === 'history' && <HistoryPanel />}
                  {sidebarTab === 'settings' && (
                    <SettingsPanel
                      onOpenAudioPicker={onOpenAudioPicker}
                      onClearAudio={onClearAudio}
                    />
                  )}
                  {sidebarTab === 'plugins' && (
                    <PluginsPanel
                      openedFromHub={openedFromHub}
                      foldedPinCount={foldedPinCount}
                      onOpenPlugin={(pluginId, fromHub) =>
                        handleOpenPluginWorkspace(pluginId, fromHub, false)
                      }
                      onBackToHub={() => {
                        setOpenedFromHub(false);
                        openPluginHub();
                      }}
                    />
                  )}
                </>
              )}
            </div>

            {/* Persistent 30px cross-view bottom task queue monitor */}
            <PluginTaskQueueBar
              onOpenPlugin={(pluginId) => handleOpenPluginWorkspace(pluginId, false, false)}
            />
          </div>
        </div>

        <nav ref={railRef} className="sidebar-rail" aria-label="右侧功能切换栏">
          {RAIL_ITEMS.map((item) => {
            const isActive = !isVadActive && sidebarOpen && sidebarTab === item.tab;
            const showQaDot = item.tab === 'inspector' && hasQaIssues;
            return (
              <button
                key={item.tab}
                type="button"
                data-rail-tab={item.tab}
                className={`sidebar-rail-btn ${isActive ? 'active' : ''}`}
                title={
                  showQaDot
                    ? `${item.title} — ${item.tooltip}（检测到结构或微偏异常）`
                    : `${item.title} — ${item.tooltip}`
                }
                aria-label={showQaDot ? `${item.title}（存在数据检查提醒）` : item.title}
                aria-pressed={isActive}
                onClick={() => {
                  if (isVadActive) {
                    onCloseVad?.();
                    if (!sidebarOpen || sidebarTab !== item.tab) {
                      toggleSidebarTab(item.tab);
                    }
                  } else {
                    toggleSidebarTab(item.tab);
                  }
                }}
              >
                <UiIcon name={item.icon} size={16} />
                {showQaDot && <span className="sidebar-rail-dot is-amber" aria-hidden="true" />}
              </button>
            );
          })}

          {/* 1px Hairline Divider between Core 5 and Plugin Zone */}
          <div className="sidebar-rail-divider" aria-hidden="true" />

          {/* 0–3 Dynamic Pinned Plugin Rail Buttons */}
          {visiblePinnedIds.map((pid, idx) => {
            const entry = plugins[pid];
            if (!entry) return null;
            const isActive =
              !isVadActive && sidebarOpen && sidebarTab === 'plugins' && activePluginId === pid;
            const dotTone = pluginDotMap.get(pid);
            const runningJob = pluginJobs.find(
              (j) => j.pluginId === pid && j.status === 'running'
            );
            const shortcut = `Alt+${7 + idx}`;
            const runningSuffix = runningJob
              ? ` · 运行中${
                  typeof runningJob.ratio === 'number'
                    ? ` ${Math.round(runningJob.ratio * 100)}%`
                    : ''
                }`
              : '';
            const tip = `${entry.manifest.name} (${shortcut})${runningSuffix} · 右键更多`;

            return (
              <button
                key={pid}
                type="button"
                data-rail-plugin={pid}
                className={`sidebar-rail-btn ${isActive ? 'active' : ''}`}
                title={tip}
                aria-label={entry.manifest.name}
                aria-pressed={isActive}
                onClick={() => handlePinnedRailClick(pid)}
                onContextMenu={(e) => handlePinnedContextMenu(e, pid)}
              >
                <PluginIcon
                  manifest={entry.manifest}
                  size={16}
                  customSize={18}
                  fallbackClassName="sidebar-rail-pin-char"
                />
                {dotTone && (
                  <span className={`sidebar-rail-dot is-${dotTone}`} aria-hidden="true" />
                )}
              </button>
            );
          })}

          {/* Plugins Hub Button (Alt+6) */}
          <button
            type="button"
            data-rail-tab="plugins"
            className={`sidebar-rail-btn ${isHubRailActive ? 'active' : ''}`}
            title={hubTooltip}
            aria-label={
              foldedPinCount > 0
                ? `扩展插件 +${foldedPinCount}（含 ${foldedPinCount} 个已折叠）`
                : '扩展插件'
            }
            aria-pressed={isHubRailActive}
            onClick={handleHubRailClick}
          >
            <UiIcon name="plugins" size={16} />
            {hubDotTone && (
              <span className={`sidebar-rail-dot is-${hubDotTone}`} aria-hidden="true" />
            )}
            {foldedPinCount > 0 && (
              <span className="sidebar-rail-fold-badge" aria-hidden="true">
                +{foldedPinCount}
              </span>
            )}
          </button>

          <div className="sidebar-rail-bottom">
            <button
              type="button"
              className={`sidebar-rail-btn ${shortcutsOpen ? 'active' : ''}`}
              title="快捷键与操作指南 (?)"
              aria-label="快捷键与操作指南"
              aria-pressed={shortcutsOpen}
              onClick={() => setShortcutsOpen(true)}
            >
              <ShortcutsIcon size={16} />
            </button>
            <button
              type="button"
              className={`sidebar-rail-btn ${preferencesOpen ? 'active' : ''}`}
              title={`偏好设置 (${formatKeyCombo('Mod+,')})`}
              aria-label="偏好设置"
              aria-pressed={preferencesOpen}
              onClick={() =>
                setPreferencesOpen(!preferencesOpen, preferencesOpen ? undefined : 'editing')
              }
            >
              <UiIcon name="gear" size={16} />
            </button>
            <button
              type="button"
              className={`sidebar-rail-btn ${aboutOpen ? 'active' : ''}`}
              title="关于 T·Grid"
              aria-label="关于 T·Grid"
              aria-pressed={aboutOpen}
              onClick={() => setAboutOpen(!aboutOpen)}
            >
              <InfoIcon size={16} />
            </button>
          </div>
        </nav>

        {railCtxMenu &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={ctxMenuRef}
              className="rail-ctx-menu"
              role="menu"
              style={{ left: railCtxMenu.left, top: railCtxMenu.top }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = plugins[railCtxMenu.pluginId];
                  unpinPlugin(railCtxMenu.pluginId);
                  if (activePluginId === railCtxMenu.pluginId) {
                    setOpenedFromHub(true);
                  }
                  if (target) {
                    showToast(
                      `已取消固定「${target.manifest.shortTitle || target.manifest.name}」`
                    );
                  }
                  setRailCtxMenu(null);
                }}
              >
                <UiIcon name="pin" size={13} />
                <span>取消固定</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const pid = railCtxMenu.pluginId;
                  setRailCtxMenu(null);
                  handleOpenPluginWorkspace(pid, false, true);
                }}
              >
                <UiIcon name="gear" size={13} />
                <span>插件设置</span>
              </button>
            </div>,
            document.body
          )}
      </aside>
    );
  }
);
