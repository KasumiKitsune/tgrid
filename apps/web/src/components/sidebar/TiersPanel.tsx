import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState
} from 'react';
import type { Tier, TierKind } from '../../bridge/types';
import { resolveTierScaleMode } from '../../layout/computeLayout';
import { isComposingEvent } from '../../shortcuts/registry';
import { formatQuote, formatTierLabel } from '../../store/historyModel';
import { useEditorStore } from '../../store/useEditorStore';
import { CloseIcon, UiIcon } from '../Icons';
import { CollapsibleSection } from './CollapsibleSection';

export interface TiersPanelHandle {
  flushDraft: () => void;
}

interface TierInlineRenameTarget {
  activeTabId: string;
  corpusActiveEntryId: string | null;
  collectionActiveIdx: number;
  tierIndex: number;
  tierKind: TierKind;
  originalName: string;
  origXmin: number;
  origXmax: number;
  value: string;
  dirty: boolean;
}

const DragGripIcon: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg width={size} height={size} viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
    <circle cx="4" cy="2.5" r="0.95" />
    <circle cx="8" cy="2.5" r="0.95" />
    <circle cx="4" cy="6" r="0.95" />
    <circle cx="8" cy="6" r="0.95" />
    <circle cx="4" cy="9.5" r="0.95" />
    <circle cx="8" cy="9.5" r="0.95" />
  </svg>
);

