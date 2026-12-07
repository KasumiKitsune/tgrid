import React, { useEffect, useRef } from 'react';
import { usePluginStore } from '../../host';
import type { PluginPanelProps } from '../../types';
import {
  PHONETICS_SYNTH_LAB_ID,
  ensurePhoneticsControllerInit
} from './controller';
import { ensurePhoneticsRuntimeActivated } from './runtime';
import { mountSidebarPanel } from './uiPanel.js';

export const PhoneticsSynthLabPanel: React.FC<PluginPanelProps> = ({
  ctx,
  viewMode = 'panel'
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const pendingSidebarFocus = usePluginStore((s) => s.pendingSidebarFocus);
  const clearPendingSidebarFocus = usePluginStore((s) => s.clearPendingSidebarFocus);

  useEffect(() => {
    if (viewMode === 'settings') return;
    const el = containerRef.current;
    if (!el) return;

    ensurePhoneticsRuntimeActivated(ctx);
    const controller = ensurePhoneticsControllerInit(ctx);
    el.innerHTML = '';
    const dispose = mountSidebarPanel(el, ctx, controller);

    return () => {
      try {
        if (typeof dispose === 'function') {
          dispose();
        }
      } catch {
        // Ignore panel unmount cleanup errors
      }
      el.innerHTML = '';
    };
  }, [ctx, viewMode]);

  useEffect(() => {
    if (!pendingSidebarFocus || pendingSidebarFocus.pluginId !== PHONETICS_SYNTH_LAB_ID) {
      return;
    }
    const section = pendingSidebarFocus.section;
    const controller = ensurePhoneticsControllerInit(ctx);
    if (section === 'practice' || section === 'demo') {
      controller.state.tabMode = section;
      controller.notify();
    }
    clearPendingSidebarFocus(PHONETICS_SYNTH_LAB_ID);
  }, [clearPendingSidebarFocus, ctx, pendingSidebarFocus]);

  if (viewMode === 'settings') {
    return null;
  }

  return <div ref={containerRef} className="plugin-esm-mount" />;
};
