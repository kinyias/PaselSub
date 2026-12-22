import React, { useMemo, useState } from 'react';
import { message } from 'antd';
import {
  analyzeSegmentsQc,
  autoFixAllSegments,
  DEFAULT_QC_SETTINGS,
  fixSingleIssue,
  type QcIssue,
  type QcIssueType,
  type QcSettings,
} from '../subtitleQc';
import type { Segment } from '../types';
import { fmtTime } from '../utils';

interface SubtitleQcModalProps {
  open: boolean;
  segments: Segment[];
  videoDuration: number;
  onApplySegments: (next: Segment[]) => void;
  onJumpToSegment: (segId: string, time: number) => void;
  onClose: () => void;
}

const FILTER_LABELS: Array<{ key: 'all' | QcIssueType; label: string }> = [
  { key: 'all', label: 'Tất cả' },
  { key: 'overlap', label: 'Chồng lấn' },
  { key: 'invalid_time', label: 'Lỗi mốc' },
  { key: 'high_cps', label: 'Đọc nhanh' },
  { key: 'too_short', label: 'Quá ngắn' },
  { key: 'too_long', label: 'Quá dài' },
  { key: 'long_text', label: 'Chữ dài' },
  { key: 'tts_overflow', label: 'Tràn TTS' },
  { key: 'untranslated', label: 'Chưa dịch' },
];

