import { getPlatformBridge } from '../bridge/PlatformBridge';
import type { ZipEntryInput } from '../bridge/types';
import { extractZipEntries } from '../plugins/localLoader';
import {
  ACTIVE_MODELS_STORAGE_KEY,
  useModelProfileStore,
  type CustomModelProfile
} from '../plugins/modelStore';
import {
  MAX_PINNED_PLUGINS,
  PLUGIN_PREFS_STORAGE_KEY,
  PLUGIN_SETTING_PREFIX,
  deleteAllPluginBlobs,
  deleteLocalPluginRecord,
  isPluginIndexedDbAvailable,
  loadAllLocalPluginRecords,
  saveLocalPluginRecord
} from '../plugins/storage';
import { usePluginStore } from '../plugins/host';
import type { LocalPluginRecord, PluginHostPrefs } from '../plugins/types';
import {
  BACKUP_APP_ID,
  BACKUP_APP_VERSION,
  BACKUP_SCHEMA_VERSION,
  EXCLUDED_BACKUP_LOCAL_KEYS,
  MANDARIN_PLUGIN_ID,
  countCustomDictEntriesFromPluginSettings,
  isBackupableAppSettingKey,
  isZipSignature,
  mergeMandarinPluginConfigJson,
  validateBackupManifestShape
} from './backupCore';

export {
  BACKUP_SCHEMA_VERSION,
  EXCLUDED_BACKUP_LOCAL_KEYS,
  countCustomDictEntriesFromPluginSettings,
  isBackupableAppSettingKey,
  mergeMandarinPluginConfigJson
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

let persistRequested = false;

/**
 * Silently asks the browser for persistent storage exemption so IndexedDB
 * (dialect models & local plugins) is less likely to be evicted under disk pressure.
 */
export async function requestPersistentStorageOnce(): Promise<boolean | null> {
  if (persistRequested) {
    try {
      if (typeof navigator !== 'undefined' && navigator.storage?.persisted) {
        return await navigator.storage.persisted();
      }
    } catch {
      return null;
    }
    return null;
  }
  persistRequested = true;
  try {
    if (typeof navigator === 'undefined' || !navigator.storage) return null;
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    return null;
  }
  return null;
}

export interface StorageProtectionStatus {
  persisted: boolean | null;
  indexedDbAvailable: boolean;
  isFileProtocol: boolean;
}

export async function getStorageProtectionStatus(): Promise<StorageProtectionStatus> {
  const isFileProtocol =
    typeof window !== 'undefined' && window.location?.protocol === 'file:';
  const indexedDbAvailable = isPluginIndexedDbAvailable();
  let persisted: boolean | null = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.persisted) {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    persisted = null;
  }
  return { persisted, indexedDbAvailable, isFileProtocol };
}

export interface BackupModelIndexEntry {
  profile: CustomModelProfile;
  fileName: string;
}

export interface BackupLocalPluginEntry {
  id: string;
  manifest: LocalPluginRecord['manifest'];
  sourceCode: string;
  cssText?: string;
  installedAt: number;
}

export interface TGridBackupManifest {
  app: typeof BACKUP_APP_ID;
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  appVersion: string;
  createdAt: number;
  includesSettings: boolean;
  includesAssets: boolean;
  appSettings?: Record<string, string>;
  pluginPrefs?: PluginHostPrefs;
  pluginSettings?: Record<string, string>;
  activeModels?: { segId: string | null; vadId: string | null };
  models?: BackupModelIndexEntry[];
  localPlugins?: BackupLocalPluginEntry[];
}

export interface BackupInventory {
  appSettingsCount: number;
  pluginSettingsCount: number;
  customDictCount: number;
  modelCount: number;
  modelBytes: number;
  localPluginCount: number;
  localPluginBytes: number;
}

export interface CreateBackupOptions {
  includeSettings: boolean;
  includeAssets: boolean;
}

