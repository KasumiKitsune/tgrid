import {
  extractRuleFeatureTrack,
  tagProbCurveFrameMs,
  type RuleFeatureTrack,
  type RuleVadStageProgress
} from './vadPostprocess.ts';
import type {
  RuleVadWorkerExtractRequest,
  RuleVadWorkerMessage
} from './ruleVadWorker.ts';

export interface RuleVadWorkerClientOptions {
  /** Optional worker factory for tests or custom environments (matches WebWasmBridge). */
  createWorker?: () => Worker | Promise<Worker>;
  /** Force direct in-thread execution instead of spawning a Web Worker. */
  disableWorker?: boolean;
}

export interface ExtractRuleFeatureTrackAsyncOptions {
  signal?: AbortSignal;
  onProgress?: (progress: RuleVadStageProgress) => void;
  client?: RuleVadWorkerClient;
}

interface QueuedJob {
  id: number;
  mono: Float32Array;
  sampleRate: number;
  originSec: number;
  frameMs: number;
  hopMs: number;
  signal?: AbortSignal;
  onProgress?: (progress: RuleVadStageProgress) => void;
  resolve: (track: RuleFeatureTrack) => void;
  reject: (reason: Error) => void;
  settled: boolean;
  cleanupAbort: () => void;
}

function createAbortError(message = 'VAD extraction aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

/**
 * Main-thread client managing a dedicated inline Web Worker for rule-based VAD
 * feature extraction. Serializes active jobs so AbortSignal can terminate the
 * worker immediately and lazily respawn a clean worker on the next request.
 * Falls back cleanly to in-thread execution when Worker is unavailable.
 */
export class RuleVadWorkerClient {
  private readonly options: RuleVadWorkerClientOptions;
  private worker: Worker | null = null;
  private useDirectFallback = false;
  private nextReqId = 1;
  private activeJob: QueuedJob | null = null;
  private readonly queue: QueuedJob[] = [];
  private disposed = false;
  private pumping = false;

  constructor(options: RuleVadWorkerClientOptions = {}) {
    this.options = options;
    if (options.disableWorker) {
      this.useDirectFallback = true;
    }
  }

  get executionMode(): 'worker' | 'direct' {
    return this.useDirectFallback ? 'direct' : 'worker';
  }

  get isWorkerAlive(): boolean {
    return this.worker !== null;
  }

  get pendingCount(): number {
    return (this.activeJob ? 1 : 0) + this.queue.length;
  }

  extract(
    mono: Float32Array,
    sampleRate: number,
    originSec = 0,
    frameMs = 20,
    hopMs = 10,
    options?: Omit<ExtractRuleFeatureTrackAsyncOptions, 'client'>
  ): Promise<RuleFeatureTrack> {
    if (options?.signal?.aborted) {
      return Promise.reject(createAbortError());
    }
    if (this.disposed) {
      return Promise.reject(new Error('Rule VAD worker client is disposed'));
    }

    return new Promise<RuleFeatureTrack>((resolve, reject) => {
      const id = this.nextReqId++;
      const job: QueuedJob = {
        id,
        mono,
        sampleRate,
        originSec,
        frameMs,
        hopMs,
        signal: options?.signal,
        onProgress: options?.onProgress,
        resolve,
        reject,
        settled: false,
        cleanupAbort: () => {}
      };

      if (options?.signal) {
        const onAbort = () => {
          this.handleJobAbort(job);
        };
        options.signal.addEventListener('abort', onAbort, { once: true });
        job.cleanupAbort = () => {
          options.signal?.removeEventListener('abort', onAbort);
        };
      }

      this.queue.push(job);
      void this.pumpQueue();
    });
  }

  dispose(reason?: Error): void {
    if (this.disposed) return;
    this.disposed = true;
    const err = reason ?? new Error('Rule VAD worker client disposed');
    this.terminateWorker();

    if (this.activeJob) {
      const active = this.activeJob;
      this.activeJob = null;
      this.rejectJob(active, err);
    }

    if (this.queue.length > 0) {
      const queued = this.queue.splice(0, this.queue.length);
      for (const job of queued) {
        this.rejectJob(job, err);
      }
    }
  }

  private resolveJob(job: QueuedJob, track: RuleFeatureTrack): void {
    if (job.settled) return;
    job.settled = true;
    job.cleanupAbort();
    job.resolve(track);
  }

  private rejectJob(job: QueuedJob, err: Error): void {
    if (job.settled) return;
    job.settled = true;
    job.cleanupAbort();
    job.reject(err);
  }

  private handleJobAbort(job: QueuedJob): void {
    if (job.settled) return;

    const abortErr = createAbortError();

    // If still waiting in the queue, remove and reject without disturbing active job
    const qIdx = this.queue.indexOf(job);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
      this.rejectJob(job, abortErr);
      return;
    }

    // If this is the active job, terminate the worker immediately and respawn lazily next time
    if (this.activeJob === job) {
      this.activeJob = null;
      this.terminateWorker();
      this.rejectJob(job, abortErr);
      void this.pumpQueue();
    }
  }

  private terminateWorker(): void {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    try {
      worker.terminate();
    } catch {
      // Ignore terminate errors on already-dead workers
    }
  }

  private attachWorkerHandlers(worker: Worker): void {
    worker.onmessage = (event: MessageEvent<RuleVadWorkerMessage>) => {
      if (this.worker !== worker) return;
      const msg = event.data;
      if (!msg || typeof msg.id !== 'number') return;
      const job = this.activeJob;
      if (!job || job.id !== msg.id) return;

      if (msg.type === 'progress') {
        if (!job.settled && !job.signal?.aborted) {
          job.onProgress?.(msg.progress);
        }
        return;
      }

      this.activeJob = null;
      if (msg.type === 'result') {
        // Re-apply non-transferable Symbol tag on the main thread
        tagProbCurveFrameMs(msg.track.pNorm, msg.track.frameMs);
        this.resolveJob(job, msg.track);
      } else {
        this.rejectJob(job, new Error(msg.error || 'Rule VAD worker extraction failed'));
      }
      void this.pumpQueue();
    };

    worker.onerror = (event: ErrorEvent) => {
      if (this.worker !== worker) return;
      const detail = event?.message ? `: ${event.message}` : '';
      this.handleWorkerCrash(new Error(`rule-vad worker crashed${detail}`));
    };

    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      this.handleWorkerCrash(new Error('rule-vad worker message deserialization error'));
    };
  }

  private handleWorkerCrash(err: Error): void {
    this.terminateWorker();
    const job = this.activeJob;
    this.activeJob = null;
    if (job) {
      this.rejectJob(job, err);
    }
    void this.pumpQueue();
  }

  private async ensureWorker(): Promise<Worker | null> {
    if (this.disposed || this.options.disableWorker || this.useDirectFallback) {
      return null;
    }
    if (this.worker) {
      return this.worker;
    }
    if (!this.options.createWorker && typeof Worker === 'undefined') {
      this.useDirectFallback = true;
      return null;
    }
    try {
      let spawned: Worker;
      if (this.options.createWorker) {
        spawned = await this.options.createWorker();
      } else {
        const mod = await import('./ruleVadWorker?worker&inline');
        spawned = new mod.default();
      }
      if (this.disposed) {
        try {
          spawned.terminate();
        } catch {
          // Ignore terminate errors on disposed client
        }
        return null;
      }
      this.worker = spawned;
      this.attachWorkerHandlers(spawned);
      return spawned;
    } catch (err) {
      if (typeof console !== 'undefined' && import.meta.env?.DEV) {
        console.warn(
          '[RuleVadWorkerClient] Web Worker creation failed; falling back to direct in-thread extraction.',
          err
        );
      }
      this.useDirectFallback = true;
      return null;
    }
  }

  private async pumpQueue(): Promise<void> {
    if (this.pumping || this.disposed) return;
    this.pumping = true;
    try {
      while (!this.disposed && !this.activeJob && this.queue.length > 0) {
        const job = this.queue.shift()!;
        if (job.settled) continue;
        if (job.signal?.aborted) {
          this.rejectJob(job, createAbortError());
          continue;
        }

        this.activeJob = job;
        const worker = await this.ensureWorker();

        // Job might have been aborted or client disposed while awaiting worker spawn
        if (this.disposed || job.settled || this.activeJob !== job) {
          if (this.activeJob === job) {
            this.activeJob = null;
          }
          continue;
        }

        if (!worker) {
          // Direct in-thread fallback (no buffer cloning or transfer needed)
          try {
            const track = extractRuleFeatureTrack(
              job.mono,
              job.sampleRate,
              job.originSec,
              job.frameMs,
              job.hopMs,
              job.onProgress
                ? (prog) => {
                    if (!job.signal?.aborted) {
                      job.onProgress?.(prog);
                    }
                  }
                : undefined
            );
            this.activeJob = null;
            if (job.signal?.aborted) {
              this.rejectJob(job, createAbortError());
            } else {
              this.resolveJob(job, track);
            }
          } catch (err) {
            this.activeJob = null;
            this.rejectJob(job, err instanceof Error ? err : new Error(String(err)));
          }
          continue;
        }

        // Clone caller-owned Float32Array / AudioBuffer channel data before transferring
        const pcmCopy = job.mono.slice();
        const req: RuleVadWorkerExtractRequest = {
          id: job.id,
          mono: pcmCopy,
          sampleRate: job.sampleRate,
          originSec: job.originSec,
          frameMs: job.frameMs,
          hopMs: job.hopMs
        };

        try {
          worker.postMessage(req, [pcmCopy.buffer]);
          // Active job is now running asynchronously in the worker; wait for onmessage/abort/crash
          return;
        } catch (err) {
          this.activeJob = null;
          this.rejectJob(job, err instanceof Error ? err : new Error(String(err)));
        }
      }
    } finally {
      this.pumping = false;
    }
  }
}

