import type {
  CorpusDirScanResult,
  CorpusScannedAudioFile,
  CorpusScannedFileEntry,
  PlatformBridge,
  ZipEntryInput
} from '../bridge/types.ts';
import { sanitizeFlatCorpusRelPath } from './projectCodec.ts';
import {
  buildWebCorpusRootKey,
  type CorpusDirFingerprintEntry
} from './recoveryStore.ts';
import {
  CORPUS_AUDIO_EXTENSIONS,
  CORPUS_PROJECT_FILENAME,
  CORPUS_WORDLIST_EXTENSIONS,
  type CorpusFileStat,
  type CorpusWorkspaceMode
} from './types.ts';

export interface CorpusZipOverrideEntry {
  relPath: string;
  bytes: Uint8Array;
}

export interface CorpusWorkspaceAdapter {
  readonly projectId: string;
  readonly rootKey: string;
  readonly projectName: string;
  readonly mode: CorpusWorkspaceMode;
  readonly writable: boolean;
  readonly readOnlyReason?: string;
  /** 仅 Tauri 桌面端返回本地目录绝对路径，Web 端为 undefined */
  readonly nativeDirPath?: string;

  scan(): Promise<CorpusDirScanResult>;
  readFile(relPath: string): Promise<Uint8Array>;
  readFileIfExists(relPath: string): Promise<Uint8Array | null>;
  /** 获取磁盘原文件存在态、字节大小与修改时间（用于保存前外部修改冲突检测） */
  statFile(relPath: string): Promise<CorpusFileStat>;
  writeFile(relPath: string, bytes: Uint8Array): Promise<void>;
  /** Web FSA 写盘前复检或重新请求写入权限，其他适配器默认返回当前可写态 */
  ensureWritePermission?(): Promise<boolean>;
  /** 仅 Tauri 桌面端返回本地绝对路径，Web 端或非法相对路径返回 null */
  resolveNativePath(relPath: string): string | null;
  /** 打包导出修改过的文件及传入的未保存草稿覆盖项为 .zip */
  exportModifiedZip(
    bridge: PlatformBridge,
    overrides?: CorpusZipOverrideEntry[]
  ): Promise<{ bytes: Uint8Array; fileCount: number }>;
  /** 清理 Web 只读/降级模式下的已导出本地暂存 */
  clearPendingExports?(): Promise<void>;
  /** 当前暂存待导出的已修改文件数 */
  getPendingExportCount(): number;
  /** 清理适配器资源 */
  dispose(): void;
}

const AUDIO_EXTENSIONS = new Set<string>(CORPUS_AUDIO_EXTENSIONS);
const WORDLIST_EXTENSIONS = new Set<string>(CORPUS_WORDLIST_EXTENSIONS);

const ADAPTER_READABLE_EXTENSIONS = new Set<string>([
  ...CORPUS_AUDIO_EXTENSIONS,
  'textgrid',
  'textgrid.bak',
  'bak',
  ...CORPUS_WORDLIST_EXTENSIONS
]);

const ADAPTER_WRITABLE_EXTENSIONS = new Set<string>([
  ...CORPUS_AUDIO_EXTENSIONS,
  'textgrid',
  'textgrid.bak',
  'bak'
]);

function sanitizeAdapterReadPath(relPath: string): string | null {
  return sanitizeFlatCorpusRelPath(relPath, ADAPTER_READABLE_EXTENSIONS, {
    allowProjectFile: true
  });
}

function sanitizeAdapterWritePath(relPath: string): string | null {
  return sanitizeFlatCorpusRelPath(relPath, ADAPTER_WRITABLE_EXTENSIONS, {
    allowProjectFile: true
  });
}

const adapterRegistry = new Map<string, CorpusWorkspaceAdapter>();
let nextProjectSeq = 1;

function createProjectId(): string {
  return `corpus_${Date.now().toString(36)}_${nextProjectSeq++}`;
}

export function registerCorpusAdapter(adapter: CorpusWorkspaceAdapter): void {
  adapterRegistry.set(adapter.projectId, adapter);
}

export function getCorpusAdapter(projectId: string): CorpusWorkspaceAdapter | null {
  return adapterRegistry.get(projectId) ?? null;
}

export function disposeCorpusAdapter(projectId: string): void {
  const existing = adapterRegistry.get(projectId);
  if (!existing) return;
  adapterRegistry.delete(projectId);
  existing.dispose();
}

function splitFileName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, ext: '' };
  return {
    stem: name.slice(0, dot),
    ext: name.slice(dot + 1).toLowerCase()
  };
}

function isCorpusEntryFileName(name: string): boolean {
  const safe = sanitizeFlatCorpusRelPath(name);
  if (!safe) return false;
  const { stem, ext } = splitFileName(safe);
  if (!stem) return false;
  return AUDIO_EXTENSIONS.has(ext) || ext === 'textgrid';
}

function compareRelPathDeterministic(a: string, b: string): number {
  const cmp = a.toLowerCase().localeCompare(b.toLowerCase());
  if (cmp !== 0) return cmp;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * 选择用于计算 Web 语料目录指纹的条目：
 * - 只要存在音频文件，仅使用「音频文件名 + 字节大小 sizeBytes」，排除动态增删改的 `.TextGrid`；
 * - 仅纯无音频的 TextGrid 目录才回退使用 TextGrid 文件名列表。
 */
function selectWebFingerprintEntries(
  audioEntries: ReadonlyArray<{ name: string; sizeBytes: number }>,
  textGridNames: ReadonlyArray<string>
): ReadonlyArray<string | CorpusDirFingerprintEntry> {
  if (audioEntries.length > 0) {
    return audioEntries;
  }
  return textGridNames;
}

function mergeZipEntries(
  baseEntries: ZipEntryInput[],
  overrides?: CorpusZipOverrideEntry[]
): ZipEntryInput[] {
  const byLower = new Map<string, ZipEntryInput>();
  for (const item of baseEntries) {
    const safeName = sanitizeAdapterWritePath(item.name);
    if (!safeName) continue;
    byLower.set(safeName.toLowerCase(), {
      name: safeName,
      data: item.data
    });
  }
  if (overrides) {
    for (const ov of overrides) {
      const safeName = sanitizeAdapterWritePath(ov.relPath);
      if (!safeName) continue;
      byLower.set(safeName.toLowerCase(), {
        name: safeName,
        data: ov.bytes
      });
    }
  }
  return Array.from(byLower.values());
}

/**
 * 直接将传入的未保存草稿或恢复记录条目打包为 .zip 字节流（自动剔除非单层安全文件名）。
 */
export async function buildCorpusZipFromEntries(
  bridge: PlatformBridge,
  entries: CorpusZipOverrideEntry[]
): Promise<{ bytes: Uint8Array; fileCount: number }> {
  const merged = mergeZipEntries([], entries);
  const bytes = await bridge.buildZipStore(merged);
  return { bytes, fileCount: merged.length };
}

function joinNativePath(dir: string, relPath: string): string {
  const sep = dir.includes('\\') ? '\\' : '/';
  const cleanDir = dir.replace(/[\\/]+$/, '');
  const cleanRel = relPath.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep);
  return `${cleanDir}${sep}${cleanRel}`;
}