export interface CreatedBackupFile {
  fileName: string;
  bytes: Uint8Array;
  format: 'json' | 'archive';
  mimeType: string;
}

export interface ParsedBackupBundle {
  format: 'json' | 'archive';
  fileName: string;
  createdAt: number;
  appVersion: string;
  includesSettings: boolean;
  includesAssets: boolean;
  appSettingsCount: number;
  pluginSettingsCount: number;
  customDictCount: number;
  modelCount: number;
  modelBytes: number;
  localPluginCount: number;
  manifest: TGridBackupManifest;
  modelFiles: Map<string, Uint8Array>;
}

export type BackupRestoreMode = 'merge' | 'overwrite';

export interface BackupRestoreResult {
  restoredAppSettings: number;
  restoredPluginSettings: number;
  restoredModels: number;
  restoredLocalPlugins: number;
  needsReloadHint: boolean;
}

function safeFileSegment(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned || 'item';
}

function formatBackupDateStamp(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function readLocalStorageSnapshot(): {
  appSettings: Record<string, string>;
  pluginSettings: Record<string, string>;
  pluginPrefs?: PluginHostPrefs;
  activeModels?: { segId: string | null; vadId: string | null };
} {
  const appSettings: Record<string, string> = {};
  const pluginSettings: Record<string, string> = {};
  let pluginPrefs: PluginHostPrefs | undefined;
  let activeModels: { segId: string | null; vadId: string | null } | undefined;

  if (typeof localStorage === 'undefined') {
    return { appSettings, pluginSettings };
  }

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      const val = localStorage.getItem(key);
      if (val === null) continue;
      if (key === PLUGIN_PREFS_STORAGE_KEY) {
        try {
          pluginPrefs = JSON.parse(val) as PluginHostPrefs;
        } catch {
          // ignore
        }
      } else if (key === ACTIVE_MODELS_STORAGE_KEY) {
        try {
          const parsed = JSON.parse(val) as { segId?: unknown; vadId?: unknown };
          activeModels = {
            segId: typeof parsed.segId === 'string' ? parsed.segId : null,
            vadId: typeof parsed.vadId === 'string' ? parsed.vadId : null
          };
        } catch {
          // ignore
        }
      } else if (key.startsWith(PLUGIN_SETTING_PREFIX)) {
        pluginSettings[key] = val;
      } else if (isBackupableAppSettingKey(key)) {
        appSettings[key] = val;
      }
    }
  } catch {
    // ignore storage read errors
  }

  return { appSettings, pluginSettings, pluginPrefs, activeModels };
}

export async function collectBackupInventory(): Promise<BackupInventory> {
  const { appSettings, pluginSettings } = readLocalStorageSnapshot();
  const customDictCount = countCustomDictEntriesFromPluginSettings(pluginSettings);

  const modelStore = useModelProfileStore.getState();
  if (!modelStore.hydrated) {
    await modelStore.hydrate();
  }
  const profiles = useModelProfileStore.getState().profiles;
  const modelBytes = profiles.reduce((acc, p) => acc + (Number.isFinite(p.sizeBytes) ? p.sizeBytes : 0), 0);

  const localPlugins = await loadAllLocalPluginRecords();
  let localPluginBytes = 0;
  for (const rec of localPlugins) {
    localPluginBytes += textEncoder.encode(rec.sourceCode || '').byteLength;
    if (rec.cssText) localPluginBytes += textEncoder.encode(rec.cssText).byteLength;
    if (rec.manifest.iconSvg) localPluginBytes += textEncoder.encode(rec.manifest.iconSvg).byteLength;
  }

  return {
    appSettingsCount: Object.keys(appSettings).length,
    pluginSettingsCount: Object.keys(pluginSettings).length,
    customDictCount,
    modelCount: profiles.length,
    modelBytes,
    localPluginCount: localPlugins.length,
    localPluginBytes
  };
}

