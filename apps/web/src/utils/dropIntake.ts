import type { DroppedPathInfo } from '../bridge/types';

export const BULK_DROP_NEW_TAB_THRESHOLD = 5;
export const BULK_DROP_STANDALONE_AUDIO_THRESHOLD = 2;
export const BULK_DROP_DIRECTORY_THRESHOLD = 2;
export const BULK_DROP_TOTAL_ENTRIES_THRESHOLD = 8;
export const BULK_DROP_MAX_INDIVIDUAL_TABS = 20;
export const WEBKIT_DIR_SCAN_MAX_ENTRIES = 2500;
export const PRAAT_SNIFF_PREFIX_BYTES = 4096;
export const PRAAT_SNIFF_MAX_BYTES = 20 * 1024 * 1024;

const AUDIO_PRIORITY_LIST = ['wav', 'flac', 'mp3', 'm4a', 'ogg', 'aac', 'opus', 'webm'] as const;
const AUDIO_PRIORITY_MAP = new Map<string, number>(
  AUDIO_PRIORITY_LIST.map((ext, idx) => [ext, idx])
);
const AUDIO_EXTENSIONS = new Set<string>(AUDIO_PRIORITY_LIST);
const DOC_EXTENSIONS = new Set(['textgrid', 'collection', 'intervaltier', 'texttier', 'txt']);
const WORDLIST_EXTENSIONS = new Set(['csv', 'tsv', 'xlsx']);
const CORPUS_PROJECT_META_FILENAME = '.tgrid-project.json';
const STYLE_SIDECAR_SUFFIX = '.tgstyle.json';
const IGNORED_SYSTEM_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

export interface DropDirectoryHandleLike {
  kind: 'directory';
  name: string;
  entries(): AsyncIterableIterator<[string, unknown]>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<unknown>;
  queryPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission?(opts?: { mode?: 'read' | 'readwrite' }): Promise<PermissionState>;
}

export interface DropInputEntry {
  id: string;
  name: string;
  isDir: boolean;
  size: number;
  path?: string | null;
  parentDir?: string | null;
  file?: File | null;
  /** Web 端拖入文件夹时，优先保留可写 File System Access 目录句柄 */
  dirHandle?: DropDirectoryHandleLike | null;
  /** Web 端降级 webkitGetAsEntry 读取到的一级文件列表 */
  dirFiles?: File[] | null;
  /** 内容嗅探得到的格式分类（用于扩展名缺失或非标准扩展名的 Praat 文件） */
  sniffedKind?: 'textgrid' | null;
  /** 可选的文件头部字节样本，用于在同步 analyzeDropIntake 中对未知扩展名文件进行内容嗅探 */
  prefixBytes?: Uint8Array | null;
}

export interface DropDirectoryCandidate {
  id: string;
  name: string;
  path?: string | null;
  dirHandle?: DropDirectoryHandleLike | null;
  dirFiles?: File[] | null;
  alreadyOpenTabId: string | null;
}

export type DropOpenUnitKind = 'paired' | 'doc' | 'audio' | 'svg';

export interface DropOpenUnit {
  id: string;
  kind: DropOpenUnitKind;
  stem: string;
  label: string;
  size: number;
  doc?: DropInputEntry;
  audio?: DropInputEntry;
  styleSidecar?: DropInputEntry;
  alreadyOpenTabId: string | null;
}

export interface DropAlreadyOpenItem {
  id: string;
  name: string;
  tabId: string;
  isDir: boolean;
  path?: string | null;
}

export interface DropUnsupportedItem {
  id: string;
  name: string;
  size: number;
}

export type DropCorpusRecommendation =
  | {
      mode: 'tauri-dir';
      dirPath: string;
      folderName: string;
      preferredItemStem?: string;
      itemCount: number;
    }
  | {
      mode: 'web-files';
      folderName: string;
      files: File[];
      filePaths?: string[];
      preferredItemStem?: string;
      itemCount: number;
    };

export interface DropExistingMatcher {
  findOpenFileTabId?: (path: string) => string | null;
  findOpenCorpusTabId?: (dirPath: string) => string | null;
}

export type DropIntakeDecision = 'empty' | 'switch-existing' | 'direct' | 'confirm';

export interface DropIntakePlan {
  totalRawCount: number;
  directories: DropDirectoryCandidate[];
  openUnits: DropOpenUnit[];
  corpusEligibleEntries: DropInputEntry[];
  standaloneStyleFiles: DropInputEntry[];
  alreadyOpen: DropAlreadyOpenItem[];
  unsupported: DropUnsupportedItem[];
  pairedCount: number;
  standaloneDocCount: number;
  standaloneAudioCount: number;
  svgCount: number;
  newDirectoryCount: number;
  estimatedNewTabs: number;
  selectableNewCount: number;
  exceedsIndividualCap: boolean;
  corpusRecommendation: DropCorpusRecommendation | null;
  decision: DropIntakeDecision;
  triggerReasons: string[];
}