function detectHostPlatform(platformOverride?: string): string {
  if (platformOverride && platformOverride.trim()) {
    return platformOverride.trim().toLowerCase();
  }
  const proc = (globalThis as { process?: { platform?: string } }).process;
  if (proc && typeof proc.platform === 'string' && proc.platform) {
    return proc.platform.toLowerCase();
  }
  if (typeof navigator !== 'undefined') {
    const nav = `${navigator.platform || ''} ${navigator.userAgent || ''}`.trim();
    if (nav) return nav.toLowerCase();
  }
  return '';
}

/**
 * 生成 Tauri 本地目录唯一键：
 * - Windows / macOS（大小写不敏感文件系统）下统一转小写（macOS 同时归一化 NFC）；
 * - Linux 等大小写敏感系统保留路径原始大小写，避免 `/data/Corpus` 与 `/data/corpus` 误合并。
 */
export function buildTauriCorpusRootKey(dirPath: string, platformOverride?: string): string {
  const normalizedSlashes = dirPath.replace(/\\/g, '/');
  const trimmed =
    normalizedSlashes.length > 1 ? normalizedSlashes.replace(/\/+$/, '') : normalizedSlashes;
  const isWindowsStylePath = /^[a-zA-Z]:(\/|$)/.test(trimmed) || dirPath.startsWith('\\\\');
  const plat = detectHostPlatform(platformOverride);
  const isWindows = isWindowsStylePath || plat.includes('win');
  const isMac =
    !isWindows &&
    !plat.includes('linux') &&
    (plat.includes('mac') || plat.includes('darwin') || plat.includes('iphone') || plat.includes('ipad'));

  if (isWindows) {
    return `tauri:${trimmed.toLowerCase()}`;
  }
  if (isMac) {
    return `tauri:${trimmed.normalize('NFC').toLowerCase()}`;
  }
  return `tauri:${trimmed}`;
}

/**
 * 从 WAV 前 4KB RIFF 头解析音频时长（秒），不读取全量音频字节。
 */
export function probeWavDurationFromHeaderBytes(
  bytes: Uint8Array,
  totalFileSize?: number
): number | null {
  if (bytes.length < 44) return null;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x41 ||
    bytes[10] !== 0x56 ||
    bytes[11] !== 0x45
  ) {
    return null;
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 12;
  let effByteRate: number | null = null;
  let dataBytes: number | null = null;

  while (pos + 8 <= bytes.length) {
    const id =
      String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const chunkSize = dv.getUint32(pos + 4, true);
    pos += 8;

    if (id === 'fmt ') {
      if (pos + 16 > bytes.length) break;
      const numChannels = dv.getUint16(pos + 2, true);
      const sampleRate = dv.getUint32(pos + 4, true);
      const byteRate = dv.getUint32(pos + 8, true);
      const bitsPerSample = dv.getUint16(pos + 14, true);
      if (byteRate > 0) {
        effByteRate = byteRate;
      } else if (sampleRate > 0 && numChannels > 0 && bitsPerSample >= 8) {
        effByteRate = sampleRate * numChannels * (bitsPerSample / 8);
      }
    } else if (id === 'data') {
      if (chunkSize > 0 && chunkSize !== 0xffffffff) {
        dataBytes = chunkSize;
      } else if (typeof totalFileSize === 'number' && totalFileSize > pos) {
        dataBytes = totalFileSize - pos;
      }
      if (effByteRate != null) break;
    }

    const step = chunkSize + (chunkSize & 1);
    if (step < 0 || pos + step > bytes.length) break;
    pos += step;
  }

  if (effByteRate && dataBytes && effByteRate > 0 && dataBytes > 0) {
    const dur = dataBytes / effByteRate;
    if (Number.isFinite(dur) && dur > 0) return dur;
  }
  return null;
}

// ---------- IndexedDB 轻量镜像（供 Web 降级模式暂存已修改文件） ----------

const IDB_NAME = 'tgrid_corpus_fallback_v1';
const IDB_STORE = 'files';

interface MirrorEntry {
  key: string;
  rootKey: string;
  relPath: string;
  bytes: Uint8Array;
  updatedAt: number;
}

function openMirrorDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          const store = db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          store.createIndex('rootKey', 'rootKey', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbLoadRootEntries(rootKey: string): Promise<MirrorEntry[]> {
  const db = await openMirrorDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const idx = tx.objectStore(IDB_STORE).index('rootKey');
      const req = idx.getAll(IDBKeyRange.only(rootKey));
      req.onsuccess = () => {
        const rows = (req.result as MirrorEntry[]) || [];
        resolve(
          rows.map((r) => ({
            ...r,
            bytes: r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes)
          }))
        );
      };
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
    } catch {
      db.close();
      resolve([]);
    }
  });
}