export async function createBackupFile(options: CreateBackupOptions): Promise<CreatedBackupFile> {
  if (!options.includeSettings && !options.includeAssets) {
    throw new Error('请至少选择一项需要备份的内容');
  }

  const now = Date.now();
  const dateStamp = formatBackupDateStamp(now);

  const manifest: TGridBackupManifest = {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: BACKUP_APP_VERSION,
    createdAt: now,
    includesSettings: options.includeSettings,
    includesAssets: options.includeAssets
  };

  if (options.includeSettings) {
    const snap = readLocalStorageSnapshot();
    manifest.appSettings = snap.appSettings;
    manifest.pluginSettings = snap.pluginSettings;
    if (snap.pluginPrefs) manifest.pluginPrefs = snap.pluginPrefs;
    if (snap.activeModels) manifest.activeModels = snap.activeModels;
  }

  const zipEntries: ZipEntryInput[] = [];
  let hasBinaryAssets = false;

  if (options.includeAssets) {
    const modelStore = useModelProfileStore.getState();
    if (!modelStore.hydrated) {
      await modelStore.hydrate();
    }
    const profiles = useModelProfileStore.getState().profiles;
    const modelEntries: BackupModelIndexEntry[] = [];

    for (let i = 0; i < profiles.length; i++) {
      const profile = profiles[i];
      const bytes = await useModelProfileStore.getState().readProfileBytes(profile.id);
      if (!bytes || bytes.byteLength === 0) continue;
      const fileName = `models/${String(i + 1).padStart(2, '0')}_${safeFileSegment(profile.id)}.tgnn`;
      modelEntries.push({ profile, fileName });
      zipEntries.push({ name: fileName, data: bytes });
      hasBinaryAssets = true;
    }
    manifest.models = modelEntries;

    const localRecords = await loadAllLocalPluginRecords();
    const localEntries: BackupLocalPluginEntry[] = localRecords.map((rec) => ({
      id: rec.id,
      manifest: rec.manifest,
      sourceCode: rec.sourceCode,
      ...(rec.cssText ? { cssText: rec.cssText } : {}),
      installedAt: rec.installedAt
    }));
    manifest.localPlugins = localEntries;
    if (localEntries.length > 0) {
      hasBinaryAssets = true;
    }
  }

  const manifestJsonBytes = textEncoder.encode(JSON.stringify(manifest, null, 2));

  if (!options.includeAssets || !hasBinaryAssets) {
    return {
      fileName: `tgrid-backup-${dateStamp}.json`,
      bytes: manifestJsonBytes,
      format: 'json',
      mimeType: 'application/json;charset=utf-8'
    };
  }

  const bridge = getPlatformBridge();
  const archiveBytes = await bridge.buildZipStore([
    { name: 'backup.json', data: manifestJsonBytes },
    ...zipEntries
  ]);

  return {
    fileName: `tgrid-backup-${dateStamp}.tgrid-backup`,
    bytes: archiveBytes,
    format: 'archive',
    mimeType: 'application/octet-stream'
  };
}

function validateBackupManifest(raw: unknown): TGridBackupManifest {
  const shaped = validateBackupManifestShape(raw);
  return {
    ...shaped,
    pluginPrefs: shaped.pluginPrefs as PluginHostPrefs | undefined,
    models: shaped.models as BackupModelIndexEntry[] | undefined,
    localPlugins: shaped.localPlugins as BackupLocalPluginEntry[] | undefined
  };
}

