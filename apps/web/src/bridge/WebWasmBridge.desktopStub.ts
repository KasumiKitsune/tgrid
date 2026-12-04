import type { PlatformBridge } from './types';

/**
 * Desktop-only stub replacing `WebWasmBridge` during `build:desktop`
 * so `tg_wasm.js` and `tg_wasm_bg.wasm` are excluded from `dist-desktop`.
 */
export const WebWasmBridge = class {
  constructor() {
    throw new Error('WebWasmBridge is disabled in desktop build');
  }
} as unknown as new () => PlatformBridge;