async function idbPutEntry(entry: MirrorEntry): Promise<void> {
  const db = await openMirrorDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(entry);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDeleteRootEntries(rootKey: string): Promise<void> {
  const db = await openMirrorDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.index('rootKey').getAllKeys(IDBKeyRange.only(rootKey));
      req.onsuccess = () => {
        const keys = (req.result as IDBValidKey[]) || [];
        for (const k of keys) {
          store.delete(k);
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

// ---------- 1. Tauri 桌面端适配器 ----------

class TauriCorpusAdapter implements CorpusWorkspaceAdapter {
  readonly projectId = createProjectId();
  readonly rootKey: string;
  readonly projectName: string;
  readonly mode = 'tauri' as const;
  readonly writable = true;

  private readonly bridge: PlatformBridge;
  private readonly dirPath: string;
  private writeQueue: Promise<void> = Promise.resolve();
  private modifiedPaths = new Set<string>();

  constructor(bridge: PlatformBridge, dirPath: string, platformOverride?: string) {
    this.bridge = bridge;
    this.dirPath = dirPath;
    const normalized = dirPath.replace(/[\\/]+$/, '');
    this.rootKey = buildTauriCorpusRootKey(dirPath, platformOverride);
    const parts = normalized.split(/[\\/]/).filter(Boolean);
    this.projectName = parts[parts.length - 1] || dirPath;
  }

  get nativeDirPath(): string {
    return this.dirPath;
  }

  resolveNativePath(relPath: string): string | null {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) return null;
    return joinNativePath(this.dirPath, safeRel);
  }

  async scan(): Promise<CorpusDirScanResult> {
    const result = await this.bridge.scanCorpusDir(this.dirPath);
    if (!result) {
      throw new Error('当前环境不支持本地目录扫描');
    }
    return result;
  }

  async readFile(relPath: string): Promise<Uint8Array> {
    const fullPath = this.resolveNativePath(relPath);
    if (!fullPath) {
      throw new Error(`非法文件路径: ${relPath}`);
    }
    const bytes = await this.bridge.readNativeFileIfExists(fullPath);
    if (!bytes) {
      throw new Error(`找不到文件: ${relPath}`);
    }
    return bytes;
  }

  async readFileIfExists(relPath: string): Promise<Uint8Array | null> {
    const fullPath = this.resolveNativePath(relPath);
    if (!fullPath) return null;
    return this.bridge.readNativeFileIfExists(fullPath);
  }

  async statFile(relPath: string): Promise<CorpusFileStat> {
    const fullPath = this.resolveNativePath(relPath);
    if (!fullPath) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    if (typeof this.bridge.statNativeFile === 'function') {
      const stat = await this.bridge.statNativeFile(fullPath);
      if (stat) {
        return {
          exists: stat.exists,
          size: stat.size,
          modifiedMs: stat.modifiedMs
        };
      }
    }
    return { exists: false, size: 0, modifiedMs: 0 };
  }

  writeFile(relPath: string, bytes: Uint8Array): Promise<void> {
    const safeRel = sanitizeAdapterWritePath(relPath);
    const fullPath = safeRel ? this.resolveNativePath(safeRel) : null;
    if (!safeRel || !fullPath) {
      return Promise.reject(new Error(`非法写入文件路径: ${relPath}`));
    }

    const copy = bytes.slice();
    const task = this.writeQueue.then(async () => {
      const ok = await this.bridge.writeNativeFileAtomic(fullPath, copy);
      if (!ok) {
        throw new Error(`无法保存文件: ${safeRel}`);
      }
      this.modifiedPaths.add(safeRel);
    });
    this.writeQueue = task.catch(() => undefined);
    return task;
  }

  async exportModifiedZip(
    bridge: PlatformBridge,
    overrides?: CorpusZipOverrideEntry[]
  ): Promise<{ bytes: Uint8Array; fileCount: number }> {
    const baseEntries: ZipEntryInput[] = [];
    for (const relPath of this.modifiedPaths) {
      const safeRel = sanitizeAdapterWritePath(relPath);
      if (!safeRel) continue;
      const data = await this.readFileIfExists(safeRel);
      if (data) {
        baseEntries.push({ name: safeRel, data });
      }
    }
    const entries = mergeZipEntries(baseEntries, overrides);
    const bytes = await bridge.buildZipStore(entries);
    return { bytes, fileCount: entries.length };
  }

  getPendingExportCount(): number {
    return 0;
  }

  dispose(): void {
    this.modifiedPaths.clear();
  }
}

// ---------- 2. Web Chromium File System Access API 适配器 ----------

interface FsaFileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: BufferSource | Blob | string): Promise<void>;
    close(): Promise<void>;
    abort?(): Promise<void>;
  }>;
}

interface FsaDirectoryHandle {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, FsaFileHandle | FsaDirectoryHandle]>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsaFileHandle>;
  queryPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

class WebFsaCorpusAdapter implements CorpusWorkspaceAdapter {
  readonly projectId = createProjectId();
  readonly projectName: string;
  readonly mode = 'web-fsa' as const;
  readonly writable: boolean;
  readonly readOnlyReason?: string;

