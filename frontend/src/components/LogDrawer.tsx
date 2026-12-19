import React from 'react';
import type { LogEntry } from '../types';

interface LogDrawerProps {
  open: boolean;
  onClose: () => void;
  logs: LogEntry[];
  onClear: () => void;
}

export const LogDrawer: React.FC<LogDrawerProps> = ({ open, onClose, logs, onClear }) => {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[92] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(760px, 94vw)',
          height: 'min(520px, 84vh)',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          border: '1px solid var(--border-2)',
          borderRadius: 16,
          overflow: 'hidden',
          boxShadow: 'var(--shadow-3)',
        }}
      >
        <header className="export-header">
          <div>
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--accent)' }}>
                terminal
              </span>
              Nhật ký tiến trình
            </h2>
            <p>{logs.length} dòng sự kiện thời gian thực từ backend</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-sec"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={onClear}
            >
              Xóa log
            </button>
            <button type="button" className="export-close" onClick={onClose}>
              ×
            </button>
          </div>
        </header>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '12px 14px',
            background: '#080808',
            fontFamily: 'var(--mono)',
            fontSize: 11.5,
            lineHeight: 1.65,
          }}
        >
          {logs.length === 0 ? (
            <div style={{ color: 'var(--faint)', textAlign: 'center', paddingTop: 40 }}>
              Chưa có sự kiện nào.
            </div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} style={{ display: 'flex', gap: 10 }}>
                <span style={{ color: 'var(--faint)', flexShrink: 0 }}>{entry.ts}</span>
                <span
                  style={{
                    color:
                      entry.level === 'error'
                        ? 'var(--danger)'
                        : entry.level === 'success'
                          ? 'var(--green)'
                          : 'var(--ink-2)',
                    wordBreak: 'break-word',
                  }}
                >
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
