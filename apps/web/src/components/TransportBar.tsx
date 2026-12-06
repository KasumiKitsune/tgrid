import React, { useCallback, useEffect, useRef, useState } from 'react';
import { resolvePlaybackSpan } from '../audio/playbackRange';
import { PLAYBACK_RATES, formatPlaybackRate } from '../audio/playbackRates';
import { formatKeyCombo, getEffectiveShortcutHint } from '../shortcuts/registry';
import { useEditorStore } from '../store/useEditorStore';
import { getPlaybackClock, subscribePlaybackClock } from '../store/playbackClock';
import { ChevronIcon, TGridIcon, UiIcon } from './Icons';

interface TransportBarProps {
  onTogglePlay: () => void;
  onStop: () => void;
  onRateChange: (rate: number) => void;
  onVolumeChange: (vol: number) => void;
  onClearAudio: () => void;
  onOpenAudio: () => void;
}

export const TransportBar: React.FC<TransportBarProps> = ({
  onTogglePlay,
  onStop,
  onRateChange,
  onVolumeChange,
  onClearAudio,
  onOpenAudio
}) => {
  const tg = useEditorStore((s) => s.tg);
  const playing = useEditorStore((s) => s.playing);
  const loop = useEditorStore((s) => s.loop);
  const setLoop = useEditorStore((s) => s.setLoop);
  const followPlayhead = useEditorStore((s) => s.followPlayhead);
  const setFollowPlayhead = useEditorStore((s) => s.setFollowPlayhead);
  const rate = useEditorStore((s) => s.rate);
  const volume = useEditorStore((s) => s.volume);
  const playRange = useEditorStore((s) => s.playRange);
  const viewDomain = useEditorStore((s) => s.viewDomain);
  const setViewDomain = useEditorStore((s) => s.setViewDomain);
  const selection = useEditorStore((s) => s.selection);
  const audioName = useEditorStore((s) => s.audioName);
  const audioLoading = useEditorStore((s) => s.audioLoading);
  const audioOffset = useEditorStore((s) => s.audioOffset);
  const audioDuration = useEditorStore((s) => s.audioDuration);
  const scaleMode = useEditorStore((s) => s.scaleMode);
  const setScaleMode = useEditorStore((s) => s.setScaleMode);
  const customShortcuts = useEditorStore((s) => s.customShortcuts);
  const setSidebarTab = useEditorStore((s) => s.setSidebarTab);
  const setSidebarOpen = useEditorStore((s) => s.setSidebarOpen);

  const scaleToggleHint = getEffectiveShortcutHint('scale-toggle', customShortcuts);
  const playToggleHint = getEffectiveShortcutHint('play-toggle', customShortcuts);
  const loopToggleHint = getEffectiveShortcutHint('loop-toggle', customShortcuts);
  const playShortcutLabel =
    !playToggleHint || playToggleHint === 'Space' ? '空格' : playToggleHint;

  const [rateOpen, setRateOpen] = useState(false);
  const rateOpenRef = useRef(false);
  rateOpenRef.current = rateOpen;

  const rateWrapRef = useRef<HTMLDivElement>(null);
  const rateTriggerRef = useRef<HTMLButtonElement>(null);
  const volTrackRef = useRef<HTMLDivElement>(null);
  const timeValRef = useRef<HTMLSpanElement>(null);
  const lastFormattedTimeRef = useRef<string>('');
  const tgXminRef = useRef<number>(Number.isFinite(tg?.xmin) ? tg.xmin : 0);
  tgXminRef.current = Number.isFinite(tg?.xmin) ? tg.xmin : 0;
  const volDragCleanupRef = useRef<(() => void) | null>(null);
  const lastNonZeroVolRef = useRef<number>(volume > 0 ? volume : 0.9);

  if (volume > 0) {
    lastNonZeroVolRef.current = volume;
  }

  useEffect(() => {
    const onDocPointerOrClick = (e: Event) => {
      if (rateOpenRef.current && rateWrapRef.current && !rateWrapRef.current.contains(e.target as Node)) {
        setRateOpen(false);
      }
    };
    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && rateOpenRef.current && !document.querySelector('.modal-backdrop.open')) {
        e.preventDefault();
        e.stopPropagation();
        setRateOpen(false);
        rateTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDocPointerOrClick);
    document.addEventListener('click', onDocPointerOrClick);
    window.addEventListener('keydown', onKeyDownCapture, true);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerOrClick);
      document.removeEventListener('click', onDocPointerOrClick);
      window.removeEventListener('keydown', onKeyDownCapture, true);
    };
  }, []);

  useEffect(() => {
    if (!audioName) {
      volDragCleanupRef.current?.();
    }
  }, [audioName]);

  // Imperatively sync 60fps currentTime text node via isolated playbackClock (0 Zustand fanout!)
  useEffect(() => {
    const syncTimeText = (t: number) => {
      const el = timeValRef.current;
      if (!el) return;
      const formatted = (Number.isFinite(t) ? t : tgXminRef.current).toFixed(3);
      if (formatted !== lastFormattedTimeRef.current) {
        lastFormattedTimeRef.current = formatted;
        el.textContent = formatted;
      }
    };
    syncTimeText(getPlaybackClock().currentTime);
    const unsubClock = subscribePlaybackClock((clk) => {
      syncTimeText(clk.currentTime);
    });
    const unsubStore = useEditorStore.subscribe((state, prev) => {
      if (state.tg !== prev.tg || state.currentTime !== prev.currentTime) {
        syncTimeText(getPlaybackClock().currentTime);
      }
    });
    return () => {
      unsubClock();
      unsubStore();
    };
  }, []);

  useEffect(() => {
    return () => {
      volDragCleanupRef.current?.();
    };
  }, []);

  const tgXmin = Number.isFinite(tg?.xmin) ? tg.xmin : 0;
  const tgXmax = Number.isFinite(tg?.xmax) ? tg.xmax : 0;
  const safeAudioOffset = Number.isFinite(audioOffset) ? audioOffset : 0;
  const safeAudioDuration = Number.isFinite(audioDuration) && audioDuration > 0 ? audioDuration : 0;
  const totalDuration = Math.max(
    0,
    tgXmax,
    safeAudioDuration > 0 ? safeAudioOffset + safeAudioDuration : 0
  );

  const hasPlayableSpan = Boolean(
    resolvePlaybackSpan({
      tgXmin,
      tgXmax,
      audioOffset: safeAudioOffset,
      audioDuration: safeAudioDuration,
      playRange
    })
  );
  const canPlay = playing || hasPlayableSpan;

  let zoomableRange: { start: number; end: number } | null = null;
  if (playRange && playRange.end - playRange.start >= 0.005) {
    zoomableRange = playRange;
  } else if (selection?.kind === 'interval') {
    const iv = tg?.tiers[selection.tierIndex]?.intervals[selection.itemIndex];
    if (iv && iv.xmax - iv.xmin >= 0.005) {
      zoomableRange = { start: iv.xmin, end: iv.xmax };
    }
  }

  const curMin = viewDomain ? viewDomain.min : tgXmin;
  const curMax = viewDomain ? viewDomain.max : tgXmax;
  const canZoom = Boolean(
    zoomableRange && (zoomableRange.start > curMin + 0.001 || zoomableRange.end < curMax - 0.001)
  );

  const handleToggleMute = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (volume > 0) {
        lastNonZeroVolRef.current = volume;
        onVolumeChange(0);
      } else {
        const restore =
          lastNonZeroVolRef.current > 0 && Number.isFinite(lastNonZeroVolRef.current)
            ? lastNonZeroVolRef.current
            : 0.9;
        onVolumeChange(Math.max(0.05, Math.min(1, restore)));
      }
    },
    [volume, onVolumeChange]
  );

  const handleVolPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = volTrackRef.current;
    if (!track) return;
    e.preventDefault();
    track.focus({ preventScroll: true });

    volDragCleanupRef.current?.();

    const apply = (clientX: number) => {
      const rect = track.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      onVolumeChange(frac);
    };
    apply(e.clientX);

    const onMove = (ev: PointerEvent) => apply(ev.clientX);
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      window.removeEventListener('blur', cleanup);
      if (volDragCleanupRef.current === cleanup) {
        volDragCleanupRef.current = null;
      }
    };
    volDragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleVolKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.05;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      onVolumeChange(Math.min(1, Math.round((volume + step) * 100) / 100));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      onVolumeChange(Math.max(0, Math.round((volume - step) * 100) / 100));
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      e.stopPropagation();
      onVolumeChange(Math.min(1, Math.round((volume + 0.1) * 100) / 100));
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      e.stopPropagation();
      onVolumeChange(Math.max(0, Math.round((volume - 0.1) * 100) / 100));
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      onVolumeChange(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      onVolumeChange(1);
    } else if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      handleToggleMute();
    }
  };

  const loopBaseLabel = playRange ? '循环播放当前选区' : '循环播放全篇音频';
  const loopTitle = loopToggleHint ? `${loopBaseLabel} (${loopToggleHint})` : loopBaseLabel;
  const volPercent = Math.round(Math.max(0, Math.min(1, volume)) * 100);
  const isMuted = volPercent === 0;

  return (
    <div className="transportbar" role="region" aria-label="播放控制条">
      <div className="bar-group transport-left">
        <button
          type="button"
          className={`transport-play-btn${playing ? ' is-playing' : ''}`}
          disabled={!canPlay}
          aria-pressed={playing}
          title={
            !canPlay
              ? '当前无有效时间范围或音频可播放'
              : playing
                ? `暂停 (${playShortcutLabel})`
                : `播放 (${playShortcutLabel})`
          }
          onClick={onTogglePlay}
        >
          {playing ? (
            <TGridIcon name="transport-pause" size={14} />
          ) : (
            <TGridIcon name="transport-play" size={14} />
          )}
          <span>{playing ? '暂停' : '播放'}</span>
        </button>

        <button
          type="button"
          className="icon-btn"
          disabled={!canPlay}
          title="停止并回到起点"
          onClick={onStop}
        >
          <TGridIcon name="transport-stop" size={14} />
        </button>

        <button
          type="button"
          className={loop ? 'active' : ''}
          aria-pressed={loop}
          aria-label={loopBaseLabel}
          title={loopTitle}
          onClick={() => setLoop(!loop)}
        >
          <UiIcon name="loop" size={13} />
          <span className="transport-btn-label">循环</span>
        </button>

        <button
          type="button"
          className={followPlayhead ? 'active' : ''}
          aria-pressed={followPlayhead}
          aria-label="播放时自动跟随播放头"
          title="播放时自动跟随播放头滚动"
          onClick={() => setFollowPlayhead(!followPlayhead)}
        >
          <UiIcon name="followPlayhead" size={13} />
          <span className="transport-btn-label">跟随</span>
        </button>

        <div
          ref={rateWrapRef}
          className={`menu-wrap ${rateOpen ? 'open' : ''}`}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && rateOpen) {
              e.preventDefault();
              e.stopPropagation();
              setRateOpen(false);
              rateTriggerRef.current?.focus();
            }
          }}
        >
          <button
            ref={rateTriggerRef}
            type="button"
            className="select-trigger transport-rate-trigger"
            aria-haspopup="listbox"
            aria-expanded={rateOpen}
            title="播放倍速（变速不变调 0.25× – 3.0×）"
            onClick={() => setRateOpen((prev) => !prev)}
          >
            <span>{formatPlaybackRate(rate)}</span>
            <ChevronIcon />
          </button>
          <div className="dropdown left narrow" role="listbox" aria-label="播放倍速">
            {PLAYBACK_RATES.map((r) => (
              <button
                key={r}
                type="button"
                role="option"
                aria-selected={Math.abs(rate - r) < 1e-6}
                className={Math.abs(rate - r) < 1e-6 ? 'selected' : ''}
                onClick={() => {
                  onRateChange(r);
                  setRateOpen(false);
                }}
              >
                {formatPlaybackRate(r)}
              </button>
            ))}
          </div>
        </div>

        <div className="sep" />
        <span className="time-readout">
          <span ref={timeValRef}>
            {(Number.isFinite(getPlaybackClock().currentTime)
              ? getPlaybackClock().currentTime
              : tgXmin
            ).toFixed(3)}
          </span>{' '}
          <span className="dim">/ {totalDuration.toFixed(3)} s</span>
        </span>

        {playRange && (
          <span
            className="audio-tag transport-range-tag"
            title={`选区播放范围 ${playRange.start.toFixed(3)} – ${playRange.end.toFixed(3)} s`}
          >
            选区 {playRange.start.toFixed(3)} – {playRange.end.toFixed(3)} s
          </span>
        )}
        {!playRange && viewDomain && (
          <span
            className="audio-tag zoom-badge transport-range-tag"
            title={`当前仅局部放大视图 ${viewDomain.min.toFixed(3)} – ${viewDomain.max.toFixed(3)} s（播放与循环仍覆盖全篇）`}
          >
            视图放大 {viewDomain.min.toFixed(3)} – {viewDomain.max.toFixed(3)} s
          </span>
        )}

        {canZoom && zoomableRange && (
          <button
            type="button"
            className="compact"
            aria-label="放大选区"
            title="将视图放大至当前选定时间区间"
            onClick={() => setViewDomain({ min: zoomableRange!.start, max: zoomableRange!.end })}
          >
            <UiIcon name="zoomIn" size={13} />
            <span className="transport-zoom-label">放大选区</span>
          </button>
        )}

        {viewDomain && (
          <button
            type="button"
            className="compact active"
            aria-label="显示全长"
            title="退出局部放大，恢复显示完整时间轴"
            onClick={() => setViewDomain(null)}
          >
            <UiIcon name="zoomReset" size={13} />
            <span className="transport-zoom-label">显示全长</span>
          </button>
        )}
      </div>

      <div className="bar-group audio-meta">
        <div
          className="segmented scale-mode-switch"
          role="group"
          aria-label="时间比例模式"
          title={
            scaleToggleHint
              ? `切换时间比例模式：自适应 / 混合 / 线性 (${scaleToggleHint})`
              : '切换时间比例模式：自适应 / 混合 / 线性'
          }
        >
          <button
            type="button"
            className={`compact ${scaleMode === 'elastic' ? 'active' : ''}`}
            aria-pressed={scaleMode === 'elastic'}
            title={
              scaleToggleHint
                ? `自适应双尺：全部层级按文字宽度展开，≥0.5s 静音同步折叠 (${scaleToggleHint} 快速切换)`
                : '自适应双尺：全部层级按文字宽度展开，≥0.5s 静音同步折叠'
            }
            onClick={() => setScaleMode('elastic')}
          >
            <UiIcon name="toggleScale" size={13} />
            <span>自适应</span>
          </button>
          <button
            type="button"
            className={`compact ${scaleMode === 'mixed' ? 'active' : ''}`}
            aria-pressed={scaleMode === 'mixed'}
            title="混合比例：按层独立选择线性 (1:1) 或自适应双尺，长静音同步折叠"
            onClick={() => setScaleMode('mixed')}
          >
            <span>混合</span>
          </button>
          <button
            type="button"
            className={`compact ${scaleMode === 'linear' ? 'active' : ''}`}
            aria-pressed={scaleMode === 'linear'}
            title={
              scaleToggleHint
                ? `线性对齐：全图按 1:1 真实物理时长与语谱图严格垂直对齐 (${scaleToggleHint} 快速切换)`
                : '线性对齐：全图按 1:1 真实物理时长与语谱图严格垂直对齐'
            }
            onClick={() => setScaleMode('linear')}
          >
            <span>线性</span>
            {scaleToggleHint && <kbd className="scale-kbd">{scaleToggleHint}</kbd>}
          </button>
        </div>

        <div className="sep" />

        {!audioName ? (
          audioLoading ? (
            <button
              type="button"
              className="transport-audio-empty-btn is-loading"
              disabled
              aria-label="正在载入录音"
              title="正在下载并解析配套录音…"
            >
              <UiIcon name="waveform" size={13} />
              <span className="transport-audio-empty-text">正在载入录音…</span>
            </button>
          ) : (
            <button
              type="button"
              className="transport-audio-empty-btn"
              aria-label="未载入录音，点击载入配套录音"
              title={`未载入录音 — 点击载入配套录音 (${formatKeyCombo('Mod+Shift+O')})`}
              onClick={onOpenAudio}
            >
              <UiIcon name="waveform" size={13} />
              <span className="transport-audio-empty-text">未载入录音</span>
            </button>
          )
        ) : (
          <>
            <div className="audio-file-group">
              <button
                type="button"
                className="audio-tag audio-tag-btn"
                title={`${audioName} (${safeAudioDuration.toFixed(2)}s) — 点击在右侧边栏打开音频与语谱图设置`}
                onClick={() => {
                  setSidebarTab('settings');
                  setSidebarOpen(true);
                }}
              >
                <span className="audio-tag-text">
                  {audioName} ({safeAudioDuration.toFixed(2)}s)
                </span>
              </button>
              <button
                type="button"
                className="icon-btn compact danger audio-remove-btn"
                title="移除录音"
                aria-label="移除录音"
                onClick={onClearAudio}
              >
                <UiIcon name="removeAudio" size={14} />
              </button>
            </div>
            <div className="sep" />
            <div className="vol-control">
              <button
                type="button"
                className="tgi-trigger"
                aria-label={isMuted ? '取消静音' : '静音'}
                aria-pressed={isMuted}
                title={isMuted ? '取消静音' : `静音 (当前 ${volPercent}%)`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleToggleMute}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  margin: 0,
                  height: 'auto',
                  minWidth: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  cursor: 'pointer',
                  opacity: isMuted ? 0.42 : 1,
                  transform: 'none'
                }}
              >
                <TGridIcon name="transport-volume" size={14} />
              </button>
              <div
                ref={volTrackRef}
                className="vol-track"
                role="slider"
                tabIndex={0}
                aria-label="音量"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={volPercent}
                aria-valuetext={isMuted ? '已静音 (0%)' : `${volPercent}%`}
                title={`音量 ${volPercent}%`}
                onPointerDown={handleVolPointer}
                onKeyDown={handleVolKeyDown}
              >
                <div className="vol-rail">
                  <div className="vol-fill" style={{ width: `${volPercent}%` }} />
                </div>
                <div className="vol-thumb" style={{ left: `${volPercent}%` }} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
