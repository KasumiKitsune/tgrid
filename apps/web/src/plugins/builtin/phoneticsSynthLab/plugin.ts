import React, { Suspense } from 'react';
import { pluginHost } from '../../host';
import type {
  PluginContext,
  PluginPanelProps,
  PluginRibbonGroupSpec,
  PluginRibbonProps,
  TGridPlugin
} from '../../types';
import pluginIconSvg from './icon.svg?raw';

export const PHONETICS_SYNTH_LAB_ID = 'phonetics.synth-lab';

const LazyPhoneticsSynthLabPanel = React.lazy(() =>
  Promise.all([
    import('./PhoneticsSynthLabPanel'),
    import('./klattAdapter').then((k) => k.ensureKlattReady())
  ]).then(([m]) => ({ default: m.PhoneticsSynthLabPanel }))
);
const LazyPhoneticsSynthLabRibbon = React.lazy(() =>
  Promise.all([
    import('./PhoneticsSynthLabRibbon'),
    import('./klattAdapter').then((k) => k.ensureKlattReady())
  ]).then(([m]) => ({ default: m.PhoneticsSynthLabRibbon }))
);

const panelFallback = React.createElement(
  'div',
  { style: { padding: '16px 12px', fontSize: 12, color: 'var(--ink-mute, #64748b)' } },
  '正在加载声学发音与标注室…'
);

export const PhoneticsSynthLabLazyPanel: React.FC<PluginPanelProps> = (props) =>
  React.createElement(
    Suspense,
    { fallback: panelFallback },
    React.createElement(LazyPhoneticsSynthLabPanel, props)
  );

export const PhoneticsSynthLabLazyRibbon: React.FC<PluginRibbonProps> = (props) =>
  React.createElement(
    Suspense,
    { fallback: null },
    React.createElement(LazyPhoneticsSynthLabRibbon, props)
  );

export interface PhoneticsSynthLabRuntimeBridge {
  activateRuntime(ctx: PluginContext): void;
  deactivateRuntime(): void;
  mount(container: HTMLElement, ctx: PluginContext): () => void;
  getRibbonGroups(ctx: PluginContext): PluginRibbonGroupSpec[];
}

let loadedRuntime: PhoneticsSynthLabRuntimeBridge | null = null;
let runtimeLoadPromise: Promise<PhoneticsSynthLabRuntimeBridge> | null = null;
let activeCtx: PluginContext | null = null;

export function registerPhoneticsSynthLabRuntime(runtime: PhoneticsSynthLabRuntimeBridge): void {
  loadedRuntime = runtime;
  if (activeCtx) {
    runtime.activateRuntime(activeCtx);
  }
}

function loadPhoneticsSynthLabRuntime(): Promise<PhoneticsSynthLabRuntimeBridge> {
  if (loadedRuntime) return Promise.resolve(loadedRuntime);
  if (!runtimeLoadPromise) {
    runtimeLoadPromise = Promise.all([
      import('./runtime'),
      import('./klattAdapter').then((k) => k.ensureKlattReady())
    ])
      .then(([m]) => m.phoneticsSynthLabRuntime)
      .catch((err) => {
        runtimeLoadPromise = null;
        throw err;
      });
  }
  return runtimeLoadPromise;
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
    pluginHost.registerPanelComponent(PHONETICS_SYNTH_LAB_ID, PhoneticsSynthLabLazyPanel);
    pluginHost.registerRibbonComponent(PHONETICS_SYNTH_LAB_ID, PhoneticsSynthLabLazyRibbon);
    if (loadedRuntime) {
      loadedRuntime.activateRuntime(ctx);
    }
  },

  deactivate() {
    activeCtx = null;
    loadedRuntime?.deactivateRuntime();
  },

  mount(container, ctx) {
    if (!activeCtx) {
      activeCtx = ctx;
    }
    if (loadedRuntime) {
      return loadedRuntime.mount(container, ctx);
    }
    let cancelled = false;
    let innerDispose: (() => void) | null = null;
    void loadPhoneticsSynthLabRuntime().then((rt) => {
      if (cancelled) return;
      innerDispose = rt.mount(container, ctx);
    });
    return () => {
      cancelled = true;
      if (typeof innerDispose === 'function') {
        innerDispose();
        innerDispose = null;
      }
    };
  },

  getRibbonGroups(ctx) {
    if (!activeCtx) {
      activeCtx = ctx;
    }
    return loadedRuntime ? loadedRuntime.getRibbonGroups(ctx) : [];
  }
};
