import { activateAudioRuntime } from 'klatt-lf-synth/browser';
import { installHanziResolver } from 'klatt-lf-synth/hanzi';
import { pluginHost } from '../../host';
import type { PluginContext, TGridPlugin } from '../../types';
import { PhoneticsSynthLabPanel } from './PhoneticsSynthLabPanel';
import { PhoneticsSynthLabRibbon } from './PhoneticsSynthLabRibbon';
import {
  PHONETICS_SYNTH_LAB_ID,
  ensurePhoneticsControllerInit,
  getPhoneticsSynthLabController,
  resetPhoneticsControllerState
} from './controller';
import pluginIconSvg from './icon.svg?raw';
import pluginCssText from './style.css?raw';
import { buildRibbonGroups, mountSidebarPanel } from './uiPanel.js';

installHanziResolver();

export { PHONETICS_SYNTH_LAB_ID };

let injectedStyleEl: HTMLStyleElement | null = null;
let activeCtx: PluginContext | null = null;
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
  if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') {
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

export const phoneticsSynthLabPlugin: TGridPlugin = {
  manifest: {
    id: PHONETICS_SYNTH_LAB_ID,
    version: '1.0.0',
    name: '声学发音与标注室',
    shortTitle: '发音室',
    badgeChar: '声',
    iconSvg: pluginIconSvg,
    description:
      '基于物理声道模型合成普通话教学示范音频，支持调节基频、发声态与共振峰并观察语谱图，同时提供自带参考边界的语音标注训练与即时批改。',
    author: 'T·Grid Phonetics Lab',
    source: 'builtin',
    platforms: ['web', 'singlefile', 'desktop'],
    permissions: [
      'document:read',
      'document:write',
      'audio:read',
      'audio:write',
      'storage:local'
    ],
    settingsSchema: [
      {
        key: 'defaultVoice',
        label: '默认声道类型',
        description: '新建发音示范与标注练习时默认选用的声道尺寸（女声或男声）。',
        type: 'select',
        defaultValue: 'female',
        options: [
          { label: '女声（标准女声声道）', value: 'female' },
          { label: '男声（标准男声声道）', value: 'male' }
        ]
      },
      {
        key: 'exactToleranceMs',
        label: '精准判定容差 (ms)',
        description: '标注切分批改中判定为「精准」的最大边界时间偏差（毫秒）。',
        type: 'number',
        defaultValue: 10,
        min: 2,
        max: 50,
        step: 1
      },
      {
        key: 'passToleranceMs',
        label: '合格判定容差 (ms)',
        description: '标注切分批改中判定为「合格」的最大边界时间偏差（毫秒）。',
        type: 'number',
        defaultValue: 20,
        min: 5,
        max: 100,
        step: 1
      },
      {
        key: 'autoToneSandhi',
        label: '默认启用自动连读变调',
        description:
          '开启后自动应用普通话三声变调与“一/不”变调规则；关闭后按字面本调合成，便于课堂对照。',
        type: 'boolean',
        defaultValue: true
      }
    ],
    contributes: {
      ribbonTab: {
        id: 'phonetics-synth-lab',
        label: '发音室',
        defaultVisible: false,
        order: 70
      }
    }
  },

  activate(ctx) {
    activeCtx = ctx;
    installHanziResolver();
    activateAudioRuntime();
    injectBuiltinPluginStyle();

    const controller = ensurePhoneticsControllerInit(ctx);
    controller.initFromSettings(ctx);

    pluginHost.registerPanelComponent(PHONETICS_SYNTH_LAB_ID, PhoneticsSynthLabPanel);
    pluginHost.registerRibbonComponent(PHONETICS_SYNTH_LAB_ID, PhoneticsSynthLabRibbon);

    if (
      !settingListener &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      settingListener = (ev: Event) => {
        const detail = (ev as CustomEvent<{ pluginId?: string; key?: string }>).detail;
        if (detail && detail.pluginId && detail.pluginId !== ctx.pluginId) return;
        const defVoice = ctx.storage.getSetting<'female' | 'male'>('defaultVoice', 'female');
        if (detail?.key === 'defaultVoice') {
          controller.state.voice = defVoice === 'male' ? 'male' : 'female';
        }
        controller.notify();
      };
      window.addEventListener('tgrid-plugin-setting-changed', settingListener);
    }
  },

  deactivate() {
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
    activeCtx = null;
  },

  mount(container, ctx) {
    installHanziResolver();
    if (!activeCtx) {
      activeCtx = ctx;
      injectBuiltinPluginStyle();
    }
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

  getRibbonGroups(ctx) {
    installHanziResolver();
    if (!activeCtx) {
      activeCtx = ctx;
    }
    const controller = ensurePhoneticsControllerInit(ctx);
    return buildRibbonGroups(ctx, controller);
  }
};

export { getPhoneticsSynthLabController };
