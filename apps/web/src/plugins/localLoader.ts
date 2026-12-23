import type { IconName } from '@tgrid/icons';
import { Inflate } from 'fflate';
import { getPlatformBridge, isTauriRuntime } from '../bridge/PlatformBridge';
import {
  ALL_PLUGIN_PERMISSIONS,
  type LocalPluginRecord,
  type LocalPluginTrustState,
  type PluginContext,
  type PluginContributes,
  type PluginManifest,
  type PluginPermission,
  type PluginRibbonTabContribution,
  type PluginSettingField,
  type RuntimeTarget,
  type TGridPlugin
} from './types';

const VALID_PLATFORMS = new Set<RuntimeTarget>(['web', 'singlefile', 'desktop']);
const VALID_PERMISSIONS = new Set<PluginPermission>(ALL_PLUGIN_PERMISSIONS);
const PLUGIN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

const textDecoder = new TextDecoder('utf-8');

export interface ParsedLocalPluginBundle {
  manifest: PluginManifest;
  sourceCode: string;
  cssText?: string;
  originPath?: string;
  /** True when reloaded directly from the managed install directory so we do not clobber user files there. */
  fromManagedDir?: boolean;
}

export function isArchiveOrSingleFilePath(path?: string): boolean {
  if (!path) return false;
  return /\.(?:tgplugin|zip|m?js)$/i.test(path.trim());
}

export function buildManagedPluginManifestJson(
  manifest: PluginManifest,
  hasCss: boolean,
  hasIconSvg: boolean
): string {
  const out: Record<string, unknown> = {
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    shortTitle: manifest.shortTitle,
    description: manifest.description,
    ...(manifest.author ? { author: manifest.author } : {}),
    ...(manifest.badgeChar ? { badgeChar: manifest.badgeChar } : {}),
    ...(manifest.icon ? { icon: manifest.icon } : {}),
    ...(hasIconSvg ? { iconFile: 'icon.svg' } : {}),
    main: 'main.js',
    ...(hasCss ? { style: 'style.css' } : {}),
    platforms: [...manifest.platforms],
    permissions: [...manifest.permissions],
    ...(manifest.settingsSchema ? { settingsSchema: manifest.settingsSchema } : {}),
    ...(manifest.contributes ? { contributes: manifest.contributes } : {})
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}

export async function syncLocalPluginToManagedDir(
  record: Pick<LocalPluginRecord, 'id' | 'manifest' | 'sourceCode' | 'cssText'>,
  overwrite: boolean
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const bridge = getPlatformBridge();
  if (typeof bridge.syncManagedPluginDir !== 'function') return null;
  const hasCss = Boolean(record.cssText && record.cssText.length > 0);
  const iconSvg =
    typeof record.manifest.iconSvg === 'string' && /<svg\b/i.test(record.manifest.iconSvg)
      ? record.manifest.iconSvg.trim()
      : undefined;
  const manifestJson = buildManagedPluginManifestJson(record.manifest, hasCss, Boolean(iconSvg));
  try {
    return await bridge.syncManagedPluginDir({
      pluginId: record.id,
      manifestJson,
      sourceCode: record.sourceCode,
      cssText: hasCss ? record.cssText : undefined,
      iconSvg,
      overwrite
    });
  } catch {
    return null;
  }
}

export async function readLocalPluginFromManagedDir(
  pluginId: string
): Promise<ParsedLocalPluginBundle | null> {
  if (!isTauriRuntime()) return null;
  const bridge = getPlatformBridge();
  if (typeof bridge.readManagedPluginDir !== 'function') return null;
  const payload = await bridge.readManagedPluginDir(pluginId);
  if (!payload) return null;

  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(payload.manifestJson);
  } catch (err) {
    throw new Error(
      `manifest.json JSON 解析失败：${err instanceof Error ? err.message : String(err)}`
    );
  }

  let manifest = validatePluginManifest(rawManifest, 'local');
  if (!manifest.iconSvg && payload.iconSvg && /<svg\b/i.test(payload.iconSvg)) {
    manifest = deepFreeze({ ...manifest, iconSvg: payload.iconSvg.trim() });
  }

  return {
    manifest,
    sourceCode: payload.sourceCode,
    cssText: payload.cssText ?? undefined,
    originPath: payload.dirPath,
    fromManagedDir: true
  };
}

export async function removeLocalPluginManagedDir(pluginId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  const bridge = getPlatformBridge();
  if (typeof bridge.removeManagedPluginDir !== 'function') return;
  try {
    await bridge.removeManagedPluginDir(pluginId);
  } catch {
    // Ignore cleanup errors on uninstall
  }
}

export interface LocalRuntimeActivationResult {
  ok: boolean;
  plugin?: TGridPlugin;
  error?: string;
}

interface ActiveLocalRuntime {
  plugin: TGridPlugin;
  styleEl: HTMLStyleElement | null;
}

const activeLocalRuntimes = new Map<string, ActiveLocalRuntime>();

// ============================================================================
// ZIP Extractor (via fflate with strict entry/size/path-traversal guards)
// ============================================================================

export const MAX_ZIP_ENTRY_BYTES = 16 * 1024 * 1024; // 16 MiB per file
export const MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024; // 32 MiB total uncompressed
const MAX_ZIP_ENTRY_COUNT = 128;

export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

function normalizeArchivePath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  if (!cleaned || cleaned.endsWith('/')) return null;
  if (/^[a-zA-Z]:/.test(cleaned)) return null;
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  if (segments.some((seg) => seg === '..' || seg === '.')) return null;
  if (segments[0] === '__MACOSX') return null;
  return segments.join('/');
}

function isOsJunkArchivePath(path: string): boolean {
  const base = (path.split('/').pop() ?? '').toLowerCase();
  return (
    base === '.ds_store' ||
    base === 'thumbs.db' ||
    base === 'desktop.ini' ||
    base.startsWith('._')
  );
}

export function stripSingleRootDirectory(
  entries: Map<string, Uint8Array>
): Map<string, Uint8Array> {
  if (entries.size === 0) return entries;
  const cleaned = new Map<string, Uint8Array>();
  for (const [k, v] of entries.entries()) {
    if (!isOsJunkArchivePath(k)) {
      cleaned.set(k, v);
    }
  }
  if (cleaned.size === 0) return cleaned;
  const paths = Array.from(cleaned.keys());
  if (paths.some((p) => !p.includes('/'))) {
    return cleaned;
  }
  const firstRoot = paths[0].slice(0, paths[0].indexOf('/'));
  if (!firstRoot) return cleaned;
  const prefix = `${firstRoot}/`;
  if (!paths.every((p) => p.startsWith(prefix))) {
    return cleaned;
  }
  const unwrapped = new Map<string, Uint8Array>();
  for (const [k, v] of cleaned.entries()) {
    const nextKey = k.slice(prefix.length);
    if (nextKey) {
      unwrapped.set(nextKey, v);
    }
  }
  return unwrapped;
}

