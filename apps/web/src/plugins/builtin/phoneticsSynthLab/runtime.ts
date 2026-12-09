import { installHanziResolver } from './hanziResolver';
import { activateAudioRuntime, ensureKlattReady, isKlattReady } from './klattAdapter';
import type { PluginContext, PluginRibbonGroupSpec } from '../../types';
import {
  PHONETICS_SYNTH_LAB_ID,
  ensurePhoneticsControllerInit,
  resetPhoneticsControllerState
} from './controller';
import {
  registerPhoneticsSynthLabRuntime,
  type PhoneticsSynthLabRuntimeBridge
} from './plugin';
import pluginCssText from './style.css?raw';
import { buildRibbonGroups, mountSidebarPanel } from './uiPanel.js';

let runtimeActive = false;
let injectedStyleEl: HTMLStyleElement | null = null;
let settingListener: ((ev: Event) => void) | null = null;
const activeMountDisposers = new Set<() => void>();

function removeBuiltinPluginStyle(): void {
  if (injectedStyleEl) {
    try {
      injectedStyleEl.remove();
    } catch {
      // Ignore DOM removal errors
    }
    injectedStyleEl = null;
  }
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') {
    return;
  }
  const attrSelector = `style[data-tgrid-plugin-id="${PHONETICS_SYNTH_LAB_ID}"]`;
  document.querySelectorAll(attrSelector).forEach((el) => {
    try {
      el.remove();
    } catch {
      // Ignore DOM removal errors
    }
  });
}

function injectBuiltinPluginStyle(): void {
  if (
    typeof document === 'undefined' ||
    !document.head ||
    typeof document.createElement !== 'function'
  ) {
    return;
  }
  removeBuiltinPluginStyle();
  if (!pluginCssText || !pluginCssText.trim()) return;
  const styleEl = document.createElement('style');
  styleEl.setAttribute('data-tgrid-plugin-id', PHONETICS_SYNTH_LAB_ID);
  styleEl.textContent = pluginCssText;
  document.head.appendChild(styleEl);
  injectedStyleEl = styleEl;
}

export function ensurePhoneticsRuntimeActivated(ctx: PluginContext): void {
  if (!runtimeActive) {
    runtimeActive = true;
    installHanziResolver();
    activateAudioRuntime();
    injectBuiltinPluginStyle();
    const controller = ensurePhoneticsControllerInit(ctx);
    controller.initFromSettings(ctx);
  } else {
    if (!injectedStyleEl) {
      injectBuiltinPluginStyle();
    }
    ensurePhoneticsControllerInit(ctx);
  }

  if (!isKlattReady()) {
    void ensureKlattReady()
      .then(() => {
        if (runtimeActive) {
          ensurePhoneticsControllerInit(ctx).notify();
        }
      })
      .catch(() => {
        // Synthesis calls re-await ensureKlattReady() and surface user-facing errors if needed
      });
  }

  if (
    !settingListener &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    settingListener = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pluginId?: string; key?: string }>).detail;
      if (detail && detail.pluginId && detail.pluginId !== ctx.pluginId) return;
      const controller = ensurePhoneticsControllerInit(ctx);
      const defVoice = ctx.storage.getSetting<'female' | 'male'>('defaultVoice', 'female');
      if (detail?.key === 'defaultVoice') {
        controller.state.voice = defVoice === 'male' ? 'male' : 'female';
      }
      controller.notify();
    };
    window.addEventListener('tgrid-plugin-setting-changed', settingListener);
  }
}

export function deactivatePhoneticsRuntime(): void {
  runtimeActive = false;
  if (
    settingListener &&
    typeof window !== 'undefined' &&
    typeof window.removeEventListener === 'function'
  ) {
    window.removeEventListener('tgrid-plugin-setting-changed', settingListener);
  }
  settingListener = null;

  for (const dispose of Array.from(activeMountDisposers)) {
    try {
      dispose();
    } catch {
      // Ignore cleanup errors on deactivate
    }
  }
  activeMountDisposers.clear();

  resetPhoneticsControllerState();
  removeBuiltinPluginStyle();
}

export const phoneticsSynthLabRuntime: PhoneticsSynthLabRuntimeBridge = {
  activateRuntime: ensurePhoneticsRuntimeActivated,
  deactivateRuntime: deactivatePhoneticsRuntime,

  mount(container, ctx) {
    ensurePhoneticsRuntimeActivated(ctx);
    const controller = ensurePhoneticsControllerInit(ctx);
    const unmount = mountSidebarPanel(container, ctx, controller);
    const wrappedDispose = () => {
      activeMountDisposers.delete(wrappedDispose);
      if (typeof unmount === 'function') {
        unmount();
      }
    };
    activeMountDisposers.add(wrappedDispose);
    return wrappedDispose;
  },

  getRibbonGroups(ctx): PluginRibbonGroupSpec[] {
    ensurePhoneticsRuntimeActivated(ctx);
    const controller = ensurePhoneticsControllerInit(ctx);
    return buildRibbonGroups(ctx, controller);
  }
};

registerPhoneticsSynthLabRuntime(phoneticsSynthLabRuntime);
