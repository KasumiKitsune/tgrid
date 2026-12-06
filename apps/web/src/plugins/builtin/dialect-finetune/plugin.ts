import React, { Suspense } from 'react';
import { pluginHost } from '../../host';
import type { PluginPanelProps, TGridPlugin } from '../../types';
import pluginIconSvg from './icon.svg?raw';

const LazyDialectFinetunePanel = React.lazy(() =>
  import('./DialectFinetunePanel').then((m) => ({ default: m.DialectFinetunePanel }))
);

const panelFallback = React.createElement(
  'div',
  { style: { padding: '16px 12px', fontSize: 12, color: 'var(--ink-mute, #64748b)' } },
  '正在加载方言模型适配插件…'
);

export const DialectFinetuneLazyPanel: React.FC<PluginPanelProps> = (props) =>
  React.createElement(
    Suspense,
    { fallback: panelFallback },
    React.createElement(LazyDialectFinetunePanel, props)
  );

export const DIALECT_FINETUNE_ID = 'tgrid.dialect-finetune';

export const dialectFinetunePlugin: TGridPlugin = {
  manifest: {
    id: DIALECT_FINETUNE_ID,
    version: '1.0.0',
    name: '方言模型适配',
    shortTitle: '方言适配',
    badgeChar: '方',
    iconSvg: pluginIconSvg,
    description: '用自己的方言标注优化自动切分与有声段检测，全程本机完成',
    source: 'builtin',
    platforms: ['web', 'singlefile', 'desktop'],
    permissions: [
      'document:read',
      'audio:read',
      'corpus:read',
      'models:read',
      'models:write',
      'storage:local',
      'job:background'
    ]
  },

  activate() {
    pluginHost.registerPanelComponent(DIALECT_FINETUNE_ID, DialectFinetuneLazyPanel);
  }
};
