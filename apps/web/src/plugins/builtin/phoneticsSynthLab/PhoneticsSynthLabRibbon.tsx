import React, { useEffect, useId, useState } from 'react';
import { sanitizeAndScopePluginSvg } from '../../../components/sidebar/PluginIcon';
import { useEditorStore } from '../../../store/useEditorStore';
import { usePluginStore } from '../../host';
import type {
  PluginRibbonControlSpec,
  PluginRibbonGroupSpec,
  PluginRibbonProps
} from '../../types';
import { ensurePhoneticsControllerInit } from './controller';
import { buildRibbonGroups } from './uiPanel.js';

const preventBlur = (e: React.MouseEvent) => {
  e.preventDefault();
};

export const PhoneticsSynthLabRibbon: React.FC<PluginRibbonProps> = ({
  ctx,
  pluginId,
  onOpenSidebar
}) => {
  void pluginId;
  void onOpenSidebar;

  const [, setTick] = useState(0);
  const rawInstanceId = useId();
  const svgPrefixBase = `psl_rb_${rawInstanceId.replace(/[^a-zA-Z0-9_-]/g, '')}_`;

  useEffect(() => {
    const bump = () => setTick((n) => n + 1);
    const controller = ensurePhoneticsControllerInit(ctx);
    controller.listeners.add(bump);

    const docSub = ctx.document.onDidChange(bump);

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

    let prevJobs = usePluginStore.getState().jobs;
    const jobsSub = usePluginStore.subscribe((state) => {
      if (state.jobs !== prevJobs) {
        prevJobs = state.jobs;
        bump();
      }
    });

    const onSettingChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ pluginId?: string }>).detail;
      if (!detail || !detail.pluginId || detail.pluginId === ctx.pluginId) {
        bump();
      }
    };
    window.addEventListener('tgrid-plugin-setting-changed', onSettingChange);

    return () => {
      controller.listeners.delete(bump);
      docSub.dispose();
      editorSub();
      jobsSub();
      window.removeEventListener('tgrid-plugin-setting-changed', onSettingChange);
    };
  }, [ctx]);

  const controller = ensurePhoneticsControllerInit(ctx);
  const groups: PluginRibbonGroupSpec[] = buildRibbonGroups(ctx, controller);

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
    if (!ctrl.iconSvg) return null;
    const safeCtrlId = ctrl.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeSvg = sanitizeAndScopePluginSvg(
      ctrl.iconSvg,
      '',
      `${svgPrefixBase}${safeCtrlId}_`,
      { stripStyle: true }
    );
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
