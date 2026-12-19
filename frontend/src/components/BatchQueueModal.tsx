import React from 'react';
import { api } from '../api';
import type { BatchOp, BatchQueueItemStatus, BatchQueueState } from '../types';
import { dirName } from '../utils';

interface BatchQueueModalProps {
  open: boolean;
  queue: BatchQueueState | null;
  onCloseModal: () => void;
  onOpenModal: () => void;
  onCancelQueue: () => void;
  onResumeQueue: () => void;
  onRetryItem: (path: string) => void;
}

const OP_LABELS: Record<BatchOp, { verb: string; gerund: string }> = {
  process: { verb: 'Xử lý video', gerund: 'xử lý' },
  asr: { verb: 'Nhận dạng', gerund: 'nhận dạng' },
  translate: { verb: 'Dịch', gerund: 'dịch' },
  translateMissing: { verb: 'Dịch câu thiếu', gerund: 'dịch' },
  tts: { verb: 'Tạo giọng', gerund: 'tạo giọng' },
  ttsMissing: { verb: 'Tạo giọng thiếu', gerund: 'tạo giọng' },
  export: { verb: 'Xuất video', gerund: 'xuất' },
  subs: { verb: 'Xuất phụ đề', gerund: 'xuất phụ đề' },
};

const STATUS_META: Record<BatchQueueItemStatus, { icon: string; color: string; spin?: boolean }> = {
  pending: { icon: 'schedule', color: '#5a5850' },
  running: { icon: 'progress_activity', color: '#e2b451', spin: true },
  done: { icon: 'check_circle', color: '#3ecf8e' },
  error: { icon: 'error', color: '#e5484d' },
  skipped: { icon: 'block', color: '#5a5850' },
  cancelled: { icon: 'cancel', color: '#5a5850' },
};

const PAUSE_REASONS: Record<string, string> = {
  network: 'Nhiều video liên tiếp lỗi mạng / máy chủ',
  unknown: 'Nhiều video liên tiếp gặp lỗi',
};