export const TiersPanel = forwardRef<TiersPanelHandle>(function TiersPanel(_props, ref) {
  const tg = useEditorStore((s) => s.tg);
  const activeTabId = useEditorStore((s) => s.activeTabId);
  const corpusActiveEntryId = useEditorStore((s) => s.corpusActiveEntryId);
  const collectionActiveIdx = useEditorStore((s) => s.collectionActiveIdx);
  const mode = useEditorStore((s) => s.mode);
  const setMode = useEditorStore((s) => s.setMode);
  const isReadOnly = mode === 'read';
  const selection = useEditorStore((s) => s.selection);
  const setSelection = useEditorStore((s) => s.setSelection);
  const hiddenTierIndices = useEditorStore((s) => s.hiddenTierIndices);
  const toggleTierVisibility = useEditorStore((s) => s.toggleTierVisibility);
  const soloTier = useEditorStore((s) => s.soloTier);
  const showAllTiers = useEditorStore((s) => s.showAllTiers);
  const insertTierAt = useEditorStore((s) => s.insertTierAt);
  const duplicateTier = useEditorStore((s) => s.duplicateTier);
  const derivePointTierFromIntervals = useEditorStore((s) => s.derivePointTierFromIntervals);
  const moveTier = useEditorStore((s) => s.moveTier);
  const reorderTier = useEditorStore((s) => s.reorderTier);
  const removeTierWithUndoToast = useEditorStore((s) => s.removeTierWithUndoToast);
  const scaleMode = useEditorStore((s) => s.scaleMode);
  const tierScaleOverrides = useEditorStore((s) => s.tierScaleOverrides);
  const setTierScaleMode = useEditorStore((s) => s.setTierScaleMode);
  const applySmartMixedScale = useEditorStore((s) => s.applySmartMixedScale);

  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);
  const cancelRenameRef = useRef(false);
  const renameTargetRef = useRef<TierInlineRenameTarget | null>(null);

  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dropIndicator, setDropIndicator] = useState<{ idx: number; pos: 'top' | 'bottom' } | null>(
    null
  );
  const tierListRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const commitPendingRename = useCallback(() => {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      renameTargetRef.current = null;
      return;
    }
    const target = renameTargetRef.current;
    renameTargetRef.current = null;
    if (!target || !target.dirty) return;
    target.dirty = false;

    const st = useEditorStore.getState();
    if (st.mode === 'read') return;
    // Strict document & geometric fingerprint guard to forbid cross-document bleed
    if (
      st.activeTabId !== target.activeTabId ||
      st.corpusActiveEntryId !== target.corpusActiveEntryId ||
      st.collectionActiveIdx !== target.collectionActiveIdx
    ) {
      return;
    }
    const liveTier = st.tg.tiers[target.tierIndex];
    if (
      !liveTier ||
      liveTier.kind !== target.tierKind ||
      liveTier.name !== target.originalName ||
      Math.abs(liveTier.xmin - target.origXmin) > 1e-6 ||
      Math.abs(liveTier.xmax - target.origXmax) > 1e-6
    ) {
      return;
    }

    const nextName = target.value;
    if (nextName === liveTier.name) return;
    const prevName = liveTier.name;
    st.commitTgMutation(
      (_draft, ctx) => {
        const dTier = ctx.editTier(target.tierIndex);
        if (!dTier || dTier.name === nextName) return false;
        dTier.name = nextName;
      },
      undefined,
      {
        type: 'rename-tier',
        title: '重命名层级',
        detail: `${formatQuote(prevName)}→${formatQuote(nextName)}`,
        icon: 'edit',
        tierName: formatTierLabel(nextName, target.tierIndex)
      }
    );
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      flushDraft: () => {
        commitPendingRename();
        setEditingIdx(null);
      }
    }),
    [commitPendingRename]
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      commitPendingRename();
    };
  }, [commitPendingRename]);

  // Clear stale inline rename state if the active document switched underneath
  useEffect(() => {
    const tgt = renameTargetRef.current;
    if (
      tgt &&
      (tgt.activeTabId !== activeTabId ||
        tgt.corpusActiveEntryId !== corpusActiveEntryId ||
        tgt.collectionActiveIdx !== collectionActiveIdx)
    ) {
      renameTargetRef.current = null;
      cancelRenameRef.current = false;
      setEditingIdx(null);
    }
  }, [activeTabId, corpusActiveEntryId, collectionActiveIdx]);

  useEffect(() => {
    if (isReadOnly && editingIdx !== null) {
      renameTargetRef.current = null;
      cancelRenameRef.current = false;
      setEditingIdx(null);
    }
  }, [isReadOnly, editingIdx]);

  useEffect(() => {
    if (editingIdx !== null) {
      requestAnimationFrame(() => {
        editInputRef.current?.focus();
        editInputRef.current?.select();
      });
    }
  }, [editingIdx]);

  const startRename = (idx: number, tier: Tier) => {
    if (isReadOnly) return;
    commitPendingRename();
    cancelRenameRef.current = false;
    renameTargetRef.current = {
      activeTabId,
      corpusActiveEntryId,
      collectionActiveIdx,
      tierIndex: idx,
      tierKind: tier.kind,
      originalName: tier.name,
      origXmin: tier.xmin,
      origXmax: tier.xmax,
      value: tier.name,
      dirty: false
    };
    setEditingIdx(idx);
    setNameDraft(tier.name);
  };

  const commitRename = () => {
    commitPendingRename();
    setEditingIdx(null);
  };

  const selectedTierIndex =
    selection &&
    (selection.kind === 'tier' ||
      selection.kind === 'interval' ||
      selection.kind === 'point' ||
      selection.kind === 'boundary')
      ? selection.tierIndex
      : -1;

  const hiddenSet = new Set(hiddenTierIndices);

  const handleTierPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    fromIdx: number,
    isRowEditing: boolean
  ) => {
    if (mode !== 'edit' || isRowEditing || e.button !== 0) return;
    const el = e.target as HTMLElement | null;
    if (!el || el.closest('button, input')) return;

    const isHandle = Boolean(el.closest('.sb-tier-drag-handle'));
    if (isHandle) {
      e.preventDefault();
    }

    dragCleanupRef.current?.();

    const startY = e.clientY;
    const totalTiers = tg.tiers.length;
    let active = false;
    let latestHit: { idx: number; pos: 'top' | 'bottom' } | null = null;

    const computeHit = (clientY: number): { idx: number; pos: 'top' | 'bottom' } | null => {
      const container = tierListRef.current;
      if (!container) return null;
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-tier-idx]'));
      if (rows.length === 0) return null;

      let chosen: { idx: number; pos: 'top' | 'bottom' } | null = null;
      const firstRect = rows[0].getBoundingClientRect();
      const lastRect = rows[rows.length - 1].getBoundingClientRect();

      if (clientY <= firstRect.top) {
        const idx = Number(rows[0].dataset.tierIdx);
        if (Number.isInteger(idx)) chosen = { idx, pos: 'top' };
      } else if (clientY >= lastRect.bottom) {
        const idx = Number(rows[rows.length - 1].dataset.tierIdx);
        if (Number.isInteger(idx)) chosen = { idx, pos: 'bottom' };
      } else {
        let bestDist = Infinity;
        for (const row of rows) {
          const idx = Number(row.dataset.tierIdx);
          if (!Number.isInteger(idx)) continue;
          const rect = row.getBoundingClientRect();
          if (clientY >= rect.top && clientY <= rect.bottom) {
            chosen = { idx, pos: clientY < rect.top + rect.height / 2 ? 'top' : 'bottom' };
            break;
          }
          const center = rect.top + rect.height / 2;
          const dist = Math.abs(clientY - center);
          if (dist < bestDist) {
            bestDist = dist;
            chosen = { idx, pos: clientY < center ? 'top' : 'bottom' };
          }
        }
      }

      if (!chosen || chosen.idx === fromIdx) return null;
      return chosen;
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        const threshold = isHandle ? 2 : 4;
        if (Math.abs(ev.clientY - startY) < threshold) return;
        active = true;
        suppressClickRef.current = true;
        setDragFromIdx(fromIdx);
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
      }
      const hit = computeHit(ev.clientY);
      latestHit = hit;
      setDropIndicator((prev) =>
        prev?.idx === hit?.idx && prev?.pos === hit?.pos ? prev : hit
      );
    };

    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown, true);
      dragCleanupRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      if (active && commit && latestHit && latestHit.idx !== fromIdx) {
        const rawInsert = latestHit.pos === 'top' ? latestHit.idx : latestHit.idx + 1;
        const targetIdx = fromIdx < rawInsert ? rawInsert - 1 : rawInsert;
        if (targetIdx !== fromIdx && targetIdx >= 0 && targetIdx < totalTiers) {
          reorderTier(fromIdx, targetIdx);
        }
      }

      setDragFromIdx(null);
      setDropIndicator(null);
      if (active) {
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      }
    };

    dragCleanupRef.current = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown, true);
  };

  return (
    <div className="sb-panel-root">
      {isReadOnly && (
        <div className="sb-readonly-banner" role="status">
          <span className="sb-readonly-text">当前为只读模式</span>
          <button
            type="button"
            className="compact sb-readonly-btn"
            onClick={() => setMode('edit')}
          >
            切换至编辑
          </button>
        </div>
      )}

      <CollapsibleSection
        id="tiers-list"
        title="全部层级"
        badge={
          hiddenTierIndices.length > 0
            ? `${tg.tiers.length} 层 · ${hiddenTierIndices.length} 隐藏`
            : `${tg.tiers.length} 层`
        }
        defaultOpen={true}
      >
        {(hiddenTierIndices.length > 0 || tg.tiers.length >= 2) && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            {hiddenTierIndices.length > 0 && (
              <button
                type="button"
                className="compact sb-full-btn"
                onClick={showAllTiers}
                title="恢复显示全部已隐藏层级"
              >
                <UiIcon name="showTier" size={13} />
                <span>显示全部 ({hiddenTierIndices.length} 已隐藏)</span>
              </button>
            )}
            {tg.tiers.length >= 2 && (
              <button
                type="button"
                className="compact sb-full-btn"
                disabled={isReadOnly}
                onClick={() => {
                  if (!isReadOnly) applySmartMixedScale();
                }}
                title={
                  isReadOnly
                    ? '请先切换至编辑模式'
                    : '根据各层文本密度智能分配线性 (1:1) 与自适应双尺'
                }
              >
                <UiIcon name="toggleScale" size={13} />
                <span>智能分配比例</span>
              </button>
            )}
          </div>
        )}

        {tg.tiers.length === 0 ? (
          <div className="sb-empty-note">
            {isReadOnly
              ? '当前文档暂无标注层级，切换至编辑模式后可新增。'
              : '当前文档暂无标注层级，可在下方新增。'}
          </div>
        ) : (
          <div
            ref={tierListRef}
            className="sb-tier-list"
            role="listbox"
            aria-label="全部层级列表"
          >
            {tg.tiers.map((tier, idx) => {
              const isSelected = idx === selectedTierIndex;
              const isEditing = !isReadOnly && idx === editingIdx;
              const isInterval = tier.kind === 'intervalTier';
              const isHidden = hiddenSet.has(idx);
              const count = isInterval ? tier.intervals.length : tier.points.length;
              const isDragging = dragFromIdx === idx;
              const isDropTop = dropIndicator?.idx === idx && dropIndicator.pos === 'top';
              const isDropBottom = dropIndicator?.idx === idx && dropIndicator.pos === 'bottom';

              const rowClasses = [
                'sb-tier-row',
                isSelected ? 'selected' : '',
                isHidden ? 'is-hidden-tier' : '',
                isDragging ? 'is-dragging' : '',
                isDropTop ? 'drag-over-top' : '',
                isDropBottom ? 'drag-over-bottom' : ''
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <React.Fragment key={`tier-${idx}-${tier.kind}-${tier.name}`}>
                  <div
                    data-tier-idx={idx}
                    className={rowClasses}
                    role="option"
                    aria-selected={isSelected}
                    onPointerDown={(e) => handleTierPointerDown(e, idx, isEditing)}
                    onClick={() => {
                      if (suppressClickRef.current) return;
                      if (!isEditing) setSelection({ kind: 'tier', tierIndex: idx });
                    }}
                  >
                    {!isReadOnly && (
                      <span
                        className="sb-tier-drag-handle"
                        title="拖拽调整层级顺序"
                        aria-hidden="true"
                      >
                        <DragGripIcon size={11} />
                      </span>
                    )}

                    <button
                      type="button"
                      className={`sb-tier-eye-btn ${isHidden ? 'is-hidden' : ''}`}
                      title="隐藏/显示层级（Alt+单击独显）"
                      aria-label={isHidden ? '显示该层级' : '隐藏该层级'}
                      aria-pressed={isHidden}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (e.altKey) {
                          soloTier(idx);
                        } else {
                          toggleTierVisibility(idx);
                        }
                      }}
                    >
                      <UiIcon name={isHidden ? 'hideTier' : 'showTier'} size={13} />
                    </button>

                    <span className="sb-tier-num">{idx + 1}</span>
                    <span
                      className="sb-tier-kind-icon"
                      title={isInterval ? '区间层 (IntervalTier)' : '点层 (TextTier)'}
                    >
                      <UiIcon name={isInterval ? 'addIntervalTier' : 'addPointTier'} size={13} />
                    </span>

                    {isEditing ? (
                      <input
                        key={`tier-rename-${activeTabId}-${corpusActiveEntryId ?? ''}-${collectionActiveIdx}-${idx}`}
                        ref={editInputRef}
                        type="text"
                        className="sb-tier-inline-input"
                        value={nameDraft}
                        onChange={(e) => {
                          const v = e.target.value;
                          setNameDraft(v);
                          if (renameTargetRef.current && renameTargetRef.current.tierIndex === idx) {
                            renameTargetRef.current.value = v;
                            renameTargetRef.current.dirty =
                              v !== renameTargetRef.current.originalName;
                          }
                        }}
                        onClick={(e) => e.stopPropagation()}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (isComposingEvent(e)) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRename();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            cancelRenameRef.current = true;
                            renameTargetRef.current = null;
                            setNameDraft(tier.name);
                            setEditingIdx(null);
                            (e.target as HTMLInputElement).blur();
                          }
                        }}
                      />
                    ) : (
                      <span
                        className="sb-tier-name"
                        title={
                          isReadOnly
                            ? tier.name || '未命名层'
                            : `${tier.name || '未命名层'}（双击重命名）`
                        }
                        onDoubleClick={(e) => {
                          if (isReadOnly) return;
                          e.stopPropagation();
                          startRename(idx, tier);
                        }}
                      >
                        {tier.name || '未命名层'}
                      </span>
                    )}

                    {!isEditing && (() => {
                      const tierScale = resolveTierScaleMode(tg, idx, scaleMode, tierScaleOverrides);
                      const isLinearTier = tierScale === 'linear';
                      return (
                        <button
                          type="button"
                          className={`sb-tier-scale-btn ${isLinearTier ? 'is-linear' : 'is-elastic'}`}
                          disabled={isReadOnly}
                          title={
                            isReadOnly
                              ? `当前：${isLinearTier ? '线性等比 (1:1)' : '自适应双尺'}（只读模式）`
                              : isLinearTier
                                ? '当前：线性等比 (1:1)，点击切换为自适应双尺'
                                : '当前：自适应双尺，点击切换为线性等比 (1:1)'
                          }
                          aria-label={`切换第 ${idx + 1} 层时间比例`}
                          aria-pressed={isLinearTier}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isReadOnly) return;
                            setTierScaleMode(idx, isLinearTier ? 'elastic' : 'linear');
                          }}
                        >
                          {isLinearTier ? '1:1' : '弹性'}
                        </button>
                      );
                    })()}

                    {!isEditing && (
                      <span className="sb-tier-count">
                        {count} {isInterval ? '段' : '点'}
                      </span>
                    )}

                    {!isEditing && !isReadOnly && (
                      <div className="sb-tier-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className="sb-tier-act-btn"
                          title="上移一层"
                          disabled={idx === 0}
                          onClick={() => moveTier(idx, -1)}
                        >
                          <UiIcon name="up" size={11} />
                        </button>
                        <button
                          type="button"
                          className="sb-tier-act-btn"
                          title="下移一层"
                          disabled={idx >= tg.tiers.length - 1}
                          onClick={() => moveTier(idx, 1)}
                        >
                          <UiIcon name="down" size={11} />
                        </button>
                        <button
                          type="button"
                          className="sb-tier-act-btn danger"
                          title="删除该层（可撤销）"
                          onClick={() => removeTierWithUndoToast(idx)}
                        >
                          <CloseIcon />
                        </button>
                      </div>
                    )}
                  </div>

                  {!isReadOnly && !isEditing && isSelected && (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 4,
                        padding: '4px 6px 5px 24px',
                        background: 'var(--bg-subtle)',
                        borderBottom:
                          idx < tg.tiers.length - 1 ? '1px solid var(--rule)' : 'none'
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isInterval && (
                        <button
                          type="button"
                          className="compact"
                          style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                          title="新建区间层并继承当前层全部边界（清空文本）"
                          onClick={() => duplicateTier(idx, { copyText: false })}
                        >
                          <UiIcon name="duplicateTier" size={11} />
                          <span>仅复制边界</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="compact"
                        style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                        title="复制整层（含边界与全部标注文本）"
                        onClick={() => duplicateTier(idx, { copyText: true })}
                      >
                        <UiIcon name="duplicateTier" size={11} />
                        <span>复制层</span>
                      </button>
                      {isInterval && (
                        <button
                          type="button"
                          className="compact"
                          style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                          title="按当前层所有非空区间中点派生新点层"
                          onClick={() => derivePointTierFromIntervals(idx, 'mid')}
                        >
                          <UiIcon name="derivePointTier" size={11} />
                          <span>派生点层</span>
                        </button>
                      )}
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        )}
        {tg.tiers.length > 0 && (
          <div className="sb-hint" style={{ marginTop: 6 }}>
            {isReadOnly
              ? '单击层级查看详情；眼睛图标可隐藏层级（Alt+单击独显）。'
              : '拖拽手柄调序 · 眼睛隐藏（Alt+单击独显）· 单击展开复制/派生 · 双击改名。'}
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection id="tiers-add" title="新增层级" defaultOpen={true}>
        <div className="sb-stack">
          <button
            type="button"
            className="compact sb-full-btn"
            disabled={isReadOnly}
            title={isReadOnly ? '请先切换至编辑模式' : undefined}
            onClick={() => {
              if (!isReadOnly) insertTierAt(tg.tiers.length, 'intervalTier');
            }}
          >
            <UiIcon name="addIntervalTier" size={13} />
            <span>添加区间层 (IntervalTier)</span>
          </button>
          <button
            type="button"
            className="compact sb-full-btn"
            disabled={isReadOnly}
            title={isReadOnly ? '请先切换至编辑模式' : undefined}
            onClick={() => {
              if (!isReadOnly) insertTierAt(tg.tiers.length, 'textTier');
            }}
          >
            <UiIcon name="addPointTier" size={13} />
            <span>添加点层 (TextTier)</span>
          </button>
        </div>
      </CollapsibleSection>
    </div>
  );
});
