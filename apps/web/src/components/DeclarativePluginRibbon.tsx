import React, { useEffect, useId, useRef, useState } from 'react';
import { useEditorStore } from '../store/useEditorStore';
import { usePluginStore } from '../plugins/host';
import { useModelProfileStore } from '../plugins/modelStore';
import type {
  PluginContext,
  PluginRibbonControlSpec,
  PluginRibbonGroupSpec
} from '../plugins/types';
import { sanitizeAndScopePluginSvg } from './sidebar/PluginIcon';

const preventBlur = (e: React.MouseEvent) => {
  e.preventDefault();
};

function sanitizeRibbonIconSvg(rawSvg?: string, idPrefix = 'rb_ico_'): string | null {
  if (!rawSvg) return null;
  return sanitizeAndScopePluginSvg(rawSvg, '', idPrefix, { stripStyle: true });
}

export interface DeclarativePluginRibbonProps {
  ctx: PluginContext;
  getGroups: (ctx: PluginContext) => PluginRibbonGroupSpec[];
  svgIdPrefix?: string;
  onSubscribe?: (ctx: PluginContext, bump: () => void) => (() => void) | void;
  subscribeToJobs?: boolean;
  subscribeToModels?: boolean;
}

export const DeclarativePluginRibbon: React.FC<DeclarativePluginRibbonProps> = ({
  ctx,
  getGroups,
  svgIdPrefix = 'rb',
  onSubscribe,
  subscribeToJobs = true,
  subscribeToModels = true
}) => {
  const [, setTick] = useState(0);
  const rawInstanceId = useId();
  const svgPrefixBase = `${svgIdPrefix}_${rawInstanceId.replace(/[^a-zA-Z0-9_-]/g, '')}_`;
  const onSubscribeRef = useRef(onSubscribe);
  onSubscribeRef.current = onSubscribe;

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const extraSub = onSubscribeRef.current?.(ctx, bump);
    const docSub = ctx.document.onDidChange(bump);

    // React to editor mode (read/edit) and selection changes in addition to docVersion/tabId
    let prevMode = useEditorStore.getState().mode;
    let prevSelection = useEditorStore.getState().selection;
    let prevMulti = useEditorStore.getState().multiSelection;
    const editorSub = useEditorStore.subscribe((state) => {
      if (
        state.mode !== prevMode ||
        state.selection !== prevSelection ||
        state.multiSelection !== prevMulti
      ) {
        prevMode = state.mode;
        prevSelection = state.selection;
        prevMulti = state.multiSelection;
        bump();
      }
    });

    // React to background job changes for this plugin
    let jobsSub: (() => void) | null = null;
    if (subscribeToJobs) {
      let prevJobs = usePluginStore.getState().jobs;
      jobsSub = usePluginStore.subscribe((state) => {
        if (state.jobs !== prevJobs) {
          prevJobs = state.jobs;
          bump();
        }
      });
    }

    // React to model profile changes when plugin has models:read permission
    let modelsSub: (() => void) | null = null;
    if (subscribeToModels && ctx.manifest.permissions.includes('models:read')) {
      modelsSub = useModelProfileStore.subscribe((state, prev) => {
        if (
          state.profiles !== prev.profiles ||
          state.activeSegId !== prev.activeSegId ||
          state.activeVadId !== prev.activeVadId ||
          state.busy !== prev.busy
        ) {
          bump();
        }
      });
    }

    const onSettingChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pluginId?: string }>).detail;
      if (!detail || !detail.pluginId || detail.pluginId === ctx.pluginId) {
        bump();
      }
    };
    window.addEventListener('tgrid-plugin-setting-changed', onSettingChange);
    return () => {
      extraSub?.();
      docSub.dispose();
      editorSub();
      jobsSub?.();
      modelsSub?.();
      window.removeEventListener('tgrid-plugin-setting-changed', onSettingChange);
    };
  }, [ctx, subscribeToJobs, subscribeToModels]);

  const groups: PluginRibbonGroupSpec[] = getGroups(ctx);

  const handleControlClick = (ctrl: PluginRibbonControlSpec) => {
    if (ctrl.disabled) return;
    void Promise.resolve()
      .then(() => ctrl.onClick())
      .catch((err) => {
        ctx.ui.showToast(
          `执行「${ctrl.label}」失败：${err instanceof Error ? err.message : String(err)}`,
          true
        );
      })
      .finally(() => {
        setTick((n) => n + 1);
      });
  };

  const renderControlIcon = (ctrl: PluginRibbonControlSpec, size: number) => {
    const safeCtrlId = ctrl.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeSvg = sanitizeRibbonIconSvg(ctrl.iconSvg, `${svgPrefixBase}${safeCtrlId}_`);
    if (!safeSvg) return null;
    return (
      <span
        className="ribbon-ctrl-svg"
        style={{ width: size, height: size }}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: safeSvg }}
      />
    );
  };

  return (
    <>
      {groups.map((group) => {
        // Pack consecutive small/toggle controls into 2-row stacks; render big buttons directly.
        const blocks: Array<
          | { kind: 'big'; ctrl: PluginRibbonControlSpec }
          | { kind: 'stack'; ctrls: PluginRibbonControlSpec[] }
        > = [];
        let pendingSmall: PluginRibbonControlSpec[] = [];

        const flushSmall = () => {
          for (let i = 0; i < pendingSmall.length; i += 2) {
            blocks.push({ kind: 'stack', ctrls: pendingSmall.slice(i, i + 2) });
          }
          pendingSmall = [];
        };

        for (const ctrl of group.controls) {
          if (ctrl.kind === 'big-button') {
            flushSmall();
            blocks.push({ kind: 'big', ctrl });
          } else {
            pendingSmall.push(ctrl);
          }
        }
        flushSmall();

        return (
          <div key={group.id} className="ribbon-group">
            <div className="ribbon-group-body">
              {blocks.map((block, bIdx) => {
                if (block.kind === 'big') {
                  const c = block.ctrl;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={`ribbon-big-btn ipa-ctrl-noblur${c.active ? ' ribbon-soft-active' : ''}`}
                      title={c.title ?? c.label}
                      disabled={c.disabled}
                      onMouseDown={preventBlur}
                      onClick={() => handleControlClick(c)}
                    >
                      {renderControlIcon(c, 20)}
                      <span>{c.label}</span>
                    </button>
                  );
                }
                return (
                  <div key={`${group.id}-stk-${bIdx}`} className="ribbon-stack">
                    {block.ctrls.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`ribbon-sm-btn ipa-ctrl-noblur${c.active ? ' ribbon-soft-active' : ''}`}
                        title={c.title ?? c.label}
                        disabled={c.disabled}
                        aria-pressed={c.kind === 'toggle' ? Boolean(c.active) : undefined}
                        onMouseDown={preventBlur}
                        onClick={() => handleControlClick(c)}
                      >
                        {renderControlIcon(c, 13)}
                        <span>{c.label}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
            <div className="ribbon-group-label">{group.label}</div>
          </div>
        );
      })}
    </>
  );
};
