export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_APP_ID = 'tgrid';
export const BACKUP_APP_VERSION = '0.3.0';
export const MANDARIN_PLUGIN_ID = 'tgrid.mandarin-pinyin-ipa';

const PLUGIN_PREFS_KEY = 'tg_plugins_prefs_v1';
const ACTIVE_MODELS_KEY = 'tg_active_models_v1';
const PLUGIN_SETTING_PREFIX = 'tg_plugin:';
const MAX_PINNED_PLUGINS_LIMIT = 3;
const PLUGIN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

/**
 * Volatile, machine-specific, or corpus-draft keys that MUST be excluded from config backups.
 * (Corpus drafts live in separate IndexedDB stores and are also excluded.)
 */
export const EXCLUDED_BACKUP_LOCAL_KEYS = new Set<string>([
  'tg_last_session_v1',
  'tgrid_last_dir_v1',
  'tg_has_opened_v1',
  PLUGIN_PREFS_KEY,
  ACTIVE_MODELS_KEY
]);

const ALLOWED_LOCAL_PREFIXES = ['tg_', 'tgrid_', 'textgrid_'];

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function isBackupableAppSettingKey(key: string): boolean {
  if (!key || EXCLUDED_BACKUP_LOCAL_KEYS.has(key)) return false;
  if (key.startsWith(PLUGIN_SETTING_PREFIX)) return false;
  return ALLOWED_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function sanitizeStringList(raw: unknown, maxLen?: number): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (maxLen !== undefined && out.length >= maxLen) break;
  }
  return out;
}

export function sanitizeBooleanDict(raw: unknown): Record<string, boolean> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    const trimmed = k.trim();
    if (!trimmed || typeof v !== 'boolean') continue;
    out[trimmed] = v;
  }
  return out;
}

function extractTrueKeysFromBooleanDict(raw: unknown, maxLen?: number): string[] {
  const dict = sanitizeBooleanDict(raw);
  const out: string[] = [];
  for (const [k, v] of Object.entries(dict)) {
    if (v === true) {
      out.push(k);
      if (maxLen !== undefined && out.length >= maxLen) break;
    }
  }
  return out;
}

export interface SanitizedPluginPrefsShape {
  enabledIds: string[];
  pinnedIds: string[];
  lastActivePluginId: string | null;
  knownBuiltinIds?: string[];
  ribbonTabIds?: string[];
  knownRibbonPluginIds?: string[];
}

/**
 * Deeply sanitizes `manifest.pluginPrefs`:
 * - Non-plain objects (arrays, primitives, null) safely fall back to `{}` defaults.
 * - Validates string arrays (`enabledIds`, `pinnedIds`, `knownBuiltinIds`, `ribbonTabIds`, `knownRibbonPluginIds`)
 *   and also accepts legacy/custom boolean dictionaries (`enabled`, `pinned`, `ribbonTabs`) without throwing.
 */
export function sanitizePluginPrefs(raw: unknown): SanitizedPluginPrefsShape {
  const obj: Record<string, unknown> = isPlainObject(raw) ? raw : {};

  const enabledIds = Array.isArray(obj.enabledIds)
    ? sanitizeStringList(obj.enabledIds)
    : isPlainObject(obj.enabled)
      ? extractTrueKeysFromBooleanDict(obj.enabled)
      : [];

  const pinnedIds = Array.isArray(obj.pinnedIds)
    ? sanitizeStringList(obj.pinnedIds, MAX_PINNED_PLUGINS_LIMIT)
    : isPlainObject(obj.pinned)
      ? extractTrueKeysFromBooleanDict(obj.pinned, MAX_PINNED_PLUGINS_LIMIT)
      : [];

  const lastActivePluginId =
    typeof obj.lastActivePluginId === 'string' && obj.lastActivePluginId.trim().length > 0
      ? obj.lastActivePluginId.trim()
      : null;

  const knownBuiltinIds = Array.isArray(obj.knownBuiltinIds)
    ? sanitizeStringList(obj.knownBuiltinIds)
    : isPlainObject(obj.knownBuiltins)
      ? extractTrueKeysFromBooleanDict(obj.knownBuiltins)
      : undefined;

  const ribbonTabIds = Array.isArray(obj.ribbonTabIds)
    ? sanitizeStringList(obj.ribbonTabIds)
    : isPlainObject(obj.ribbonTabs)
      ? extractTrueKeysFromBooleanDict(obj.ribbonTabs)
      : undefined;

  const knownRibbonPluginIds = Array.isArray(obj.knownRibbonPluginIds)
    ? sanitizeStringList(obj.knownRibbonPluginIds)
    : isPlainObject(obj.knownRibbonPlugins)
      ? extractTrueKeysFromBooleanDict(obj.knownRibbonPlugins)
      : undefined;

  return {
    enabledIds,
    pinnedIds,
    lastActivePluginId,
    ...(knownBuiltinIds !== undefined ? { knownBuiltinIds } : {}),
    ...(ribbonTabIds !== undefined ? { ribbonTabIds } : {}),
    ...(knownRibbonPluginIds !== undefined ? { knownRibbonPluginIds } : {})
  };
}

export interface SanitizedBackupLocalPluginShape {
  id: string;
  manifest: Record<string, unknown> & { id: string; name: string };
  sourceCode: string;
  cssText?: string;
  installedAt: number;
}

/**
 * Validates structural integrity of `localPlugins[i]` and its `manifest`.
 * Corrupted entries missing a valid `id`, `manifest`, `manifest.id`, or `manifest.name` return `null`.
 */
