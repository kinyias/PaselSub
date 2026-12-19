import React, { useEffect, useState } from 'react';
import { api, batchThumbUrl } from '../api';
import type {
  BatchMode,
  BatchQueueItem,
  BatchQueueState,
  BatchVideoEntry,
  BatchVideoStatus,
} from '../types';
import { baseName, dirName, fmtTime } from '../utils';

interface BatchRailProps {
  videos: BatchVideoEntry[];
  mode: BatchMode;
  samplePath: string | null;
  activeVideoPath: string;
  switchingPath: string | null;
  statuses: Record<string, BatchVideoStatus>;
  queue: BatchQueueState | null;
  onSelectVideo: (path: string) => void;
  onAddVideos: () => void;
  onRemoveVideo: (path: string) => void;
  onSetSample: (path: string) => void;
  onRelinkVideo: (path: string) => void;
}

const normKey = (p: string) => (p || '').replace(/\\/g, '/').toLowerCase();

function queueItemDisplay(item: BatchQueueItem): { text: string; pct: number | null } {
  switch (item.status) {
    case 'running':
      return {
        text: item.label || (item.pctKnown ? `${Math.round(item.pct)}%` : 'Đang chạy…'),
        pct: item.pctKnown ? Math.max(0, Math.min(100, item.pct)) : null,
      };
    case 'done':
      return { text: 'Xong', pct: 100 };
    case 'error':
      return { text: 'Lỗi', pct: null };
    case 'skipped':
      return { text: 'Bỏ qua', pct: null };
    case 'cancelled':
      return { text: 'Đã hủy', pct: null };
    default:
      return { text: 'Chờ', pct: null };
  }
}

