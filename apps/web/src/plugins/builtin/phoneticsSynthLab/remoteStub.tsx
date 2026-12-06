/**
 * Lightweight on-demand installer stub for the externalized `phonetics.synth-lab`
 * plugin (~3 KB vs ~881 KB bundled klatt-lf-synth + pinyin-pro).
 *
 * Downloads the minified standalone `phonetics-synth-lab.tgplugin` (~73 KB)
 * via China-accessible CDN mirrors, installs it into the local plugin store,
 * trusts & enables it, and cleanly unregisters this installer stub.
 */

import React, { useCallback, useState } from 'react';
import { pluginHost, usePluginStore } from '../../host';
import type { PluginPanelProps, TGridPlugin } from '../../types';
import { buildChinaMirrorUrls } from '../../../utils/nnWeightDownloader';
import pluginIconSvg from './icon.svg?raw';

export const PHONETICS_SYNTH_LAB_REAL_ID = 'phonetics.synth-lab';
export const PHONETICS_SYNTH_LAB_STUB_ID = 'phonetics.synth-lab.installer';

const PLUGIN_PACKAGE_FILENAME = 'phonetics-synth-lab.tgplugin';
const PLUGIN_REPO_REL_PATHS = [
  'apps/web/public/plugins/phonetics-synth-lab.tgplugin',
  'plugins/phonetics-synth-lab/dist/phonetics-synth-lab.tgplugin'
];
const MIRROR_TIMEOUT_MS = 12_000;

async function fetchPluginZipWithTimeout(url: string): Promise<Uint8Array> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), MIRROR_TIMEOUT_MS) : null;
  try {
    const resp = await fetch(url, {
      cache: 'no-cache',
      signal: controller?.signal
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    // Basic ZIP magic check (PK\x03\x04) so HTML error pages from mirrors are rejected cleanly
    if (bytes.byteLength < 64 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      throw new Error('响应内容不是有效的 .tgplugin 压缩包');
    }
    return bytes;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function finishInstallAndSwap(pluginId: string): Promise<void> {
  const store = usePluginStore.getState();
  const enableRes = await store.trustAndEnableLocalPlugin(pluginId);
  if (!enableRes.ok) {
    throw new Error(enableRes.error || '插件启用失败');
  }
  try {
    usePluginStore.getState().pinPlugin(pluginId);
  } catch {
    // ignore if pinned limit already reached
  }
  usePluginStore.getState().setActivePluginId(pluginId);
  pluginHost.unregisterBuiltinPlugin(PHONETICS_SYNTH_LAB_STUB_ID);
}

export const PhoneticsSynthLabRemoteStubPanel: React.FC<PluginPanelProps> = () => {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleDownloadAndInstall = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const seen = new Set<string>();
    const mirrors = PLUGIN_REPO_REL_PATHS.flatMap((repoPath, idx) =>
      buildChinaMirrorUrls(idx === 0 ? `./plugins/${PLUGIN_PACKAGE_FILENAME}` : '', repoPath)
    ).filter((m) => {
      if (seen.has(m.url)) return false;
      seen.add(m.url);
      return true;
    });
    const errors: string[] = [];
    try {
      for (let i = 0; i < mirrors.length; i++) {
        const m = mirrors[i];
        setStatus(`正在通过 ${m.label} 下载（${i + 1}/${mirrors.length}）…`);
        try {
          const bytes = await fetchPluginZipWithTimeout(m.url);
          setStatus('下载完成，正在安装并启用插件…');
          const res = await usePluginStore.getState().importLocalPluginFromZip(bytes, m.url);
          if (!res.ok || !res.pluginId) {
            throw new Error(res.error || '插件安装包解析失败');
          }
          await finishInstallAndSwap(res.pluginId);
          setStatus('安装完成');
          return;
        } catch (err) {
          errors.push(`${m.label}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      setError(`所有镜像节点均下载失败（${errors.slice(0, 3).join('；')}）。可使用下方离线导入。`);
      setStatus(null);
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleOfflinePick = useCallback(() => {
    if (busy || typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.tgplugin,.zip';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setBusy(true);
      setError(null);
      setStatus(`正在安装本地插件包 ${file.name}…`);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await usePluginStore.getState().importLocalPluginFromZip(bytes, file.name);
        if (!res.ok || !res.pluginId) {
          throw new Error(res.error || '本地插件包解析失败');
        }
        await finishInstallAndSwap(res.pluginId);
        setStatus('本地安装完成');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setStatus(null);
      } finally {
        setBusy(false);
      }
    };
    input.click();
  }, [busy]);

  return (
    <div style={{ padding: '14px 12px', display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 13 }}>声学发音与标注室（可选按需插件）</div>
      <div style={{ color: 'var(--ink-mute, #64748b)', lineHeight: 1.55 }}>
        基于物理声道模型合成普通话教学示范音频，支持调节基频、发声态与共振峰并观察语谱图，同时提供自带参考边界的语音标注训练与即时批改。
      </div>
      <div style={{ color: 'var(--ink-mute, #64748b)', lineHeight: 1.5 }}>
        为保持主程序轻快启动，该插件（约 73 KB）采用按需下载并缓存至本机；首次下载后离线可用。
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          onClick={() => void handleDownloadAndInstall()}
          style={{ width: '100%', justifyContent: 'center' }}
        >
          {busy ? '正在安装…' : '下载并启用（国内镜像加速）'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={handleOfflinePick}
          style={{ width: '100%', justifyContent: 'center' }}
        >
          离线选择本地 .tgplugin 包安装
        </button>
      </div>
      {status && (
        <div style={{ color: 'var(--accent, #2563eb)', fontSize: 11.5, lineHeight: 1.45 }}>
          {status}
        </div>
      )}
      {error && (
        <div style={{ color: 'var(--danger, #dc2626)', fontSize: 11.5, lineHeight: 1.45 }}>
          {error}
        </div>
      )}
    </div>
  );
};

export const phoneticsSynthLabRemoteStubPlugin: TGridPlugin = {
  manifest: {
    id: PHONETICS_SYNTH_LAB_STUB_ID,
    version: '1.0.0',
    name: '声学发音与标注室',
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
    pluginHost.registerPanelComponent(PHONETICS_SYNTH_LAB_STUB_ID, PhoneticsSynthLabRemoteStubPanel);
  }
};
