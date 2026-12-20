import {
  init,
  isInitialized,
  playPcm,
  singAsync as rawSingAsync,
  stop,
  synthesizeAsync as rawSynthesizeAsync
} from 'klatt-lf-synth/browser-wasm';
import klattWasmUrl from 'klatt-lf-synth/klatt_lf_synth.wasm?url';

let initPromise: Promise<void> | null = null;

async function ensureInitialized(): Promise<void> {
  if (isInitialized()) return;
  if (!initPromise) {
    initPromise = init(klattWasmUrl)
      .then(() => undefined)
      .catch((err) => {
        initPromise = null;
        throw err;
      });
  }
  return initPromise;
}

export async function synthesizeAsync(
  ...args: Parameters<typeof rawSynthesizeAsync>
): ReturnType<typeof rawSynthesizeAsync> {
  await ensureInitialized();
  return rawSynthesizeAsync(...args);
}

export async function singAsync(
  ...args: Parameters<typeof rawSingAsync>
): ReturnType<typeof rawSingAsync> {
  await ensureInitialized();
  return rawSingAsync(...args);
}

export { playPcm, stop };
