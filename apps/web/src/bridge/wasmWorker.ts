import { executeWasmRpc } from './wasmExecutor';
import type { WasmRpcRequest, WasmRpcResponse } from './wasmRpcProtocol';

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<WasmRpcRequest>) => void) | null;
  postMessage: (message: WasmRpcResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerScopeLike;

workerScope.onmessage = async (event: MessageEvent<WasmRpcRequest>) => {
  const { id, method, args } = event.data;
  try {
    const { result, transfer } = await executeWasmRpc(method, args);
    const response: WasmRpcResponse = { id, ok: true, result };
    if (transfer && transfer.length > 0) {
      workerScope.postMessage(response, transfer);
    } else {
      workerScope.postMessage(response);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const response: WasmRpcResponse = { id, ok: false, error: message };
    workerScope.postMessage(response);
  }
};