export interface ZipExtractLimits {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
}

const INFLATE_MIN_CHUNK_BYTES = 1024;
const INFLATE_MAX_CHUNK_BYTES = 16 * 1024;

interface ParsedZipEntry {
  normalizedName: string;
  method: number;
  compSize: number;
  uncompSize: number;
  dataStart: number;
  dataEnd: number;
}

function parseAndValidateZipCentralDirectory(
  bytes: Uint8Array,
  maxEntryBytes: number,
  maxTotalBytes: number,
  maxEntries: number
): ParsedZipEntry[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const searchStart = Math.max(0, bytes.byteLength - 65557);
  let eocdOffset = -1;
  for (let i = bytes.byteLength - 22; i >= searchStart; i -= 1) {
    if (
      dv.getUint32(i, true) === 0x06054b50 &&
      i + 22 + dv.getUint16(i + 20, true) === bytes.byteLength
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP 归档缺少有效的中央目录结束记录（EOCD），文件可能已损坏');
  }

  const diskNumber = dv.getUint16(eocdOffset + 4, true);
  const cdStartDisk = dv.getUint16(eocdOffset + 6, true);
  const entryCount = dv.getUint16(eocdOffset + 10, true);
  const cdSize = dv.getUint32(eocdOffset + 12, true);
  const cdOffset = dv.getUint32(eocdOffset + 16, true);

  if (diskNumber !== 0 || cdStartDisk !== 0) {
    throw new Error('不支持分卷 ZIP 归档或目录结构已损坏');
  }
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('不支持 ZIP64 归档或目录结构超出安全上限');
  }
  if (entryCount > maxEntries * 8) {
    throw new Error('ZIP 归档条目数量超出安全上限');
  }

  const cdEnd = cdOffset + cdSize;
  if (cdOffset > eocdOffset || cdEnd > eocdOffset) {
    throw new Error('ZIP 中央目录偏移或长度损坏，超出归档范围');
  }

  let ptr = cdOffset;
  let declaredTotal = 0;
  let validFiles = 0;
  const ranges: Array<{ start: number; end: number }> = [];
  const entries: ParsedZipEntry[] = [];

  for (let idx = 0; idx < entryCount; idx += 1) {
    if (ptr + 46 > cdEnd) {
      throw new Error('ZIP 中央目录记录截断或损坏');
    }
    if (dv.getUint32(ptr, true) !== 0x02014b50) {
      throw new Error('ZIP 中央目录签名损坏');
    }

    const gpFlag = dv.getUint16(ptr + 8, true);
    const method = dv.getUint16(ptr + 10, true);
    const compSize = dv.getUint32(ptr + 20, true);
    const uncompSize = dv.getUint32(ptr + 24, true);
    const nameLen = dv.getUint16(ptr + 28, true);
    const extraLen = dv.getUint16(ptr + 30, true);
    const commentLen = dv.getUint16(ptr + 32, true);
    const localHeaderOffset = dv.getUint32(ptr + 42, true);

    const recordEnd = ptr + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdEnd) {
      throw new Error('ZIP 中央目录条目内容截断或损坏');
    }
    if (
      compSize === 0xffffffff ||
      uncompSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error('不支持 ZIP64 归档条目');
    }

    const rawName = textDecoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr = recordEnd;

    if (localHeaderOffset + 30 > bytes.byteLength || localHeaderOffset + 30 > cdOffset) {
      throw new Error('ZIP 本地文件头偏移超出归档范围或已损坏');
    }
    if (dv.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error('ZIP 本地文件头签名损坏');
    }
    const lfhNameLen = dv.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataStart > bytes.byteLength || dataEnd > bytes.byteLength || dataEnd > cdOffset) {
      throw new Error('ZIP 条目压缩数据范围超出归档长度或与中央目录重叠');
    }
    ranges.push({ start: localHeaderOffset, end: dataEnd });

    const normalizedName = normalizeArchivePath(rawName);
    if (!normalizedName) continue;

    validFiles += 1;
    if (validFiles > maxEntries) {
      throw new Error(`ZIP 归档文件数量超出安全上限（最多 ${maxEntries} 个）`);
    }
    if (uncompSize > maxEntryBytes || (method === 0 && compSize > maxEntryBytes)) {
      throw new Error(
        `ZIP 条目「${normalizedName}」声明解压体积超出单文件上限（${Math.round(maxEntryBytes / (1024 * 1024))} MiB）`
      );
    }
    declaredTotal += uncompSize;
    if (declaredTotal > maxTotalBytes) {
      throw new Error(
        `ZIP 归档总解压体积超出安全上限（${Math.round(maxTotalBytes / (1024 * 1024))} MiB）`
      );
    }
    if ((gpFlag & 0x01) !== 0) {
      throw new Error(`ZIP 条目「${normalizedName}」已加密，不受支持`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`ZIP 条目「${normalizedName}」使用了不受支持的压缩方式（method ${method}）`);
    }
    if (method === 0 && compSize !== uncompSize) {
      throw new Error(
        `ZIP 条目「${normalizedName}」声明解压体积与存储体积不匹配（size mismatch）`
      );
    }

    entries.push({
      normalizedName,
      method,
      compSize,
      uncompSize,
      dataStart,
      dataEnd
    });
  }

  if (ptr !== cdEnd) {
    throw new Error('ZIP 中央目录长度与条目记录不匹配，文件已损坏');
  }

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i].start < ranges[i - 1].end) {
      throw new Error('ZIP 归档存在重叠的条目数据范围（overlap），拒绝解压');
    }
  }

  return entries;
}

