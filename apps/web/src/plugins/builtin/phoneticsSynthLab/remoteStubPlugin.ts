import React, { Suspense } from 'react';
import { pluginHost } from '../../host';
import type { PluginPanelProps, TGridPlugin } from '../../types';
import pluginIconSvg from './icon.svg?raw';

export const PHONETICS_SYNTH_LAB_REAL_ID = 'phonetics.synth-lab';
export const PHONETICS_SYNTH_LAB_STUB_ID = 'phonetics.synth-lab.installer';

const LazyRemoteStubPanel = React.lazy(() =>
  import('./remoteStub').then((m) => ({ default: m.PhoneticsSynthLabRemoteStubPanel }))
);

const stubFallback = React.createElement(
  'div',
  { style: { padding: '14px 12px', fontSize: 12, color: 'var(--ink-mute, #64748b)' } },
  '正在加载发音室安装面板…'
);

export const PhoneticsSynthLabRemoteStubLazyPanel: React.FC<PluginPanelProps> = (props) =>
  React.createElement(
    Suspense,
    { fallback: stubFallback },
    React.createElement(LazyRemoteStubPanel, props)
  );

export const phoneticsSynthLabRemoteStubPlugin: TGridPlugin = {
  manifest: {
    id: PHONETICS_SYNTH_LAB_STUB_ID,
    version: '1.0.0',
    name: '声学发音与标注室（按需下载）',
    shortTitle: '发音室',
    badgeChar: '声',
    iconSvg: pluginIconSvg,
    description:
      '可选教学合成与标注训练插件（约 73 KB），点击按需下载并本地缓存，不占用主程序启动体积。',
    author: 'T·Grid Phonetics Lab',
    source: 'builtin',
    platforms: ['web', 'singlefile', 'desktop'],
    permissions: ['storage:local']
  },

  activate() {
    pluginHost.registerPanelComponent(
      PHONETICS_SYNTH_LAB_STUB_ID,
      PhoneticsSynthLabRemoteStubLazyPanel
    );
  }
};
