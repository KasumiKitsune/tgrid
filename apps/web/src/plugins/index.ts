import { DialectFinetuneLazyPanel, dialectFinetunePlugin } from './builtin/dialect-finetune/plugin';
import { MandarinPinyinIpaLazyPanel, mandarinPinyinIpaPlugin } from './builtin/mandarin-pinyin-ipa/plugin';
import {
  PHONETICS_SYNTH_LAB_REAL_ID,
  PhoneticsSynthLabRemoteStubLazyPanel,
  phoneticsSynthLabRemoteStubPlugin
} from './builtin/phoneticsSynthLab/remoteStubPlugin';
import { pluginHost, usePluginStore } from './host';

export * from './types';
export * from './storage';
export * from './localLoader';
export * from './audioEncode';
export {
  ACTIVE_MODELS_STORAGE_KEY,
  MODEL_IDB_NAME,
  MODEL_IDB_VERSION,
  getModelBridgeHooks,
  loadActiveModelsPref,
  parseTgnnV2Header,
  saveActiveModelsPref,
  setModelBridgeHooks,
  useModelProfileStore
} from './modelStore';
export {
  PluginComponentRegistry,
  PluginHost,
  clearPluginHostBridgeHooks,
  cloneAudioAnalysisSummary,
  closePluginModal,
  detectHostCapabilities,
  getPanelComponent,
  getPluginHostBridgeHooks,
  getPluginModalMount,
  pluginHost,
  registerPanelComponent,
  setPluginHostBridgeHooks,
  setPluginModalCleanup,
  usePluginStore,
  type BuiltinPluginRegistrationOptions,
  type PluginStoreState
} from './host';

let builtinRegistered = false;

function isNodeUnitTestRuntime(): boolean {
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  return typeof import.meta.env === 'undefined' && typeof proc?.versions?.node === 'string';
}

/**
 * Registers all built-in plugins and hydrates persisted local plugins from storage.
 * Safe to call multiple times (idempotent).
 */
export async function initializePluginHost(): Promise<void> {
  if (!builtinRegistered) {
    builtinRegistered = true;
    pluginHost.registerBuiltinPlugin(mandarinPinyinIpaPlugin, MandarinPinyinIpaLazyPanel, {
      defaultEnabled: true,
      defaultPinned: true
    });
    pluginHost.registerBuiltinPlugin(dialectFinetunePlugin, DialectFinetuneLazyPanel, {
      defaultEnabled: true,
      defaultPinned: true
    });
    if (isNodeUnitTestRuntime()) {
      // Keep Node unit tests (e.g. phoneticsSynthLab.test.mjs) green without bundling
      // klatt-lf-synth (~881 KB) into production Vite / Singlefile builds.
      const testBuiltinSpecifier = './builtin/' + 'phoneticsSynthLab/index.ts';
      const mod = (await import(/* @vite-ignore */ testBuiltinSpecifier)) as {
        phoneticsSynthLabPlugin: import('./types').TGridPlugin;
        PhoneticsSynthLabPanel: import('./types').PluginPanelComponent;
      };
      pluginHost.registerBuiltinPlugin(mod.phoneticsSynthLabPlugin, mod.PhoneticsSynthLabPanel, {
        defaultEnabled: true,
        defaultPinned: true
      });
    }
  }
  await pluginHost.init();
  if (!isNodeUnitTestRuntime()) {
    const installedReal = Boolean(usePluginStore.getState().plugins[PHONETICS_SYNTH_LAB_REAL_ID]);
    if (!installedReal) {
      pluginHost.registerBuiltinPlugin(
        phoneticsSynthLabRemoteStubPlugin,
        PhoneticsSynthLabRemoteStubLazyPanel,
        {
          defaultEnabled: true,
          defaultPinned: true
        }
      );
    }
  }
}

export function getPluginStoreState() {
  return usePluginStore.getState();
}