function inflateEntryBounded(
  bytes: Uint8Array,
  entry: ParsedZipEntry,
  maxEntryBytes: number,
  maxTotalBytes: number,
  actualTotalBytes: number
): Uint8Array {
  if (entry.compSize === 0) {
    throw new Error(`ZIP 条目「${entry.normalizedName}」压缩数据为空或已损坏`);
  }

  const chunks: Uint8Array[] = [];
  let actualEntryBytes = 0;
  let streamFinished = false;
  let limitOrMismatchError: Error | null = null;

  const inflater = new Inflate();
  inflater.ondata = (chunk, final) => {
    actualEntryBytes += chunk.byteLength;
    if (actualEntryBytes > maxEntryBytes) {
      limitOrMismatchError = new Error(
        `ZIP 条目「${entry.normalizedName}」实际解压体积超出单文件上限（${Math.round(maxEntryBytes / (1024 * 1024))} MiB）`
      );
      throw limitOrMismatchError;
    }
    if (actualTotalBytes + actualEntryBytes > maxTotalBytes) {
      limitOrMismatchError = new Error(
        `ZIP 归档实际总解压体积超出安全上限（${Math.round(maxTotalBytes / (1024 * 1024))} MiB）`
      );
      throw limitOrMismatchError;
    }
    if (actualEntryBytes > entry.uncompSize) {
      limitOrMismatchError = new Error(
        `ZIP 条目「${entry.normalizedName}」实际解压体积超出声明体积（size mismatch）`
      );
      throw limitOrMismatchError;
    }
    if (chunk.byteLength > 0) {
      chunks.push(chunk);
    }
    if (final) {
      streamFinished = true;
    }
  };

  try {
    let offset = entry.dataStart;
    while (offset < entry.dataEnd) {
      const remainingAllowed = Math.max(
        0,
        Math.min(entry.uncompSize, maxEntryBytes, maxTotalBytes - actualTotalBytes) -
          actualEntryBytes
      );
      const sliceBytes = Math.min(
        INFLATE_MAX_CHUNK_BYTES,
        Math.max(INFLATE_MIN_CHUNK_BYTES, Math.floor(remainingAllowed / 1024))
      );
      const nextOffset = Math.min(offset + sliceBytes, entry.dataEnd);
      inflater.push(bytes.subarray(offset, nextOffset), nextOffset === entry.dataEnd);
      offset = nextOffset;
    }
  } catch (err) {
    if (limitOrMismatchError) {
      throw limitOrMismatchError;
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`ZIP 条目「${entry.normalizedName}」解压失败，压缩数据可能已损坏：${detail}`);
  }

  if (!streamFinished) {
    throw new Error(`ZIP 条目「${entry.normalizedName}」压缩流未正常结束，文件已损坏`);
  }
  if (actualEntryBytes !== entry.uncompSize) {
    throw new Error(
      `ZIP 条目「${entry.normalizedName}」实际解压体积（${actualEntryBytes}）与声明体积（${entry.uncompSize}）不匹配（size mismatch）`
    );
  }

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1) {
    return chunks[0];
  }
  const output = new Uint8Array(actualEntryBytes);
  let writeOffset = 0;
  for (const chunk of chunks) {
    output.set(chunk, writeOffset);
    writeOffset += chunk.byteLength;
  }
  return output;
}

/**
 * Extracts all files from a ZIP / .tgplugin archive into a normalized Map<relPath, Uint8Array>.
 * Supports compression method 0 (Store) and 8 (Deflate) via fflate streaming Inflate.
 */
export async function extractZipEntries(
  bytes: Uint8Array,
  limits?: ZipExtractLimits
): Promise<Map<string, Uint8Array>> {
  if (bytes.byteLength < 22) {
    throw new Error('压缩包文件损坏或过小，不是有效的 .tgplugin / .zip 文件');
  }

  const maxEntryBytes = limits?.maxEntryBytes ?? MAX_ZIP_ENTRY_BYTES;
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_ZIP_TOTAL_BYTES;
  const maxEntries = limits?.maxEntries ?? MAX_ZIP_ENTRY_COUNT;

  const parsedEntries = parseAndValidateZipCentralDirectory(
    bytes,
    maxEntryBytes,
    maxTotalBytes,
    maxEntries
  );

  const rawEntries = new Map<string, Uint8Array>();
  let actualTotalBytes = 0;

  for (const entry of parsedEntries) {
    let content: Uint8Array;
    if (entry.method === 0) {
      content = bytes.slice(entry.dataStart, entry.dataEnd);
      if (content.byteLength > maxEntryBytes) {
        throw new Error(
          `ZIP 条目「${entry.normalizedName}」实际解压体积超出单文件上限（${Math.round(maxEntryBytes / (1024 * 1024))} MiB）`
        );
      }
      if (actualTotalBytes + content.byteLength > maxTotalBytes) {
        throw new Error(
          `ZIP 归档实际总解压体积超出安全上限（${Math.round(maxTotalBytes / (1024 * 1024))} MiB）`
        );
      }
      if (content.byteLength !== entry.uncompSize) {
        throw new Error(
          `ZIP 条目「${entry.normalizedName}」实际解压体积与声明体积不匹配（size mismatch）`
        );
      }
    } else {
      content = inflateEntryBounded(
        bytes,
        entry,
        maxEntryBytes,
        maxTotalBytes,
        actualTotalBytes
      );
    }

    actualTotalBytes += content.byteLength;
    rawEntries.set(entry.normalizedName, content);
  }

  return stripSingleRootDirectory(rawEntries);
}

// ============================================================================
// Manifest Validation & Trust State
// ============================================================================

function firstGrapheme(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '插';
  const chars = Array.from(trimmed);
  return chars[0] || '插';
}

function sanitizeSettingsSchema(raw: unknown): PluginSettingField[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PluginSettingField[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    if (typeof f.key !== 'string' || !f.key.trim()) continue;
    if (typeof f.label !== 'string' || !f.label.trim()) continue;
    const type = f.type;
    if (
      type !== 'boolean' &&
      type !== 'string' &&
      type !== 'number' &&
      type !== 'select' &&
      type !== 'textarea'
    ) {
      continue;
    }
    const field: PluginSettingField = {
      key: f.key.trim(),
      label: f.label.trim(),
      type,
      defaultValue:
        typeof f.defaultValue === 'boolean' ||
        typeof f.defaultValue === 'string' ||
        typeof f.defaultValue === 'number'
          ? f.defaultValue
          : type === 'boolean'
            ? false
            : type === 'number'
              ? 0
              : ''
    };
    if (typeof f.description === 'string') field.description = f.description;
    if (typeof f.placeholder === 'string') field.placeholder = f.placeholder;
    if (typeof f.min === 'number' && Number.isFinite(f.min)) field.min = f.min;
    if (typeof f.max === 'number' && Number.isFinite(f.max)) field.max = f.max;
    if (typeof f.step === 'number' && Number.isFinite(f.step)) field.step = f.step;
    if (Array.isArray(f.options)) {
      field.options = f.options
        .filter(
          (o): o is { label: string; value: string } =>
            Boolean(o && typeof o === 'object' && typeof (o as Record<string, unknown>).label === 'string' && typeof (o as Record<string, unknown>).value === 'string')
        )
        .map((o) => ({ label: o.label, value: o.value }));
    }
    out.push(field);
  }
  return out.length > 0 ? out : undefined;
}