export function splitFileStemAndExt(filename: string): { stem: string; ext: string } {
  const normalized = filename.normalize('NFC');
  const base = normalized.split(/[\\/]/).pop() || normalized;
  const lower = base.toLowerCase();
  if (lower.endsWith(STYLE_SIDECAR_SUFFIX) && base.length > STYLE_SIDECAR_SUFFIX.length) {
    return {
      stem: base.slice(0, base.length - STYLE_SIDECAR_SUFFIX.length).normalize('NFC'),
      ext: 'tgstyle.json'
    };
  }
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return { stem: base.normalize('NFC'), ext: '' };
  return {
    stem: base.slice(0, dot).normalize('NFC'),
    ext: base.slice(dot + 1).toLowerCase()
  };
}

export function classifyExtension(
  filename: string
): 'doc' | 'audio' | 'style' | 'svg' | 'unsupported' {
  const normalized = filename.normalize('NFC');
  const base = (normalized.split(/[\\/]/).pop() || normalized).trim();
  if (!base) return 'unsupported';
  const lower = base.toLowerCase();
  if (IGNORED_SYSTEM_NAMES.has(lower) || base.startsWith('.')) {
    return 'unsupported';
  }
  const { stem, ext } = splitFileStemAndExt(base);
  if (!stem || !ext) return 'unsupported';
  if (ext === 'tgstyle.json') return 'style';
  if (ext === 'svg') return 'svg';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (DOC_EXTENSIONS.has(ext)) return 'doc';
  return 'unsupported';
}

function looksLikeUtf16Prefix(prefix: Uint8Array): 'be' | 'le' | null {
  if (prefix.byteLength >= 2) {
    if (prefix[0] === 0xfe && prefix[1] === 0xff) return 'be';
    if (prefix[0] === 0xff && prefix[1] === 0xfe) return 'le';
  }
  const len = Math.min(prefix.byteLength, 256);
  const totalPairs = Math.floor(len / 2);
  if (totalPairs < 4) return null;
  let beAscii = 0;
  let leAscii = 0;
  for (let i = 0; i + 1 < len; i += 2) {
    const b0 = prefix[i];
    const b1 = prefix[i + 1];
    if (b0 === 0 && b1 !== 0 && b1 < 0x80) beAscii++;
    else if (b1 === 0 && b0 !== 0 && b0 < 0x80) leAscii++;
  }
  const dom = Math.max(beAscii, leAscii);
  const opp = Math.min(beAscii, leAscii);
  if (dom >= 4 && dom * 10 >= totalPairs * 3 && (opp === 0 || (opp * 20 <= totalPairs && opp * 6 <= dom))) {
    return beAscii >= leAscii ? 'be' : 'le';
  }
  return null;
}

