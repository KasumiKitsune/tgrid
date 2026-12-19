import type { WasmRpcMethod, WasmRpcRequest, WasmRpcResponse } from './wasmRpcProtocol';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

export interface WasmWorkerClientOptions {
  onCrash?: (error: Error) => void;
}

/**
 * Main-thread RPC client for the dedicated `tg-wasm` Web Worker.
 * Correlates async calls by request ID, supports Transferable outputs/inputs,
 * and rejects all in-flight promises cleanly on worker crash so the bridge
 * can reinitialize on the next `init()` call without leaking pending entries.
 */
export class WasmWorkerClient {
  private worker: Worker | null;
  private nextReqId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly onCrash?: (error: Error) => void;
  private disposed = false;

  constructor(worker: Worker, options?: WasmWorkerClientOptions) {
    this.worker = worker;
    this.onCrash = options?.onCrash;

    worker.onmessage = (event: MessageEvent<WasmRpcResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.id !== 'number') return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || 'WASM worker RPC failed'));
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      const detail = event?.message ? `: ${event.message}` : '';
      this.handleCrash(new Error(`tg-wasm worker crashed${detail}`));
    };

    worker.onmessageerror = () => {
      this.handleCrash(new Error('tg-wasm worker message deserialization error'));
    };
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  get isAlive(): boolean {
    return !this.disposed && this.worker !== null;
  }

  call<T>(method: WasmRpcMethod, args: unknown[] = [], transfer?: Transferable[]): Promise<T> {
    if (this.disposed || !this.worker) {
      return Promise.reject(new Error('tg-wasm worker is not running'));
    }
    const id = this.nextReqId++;
    const req: WasmRpcRequest = { id, method, args };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject
      });
      try {
        if (transfer && transfer.length > 0) {
          this.worker!.postMessage(req, transfer);
        } else {
          this.worker!.postMessage(req);
        }
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  dispose(reason?: Error): void {
    if (this.disposed) return;
    this.disposed = true;
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        // Ignore terminate errors on already-dead workers
      }
    }
    if (this.pending.size > 0) {
      const err = reason ?? new Error('tg-wasm worker disposed');
      const entries = Array.from(this.pending.values());
      this.pending.clear();
      for (const entry of entries) {
        entry.reject(err);
      }
    }
  }

  private handleCrash(err: Error): void {
    if (this.disposed) return;
    this.dispose(err);
    this.onCrash?.(err);
  }
}