function sanitizeRibbonTabContribution(raw: unknown): PluginRibbonTabContribution | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rt = raw as Record<string, unknown>;
  const label = typeof rt.label === 'string' ? rt.label.trim() : '';
  if (!label) return undefined;
  const id = typeof rt.id === 'string' && rt.id.trim() ? rt.id.trim() : 'main';
  const contrib: PluginRibbonTabContribution = { id, label };
  if (typeof rt.defaultVisible === 'boolean') {
    contrib.defaultVisible = rt.defaultVisible;
  }
  if (typeof rt.order === 'number' && Number.isFinite(rt.order)) {
    contrib.order = rt.order;
  }
  return contrib;
}

function sanitizeContributes(raw: unknown): PluginContributes | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const c = raw as Record<string, unknown>;
  const out: PluginContributes = {};
  let hasAny = false;

  if (Array.isArray(c.sidebarPanels)) {
    const panels = c.sidebarPanels
      .filter(
        (p): p is { id: string; title: string; badge?: string } =>
          Boolean(
            p &&
              typeof p === 'object' &&
              typeof (p as Record<string, unknown>).id === 'string' &&
              typeof (p as Record<string, unknown>).title === 'string'
          )
      )
      .map((p) => ({
        id: p.id.trim(),
        title: p.title.trim(),
        ...(typeof p.badge === 'string' && p.badge.trim() ? { badge: p.badge.trim() } : {})
      }))
      .filter((p) => p.id.length > 0 && p.title.length > 0);
    if (panels.length > 0) {
      out.sidebarPanels = panels;
      hasAny = true;
    }
  }

  if (Array.isArray(c.commands)) {
    const cmds = c.commands
      .filter(
        (cmd): cmd is { id: string; title: string; defaultShortcut?: string } =>
          Boolean(
            cmd &&
              typeof cmd === 'object' &&
              typeof (cmd as Record<string, unknown>).id === 'string' &&
              typeof (cmd as Record<string, unknown>).title === 'string'
          )
      )
      .map((cmd) => ({
        id: cmd.id.trim(),
        title: cmd.title.trim(),
        ...(typeof cmd.defaultShortcut === 'string' && cmd.defaultShortcut.trim()
          ? { defaultShortcut: cmd.defaultShortcut.trim() }
          : {})
      }))
      .filter((cmd) => cmd.id.length > 0 && cmd.title.length > 0);
    if (cmds.length > 0) {
      out.commands = cmds;
      hasAny = true;
    }
  }

  if (Array.isArray(c.modelProviders)) {
    const providers = c.modelProviders
      .filter(
        (m): m is { id: string; target: 'vad' | 'seg' } =>
          Boolean(
            m &&
              typeof m === 'object' &&
              typeof (m as Record<string, unknown>).id === 'string' &&
              ((m as Record<string, unknown>).target === 'vad' ||
                (m as Record<string, unknown>).target === 'seg')
          )
      )
      .map((m) => ({ id: m.id.trim(), target: m.target }))
      .filter((m) => m.id.length > 0);
    if (providers.length > 0) {
      out.modelProviders = providers;
      hasAny = true;
    }
  }

  const ribbonTab = sanitizeRibbonTabContribution(c.ribbonTab);
  if (ribbonTab) {
    out.ribbonTab = ribbonTab;
    hasAny = true;
  }

  return hasAny ? out : undefined;
}

export function validatePluginManifest(
  raw: unknown,
  enforcedSource: 'builtin' | 'local' = 'local'
): PluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('manifest.json 必须是 JSON 对象');
  }
  const obj = raw as Record<string, unknown>;

  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id || !PLUGIN_ID_RE.test(id)) {
    throw new Error('插件 manifest.id 无效（需由字母或数字开头，仅含字母/数字/点/下划线/连字符）');
  }

  const version = typeof obj.version === 'string' ? obj.version.trim() : '';
  if (!version) {
    throw new Error(`插件「${id}」缺少有效的 manifest.version`);
  }

  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) {
    throw new Error(`插件「${id}」缺少有效的 manifest.name`);
  }

  const shortTitleRaw = typeof obj.shortTitle === 'string' ? obj.shortTitle.trim() : '';
  const shortTitle = shortTitleRaw || Array.from(name).slice(0, 8).join('');

  const description = typeof obj.description === 'string' ? obj.description.trim() : '';
  const author = typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim() : undefined;

  let platforms: RuntimeTarget[] = ['web', 'singlefile', 'desktop'];
  if (Array.isArray(obj.platforms) && obj.platforms.length > 0) {
    const filtered = obj.platforms.filter(
      (p): p is RuntimeTarget => typeof p === 'string' && VALID_PLATFORMS.has(p as RuntimeTarget)
    );
    if (filtered.length === 0) {
      throw new Error(`插件「${id}」的 manifest.platforms 未包含任何受支持的运行环境`);
    }
    platforms = Array.from(new Set(filtered));
  }

  const permissions: PluginPermission[] = [];
  if (obj.permissions !== undefined) {
    if (!Array.isArray(obj.permissions)) {
      throw new Error(`插件「${id}」的 manifest.permissions 必须是数组`);
    }
    for (const perm of obj.permissions) {
      if (typeof perm !== 'string' || !VALID_PERMISSIONS.has(perm as PluginPermission)) {
        throw new Error(`插件「${id}」声明了未知权限：${String(perm)}`);
      }
      if (!permissions.includes(perm as PluginPermission)) {
        permissions.push(perm as PluginPermission);
      }
    }
  }

  const badgeChar =
    typeof obj.badgeChar === 'string' && obj.badgeChar.trim()
      ? firstGrapheme(obj.badgeChar)
      : firstGrapheme(shortTitle);

  const icon =
    typeof obj.icon === 'string' && obj.icon.trim() && !obj.icon.trim().toLowerCase().endsWith('.svg')
      ? (obj.icon.trim() as IconName)
      : undefined;

  const iconSvg =
    typeof obj.iconSvg === 'string' && /<svg\b/i.test(obj.iconSvg)
      ? obj.iconSvg.trim()
      : undefined;

  const settingsSchema = sanitizeSettingsSchema(obj.settingsSchema);
  const contributes = sanitizeContributes(obj.contributes);

  const manifest: PluginManifest = {
    id,
    version,
    name,
    shortTitle,
    description,
    platforms,
    permissions,
    source: enforcedSource,
    badgeChar,
    ...(author ? { author } : {}),
    ...(icon ? { icon } : {}),
    ...(iconSvg ? { iconSvg } : {}),
    ...(settingsSchema ? { settingsSchema } : {}),
    ...(contributes ? { contributes } : {})
  };

  return deepFreeze(manifest);
}

/**
 * Checks whether a local plugin's permission set expanded compared to previously trusted permissions.
 */
export function hasExpandedPermissions(
  previousPermissions: readonly PluginPermission[],
  nextPermissions: readonly PluginPermission[]
): boolean {
  const prevSet = new Set(previousPermissions);
  return nextPermissions.some((p) => !prevSet.has(p));
}

