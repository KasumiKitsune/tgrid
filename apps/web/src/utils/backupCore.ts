export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_APP_ID = 'tgrid';
export const BACKUP_APP_VERSION = '0.2.1';
export const MANDARIN_PLUGIN_ID = 'tgrid.mandarin-pinyin-ipa';

const PLUGIN_PREFS_KEY = 'tg_plugins_prefs_v1';
const ACTIVE_MODELS_KEY = 'tg_active_models_v1';
const PLUGIN_SETTING_PREFIX = 'tg_plugin:';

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

export function isBackupableAppSettingKey(key: string): boolean {
  if (!key || EXCLUDED_BACKUP_LOCAL_KEYS.has(key)) return false;
  if (key.startsWith(PLUGIN_SETTING_PREFIX)) return false;
  return ALLOWED_LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function countCustomDictEntriesFromPluginSettings(
  pluginSettings: Record<string, string> | undefined
): number {
  if (!pluginSettings) return 0;
  const raw = pluginSettings[`${PLUGIN_SETTING_PREFIX}${MANDARIN_PLUGIN_ID}:config`];
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { customDict?: Record<string, unknown> };
    if (parsed && parsed.customDict && typeof parsed.customDict === 'object') {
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
    const prev = JSON.parse(existingJson) as Record<string, unknown>;
    const next = JSON.parse(incomingJson) as Record<string, unknown>;
    const prevDict =
      prev && prev.customDict && typeof prev.customDict === 'object'
        ? (prev.customDict as Record<string, string>)
        : {};
    const nextDict =
      next && next.customDict && typeof next.customDict === 'object'
        ? (next.customDict as Record<string, string>)
        : {};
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
  pluginPrefs?: unknown;
  pluginSettings?: Record<string, string>;
  activeModels?: { segId: string | null; vadId: string | null };
  models?: unknown[];
  localPlugins?: unknown[];
} {
  if (!raw || typeof raw !== 'object') {
    throw new Error('备份文件内容无效，无法识别');
  }
  const obj = raw as Record<string, unknown>;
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
  return {
    app: BACKUP_APP_ID,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : 'unknown',
    createdAt,
    includesSettings: Boolean(obj.includesSettings),
    includesAssets: Boolean(obj.includesAssets),
    appSettings:
      obj.appSettings && typeof obj.appSettings === 'object'
        ? (obj.appSettings as Record<string, string>)
        : undefined,
    pluginPrefs: obj.pluginPrefs && typeof obj.pluginPrefs === 'object' ? obj.pluginPrefs : undefined,
    pluginSettings:
      obj.pluginSettings && typeof obj.pluginSettings === 'object'
        ? (obj.pluginSettings as Record<string, string>)
        : undefined,
    activeModels:
      obj.activeModels && typeof obj.activeModels === 'object'
        ? (obj.activeModels as { segId: string | null; vadId: string | null })
        : undefined,
    models: Array.isArray(obj.models) ? obj.models : undefined,
    localPlugins: Array.isArray(obj.localPlugins) ? obj.localPlugins : undefined
  };
}