export const BatchQueueModal: React.FC<BatchQueueModalProps> = ({
  open,
  queue,
  onCloseModal,
  onOpenModal,
  onCancelQueue,
  onResumeQueue,
  onRetryItem,
}) => {
  if (!queue) return null;

  const opMeta = OP_LABELS[queue.op] || { verb: queue.opLabel || queue.op, gerund: queue.op };
  const total = queue.items.length;
  const doneCount = queue.items.filter((i) => i.status === 'done').length;
  const errorCount = queue.items.filter((i) => i.status === 'error').length;
  const skippedCount = queue.items.filter((i) => i.status === 'skipped').length;
  const cancelledCount = queue.items.filter((i) => i.status === 'cancelled').length;
  const finishedCount = doneCount + errorCount + skippedCount + cancelledCount;

  const runningItem = queue.items.find((i) => i.status === 'running') || null;
  const runningIdx = runningItem ? queue.items.indexOf(runningItem) : -1;
  const runningFrac = runningItem ? Math.max(0, Math.min(1, (runningItem.pct || 0) / 100)) : 0;
  const overallPct = total > 0 ? Math.min(100, ((finishedCount + runningFrac) / total) * 100) : 0;

  const isRunning = queue.status === 'running';
  const isStopping = queue.status === 'stopping';
  const isPaused = queue.status === 'paused';
  const isActive = isRunning || isStopping || isPaused;

  const overallSummary = [
    `${doneCount}/${total} xong`,
    errorCount > 0 ? `${errorCount} lỗi` : '',
    skippedCount > 0 ? `${skippedCount} bỏ qua` : '',
    cancelledCount > 0 ? `${cancelledCount} đã hủy` : '',
    isRunning && runningItem ? `đang ${opMeta.gerund} ${runningIdx + 1}/${total}` : '',
    isPaused ? 'đang tạm dừng' : '',
    isStopping ? 'đang hủy…' : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      {open && (
        <div
          id="batch-queue-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) onCloseModal();
          }}
        >
          <div id="batch-queue-card">
            <div id="batch-queue-head">
              <div>
                <h2 id="batch-queue-title">
                  <span className="material-symbols-rounded" id="batch-queue-icon">
                    stacks
                  </span>
                  <span id="batch-queue-title-text">
                    {opMeta.verb} hàng loạt — {total} video
                  </span>
                </h2>
                <p id="batch-queue-subline">
                  {queue.mode === 'sample'
                    ? 'Dùng cấu hình video mẫu (bản chốt lúc bắt đầu).'
                    : 'Chạy từng video theo cấu hình riêng.'}
                </p>
              </div>
              <button
                id="batch-queue-close"
                type="button"
                title="Đóng"
                onClick={onCloseModal}
              >
                ×
              </button>
            </div>

            <div id="batch-queue-overall">
              <div className="bq-overall-row">
                <span>Tiến độ tổng</span>
                <span id="batch-queue-overall-label">{overallSummary}</span>
              </div>
              <div className="bq-overall-track">
                <div
                  id="batch-queue-overall-fill"
                  style={{ width: `${overallPct.toFixed(1)}%` }}
                />
              </div>
            </div>

            <div id="batch-queue-rows">
              {isPaused && (
                <div className="bq-paused-banner">
                  <span className="material-symbols-rounded" style={{ color: '#e5a53a' }}>
                    pause_circle
                  </span>
                  <span className="bq-paused-text">
                    {PAUSE_REASONS[queue.pausedClass || 'unknown'] || PAUSE_REASONS.unknown} — đã tạm dừng sau 3 lỗi liên tiếp.
                  </span>
                  <button
                    type="button"
                    className="bq-row-btn bq-resume"
                    onClick={onResumeQueue}
                  >
                    Tiếp tục
                  </button>
                  <button
                    type="button"
                    className="bq-row-btn bq-stop"
                    onClick={onCancelQueue}
                  >
                    Dừng
                  </button>
                </div>
              )}

              {queue.items.map((item) => {
                const st = STATUS_META[item.status] || STATUS_META.pending;
                const barBg = item.status === 'done' ? '#3ecf8e' : 'var(--grad)';
                const barPct =
                  item.status === 'done'
                    ? 100
                    : item.status === 'running' && item.pctKnown
                      ? Math.max(0, Math.min(100, item.pct))
                      : 0;
                const isIndet = item.status === 'running' && !item.pctKnown;
                const canRetry =
                  !isRunning &&
                  !isStopping &&
                  (item.status === 'error' || item.status === 'cancelled');
                const canOpenFolder =
                  (queue.op === 'export' || queue.op === 'subs') &&
                  item.status === 'done' &&
                  Boolean(item.outputPath);
                const note =
                  item.error ||
                  item.skipReason ||
                  (item.warnings && item.warnings.length > 0 ? item.warnings.join(' · ') : '') ||
                  '';

                const stateText =
                  item.status === 'running'
                    ? item.label || (item.pctKnown ? `${Math.round(item.pct)}%` : 'Đang chạy…')
                    : item.status === 'done'
                      ? 'Hoàn tất'
                      : item.status === 'error'
                        ? 'Thất bại'
                        : item.status === 'skipped'
                          ? 'Bỏ qua'
                          : item.status === 'cancelled'
                            ? 'Đã hủy'
                            : 'Đang chờ';

                return (
                  <div
                    key={item.path}
                    className={`bq-row${item.status === 'running' ? ' running' : ''}`}
                    data-path={item.path}
                  >
                    <span
                      className={`material-symbols-rounded bq-row-icon${st.spin ? ' spin' : ''}`}
                      style={{ color: st.color }}
                    >
                      {st.icon}
                    </span>
                    <span className="bq-row-name" title={item.path}>
                      {item.name}
                    </span>
                    <div className={`bq-row-bar${isIndet ? ' is-indeterminate' : ''}`}>
                      <div
                        style={{
                          width: isIndet ? undefined : `${barPct}%`,
                          background: barBg,
                        }}
                      />
                    </div>
                    <span className="bq-row-state" style={{ color: st.color }}>
                      {stateText}
                    </span>
                    {canRetry && (
                      <button
                        type="button"
                        className="bq-row-btn bq-retry"
                        onClick={() => onRetryItem(item.path)}
                      >
                        Thử lại
                      </button>
                    )}
                    {canOpenFolder && item.outputPath && (
                      <button
                        type="button"
                        className="bq-row-btn bq-folder"
                        onClick={() =>
                          api
                            .revealInExplorer(dirName(item.outputPath!) || item.outputPath!)
                            .catch(() => {})
                        }
                      >
                        Mở thư mục
                      </button>
                    )}
                    {note && (
                      <div className={`bq-row-note${item.status === 'error' ? ' is-error' : ''}`}>
                        {note}
                      </div>
                    )}
                    {item.steps && item.steps.length > 0 && (item.status === 'running' || item.status === 'error') && (
                      <div className="bq-row-steps">
                        <ul className="ez-update-steps">
                          {item.steps.map((step) => {
                            const sIcon =
                              step.status === 'done'
                                ? 'check_circle'
                                : step.status === 'active'
                                  ? 'progress_activity'
                                  : step.status === 'error'
                                    ? 'error'
                                    : 'radio_button_unchecked';
                            return (
                              <li
                                key={step.id}
                                className={
                                  step.status === 'active'
                                    ? 'is-active'
                                    : step.status === 'done'
                                      ? 'is-done'
                                      : step.status === 'error'
                                        ? 'is-error'
                                        : undefined
                                }
                              >
                                <span className="material-symbols-rounded ez-update-step-icon">{sIcon}</span>
                                <span className="ez-update-step-label">{step.label}</span>
                                {step.detail && (
                                  <span className="ez-update-step-detail">{step.detail}</span>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                        {item.detail && item.status === 'running' && (
                          <div className="bq-row-detail" title={item.detail}>
                            {item.detail}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div id="batch-queue-foot">
              <button
                id="batch-queue-bg-btn"
                type="button"
                onClick={onCloseModal}
              >
                {isActive ? 'Chạy nền' : 'Đóng'}
              </button>
              {isActive && (
                <button
                  id="batch-queue-cancel-btn"
                  type="button"
                  disabled={isStopping}
                  onClick={onCancelQueue}
                >
                  {isStopping ? 'Đang hủy…' : 'Hủy'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Non-modal bottom-right floating progress dock */}
      {isActive && (
        <div id="batch-chip-dock">
          <section
            id="batch-queue-chip"
            className={isPaused ? 'paused' : undefined}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            onClick={(e) => {
              if (!(e.target as HTMLElement).closest('button')) onOpenModal();
            }}
          >
            <span className="material-symbols-rounded batch-chip-spin" aria-hidden="true">
              {isPaused ? 'pause_circle' : 'progress_activity'}
            </span>
            <span className="batch-chip-copy">
              <span id="batch-chip-label">
                {isPaused
                  ? `Tạm dừng · ${opMeta.verb}`
                  : isStopping
                    ? `Đang hủy · ${opMeta.verb}`
                    : `${opMeta.verb} hàng loạt`}
              </span>
              <span id="batch-chip-meta">
                {runningItem
                  ? `Video ${runningIdx + 1}/${total} · ${runningItem.name} · ${
                      runningItem.label ||
                      (runningItem.pctKnown ? `${Math.round(runningItem.pct)}%` : 'Đang chuẩn bị')
                    }`
                  : `${finishedCount}/${total} video`}
              </span>
              <span className="batch-chip-track" aria-hidden="true">
                <span id="batch-chip-fill" style={{ width: `${overallPct.toFixed(1)}%` }} />
              </span>
            </span>
            <span className="batch-chip-actions">
              {isPaused && (
                <button
                  id="batch-chip-resume"
                  type="button"
                  onClick={onResumeQueue}
                >
                  Tiếp tục
                </button>
              )}
              <button
                id="batch-chip-cancel"
                type="button"
                disabled={isStopping}
                onClick={onCancelQueue}
              >
                {isStopping ? 'Đang hủy…' : 'Hủy'}
              </button>
            </span>
          </section>
        </div>
      )}
    </>
  );
};
