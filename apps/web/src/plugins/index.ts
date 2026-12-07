import { DialectFinetuneLazyPanel, dialectFinetunePlugin } from './builtin/dialect-finetune/plugin';
import { MandarinPinyinIpaLazyPanel, mandarinPinyinIpaPlugin } from './builtin/mandarin-pinyin-ipa/plugin';
import {
  PhoneticsSynthLabLazyPanel,
  phoneticsSynthLabPlugin
} from './builtin/phoneticsSynthLab/plugin';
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
    pluginHost.registerBuiltinPlugin(phoneticsSynthLabPlugin, PhoneticsSynthLabLazyPanel, {
      defaultEnabled: true,
      defaultPinned: true
    });
  }
  await pluginHost.init();
}

export function getPluginStoreState() {
  return usePluginStore.getState();
}