  private _rootKey: string;
  private readonly dirHandle: FsaDirectoryHandle;
  private fileHandleByExact = new Map<string, FsaFileHandle>();
  private fileHandleByLower = new Map<string, FsaFileHandle>();
  private modifiedFallbackExact = new Map<string, { relPath: string; bytes: Uint8Array }>();
  private modifiedFallbackByLower = new Map<string, { relPath: string; bytes: Uint8Array }>();
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    dirHandle: FsaDirectoryHandle,
    writable: boolean,
    readOnlyReason?: string,
    initialFingerprintEntries?: ReadonlyArray<string | CorpusDirFingerprintEntry>
  ) {
    this.dirHandle = dirHandle;
    this.projectName = dirHandle.name || '语料文件夹';
    this._rootKey = buildWebCorpusRootKey(
      'web-fsa',
      this.projectName,
      initialFingerprintEntries ?? []
    );
    this.writable = writable;
    this.readOnlyReason = readOnlyReason;
  }

  get rootKey(): string {
    return this._rootKey;
  }

  resolveNativePath(): null {
    return null;
  }

  private cacheFileHandle(name: string, handle: FsaFileHandle): void {
    this.fileHandleByExact.set(name, handle);
    const lower = name.toLowerCase();
    const prev = this.fileHandleByLower.get(lower);
    if (!prev || name < prev.name) {
      this.fileHandleByLower.set(lower, handle);
    }
  }

  private evictStaleHandle(relPath: string, handle?: FsaFileHandle | null): void {
    this.fileHandleByExact.delete(relPath);
    if (handle?.name) {
      this.fileHandleByExact.delete(handle.name);
    }
    const lower = relPath.toLowerCase();
    const curLower = this.fileHandleByLower.get(lower);
    if (!handle || curLower === handle) {
      this.fileHandleByLower.delete(lower);
    }
  }

  async scan(): Promise<CorpusDirScanResult> {
    this.fileHandleByExact.clear();
    this.fileHandleByLower.clear();

    const audioFiles: CorpusScannedAudioFile[] = [];
    const textGridFiles: CorpusScannedFileEntry[] = [];
    const wordListFiles: string[] = [];
    let hasProjectFile = false;
    let projectFileRelPath = CORPUS_PROJECT_FILENAME;

    const audioHandles: Array<{
      item: CorpusScannedAudioFile;
      handle: FsaFileHandle;
      isWav: boolean;
    }> = [];

    for await (const [rawName, handle] of this.dirHandle.entries()) {
      if (handle.kind !== 'file') continue;
      const safeName = sanitizeAdapterReadPath(rawName);
      if (!safeName) continue;

      this.cacheFileHandle(safeName, handle);

      if (safeName.toLowerCase() === CORPUS_PROJECT_FILENAME) {
        if (!hasProjectFile || safeName === CORPUS_PROJECT_FILENAME) {
          hasProjectFile = true;
          projectFileRelPath = safeName;
        }
        continue;
      }
      if (safeName.startsWith('.')) continue;

      const { stem, ext } = splitFileName(safeName);
      if (!stem) continue;

      if (AUDIO_EXTENSIONS.has(ext)) {
        const rec: CorpusScannedAudioFile = {
          relPath: safeName,
          stem,
          duration: null,
          sizeBytes: 0,
          modifiedMs: 0
        };
        audioFiles.push(rec);
        audioHandles.push({ item: rec, handle, isWav: ext === 'wav' });
      } else if (ext === 'textgrid') {
        textGridFiles.push({
          relPath: safeName,
          stem,
          sizeBytes: 0,
          modifiedMs: 0
        });
      } else if (WORDLIST_EXTENSIONS.has(ext)) {
        wordListFiles.push(safeName);
      }
    }

    const wavCount = audioHandles.reduce((acc, h) => acc + (h.isWav ? 1 : 0), 0);
    const shouldProbeWavHeader = wavCount <= 200;

    for (const { item, handle, isWav } of audioHandles) {
      try {
        const f = await handle.getFile();
        item.sizeBytes = f.size;
        item.modifiedMs = f.lastModified;
        if (isWav && shouldProbeWavHeader) {
          const head = new Uint8Array(await f.slice(0, 4096).arrayBuffer());
          item.duration = probeWavDurationFromHeaderBytes(head, f.size);
        }
      } catch {
        // 忽略单个文件读元数据或读头失败
      }
    }

    audioFiles.sort((a, b) => compareRelPathDeterministic(a.relPath, b.relPath));
    textGridFiles.sort((a, b) => compareRelPathDeterministic(a.relPath, b.relPath));
    wordListFiles.sort(compareRelPathDeterministic);

    this._rootKey = buildWebCorpusRootKey(
      'web-fsa',
      this.projectName,
      selectWebFingerprintEntries(
        audioFiles.map((f) => ({ name: f.relPath, sizeBytes: f.sizeBytes })),
        textGridFiles.map((f) => f.relPath)
      )
    );

    return {
      dirPath: this.projectName,
      dirName: this.projectName,
      audioFiles,
      textGridFiles,
      hasProjectFile,
      projectFileRelPath,
      wordListFiles
    };
  }

  private async getHandleIfExists(relPath: string): Promise<FsaFileHandle | null> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) return null;

    // 1. 优先精确匹配文件名（保障 Linux 大小写敏感目录不发生句柄串位）
    const exact = this.fileHandleByExact.get(safeRel);
    if (exact) return exact;

    // 2. 向底层目录句柄按精确名称探测
    try {
      const direct = await this.dirHandle.getFileHandle(safeRel, { create: false });
      this.cacheFileHandle(direct.name || safeRel, direct);
      if (direct.name !== safeRel) {
        this.fileHandleByExact.set(safeRel, direct);
      }
      return direct;
    } catch {
      // ignore miss
    }

    // 3. 精确名称不存在时回退大小写不敏感索引
    return this.fileHandleByLower.get(safeRel.toLowerCase()) ?? null;
  }

  async readFile(relPath: string): Promise<Uint8Array> {
    if (!sanitizeAdapterReadPath(relPath)) {
      throw new Error(`非法文件路径: ${relPath}`);
    }
    const bytes = await this.readFileIfExists(relPath);
    if (!bytes) {
      throw new Error(`找不到文件: ${relPath}`);
    }
    return bytes;
  }

  async readFileIfExists(relPath: string): Promise<Uint8Array | null> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) return null;

    const memExact = this.modifiedFallbackExact.get(safeRel);
    if (memExact) return memExact.bytes.slice();
    const memLower = this.modifiedFallbackByLower.get(safeRel.toLowerCase());
    if (memLower && !this.fileHandleByExact.has(safeRel)) {
      return memLower.bytes.slice();
    }

    const handle = await this.getHandleIfExists(safeRel);
    if (!handle) return null;
    try {
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      this.evictStaleHandle(safeRel, handle);
      return null;
    }
  }

  async statFile(relPath: string): Promise<CorpusFileStat> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    const handle = await this.getHandleIfExists(safeRel);
    if (!handle) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    try {
      const file = await handle.getFile();
      return {
        exists: true,
        size: file.size,
        modifiedMs: file.lastModified
      };
    } catch {
      this.evictStaleHandle(safeRel, handle);
      return { exists: false, size: 0, modifiedMs: 0 };
    }
  }

  async ensureWritePermission(): Promise<boolean> {
    if (!this.writable) return false;
    try {
      if (typeof this.dirHandle.queryPermission === 'function') {
        const perm = await this.dirHandle.queryPermission({ mode: 'readwrite' });
        if (perm === 'granted') return true;
        if (typeof this.dirHandle.requestPermission === 'function') {
          const requested = await this.dirHandle.requestPermission({ mode: 'readwrite' });
          return requested === 'granted';
        }
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  writeFile(relPath: string, bytes: Uint8Array): Promise<void> {
    const safeRel = sanitizeAdapterWritePath(relPath);
    if (!safeRel) {
      return Promise.reject(new Error(`非法写入文件路径: ${relPath}`));
    }

    const copy = bytes.slice();
    const task = this.writeQueue.then(async () => {
      if (!this.writable) {
        const entry = { relPath: safeRel, bytes: copy };
        this.modifiedFallbackExact.set(safeRel, entry);
        this.modifiedFallbackByLower.set(safeRel.toLowerCase(), entry);
        await idbPutEntry({
          key: `${this.rootKey}::${safeRel}`,
          rootKey: this.rootKey,
          relPath: safeRel,
          bytes: copy,
          updatedAt: Date.now()
        });
        return;
      }

      const permitted = await this.ensureWritePermission();
      if (!permitted) {
        throw new Error('目录写入权限已失效，请重新授权或使用「导出修改 (.zip)」保存。');
      }

      // 优先精确匹配已有句柄，杜绝读 001.textgrid 却覆写到 001.TextGrid
      let targetName = safeRel;
      let handle: FsaFileHandle | null = this.fileHandleByExact.get(safeRel) ?? null;

      if (!handle) {
        try {
          handle = await this.dirHandle.getFileHandle(safeRel, { create: false });
          targetName = handle.name || safeRel;
        } catch {
          handle = null;
        }
      }

      if (!handle) {
        const lowerExisting = this.fileHandleByLower.get(safeRel.toLowerCase());
        if (lowerExisting) {
          try {
            await lowerExisting.getFile();
            handle = lowerExisting;
            targetName = lowerExisting.name || safeRel;
          } catch {
            this.evictStaleHandle(safeRel, lowerExisting);
            handle = null;
          }
        }
      }

      if (!handle) {
        handle = await this.dirHandle.getFileHandle(safeRel, { create: true });
        targetName = handle.name || safeRel;
      }

      this.fileHandleByExact.set(targetName, handle);
      if (!this.fileHandleByLower.has(targetName.toLowerCase())) {
        this.fileHandleByLower.set(targetName.toLowerCase(), handle);
      }

      const writable = await handle.createWritable();
      try {
        await writable.write(copy as unknown as BufferSource);
        await writable.close();
      } catch (err) {
        try {
          await writable.abort?.();
        } catch {
          // ignore
        }
        throw err;
      }
    });
    this.writeQueue = task.catch(() => undefined);
    return task;
  }

  async exportModifiedZip(
    bridge: PlatformBridge,
    overrides?: CorpusZipOverrideEntry[]
  ): Promise<{ bytes: Uint8Array; fileCount: number }> {
    const baseEntries: ZipEntryInput[] = Array.from(this.modifiedFallbackExact.values()).map(
      (item) => ({
        name: item.relPath,
        data: item.bytes
      })
    );
    const entries = mergeZipEntries(baseEntries, overrides);
    const bytes = await bridge.buildZipStore(entries);
    return { bytes, fileCount: entries.length };
  }

  async clearPendingExports(): Promise<void> {
    this.modifiedFallbackExact.clear();
    this.modifiedFallbackByLower.clear();
    await idbDeleteRootEntries(this.rootKey);
  }

  getPendingExportCount(): number {
    return this.modifiedFallbackExact.size;
  }

  dispose(): void {
    this.fileHandleByExact.clear();
    this.fileHandleByLower.clear();
    this.modifiedFallbackExact.clear();
    this.modifiedFallbackByLower.clear();
  }
}

// ---------- 3. Web 降级模式适配器（file:// / Firefox / Safari） ----------

class WebFallbackCorpusAdapter implements CorpusWorkspaceAdapter {
  readonly projectId = createProjectId();
  readonly rootKey: string;
  readonly projectName: string;
  readonly mode = 'web-fallback' as const;
  readonly writable = false;
  readonly readOnlyReason =
    '当前浏览器环境不支持直接写入本地文件夹，修改已暂存到本地缓存，请完成后导出压缩包。';

  private readonly filesByExact = new Map<string, { relPath: string; file: File }>();
  private readonly filesByLower = new Map<string, { relPath: string; file: File }>();
  private readonly modifiedByExact = new Map<string, { relPath: string; bytes: Uint8Array }>();
  private readonly modifiedByLower = new Map<string, { relPath: string; bytes: Uint8Array }>();
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(projectName: string, fileEntries: Array<{ relPath: string; file: File }>) {
    this.projectName = projectName || '语料文件夹';
    const audioFingerprintEntries: Array<{ name: string; sizeBytes: number }> = [];
    const tgFingerprintNames: string[] = [];

    for (const entry of fileEntries) {
      const safeRel = sanitizeAdapterReadPath(entry.relPath);
      if (!safeRel) continue;
      if (this.filesByExact.has(safeRel)) continue;

      const normalizedEntry = { relPath: safeRel, file: entry.file };
      this.filesByExact.set(safeRel, normalizedEntry);
      const lower = safeRel.toLowerCase();
      const prevLower = this.filesByLower.get(lower);
      if (!prevLower || safeRel < prevLower.relPath) {
        this.filesByLower.set(lower, normalizedEntry);
      }

      if (!safeRel.startsWith('.')) {
        const { stem, ext } = splitFileName(safeRel);
        if (stem) {
          if (AUDIO_EXTENSIONS.has(ext)) {
            audioFingerprintEntries.push({
              name: safeRel,
              sizeBytes: entry.file.size
            });
          } else if (ext === 'textgrid') {
            tgFingerprintNames.push(safeRel);
          }
        }
      }
    }

    this.rootKey = buildWebCorpusRootKey(
      'web-fallback',
      this.projectName,
      selectWebFingerprintEntries(audioFingerprintEntries, tgFingerprintNames)
    );
  }

  resolveNativePath(): null {
    return null;
  }

  async scan(): Promise<CorpusDirScanResult> {
    // 恢复同一目录之前暂存在 IndexedDB 中的修改（过滤非法文件名）
    const cachedRows = await idbLoadRootEntries(this.rootKey);
    for (const row of cachedRows) {
      const safeRel = sanitizeAdapterWritePath(row.relPath);
      if (!safeRel) continue;
      const item = { relPath: safeRel, bytes: row.bytes };
      this.modifiedByExact.set(safeRel, item);
      this.modifiedByLower.set(safeRel.toLowerCase(), item);
    }

    const audioFiles: CorpusScannedAudioFile[] = [];
    const textGridByExact = new Map<string, CorpusScannedFileEntry>();
    const wordListFiles: string[] = [];
    let hasProjectFile = false;
    let projectFileRelPath = CORPUS_PROJECT_FILENAME;

    for (const { relPath, file } of this.filesByExact.values()) {
      if (relPath.toLowerCase() === CORPUS_PROJECT_FILENAME) {
        if (!hasProjectFile || relPath === CORPUS_PROJECT_FILENAME) {
          hasProjectFile = true;
          projectFileRelPath = relPath;
        }
        continue;
      }
      if (relPath.startsWith('.')) continue;

      const { stem, ext } = splitFileName(relPath);
      if (!stem) continue;

      if (AUDIO_EXTENSIONS.has(ext)) {
        audioFiles.push({
          relPath,
          stem,
          duration: null,
          sizeBytes: file.size,
          modifiedMs: file.lastModified
        });
      } else if (ext === 'textgrid') {
        textGridByExact.set(relPath, {
          relPath,
          stem,
          sizeBytes: file.size,
          modifiedMs: file.lastModified
        });
      } else if (WORDLIST_EXTENSIONS.has(ext)) {
        wordListFiles.push(relPath);
      }
    }

    for (const { relPath, bytes } of this.modifiedByExact.values()) {
      const lower = relPath.toLowerCase();
      if (lower === CORPUS_PROJECT_FILENAME) {
        hasProjectFile = true;
        projectFileRelPath = relPath;
        continue;
      }
      const { stem, ext } = splitFileName(relPath);
      if (ext === 'textgrid' && stem) {
        textGridByExact.set(relPath, {
          relPath,
          stem,
          sizeBytes: bytes.length,
          modifiedMs: Date.now()
        });
      }
    }

    const textGridFiles = Array.from(textGridByExact.values());
    audioFiles.sort((a, b) => compareRelPathDeterministic(a.relPath, b.relPath));
    textGridFiles.sort((a, b) => compareRelPathDeterministic(a.relPath, b.relPath));
    wordListFiles.sort(compareRelPathDeterministic);

    return {
      dirPath: this.projectName,
      dirName: this.projectName,
      audioFiles,
      textGridFiles,
      hasProjectFile,
      projectFileRelPath,
      wordListFiles
    };
  }

  async readFile(relPath: string): Promise<Uint8Array> {
    if (!sanitizeAdapterReadPath(relPath)) {
      throw new Error(`非法文件路径: ${relPath}`);
    }
    const bytes = await this.readFileIfExists(relPath);
    if (!bytes) {
      throw new Error(`找不到文件: ${relPath}`);
    }
    return bytes;
  }

  async readFileIfExists(relPath: string): Promise<Uint8Array | null> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) return null;

    const exactMod = this.modifiedByExact.get(safeRel);
    if (exactMod) return exactMod.bytes.slice();
    const exactFile = this.filesByExact.get(safeRel);
    if (exactFile) return new Uint8Array(await exactFile.file.arrayBuffer());

    const lower = safeRel.toLowerCase();
    const lowerMod = this.modifiedByLower.get(lower);
    if (lowerMod) return lowerMod.bytes.slice();
    const lowerFile = this.filesByLower.get(lower);
    if (!lowerFile) return null;
    return new Uint8Array(await lowerFile.file.arrayBuffer());
  }

  async statFile(relPath: string): Promise<CorpusFileStat> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    const entry =
      this.filesByExact.get(safeRel) ?? this.filesByLower.get(safeRel.toLowerCase());
    if (!entry) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    return {
      exists: true,
      size: entry.file.size,
      modifiedMs: entry.file.lastModified
    };
  }

  writeFile(relPath: string, bytes: Uint8Array): Promise<void> {
    const safeRel = sanitizeAdapterWritePath(relPath);
    if (!safeRel) {
      return Promise.reject(new Error(`非法写入文件路径: ${relPath}`));
    }

    const copy = bytes.slice();
    const existingDisk =
      this.filesByExact.get(safeRel) ?? this.filesByLower.get(safeRel.toLowerCase());
    const targetRel =
      this.filesByExact.has(safeRel) || !existingDisk ? safeRel : existingDisk.relPath;
    const item = { relPath: targetRel, bytes: copy };
    this.modifiedByExact.set(targetRel, item);
    this.modifiedByLower.set(targetRel.toLowerCase(), item);

    const task = this.writeQueue.then(async () => {
      await idbPutEntry({
        key: `${this.rootKey}::${targetRel}`,
        rootKey: this.rootKey,
        relPath: targetRel,
        bytes: copy,
        updatedAt: Date.now()
      });
    });
    this.writeQueue = task.catch(() => undefined);
    return task;
  }

  async exportModifiedZip(
    bridge: PlatformBridge,
    overrides?: CorpusZipOverrideEntry[]
  ): Promise<{ bytes: Uint8Array; fileCount: number }> {
    const baseEntries: ZipEntryInput[] = Array.from(this.modifiedByExact.values()).map(
      (item) => ({
        name: item.relPath,
        data: item.bytes
      })
    );
    const entries = mergeZipEntries(baseEntries, overrides);
    const bytes = await bridge.buildZipStore(entries);
    return { bytes, fileCount: entries.length };
  }

  async clearPendingExports(): Promise<void> {
    this.modifiedByExact.clear();
    this.modifiedByLower.clear();
    await idbDeleteRootEntries(this.rootKey);
  }

  getPendingExportCount(): number {
    return this.modifiedByExact.size;
  }

  dispose(): void {
    this.filesByExact.clear();
    this.filesByLower.clear();
    this.modifiedByExact.clear();
    this.modifiedByLower.clear();
  }
}