export type LocalPluginInstallMode = 'import' | 'reload';

export interface ResolveLocalPluginTrustOptions {
  sourceCode: string;
  cssText?: string;
  mode: LocalPluginInstallMode;
}

export function resolveLocalPluginTrustState(
  existing: LocalPluginRecord | undefined,
  nextManifest: PluginManifest,
  options: ResolveLocalPluginTrustOptions
): { trustState: LocalPluginTrustState; trustedPermissions: PluginPermission[] } {
  if (!existing || existing.trustState !== 'trusted') {
    return { trustState: 'pending-trust', trustedPermissions: [] };
  }
  const granted = existing.trustedPermissions ?? existing.manifest.permissions;
  if (!options) {
    return { trustState: 'pending-trust', trustedPermissions: [...granted] };
  }
  const isFreshImportCollision = options.mode === 'import';
  const hasCodeChange = options.sourceCode !== existing.sourceCode;
  const hasCssChange = (options.cssText ?? '') !== (existing.cssText ?? '');
  if (
    isFreshImportCollision ||
    hasCodeChange ||
    hasCssChange ||
    hasExpandedPermissions(granted, nextManifest.permissions)
  ) {
    return { trustState: 'pending-trust', trustedPermissions: [...granted] };
  }
  return { trustState: 'trusted', trustedPermissions: [...granted] };
}

// ============================================================================
// Bundle Parsers (.tgplugin ZIP / Folder FileList / Single .js ESM / Native Dir)
// ============================================================================

function findEntryCaseInsensitive(
  entries: Map<string, Uint8Array>,
  candidates: readonly string[]
): { path: string; bytes: Uint8Array } | null {
  for (const candidate of candidates) {
    const exact = entries.get(candidate);
    if (exact) return { path: candidate, bytes: exact };
  }
  const lowerMap = new Map<string, { path: string; bytes: Uint8Array }>();
  for (const [k, v] of entries.entries()) {
    lowerMap.set(k.toLowerCase(), { path: k, bytes: v });
  }
  for (const candidate of candidates) {
    const found = lowerMap.get(candidate.toLowerCase());
    if (found) return found;
  }
  return null;
}

function parseBundleFromEntryMap(
  entries: Map<string, Uint8Array>,
  originPath?: string
): ParsedLocalPluginBundle {
  const manifestEntry = findEntryCaseInsensitive(entries, ['manifest.json']);
  if (!manifestEntry) {
    throw new Error('插件包内缺少 manifest.json');
  }
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(textDecoder.decode(manifestEntry.bytes));
  } catch (err) {
    throw new Error(`manifest.json JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const rawObj =
    rawManifest && typeof rawManifest === 'object' ? (rawManifest as Record<string, unknown>) : {};
  const customMain = typeof rawObj.main === 'string' ? rawObj.main.replace(/^\.\//, '') : null;
  const entryCandidates = customMain ? [customMain, 'main.js', 'index.js'] : ['main.js', 'index.js'];
  const jsEntry = findEntryCaseInsensitive(entries, entryCandidates);
  if (!jsEntry) {
    throw new Error(`插件包内缺少入口脚本（${entryCandidates.join(' / ')}）`);
  }

  let manifest = validatePluginManifest(rawManifest, 'local');
  const sourceCode = textDecoder.decode(jsEntry.bytes);

  if (!manifest.iconSvg) {
    const customIconFile =
      typeof rawObj.iconFile === 'string'
        ? rawObj.iconFile.replace(/^\.\//, '')
        : typeof rawObj.icon === 'string' && rawObj.icon.trim().toLowerCase().endsWith('.svg')
          ? rawObj.icon.trim().replace(/^\.\//, '')
          : null;
    const iconEntry = findEntryCaseInsensitive(
      entries,
      customIconFile ? [customIconFile, 'icon.svg'] : ['icon.svg']
    );
    if (iconEntry) {
      const svgText = textDecoder.decode(iconEntry.bytes).trim();
      if (/<svg\b/i.test(svgText)) {
        manifest = deepFreeze({ ...manifest, iconSvg: svgText });
      }
    }
  }

  const customStyle = typeof rawObj.style === 'string' ? rawObj.style.replace(/^\.\//, '') : null;
  const cssEntry = findEntryCaseInsensitive(
    entries,
    customStyle ? [customStyle, 'style.css', 'styles.css'] : ['style.css', 'styles.css']
  );
  const cssText = cssEntry ? textDecoder.decode(cssEntry.bytes) : undefined;

  return {
    manifest,
    sourceCode,
    cssText,
    originPath
  };
}

export async function parseLocalPluginZip(
  bytes: Uint8Array,
  originPath?: string
): Promise<ParsedLocalPluginBundle> {
  const entries = await extractZipEntries(bytes);
  return parseBundleFromEntryMap(entries, originPath);
}

// ============================================================================
// Safe Zero-Execution Static JS Literal Extractor for Single-File Plugins
// ============================================================================

interface StaticParseResult {
  ok: boolean;
  value?: unknown;
  nextIndex: number;
}

function skipJsWhitespaceAndComments(src: string, start: number): number {
  let i = start;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\ufeff') {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      const end = src.indexOf('*/', i);
      if (end === -1) return n;
      i = end + 2;
      continue;
    }
    break;
  }
  return i;
}

function parseStaticJsString(src: string, start: number): StaticParseResult {
  const quote = src[start];
  if (quote !== '"' && quote !== "'" && quote !== '`') {
    return { ok: false, nextIndex: start };
  }
  let i = start + 1;
  const n = src.length;
  let out = '';
  while (i < n) {
    const ch = src[i];
    if (quote === '`' && ch === '$' && src[i + 1] === '{') {
      // Dynamic template interpolation cannot be parsed statically
      return { ok: false, nextIndex: i };
    }
    if (ch === quote) {
      return { ok: true, value: out, nextIndex: i + 1 };
    }
    if (ch === '\\') {
      i++;
      if (i >= n) return { ok: false, nextIndex: i };
      const esc = src[i];
      if (esc === 'n') {
        out += '\n';
        i++;
      } else if (esc === 'r') {
        out += '\r';
        i++;
      } else if (esc === 't') {
        out += '\t';
        i++;
      } else if (esc === 'b') {
        out += '\b';
        i++;
      } else if (esc === 'f') {
        out += '\f';
        i++;
      } else if (esc === 'v') {
        out += '\v';
        i++;
      } else if (esc === '0') {
        out += '\0';
        i++;
      } else if (esc === '\n') {
        i++;
      } else if (esc === '\r') {
        i += src[i + 1] === '\n' ? 2 : 1;
      } else if (esc === 'x') {
        const hex = src.slice(i + 1, i + 3);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) return { ok: false, nextIndex: i };
        out += String.fromCharCode(parseInt(hex, 16));
        i += 3;
      } else if (esc === 'u') {
        if (src[i + 1] === '{') {
          const close = src.indexOf('}', i + 2);
          if (close === -1) return { ok: false, nextIndex: i };
          const hex = src.slice(i + 2, close);
          if (!/^[0-9a-fA-F]{1,6}$/.test(hex)) return { ok: false, nextIndex: i };
          out += String.fromCodePoint(parseInt(hex, 16));
          i = close + 1;
        } else {
          const hex = src.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return { ok: false, nextIndex: i };
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
        }
      } else {
        out += esc;
        i++;
      }
      continue;
    }
    if ((quote === '"' || quote === "'") && (ch === '\n' || ch === '\r')) {
      return { ok: false, nextIndex: i };
    }
    out += ch;
    i++;
  }
  return { ok: false, nextIndex: i };
}