export const SubtitleQcModal: React.FC<SubtitleQcModalProps> = ({
  open,
  segments,
  videoDuration,
  onApplySegments,
  onJumpToSegment,
  onClose,
}) => {
  const [cfg, setCfg] = useState<QcSettings>(DEFAULT_QC_SETTINGS);
  const [filterType, setFilterType] = useState<'all' | QcIssueType>('all');

  const report = useMemo(() => analyzeSegmentsQc(segments, cfg), [segments, cfg]);
  const filteredIssues = useMemo(
    () => (filterType === 'all' ? report.issues : report.issues.filter((i) => i.type === filterType)),
    [report.issues, filterType],
  );

  if (!open) return null;

  const handleFixOne = (issue: QcIssue) => {
    const next = fixSingleIssue(segments, issue, videoDuration, cfg);
    onApplySegments(next);
    message.success('Đã sửa lỗi phụ đề.');
  };

  const handleFixAll = () => {
    const res = autoFixAllSegments(segments, videoDuration, cfg);
    onApplySegments(res.segments);
    if (res.fixedCount > 0) {
      message.success(`Đã tự động sửa ${res.fixedCount} vấn đề.`);
    } else {
      message.info('Không còn lỗi tự động sửa được.');
    }
  };

  return (
    <div
      id="subtitle-qc-modal"
      className="fixed inset-0 bg-black/65 backdrop-blur-sm z-[97] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="app-settings-card"
        style={{ width: 'min(760px, 95vw)', maxHeight: '86vh', display: 'flex', flexDirection: 'column' }}
      >
        <header className="export-header">
          <div>
            <h2>Kiểm tra chất lượng phụ đề (QC)</h2>
            <p>
              {report.issues.length === 0
                ? 'Không phát hiện vấn đề nào — phụ đề sạch sẽ.'
                : `${report.errorCount} lỗi nghiêm trọng · ${report.warningCount} cảnh báo trên ${segments.length} câu.`}
            </p>
          </div>
          <button type="button" className="export-close" onClick={onClose}>
            ×
          </button>
        </header>

        <div style={{ padding: '10px 16px', display: 'flex', flexDirection: 'column', gap: 10, borderBottom: '1px solid var(--border-2)' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
            <label className="prop-field" style={{ gap: 2 }}>
              <span className="prop-label" style={{ fontSize: 9.5 }}>CPS tối đa</span>
              <input
                type="number"
                min={10}
                max={45}
                className="studio-input"
                style={{ height: 28, fontSize: 11.5, fontFamily: 'var(--mono)' }}
                value={cfg.maxCps}
                onChange={(e) => setCfg((p) => ({ ...p, maxCps: Math.max(10, Number(e.target.value) || 22) }))}
              />
            </label>
            <label className="prop-field" style={{ gap: 2 }}>
              <span className="prop-label" style={{ fontSize: 9.5 }}>Min (giây)</span>
              <input
                type="number"
                min={0.2}
                max={3}
                step={0.1}
                className="studio-input"
                style={{ height: 28, fontSize: 11.5, fontFamily: 'var(--mono)' }}
                value={cfg.minDurationSec}
                onChange={(e) => setCfg((p) => ({ ...p, minDurationSec: Math.max(0.2, Number(e.target.value) || 0.5) }))}
              />
            </label>
            <label className="prop-field" style={{ gap: 2 }}>
              <span className="prop-label" style={{ fontSize: 9.5 }}>Max (giây)</span>
              <input
                type="number"
                min={2}
                max={20}
                step={0.5}
                className="studio-input"
                style={{ height: 28, fontSize: 11.5, fontFamily: 'var(--mono)' }}
                value={cfg.maxDurationSec}
                onChange={(e) => setCfg((p) => ({ ...p, maxDurationSec: Math.max(2, Number(e.target.value) || 8) }))}
              />
            </label>
            <label className="prop-field" style={{ gap: 2 }}>
              <span className="prop-label" style={{ fontSize: 9.5 }}>Ký tự / dòng</span>
              <input
                type="number"
                min={20}
                max={80}
                className="studio-input"
                style={{ height: 28, fontSize: 11.5, fontFamily: 'var(--mono)' }}
                value={cfg.maxCharsPerLine}
                onChange={(e) => setCfg((p) => ({ ...p, maxCharsPerLine: Math.max(20, Number(e.target.value) || 48) }))}
              />
            </label>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {FILTER_LABELS.map((f) => {
              const cnt = f.key === 'all' ? report.issues.length : report.byType[f.key];
              if (f.key !== 'all' && cnt === 0) return null;
              const active = filterType === f.key;
              return (
                <button
                  key={f.key}
                  type="button"
                  className={active ? 'btn--primary' : 'btn--secondary'}
                  style={{ height: 26, fontSize: 10.5, padding: '0 9px' }}
                  onClick={() => setFilterType(f.key)}
                >
                  {f.label} ({cnt})
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 6 }}>
          {filteredIssues.length === 0 ? (
            <div style={{ padding: 36, textAlign: 'center', color: 'var(--green)', fontSize: 13 }}>
              <span className="material-symbols-rounded" style={{ fontSize: 32, display: 'block', marginBottom: 6 }}>
                verified
              </span>
              Tất cả phụ đề đều đạt chuẩn!
            </div>
          ) : (
            filteredIssues.map((issue) => (
              <div
                key={issue.id}
                onClick={() => onJumpToSegment(issue.segmentId, issue.startTime)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: `1px solid ${issue.severity === 'error' ? 'rgba(229,72,77,0.38)' : 'rgba(200,155,70,0.32)'}`,
                  background: issue.severity === 'error' ? 'rgba(229,72,77,0.08)' : 'rgba(200,155,70,0.07)',
                  cursor: 'pointer',
                }}
              >
                <span
                  className="material-symbols-rounded"
                  style={{
                    fontSize: 18,
                    color: issue.severity === 'error' ? 'var(--danger)' : 'var(--accent)',
                    flexShrink: 0,
                  }}
                >
                  {issue.severity === 'error' ? 'error' : 'warning'}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>
                    #{String(issue.index + 1).padStart(2, '0')} · {fmtTime(issue.startTime, true)} — {issue.message}
                  </div>
                  <div style={{ fontSize: 10.5, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {issue.detail}
                  </div>
                </div>
                {issue.autoFixable && (
                  <button
                    type="button"
                    className="btn--secondary"
                    style={{ height: 26, fontSize: 11, padding: '0 10px', flexShrink: 0 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleFixOne(issue);
                    }}
                  >
                    Sửa
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        <footer className="export-footer">
          <button type="button" className="export-btn export-btn-secondary" onClick={onClose}>
            Đóng
          </button>
          <button
            type="button"
            className="export-btn export-btn-primary"
            disabled={!report.issues.some((i) => i.autoFixable)}
            onClick={handleFixAll}
          >
            Tự động sửa tất cả (Auto-Fix)
          </button>
        </footer>
      </div>
    </div>
  );
};