// ---------- 4. 内存示例适配器（用于内置文件夹项目示例） ----------

class MemoryCorpusAdapter implements CorpusWorkspaceAdapter {
  readonly projectId = createProjectId();
  readonly rootKey: string;
  readonly projectName: string;
  readonly mode = 'web-fallback' as const;
  readonly writable = true;

  private readonly filesByExact = new Map<
    string,
    { relPath: string; bytes: Uint8Array; modifiedMs: number }
  >();
  private readonly filesByLower = new Map<
    string,
    { relPath: string; bytes: Uint8Array; modifiedMs: number }
  >();

  constructor(
    rootKey: string,
    projectName: string,
    initialFiles: Array<{ relPath: string; bytes: Uint8Array }>
  ) {
    this.rootKey = rootKey;
    this.projectName = projectName;
    const now = Date.now();
    for (const f of initialFiles) {
      const safeRel = sanitizeAdapterReadPath(f.relPath);
      if (!safeRel) continue;
      const entry = {
        relPath: safeRel,
        bytes: f.bytes.slice(),
        modifiedMs: now
      };
      this.filesByExact.set(safeRel, entry);
      const lower = safeRel.toLowerCase();
      const prev = this.filesByLower.get(lower);
      if (!prev || safeRel < prev.relPath) {
        this.filesByLower.set(lower, entry);
      }
    }
  }