export async function inspectBackupBytes(
  bytes: Uint8Array,
  fileName = 'backup'
): Promise<ParsedBackupBundle> {
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('备份文件为空');
  }

  let format: 'json' | 'archive' = 'json';
  let rawManifest: unknown;
  const modelFiles = new Map<string, Uint8Array>();

  if (isZipSignature(bytes)) {
    format = 'archive';
    let entries: Map<string, Uint8Array>;
    try {
      entries = await extractZipEntries(bytes);
    } catch {
      throw new Error('备份文件已损坏或格式不受支持');
    }
    const backupJson = entries.get('backup.json');
    if (!backupJson) {
      throw new Error('备份包内缺少主配置文件，无法恢复');
    }
    try {
      rawManifest = JSON.parse(textDecoder.decode(backupJson));
    } catch {
      throw new Error('备份文件内容损坏，无法解析');
    }
    for (const [k, v] of entries.entries()) {
      if (k !== 'backup.json') {
        modelFiles.set(k, v);
      }
    }
  } else {
    try {
      rawManifest = JSON.parse(textDecoder.decode(bytes));
    } catch {
      throw new Error('无法读取该文件，请选择 TGrid 导出的备份文件');
    }
  }

  const manifest = validateBackupManifest(rawManifest);

  const validModels = (manifest.models ?? []).filter(
    (entry) => entry?.profile?.id && entry.fileName && modelFiles.has(entry.fileName)
  );
  const modelBytes = validModels.reduce((acc, entry) => {
    const b = modelFiles.get(entry.fileName);
    return acc + (b ? b.byteLength : 0);
  }, 0);

  const appSettingsCount = manifest.appSettings
    ? Object.keys(manifest.appSettings).filter(isBackupableAppSettingKey).length
    : 0;
  const pluginSettingsCount = manifest.pluginSettings
    ? Object.keys(manifest.pluginSettings).filter((k) => k.startsWith(PLUGIN_SETTING_PREFIX)).length
    : 0;
  const customDictCount = countCustomDictEntriesFromPluginSettings(manifest.pluginSettings);
  const localPluginCount = (manifest.localPlugins ?? []).filter(
    (p) => p && typeof p.id === 'string' && typeof p.sourceCode === 'string'
  ).length;

  return {
    format,
    fileName,
    createdAt: manifest.createdAt,
    appVersion: manifest.appVersion,
    includesSettings: manifest.includesSettings || appSettingsCount > 0 || pluginSettingsCount > 0,
    includesAssets: manifest.includesAssets || validModels.length > 0 || localPluginCount > 0,
    appSettingsCount,
    pluginSettingsCount,
    customDictCount,
    modelCount: validModels.length,
    modelBytes,
    localPluginCount,
    manifest,
    modelFiles
  };
}

export function mergePluginHostPrefs(
  prev: PluginHostPrefs | null,
  incoming: PluginHostPrefs
): PluginHostPrefs {
  const mergedEnabled = Array.from(
    new Set([...(prev?.enabledIds ?? []), ...(incoming.enabledIds ?? [])])
  );
  const mergedPinned = Array.from(
    new Set([...(prev?.pinnedIds ?? []), ...(incoming.pinnedIds ?? [])])
  ).slice(0, MAX_PINNED_PLUGINS);
  const mergedKnown = Array.from(
    new Set([...(prev?.knownBuiltinIds ?? []), ...(incoming.knownBuiltinIds ?? [])])
  );
  const hasRibbonTabs =
    prev?.ribbonTabIds !== undefined || incoming.ribbonTabIds !== undefined;
  const mergedRibbonTabIds = hasRibbonTabs
    ? Array.from(new Set([...(prev?.ribbonTabIds ?? []), ...(incoming.ribbonTabIds ?? [])]))
    : undefined;
  const hasKnownRibbon =
    prev?.knownRibbonPluginIds !== undefined || incoming.knownRibbonPluginIds !== undefined;
  const mergedKnownRibbonPluginIds = hasKnownRibbon
    ? Array.from(
        new Set([
          ...(prev?.knownRibbonPluginIds ?? []),
          ...(incoming.knownRibbonPluginIds ?? [])
        ])
      )
    : undefined;

  return {
    enabledIds: mergedEnabled,
    pinnedIds: mergedPinned,
    lastActivePluginId: prev?.lastActivePluginId ?? incoming.lastActivePluginId ?? null,
    knownBuiltinIds: mergedKnown,
    ...(mergedRibbonTabIds !== undefined ? { ribbonTabIds: mergedRibbonTabIds } : {}),
    ...(mergedKnownRibbonPluginIds !== undefined
      ? { knownRibbonPluginIds: mergedKnownRibbonPluginIds }
      : {})
  };
}