export const BatchRail: React.FC<BatchRailProps> = ({
  videos,
  mode,
  samplePath,
  activeVideoPath,
  switchingPath,
  statuses,
  queue,
  onSelectVideo,
  onAddVideos,
  onRemoveVideo,
  onSetSample,
  onRelinkVideo,
}) => {
  const [loadedThumbs, setLoadedThumbs] = useState<Record<string, boolean>>({});
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path: string } | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const queueMap = new Map<string, BatchQueueItem>();
  if (queue && Array.isArray(queue.items)) {
    for (const it of queue.items) {
      queueMap.set(normKey(it.path), it);
    }
  }

  const activeKey = normKey(activeVideoPath);
  const sampleKey = normKey(samplePath || '');
  const switchKey = normKey(switchingPath || '');

  const ctxEntry = ctxMenu ? videos.find((v) => v.path === ctxMenu.path) : null;
  const ctxStatus = ctxEntry ? statuses[ctxEntry.path] : undefined;
  const ctxMissing = ctxStatus ? !ctxStatus.fileExists : false;
  const ctxIsSample = ctxEntry ? mode === 'sample' && normKey(ctxEntry.path) === sampleKey : false;

  return (
    <aside id="batch-rail" aria-label="Danh sách video batch">
      <div id="batch-rail-header">
        <span className="batch-rail-title">
          <span className="material-symbols-rounded">stacks</span>
          VIDEO (<span id="batch-rail-count">{videos.length}</span>)
        </span>
        <span className="batch-rail-header-right">
          <span
            id="batch-rail-mode-tag"
            style={{ color: mode === 'sample' ? '#d8a72f' : '#3ac1fc' }}
          >
            {mode === 'sample' ? 'MẪU' : 'ĐỘC LẬP'}
          </span>
          <button
            id="batch-rail-add-btn"
            type="button"
            title="Thêm video vào batch"
            onClick={onAddVideos}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
              add
            </span>
          </button>
        </span>
      </div>

      <div id="batch-rail-scroll">
        <div id="batch-rail-list">
          {videos.length === 0 ? (
            <button
              type="button"
              className="batch-rail-empty"
              onClick={onAddVideos}
            >
              Chưa có video.
              <br />
              Bấm + để thêm nhiều video.
            </button>
          ) : (
            videos.map((v, idx) => {
              const vKey = normKey(v.path);
              const isActive = vKey === activeKey;
              const isSwitching = vKey === switchKey;
              const st = statuses[v.path];
              const isMissing = st ? !st.fileExists : false;
              const isSample = mode === 'sample' && vKey === sampleKey;
              const dur = st?.durationSec ?? v.meta?.duration ?? null;
              const qItem = queueMap.get(vKey);
              const qDisp = qItem ? queueItemDisplay(qItem) : null;
              const hasWarn = Boolean(qItem?.warnings && qItem.warnings.length > 0);
              const thumbSrc = !isMissing && !failedThumbs[v.path] ? batchThumbUrl(v.path) : '';

              return (
                <div
                  key={v.path}
                  role="button"
                  tabIndex={0}
                  className={[
                    'batch-rail-item',
                    isActive ? 'active' : '',
                    isSwitching ? 'is-switching' : '',
                    isMissing ? 'missing' : '',
                    qItem ? `queue-${qItem.status}` : '',
                    hasWarn ? 'queue-warning' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-current={isActive ? 'true' : 'false'}
                  title={v.path}
                  onClick={() => {
                    if (isMissing) {
                      onRelinkVideo(v.path);
                      return;
                    }
                    onSelectVideo(v.path);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (isMissing) onRelinkVideo(v.path);
                      else onSelectVideo(v.path);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const x = Math.min(e.clientX, window.innerWidth - 210);
                    const y = Math.min(e.clientY, window.innerHeight - 190);
                    setCtxMenu({ x, y, path: v.path });
                  }}
                >
                  <span className="batch-rail-media">
                    {thumbSrc && (
                      <img
                        src={thumbSrc}
                        alt=""
                        draggable={false}
                        decoding="async"
                        className={`batch-rail-thumb${loadedThumbs[v.path] ? ' is-loaded' : ''}`}
                        onLoad={() =>
                          setLoadedThumbs((prev) => (prev[v.path] ? prev : { ...prev, [v.path]: true }))
                        }
                        onError={() =>
                          setFailedThumbs((prev) => (prev[v.path] ? prev : { ...prev, [v.path]: true }))
                        }
                      />
                    )}
                    <span className="batch-rail-idx">{String(idx + 1).padStart(2, '0')}</span>
                    {isMissing && (
                      <span
                        className="material-symbols-rounded batch-rail-warn"
                        title="File không tìm thấy — bấm để chọn lại"
                      >
                        warning
                      </span>
                    )}
                    {isSample && (
                      <span className="batch-badge-sample" title="Video mẫu">
                        Mẫu
                      </span>
                    )}
                  </span>

                  <span className="batch-rail-copy">
                    <span className="batch-rail-row1">
                      <span className="batch-rail-name">{baseName(v.path)}</span>
                      <button
                        type="button"
                        className="batch-rail-remove"
                        title="Xóa khỏi batch"
                        aria-label={`Xóa ${baseName(v.path)} khỏi batch`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveVideo(v.path);
                        }}
                      >
                        ×
                      </button>
                    </span>
                    <span className="batch-rail-row2">
                      {isSwitching ? (
                        <span className="batch-rail-state switching">Đang mở…</span>
                      ) : qDisp && qItem ? (
                        <span
                          className={`batch-rail-state ${qItem.status}`}
                          title={qItem.error || qDisp.text}
                        >
                          {qDisp.text}
                        </span>
                      ) : st && st.ttsCount > 0 ? (
                        <span className="batch-rail-state done" title={`${st.ttsCount}/${st.segmentsCount} câu có TTS`}>
                          TTS {st.ttsCount}
                        </span>
                      ) : st && st.translatedCount > 0 ? (
                        <span className="batch-rail-state pending" title={`${st.translatedCount}/${st.segmentsCount} câu đã dịch`}>
                          Dịch {st.translatedCount}
                        </span>
                      ) : st && st.segmentsCount > 0 ? (
                        <span className="batch-rail-state pending" title={`${st.segmentsCount} câu phụ đề`}>
                          {st.segmentsCount} câu
                        </span>
                      ) : isMissing ? (
                        <span className="batch-rail-state error">Thiếu file</span>
                      ) : (
                        <span className="batch-rail-state pending">Sẵn sàng</span>
                      )}
                      {dur != null && Number.isFinite(dur) && dur > 0 && (
                        <span className="batch-rail-dur">{fmtTime(dur)}</span>
                      )}
                    </span>
                  </span>

                  {qDisp && qDisp.pct != null && qItem?.status === 'running' && (
                    <span
                      className="batch-rail-progress"
                      style={{
                        display: 'block',
                        width: `calc(${qDisp.pct}% - 12px)`,
                      }}
                    />
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {ctxMenu && ctxEntry && (
        <div
          id="batch-rail-ctx"
          className="batch-rail-ctx"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {!ctxMissing && (
            <button
              type="button"
              className="brc-item"
              onClick={() => {
                setCtxMenu(null);
                onSelectVideo(ctxEntry.path);
              }}
            >
              <span className="material-symbols-rounded">play_arrow</span>
              Chuyển đến video
            </button>
          )}
          {ctxMissing && (
            <button
              type="button"
              className="brc-item"
              onClick={() => {
                setCtxMenu(null);
                onRelinkVideo(ctxEntry.path);
              }}
            >
              <span className="material-symbols-rounded">link</span>
              Chọn lại file…
            </button>
          )}
          {mode === 'sample' && !ctxIsSample && !ctxMissing && (
            <button
              type="button"
              className="brc-item"
              onClick={() => {
                setCtxMenu(null);
                onSetSample(ctxEntry.path);
              }}
            >
              <span className="material-symbols-rounded">star</span>
              Đặt làm video mẫu
            </button>
          )}
          {!ctxMissing && (
            <button
              type="button"
              className="brc-item"
              onClick={() => {
                setCtxMenu(null);
                api.revealInExplorer(dirName(ctxEntry.path) || ctxEntry.path).catch(() => {});
              }}
            >
              <span className="material-symbols-rounded">folder_open</span>
              Mở thư mục chứa file
            </button>
          )}
          <button
            type="button"
            className="brc-item danger"
            onClick={() => {
              setCtxMenu(null);
              onRemoveVideo(ctxEntry.path);
            }}
          >
            <span className="material-symbols-rounded">delete</span>
            Xóa khỏi batch
          </button>
        </div>
      )}
    </aside>
  );
};