function parseStaticJsValue(src: string, start: number, depth = 0): StaticParseResult {
  if (depth > 32) return { ok: false, nextIndex: start };
  let i = skipJsWhitespaceAndComments(src, start);
  const n = src.length;
  if (i >= n) return { ok: false, nextIndex: i };

  const ch = src[i];
  if (ch === '"' || ch === "'" || ch === '`') {
    return parseStaticJsString(src, i);
  }

  if (ch === '{') {
    const obj: Record<string, unknown> = {};
    i = skipJsWhitespaceAndComments(src, i + 1);
    if (i < n && src[i] === '}') {
      return { ok: true, value: obj, nextIndex: i + 1 };
    }
    while (i < n) {
      i = skipJsWhitespaceAndComments(src, i);
      if (i < n && src[i] === '}') {
        return { ok: true, value: obj, nextIndex: i + 1 };
      }
      let key: string;
      if (src[i] === '"' || src[i] === "'" || src[i] === '`') {
        const keyRes = parseStaticJsString(src, i);
        if (!keyRes.ok || typeof keyRes.value !== 'string') {
          return { ok: false, nextIndex: i };
        }
        key = keyRes.value;
        i = keyRes.nextIndex;
      } else {
        const keyMatch = src.slice(i).match(/^[a-zA-Z_$][a-zA-Z0-9_$]*/);
        if (!keyMatch) return { ok: false, nextIndex: i };
        key = keyMatch[0];
        i += key.length;
      }
      i = skipJsWhitespaceAndComments(src, i);
      if (src[i] !== ':') return { ok: false, nextIndex: i };
      const valRes = parseStaticJsValue(src, i + 1, depth + 1);
      if (!valRes.ok) return { ok: false, nextIndex: valRes.nextIndex };
      obj[key] = valRes.value;
      i = skipJsWhitespaceAndComments(src, valRes.nextIndex);
      if (src[i] === ',') {
        i++;
        continue;
      }
      if (src[i] === '}') {
        return { ok: true, value: obj, nextIndex: i + 1 };
      }
      return { ok: false, nextIndex: i };
    }
    return { ok: false, nextIndex: i };
  }

  if (ch === '[') {
    const arr: unknown[] = [];
    i = skipJsWhitespaceAndComments(src, i + 1);
    if (i < n && src[i] === ']') {
      return { ok: true, value: arr, nextIndex: i + 1 };
    }
    while (i < n) {
      i = skipJsWhitespaceAndComments(src, i);
      if (i < n && src[i] === ']') {
        return { ok: true, value: arr, nextIndex: i + 1 };
      }
      const valRes = parseStaticJsValue(src, i, depth + 1);
      if (!valRes.ok) return { ok: false, nextIndex: valRes.nextIndex };
      arr.push(valRes.value);
      i = skipJsWhitespaceAndComments(src, valRes.nextIndex);
      if (src[i] === ',') {
        i++;
        continue;
      }
      if (src[i] === ']') {
        return { ok: true, value: arr, nextIndex: i + 1 };
      }
      return { ok: false, nextIndex: i };
    }
    return { ok: false, nextIndex: i };
  }

  const tail = src.slice(i);
  if (/^true\b/.test(tail)) return { ok: true, value: true, nextIndex: i + 4 };
  if (/^false\b/.test(tail)) return { ok: true, value: false, nextIndex: i + 5 };
  if (/^null\b/.test(tail)) return { ok: true, value: null, nextIndex: i + 4 };
  if (/^undefined\b/.test(tail)) return { ok: true, value: undefined, nextIndex: i + 9 };

  const numMatch = tail.match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
  if (numMatch) {
    const num = Number(numMatch[0]);
    if (Number.isFinite(num)) {
      return { ok: true, value: num, nextIndex: i + numMatch[0].length };
    }
  }

  return { ok: false, nextIndex: i };
}

function extractStaticManifestFromJsSource(sourceCode: string): unknown | null {
  // 1. Check explicit `/* @tgrid-manifest { ... } */` JSON/object metadata comment block
  const commentRe = /\/\*[\s\S]*?@tgrid-manifest\s*(\{[\s\S]*?\})\s*\*\//g;
  let cm: RegExpExecArray | null;
  while ((cm = commentRe.exec(sourceCode)) !== null) {
    const parsed = parseStaticJsValue(cm[1], 0);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      return parsed.value;
    }
  }

  // 2. Check `export const manifest = { ... }` / `const manifest = { ... }`
  const declRe = /(?:^|[\r\n;])\s*(?:export\s+)?(?:const|let|var)\s+manifest\s*=\s*/g;
  let dm: RegExpExecArray | null;
  while ((dm = declRe.exec(sourceCode)) !== null) {
    const startIdx = dm.index + dm[0].length;
    const parsed = parseStaticJsValue(sourceCode, startIdx);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      return parsed.value;
    }
  }

  // 3. Check `manifest: { ... }` property (e.g. inside `export default { manifest: { ... } }`)
  const propRe = /\bmanifest\s*:\s*/g;
  let pm: RegExpExecArray | null;
  while ((pm = propRe.exec(sourceCode)) !== null) {
    const startIdx = pm.index + pm[0].length;
    const parsed = parseStaticJsValue(sourceCode, startIdx);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
      return parsed.value;
    }
  }

  return null;
}

function extractStaticCssTextFromJsSource(sourceCode: string): string | undefined {
  const declRe = /(?:^|[\r\n;])\s*(?:export\s+)?(?:const|let|var)\s+cssText\s*=\s*/g;
  let dm: RegExpExecArray | null;
  while ((dm = declRe.exec(sourceCode)) !== null) {
    const startIdx = dm.index + dm[0].length;
    const parsed = parseStaticJsValue(sourceCode, startIdx);
    if (parsed.ok && typeof parsed.value === 'string') {
      return parsed.value;
    }
  }
  return undefined;
}

