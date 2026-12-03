import { DialectFinetunePanel, dialectFinetunePlugin } from './builtin/dialect-finetune';
import { MandarinPinyinIpaPanel, mandarinPinyinIpaPlugin } from './builtin/mandarin-pinyin-ipa';
import { PhoneticsSynthLabPanel, phoneticsSynthLabPlugin } from './builtin/phoneticsSynthLab';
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
    pluginHost.registerBuiltinPlugin(mandarinPinyinIpaPlugin, MandarinPinyinIpaPanel, {
      defaultEnabled: true,
      defaultPinned: true
    });
    pluginHost.registerBuiltinPlugin(dialectFinetunePlugin, DialectFinetunePanel, {
      defaultEnabled: true,
      defaultPinned: true
    });
    pluginHost.registerBuiltinPlugin(phoneticsSynthLabPlugin, PhoneticsSynthLabPanel, {
      defaultEnabled: true,
      defaultPinned: true
    });
  }
  await pluginHost.init();
}

export function getPluginStoreState() {
  return usePluginStore.getState();
}
