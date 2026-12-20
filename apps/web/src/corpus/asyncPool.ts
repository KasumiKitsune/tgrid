/**
 * 语料库批量操作的并发控制、按路径串行写队列与节流状态更新工具。
 */

/** 批量读写、体检、修复、层级编辑与 ZIP 导出的默认并发上限 */
export const CORPUS_BATCH_CONCURRENCY = 16;

/** 进度条与模态框状态批量刷新的默认节流间隔（毫秒） */
export const CORPUS_PROGRESS_THROTTLE_MS = 60;

/**
 * 规范化相对路径为写队列分组键：
 * 同一相对路径及其大小写 / NFC-NFD 别名共享同一串行链，不同路径可并发执行。
 */
export function normalizeWriteQueueKey(relPath: string): string {
  return relPath.normalize('NFC').toLowerCase();
}

/**
 * 按路径分组的异步写队列：
 * - 指向同一规范化路径（含大小写别名）的写入严格按 FIFO 串行执行；
 * - 指向不同路径的写入互不阻塞，可并发执行；
 * - 单次写入失败不会污染同一路径后续写入；
 * - 队列尾部 Promise settle 后自动从 Map 移除，避免内存泄漏。
 */
export class PerPathWriteQueue {
  private readonly queues = new Map<string, Promise<void>>();

  get activeQueueCount(): number {
    return this.queues.size;
  }

  enqueue<T>(relPath: string, task: () => Promise<T>): Promise<T> {
    const key = normalizeWriteQueueKey(relPath);
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.then(() => task());
    let tail!: Promise<void>;
    const cleanup = () => {
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    };
    tail = run.then(cleanup, cleanup);
    this.queues.set(key, tail);
    return run;
  }
}

export interface BoundedPoolControl {
  readonly aborted: boolean;
  abort(): void;
}

export interface BoundedPoolOptions {
  /** 最大并发 worker 数量，默认 CORPUS_BATCH_CONCURRENCY */
  concurrency?: number;
  /** 外部取消/权限失效检查，返回 true 时立即停止派发新任务 */
  shouldAbort?: () => boolean;
}

export interface BoundedPoolResult<R> {
  results: Array<R | undefined>;
  aborted: boolean;
  completedCount: number;
}

/**
 * 有界并发异步 worker 池：
 * - 严格限制同时在途任务数不超过 concurrency；
 * - 按输入索引保存结果（保持确定性顺序）；
 * - 支持通过 shouldAbort 或 control.abort() 提前中止派发新任务。
 */
export async function runBoundedPool<T, R = void>(
  items: readonly T[],
  worker: (item: T, index: number, control: BoundedPoolControl) => Promise<R>,
  options?: BoundedPoolOptions
): Promise<BoundedPoolResult<R>> {
  const total = items.length;
  if (total === 0) {
    return {
      results: [],
      aborted: Boolean(options?.shouldAbort?.()),
      completedCount: 0
    };
  }

  const rawConcurrency = options?.concurrency ?? CORPUS_BATCH_CONCURRENCY;
  const workerCount = Math.max(
    1,
    Math.min(Math.floor(Number.isFinite(rawConcurrency) ? rawConcurrency : CORPUS_BATCH_CONCURRENCY), total)
  );

  const results = new Array<R | undefined>(total);
  let nextIndex = 0;
  let completedCount = 0;
  let manuallyAborted = false;

  const isAborted = (): boolean => manuallyAborted || Boolean(options?.shouldAbort?.());

  const control: BoundedPoolControl = {
    get aborted() {
      return isAborted();
    },
    abort() {
      manuallyAborted = true;
    }
  };

  const runWorker = async (): Promise<void> => {
    while (true) {
      if (isAborted()) return;
      const idx = nextIndex++;
      if (idx >= total) return;
      try {
        results[idx] = await worker(items[idx], idx, control);
        completedCount += 1;
      } catch (err) {
        manuallyAborted = true;
        throw err;
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return {
    results,
    aborted: isAborted(),
    completedCount
  };
}

export interface ThrottledUpdater<T> {
  push(value: T): void;
  flush(): void;
  cancel(): void;
}

/**
 * 固定时间间隔的节流更新器（默认 60ms），支持末尾 flush 与取消 cancel。
 */
export function createThrottledUpdater<T>(
  callback: (value: T) => void,
  intervalMs = CORPUS_PROGRESS_THROTTLE_MS
): ThrottledUpdater<T> {
  let lastEmitAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hasPending = false;
  let latestValue: T | undefined;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const emitNow = () => {
    if (!hasPending) return;
    const value = latestValue as T;
    hasPending = false;
    lastEmitAt = Date.now();
    callback(value);
  };

  return {
    push(value: T) {
      latestValue = value;
      hasPending = true;
      const elapsed = Date.now() - lastEmitAt;
      if (lastEmitAt === 0 || elapsed >= intervalMs) {
        clearTimer();
        emitNow();
      } else if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          emitNow();
        }, Math.max(0, intervalMs - elapsed));
      }
    },
    flush() {
      clearTimer();
      emitNow();
    },
    cancel() {
      clearTimer();
      hasPending = false;
      latestValue = undefined;
    }
  };
}

/**
 * 批量合并语料词条元数据补丁（单次 O(N) 遍历，替代 N 次全量数组/对象拷贝）。
 * 若无有效变更则返回 null，调用方可据此跳过无意义的状态更新。
 */
export function applyCorpusItemMetaPatches<T extends { id: string }>(
  items: readonly T[],
  itemMap: Readonly<Record<string, T>>,
  patches: ReadonlyArray<{ itemId: string; patch: NoInfer<Partial<T>> }>
): { items: T[]; itemMap: Record<string, T> } | null {
  if (patches.length === 0) return null;
  let nextItemMap: Record<string, T> | null = null;
  for (const { itemId, patch } of patches) {
    const prevItem = nextItemMap ? nextItemMap[itemId] : itemMap[itemId];
    if (!prevItem) continue;
    if (!nextItemMap) {
      nextItemMap = { ...itemMap };
    }
    nextItemMap[itemId] = { ...prevItem, ...patch };
  }
  if (!nextItemMap) return null;
  const finalItemMap = nextItemMap;
  const nextItems = items.map((it) => finalItemMap[it.id] ?? it);
  return { items: nextItems, itemMap: finalItemMap };
}