export async function applyBackupRestore(
  bundle: ParsedBackupBundle,
  mode: BackupRestoreMode
): Promise<BackupRestoreResult> {
  const { manifest, modelFiles } = bundle;
  let restoredAppSettings = 0;
  let restoredPluginSettings = 0;
  let restoredModels = 0;
  let restoredLocalPlugins = 0;

  // 1. Settings & Plugin Configs
  if (bundle.includesSettings && typeof localStorage !== 'undefined') {
    if (mode === 'overwrite') {
      const keysToClear: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (isBackupableAppSettingKey(k) || k.startsWith(PLUGIN_SETTING_PREFIX)) {
          keysToClear.push(k);
        }
      }
      for (const k of keysToClear) {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      }
    }

    if (manifest.appSettings) {
      for (const [k, v] of Object.entries(manifest.appSettings)) {
        if (!isBackupableAppSettingKey(k) || typeof v !== 'string') continue;
        try {
          localStorage.setItem(k, v);
          restoredAppSettings++;
        } catch {
          // ignore quota error
        }
      }
    }

    if (manifest.pluginSettings) {
      const mandarinConfigKey = `${PLUGIN_SETTING_PREFIX}${MANDARIN_PLUGIN_ID}:config`;
      for (const [k, v] of Object.entries(manifest.pluginSettings)) {
        if (!k.startsWith(PLUGIN_SETTING_PREFIX) || typeof v !== 'string') continue;
        try {
          if (mode === 'merge' && k === mandarinConfigKey) {
            const merged = mergeMandarinPluginConfigJson(localStorage.getItem(k), v);
            localStorage.setItem(k, merged);
          } else {
            localStorage.setItem(k, v);
          }
          restoredPluginSettings++;
        } catch {
          // ignore
        }
      }
    }

    if (manifest.pluginPrefs) {
      try {
        if (mode === 'overwrite') {
          localStorage.setItem(PLUGIN_PREFS_STORAGE_KEY, JSON.stringify(manifest.pluginPrefs));
        } else {
          const prevRaw = localStorage.getItem(PLUGIN_PREFS_STORAGE_KEY);
          const prev = prevRaw ? (JSON.parse(prevRaw) as PluginHostPrefs) : null;
          const nextPrefs = mergePluginHostPrefs(prev, manifest.pluginPrefs);
          localStorage.setItem(PLUGIN_PREFS_STORAGE_KEY, JSON.stringify(nextPrefs));
        }
      } catch {
        // ignore
      }
    }
  }

  // 2. Dialect Models & Local Plugins
  if (bundle.includesAssets) {
    const modelStore = useModelProfileStore.getState();
    if (!modelStore.hydrated) {
      await modelStore.hydrate();
    }

    if (mode === 'overwrite') {
      const existingModels = [...useModelProfileStore.getState().profiles];
      for (const p of existingModels) {
        await useModelProfileStore.getState().deleteProfile(p.id);
      }
      const existingLocal = await loadAllLocalPluginRecords();
      for (const rec of existingLocal) {
        await deleteLocalPluginRecord(rec.id);
        await deleteAllPluginBlobs(rec.id);
      }
    }

    const existingNames = new Set(useModelProfileStore.getState().profiles.map((p) => p.name));
    const existingIds = new Set(useModelProfileStore.getState().profiles.map((p) => p.id));

    for (const entry of manifest.models ?? []) {
      if (!entry?.profile?.id || !entry.fileName) continue;
      const bytes = modelFiles.get(entry.fileName);
      if (!bytes || bytes.byteLength === 0) continue;

      if (mode === 'merge' && existingIds.has(entry.profile.id)) {
        // Skip duplicate model ID in merge mode to keep repeated restores idempotent
        continue;
      }

      const targetName =
        mode === 'merge' && existingNames.has(entry.profile.name)
          ? `${entry.profile.name}（恢复）`
          : entry.profile.name;

      try {
        await useModelProfileStore
          .getState()
          .restoreModelProfile({ ...entry.profile, name: targetName }, bytes);
        existingIds.add(entry.profile.id);
        existingNames.add(targetName);
        restoredModels++;
      } catch {
        // Skip invalid/corrupted model entry without failing whole restore
      }
    }

    const existingLocalRecords = await loadAllLocalPluginRecords();
    const existingLocalMap = new Map(existingLocalRecords.map((r) => [r.id, r]));

    for (const entry of manifest.localPlugins ?? []) {
      if (!entry || typeof entry.id !== 'string' || typeof entry.sourceCode !== 'string') continue;
      if (mode === 'merge' && existingLocalMap.has(entry.id)) {
        continue;
      }
      // Security: always require user confirmation before executing restored third-party code
      const record: LocalPluginRecord = {
        id: entry.id,
        manifest: { ...entry.manifest, source: 'local' },
        sourceCode: entry.sourceCode,
        ...(entry.cssText ? { cssText: entry.cssText } : {}),
        trustState: 'pending-trust',
        trustedPermissions: [],
        installedAt: typeof entry.installedAt === 'number' ? entry.installedAt : Date.now()
      };
      await saveLocalPluginRecord(record);
      restoredLocalPlugins++;
    }
  }

  // 3. Restore active model selection cleanly (respecting merge vs overwrite semantics)
  if (manifest.activeModels && (bundle.includesAssets || bundle.includesSettings)) {
    const modelStore = useModelProfileStore.getState();
    if (!modelStore.hydrated) {
      await modelStore.hydrate();
    }
    const profileById = new Map(
      useModelProfileStore.getState().profiles.map((p) => [p.id, p])
    );
    const { segId, vadId } = manifest.activeModels;

    if (mode === 'overwrite') {
      if (segId && profileById.get(segId)?.kind === 'seg') {
        try {
          await useModelProfileStore.getState().activateProfile(segId);
        } catch {
          // ignore bridge activation error
        }
      } else if (useModelProfileStore.getState().activeSegId !== null) {
        try {
          await useModelProfileStore.getState().resetToBuiltin('seg');
        } catch {
          // ignore
        }
      }

      if (vadId && profileById.get(vadId)?.kind === 'vad') {
        try {
          await useModelProfileStore.getState().activateProfile(vadId);
        } catch {
          // ignore bridge activation error
        }
      } else if (useModelProfileStore.getState().activeVadId !== null) {
        try {
          await useModelProfileStore.getState().resetToBuiltin('vad');
        } catch {
          // ignore
        }
      }
    } else {
      // Merge mode: only activate backup's active model when current active is built-in (null)
      if (
        useModelProfileStore.getState().activeSegId === null &&
        segId &&
        profileById.get(segId)?.kind === 'seg'
      ) {
        try {
          await useModelProfileStore.getState().activateProfile(segId);
        } catch {
          // ignore
        }
      }
      if (
        useModelProfileStore.getState().activeVadId === null &&
        vadId &&
        profileById.get(vadId)?.kind === 'vad'
      ) {
        try {
          await useModelProfileStore.getState().activateProfile(vadId);
        } catch {
          // ignore
        }
      }
    }
  }

  if (restoredPluginSettings > 0 && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tgrid-plugin-setting-changed', { detail: {} }));
  }

  // Re-hydrate model & plugin stores so changes take effect immediately
  await useModelProfileStore.getState().hydrate();
  await usePluginStore.getState().rehydrateLocalPluginsFromStorage();
  void requestPersistentStorageOnce();

  return {
    restoredAppSettings,
    restoredPluginSettings,
    restoredModels,
    restoredLocalPlugins,
    needsReloadHint: restoredAppSettings > 0 || restoredPluginSettings > 0
  };
}
