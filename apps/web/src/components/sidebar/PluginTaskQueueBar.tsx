import React, { useEffect, useMemo, useState } from 'react';
import { usePluginStore, type PluginJob } from '../../plugins';
import { ChevronIcon, CloseIcon } from '../Icons';

export interface PluginTaskQueueBarProps {
  onOpenPlugin: (pluginId: string) => void;
}

function formatElapsed(startedAt: number, finishedAt: number | undefined, now: number): string {
  const end = finishedAt ?? now;
  const sec = Math.max(0, Math.floor((end - startedAt) / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function getJobPercent(job: PluginJob): number | null {
  if (job.status === 'done') return 100;
  if (typeof job.ratio === 'number' && Number.isFinite(job.ratio)) {
    return Math.max(0, Math.min(100, Math.round(job.ratio * 100)));
  }
  return null;
}

export const PluginTaskQueueBar: React.FC<PluginTaskQueueBarProps> = ({ onOpenPlugin }) => {
  const jobs = usePluginStore((s) => s.jobs);
  const cancelJob = usePluginStore((s) => s.cancelJob);
  const dismissJob = usePluginStore((s) => s.dismissJob);
  const clearFinishedJobs = usePluginStore((s) => s.clearFinishedJobs);

  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const runningJobs = useMemo(() => jobs.filter((j) => j.status === 'running'), [jobs]);
  const hasRunning = runningJobs.length > 0;
  const hasFinished = jobs.length > runningJobs.length;

  useEffect(() => {
    if (!hasRunning) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRunning]);

  useEffect(() => {
    if (jobs.length === 0 && expanded) {
      setExpanded(false);
    }
  }, [jobs.length, expanded]);

  if (jobs.length === 0) return null;

  const primaryJob = runningJobs[0] ?? jobs[0];
  const primaryPct = getJobPercent(primaryJob);
  const dockToneClass = hasRunning
    ? ''
    : primaryJob.status === 'error'
      ? ' is-error'
      : primaryJob.status === 'cancelled'
        ? ' is-cancelled'
        : ' is-done';

  const baseSummary = primaryJob.title
    ? `${primaryJob.pluginName} · ${primaryJob.title} · ${primaryJob.stage}`
    : `${primaryJob.pluginName} · ${primaryJob.stage}`;
  const summaryTitle =
    hasRunning && runningJobs.length > 1
      ? `${baseSummary} (+${runningJobs.length - 1})`
      : baseSummary;

  return (
    <div
      className={`job-dock${dockToneClass}${expanded ? ' is-expanded' : ''}`}
      role="region"
      aria-label="插件后台任务队列"
    >
      {expanded && (
        <div className="job-dock-drawer">
          <div className="job-dock-drawer-head">
            <span>
              任务队列 ({hasRunning ? `${runningJobs.length} 运行中` : `${jobs.length} 项`})
            </span>
            <div className="job-dock-drawer-head-actions">
              {hasFinished && (
                <button
                  type="button"
                  className="job-dock-link-btn"
                  title="清除所有已结束的任务记录"
                  onClick={() => clearFinishedJobs()}
                >
                  清除已结束
                </button>
              )}
              <button
                type="button"
                className="job-dock-link-btn"
                title="收起任务队列抽屉"
                onClick={() => setExpanded(false)}
              >
                <span>收起</span>
                <ChevronIcon size={10} />
              </button>
            </div>
          </div>

          {jobs.map((job) => {
            const pct = getJobPercent(job);
            const cardTone =
              job.status === 'running'
                ? ''
                : job.status === 'error'
                  ? ' is-error'
                  : job.status === 'cancelled'
                    ? ' is-cancelled'
                    : ' is-done';
            const elapsed = formatElapsed(job.startedAt, job.finishedAt, now);

            return (
              <div key={job.id} className={`job-item-card${cardTone}`}>
                <div className="job-item-top">
                  <span className="job-item-title" title={`${job.title} · ${job.stage}`}>
                    {job.title} · {job.stage}
                  </span>
                  <span className="job-item-meta">
                    {pct !== null ? `${pct}% · ` : ''}
                    {elapsed}
                  </span>
                </div>

                {(job.error || job.detail) && (
                  <div className="job-item-detail" title={job.error || job.detail}>
                    {job.error || job.detail}
                  </div>
                )}

                {job.status === 'running' && (
                  <div className="job-item-track">
                    <div
                      className={`job-item-fill${pct === null ? ' is-indeterminate' : ''}`}
                      style={pct !== null ? { width: `${Math.max(4, pct)}%` } : undefined}
                    />
                  </div>
                )}

                <div className="job-item-actions">
                  <button
                    type="button"
                    className="job-item-btn"
                    onClick={() => {
                      setExpanded(false);
                      onOpenPlugin(job.pluginId);
                    }}
                  >
                    打开插件
                  </button>
                  {job.status === 'running' ? (
                    <button
                      type="button"
                      className="job-item-btn is-danger"
                      onClick={() => cancelJob(job.id)}
                    >
                      停止
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="job-item-btn"
                      onClick={() => dismissJob(job.id)}
                    >
                      清除
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div
        className="job-dock-bar"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        title="点击展开或收起插件后台任务队列"
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((prev) => !prev);
          }
        }}
      >
        <div className="job-dock-left">
          <span
            className={`job-square${
              primaryJob.status === 'done'
                ? ' is-done'
                : primaryJob.status === 'error'
                  ? ' is-error'
                  : primaryJob.status === 'cancelled'
                    ? ' is-cancelled'
                    : ''
            }`}
            aria-hidden="true"
          />
          <span className="job-dock-title" title={summaryTitle}>
            {summaryTitle}
          </span>
        </div>

        {primaryPct !== null && <span className="job-dock-pct">{primaryPct}%</span>}

        <button
          type="button"
          className={`hub-mini-btn job-dock-toggle-btn${expanded ? ' is-expanded' : ''}`}
          style={{ width: 20, height: 20 }}
          aria-label={expanded ? '收起任务队列' : '展开任务队列'}
          title={expanded ? '收起任务队列' : '展开任务队列'}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((prev) => !prev);
          }}
        >
          <ChevronIcon size={10} />
        </button>

        <button
          type="button"
          className="hub-mini-btn"
          style={{ width: 20, height: 20 }}
          aria-label={primaryJob.status === 'running' ? '取消当前任务' : '清除任务记录'}
          title={primaryJob.status === 'running' ? '取消当前任务' : '清除任务记录'}
          onClick={(e) => {
            e.stopPropagation();
            if (primaryJob.status === 'running') {
              cancelJob(primaryJob.id);
            } else if (!hasRunning) {
              clearFinishedJobs();
            } else {
              dismissJob(primaryJob.id);
            }
          }}
        >
          <CloseIcon size={10} />
        </button>

        {hasRunning && (
          <div
            className={`job-dock-progress-line${primaryPct === null ? ' is-indeterminate' : ''}`}
            style={primaryPct !== null ? { width: `${Math.max(4, primaryPct)}%` } : undefined}
          />
        )}
      </div>
    </div>
  );
};
