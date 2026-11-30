import { create } from 'zustand';
import { getTabAudioBuffer } from '../audio/tabAudioStore';
import { mixAudioBufferToMono } from '../audio/vadCache';
import { getPlatformBridge, isTauriRuntime } from '../bridge/PlatformBridge';
import type { TextGrid } from '../bridge/types';
import type { CorpusFilterState, CorpusItemRecord, CorpusProjectState } from '../corpus/types';
import { getCorpusAdapter } from '../corpus/workspaceAdapter';
import type { MutationContext } from '../store/historyModel';
import { useEditorStore, type ToastAction } from '../store/useEditorStore';
import {
  activateLocalPluginRuntime,
  deactivateLocalPluginRuntime,
  getLoadedLocalPluginInstance,
  parseLocalPluginFileList,
  parseLocalPluginZip,
  pickLocalPluginFileNative,
  pickLocalPluginFolderNative,
  reloadLocalPluginBundleFromOrigin,
  resolveLocalPluginTrustState,
  type ParsedLocalPluginBundle
} from './localLoader';
import {
  getModelBridgeHooks,
  parseTgnnV2Header,
  setModelBridgeHooks,
  useModelProfileStore,
  type CustomModelProfile,
  type CustomModelSummary,
  type InspectedTgnnHeader,
  type ModelBridgeHooks,
  type ModelKind,
  type ModelProfileStoreState,
  type SaveCustomModelProfileInput
} from './modelStore';
import {
  MAX_PINNED_PLUGINS,
  PLUGIN_PREFS_STORAGE_KEY,
  clearPluginSettings,
  createPluginBlobStorage,
  deleteAllPluginBlobs,
  deleteLocalPluginRecord,
  getPluginSetting,
  isPluginIndexedDbAvailable,
  loadAllLocalPluginRecords,
  loadPluginHostPrefs,
  probePluginIndexedDb,
  removePluginSetting,
  saveLocalPluginRecord,
  savePluginHostPrefs,
  setPluginSetting
} from './storage';
import type {
  Disposable,
  HostCapabilities,
  LocalPluginRecord,
  LocalPluginTrustState,
  PinPluginResult,
  PluginAudioMeta,
  PluginContext,
  PluginDocumentSnapshot,
  PluginJob,
  PluginJobHandle,
  PluginJobRunContext,
  PluginManifest,
  PluginModelsSnapshot,
  PluginMonoPcmSlice,
  PluginMutationOptions,
  PluginMutationResult,
  PluginPanelComponent,
  PluginRibbonComponent,
  PluginRuntimeEntry,
  RuntimeTarget,
  TGridPlugin
} from './types';

// ============================================================================
// Host Capability Detection
// ============================================================================

export function detectHostCapabilities(): HostCapabilities {
  const desktop = isTauriRuntime();
  const isFileProtocol =
    typeof window !== 'undefined' && window.location?.protocol === 'file:';
  const platform: RuntimeTarget = desktop
    ? 'desktop'
    : isFileProtocol
      ? 'singlefile'
      : 'web';

  return {
    platform,
    engineBackend: desktop ? 'tauri-native' : 'wasm',
    hasNativeFs: desktop,
    hasAppDataDir: false,
    hasSubprocess: false,
    hasFileSystemAccessApi:
      typeof window !== 'undefined' && 'showDirectoryPicker' in window,
    hasIndexedDb: isPluginIndexedDbAvailable(),
    hasWorkers: typeof Worker !== 'undefined'
  };
}

// ============================================================================
// Built-in React Panel Component Registry
// ============================================================================

const panelComponentRegistry = new Map<string, PluginPanelComponent>();
const ribbonComponentRegistry = new Map<string, PluginRibbonComponent>();

export const PluginComponentRegistry = {
  registerPanelComponent(pluginId: string, component: PluginPanelComponent): void {
    panelComponentRegistry.set(pluginId, component);
  },
  unregisterPanelComponent(pluginId: string): void {
    panelComponentRegistry.delete(pluginId);
  },
  getPanelComponent(pluginId: string): PluginPanelComponent | null {
    return panelComponentRegistry.get(pluginId) ?? null;
  },
  registerRibbonComponent(pluginId: string, component: PluginRibbonComponent): void {
    ribbonComponentRegistry.set(pluginId, component);
  },
  unregisterRibbonComponent(pluginId: string): void {
    ribbonComponentRegistry.delete(pluginId);
  },
  getRibbonComponent(pluginId: string): PluginRibbonComponent | null {
    return ribbonComponentRegistry.get(pluginId) ?? null;
  }
};

export function registerPanelComponent(
  pluginId: string,
  component: PluginPanelComponent
): void {
  PluginComponentRegistry.registerPanelComponent(pluginId, component);
}

export function getPanelComponent(pluginId: string): PluginPanelComponent | null {
  return PluginComponentRegistry.getPanelComponent(pluginId);
}

export function registerRibbonComponent(
  pluginId: string,
  component: PluginRibbonComponent
): void {
  PluginComponentRegistry.registerRibbonComponent(pluginId, component);
}

export function getRibbonComponent(pluginId: string): PluginRibbonComponent | null {
  return PluginComponentRegistry.getRibbonComponent(pluginId);
}

// ============================================================================
// Internal Runtime Registries (kept outside Zustand to avoid proxying functions/controllers)
// ============================================================================

export interface BuiltinPluginRegistrationOptions {
  defaultEnabled?: boolean;
  defaultPinned?: boolean;
}

interface RegisteredBuiltin {
  plugin: TGridPlugin;
  defaultEnabled: boolean;
  defaultPinned: boolean;
}

const builtinRegistry = new Map<string, RegisteredBuiltin>();
const localRecordRegistry = new Map<string, LocalPluginRecord>();
const pluginContexts = new Map<string, PluginContext>();
const pluginDisposables = new Map<string, Set<Disposable>>();
const activeJobControllers = new Map<string, { pluginId: string; controller: AbortController }>();
const knownRibbonPluginIds = new Set<string>();
const MAX_FINISHED_PLUGIN_JOBS = 20;

let nextJobSeq = 1;
let nextSidebarFocusSeq = 1;
let initPromise: Promise<void> | null = null;

function capFinishedJobs(jobs: PluginJob[]): PluginJob[] {
  let finishedCount = 0;
  const out: PluginJob[] = [];
  for (const job of jobs) {
    if (job.status === 'running') {
      out.push(job);
    } else if (finishedCount < MAX_FINISHED_PLUGIN_JOBS) {
      finishedCount += 1;
      out.push(job);
    }
  }
  return out;
}

function hasPluginRibbonTab(manifest: PluginManifest): boolean {
  return Boolean(manifest.contributes?.ribbonTab);
}

function collectKnownRibbonPluginIds(): string[] {
  const out = new Set<string>(knownRibbonPluginIds);
  for (const [id, reg] of builtinRegistry.entries()) {
    if (hasPluginRibbonTab(reg.plugin.manifest)) {
      out.add(id);
    }
  }
  for (const [id, rec] of localRecordRegistry.entries()) {
    if (hasPluginRibbonTab(rec.manifest)) {
      out.add(id);
    }
  }
  return Array.from(out);
}

function resetEditorRibbonTabIfPlugin(pluginId: string): void {
  const editor = useEditorStore.getState();
  if (editor.ribbonTab === `plugin:${pluginId}`) {
    editor.setRibbonTab('annotate');
  }
}