  resolveNativePath(): null {
    return null;
  }

  async scan(): Promise<CorpusDirScanResult> {
    const audioFiles: CorpusScannedAudioFile[] = [];
    const textGridFiles: CorpusScannedFileEntry[] = [];
    const wordListFiles: string[] = [];
    let hasProjectFile = false;
    let projectFileRelPath = CORPUS_PROJECT_FILENAME;

    for (const { relPath, bytes, modifiedMs } of this.filesByExact.values()) {
      if (relPath.toLowerCase() === CORPUS_PROJECT_FILENAME) {
        if (!hasProjectFile || relPath === CORPUS_PROJECT_FILENAME) {
          hasProjectFile = true;
          projectFileRelPath = relPath;
        }
        continue;
      }
      if (relPath.startsWith('.')) continue;

      const { stem, ext } = splitFileName(relPath);
      if (!stem) continue;

      if (AUDIO_EXTENSIONS.has(ext)) {
        audioFiles.push({
          relPath,
          stem,
          duration: null,
          sizeBytes: bytes.length,
          modifiedMs
        });
      } else if (ext === 'textgrid') {
        textGridFiles.push({
          relPath,
          stem,
          sizeBytes: bytes.length,
          modifiedMs
        });
      } else if (WORDLIST_EXTENSIONS.has(ext)) {
        wordListFiles.push(relPath);
      }
    }

    audioFiles.sort((a, b) => compareRelPathDeterministic(a.relPath, b.relPath));
    textGridFiles.sort((a, b) => compareRelPathDeterministic(a.relPath, b.relPath));
    wordListFiles.sort(compareRelPathDeterministic);

    return {
      dirPath: this.projectName,
      dirName: this.projectName,
      audioFiles,
      textGridFiles,
      hasProjectFile,
      projectFileRelPath,
      wordListFiles
    };
  }