let defaultClient: RuleVadWorkerClient | null = null;

export function getDefaultRuleVadWorkerClient(): RuleVadWorkerClient {
  if (!defaultClient) {
    defaultClient = new RuleVadWorkerClient();
  }
  return defaultClient;
}

/**
 * Replaces the default singleton RuleVadWorkerClient (primarily for unit tests).
 * Pass `null` to reset back to lazy default creation.
 */
export function setDefaultRuleVadWorkerClient(client: RuleVadWorkerClient | null): void {
  if (defaultClient && defaultClient !== client) {
    defaultClient.dispose();
  }
  defaultClient = client;
}

/**
 * Runs `extractRuleFeatureTrack` asynchronously inside a dedicated Web Worker,
 * cloning the caller PCM buffer before transfer and re-tagging `pNorm` with
 * `VAD_PROB_FRAME_MS_SYMBOL` on the main thread. Falls back cleanly to in-thread
 * execution when `Worker` is unavailable.
 */
export function extractRuleFeatureTrackAsync(
  mono: Float32Array,
  sampleRate: number,
  originSec = 0,
  frameMs = 20,
  hopMs = 10,
  options?: ExtractRuleFeatureTrackAsyncOptions
): Promise<RuleFeatureTrack> {
  const client = options?.client ?? getDefaultRuleVadWorkerClient();
  return client.extract(mono, sampleRate, originSec, frameMs, hopMs, {
    signal: options?.signal,
    onProgress: options?.onProgress
  });
}
