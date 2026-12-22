import React, { useEffect, useRef, useState } from 'react';
import type { ViewMode } from '../types';
import { baseName, fmtTime } from '../utils';
import { BatchSplitButton } from './BatchSplitButton';

interface TopBarProps {
  activeView: ViewMode;
  onChangeView: (view: ViewMode) => void;
  videoPath: string;
  duration: number;
  wsConnected: boolean;
  onImportVideo: () => void;
  onCloseVideo: () => void;
  onResetEdits: () => void;
  onSaveProject: () => void;
  onExportSubs: (format: 'srt' | 'vtt' | 'ass', lang: 'translation' | 'original', scope?: 'current' | 'all') => void;
  onOpenExport: (scope?: 'current' | 'all') => void;
  onOpenSettings: () => void;
  onOpenLogs: () => void;
  hasSegments: boolean;
  batchActive?: boolean;
  batchCount?: number;
  batchIndex?: number;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  onChangeView,
  videoPath,
  duration,
  wsConnected,
  onImportVideo,
  onCloseVideo,
  onResetEdits,
  onSaveProject,
  onExportSubs,
  onOpenExport,
  onOpenSettings,
  onOpenLogs,
  hasSegments,
  batchActive = false,
  batchCount = 0,
  batchIndex = -1,
}) => {
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [subScope, setSubScope] = useState<'current' | 'all'>('current');
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!batchActive) setSubScope('current');
  }, [batchActive]);

  useEffect(() => {
    if (!subMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setSubMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [subMenuOpen]);

  return (
    <header className="topbar pywebview-drag-region" id="app-topbar">
      <div className="topbar-logo pywebview-no-drag">
        <img src="./logo.png" alt="PaselSub" className="logo-img" id="logo-icon-element" />
      </div>
      <span className="topbar-wordmark pywebview-no-drag">
        PASEL<span>SUB</span>
      </span>
      <div className="topbar-divider" />

      <nav className="sidebar-menu topbar-nav pywebview-no-drag" id="app-sidebar" aria-label="Điều hướng chính">
        <button
          type="button"
          className={`sidebar-tab${activeView === 'transcript' ? ' active' : ''}`}
          onClick={() => onChangeView('transcript')}
          title="Tạo Phụ Đề & Thuyết Minh"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M7 11h4M7 15h7M15 11h2" strokeLinecap="round" />
          </svg>
          <span>Phụ đề</span>
        </button>

        <button
          type="button"
          className={`sidebar-tab${activeView === 'generate' ? ' active' : ''}`}
          onClick={() => onChangeView('generate')}
          title="Tạo Giọng Nói"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M6 11a6 6 0 0012 0M12 17v4" />
          </svg>
          <span>Giọng nói</span>
        </button>

        <button
          type="button"
          className={`sidebar-tab${activeView === 'voices' ? ' active' : ''}`}
          onClick={() => onChangeView('voices')}
          title="Kho Mẫu Giọng"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M9 18V6l10-2v12" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="6.5" cy="18" r="2.5" />
            <circle cx="16.5" cy="16" r="2.5" />
          </svg>
          <span>Kho giọng</span>
        </button>
      </nav>

      <div className="topbar-spacer" />

      {/* Centered import video + duration pill (exact reference markup & positioning) */}
      <div id="import-btn-container" className="topbar-import pywebview-no-drag">
        <button id="import-btn" type="button" onClick={onImportVideo} title={videoPath || 'Chọn video để bắt đầu'}>
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--acc)" strokeWidth="1.7">
            <rect x="3" y="6" width="14" height="12" rx="2" />
            <path d="M17 10l4-2v8l-4-2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span id="project-filename">{videoPath ? baseName(videoPath) : 'Nhập video'}</span>
        </button>
        <span id="project-duration-header">{fmtTime(duration)}</span>
        {batchActive && batchIndex >= 0 && batchCount > 0 && (
          <span id="batch-header-chip" title={`Video ${batchIndex + 1} trên ${batchCount} trong batch`}>
            <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
              stacks
            </span>
            <span id="batch-header-chip-label">
              {batchIndex + 1}/{batchCount}
            </span>
          </span>
        )}
        {videoPath && (
          <button
            id="close-video-btn"
            type="button"
            onClick={onCloseVideo}
            title="Đóng video hiện tại"
            aria-label="Đóng video hiện tại"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        )}
      </div>

      <div className="topbar-spacer" />

      {/* Right actions matching reference order */}
      <div className="pywebview-no-drag flex items-center gap-1">
        <span
          title={wsConnected ? 'WebSocket đã kết nối' : 'Đang kết nối lại backend...'}
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: wsConnected ? 'var(--green)' : 'var(--faint)',
            marginRight: 4,
            flexShrink: 0,
          }}
        />

        <button
          id="reset-video-btn"
          type="button"
          className="topbar-iconbtn"
          disabled={!videoPath}
          onClick={onResetEdits}
          title="Đặt lại toàn bộ chỉnh sửa"
          aria-label="Đặt lại toàn bộ chỉnh sửa của video"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 4v6h6" />
            <path d="M5.6 15a7.5 7.5 0 1 0 .7-7.8L4 10" />
          </svg>
        </button>

        <button
          type="button"
          className="topbar-iconbtn"
          disabled={!videoPath}
          onClick={onSaveProject}
          title="Lưu dự án"
          aria-label="Lưu dự án"
        >
          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>save</span>
        </button>

        <button
          type="button"
          className="topbar-iconbtn"
          onClick={onOpenLogs}
          title="Nhật ký tiến trình"
          aria-label="Nhật ký tiến trình"
        >
          <span className="material-symbols-rounded" style={{ fontSize: 18 }}>terminal</span>
        </button>

        <button
          id="topbar-settings-btn"
          type="button"
          className="topbar-iconbtn"
          onClick={onOpenSettings}
          title="Cài đặt"
          aria-label="Mở cài đặt ứng dụng"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>

        {/* Export subtitles menu (exact reference markup) */}
        <div className="relative" id="export-subs-wrap" ref={menuWrapRef}>
          <button
            id="export-subs-btn"
            type="button"
            className="topbar-iconbtn"
            disabled={!hasSegments && !(batchActive && batchCount > 0)}
            onClick={() => setSubMenuOpen((v) => !v)}
            title="Xuất phụ đề"
            aria-label="Xuất phụ đề"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <rect x="2" y="6" width="20" height="12" rx="2" />
              <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M8 14h8" />
            </svg>
          </button>
          {subMenuOpen && (hasSegments || (batchActive && batchCount > 0)) && (
            <div
              id="export-subs-menu"
              style={{
                position: 'absolute',
                right: 0,
                marginTop: 6,
                width: 184,
                background: 'var(--panel)',
                border: '1px solid var(--border-2)',
                borderRadius: 8,
                boxShadow: 'var(--shadow-2)',
                zIndex: 60,
                overflow: 'hidden',
              }}
            >
              {batchActive && batchCount > 0 && (
                <div id="export-subs-scope">
                  <button
                    type="button"
                    className={subScope === 'current' ? 'active' : undefined}
                    onClick={() => setSubScope('current')}
                  >
                    Hiện tại
                  </button>
                  <button
                    type="button"
                    className={subScope === 'all' ? 'active' : undefined}
                    onClick={() => setSubScope('all')}
                  >
                    Tất cả (<span id="export-subs-scope-n">{batchCount}</span>)
                  </button>
                </div>
              )}
              {(
                [
                  { fmt: 'srt', lang: 'translation', label: 'SRT — bản dịch' },
                  { fmt: 'srt', lang: 'original', label: 'SRT — bản gốc' },
                  { fmt: 'vtt', lang: 'translation', label: 'VTT — bản dịch' },
                  { fmt: 'vtt', lang: 'original', label: 'VTT — bản gốc' },
                  { fmt: 'ass', lang: 'translation', label: 'ASS (giữ style) — dịch' },
                  { fmt: 'ass', lang: 'original', label: 'ASS (giữ style) — gốc' },
                ] as const
              ).map((opt) => (
                <button
                  key={`${opt.fmt}:${opt.lang}`}
                  type="button"
                  onClick={() => {
                    setSubMenuOpen(false);
                    onExportSubs(opt.fmt, opt.lang, subScope);
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '8px 12px',
                    fontSize: 12,
                    color: 'var(--ink-2)',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'block',
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = 'var(--elev)';
                    e.currentTarget.style.color = 'var(--ink)';
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'transparent';
                    e.currentTarget.style.color = 'var(--ink-2)';
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <BatchSplitButton
          batchActive={batchActive}
          batchCount={batchCount}
          actionLabel="Xuất video"
          currentVideoPath={videoPath}
          grad
          disabled={!videoPath && !(batchActive && batchCount > 0)}
          style={{ flex: '0 0 auto' }}
          onRunAll={() => onOpenExport('all')}
          onRunCurrent={() => onOpenExport('current')}
        >
          <button
            id="export-btn"
            type="button"
            className="topbar-export"
            onClick={() => onOpenExport('current')}
            disabled={!videoPath}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3v12M8 7l4-4 4 4M5 13v6a2 2 0 002 2h10a2 2 0 002-2v-6" />
            </svg>
            Xuất video
          </button>
        </BatchSplitButton>
      </div>
    </header>
  );
};