function buildFallbackSingleJsManifest(filename?: string): PluginManifest {
  const rawBase = (filename || 'local-plugin')
    .replace(/^.*[\\/]/, '')
    .replace(/\.(?:m?js)$/i, '')
    .trim();
  const safeSlug = rawBase
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[^a-zA-Z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 64);
  const fallbackId = safeSlug ? `local.${safeSlug}` : 'local.single-js-plugin';
  const fallbackName = rawBase || fallbackId;
  return validatePluginManifest(
    {
      id: fallbackId,
      name: fallbackName,
      version: '0.1.0',
      description: '单文件本地插件（静态解析，确认信任并启用后加载运行）',
      permissions: []
    },
    'local'
  );
}

/**
 * Statically parses a single-file ESM plugin (.js / .mjs) WITHOUT executing any JavaScript.
 * Extracts metadata from `/* @tgrid-manifest { ... } *\/` or `export const manifest = { ... }`,
 * falling back to a safe filename-derived manifest so untrusted code never executes before user trust.
 */
export async function parseLocalPluginSingleJs(
  sourceCode: string,
  filename?: string,
  originPath?: string
): Promise<ParsedLocalPluginBundle> {
  if (!sourceCode || !sourceCode.trim()) {
    throw new Error(`单文件插件「${filename || 'plugin.js'}」内容为空`);
  }
  const rawManifest = extractStaticManifestFromJsSource(sourceCode);
  const manifest = rawManifest
    ? validatePluginManifest(rawManifest, 'local')
    : buildFallbackSingleJsManifest(filename);
  const cssText = extractStaticCssTextFromJsSource(sourceCode);
  return {
    manifest,
    sourceCode,
    cssText,
    originPath: originPath ?? filename
  };
}

export async function parseLocalPluginFileList(
  files: FileList | File[],
  originPath?: string
): Promise<ParsedLocalPluginBundle> {
  const list = Array.from(files);
  if (list.length === 0) {
    throw new Error('未选择任何插件文件');
  }

  // Case 1: single archive (.tgplugin / .zip) or single ESM (.js / .mjs)
  if (list.length === 1) {
    const file = list[0];
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.tgplugin') || lower.endsWith('.zip')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      return parseLocalPluginZip(bytes, originPath ?? file.name);
    }
    if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
      const code = await file.text();
      return parseLocalPluginSingleJs(code, file.name, originPath ?? file.name);
    }
  }

  // Case 2: local directory selection (webkitRelativePath or flat multi-file selection)
  const rawEntries = new Map<string, Uint8Array>();
  let inferredRoot: string | undefined = originPath;
  for (const file of list) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (!inferredRoot && rel.includes('/')) {
      inferredRoot = rel.slice(0, rel.indexOf('/'));
    }
    const normalized = normalizeArchivePath(rel);
    if (!normalized) continue;
    rawEntries.set(normalized, new Uint8Array(await file.arrayBuffer()));
  }

  const entries = stripSingleRootDirectory(rawEntries);
  return parseBundleFromEntryMap(entries, inferredRoot);
}

function joinNativePath(dir: string, file: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  const cleanDir = dir.replace(/[\\/]+$/, '');
  const cleanFile = file.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep);
  return `${cleanDir}${sep}${cleanFile}`;
}

/**
 * Desktop helper: reads a local plugin directory (manifest.json + main.js/index.js + optional style.css)
 * through PlatformBridge's native file reader.
 */