  async readFile(relPath: string): Promise<Uint8Array> {
    if (!sanitizeAdapterReadPath(relPath)) {
      throw new Error(`非法文件路径: ${relPath}`);
    }
    const bytes = await this.readFileIfExists(relPath);
    if (!bytes) {
      throw new Error(`找不到文件: ${relPath}`);
    }
    return bytes;
  }

  async readFileIfExists(relPath: string): Promise<Uint8Array | null> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) return null;
    const entry =
      this.filesByExact.get(safeRel) ?? this.filesByLower.get(safeRel.toLowerCase());
    return entry ? entry.bytes.slice() : null;
  }

  async statFile(relPath: string): Promise<CorpusFileStat> {
    const safeRel = sanitizeAdapterReadPath(relPath);
    if (!safeRel) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    const entry =
      this.filesByExact.get(safeRel) ?? this.filesByLower.get(safeRel.toLowerCase());
    if (!entry) {
      return { exists: false, size: 0, modifiedMs: 0 };
    }
    return {
      exists: true,
      size: entry.bytes.length,
      modifiedMs: entry.modifiedMs
    };
  }

  async writeFile(relPath: string, bytes: Uint8Array): Promise<void> {
    const safeRel = sanitizeAdapterWritePath(relPath);
    if (!safeRel) {
      throw new Error(`非法写入文件路径: ${relPath}`);
    }
    const existing =
      this.filesByExact.get(safeRel) ?? this.filesByLower.get(safeRel.toLowerCase());
    const targetRel =
      this.filesByExact.has(safeRel) || !existing ? safeRel : existing.relPath;
    const entry = {
      relPath: targetRel,
      bytes: bytes.slice(),
      modifiedMs: Date.now()
    };
    this.filesByExact.set(targetRel, entry);
    this.filesByLower.set(targetRel.toLowerCase(), entry);
  }

  async exportModifiedZip(
    bridge: PlatformBridge,
    overrides?: CorpusZipOverrideEntry[]
  ): Promise<{ bytes: Uint8Array; fileCount: number }> {
    const baseEntries: ZipEntryInput[] = Array.from(this.filesByExact.values()).map((item) => ({
      name: item.relPath,
      data: item.bytes
    }));
    const entries = mergeZipEntries(baseEntries, overrides);
    const bytes = await bridge.buildZipStore(entries);
    return { bytes, fileCount: entries.length };
  }

  getPendingExportCount(): number {
    return 0;
  }

  dispose(): void {
    this.filesByExact.clear();
    this.filesByLower.clear();
  }
}

export function createMemoryCorpusAdapter(opts: {
  rootKey: string;
  projectName: string;
  files: Array<{ relPath: string; bytes: Uint8Array }>;
}): CorpusWorkspaceAdapter {
  const adapter = new MemoryCorpusAdapter(opts.rootKey, opts.projectName, opts.files);
  registerCorpusAdapter(adapter);
  return adapter;
}

// ---------- 工厂入口 ----------

export function isWebDirectoryPickerSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
      'function'
  );
}

/**
 * Tauri 桌面端打开文件夹工作区适配器；若未传 dirPath 则弹出原生目录选择框。
 */
export async function openTauriCorpusAdapter(
  bridge: PlatformBridge,
  dirPath?: string,
  opts?: { platform?: string }
): Promise<CorpusWorkspaceAdapter | null> {
  const chosenDir = dirPath || (await bridge.openNativeDirectoryDialog({ title: '选择文件夹' }));
  if (!chosenDir) return null;
  const adapter = new TauriCorpusAdapter(bridge, chosenDir, opts?.platform);
  registerCorpusAdapter(adapter);
  return adapter;
}