function startsWithMagic(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.byteLength < magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

/**
 * Inspects up to the first 4096 bytes of a file to determine whether it looks like
 * a Praat TextGrid / Collection / Tier document (binary, text, UTF-16, Markdown-fenced,
 * HTML-entity-escaped, or headerless with Praat structural anchors).
 */
export function sniffPraatTextPrefix(bytes: Uint8Array): boolean {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8) {
    return false;
  }

  const prefix = bytes.subarray(0, Math.min(bytes.byteLength, PRAAT_SNIFF_PREFIX_BYTES));

  // Praat binary header: "ooBinaryFile"
  if (
    startsWithMagic(prefix, [0x6f, 0x6f, 0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x46, 0x69, 0x6c, 0x65])
  ) {
    return true;
  }

  // Reject well-known non-Praat binary signatures
  if (
    startsWithMagic(prefix, [0x89, 0x50, 0x4e, 0x47]) || // PNG
    startsWithMagic(prefix, [0x25, 0x50, 0x44, 0x46, 0x2d]) || // %PDF-
    startsWithMagic(prefix, [0x50, 0x4b, 0x03, 0x04]) || // ZIP
    startsWithMagic(prefix, [0x50, 0x4b, 0x05, 0x06]) || // ZIP empty
    startsWithMagic(prefix, [0x1f, 0x8b]) || // GZIP
    startsWithMagic(prefix, [0xff, 0xd8, 0xff]) || // JPEG
    startsWithMagic(prefix, [0x52, 0x49, 0x46, 0x46]) || // RIFF/WAV
    startsWithMagic(prefix, [0x66, 0x4c, 0x61, 0x43]) || // fLaC
    startsWithMagic(prefix, [0x4f, 0x67, 0x67, 0x53]) || // OggS
    startsWithMagic(prefix, [0x7f, 0x45, 0x4c, 0x46]) || // ELF
    startsWithMagic(prefix, [0x00, 0x61, 0x73, 0x6d]) // WASM
  ) {
    return false;
  }

  let text: string;
  const utf16Kind = looksLikeUtf16Prefix(prefix);
  if (utf16Kind) {
    const hasBom =
      (prefix[0] === 0xfe && prefix[1] === 0xff) || (prefix[0] === 0xff && prefix[1] === 0xfe);
    const slice = hasBom ? prefix.subarray(2) : prefix;
    const evenLen = slice.byteLength - (slice.byteLength % 2);
    text = new TextDecoder(utf16Kind === 'be' ? 'utf-16be' : 'utf-16le', { fatal: false }).decode(
      slice.subarray(0, evenLen)
    );
  } else {
    let badCtrl = 0;
    for (let i = 0; i < prefix.byteLength; i++) {
      const b = prefix[i];
      if (b === 0x00 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x0b)) {
        badCtrl++;
      }
    }
    if (badCtrl > Math.max(2, Math.floor(prefix.byteLength * 0.05))) {
      return false;
    }
    const slice =
      prefix.byteLength >= 3 && prefix[0] === 0xef && prefix[1] === 0xbb && prefix[2] === 0xbf
        ? prefix.subarray(3)
        : prefix;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(slice);
    } catch {
      text = new TextDecoder('windows-1252', { fatal: false }).decode(slice);
    }
  }

  // Reject JSON payloads even if strings happen to mention Praat keywords
  if (/^\s*[\[{]\s*"/.test(text)) {
    return false;
  }

  const hasChronological = /Praat\s+chronological/i.test(text);
  if (hasChronological) return true;

  const hasOoTextFile = /\booTextFile\b/.test(text);
  const hasFileType = /\bFile\s+type\s*[=＝]/i.test(text);
  const hasObjectClass =
    /\bObject\s+class\s*[=＝]\s*(?:"|&quot;|“)?[^\n"]*(?:TextGrid|Collection|IntervalTier|TextTier)/i.test(
      text
    );
  const hasTierClass = /\b(?:IntervalTier|TextTier)\b/.test(text);
  const hasTiersExists = /\btiers[?？]\s*(?:<exists>|&lt;exists&gt;)/i.test(text);
  const hasXmin = /\bxmin\s*[=＝]/i.test(text);
  const hasXmax = /\bxmax\s*[=＝]/i.test(text);
  const hasItemAnchor = /\b(?:item|intervals|points)\s*\[\s*\d*\s*\]\s*[:：]/i.test(text);

  if (
    hasOoTextFile &&
    (hasFileType ||
      hasObjectClass ||
      hasTierClass ||
      hasTiersExists ||
      hasXmin ||
      hasXmax ||
      /\b(?:TextGrid|Collection)\b/.test(text))
  ) {
    return true;
  }
  if (hasObjectClass && (hasXmin || hasXmax || hasTiersExists || hasTierClass)) {
    return true;
  }
  if (hasTiersExists && (hasXmin || hasXmax || hasTierClass || hasItemAnchor)) {
    return true;
  }
  if (hasTierClass && (hasXmin || hasXmax || hasItemAnchor)) {
    return true;
  }
  if (hasItemAnchor && hasXmin && hasXmax) {
    return true;
  }
  return false;
}

function isEligibleForPraatSniff(entry: DropInputEntry): boolean {
  if (entry.isDir) return false;
  const normalized = entry.name.normalize('NFC');
  const base = (normalized.split(/[\\/]/).pop() || normalized).trim();
  if (!base || base.startsWith('.') || IGNORED_SYSTEM_NAMES.has(base.toLowerCase())) {
    return false;
  }
  if (entry.size > PRAAT_SNIFF_MAX_BYTES) {
    return false;
  }
  if (isCorpusCompanionFileName(entry.name)) {
    return false;
  }
  return classifyExtension(entry.name) === 'unsupported';
}

function isSniffedPraatEntry(entry: DropInputEntry): boolean {
  if (!isEligibleForPraatSniff(entry)) return false;
  if (entry.sniffedKind === 'textgrid') return true;
  if (entry.prefixBytes instanceof Uint8Array && entry.prefixBytes.byteLength > 0) {
    return sniffPraatTextPrefix(entry.prefixBytes);
  }
  return false;
}

/**
 * Asynchronously sniffs unrecognized or extensionless drop entries (<= 20 MB)
 * by reading up to the first 4 KB from `File` or an optional native prefix reader.
 */
export async function sniffUnknownDropEntries(
  entries: DropInputEntry[],
  readPrefix?: (entry: DropInputEntry) => Promise<Uint8Array | null>
): Promise<DropInputEntry[]> {
  let changed = false;
  const result: DropInputEntry[] = [];
  for (const entry of entries) {
    if (!isEligibleForPraatSniff(entry) || entry.sniffedKind === 'textgrid') {
      result.push(entry);
      continue;
    }
    let prefix: Uint8Array | null = null;
    if (entry.prefixBytes instanceof Uint8Array && entry.prefixBytes.byteLength > 0) {
      prefix = entry.prefixBytes;
    } else if (entry.file && typeof entry.file.slice === 'function' && entry.file.size <= PRAAT_SNIFF_MAX_BYTES) {
      try {
        const buf = await entry.file.slice(0, PRAAT_SNIFF_PREFIX_BYTES).arrayBuffer();
        prefix = new Uint8Array(buf);
      } catch {
        prefix = null;
      }
    } else if (readPrefix) {
      try {
        prefix = await readPrefix(entry);
      } catch {
        prefix = null;
      }
    }
    if (prefix && sniffPraatTextPrefix(prefix)) {
      changed = true;
      result.push({ ...entry, sniffedKind: 'textgrid' });
    } else {
      result.push(entry);
    }
  }
  return changed ? result : entries;
}

export function isCorpusCompanionFileName(filename: string): boolean {
  const normalized = filename.normalize('NFC');
  const base = (normalized.split(/[\\/]/).pop() || normalized).trim();
  if (!base) return false;
  const lower = base.toLowerCase();
  if (lower === CORPUS_PROJECT_META_FILENAME) return true;
  if (IGNORED_SYSTEM_NAMES.has(lower) || base.startsWith('.')) return false;
  const { stem, ext } = splitFileStemAndExt(base);
  return Boolean(stem) && WORDLIST_EXTENSIONS.has(ext);
}

export function isCorpusEligibleFileName(filename: string): boolean {
  if (isCorpusCompanionFileName(filename)) return true;
  const normalized = filename.normalize('NFC');
  const base = (normalized.split(/[\\/]/).pop() || normalized).trim();
  if (!base || base.startsWith('.')) return false;
  const { stem, ext } = splitFileStemAndExt(base);
  if (!stem || !ext) return false;
  return ext === 'textgrid' || AUDIO_EXTENSIONS.has(ext);
}

function isWebKitTopLevelRelevantFileName(filename: string): boolean {
  return isCorpusEligibleFileName(filename) || classifyExtension(filename) !== 'unsupported';
}

export function normalizeDropPathKey(rawPath: string): string {
  return rawPath
    .normalize('NFC')
    .trim()
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

export function getDirDisplayName(dirPath: string): string {
  const cleaned = dirPath.normalize('NFC').trim().replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned || '语料文件夹';
}

export function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function entriesFromDroppedPaths(infos: DroppedPathInfo[]): DropInputEntry[] {
  const seen = new Set<string>();
  const result: DropInputEntry[] = [];
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    if (!info || !info.exists || !info.path) continue;
    const key = normalizeDropPathKey(info.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const displayName = (info.name || getDirDisplayName(info.path)).normalize('NFC');
    result.push({
      id: `path_${i}_${key}`,
      name: displayName,
      isDir: Boolean(info.isDir),
      size: info.isDir ? 0 : Math.max(0, info.size || 0),
      path: info.path,
      parentDir: info.parentDir || ''
    });
  }
  return result;
}

export function entriesFromFiles(files: FileList | File[]): DropInputEntry[] {
  const list = Array.from(files);
  return list.map((file, i) => {
    const normName = file.name.normalize('NFC');
    return {
      id: `file_${i}_${normName}_${file.size}_${file.lastModified}`,
      name: normName,
      isDir: false,
      size: file.size,
      path: null,
      parentDir: null,
      file
    };
  });
}

export interface WebKitEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebKitEntryLike[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

function readWebKitFileEntry(entry: WebKitEntryLike): Promise<File | null> {
  return new Promise((resolve) => {
    if (!entry.file) {
      resolve(null);
      return;
    }
    try {
      entry.file(
        (file) => resolve(file),
        () => resolve(null)
      );
    } catch {
      resolve(null);
    }
  });
}

export async function readWebKitDirTopLevelFiles(
  dirEntry: WebKitEntryLike,
  maxScanEntries = WEBKIT_DIR_SCAN_MAX_ENTRIES
): Promise<File[]> {
  if (!dirEntry.createReader) return [];
  const reader = dirEntry.createReader();
  const candidateEntries: WebKitEntryLike[] = [];
  const cap = Number.isFinite(maxScanEntries) && maxScanEntries > 0 ? Math.trunc(maxScanEntries) : WEBKIT_DIR_SCAN_MAX_ENTRIES;
  let scannedTotal = 0;
  let hitCap = false;

  for (let guard = 0; guard < 512 && !hitCap; guard++) {
    const batch = await new Promise<WebKitEntryLike[]>((resolve) => {
      try {
        reader.readEntries(
          (rows) => resolve(rows || []),
          () => resolve([])
        );
      } catch {
        resolve([]);
      }
    });
    if (batch.length === 0) break;
    for (const child of batch) {
      scannedTotal += 1;
      if (scannedTotal > cap) {
        hitCap = true;
        break;
      }
      if (!child.isFile) continue;
      if (!isWebKitTopLevelRelevantFileName(child.name)) continue;
      candidateEntries.push(child);
    }
  }

  const files: File[] = [];
  for (const child of candidateEntries) {
    const f = await readWebKitFileEntry(child);
    if (f) files.push(f);
  }
  return files;
}

function isFsaDirectoryHandle(raw: unknown): raw is DropDirectoryHandleLike {
  return (
    Boolean(raw) &&
    typeof raw === 'object' &&
    (raw as { kind?: unknown }).kind === 'directory' &&
    typeof (raw as { entries?: unknown }).entries === 'function'
  );
}

function isFsaFileHandle(raw: unknown): raw is { kind: 'file'; name: string; getFile: () => Promise<File> } {
  return (
    Boolean(raw) &&
    typeof raw === 'object' &&
    (raw as { kind?: unknown }).kind === 'file' &&
    typeof (raw as { getFile?: unknown }).getFile === 'function'
  );
}

/**
 * 从浏览器的 DragEvent.dataTransfer 中轻量提取拖入条目。
 * 必须在 drop 事件同步栈中调用，避免浏览器清空 DataTransferItemList。
 */
export async function extractWebDropEntries(dataTransfer: DataTransfer): Promise<DropInputEntry[]> {
  const rawItems = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  if (rawItems.length === 0) {
    return dataTransfer.files?.length ? entriesFromFiles(dataTransfer.files) : [];
  }

  interface SyncCapturedItem {
    index: number;
    handlePromise: Promise<unknown> | null;
    webkitEntry: WebKitEntryLike | null;
    fallbackFile: File | null;
  }

  // 在事件同步阶段先捕获全部句柄、webkitEntry 与 File 引用
  const captured: SyncCapturedItem[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const item = rawItems[i];
    if (item.kind !== 'file') continue;
    const itemExt = item as DataTransferItem & {
      getAsFileSystemHandle?: () => Promise<unknown>;
      webkitGetAsEntry?: () => WebKitEntryLike | null;
    };
    let handlePromise: Promise<unknown> | null = null;
    if (typeof itemExt.getAsFileSystemHandle === 'function') {
      try {
        handlePromise = itemExt.getAsFileSystemHandle().catch(() => null);
      } catch {
        handlePromise = null;
      }
    }
    let webkitEntry: WebKitEntryLike | null = null;
    if (typeof itemExt.webkitGetAsEntry === 'function') {
      try {
        webkitEntry = itemExt.webkitGetAsEntry();
      } catch {
        webkitEntry = null;
      }
    }
    let fallbackFile: File | null = null;
    try {
      fallbackFile = item.getAsFile();
    } catch {
      fallbackFile = null;
    }
    captured.push({ index: i, handlePromise, webkitEntry, fallbackFile });
  }

  const entries: DropInputEntry[] = [];
  for (const cap of captured) {
    if (cap.handlePromise) {
      const handle = await cap.handlePromise;
      if (isFsaDirectoryHandle(handle)) {
        const normDirName = (handle.name || '语料文件夹').normalize('NFC');
        entries.push({
          id: `web_dir_fsa_${cap.index}_${normDirName}`,
          name: normDirName,
          isDir: true,
          size: 0,
          path: null,
          parentDir: null,
          dirHandle: handle
        });
        continue;
      }
      if (isFsaFileHandle(handle)) {
        try {
          const f = await handle.getFile();
          const normName = f.name.normalize('NFC');
          entries.push({
            id: `web_file_fsa_${cap.index}_${normName}_${f.size}`,
            name: normName,
            isDir: false,
            size: f.size,
            path: null,
            parentDir: null,
            file: f
          });
          continue;
        } catch {
          // 降级到 webkitEntry / fallbackFile
        }
      }
    }

    if (cap.webkitEntry?.isDirectory) {
      const dirFiles = await readWebKitDirTopLevelFiles(cap.webkitEntry);
      const normDirName = (cap.webkitEntry.name || '语料文件夹').normalize('NFC');
      entries.push({
        id: `web_dir_wk_${cap.index}_${normDirName}`,
        name: normDirName,
        isDir: true,
        size: 0,
        path: null,
        parentDir: null,
        dirFiles
      });
      continue;
    }

    if (cap.fallbackFile) {
      const f = cap.fallbackFile;
      const normName = f.name.normalize('NFC');
      entries.push({
        id: `web_file_${cap.index}_${normName}_${f.size}_${f.lastModified}`,
        name: normName,
        isDir: false,
        size: f.size,
        path: null,
        parentDir: null,
        file: f
      });
    } else if (cap.webkitEntry?.isFile) {
      const f = await readWebKitFileEntry(cap.webkitEntry);
      if (f) {
        const normName = f.name.normalize('NFC');
        entries.push({
          id: `web_file_wk_${cap.index}_${normName}_${f.size}`,
          name: normName,
          isDir: false,
          size: f.size,
          path: null,
          parentDir: null,
          file: f
        });
      }
    }
  }

  return sniffUnknownDropEntries(entries);
}

export function pairPriorityForAudio(filename: string): number {
  const { ext } = splitFileStemAndExt(filename);
  return AUDIO_PRIORITY_MAP.get(ext) ?? 99;
}

function pairPriorityForDoc(filename: string): number {
  const { ext } = splitFileStemAndExt(filename);
  if (ext === 'textgrid') return 0;
  if (ext === 'intervaltier' || ext === 'texttier') return 1;
  if (ext === 'collection') return 2;
  return 3;
}

function isCorpusCoreItemEntry(entry: DropInputEntry): boolean {
  const { stem, ext } = splitFileStemAndExt(entry.name);
  if (!stem || entry.name.normalize('NFC').trim().startsWith('.')) return false;
  return ext === 'textgrid' || isSniffedPraatEntry(entry) || AUDIO_EXTENSIONS.has(ext);
}

function makeGroupKey(entry: DropInputEntry): string {
  const { stem } = splitFileStemAndExt(entry.name);
  const parentKey = entry.parentDir ? normalizeDropPathKey(entry.parentDir) : '';
  return `${parentKey}::${stem.normalize('NFC').toLowerCase()}`;
}

/**
 * 为桌面端选中的散落本地文件构造按需读取单个文件的 File 兼容代理对象：
 * 仅读取用户拖入的具体文件路径，绝不扫描父目录。
 */
function createSelectedNativeFileShim(entry: DropInputEntry): File | null {
  if (entry.file) return entry.file;
  const nativePath = entry.path?.trim();
  if (!nativePath) return null;
  const normName = entry.name.normalize('NFC');
  const size = Math.max(0, entry.size || 0);
  const lastModified = Date.now();

  const shim = {
    name: normName,
    size,
    type: '',
    lastModified,
    webkitRelativePath: '',
    async arrayBuffer(): Promise<ArrayBuffer> {
      const { getPlatformBridge } = await import('../bridge/PlatformBridge');
      const opened = await getPlatformBridge().readNativeFile(nativePath);
      if (!opened) {
        throw new Error(`无法读取本地文件: ${nativePath}`);
      }
      const copy = new ArrayBuffer(opened.bytes.byteLength);
      new Uint8Array(copy).set(opened.bytes);
      return copy;
    },
    async text(): Promise<string> {
      const buf = await shim.arrayBuffer();
      return new TextDecoder('utf-8').decode(buf);
    },
    slice(_start?: number, _end?: number, contentType?: string): Blob {
      return new Blob([], { type: contentType || '' });
    },
    stream(): ReadableStream<Uint8Array> {
      return new ReadableStream({
        async start(controller) {
          try {
            const buf = await shim.arrayBuffer();
            controller.enqueue(new Uint8Array(buf));
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        }
      });
    }
  };

  return shim as unknown as File;
}

export function analyzeDropIntake(
  entries: DropInputEntry[],
  matcher?: DropExistingMatcher
): DropIntakePlan {
  const totalRawCount = entries.length;
  const directories: DropDirectoryCandidate[] = [];
  const docEntries: DropInputEntry[] = [];
  const audioEntries: DropInputEntry[] = [];
  const styleEntries: DropInputEntry[] = [];
  const svgEntries: DropInputEntry[] = [];
  const corpusCompanionEntries: DropInputEntry[] = [];
  const unsupported: DropUnsupportedItem[] = [];
  const alreadyOpen: DropAlreadyOpenItem[] = [];
  const seenOpenTabs = new Set<string>();

  for (const entry of entries) {
    if (entry.isDir) {
      const openTabId =
        entry.path && matcher?.findOpenCorpusTabId
          ? matcher.findOpenCorpusTabId(entry.path)
          : null;
      const normDirName = entry.name.normalize('NFC');
      if (openTabId && !seenOpenTabs.has(`dir:${openTabId}`)) {
        seenOpenTabs.add(`dir:${openTabId}`);
        alreadyOpen.push({
          id: entry.id,
          name: normDirName,
          tabId: openTabId,
          isDir: true,
          path: entry.path
        });
      }
      directories.push({
        id: entry.id,
        name: normDirName,
        path: entry.path,
        dirHandle: entry.dirHandle,
        dirFiles: entry.dirFiles,
        alreadyOpenTabId: openTabId
      });
      continue;
    }

    if (isCorpusCompanionFileName(entry.name)) {
      corpusCompanionEntries.push(entry);
      continue;
    }

    const kind = classifyExtension(entry.name);
    if (kind === 'doc') {
      docEntries.push(entry);
    } else if (kind === 'audio') {
      audioEntries.push(entry);
    } else if (kind === 'style') {
      styleEntries.push(entry);
    } else if (kind === 'svg') {
      svgEntries.push(entry);
    } else if (isSniffedPraatEntry(entry)) {
      docEntries.push(entry);
    } else {
      unsupported.push({
        id: entry.id,
        name: entry.name.normalize('NFC'),
        size: entry.size
      });
    }
  }

  // 按 NFC 归一化后的 (parentDir, stem) 分组进行标注与音频、伴生样式的精准配对
  const audioByGroup = new Map<string, DropInputEntry[]>();
  for (const a of audioEntries) {
    const key = makeGroupKey(a);
    const list = audioByGroup.get(key) ?? [];
    list.push(a);
    audioByGroup.set(key, list);
  }
  for (const list of audioByGroup.values()) {
    list.sort((a, b) => pairPriorityForAudio(a.name) - pairPriorityForAudio(b.name));
  }

  const styleByGroup = new Map<string, DropInputEntry[]>();
  for (const s of styleEntries) {
    const key = makeGroupKey(s);
    const list = styleByGroup.get(key) ?? [];
    list.push(s);
    styleByGroup.set(key, list);
  }

  const sortedDocs = [...docEntries].sort((a, b) => {
    const prio = pairPriorityForDoc(a.name) - pairPriorityForDoc(b.name);
    if (prio !== 0) return prio;
    return a.name
      .normalize('NFC')
      .toLowerCase()
      .localeCompare(b.name.normalize('NFC').toLowerCase());
  });

  const openUnits: DropOpenUnit[] = [];
  const consumedAudioIds = new Set<string>();
  const consumedStyleIds = new Set<string>();
  let pairedCount = 0;
  let standaloneDocCount = 0;
  let standaloneAudioCount = 0;
  let svgCount = 0;

  for (const doc of sortedDocs) {
    const openTabId =
      doc.path && matcher?.findOpenFileTabId ? matcher.findOpenFileTabId(doc.path) : null;
    const normDocName = doc.name.normalize('NFC');
    if (openTabId && !seenOpenTabs.has(`file:${openTabId}`)) {
      seenOpenTabs.add(`file:${openTabId}`);
      alreadyOpen.push({
        id: doc.id,
        name: normDocName,
        tabId: openTabId,
        isDir: false,
        path: doc.path
      });
    }

    const key = makeGroupKey(doc);
    const audioCandidates = audioByGroup.get(key);
    const matchedAudio = audioCandidates?.find((a) => !consumedAudioIds.has(a.id));
    const styleCandidates = styleByGroup.get(key);
    const matchedStyle = styleCandidates?.find((s) => !consumedStyleIds.has(s.id));
    if (matchedStyle) {
      consumedStyleIds.add(matchedStyle.id);
    }
    const { stem } = splitFileStemAndExt(normDocName);

    if (matchedAudio) {
      consumedAudioIds.add(matchedAudio.id);
      pairedCount += 1;
      const normAudioName = matchedAudio.name.normalize('NFC');
      openUnits.push({
        id: `pair_${doc.id}_${matchedAudio.id}`,
        kind: 'paired',
        stem,
        label: `${normDocName} + ${normAudioName}`,
        size: doc.size + matchedAudio.size + (matchedStyle ? matchedStyle.size : 0),
        doc,
        audio: matchedAudio,
        ...(matchedStyle ? { styleSidecar: matchedStyle } : {}),
        alreadyOpenTabId: openTabId
      });
    } else {
      standaloneDocCount += 1;
      openUnits.push({
        id: `doc_${doc.id}`,
        kind: 'doc',
        stem,
        label: normDocName,
        size: doc.size + (matchedStyle ? matchedStyle.size : 0),
        doc,
        ...(matchedStyle ? { styleSidecar: matchedStyle } : {}),
        alreadyOpenTabId: openTabId
      });
    }
  }

  for (const svg of svgEntries) {
    const normSvgName = svg.name.normalize('NFC');
    const { stem } = splitFileStemAndExt(normSvgName);
    svgCount += 1;
    openUnits.push({
      id: `svg_${svg.id}`,
      kind: 'svg',
      stem,
      label: normSvgName,
      size: svg.size,
      doc: svg,
      alreadyOpenTabId: null
    });
  }

  for (const audio of audioEntries) {
    if (consumedAudioIds.has(audio.id)) continue;
    const normAudioName = audio.name.normalize('NFC');
    const { stem } = splitFileStemAndExt(normAudioName);
    standaloneAudioCount += 1;
    openUnits.push({
      id: `audio_${audio.id}`,
      kind: 'audio',
      stem,
      label: normAudioName,
      size: audio.size,
      audio,
      alreadyOpenTabId: null
    });
  }

  const standaloneStyleFiles = styleEntries.filter((s) => !consumedStyleIds.has(s.id));

  // 按文件名排序展示，配对项和独立文档靠前
  openUnits.sort((a, b) => {
    const order = (k: DropOpenUnitKind) =>
      k === 'paired' ? 0 : k === 'doc' ? 1 : k === 'svg' ? 2 : 3;
    const diff = order(a.kind) - order(b.kind);
    if (diff !== 0) return diff;
    return a.label.toLowerCase().localeCompare(b.label.toLowerCase());
  });

  const newDirectories = directories.filter((d) => !d.alreadyOpenTabId);
  const newUnits = openUnits.filter((u) => !u.alreadyOpenTabId);
  const newDocOrPairedUnits = newUnits.filter(
    (u) => u.kind === 'paired' || u.kind === 'doc' || u.kind === 'svg'
  );
  const newStandaloneAudios = newUnits.filter((u) => u.kind === 'audio');

  const audioTabContribution =
    newStandaloneAudios.length >= BULK_DROP_STANDALONE_AUDIO_THRESHOLD
      ? newStandaloneAudios.length
      : 0;
  const estimatedNewTabs =
    newDirectories.length + newDocOrPairedUnits.length + audioTabContribution;

  const selectableNewCount = newDirectories.length + newUnits.length;
  const exceedsIndividualCap = selectableNewCount > BULK_DROP_MAX_INDIVIDUAL_TABS;

  // 纳入 .TextGrid、音频、.csv/.tsv/.xlsx 与 .tgrid-project.json 到 corpusEligibleEntries
  const corpusCoreItems = [...docEntries, ...audioEntries].filter(isCorpusCoreItemEntry);
  const corpusEligibleEntries: DropInputEntry[] = [
    ...corpusCoreItems,
    ...corpusCompanionEntries
  ];

  // 严格边界：仅当用户直接拖入单个目录本身（hasDirectory && directoryPaths.length === 1）时才允许生成 tauri-dir；
  // 拖入散落文件时绝不扫描父目录（如 ~/Downloads），仅基于所选文件构建词表方案。
  const input = {
    hasDirectory: directories.length > 0,
    directoryPaths: directories
      .map((d) => d.path?.trim() || '')
      .filter((p) => p.length > 0)
  };

  let corpusRecommendation: DropCorpusRecommendation | null = null;
  if (input.hasDirectory) {
    if (
      directories.length === 1 &&
      input.directoryPaths.length === 1 &&
      !directories[0].alreadyOpenTabId &&
      openUnits.length === 0
    ) {
      const dirPath = input.directoryPaths[0];
      corpusRecommendation = {
        mode: 'tauri-dir',
        dirPath,
        folderName: directories[0].name || getDirDisplayName(dirPath),
        itemCount: 0
      };
    }
    for (const comp of corpusCompanionEntries) {
      unsupported.push({
        id: comp.id,
        name: comp.name.normalize('NFC'),
        size: comp.size
      });
    }
  } else if (corpusEligibleEntries.length >= 2) {
    const uniqueStems = new Set(
      corpusCoreItems.map((e) => splitFileStemAndExt(e.name).stem.toLowerCase())
    );
    const hasCorpusItems =
      uniqueStems.size >= 2 ||
      audioEntries.length >= 2 ||
      (uniqueStems.size >= 1 && corpusCompanionEntries.length >= 1);

    if (hasCorpusItems) {
      const selectedFiles = corpusEligibleEntries
        .map((e) => createSelectedNativeFileShim(e))
        .filter((f): f is File => Boolean(f));

      if (selectedFiles.length === corpusEligibleEntries.length && selectedFiles.length >= 2) {
        const selectedPaths = corpusEligibleEntries
          .map((e) => e.path?.trim() || '')
          .filter((p) => p.length > 0);
        const firstPreferred = openUnits[0]?.stem;
        corpusRecommendation = {
          mode: 'web-files',
          folderName: `拖入的词表（${uniqueStems.size} 条）`,
          files: selectedFiles,
          ...(selectedPaths.length > 0 ? { filePaths: selectedPaths } : {}),
          ...(firstPreferred ? { preferredItemStem: firstPreferred } : {}),
          itemCount: uniqueStems.size
        };
      }
    }
    if (!corpusRecommendation) {
      for (const comp of corpusCompanionEntries) {
        unsupported.push({
          id: comp.id,
          name: comp.name.normalize('NFC'),
          size: comp.size
        });
      }
    }
  } else if (corpusCompanionEntries.length > 0) {
    for (const comp of corpusCompanionEntries) {
      unsupported.push({
        id: comp.id,
        name: comp.name.normalize('NFC'),
        size: comp.size
      });
    }
  }

  // 判定决策：empty / switch-existing / direct / confirm
  const hasAnyValid =
    directories.length > 0 ||
    openUnits.length > 0 ||
    standaloneStyleFiles.length > 0 ||
    corpusRecommendation !== null;
  const hasAnyNew =
    newDirectories.length > 0 ||
    newUnits.length > 0 ||
    standaloneStyleFiles.length > 0 ||
    (!input.hasDirectory && corpusRecommendation !== null && corpusCompanionEntries.length > 0);
  const triggerReasons: string[] = [];

  if (!hasAnyValid) {
    return {
      totalRawCount,
      directories,
      openUnits,
      corpusEligibleEntries,
      standaloneStyleFiles,
      alreadyOpen,
      unsupported,
      pairedCount,
      standaloneDocCount,
      standaloneAudioCount,
      svgCount,
      newDirectoryCount: newDirectories.length,
      estimatedNewTabs,
      selectableNewCount,
      exceedsIndividualCap,
      corpusRecommendation: null,
      decision: 'empty',
      triggerReasons
    };
  }

  const hasNewAudioForAlreadyOpen = openUnits.some(
    (u) => u.alreadyOpenTabId && u.kind === 'paired' && Boolean(u.audio)
  );
  const hasNewStyleForAlreadyOpen = openUnits.some(
    (u) => u.alreadyOpenTabId && Boolean(u.styleSidecar)
  );
  if (
    !hasAnyNew &&
    alreadyOpen.length > 0 &&
    !hasNewAudioForAlreadyOpen &&
    !hasNewStyleForAlreadyOpen
  ) {
    return {
      totalRawCount,
      directories,
      openUnits,
      corpusEligibleEntries,
      standaloneStyleFiles,
      alreadyOpen,
      unsupported,
      pairedCount,
      standaloneDocCount,
      standaloneAudioCount,
      svgCount,
      newDirectoryCount: 0,
      estimatedNewTabs: 0,
      selectableNewCount: 0,
      exceedsIndividualCap: false,
      corpusRecommendation: null,
      decision: 'switch-existing',
      triggerReasons
    };
  }

  if (estimatedNewTabs >= BULK_DROP_NEW_TAB_THRESHOLD) {
    triggerReasons.push(`预计新增 ${estimatedNewTabs} 个独立标签页`);
  }
  if (newStandaloneAudios.length >= BULK_DROP_STANDALONE_AUDIO_THRESHOLD) {
    triggerReasons.push(`包含 ${newStandaloneAudios.length} 个独立音频文件`);
  }
  if (directories.length >= BULK_DROP_DIRECTORY_THRESHOLD) {
    triggerReasons.push(`同时拖入了 ${directories.length} 个文件夹`);
  }
  if (totalRawCount > BULK_DROP_TOTAL_ENTRIES_THRESHOLD) {
    triggerReasons.push(`单次拖入共 ${totalRawCount} 个条目`);
  }
  if (!input.hasDirectory && corpusRecommendation && corpusCompanionEntries.length > 0) {
    triggerReasons.push(`包含词表或项目配置文件`);
  }

  const decision: DropIntakeDecision = triggerReasons.length > 0 ? 'confirm' : 'direct';

  return {
    totalRawCount,
    directories,
    openUnits,
    corpusEligibleEntries,
    standaloneStyleFiles,
    alreadyOpen,
    unsupported,
    pairedCount,
    standaloneDocCount,
    standaloneAudioCount,
    svgCount,
    newDirectoryCount: newDirectories.length,
    estimatedNewTabs,
    selectableNewCount,
    exceedsIndividualCap,
    corpusRecommendation,
    decision,
    triggerReasons
  };
}