function hasSavedHostPrefs(): boolean {
  try {
    return localStorage.getItem(PLUGIN_PREFS_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

function addPluginDisposable(pluginId: string, d: Disposable): void {
  let set = pluginDisposables.get(pluginId);
  if (!set) {
    set = new Set();
    pluginDisposables.set(pluginId, set);
  }
  set.add(d);
}

function disposePluginResources(pluginId: string): void {
  const set = pluginDisposables.get(pluginId);
  if (set) {
    for (const d of set) {
      try {
        d.dispose();
      } catch {
        // ignore disposal errors
      }
    }
    set.clear();
    pluginDisposables.delete(pluginId);
  }
  pluginContexts.delete(pluginId);
}

// ============================================================================
// Scoped PluginContext Factory
// ============================================================================

function getActiveTabRecord() {
  const s = useEditorStore.getState();
  return s.tabs.find((t) => t.id === s.activeTabId) ?? null;
}

function createScopedPluginContext(pluginId: string, manifest: PluginManifest): PluginContext {
  const blobStorage = createPluginBlobStorage(pluginId);

  const ctx: PluginContext = {
    pluginId,
    manifest,

    document: {
      getSnapshot(): PluginDocumentSnapshot {
        const s = useEditorStore.getState();
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        return {
          tabId: s.activeTabId,
          tg: s.tg,
          filename: s.filename,
          currentFilePath: s.currentFilePath,
          selection: s.selection,
          multiSelection: s.multiSelection,
          lastActiveTierIndex: s.lastActiveTierIndex,
          hiddenTierIndices: s.hiddenTierIndices,
          viewDomain: s.viewDomain,
          playRange: s.playRange,
          currentTime: s.currentTime,
          mode: s.mode,
          isCorpus: activeTab?.kind === 'corpus',
          docVersion: s.docVersion
        };
      },

      onDidChange(cb: (ev: { docVersion: number; tabId: string }) => void): Disposable {
        let lastDocVersion = useEditorStore.getState().docVersion;
        let lastTabId = useEditorStore.getState().activeTabId;
        const unsubscribe = useEditorStore.subscribe((state) => {
          if (state.docVersion !== lastDocVersion || state.activeTabId !== lastTabId) {
            lastDocVersion = state.docVersion;
            lastTabId = state.activeTabId;
            try {
              cb({ docVersion: state.docVersion, tabId: state.activeTabId });
            } catch {
              // Isolate plugin subscriber exceptions
            }
          }
        });
        const disposable: Disposable = {
          dispose() {
            unsubscribe();
            pluginDisposables.get(pluginId)?.delete(disposable);
          }
        };
        addPluginDisposable(pluginId, disposable);
        return disposable;
      },

      async commitMutation(
        mutator: (draft: TextGrid, ctx: MutationContext) => boolean | void,
        opts: PluginMutationOptions
      ): Promise<PluginMutationResult> {
        if (!manifest.permissions.includes('document:write')) {
          return { ok: false, reason: 'permission-denied' };
        }
        const editor = useEditorStore.getState();
        if (editor.mode === 'read') {
          return { ok: false, reason: 'read-only' };
        }
        try {
          const committed = editor.commitTgMutation(
            mutator,
            opts.nextSelection,
            {
              type: 'plugin-action',
              pluginId,
              title: opts.title,
              detail: opts.detail,
              icon: opts.icon ?? manifest.icon ?? 'plugins',
              tierName: opts.tierName,
              focusTime: opts.focusTime
            },
            opts.styleUpdater
          );
          return committed ? { ok: true } : { ok: false, reason: 'no-change' };
        } catch {
          return { ok: false, reason: 'invalid' };
        }
      }
    },

    audio: {
      getActiveAudioMeta(): PluginAudioMeta {
        const s = useEditorStore.getState();
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        let nativePath = s.audioFilePath ?? null;
        if (!nativePath && activeTab?.kind === 'corpus' && activeTab.corpus?.activeItemId) {
          const item = activeTab.corpus.itemMap[activeTab.corpus.activeItemId];
          if (item) {
            const adapter = getCorpusAdapter(activeTab.corpus.projectId);
            nativePath = adapter?.resolveNativePath(item.audioRelPath) ?? null;
          }
        }
        return {
          name: s.audioName,
          sampleRate: s.audioSampleRate,
          duration: s.audioDuration,
          offset: s.audioOffset,
          sessionId: s.analysis?.sessionId ?? null,
          nativePath
        };
      },

      getAudioBuffer(): AudioBuffer | null {
        const { activeTabId } = useEditorStore.getState();
        return getTabAudioBuffer(activeTabId);
      },

      async getMonoPcm(startSec?: number, endSec?: number): Promise<PluginMonoPcmSlice | null> {
        const s = useEditorStore.getState();
        const buf = getTabAudioBuffer(s.activeTabId);
        if (!buf) return null;
        const mono = mixAudioBufferToMono(buf);
        const sr = buf.sampleRate;
        const offset = Number.isFinite(s.audioOffset) ? s.audioOffset : 0;

        if (startSec === undefined && endSec === undefined) {
          return {
            samples: mono.slice(),
            sampleRate: sr,
            originSec: offset
          };
        }

        const relStart = startSec !== undefined ? Math.max(0, startSec - offset) : 0;
        const relEnd =
          endSec !== undefined ? Math.min(buf.duration, Math.max(relStart, endSec - offset)) : buf.duration;
        const startIdx = Math.max(0, Math.min(mono.length, Math.floor(relStart * sr)));
        const endIdx = Math.max(startIdx, Math.min(mono.length, Math.ceil(relEnd * sr)));
        return {
          samples: mono.slice(startIdx, endIdx),
          sampleRate: sr,
          originSec: offset + startIdx / sr
        };
      }
    },

    corpus: {
      getActiveCorpus(): CorpusProjectState | null {
        const activeTab = getActiveTabRecord();
        if (!activeTab || activeTab.kind !== 'corpus') return null;
        return activeTab.corpus ?? null;
      },

      listItems(filter?: Partial<CorpusFilterState>): CorpusItemRecord[] {
        const activeTab = getActiveTabRecord();
        if (!activeTab || activeTab.kind !== 'corpus' || !activeTab.corpus) return [];
        const items = activeTab.corpus.items;
        if (!filter) return [...items];
        const status = filter.status;
        const q = (filter.query ?? '').trim().toLowerCase();
        return items.filter((item) => {
          if (status && status !== 'all' && item.status !== status) return false;
          if (q) {
            const hay = `${item.id} ${item.label} ${item.ipaPreview} ${item.note}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
      },

      async readItemTextGrid(itemId: string): Promise<TextGrid | null> {
        const s = useEditorStore.getState();
        const activeTab = s.tabs.find((t) => t.id === s.activeTabId);
        if (!activeTab || activeTab.kind !== 'corpus' || !activeTab.corpus) return null;
        if (activeTab.corpus.activeItemId === itemId) {
          return s.tg;
        }
        const item = activeTab.corpus.itemMap[itemId];
        if (!item) return null;
        const adapter = getCorpusAdapter(activeTab.corpus.projectId);
        if (!adapter) return null;
        const bytes = await adapter.readFileIfExists(item.tgRelPath);
        if (!bytes) return null;
        try {
          return await getPlatformBridge().parseTextGrid(bytes);
        } catch {
          return null;
        }
      },

      async readItemAudioBytes(itemId: string): Promise<Uint8Array | null> {
        const activeTab = getActiveTabRecord();
        if (!activeTab || activeTab.kind !== 'corpus' || !activeTab.corpus) return null;
        const item = activeTab.corpus.itemMap[itemId];
        if (!item) return null;
        const adapter = getCorpusAdapter(activeTab.corpus.projectId);
        if (!adapter) return null;
        return adapter.readFileIfExists(item.audioRelPath);
      },

      resolveItemNativePaths(itemId: string): { tgPath: string | null; audioPath: string | null } {
        const activeTab = getActiveTabRecord();
        if (!activeTab || activeTab.kind !== 'corpus' || !activeTab.corpus) {
          return { tgPath: null, audioPath: null };
        }
        const item = activeTab.corpus.itemMap[itemId];
        if (!item) return { tgPath: null, audioPath: null };
        const adapter = getCorpusAdapter(activeTab.corpus.projectId);
        if (!adapter) return { tgPath: null, audioPath: null };
        return {
          tgPath: adapter.resolveNativePath(item.tgRelPath),
          audioPath: adapter.resolveNativePath(item.audioRelPath)
        };
      }
    },

    storage: {
      getSetting<T>(key: string, fallback: T): T {
        return getPluginSetting(pluginId, key, fallback);
      },
      setSetting<T>(key: string, value: T): void {
        setPluginSetting(pluginId, key, value);
      },
      removeSetting(key: string): void {
        removePluginSetting(pluginId, key);
      },
      blobs: blobStorage
    },

    jobs: {
      runJob<T>(
        title: string,
        fn: (jobCtx: PluginJobRunContext) => Promise<T>
      ): PluginJobHandle<T> {
        const jobId = `job_${Date.now().toString(36)}_${nextJobSeq++}`;
        const controller = new AbortController();
        activeJobControllers.set(jobId, { pluginId, controller });

        const initialJob: PluginJob = {
          id: jobId,
          pluginId,
          pluginName: manifest.shortTitle || manifest.name,
          title,
          stage: '准备中…',
          status: 'running',
          startedAt: Date.now()
        };

        usePluginStore.setState((s) => ({
          jobs: [initialJob, ...s.jobs]
        }));

        const report: PluginJobRunContext['report'] = (progress) => {
          usePluginStore.setState((s) => ({
            jobs: s.jobs.map((j) =>
              j.id === jobId && j.status === 'running'
                ? {
                    ...j,
                    stage: progress.stage,
                    ratio:
                      progress.ratio !== undefined && Number.isFinite(progress.ratio)
                        ? Math.max(0, Math.min(1, progress.ratio))
                        : j.ratio,
                    detail: progress.detail !== undefined ? progress.detail : j.detail
                  }
                : j
            )
          }));
        };

        const promise = (async () => {
          try {
            const result = await fn({ jobId, signal: controller.signal, report });
            if (controller.signal.aborted) {
              usePluginStore.setState((s) => ({
                jobs: capFinishedJobs(
                  s.jobs.map((j) =>
                    j.id === jobId
                      ? { ...j, status: 'cancelled', stage: '已取消', finishedAt: Date.now() }
                      : j
                  )
                )
              }));
              throw new DOMException('Job cancelled', 'AbortError');
            }
            usePluginStore.setState((s) => ({
              jobs: capFinishedJobs(
                s.jobs.map((j) =>
                  j.id === jobId
                    ? { ...j, status: 'done', stage: '已完成', ratio: 1, finishedAt: Date.now() }
                    : j
                )
              )
            }));
            return result;
          } catch (err) {
            const aborted =
              controller.signal.aborted ||
              (err instanceof DOMException && err.name === 'AbortError');
            const errMsg = err instanceof Error ? err.message : String(err);
            usePluginStore.setState((s) => ({
              jobs: capFinishedJobs(
                s.jobs.map((j) =>
                  j.id === jobId
                    ? aborted
                      ? { ...j, status: 'cancelled', stage: '已取消', finishedAt: Date.now() }
                      : {
                          ...j,
                          status: 'error',
                          stage: '执行失败',
                          error: errMsg,
                          finishedAt: Date.now()
                        }
                    : j
                )
              )
            }));
            throw err;
          } finally {
            activeJobControllers.delete(jobId);
          }
        })();

        return {
          jobId,
          promise,
          cancel: () => usePluginStore.getState().cancelJob(jobId)
        };
      },

      listJobs(): PluginJob[] {
        return usePluginStore.getState().jobs.filter((j) => j.pluginId === pluginId);
      },

      cancelJob(jobId: string): void {
        const entry = activeJobControllers.get(jobId);
        if (entry && entry.pluginId === pluginId) {
          usePluginStore.getState().cancelJob(jobId);
        }
      }
    },

    models: (() => {
      const assertModelsRead = (): void => {
        if (!manifest.permissions.includes('models:read')) {
          throw new Error(`插件「${pluginId}」缺少权限：models:read`);
        }
      };
      const assertModelsWrite = (): void => {
        if (!manifest.permissions.includes('models:write')) {
          throw new Error(`插件「${pluginId}」缺少权限：models:write`);
        }
      };
      const readSnapshot = (): PluginModelsSnapshot => {
        const s = useModelProfileStore.getState();
        return {
          hydrated: s.hydrated,
          profiles: [...s.profiles],
          activeSegId: s.activeSegId,
          activeVadId: s.activeVadId,
          busy: s.busy
        };
      };

      return {
        getSnapshot(): PluginModelsSnapshot {
          assertModelsRead();
          return readSnapshot();
        },

        listProfiles(kind?: ModelKind): CustomModelProfile[] {
          assertModelsRead();
          const list = useModelProfileStore.getState().profiles;
          return kind ? list.filter((p) => p.kind === kind) : [...list];
        },

        getActiveIds(): { segId: string | null; vadId: string | null } {
          assertModelsRead();
          const s = useModelProfileStore.getState();
          return { segId: s.activeSegId, vadId: s.activeVadId };
        },

        onDidChange(cb: (snapshot: PluginModelsSnapshot) => void): Disposable {
          assertModelsRead();
          const unsubscribe = useModelProfileStore.subscribe((state, prev) => {
            if (
              state.hydrated !== prev.hydrated ||
              state.profiles !== prev.profiles ||
              state.activeSegId !== prev.activeSegId ||
              state.activeVadId !== prev.activeVadId ||
              state.busy !== prev.busy
            ) {
              try {
                cb({
                  hydrated: state.hydrated,
                  profiles: [...state.profiles],
                  activeSegId: state.activeSegId,
                  activeVadId: state.activeVadId,
                  busy: state.busy
                });
              } catch {
                // Isolate plugin subscriber exceptions
              }
            }
          });
          const disposable: Disposable = {
            dispose() {
              unsubscribe();
              pluginDisposables.get(pluginId)?.delete(disposable);
            }
          };
          addPluginDisposable(pluginId, disposable);
          return disposable;
        },

        async hydrate(): Promise<void> {
          assertModelsRead();
          await useModelProfileStore.getState().hydrate();
        },

        async readProfileBytes(id: string): Promise<Uint8Array | null> {
          assertModelsRead();
          return useModelProfileStore.getState().readProfileBytes(id);
        },

        async saveAndActivateProfile(
          input: SaveCustomModelProfileInput
        ): Promise<CustomModelProfile> {
          assertModelsWrite();
          return useModelProfileStore.getState().saveAndActivateProfile(input);
        },

        async activateProfile(id: string): Promise<void> {
          assertModelsWrite();
          await useModelProfileStore.getState().activateProfile(id);
        },

        async resetToBuiltin(kind: ModelKind): Promise<void> {
          assertModelsWrite();
          await useModelProfileStore.getState().resetToBuiltin(kind);
        },

        async deleteProfile(id: string): Promise<void> {
          assertModelsWrite();
          await useModelProfileStore.getState().deleteProfile(id);
        },

        async renameProfile(id: string, name: string): Promise<void> {
          assertModelsWrite();
          await useModelProfileStore.getState().renameProfile(id, name);
        },

        async importTgnnBytes(
          bytes: Uint8Array,
          fallbackName: string,
          options?: { activate?: boolean }
        ): Promise<CustomModelProfile> {
          assertModelsWrite();
          return useModelProfileStore.getState().importTgnnBytes(bytes, fallbackName, options);
        }
      };
    })(),

    ui: {
      showToast(message: string, isError = false, action: ToastAction | null = null): void {
        useEditorStore.getState().showToast(message, isError, action);
      },

      jumpToTime(sec: number, tierIndex?: number): void {
        const editor = useEditorStore.getState();
        const { tg, viewDomain } = editor;
        if (!Number.isFinite(sec)) return;
        const clamped = Math.max(tg.xmin, Math.min(tg.xmax, sec));
        editor.setPlaybackTime(clamped, true);

        if (viewDomain && (clamped < viewDomain.min || clamped > viewDomain.max)) {
          const span = Math.max(0.05, viewDomain.max - viewDomain.min);
          const half = span / 2;
          let nextMin = clamped - half;
          let nextMax = clamped + half;
          if (nextMin < tg.xmin) {
            nextMin = tg.xmin;
            nextMax = Math.min(tg.xmax, nextMin + span);
          } else if (nextMax > tg.xmax) {
            nextMax = tg.xmax;
            nextMin = Math.max(tg.xmin, nextMax - span);
          }
          editor.setViewDomain({ min: nextMin, max: nextMax });
        }

        if (
          tierIndex !== undefined &&
          Number.isInteger(tierIndex) &&
          tierIndex >= 0 &&
          tierIndex < tg.tiers.length
        ) {
          const tier = tg.tiers[tierIndex];
          if (tier.kind === 'intervalTier') {
            const idx = tier.intervals.findIndex(
              (iv) => clamped >= iv.xmin - 1e-6 && clamped <= iv.xmax + 1e-6
            );
            if (idx >= 0) {
              editor.setSelection({ kind: 'interval', tierIndex, itemIndex: idx });
              return;
            }
          }
          editor.setSelection({ kind: 'tier', tierIndex });
        }
      },

      async openExternalUrl(url: string): Promise<void> {
        await getPlatformBridge().openExternalUrl(url);
      },

      openPluginPanel(section?: string): void {
        const editor = useEditorStore.getState();
        editor.setSidebarTab('plugins');
        editor.setSidebarOpen(true);
        const store = usePluginStore.getState();
        store.openPluginPanel(pluginId);
        if (section) {
          store.requestPluginSidebarFocus(pluginId, section);
        }
      }
    } as PluginContext['ui'] & { openPluginPanel: (section?: string) => void },

    get capabilities(): HostCapabilities {
      return usePluginStore.getState().capabilities;
    }
  };

  pluginContexts.set(pluginId, ctx);
  return ctx;
}

// ============================================================================
// Zustand Store: usePluginStore
// ============================================================================

export interface PluginSidebarFocusRequest {
  pluginId: string;
  section: string;
  seq: number;
}

export interface PluginStoreState {
  initialized: boolean;
  capabilities: HostCapabilities;
  plugins: Record<string, PluginRuntimeEntry>;
  pluginOrder: string[];
  enabledIds: string[];
  pinnedIds: string[];
  ribbonTabIds: string[];
  activePluginId: string | null;
  inPlaceSettingsPluginId: string | null;
  pendingSidebarFocus: PluginSidebarFocusRequest | null;
  jobs: PluginJob[];
  lastError: string | null;

  init: () => Promise<void>;
  rehydrateLocalPluginsFromStorage: () => Promise<void>;
  enablePlugin: (pluginId: string) => Promise<{ ok: boolean; error?: string }>;
  disablePlugin: (pluginId: string) => Promise<void>;
  togglePluginEnabled: (pluginId: string) => Promise<{ ok: boolean; error?: string }>;
  pinPlugin: (pluginId: string) => PinPluginResult;
  unpinPlugin: (pluginId: string) => void;
  togglePinPlugin: (pluginId: string) => PinPluginResult;
  reorderPinned: (fromIndex: number, toIndex: number) => void;
  setPluginRibbonTabVisible: (pluginId: string, visible: boolean) => void;
  togglePluginRibbonTab: (pluginId: string) => void;
  requestPluginSidebarFocus: (pluginId: string, section: string) => void;
  clearPendingSidebarFocus: (pluginId?: string) => void;
  setActivePluginId: (pluginId: string | null) => void;
  openPluginPanel: (pluginId: string) => void;
  openPluginHub: () => void;
  setInPlaceSettingsPluginId: (pluginId: string | null) => void;
  toggleInPlaceSettings: (pluginId: string) => void;
  importLocalPluginFromFiles: (
    files: FileList | File[]
  ) => Promise<{ ok: boolean; pluginId?: string; error?: string }>;
  importLocalPluginFromZip: (
    bytes: Uint8Array,
    originPath?: string
  ) => Promise<{ ok: boolean; pluginId?: string; error?: string }>;
  importLocalPluginNativeFile: () => Promise<{
    ok: boolean;
    pluginId?: string;
    cancelled?: boolean;
    error?: string;
  }>;
  importLocalPluginNativeFolder: () => Promise<{
    ok: boolean;
    pluginId?: string;
    cancelled?: boolean;
    error?: string;
  }>;
  trustAndEnableLocalPlugin: (pluginId: string) => Promise<{ ok: boolean; error?: string }>;
  reloadLocalPlugin: (
    pluginId: string,
    updatedBundle?: ParsedLocalPluginBundle
  ) => Promise<{ ok: boolean; trustState?: LocalPluginTrustState; error?: string }>;
  uninstallLocalPlugin: (pluginId: string) => Promise<void>;
  cancelJob: (jobId: string) => void;
  dismissJob: (jobId: string) => void;
  clearFinishedJobs: () => void;
}

/** Built-in plugin IDs shipped prior to `knownBuiltinIds` tracking (Phase 1/2). */
const LEGACY_KNOWN_BUILTIN_IDS: readonly string[] = ['tgrid.mandarin-pinyin-ipa'];

function resolveKnownBuiltinIds(savedPrefs: {
  enabledIds: string[];
  knownBuiltinIds?: string[];
}): Set<string> {
  if (savedPrefs.knownBuiltinIds !== undefined) {
    return new Set<string>(savedPrefs.knownBuiltinIds);
  }
  return new Set<string>([...savedPrefs.enabledIds, ...LEGACY_KNOWN_BUILTIN_IDS]);
}

function persistCurrentPrefs(
  state: Pick<PluginStoreState, 'enabledIds' | 'pinnedIds' | 'ribbonTabIds' | 'activePluginId'>
): void {
  savePluginHostPrefs({
    enabledIds: state.enabledIds,
    pinnedIds: state.pinnedIds,
    lastActivePluginId: state.activePluginId,
    knownBuiltinIds: Array.from(builtinRegistry.keys()),
    ribbonTabIds: state.ribbonTabIds,
    knownRibbonPluginIds: collectKnownRibbonPluginIds()
  });
}

function buildRuntimeEntryForBuiltin(
  reg: RegisteredBuiltin,
  caps: HostCapabilities,
  enabled: boolean,
  pinned: boolean,
  ribbonVisible: boolean,
  activated: boolean,
  loadError?: string
): PluginRuntimeEntry {
  const { manifest } = reg.plugin;
  const hasRibbonTab = hasPluginRibbonTab(manifest);
  return {
    id: manifest.id,
    manifest,
    source: 'builtin',
    enabled,
    pinned,
    hasRibbonTab,
    ribbonVisible: hasRibbonTab && enabled && ribbonVisible,
    activated,
    platformSupported: manifest.platforms.includes(caps.platform),
    trustState: 'trusted',
    ...(loadError ? { loadError } : {})
  };
}

function buildRuntimeEntryForLocal(
  record: LocalPluginRecord,
  caps: HostCapabilities,
  enabled: boolean,
  pinned: boolean,
  ribbonVisible: boolean,
  activated: boolean
): PluginRuntimeEntry {
  const hasRibbonTab = hasPluginRibbonTab(record.manifest);
  return {
    id: record.id,
    manifest: record.manifest,
    source: 'local',
    enabled,
    pinned,
    hasRibbonTab,
    ribbonVisible: hasRibbonTab && enabled && ribbonVisible,
    activated,
    platformSupported: record.manifest.platforms.includes(caps.platform),
    trustState: record.trustState,
    ...(record.loadError ? { loadError: record.loadError } : {}),
    ...(record.originPath ? { originPath: record.originPath } : {}),
    installedAt: record.installedAt
  };
}

async function activatePluginInternal(pluginId: string): Promise<{ ok: boolean; error?: string }> {
  const builtin = builtinRegistry.get(pluginId);
  if (builtin) {
    const ctx = pluginContexts.get(pluginId) ?? createScopedPluginContext(pluginId, builtin.plugin.manifest);
    try {
      await builtin.plugin.activate?.(ctx);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      disposePluginResources(pluginId);
      return { ok: false, error: msg || '内置插件激活失败' };
    }
  }

  const localRec = localRecordRegistry.get(pluginId);
  if (localRec) {
    if (localRec.trustState !== 'trusted') {
      return { ok: false, error: '该本地插件尚未获得信任授权，请先点击「信任并启用」' };
    }
    const ctx = pluginContexts.get(pluginId) ?? createScopedPluginContext(pluginId, localRec.manifest);
    const res = await activateLocalPluginRuntime(localRec, ctx);
    if (!res.ok) {
      disposePluginResources(pluginId);
      const updatedRec: LocalPluginRecord = { ...localRec, loadError: res.error };
      localRecordRegistry.set(pluginId, updatedRec);
      await saveLocalPluginRecord(updatedRec);
      return { ok: false, error: res.error };
    }
    if (localRec.loadError) {
      const cleanRec: LocalPluginRecord = { ...localRec, loadError: undefined };
      localRecordRegistry.set(pluginId, cleanRec);
      await saveLocalPluginRecord(cleanRec);
    }
    return { ok: true };
  }

  return { ok: false, error: `未找到插件：${pluginId}` };
}

async function deactivatePluginInternal(pluginId: string): Promise<void> {
  // Cancel any in-flight background jobs owned by this plugin
  for (const [jobId, info] of Array.from(activeJobControllers.entries())) {
    if (info.pluginId === pluginId) {
      usePluginStore.getState().cancelJob(jobId);
    }
  }

  const builtin = builtinRegistry.get(pluginId);
  if (builtin) {
    try {
      await builtin.plugin.deactivate?.();
    } catch {
      // ignore deactivation error
    }
    disposePluginResources(pluginId);
    return;
  }

  if (localRecordRegistry.has(pluginId)) {
    await deactivateLocalPluginRuntime(pluginId);
    disposePluginResources(pluginId);
  }
}

async function installParsedLocalBundle(
  bundle: ParsedLocalPluginBundle
): Promise<{ ok: boolean; pluginId?: string; error?: string }> {
  const id = bundle.manifest.id;
  if (builtinRegistry.has(id)) {
    return { ok: false, error: `插件 ID「${id}」与内置插件冲突，无法覆盖内置插件` };
  }

  const existing = localRecordRegistry.get(id);
  const { trustState, trustedPermissions } = resolveLocalPluginTrustState(existing, bundle.manifest);
  const now = Date.now();

  const record: LocalPluginRecord = {
    id,
    manifest: bundle.manifest,
    sourceCode: bundle.sourceCode,
    cssText: bundle.cssText,
    originPath: bundle.originPath ?? existing?.originPath,
    trustState,
    trustedPermissions,
    loadError: undefined,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now
  };

  // If previously enabled and still trusted (no expanded permissions), reload cleanly.
  const state = usePluginStore.getState();
  const wasEnabled = state.enabledIds.includes(id);
  if (wasEnabled) {
    await deactivatePluginInternal(id);
  }

  localRecordRegistry.set(id, record);
  await saveLocalPluginRecord(record);

  let nextEnabled = state.enabledIds;
  let nextPinned = state.pinnedIds;
  let nextRibbonTabIds = state.ribbonTabIds;
  let activated = false;
  let loadError: string | undefined;

  const hasRibbon = hasPluginRibbonTab(record.manifest);

  if (trustState === 'trusted' && wasEnabled) {
    const act = await activatePluginInternal(id);
    if (act.ok) {
      activated = true;
    } else {
      loadError = act.error;
      record.loadError = loadError;
      localRecordRegistry.set(id, record);
      await saveLocalPluginRecord(record);
    }
  } else if (trustState === 'pending-trust') {
    nextEnabled = nextEnabled.filter((x) => x !== id);
    nextPinned = nextPinned.filter((x) => x !== id);
    resetEditorRibbonTabIfPlugin(id);
  }

  if (!hasRibbon) {
    nextRibbonTabIds = nextRibbonTabIds.filter((x) => x !== id);
    resetEditorRibbonTabIfPlugin(id);
  } else if (nextEnabled.includes(id)) {
    if (
      record.manifest.contributes?.ribbonTab?.defaultVisible === true &&
      !knownRibbonPluginIds.has(id) &&
      !nextRibbonTabIds.includes(id)
    ) {
      nextRibbonTabIds = [...nextRibbonTabIds, id];
    }
    knownRibbonPluginIds.add(id);
  }

  usePluginStore.setState((s) => {
    const nextOrder = s.pluginOrder.includes(id) ? s.pluginOrder : [...s.pluginOrder, id];
    const nextEntry = buildRuntimeEntryForLocal(
      record,
      s.capabilities,
      nextEnabled.includes(id),
      nextPinned.includes(id),
      nextRibbonTabIds.includes(id),
      activated
    );
    const nextActive =
      s.activePluginId === id && !nextEnabled.includes(id) ? null : s.activePluginId;
    const nextState = {
      plugins: { ...s.plugins, [id]: nextEntry },
      pluginOrder: nextOrder,
      enabledIds: nextEnabled,
      pinnedIds: nextPinned,
      ribbonTabIds: nextRibbonTabIds,
      activePluginId: nextActive,
      lastError: loadError ?? null
    };
    persistCurrentPrefs({
      enabledIds: nextState.enabledIds,
      pinnedIds: nextState.pinnedIds,
      ribbonTabIds: nextState.ribbonTabIds,
      activePluginId: nextState.activePluginId
    });
    return nextState;
  });

  return { ok: true, pluginId: id };
}

export const usePluginStore = create<PluginStoreState>((set, get) => ({
  initialized: false,
  capabilities: detectHostCapabilities(),
  plugins: {},
  pluginOrder: [],
  enabledIds: [],
  pinnedIds: [],
  ribbonTabIds: [],
  activePluginId: null,
  inPlaceSettingsPluginId: null,
  pendingSidebarFocus: null,
  jobs: [],
  lastError: null,

  init: async () => {
    if (get().initialized) return;
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const idbOk = await probePluginIndexedDb();
      const caps: HostCapabilities = {
        ...detectHostCapabilities(),
        hasIndexedDb: idbOk
      };

      try {
        await useModelProfileStore.getState().hydrate();
      } catch {
        // Model hydration failure must never prevent plugin host startup
      }

      const hasSaved = hasSavedHostPrefs();
      const savedPrefs = loadPluginHostPrefs();
      const localRecords = await loadAllLocalPluginRecords();
      localRecordRegistry.clear();
      for (const rec of localRecords) {
        if (rec && rec.id && !builtinRegistry.has(rec.id)) {
          localRecordRegistry.set(rec.id, rec);
        }
      }

      const initialEnabled = new Set<string>(savedPrefs.enabledIds);
      const initialPinned: string[] = [];

      if (!hasSaved) {
        for (const [id, reg] of builtinRegistry.entries()) {
          if (reg.defaultEnabled) initialEnabled.add(id);
          if (reg.defaultEnabled && reg.defaultPinned && initialPinned.length < MAX_PINNED_PLUGINS) {
            initialPinned.push(id);
          }
        }
      } else {
        for (const id of savedPrefs.pinnedIds) {
          if (
            initialEnabled.has(id) &&
            (builtinRegistry.has(id) || localRecordRegistry.has(id)) &&
            !initialPinned.includes(id) &&
            initialPinned.length < MAX_PINNED_PLUGINS
          ) {
            initialPinned.push(id);
          }
        }

        // Apply defaults once for newly shipped built-in plugins not yet recorded in knownBuiltinIds
        const knownBuiltins = resolveKnownBuiltinIds(savedPrefs);
        for (const [id, reg] of builtinRegistry.entries()) {
          if (knownBuiltins.has(id) || initialEnabled.has(id)) continue;
          if (reg.defaultEnabled) {
            initialEnabled.add(id);
            if (
              reg.defaultPinned &&
              !initialPinned.includes(id) &&
              initialPinned.length < MAX_PINNED_PLUGINS
            ) {
              initialPinned.push(id);
            }
          }
        }
      }

      // Remove enabled IDs that no longer exist or are untrusted local plugins
      const validEnabledIds: string[] = [];
      for (const id of initialEnabled) {
        if (builtinRegistry.has(id)) {
          validEnabledIds.push(id);
        } else {
          const rec = localRecordRegistry.get(id);
          if (rec && rec.trustState === 'trusted') {
            validEnabledIds.push(id);
          }
        }
      }

      const pluginsMap: Record<string, PluginRuntimeEntry> = {};
      const order: string[] = [];

      knownRibbonPluginIds.clear();
      if (savedPrefs.knownRibbonPluginIds) {
        for (const id of savedPrefs.knownRibbonPluginIds) {
          knownRibbonPluginIds.add(id);
        }
      }

      const initialRibbonTabIds: string[] = [];
      for (const id of savedPrefs.ribbonTabIds ?? []) {
        const builtin = builtinRegistry.get(id);
        const local = localRecordRegistry.get(id);
        const manifest = builtin?.plugin.manifest ?? local?.manifest;
        if (manifest && hasPluginRibbonTab(manifest) && !initialRibbonTabIds.includes(id)) {
          initialRibbonTabIds.push(id);
        }
      }

      for (const [id, reg] of builtinRegistry.entries()) {
        if (!hasPluginRibbonTab(reg.plugin.manifest)) continue;
        if (
          validEnabledIds.includes(id) &&
          reg.plugin.manifest.contributes?.ribbonTab?.defaultVisible === true &&
          !knownRibbonPluginIds.has(id) &&
          !initialRibbonTabIds.includes(id)
        ) {
          initialRibbonTabIds.push(id);
        }
        knownRibbonPluginIds.add(id);
      }

      for (const [id, rec] of localRecordRegistry.entries()) {
        if (!hasPluginRibbonTab(rec.manifest)) continue;
        if (
          validEnabledIds.includes(id) &&
          rec.manifest.contributes?.ribbonTab?.defaultVisible === true &&
          !knownRibbonPluginIds.has(id) &&
          !initialRibbonTabIds.includes(id)
        ) {
          initialRibbonTabIds.push(id);
        }
        knownRibbonPluginIds.add(id);
      }

      for (const [id, reg] of builtinRegistry.entries()) {
        order.push(id);
        const isEnabled = validEnabledIds.includes(id);
        const isPinned = initialPinned.includes(id);
        const isRibbonVisible = initialRibbonTabIds.includes(id);
        pluginsMap[id] = buildRuntimeEntryForBuiltin(
          reg,
          caps,
          isEnabled,
          isPinned,
          isRibbonVisible,
          false
        );
      }

      for (const [id, rec] of localRecordRegistry.entries()) {
        order.push(id);
        const isEnabled = validEnabledIds.includes(id);
        const isPinned = initialPinned.includes(id);
        const isRibbonVisible = initialRibbonTabIds.includes(id);
        pluginsMap[id] = buildRuntimeEntryForLocal(
          rec,
          caps,
          isEnabled,
          isPinned,
          isRibbonVisible,
          false
        );
      }

      const lastActive =
        savedPrefs.lastActivePluginId && validEnabledIds.includes(savedPrefs.lastActivePluginId)
          ? savedPrefs.lastActivePluginId
          : null;

      set({
        initialized: true,
        capabilities: caps,
        plugins: pluginsMap,
        pluginOrder: order,
        enabledIds: validEnabledIds,
        pinnedIds: initialPinned,
        ribbonTabIds: initialRibbonTabIds,
        activePluginId: lastActive
      });

      // Activate enabled plugins cleanly (isolating errors per plugin)
      for (const id of validEnabledIds) {
        const entry = get().plugins[id];
        if (!entry || !entry.platformSupported) continue;
        const res = await activatePluginInternal(id);
        if (!res.ok) {
          resetEditorRibbonTabIfPlugin(id);
        }
        set((s) => {
          const cur = s.plugins[id];
          if (!cur) return s;
          if (res.ok) {
            return {
              plugins: {
                ...s.plugins,
                [id]: {
                  ...cur,
                  activated: true,
                  loadError: undefined
                }
              }
            };
          }
          return {
            enabledIds: s.enabledIds.filter((x) => x !== id),
            pinnedIds: s.pinnedIds.filter((x) => x !== id),
            ribbonTabIds: s.ribbonTabIds.filter((x) => x !== id),
            activePluginId: s.activePluginId === id ? null : s.activePluginId,
            plugins: {
              ...s.plugins,
              [id]: {
                ...cur,
                enabled: false,
                pinned: false,
                ribbonVisible: false,
                activated: false,
                loadError: res.error
              }
            }
          };
        });
      }

      persistCurrentPrefs(get());
    })();

    try {
      await initPromise;
    } finally {
      initPromise = null;
    }
  },

  rehydrateLocalPluginsFromStorage: async () => {
    const curState = get();
    if (!curState.initialized) {
      await curState.init();
      return;
    }

    const hasSaved = hasSavedHostPrefs();
    const savedPrefs = loadPluginHostPrefs();
    const storedLocals = await loadAllLocalPluginRecords();
    const storedMap = new Map<string, LocalPluginRecord>();
    for (const rec of storedLocals) {
      if (rec && typeof rec.id === 'string' && !builtinRegistry.has(rec.id)) {
        storedMap.set(rec.id, rec);
      }
    }

    if (hasSaved && savedPrefs.knownRibbonPluginIds) {
      knownRibbonPluginIds.clear();
      for (const id of savedPrefs.knownRibbonPluginIds) {
        knownRibbonPluginIds.add(id);
      }
    }

    const candidateEnabledIds = hasSaved ? savedPrefs.enabledIds : curState.enabledIds;
    const desiredEnabledSet = new Set<string>();
    for (const id of candidateEnabledIds) {
      if (builtinRegistry.has(id)) {
        desiredEnabledSet.add(id);
      } else {
        const rec = storedMap.get(id);
        if (rec && rec.trustState === 'trusted') {
          desiredEnabledSet.add(id);
        }
      }
    }

    // Deactivate builtins that were enabled before but are now disabled in restored prefs
    for (const [id] of builtinRegistry.entries()) {
      const wasActive = curState.plugins[id]?.enabled || curState.plugins[id]?.activated;
      if (wasActive && !desiredEnabledSet.has(id)) {
        await deactivatePluginInternal(id);
        resetEditorRibbonTabIfPlugin(id);
      }
    }

    // Deactivate removed, untrusted, or now-disabled local plugins
    for (const oldId of Array.from(localRecordRegistry.keys())) {
      const nextRec = storedMap.get(oldId);
      if (!nextRec || nextRec.trustState !== 'trusted' || !desiredEnabledSet.has(oldId)) {
        await deactivatePluginInternal(oldId);
        resetEditorRibbonTabIfPlugin(oldId);
      }
    }

    localRecordRegistry.clear();
    for (const [id, rec] of storedMap.entries()) {
      localRecordRegistry.set(id, rec);
    }

    const caps = curState.capabilities;
    let nextEnabledIds = Array.from(desiredEnabledSet);
    const candidatePinnedIds = hasSaved ? savedPrefs.pinnedIds : curState.pinnedIds;
    let nextPinnedIds = candidatePinnedIds
      .filter((id) => nextEnabledIds.includes(id))
      .slice(0, MAX_PINNED_PLUGINS);

    const candidateRibbonTabIds =
      hasSaved && savedPrefs.ribbonTabIds !== undefined
        ? savedPrefs.ribbonTabIds
        : curState.ribbonTabIds;
    let nextRibbonTabIds = candidateRibbonTabIds.filter((id) => {
      const builtin = builtinRegistry.get(id);
      if (builtin) return hasPluginRibbonTab(builtin.plugin.manifest);
      const rec = localRecordRegistry.get(id);
      return Boolean(rec && hasPluginRibbonTab(rec.manifest));
    });

    // Activate any newly enabled plugins cleanly
    const activatedIds = new Set<string>();
    const loadErrors = new Map<string, string>();
    for (const id of [...nextEnabledIds]) {
      const prevEntry = curState.plugins[id];
      const builtin = builtinRegistry.get(id);
      const local = localRecordRegistry.get(id);
      const manifest = builtin?.plugin.manifest ?? local?.manifest;
      if (!manifest || !manifest.platforms.includes(caps.platform)) continue;
      if (prevEntry?.activated && prevEntry.enabled) {
        activatedIds.add(id);
        continue;
      }
      const res = await activatePluginInternal(id);
      if (res.ok) {
        activatedIds.add(id);
      } else {
        if (res.error) loadErrors.set(id, res.error);
        nextEnabledIds = nextEnabledIds.filter((x) => x !== id);
        nextPinnedIds = nextPinnedIds.filter((x) => x !== id);
        nextRibbonTabIds = nextRibbonTabIds.filter((x) => x !== id);
        resetEditorRibbonTabIfPlugin(id);
      }
    }

    const nextPlugins: Record<string, PluginRuntimeEntry> = {};
    const nextOrder: string[] = [];

    for (const [id, reg] of builtinRegistry.entries()) {
      nextOrder.push(id);
      if (hasPluginRibbonTab(reg.plugin.manifest)) {
        knownRibbonPluginIds.add(id);
      }
      const isEnabled = nextEnabledIds.includes(id);
      const isPinned = nextPinnedIds.includes(id);
      const isRibbonVisible = nextRibbonTabIds.includes(id);
      nextPlugins[id] = buildRuntimeEntryForBuiltin(
        reg,
        caps,
        isEnabled,
        isPinned,
        isRibbonVisible,
        isEnabled && activatedIds.has(id),
        loadErrors.get(id)
      );
    }

    for (const [id, rec] of localRecordRegistry.entries()) {
      nextOrder.push(id);
      if (hasPluginRibbonTab(rec.manifest)) {
        knownRibbonPluginIds.add(id);
      }
      const isEnabled = nextEnabledIds.includes(id) && rec.trustState === 'trusted';
      const isPinned = nextPinnedIds.includes(id);
      const isRibbonVisible = nextRibbonTabIds.includes(id);
      const effectiveRec = loadErrors.has(id)
        ? { ...rec, loadError: loadErrors.get(id) }
        : rec;
      nextPlugins[id] = buildRuntimeEntryForLocal(
        effectiveRec,
        caps,
        isEnabled,
        isPinned,
        isRibbonVisible,
        isEnabled && activatedIds.has(id)
      );
    }

    const candidateActiveId = hasSaved
      ? (savedPrefs.lastActivePluginId ?? curState.activePluginId)
      : curState.activePluginId;
    const nextActiveId =
      candidateActiveId && nextPlugins[candidateActiveId]?.enabled ? candidateActiveId : null;

    set({
      plugins: nextPlugins,
      pluginOrder: nextOrder,
      enabledIds: nextEnabledIds,
      pinnedIds: nextPinnedIds,
      ribbonTabIds: nextRibbonTabIds,
      activePluginId: nextActiveId
    });
    persistCurrentPrefs(get());
  },

  enablePlugin: async (pluginId) => {
    const cur = get().plugins[pluginId];
    if (!cur) {
      return { ok: false, error: `未找到插件：${pluginId}` };
    }
    if (cur.source === 'local' && cur.trustState !== 'trusted') {
      return { ok: false, error: '该本地插件尚未获得信任授权，请先点击「信任并启用」' };
    }
    if (!cur.platformSupported) {
      return { ok: false, error: `插件「${cur.manifest.name}」不支持当前运行环境` };
    }

    const res = await activatePluginInternal(pluginId);
    set((s) => {
      const existing = s.plugins[pluginId];
      if (!existing) return s;
      const nextEnabled = res.ok
        ? s.enabledIds.includes(pluginId)
          ? s.enabledIds
          : [...s.enabledIds, pluginId]
        : s.enabledIds.filter((id) => id !== pluginId);
      let nextRibbonTabIds = s.ribbonTabIds;
      if (res.ok && existing.hasRibbonTab) {
        if (
          existing.manifest.contributes?.ribbonTab?.defaultVisible === true &&
          !knownRibbonPluginIds.has(pluginId) &&
          !nextRibbonTabIds.includes(pluginId)
        ) {
          nextRibbonTabIds = [...nextRibbonTabIds, pluginId];
        }
        knownRibbonPluginIds.add(pluginId);
      }
      const nextState = {
        enabledIds: nextEnabled,
        ribbonTabIds: nextRibbonTabIds,
        plugins: {
          ...s.plugins,
          [pluginId]: {
            ...existing,
            enabled: res.ok,
            ribbonVisible: res.ok && existing.hasRibbonTab && nextRibbonTabIds.includes(pluginId),
            activated: res.ok,
            loadError: res.ok ? undefined : res.error
          }
        },
        lastError: res.ok ? null : (res.error ?? '插件启用失败')
      };
      persistCurrentPrefs({
        enabledIds: nextState.enabledIds,
        pinnedIds: s.pinnedIds,
        ribbonTabIds: nextState.ribbonTabIds,
        activePluginId: s.activePluginId
      });
      return nextState;
    });

    return res;
  },

  disablePlugin: async (pluginId) => {
    const cur = get().plugins[pluginId];
    if (!cur) return;
    await deactivatePluginInternal(pluginId);
    resetEditorRibbonTabIfPlugin(pluginId);

    set((s) => {
      const existing = s.plugins[pluginId];
      if (!existing) return s;
      const nextEnabled = s.enabledIds.filter((id) => id !== pluginId);
      const nextPinned = s.pinnedIds.filter((id) => id !== pluginId);
      const nextActive = s.activePluginId === pluginId ? null : s.activePluginId;
      const nextSettings =
        s.inPlaceSettingsPluginId === pluginId ? null : s.inPlaceSettingsPluginId;
      const nextState = {
        enabledIds: nextEnabled,
        pinnedIds: nextPinned,
        ribbonTabIds: s.ribbonTabIds,
        activePluginId: nextActive,
        inPlaceSettingsPluginId: nextSettings,
        plugins: {
          ...s.plugins,
          [pluginId]: {
            ...existing,
            enabled: false,
            pinned: false,
            ribbonVisible: false,
            activated: false
          }
        }
      };
      persistCurrentPrefs(nextState);
      return nextState;
    });
  },

  togglePluginEnabled: async (pluginId) => {
    const cur = get().plugins[pluginId];
    if (!cur) return { ok: false, error: `未找到插件：${pluginId}` };
    if (cur.enabled) {
      await get().disablePlugin(pluginId);
      return { ok: true };
    }
    return get().enablePlugin(pluginId);
  },

  pinPlugin: (pluginId) => {
    const s = get();
    const entry = s.plugins[pluginId];
    if (!entry) return { ok: false, reason: 'not-found' };
    if (s.pinnedIds.includes(pluginId)) return { ok: false, reason: 'already-pinned' };
    if (!entry.enabled) return { ok: false, reason: 'not-enabled' };
    if (s.pinnedIds.length >= MAX_PINNED_PLUGINS) {
      return { ok: false, reason: 'max-pinned' };
    }

    const nextPinned = [...s.pinnedIds, pluginId];
    set({
      pinnedIds: nextPinned,
      plugins: {
        ...s.plugins,
        [pluginId]: { ...entry, pinned: true }
      }
    });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: nextPinned,
      ribbonTabIds: s.ribbonTabIds,
      activePluginId: s.activePluginId
    });
    return { ok: true };
  },

  unpinPlugin: (pluginId) => {
    const s = get();
    if (!s.pinnedIds.includes(pluginId)) return;
    const nextPinned = s.pinnedIds.filter((id) => id !== pluginId);
    const entry = s.plugins[pluginId];
    set({
      pinnedIds: nextPinned,
      ...(entry
        ? {
            plugins: {
              ...s.plugins,
              [pluginId]: { ...entry, pinned: false }
            }
          }
        : {})
    });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: nextPinned,
      ribbonTabIds: s.ribbonTabIds,
      activePluginId: s.activePluginId
    });
  },

  togglePinPlugin: (pluginId) => {
    const s = get();
    if (s.pinnedIds.includes(pluginId)) {
      s.unpinPlugin(pluginId);
      return { ok: true };
    }
    return s.pinPlugin(pluginId);
  },

  reorderPinned: (fromIndex, toIndex) => {
    const s = get();
    const list = [...s.pinnedIds];
    if (
      fromIndex < 0 ||
      fromIndex >= list.length ||
      toIndex < 0 ||
      toIndex >= list.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    set({ pinnedIds: list });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: list,
      ribbonTabIds: s.ribbonTabIds,
      activePluginId: s.activePluginId
    });
  },

  setPluginRibbonTabVisible: (pluginId, visible) => {
    const s = get();
    const entry = s.plugins[pluginId];
    if (!entry || !entry.hasRibbonTab) return;
    const nextRibbonTabIds = visible
      ? s.ribbonTabIds.includes(pluginId)
        ? s.ribbonTabIds
        : [...s.ribbonTabIds, pluginId]
      : s.ribbonTabIds.filter((id) => id !== pluginId);
    knownRibbonPluginIds.add(pluginId);
    if (!visible) {
      resetEditorRibbonTabIfPlugin(pluginId);
    }
    set({
      ribbonTabIds: nextRibbonTabIds,
      plugins: {
        ...s.plugins,
        [pluginId]: {
          ...entry,
          ribbonVisible: visible && entry.enabled
        }
      }
    });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: s.pinnedIds,
      ribbonTabIds: nextRibbonTabIds,
      activePluginId: s.activePluginId
    });
  },

  togglePluginRibbonTab: (pluginId) => {
    const entry = get().plugins[pluginId];
    if (!entry || !entry.hasRibbonTab) return;
    get().setPluginRibbonTabVisible(pluginId, !entry.ribbonVisible);
  },

  requestPluginSidebarFocus: (pluginId, section) => {
    set({
      pendingSidebarFocus: {
        pluginId,
        section,
        seq: nextSidebarFocusSeq++
      }
    });
  },

  clearPendingSidebarFocus: (pluginId) => {
    set((s) => {
      if (!s.pendingSidebarFocus) return s;
      if (pluginId && s.pendingSidebarFocus.pluginId !== pluginId) return s;
      return { pendingSidebarFocus: null };
    });
  },

  setActivePluginId: (pluginId) => {
    const s = get();
    const resolved = pluginId && s.plugins[pluginId]?.enabled ? pluginId : null;
    set({
      activePluginId: resolved,
      inPlaceSettingsPluginId:
        resolved && s.inPlaceSettingsPluginId === resolved ? s.inPlaceSettingsPluginId : null
    });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: s.pinnedIds,
      ribbonTabIds: s.ribbonTabIds,
      activePluginId: resolved
    });
  },

  openPluginPanel: (pluginId) => {
    const s = get();
    if (!s.plugins[pluginId]?.enabled) return;
    set({
      activePluginId: pluginId,
      inPlaceSettingsPluginId: null
    });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: s.pinnedIds,
      ribbonTabIds: s.ribbonTabIds,
      activePluginId: pluginId
    });
  },

  openPluginHub: () => {
    const s = get();
    set({
      activePluginId: null,
      inPlaceSettingsPluginId: null
    });
    persistCurrentPrefs({
      enabledIds: s.enabledIds,
      pinnedIds: s.pinnedIds,
      ribbonTabIds: s.ribbonTabIds,
      activePluginId: null
    });
  },

  setInPlaceSettingsPluginId: (pluginId) => {
    set({ inPlaceSettingsPluginId: pluginId });
  },

  toggleInPlaceSettings: (pluginId) => {
    set((s) => ({
      inPlaceSettingsPluginId: s.inPlaceSettingsPluginId === pluginId ? null : pluginId
    }));
  },

  importLocalPluginFromFiles: async (files) => {
    try {
      const bundle = await parseLocalPluginFileList(files);
      return await installParsedLocalBundle(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ lastError: msg });
      return { ok: false, error: msg };
    }
  },

  importLocalPluginFromZip: async (bytes, originPath) => {
    try {
      const bundle = await parseLocalPluginZip(bytes, originPath);
      return await installParsedLocalBundle(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ lastError: msg });
      return { ok: false, error: msg };
    }
  },

  importLocalPluginNativeFile: async () => {
    try {
      const bundle = await pickLocalPluginFileNative();
      if (!bundle) return { ok: false, cancelled: true };
      return await installParsedLocalBundle(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ lastError: msg });
      return { ok: false, error: msg };
    }
  },

  importLocalPluginNativeFolder: async () => {
    try {
      const bundle = await pickLocalPluginFolderNative();
      if (!bundle) return { ok: false, cancelled: true };
      return await installParsedLocalBundle(bundle);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ lastError: msg });
      return { ok: false, error: msg };
    }
  },

  trustAndEnableLocalPlugin: async (pluginId) => {
    const rec = localRecordRegistry.get(pluginId);
    if (!rec) {
      return { ok: false, error: `未找到本地插件：${pluginId}` };
    }
    const trustedRecord: LocalPluginRecord = {
      ...rec,
      trustState: 'trusted',
      trustedPermissions: [...rec.manifest.permissions],
      loadError: undefined,
      updatedAt: Date.now()
    };
    localRecordRegistry.set(pluginId, trustedRecord);
    await saveLocalPluginRecord(trustedRecord);

    set((s) => {
      const entry = s.plugins[pluginId];
      if (!entry) return s;
      return {
        plugins: {
          ...s.plugins,
          [pluginId]: {
            ...entry,
            trustState: 'trusted',
            loadError: undefined
          }
        }
      };
    });

    return get().enablePlugin(pluginId);
  },

  reloadLocalPlugin: async (pluginId, updatedBundle) => {
    const existing = localRecordRegistry.get(pluginId);
    if (!existing) {
      return { ok: false, error: `未找到本地插件：${pluginId}` };
    }

    try {
      let bundle = updatedBundle ?? null;
      if (!bundle) {
        bundle = await reloadLocalPluginBundleFromOrigin(existing);
      }

      if (bundle) {
        if (bundle.manifest.id !== pluginId) {
          return {
            ok: false,
            error: `重载包的插件 ID（${bundle.manifest.id}）与原插件（${pluginId}）不一致`
          };
        }
        const installed = await installParsedLocalBundle(bundle);
        if (!installed.ok) return { ok: false, error: installed.error };
        const nextRec = localRecordRegistry.get(pluginId);
        return { ok: true, trustState: nextRec?.trustState ?? 'pending-trust' };
      }

      // No disk origin (e.g. Web / Singlefile): hot-reload from stored sourceCode
      const wasEnabled = get().enabledIds.includes(pluginId);
      await deactivatePluginInternal(pluginId);
      if (wasEnabled && existing.trustState === 'trusted') {
        const res = await activatePluginInternal(pluginId);
        set((s) => {
          const entry = s.plugins[pluginId];
          if (!entry) return s;
          return {
            plugins: {
              ...s.plugins,
              [pluginId]: {
                ...entry,
                activated: res.ok,
                loadError: res.ok ? undefined : res.error
              }
            }
          };
        });
        if (!res.ok) return { ok: false, trustState: existing.trustState, error: res.error };
      }
      return { ok: true, trustState: existing.trustState };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  },

  uninstallLocalPlugin: async (pluginId) => {
    if (!localRecordRegistry.has(pluginId)) return;
    await deactivatePluginInternal(pluginId);
    resetEditorRibbonTabIfPlugin(pluginId);
    localRecordRegistry.delete(pluginId);
    knownRibbonPluginIds.delete(pluginId);
    PluginComponentRegistry.unregisterPanelComponent(pluginId);
    PluginComponentRegistry.unregisterRibbonComponent(pluginId);
    await deleteLocalPluginRecord(pluginId);
    await deleteAllPluginBlobs(pluginId);
    clearPluginSettings(pluginId);

    set((s) => {
      const nextPlugins = { ...s.plugins };
      delete nextPlugins[pluginId];
      const nextOrder = s.pluginOrder.filter((id) => id !== pluginId);
      const nextEnabled = s.enabledIds.filter((id) => id !== pluginId);
      const nextPinned = s.pinnedIds.filter((id) => id !== pluginId);
      const nextRibbonTabIds = s.ribbonTabIds.filter((id) => id !== pluginId);
      const nextActive = s.activePluginId === pluginId ? null : s.activePluginId;
      const nextSettings =
        s.inPlaceSettingsPluginId === pluginId ? null : s.inPlaceSettingsPluginId;
      const nextFocus =
        s.pendingSidebarFocus?.pluginId === pluginId ? null : s.pendingSidebarFocus;
      const nextState = {
        plugins: nextPlugins,
        pluginOrder: nextOrder,
        enabledIds: nextEnabled,
        pinnedIds: nextPinned,
        ribbonTabIds: nextRibbonTabIds,
        activePluginId: nextActive,
        inPlaceSettingsPluginId: nextSettings,
        pendingSidebarFocus: nextFocus,
        jobs: s.jobs.filter((j) => j.pluginId !== pluginId)
      };
      persistCurrentPrefs(nextState);
      return nextState;
    });
  },

  cancelJob: (jobId) => {
    const entry = activeJobControllers.get(jobId);
    if (entry) {
      try {
        entry.controller.abort();
      } catch {
        // ignore
      }
      activeJobControllers.delete(jobId);
    }
    set((s) => ({
      jobs: capFinishedJobs(
        s.jobs.map((j) =>
          j.id === jobId && j.status === 'running'
            ? { ...j, status: 'cancelled', stage: '已取消', finishedAt: Date.now() }
            : j
        )
      )
    }));
  },

  dismissJob: (jobId) => {
    set((s) => ({
      jobs: s.jobs.filter((j) => j.id !== jobId)
    }));
  },

  clearFinishedJobs: () => {
    set((s) => ({
      jobs: s.jobs.filter((j) => j.status === 'running')
    }));
  }
}));

// ============================================================================
// PluginHost Singleton Facade
// ============================================================================

export class PluginHost {
  registerBuiltinPlugin(
    plugin: TGridPlugin,
    panelComponent?: PluginPanelComponent,
    options?: BuiltinPluginRegistrationOptions
  ): void {
    const id = plugin.manifest.id;
    const reg: RegisteredBuiltin = {
      plugin,
      defaultEnabled: options?.defaultEnabled ?? true,
      defaultPinned: options?.defaultPinned ?? false
    };
    builtinRegistry.set(id, reg);
    if (panelComponent) {
      PluginComponentRegistry.registerPanelComponent(id, panelComponent);
    }

    // If host is already initialized (late registration), sync into store immediately
    const store = usePluginStore.getState();
    if (store.initialized && !store.plugins[id]) {
      const caps = store.capabilities;
      const hasSaved = hasSavedHostPrefs();
      const savedPrefs = hasSaved ? loadPluginHostPrefs() : null;
      const isNewBuiltin =
        !hasSaved ||
        (savedPrefs !== null &&
          !resolveKnownBuiltinIds(savedPrefs).has(id) &&
          !store.enabledIds.includes(id));
      const shouldEnable = isNewBuiltin ? reg.defaultEnabled : store.enabledIds.includes(id);
      const shouldPin =
        shouldEnable &&
        (isNewBuiltin
          ? reg.defaultPinned && store.pinnedIds.length < MAX_PINNED_PLUGINS
          : store.pinnedIds.includes(id));

      const hasRibbon = hasPluginRibbonTab(plugin.manifest);
      const knownRibbon = new Set<string>([
        ...knownRibbonPluginIds,
        ...(savedPrefs?.knownRibbonPluginIds ?? [])
      ]);
      const shouldShowRibbon =
        hasRibbon &&
        shouldEnable &&
        ((plugin.manifest.contributes?.ribbonTab?.defaultVisible === true &&
          !knownRibbon.has(id)) ||
          store.ribbonTabIds.includes(id));
      if (hasRibbon) {
        knownRibbonPluginIds.add(id);
      }

      usePluginStore.setState((s) => {
        const nextEnabled =
          shouldEnable && !s.enabledIds.includes(id) ? [...s.enabledIds, id] : s.enabledIds;
        const nextPinned =
          shouldPin && !s.pinnedIds.includes(id) && s.pinnedIds.length < MAX_PINNED_PLUGINS
            ? [...s.pinnedIds, id]
            : s.pinnedIds;
        const nextRibbonTabIds =
          shouldShowRibbon && !s.ribbonTabIds.includes(id)
            ? [...s.ribbonTabIds, id]
            : s.ribbonTabIds;
        const nextState = {
          pluginOrder: s.pluginOrder.includes(id) ? s.pluginOrder : [...s.pluginOrder, id],
          enabledIds: nextEnabled,
          pinnedIds: nextPinned,
          ribbonTabIds: nextRibbonTabIds,
          plugins: {
            ...s.plugins,
            [id]: buildRuntimeEntryForBuiltin(
              reg,
              caps,
              shouldEnable,
              shouldPin,
              shouldShowRibbon,
              false
            )
          }
        };
        persistCurrentPrefs({
          enabledIds: nextState.enabledIds,
          pinnedIds: nextState.pinnedIds,
          ribbonTabIds: nextState.ribbonTabIds,
          activePluginId: s.activePluginId
        });
        return nextState;
      });

      if (shouldEnable) {
        void usePluginStore.getState().enablePlugin(id);
      }
    }
  }

  registerPanelComponent(pluginId: string, component: PluginPanelComponent): void {
    PluginComponentRegistry.registerPanelComponent(pluginId, component);
  }

  getPanelComponent(pluginId: string): PluginPanelComponent | null {
    return PluginComponentRegistry.getPanelComponent(pluginId);
  }

  registerRibbonComponent(pluginId: string, component: PluginRibbonComponent): void {
    PluginComponentRegistry.registerRibbonComponent(pluginId, component);
  }

  getRibbonComponent(pluginId: string): PluginRibbonComponent | null {
    return PluginComponentRegistry.getRibbonComponent(pluginId);
  }

  getPluginInstance(pluginId: string): TGridPlugin | null {
    const builtin = builtinRegistry.get(pluginId);
    if (builtin) return builtin.plugin;
    return getLoadedLocalPluginInstance(pluginId);
  }

  getLocalPluginRecord(pluginId: string): LocalPluginRecord | null {
    return localRecordRegistry.get(pluginId) ?? null;
  }

  getPluginContext(pluginId: string): PluginContext | null {
    const existing = pluginContexts.get(pluginId);
    if (existing) return existing;
    const entry = usePluginStore.getState().plugins[pluginId];
    if (!entry || !entry.enabled) return null;
    return createScopedPluginContext(pluginId, entry.manifest);
  }

  getCapabilities(): HostCapabilities {
    return usePluginStore.getState().capabilities;
  }

  async init(): Promise<void> {
    await usePluginStore.getState().init();
  }
}

export const pluginHost = new PluginHost();

export {
  getModelBridgeHooks,
  parseTgnnV2Header,
  setModelBridgeHooks,
  useModelProfileStore
};
export type {
  CustomModelProfile,
  CustomModelSummary,
  InspectedTgnnHeader,
  ModelBridgeHooks,
  ModelKind,
  ModelProfileStoreState,
  SaveCustomModelProfileInput
};