/**
 * 将已获得的 FileSystemDirectoryHandle 包装为 Web FSA 文件夹工作区适配器（用于目录选择器或拖拽文件夹）。
 */
export async function createWebFsaCorpusAdapterFromHandle(
  rawHandle: unknown
): Promise<CorpusWorkspaceAdapter | null> {
  const dirHandle = rawHandle as FsaDirectoryHandle | null;
  if (!dirHandle || dirHandle.kind !== 'directory' || typeof dirHandle.entries !== 'function') {
    return null;
  }

  let writable = true;
  let readOnlyReason: string | undefined;
  try {
    const perm = (await dirHandle.queryPermission?.({ mode: 'readwrite' })) ?? 'granted';
    if (perm !== 'granted') {
      const req = (await dirHandle.requestPermission?.({ mode: 'readwrite' })) ?? 'denied';
      if (req !== 'granted') {
        writable = false;
        readOnlyReason = '未授予文件夹写入权限，修改将暂存到本地缓存，请完成后导出压缩包。';
      }
    }
  } catch {
    writable = false;
    readOnlyReason = '浏览器限制了目录写入权限，修改将暂存到本地缓存，请完成后导出压缩包。';
  }

  const initialAudioEntries: Array<{ name: string; sizeBytes: number }> = [];
  const initialTgNames: string[] = [];
  try {
    for await (const [rawName, handle] of dirHandle.entries()) {
      if (handle.kind !== 'file') continue;
      const safeName = sanitizeAdapterReadPath(rawName);
      if (!safeName || safeName.startsWith('.')) continue;
      const { stem, ext } = splitFileName(safeName);
      if (!stem) continue;
      if (AUDIO_EXTENSIONS.has(ext)) {
        let sizeBytes = 0;
        try {
          const f = await handle.getFile();
          sizeBytes = f.size;
        } catch {
          sizeBytes = 0;
        }
        initialAudioEntries.push({ name: safeName, sizeBytes });
      } else if (ext === 'textgrid') {
        initialTgNames.push(safeName);
      }
    }
  } catch {
    // 扫描阶段会再次刷新目录指纹
  }

  const adapter = new WebFsaCorpusAdapter(
    dirHandle,
    writable,
    readOnlyReason,
    selectWebFingerprintEntries(initialAudioEntries, initialTgNames)
  );
  registerCorpusAdapter(adapter);
  return adapter;
}

/**
 * Web Chromium 安全上下文打开文件夹工作区适配器（支持静默读写）。
 * 用户取消选择返回 null。
 */
export async function openWebFsaCorpusAdapter(): Promise<CorpusWorkspaceAdapter | null> {
  if (!isWebDirectoryPickerSupported()) return null;
  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FsaDirectoryHandle>;
    }
  ).showDirectoryPicker;

  let dirHandle: FsaDirectoryHandle;
  try {
    dirHandle = await picker({ mode: 'readwrite' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    throw err;
  }

  return createWebFsaCorpusAdapterFromHandle(dirHandle);
}

/**
 * 从 <input type="file" webkitdirectory> 或拖拽文件列表构造 Web 降级模式适配器：
 * - 优先提取一级目录内的文件；
 * - 若一级目录不含任何词表文件（音频或 TextGrid），仅当存在「唯一单个」包含词表文件的直接子目录时下钻一层；
 * - 多子目录或更深层级绝不以 `file.name` 压平互覆。
 */
export function createWebFallbackCorpusAdapter(
  fileList: FileList | File[],
  projectNameOverride?: string
): CorpusWorkspaceAdapter | null {
  const files = Array.from(fileList);
  if (files.length === 0) return null;

  const explicitName = projectNameOverride?.trim() || '';
  let rootName = explicitName || '语料文件夹';
  const topLevel: Array<{ relPath: string; file: File }> = [];
  const subDirEntries = new Map<string, Array<{ relPath: string; file: File }>>();
  const subDirsWithCorpus = new Set<string>();

  for (const file of files) {
    const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    if (rawRel) {
      const parts = rawRel.split(/[\\/]/).filter(Boolean);
      if (parts.length >= 2 && !explicitName && rootName === '语料文件夹') {
        rootName = parts[0];
      }
      if (parts.length === 1) {
        topLevel.push({ relPath: parts[0], file });
      } else if (parts.length === 2) {
        topLevel.push({ relPath: parts[1], file });
      } else if (parts.length === 3) {
        const subDir = parts[1];
        const childName = parts[2];
        let list = subDirEntries.get(subDir);
        if (!list) {
          list = [];
          subDirEntries.set(subDir, list);
        }
        list.push({ relPath: childName, file });
        if (isCorpusEntryFileName(childName)) {
          subDirsWithCorpus.add(subDir);
        }
      }
      // parts.length >= 4 的深层嵌套目录一律忽略，绝不以 file.name 扁平化互覆
    } else {
      topLevel.push({ relPath: file.name, file });
    }
  }

  const topHasCorpusFiles = topLevel.some((entry) => isCorpusEntryFileName(entry.relPath));
  let selectedEntries = topLevel;

  if (!topHasCorpusFiles && subDirsWithCorpus.size === 1) {
    const onlySubDir = Array.from(subDirsWithCorpus)[0];
    selectedEntries = subDirEntries.get(onlySubDir) ?? [];
    if (!explicitName) {
      rootName = onlySubDir;
    }
  }

  const adapter = new WebFallbackCorpusAdapter(rootName, selectedEntries);
  registerCorpusAdapter(adapter);
  return adapter;
}

/**
 * Web 端统一入口：优先调用 showDirectoryPicker，不可用时回退到传入的 webkitdirectory 文件选择器。
 */
export async function openWebCorpusAdapter(
  pickFallbackFiles?: () => Promise<FileList | File[] | null>
): Promise<CorpusWorkspaceAdapter | null> {
  if (isWebDirectoryPickerSupported()) {
    return openWebFsaCorpusAdapter();
  }
  if (!pickFallbackFiles) return null;
  const files = await pickFallbackFiles();
  if (!files || files.length === 0) return null;
  return createWebFallbackCorpusAdapter(files);
}