export async function readLocalPluginFromNativeDir(
  dirPath: string
): Promise<ParsedLocalPluginBundle> {
  const bridge = getPlatformBridge();
  const manifestBytes = await bridge.readNativeFileIfExists(joinNativePath(dirPath, 'manifest.json'));
  if (!manifestBytes) {
    throw new Error(`本地目录「${dirPath}」中未找到 manifest.json`);
  }
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(textDecoder.decode(manifestBytes));
  } catch (err) {
    throw new Error(`manifest.json JSON 解析失败：${err instanceof Error ? err.message : String(err)}`);
  }

  const rawObj =
    rawManifest && typeof rawManifest === 'object' ? (rawManifest as Record<string, unknown>) : {};
  const customMain = typeof rawObj.main === 'string' ? rawObj.main.replace(/^\.\//, '') : null;
  const jsCandidates = customMain ? [customMain, 'main.js', 'index.js'] : ['main.js', 'index.js'];

  let jsBytes: Uint8Array | null = null;
  for (const candidate of jsCandidates) {
    jsBytes = await bridge.readNativeFileIfExists(joinNativePath(dirPath, candidate));
    if (jsBytes) break;
  }
  if (!jsBytes) {
    throw new Error(`本地目录「${dirPath}」中未找到入口脚本（${jsCandidates.join(' / ')}）`);
  }

  let manifest = validatePluginManifest(rawManifest, 'local');
  const sourceCode = textDecoder.decode(jsBytes);

  if (!manifest.iconSvg) {
    const customIconFile =
      typeof rawObj.iconFile === 'string'
        ? rawObj.iconFile.replace(/^\.\//, '')
        : typeof rawObj.icon === 'string' && rawObj.icon.trim().toLowerCase().endsWith('.svg')
          ? rawObj.icon.trim().replace(/^\.\//, '')
          : null;
    const iconCandidates = customIconFile ? [customIconFile, 'icon.svg'] : ['icon.svg'];
    for (const candidate of iconCandidates) {
      const iconBytes = await bridge.readNativeFileIfExists(joinNativePath(dirPath, candidate));
      if (iconBytes) {
        const svgText = textDecoder.decode(iconBytes).trim();
        if (/<svg\b/i.test(svgText)) {
          manifest = deepFreeze({ ...manifest, iconSvg: svgText });
        }
        break;
      }
    }
  }

  const customStyle = typeof rawObj.style === 'string' ? rawObj.style.replace(/^\.\//, '') : null;
  const cssCandidates = customStyle
    ? [customStyle, 'style.css', 'styles.css']
    : ['style.css', 'styles.css'];
  let cssText: string | undefined;
  for (const candidate of cssCandidates) {
    const cssBytes = await bridge.readNativeFileIfExists(joinNativePath(dirPath, candidate));
    if (cssBytes) {
      cssText = textDecoder.decode(cssBytes);
      break;
    }
  }

  return {
    manifest,
    sourceCode,
    cssText,
    originPath: dirPath
  };
}

/**
 * Desktop helper: opens a native file dialog for .tgplugin / .zip / .js plugin import.
 */
export async function pickLocalPluginFileNative(): Promise<ParsedLocalPluginBundle | null> {
  if (!isTauriRuntime()) return null;
  const bridge = getPlatformBridge();
  const opened = await bridge.openNativeFileDialog(
    [
      { name: 'TGrid 插件包', extensions: ['tgplugin', 'zip', 'js', 'mjs'] }
    ],
    { title: '导入本地插件 (.tgplugin / .js)', multiple: false }
  );
  if (!opened || opened.length === 0) return null;
  const first = opened[0];
  const lower = first.name.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
    return parseLocalPluginSingleJs(textDecoder.decode(first.bytes), first.name, first.path);
  }
  return parseLocalPluginZip(first.bytes, first.path);
}

/**
 * Desktop helper: opens a native folder picker to import an unpacked local plugin directory.
 */
export async function pickLocalPluginFolderNative(): Promise<ParsedLocalPluginBundle | null> {
  if (!isTauriRuntime()) return null;
  const bridge = getPlatformBridge();
  const dirPath = await bridge.openNativeDirectoryDialog({ title: '选择本地插件文件夹' });
  if (!dirPath) return null;
  return readLocalPluginFromNativeDir(dirPath);
}

/**
 * Desktop helper: reloads a local plugin from its real installed directory or linked dev folder.
 */
export async function reloadLocalPluginBundleFromOrigin(
  record: LocalPluginRecord
): Promise<ParsedLocalPluginBundle | null> {
  if (!isTauriRuntime()) return null;
  const bridge = getPlatformBridge();
  const origin = record.originPath;

  // Linked unpacked development folder: prefer live folder if it still exists
  if (origin && !isArchiveOrSingleFilePath(origin)) {
    try {
      return await readLocalPluginFromNativeDir(origin);
    } catch {
      // Fall through to managed install dir if the original folder was moved/removed
    }
  }

  // Archive / single-file installs (or missing linked folder): prefer the real managed install dir
  const fromManaged = await readLocalPluginFromManagedDir(record.id);
  if (fromManaged) {
    return fromManaged;
  }

  // Legacy fallback if managed dir is unavailable
  if (!origin) return null;
  const lower = origin.toLowerCase();
  if (lower.endsWith('.tgplugin') || lower.endsWith('.zip')) {
    const bytes = await bridge.readNativeFileIfExists(origin);
    if (!bytes) return null;
    return parseLocalPluginZip(bytes, origin);
  }
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
    const bytes = await bridge.readNativeFileIfExists(origin);
    if (!bytes) return null;
    return parseLocalPluginSingleJs(textDecoder.decode(bytes), origin.split(/[\\/]/).pop(), origin);
  }
  return null;
}

// ============================================================================
// Blob URL Activation, Scoped Style Injection & Cleanup
// ============================================================================

function injectScopedPluginStyle(pluginId: string, cssText?: string): HTMLStyleElement | null {
  if (typeof document === 'undefined') return null;
  removeScopedPluginStyle(pluginId);
  if (!cssText || !cssText.trim()) return null;
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-tgrid-plugin-id', pluginId);
  styleEl.textContent = cssText;
  document.head.appendChild(styleEl);
  return styleEl;
}

export function removeScopedPluginStyle(pluginId: string): void {
  if (typeof document === 'undefined') return;
  const existing = document.querySelectorAll(`style[data-tgrid-plugin-id="${CSS.escape(pluginId)}"]`);
  existing.forEach((el) => el.remove());
}

function resolvePluginFromModule(
  mod: Record<string, unknown>,
  manifest: PluginManifest
): TGridPlugin {
  const candidate =
    (mod.plugin && typeof mod.plugin === 'object' ? (mod.plugin as Record<string, unknown>) : null) ??
    (mod.default && typeof mod.default === 'object' ? (mod.default as Record<string, unknown>) : null) ??
    mod;

  const activate =
    typeof candidate.activate === 'function'
      ? (candidate.activate.bind(candidate) as TGridPlugin['activate'])
      : undefined;
  const deactivate =
    typeof candidate.deactivate === 'function'
      ? (candidate.deactivate.bind(candidate) as TGridPlugin['deactivate'])
      : undefined;
  const mount =
    typeof candidate.mount === 'function'
      ? (candidate.mount.bind(candidate) as TGridPlugin['mount'])
      : undefined;
  const mountSettings =
    typeof candidate.mountSettings === 'function'
      ? (candidate.mountSettings.bind(candidate) as TGridPlugin['mountSettings'])
      : undefined;
  const getRibbonGroups =
    typeof candidate.getRibbonGroups === 'function'
      ? (candidate.getRibbonGroups.bind(candidate) as TGridPlugin['getRibbonGroups'])
      : undefined;
  const mountRibbon =
    typeof candidate.mountRibbon === 'function'
      ? (candidate.mountRibbon.bind(candidate) as TGridPlugin['mountRibbon'])
      : undefined;

  return {
    manifest,
    activate,
    deactivate,
    mount,
    mountSettings,
    getRibbonGroups,
    mountRibbon
  };
}

export async function activateLocalPluginRuntime(
  record: LocalPluginRecord,
  ctx: PluginContext
): Promise<LocalRuntimeActivationResult> {
  if (record.trustState !== 'trusted') {
    return { ok: false, error: '该本地插件尚未获得信任授权，无法激活' };
  }

  await deactivateLocalPluginRuntime(record.id);

  const blob = new Blob([record.sourceCode], { type: 'text/javascript;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  let styleEl: HTMLStyleElement | null = null;
  try {
    const mod = (await import(/* @vite-ignore */ blobUrl)) as Record<string, unknown>;
    const plugin = resolvePluginFromModule(mod, record.manifest);
    styleEl = injectScopedPluginStyle(record.id, record.cssText);
    if (plugin.activate) {
      await plugin.activate(ctx);
    }
    activeLocalRuntimes.set(record.id, { plugin, styleEl });
    return { ok: true, plugin };
  } catch (err) {
    if (styleEl) {
      styleEl.remove();
    } else {
      removeScopedPluginStyle(record.id);
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg || '本地插件加载失败' };
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export async function deactivateLocalPluginRuntime(pluginId: string): Promise<void> {
  const active = activeLocalRuntimes.get(pluginId);
  activeLocalRuntimes.delete(pluginId);
  if (active?.plugin.deactivate) {
    try {
      await active.plugin.deactivate();
    } catch {
      // Never allow plugin deactivation error to crash host
    }
  }
  if (active?.styleEl) {
    active.styleEl.remove();
  } else {
    removeScopedPluginStyle(pluginId);
  }
}

export function getLoadedLocalPluginInstance(pluginId: string): TGridPlugin | null {
  return activeLocalRuntimes.get(pluginId)?.plugin ?? null;
}
