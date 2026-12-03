import type { CorpusAudioCacheEntry } from './types.ts';

export type CorpusAudioEvictHandler = (
  sessionId: number,
  entry: CorpusAudioCacheEntry,
  projectId: string
) => void;

export type CorpusAudioCacheInput = Omit<CorpusAudioCacheEntry, 'itemId' | 'lastUsed'> & {
  lastUsed?: number;
  /** 可选指定受保护不被本次 LRU 逐出的当前激活词条 ID */
  protectedItemId?: string | null;
};

/**
 * 按 projectId 隔离的轻量音频解码与分析会话 LRU 缓存（默认容量 4）。
 * 覆盖上一条、当前条、下一条及 1 条余量；支持固定保护当前激活词条不被预加载或插件遍历误逐出。
 */
export class CorpusAudioCache {
  private readonly capacity: number;
  private readonly buckets = new Map<string, Map<string, CorpusAudioCacheEntry>>();
  private readonly activeItems = new Map<string, string>();
  private defaultOnEvict: CorpusAudioEvictHandler | null;

  constructor(capacity = 4, onEvict?: CorpusAudioEvictHandler) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.defaultOnEvict = onEvict ?? null;
  }

  setOnEvict(handler: CorpusAudioEvictHandler | null): void {
    this.defaultOnEvict = handler;
  }

  /**
   * 标记某项目当前激活的词条 ID，在缓存达到容量上限执行 LRU 淘汰时跳过该词条。
   * 传 null 或空字符串解除该项目的激活词条保护。
   */
  setActiveItem(projectId: string, itemId: string | null | undefined): void {
    if (!projectId) return;
    if (!itemId) {
      this.activeItems.delete(projectId);
      return;
    }
    this.activeItems.set(projectId, itemId);
    const bucket = this.buckets.get(projectId);
    const hit = bucket?.get(itemId);
    if (bucket && hit) {
      hit.lastUsed = Date.now();
      bucket.delete(itemId);
      bucket.set(itemId, hit);
    }
  }

  getActiveItem(projectId: string): string | null {
    return this.activeItems.get(projectId) ?? null;
  }

  private notifyEvict(
    projectId: string,
    entry: CorpusAudioCacheEntry,
    onEvict?: CorpusAudioEvictHandler
  ): void {
    const cb = onEvict ?? this.defaultOnEvict;
    if (!cb) return;
    try {
      cb(entry.analysis.sessionId, entry, projectId);
    } catch {
      // 忽略清理回调中的非致命异常，确保 LRU 状态一致
    }
  }

  get(projectId: string, itemId: string): CorpusAudioCacheEntry | undefined {
    const bucket = this.buckets.get(projectId);
    if (!bucket) return undefined;
    const hit = bucket.get(itemId);
    if (!hit) return undefined;
    hit.lastUsed = Date.now();
    // 移至 Map 尾部，保持头部为最久未使用项
    bucket.delete(itemId);
    bucket.set(itemId, hit);
    return hit;
  }

  has(projectId: string, itemId: string): boolean {
    return this.buckets.get(projectId)?.has(itemId) ?? false;
  }

  set(
    projectId: string,
    itemId: string,
    input: CorpusAudioCacheInput,
    onEvict?: CorpusAudioEvictHandler,
    opts?: { protectedItemId?: string | null }
  ): CorpusAudioCacheEntry {
    let bucket = this.buckets.get(projectId);
    if (!bucket) {
      bucket = new Map();
      this.buckets.set(projectId, bucket);
    }

    const existing = bucket.get(itemId);
    if (existing) {
      bucket.delete(itemId);
      if (existing.analysis.sessionId !== input.analysis.sessionId) {
        this.notifyEvict(projectId, existing, onEvict);
      }
    }

    const entry: CorpusAudioCacheEntry = {
      itemId,
      buffer: input.buffer,
      mono: input.mono,
      analysis: input.analysis,
      lastUsed: input.lastUsed ?? Date.now()
    };
    bucket.set(itemId, entry);

    const protectedId =
      opts?.protectedItemId !== undefined
        ? opts.protectedItemId
        : input.protectedItemId !== undefined
          ? input.protectedItemId
          : (this.activeItems.get(projectId) ?? null);

    while (bucket.size > this.capacity) {
      let victimKey: string | undefined;
      for (const candidateKey of bucket.keys()) {
        if (candidateKey === itemId) continue;
        if (protectedId && candidateKey === protectedId) continue;
        victimKey = candidateKey;
        break;
      }
      if (victimKey === undefined) {
        // 仅当容量为 1 且受保护激活项与新写入项并存时无其他可淘汰项：保留激活项不误逐出
        break;
      }
      const victim = bucket.get(victimKey);
      bucket.delete(victimKey);
      if (victim) {
        this.notifyEvict(projectId, victim, onEvict);
      }
    }

    return entry;
  }

  delete(projectId: string, itemId: string, onEvict?: CorpusAudioEvictHandler): boolean {
    const bucket = this.buckets.get(projectId);
    if (this.activeItems.get(projectId) === itemId) {
      this.activeItems.delete(projectId);
    }
    if (!bucket) return false;
    const existing = bucket.get(itemId);
    if (!existing) return false;
    bucket.delete(itemId);
    if (bucket.size === 0) {
      this.buckets.delete(projectId);
    }
    this.notifyEvict(projectId, existing, onEvict);
    return true;
  }

  clearProject(projectId: string, onEvict?: CorpusAudioEvictHandler): void {
    this.activeItems.delete(projectId);
    const bucket = this.buckets.get(projectId);
    if (!bucket) return;
    this.buckets.delete(projectId);
    for (const entry of bucket.values()) {
      this.notifyEvict(projectId, entry, onEvict);
    }
  }

  clearAll(onEvict?: CorpusAudioEvictHandler): void {
    this.activeItems.clear();
    const entries = Array.from(this.buckets.entries());
    this.buckets.clear();
    for (const [projectId, bucket] of entries) {
      for (const entry of bucket.values()) {
        this.notifyEvict(projectId, entry, onEvict);
      }
    }
  }

  size(projectId: string): number {
    return this.buckets.get(projectId)?.size ?? 0;
  }
}

export const corpusAudioCache = new CorpusAudioCache(4);