export function sanitizeBackupLocalPluginEntry(
  raw: unknown
): SanitizedBackupLocalPluginShape | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !PLUGIN_ID_RE.test(id)) return null;
  if (typeof raw.sourceCode !== 'string') return null;

  if (!isPlainObject(raw.manifest)) return null;
  const manifestObj = raw.manifest;
  const manifestId = typeof manifestObj.id === 'string' ? manifestObj.id.trim() : '';
  const manifestName = typeof manifestObj.name === 'string' ? manifestObj.name.trim() : '';
  if (!manifestId || !PLUGIN_ID_RE.test(manifestId) || manifestId !== id) return null;
  if (!manifestName) return null;

  const installedAt =
    typeof raw.installedAt === 'number' && Number.isFinite(raw.installedAt)
      ? raw.installedAt
      : Date.now();

  return {
    id,
    manifest: {
      ...manifestObj,
      id: manifestId,
      name: manifestName
    },
    sourceCode: raw.sourceCode,
    ...(typeof raw.cssText === 'string' && raw.cssText.length > 0
      ? { cssText: raw.cssText }
      : {}),
    installedAt
  };
}

function sanitizeStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

export function countCustomDictEntriesFromPluginSettings(
  pluginSettings: Record<string, string> | undefined
): number {
  if (!pluginSettings || !isPlainObject(pluginSettings)) return 0;
  const raw = pluginSettings[`${PLUGIN_SETTING_PREFIX}${MANDARIN_PLUGIN_ID}:config`];
  if (typeof raw !== 'string' || !raw) return 0;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (isPlainObject(parsed) && isPlainObject(parsed.customDict)) {
      return Object.keys(parsed.customDict).filter((k) => k.trim().length > 0).length;
    }
  } catch {
    // ignore malformed
  }
  return 0;
}

/**
 * Pure helper to merge Mandarin plugin `config` JSON so local customDict words are preserved in merge mode.
 */
export function mergeMandarinPluginConfigJson(
  existingJson: string | null,
  incomingJson: string
): string {
  if (!existingJson) return incomingJson;
  try {
    const prev = JSON.parse(existingJson) as unknown;
    const next = JSON.parse(incomingJson) as unknown;
    if (!isPlainObject(next)) return incomingJson;
    const prevDict: Record<string, string> = {};
    if (isPlainObject(prev) && isPlainObject(prev.customDict)) {
      for (const [k, v] of Object.entries(prev.customDict)) {
        if (typeof v === 'string') prevDict[k] = v;
      }
    }
    const nextDict: Record<string, string> = {};
    if (isPlainObject(next.customDict)) {
      for (const [k, v] of Object.entries(next.customDict)) {
        if (typeof v === 'string') nextDict[k] = v;
      }
    }
    return JSON.stringify({
      ...next,
      customDict: { ...prevDict, ...nextDict }
    });
  } catch {
    return incomingJson;
  }
}

export function isZipSignature(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06)
  );
}

export function validateBackupManifestShape(raw: unknown): {
  app: typeof BACKUP_APP_ID;
  schemaVersion: typeof BACKUP_SCHEMA_VERSION;
  appVersion: string;
  createdAt: number;
  includesSettings: boolean;
  includesAssets: boolean;
  appSettings?: Record<string, string>;
  pluginPrefs?: SanitizedPluginPrefsShape;
  pluginSettings?: Record<string, string>;
  activeModels?: { segId: string | null; vadId: string | null };
  models?: unknown[];
  localPlugins?: SanitizedBackupLocalPluginShape[];
} {
  if (!isPlainObject(raw)) {
    throw new Error('备份文件内容无效，无法识别');
  }
  const obj = raw;
  if (obj.app !== BACKUP_APP_ID) {
    throw new Error('该文件不是 TGrid 备份文件');
  }
  if (obj.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error('备份文件版本不受当前版本支持');
  }
  const createdAt =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
      ? obj.createdAt
      : Date.now();

  const hasPluginPrefsProp =
    Object.prototype.hasOwnProperty.call(obj, 'pluginPrefs') &&
    obj.pluginPrefs !== undefined &&
    obj.pluginPrefs !== null;

  let activeModels: { segId: string | null; vadId: string | null } | undefined;
  if (isPlainObject(obj.activeModels)) {
    activeModels = {
      segId:
        typeof obj.activeModels.segId === 'string' && obj.activeModels.segId.trim().length > 0
          ? obj.activeModels.segId.trim()
          : null,
      vadId:
        typeof obj.activeModels.vadId === 'string' && obj.activeModels.vadId.trim().length > 0
          ? obj.activeModels.vadId.trim()
          : null
    };
  }

  let localPlugins: SanitizedBackupLocalPluginShape[] | undefined;
  if (Array.isArray(obj.localPlugins)) {
    localPlugins = obj.localPlugins
      .map((item) => sanitizeBackupLocalPluginEntry(item))
      .filter((item): item is SanitizedBackupLocalPluginShape => item !== null);
  }

  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : 'unknown',
    createdAt,
    includesSettings: Boolean(obj.includesSettings),
    includesAssets: Boolean(obj.includesAssets),
    appSettings: sanitizeStringRecord(obj.appSettings),
    pluginPrefs: hasPluginPrefsProp ? sanitizePluginPrefs(obj.pluginPrefs) : undefined,
    pluginSettings: sanitizeStringRecord(obj.pluginSettings),
    activeModels,
    models: Array.isArray(obj.models) ? obj.models.filter(isPlainObject) : undefined,
    localPlugins
  };
}
