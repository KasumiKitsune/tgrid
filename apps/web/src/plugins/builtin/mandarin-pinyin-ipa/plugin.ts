import React, { Suspense } from 'react';
import { pluginHost } from '../../host';
import type { PluginPanelProps, PluginRibbonProps, TGridPlugin } from '../../types';
import pluginIconSvg from './icon.svg?raw';

const LazyMandarinPinyinIpaPanel = React.lazy(() =>
  import('./MandarinPinyinIpaPanel').then((m) => ({ default: m.MandarinPinyinIpaPanel }))
);
const LazyMandarinPinyinIpaRibbon = React.lazy(() =>
  import('./MandarinPinyinIpaRibbon').then((m) => ({ default: m.MandarinPinyinIpaRibbon }))
);

const panelFallback = React.createElement(
  'div',
  { style: { padding: '16px 12px', fontSize: 12, color: 'var(--ink-mute, #64748b)' } },
  '正在加载普通话拼音/IPA 插件…'
);

export const MandarinPinyinIpaLazyPanel: React.FC<PluginPanelProps> = (props) =>
  React.createElement(
    Suspense,
    { fallback: panelFallback },
    React.createElement(LazyMandarinPinyinIpaPanel, props)
  );

export const MandarinPinyinIpaLazyRibbon: React.FC<PluginRibbonProps> = (props) =>
  React.createElement(
    Suspense,
    { fallback: null },
    React.createElement(LazyMandarinPinyinIpaRibbon, props)
  );

export const MANDARIN_PINYIN_IPA_ID = 'tgrid.mandarin-pinyin-ipa';

export const mandarinPinyinIpaPlugin: TGridPlugin = {
  manifest: {
    id: MANDARIN_PINYIN_IPA_ID,
    version: '1.0.0',
    name: '普通话汉字→拼音/IPA',
    shortTitle: '拼音/IPA',
    badgeChar: '拼',
    iconSvg: pluginIconSvg,
    description: '将普通话汉字层或文本转为拼音与宽严式 IPA 标注层（支持多音字校对与连读变调）',
    source: 'builtin',
    platforms: ['web', 'singlefile', 'desktop'],
    permissions: [
      'document:read',
      'document:write',
      'audio:read',
      'storage:local',
      'job:background'
    ],
    settingsSchema: [
      {
        key: 'defaultIpaPreset',
        label: '默认 IPA 规范',
        description: '新建配置或重置面板时默认采用的音标体系',
        type: 'select',
        defaultValue: 'sinological',
        options: [
          { label: '方言学 (sinological)', value: 'sinological' },
          { label: '教学宽式 (broad)', value: 'broad' },
          { label: '严式 IPA (strict)', value: 'strict' }
        ]
      },
      {
        key: 'defaultIpaToneStyle',
        label: '默认 IPA 声调',
        description: 'IPA 声调符号表示形式',
        type: 'select',
        defaultValue: 'chao-contour',
        options: [
          { label: '五度连字 ˥˥', value: 'chao-contour' },
          { label: '单符 ˥', value: 'chao-single' },
          { label: '上标 ⁵⁵', value: 'superscript' },
          { label: '数字 55', value: 'digits' },
          { label: '无调', value: 'none' }
        ]
      },
      {
        key: 'defaultPinyinFormat',
        label: '默认拼音格式',
        description: '汉语拼音输出格式',
        type: 'select',
        defaultValue: 'tone-marks',
        options: [
          { label: '标调 pīn', value: 'tone-marks' },
          { label: '数字 pin1', value: 'tone-numbers' },
          { label: 'MFA v 替 ü', value: 'tone-numbers-v' },
          { label: '无调', value: 'toneless' }
        ]
      }
    ],
    contributes: {
      ribbonTab: {
        id: 'mandarin-pinyin-ipa',
        label: '拼音/IPA',
        defaultVisible: true,
        order: 10
      }
    }
  },

  activate() {
    pluginHost.registerPanelComponent(MANDARIN_PINYIN_IPA_ID, MandarinPinyinIpaLazyPanel);
    pluginHost.registerRibbonComponent(MANDARIN_PINYIN_IPA_ID, MandarinPinyinIpaLazyRibbon);
  }
};
