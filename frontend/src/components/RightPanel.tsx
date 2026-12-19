import React, { useEffect, useMemo, useRef, useState } from 'react';
import { message } from 'antd';
import { streamFileUrl } from '../api';
import type { Segment } from '../types';
import { fmtTime } from '../utils';

interface RightPanelProps {
  segments: Segment[];
  selectedId: string | null;
  currentTime: number;
  onSelect: (id: string) => void;
  onSeek: (time: number) => void;
  onUpdateSegment: (id: string, patch: Partial<Segment>) => void;
  onBulkUpdateSegments: (updater: (prev: Segment[]) => Segment[]) => void;
  onDeleteSegment: (id: string) => void;
  onAddSegment: () => void;
  onGenerateSingleTts: (seg: Segment) => void;
  onCondenseLines: () => void;
  busySegId: string | null;
  onTranslateMissing?: () => void;
  onGenerateMissingTts?: () => void;
  onImportSubtitlesFile?: (file: File) => void;
  onOpenShortcuts?: () => void;
}

type FilterKey = 'all' | 'untranslated' | 'attention' | 'missing-audio';

const FONT_OPTIONS = [
  'Manrope',
  'Arial',
  'Be Vietnam Pro',
  'Inter',
  'Roboto',
  'Montserrat',
  'Noto Serif',
  'Segoe UI',
  'Tahoma',
  'Verdana',
];

export const RightPanel: React.FC<RightPanelProps> = ({
  segments,
  selectedId,
  currentTime,
  onSelect,
  onSeek,
  onUpdateSegment,
  onBulkUpdateSegments,
  onDeleteSegment,
  onAddSegment,
  onGenerateSingleTts,
  onCondenseLines,
  busySegId,
  onTranslateMissing,
  onGenerateMissingTts,
  onImportSubtitlesFile,
  onOpenShortcuts,
}) => {
  const [tab, setTab] = useState<'subs' | 'props'>('subs');
  const [propSubTab, setPropSubTab] = useState<'style' | 'transform'>('style');
  const [applyAllStyle, setApplyAllStyle] = useState(true);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [showReplace, setShowReplace] = useState(false);
  const [replaceText, setReplaceText] = useState('');
  const [replaceScope, setReplaceScope] = useState<'translation' | 'original' | 'both'>('translation');
  const [followPlayback, setFollowPlayback] = useState(true);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const subFileInputRef = useRef<HTMLInputElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const activePlaybackId = useMemo(() => {
    const hit = segments.find((s) => currentTime >= s.startTime && currentTime <= s.endTime);
    return hit?.id || null;
  }, [segments, currentTime]);

  useEffect(() => {
    if (!followPlayback || tab !== 'subs' || !activePlaybackId) return;
    itemRefs.current[activePlaybackId]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [followPlayback, tab, activePlaybackId]);

  const counts = useMemo(() => {
    let tts = 0;
    let translated = 0;
    let original = 0;
    let missingAudio = 0;
    let untranslated = 0;
    segments.forEach((s) => {
      const hasTts = Boolean(s.audioPath);
      const hasTrans = Boolean((s.translation || '').trim() && s.translation !== s.text);
      if (hasTts) tts++;
      else if (hasTrans) translated++;
      else original++;
      if (!hasTts) missingAudio++;
      if (!hasTrans) untranslated++;
    });
    return { tts, translated, original, missingAudio, untranslated };
  }, [segments]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return segments.filter((s) => {
      const hasTrans = Boolean((s.translation || '').trim());
      if (filter === 'untranslated' && hasTrans) return false;
      if (filter === 'missing-audio' && s.audioPath) return false;
      if (filter === 'attention') {
        const dur = Math.max(0.1, s.endTime - s.startTime);
        const overflow = Boolean(s.audioDuration && s.audioDuration > dur * 1.15);
        if (!overflow && s.status !== 'infeasible') return false;
      }
      if (!q) return true;
      return (
        (s.text || '').toLowerCase().includes(q) ||
        (s.translation || '').toLowerCase().includes(q) ||
        (s.dubbingText || '').toLowerCase().includes(q)
      );
    });
  }, [segments, query, filter]);

  const selectedSeg = useMemo(
    () => segments.find((s) => s.id === selectedId) || null,
    [segments, selectedId],
  );

  const updateStyle = (patch: Partial<Segment>) => {
    if (!selectedSeg) return;
    if (applyAllStyle) {
      onBulkUpdateSegments((prev) => prev.map((s) => ({ ...s, ...patch })));
    } else {
      onUpdateSegment(selectedSeg.id, patch);
    }
  };

  const handleCleanTranslation = () => {
    onBulkUpdateSegments((prev) =>
      prev.map((s) => {
        const raw = (s.translation || '').trim();
        if (!raw) return s;
        const cleaned = raw
          .replace(/[.!?;:…""''«»()[\]{}]+/g, ' ')
          .replace(/\s+/g, ' ')
          .replace(/\s+,/g, ',')
          .trim();
        return { ...s, translation: cleaned, subtitleText: cleaned, dubbingText: cleaned };
      }),
    );
    message.success('Đã làm sạch dấu câu bản dịch.');
  };

  const handleReplace = (all: boolean) => {
    const q = query.trim();
    if (!q) {
      message.warning('Nhập từ khóa cần tìm trước.');
      return;
    }
    let replaced = 0;
    const escape = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escape, all ? 'gi' : 'i');
    onBulkUpdateSegments((prev) =>
      prev.map((seg) => {
        if (!all && replaced > 0) return seg;
        const next = { ...seg };
        let hit = false;
        if ((replaceScope === 'translation' || replaceScope === 'both') && re.test(seg.translation || '')) {
          next.translation = (seg.translation || '').replace(re, replaceText);
          next.subtitleText = next.translation;
          next.dubbingText = next.translation;
          hit = true;
        }
        if ((replaceScope === 'original' || replaceScope === 'both') && re.test(seg.text || '')) {
          next.text = (seg.text || '').replace(re, replaceText);
          hit = true;
        }
        if (hit) replaced++;
        return hit ? next : seg;
      }),
    );
    message.success(`Đã thay thế ${replaced} câu.`);
  };

  const playSegmentAudio = (audioPath?: string | null) => {
    if (!audioPath) return;
    if (audioRef.current) {
      audioRef.current.pause();
    }
    const a = new Audio(streamFileUrl(audioPath));
    audioRef.current = a;
    a.play().catch(() => {});
  };

  return (
    <aside className="right-panel">
      {/* Right-panel tabs (1:1 with reference #right-tab-subs-btn / #right-tab-props-btn) */}
      <div className="right-panel-tabs">
        <button
          id="right-tab-subs-btn"
          type="button"
          className={tab === 'subs' ? 'active' : ''}
          onClick={() => setTab('subs')}
          title="Danh sách phụ đề"
        >
          <span className="material-symbols-rounded">subtitles</span>
          Phụ đề
        </button>
        <button
          id="right-tab-props-btn"
          type="button"
          className={tab === 'props' ? 'active' : ''}
          onClick={() => setTab('props')}
          title="Thuộc tính phần tử đang chọn"
        >
          <span className="material-symbols-rounded">tune</span>
          Thuộc tính
        </button>
      </div>

      {tab === 'subs' ? (
        <div id="right-tab-subs" className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Toolbar */}
          <div className="subtitle-panel-toolbar">
            <div className="flex items-center justify-between">
              <span
                className="flex items-center gap-1.5"
                style={{
                  fontFamily: 'var(--disp)',
                  fontSize: 9.8,
                  fontWeight: 700,
                  letterSpacing: '0.5px',
                  textTransform: 'uppercase',
                  color: 'var(--acc)',
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: 'var(--acc)' }}>
                  subtitles
                </span>
                Danh sách phụ đề
              </span>
              <div className="flex items-center gap-2">
                <span
                  id="total-segments-badge-r"
                  style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--mut)' }}
                >
                  {segments.length} phân đoạn
                </span>
                <button
                  type="button"
                  onClick={onAddSegment}
                  title="Thêm phân đoạn mới"
                  className="subtitle-search-icon-btn"
                  style={{ width: 20, height: 20, border: '1px solid var(--border-2)' }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                    add
                  </span>
                </button>
              </div>
            </div>

            {/* Search Row */}
            <div className="subtitle-search-row">
              <span className="material-symbols-rounded" style={{ fontSize: 14, color: 'var(--faint)' }}>
                search
              </span>
              <input
                id="segment-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Tìm trong phụ đề..."
              />
              {query && (
                <button
                  type="button"
                  className="subtitle-search-icon-btn"
                  onClick={() => setQuery('')}
                  title="Xóa tìm kiếm"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                    close
                  </span>
                </button>
              )}
              <button
                type="button"
                className={`subtitle-search-icon-btn${showReplace ? ' active' : ''}`}
                onClick={() => setShowReplace((v) => !v)}
                title="Tìm & thay thế"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  find_replace
                </span>
              </button>
              <button
                type="button"
                className="subtitle-search-icon-btn"
                onClick={handleCleanTranslation}
                title="Xóa dấu câu thừa trong bản dịch"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  auto_fix_high
                </span>
              </button>
              <button
                type="button"
                className={`subtitle-search-icon-btn${followPlayback ? ' active' : ''}`}
                onClick={() => setFollowPlayback((v) => !v)}
                title="Tự cuộn theo phát"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  my_location
                </span>
              </button>
              <button
                type="button"
                className="subtitle-search-icon-btn"
                onClick={onCondenseLines}
                title="Rút gọn câu dài cho khớp lồng tiếng"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  compress
                </span>
              </button>
              {onOpenShortcuts && (
                <button
                  type="button"
                  className="subtitle-search-icon-btn"
                  onClick={onOpenShortcuts}
                  title="Phím tắt"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                    keyboard
                  </span>
                </button>
              )}
            </div>

            {/* Replace Panel */}
            {showReplace && (
              <div className="flex items-center gap-1">
                <input
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  placeholder="Thay bằng..."
                  className="studio-input"
                  style={{ flex: 1, height: 26, padding: '0 7px', fontSize: 11 }}
                />
                <select
                  value={replaceScope}
                  onChange={(e) => setReplaceScope(e.target.value as 'translation' | 'original' | 'both')}
                  className="studio-select"
                  style={{ width: 72, height: 26, padding: '0 20px 0 6px', fontSize: 10 }}
                >
                  <option value="translation">Dịch</option>
                  <option value="original">Gốc</option>
                  <option value="both">Cả 2</option>
                </select>
                <button
                  type="button"
                  onClick={() => handleReplace(false)}
                  className="subtitle-action-btn"
                  style={{ height: 26, padding: '0 6px' }}
                >
                  Thay
                </button>
                <button
                  type="button"
                  onClick={() => handleReplace(true)}
                  className="subtitle-action-btn"
                  style={{ height: 26, padding: '0 6px' }}
                >
                  Tất cả
                </button>
              </div>
            )}

            {/* 4-column status filter chips (1:1 match with #segment-status-chips) */}
            <div id="segment-status-chips">
              {(
                [
                  { k: 'all', label: 'Tất cả' },
                  { k: 'untranslated', label: 'Chưa dịch' },
                  { k: 'attention', label: 'Cần chú ý' },
                  { k: 'missing-audio', label: 'Thiếu audio' },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.k}
                  type="button"
                  className={`segment-filter-chip${filter === chip.k ? ' active' : ''}`}
                  onClick={() => setFilter(chip.k)}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {/* Colored status dots counter + actions */}
            <div className="flex flex-col gap-1.5">
              <div
                id="audio-status-counter"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  fontFamily: 'var(--mono)',
                  fontSize: 9.5,
                  color: 'var(--mut)',
                }}
              >
                <span className="seg-count-item" title="Đã có TTS">
                  <span className="seg-count-dot" style={{ background: 'var(--green)' }} />
                  {counts.tts}
                </span>
                <span className="seg-count-item" title="Đã dịch (chưa có TTS)">
                  <span className="seg-count-dot" style={{ background: '#e0b84f' }} />
                  {counts.translated}
                </span>
                <span className="seg-count-item" title="Phụ đề gốc (chưa dịch)">
                  <span className="seg-count-dot" style={{ background: 'var(--faint)' }} />
                  {counts.original}
                </span>
              </div>

              <div className="subtitle-audio-actions">
                <button
                  id="translate-missing-btn"
                  type="button"
                  className="subtitle-action-btn"
                  style={{ flex: 1 }}
                  disabled={!onTranslateMissing || counts.untranslated === 0}
                  onClick={onTranslateMissing}
                >
                  Dịch thiếu ({counts.untranslated})
                </button>
                <button
                  id="generate-missing-tts-btn"
                  type="button"
                  className="subtitle-action-btn"
                  style={{ flex: 1 }}
                  disabled={!onGenerateMissingTts || counts.missingAudio === 0}
                  onClick={onGenerateMissingTts}
                >
                  Tạo giọng thiếu ({counts.missingAudio})
                </button>
                <button
                  id="import-subtitles-btn"
                  type="button"
                  className="subtitle-action-btn subtitle-action-btn--accent"
                  style={{ flex: '0 0 auto' }}
                  onClick={() => subFileInputRef.current?.click()}
                >
                  Nhập file
                </button>
                <input
                  ref={subFileInputRef}
                  type="file"
                  accept=".srt,.vtt"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file && onImportSubtitlesFile) onImportSubtitlesFile(file);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>
          </div>

          {/* Scrollable Segment List */}
          <div id="segment-scroll-parent">
            {filtered.length === 0 ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  padding: 24,
                  color: 'var(--muted)',
                  gap: 8,
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 28, color: 'var(--faint)' }}>
                  subtitles_off
                </span>
                <div style={{ fontSize: 12 }}>
                  {segments.length === 0 ? 'Chưa có phân đoạn phụ đề nào.' : 'Không có câu khớp bộ lọc.'}
                </div>
              </div>
            ) : (
              filtered.map((seg) => {
                const origIdx = segments.findIndex((x) => x.id === seg.id);
                const isSelected = seg.id === selectedId;
                const isCurrent = seg.id === activePlaybackId;
                const hasTts = Boolean(seg.audioPath);
                const dur = Math.max(0.1, seg.endTime - seg.startTime);
                const overflow = Boolean(seg.audioDuration && seg.audioDuration > dur * 1.15);

                return (
                  <div
                    key={seg.id}
                    ref={(el) => {
                      itemRefs.current[seg.id] = el;
                    }}
                    className={`segment-card${isSelected ? ' is-selected' : ''}${isCurrent ? ' is-playing' : ''}`}
                    onClick={() => onSelect(seg.id)}
                    onDoubleClick={() => onSeek(seg.startTime)}
                  >
                    <div className="segment-card-header">
                      <span
                        className="time-label"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSeek(seg.startTime);
                        }}
                        title="Tua tới mốc thời gian này"
                        style={{
                          fontFamily: 'var(--mono)',
                          fontSize: 9,
                          color: isCurrent ? 'var(--acc)' : 'var(--mut)',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {fmtTime(seg.startTime, true)} → {fmtTime(seg.endTime, true)}
                      </span>

                      <span className="flex items-center gap-1 ml-auto">
                        {hasTts && (
                          <button
                            type="button"
                            className="seg-card-icon-btn"
                            title={`Nghe thử (${(seg.audioDuration || 0).toFixed(2)}s)`}
                            onClick={(e) => {
                              e.stopPropagation();
                              playSegmentAudio(seg.audioPath);
                            }}
                          >
                            <span
                              className="material-symbols-rounded"
                              style={{ fontSize: 13, color: overflow ? 'var(--danger)' : 'var(--green)' }}
                            >
                              play_arrow
                            </span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          title="Tạo giọng đọc (TTS) câu này"
                          disabled={busySegId === seg.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            onGenerateSingleTts(seg);
                          }}
                        >
                          <span
                            className="material-symbols-rounded"
                            style={{ fontSize: 13, color: busySegId === seg.id ? 'var(--acc)' : undefined }}
                          >
                            graphic_eq
                          </span>
                        </button>
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          title="Xóa câu này"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteSegment(seg.id);
                          }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 12 }}>
                            close
                          </span>
                        </button>
                        <span
                          style={{
                            fontFamily: 'var(--mono)',
                            fontSize: 8.5,
                            color: 'var(--faint)',
                            minWidth: 20,
                            textAlign: 'right',
                          }}
                        >
                          #{String(origIdx + 1).padStart(2, '0')}
                        </span>
                      </span>
                    </div>

                    <input
                      type="text"
                      value={seg.text || ''}
                      onChange={(e) => onUpdateSegment(seg.id, { text: e.target.value })}
                      onClick={(e) => e.stopPropagation()}
                      placeholder="Văn bản gốc..."
                      style={{
                        background: 'transparent',
                        border: 'none',
                        outline: 'none',
                        padding: 0,
                        fontSize: 9.5,
                        color: 'var(--mut)',
                        lineHeight: 1.25,
                        width: '100%',
                        fontFamily: 'var(--body)',
                      }}
                    />

                    <input
                      type="text"
                      value={seg.translation || ''}
                      onChange={(e) =>
                        onUpdateSegment(seg.id, {
                          translation: e.target.value,
                          subtitleText: e.target.value,
                          dubbingText: e.target.value,
                        })
                      }
                      onClick={(e) => e.stopPropagation()}
                      placeholder="Bản dịch / lời đọc..."
                      style={{
                        background: 'transparent',
                        border: 'none',
                        outline: 'none',
                        padding: 0,
                        fontSize: 11,
                        color: 'var(--ink)',
                        fontWeight: 500,
                        lineHeight: 1.35,
                        width: '100%',
                        fontFamily: 'var(--body)',
                      }}
                    />
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* ═══ Tab 2: Properties Inspector (1:1 with reference #right-tab-props) ═══ */
        <div id="right-tab-props" className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="props-subtab-bar">
            <div className="props-selection-header">
              <span className="props-section-title">Thuộc tính</span>
              <span id="prop-type-badge" className="prop-type-badge">
                {selectedSeg ? 'Phụ đề' : 'Trống'}
              </span>
            </div>
            <div className="props-mode-tabs">
              <button
                type="button"
                className={propSubTab === 'style' ? 'active' : ''}
                onClick={() => setPropSubTab('style')}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                  palette
                </span>
                Kiểu
              </button>
              <button
                type="button"
                className={propSubTab === 'transform' ? 'active' : ''}
                onClick={() => setPropSubTab('transform')}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                  schedule
                </span>
                Thời gian
              </button>
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12 }}>
            {!selectedSeg ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                  color: 'var(--muted)',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    width: 40,
                    height: 40,
                    borderRadius: '50%',
                    background: 'var(--elev)',
                    border: '1px solid var(--border-input)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--accent)',
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    tune
                  </span>
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-2)' }}>Chưa chọn phần tử</div>
                <div style={{ fontSize: 10.5, color: 'var(--faint)', maxWidth: 190 }}>
                  Chọn một câu phụ đề để chỉnh sửa kiểu chữ và thời gian
                </div>
              </div>
            ) : (
              <div className="prop-section">
                <div
                  className="ez-toggle-row"
                  style={{ paddingBottom: 10, borderBottom: '1px solid var(--border-2)' }}
                >
                  <span className="ez-toggle-title">Áp dụng cho tất cả phụ đề</span>
                  <label className="ez-switch">
                    <input
                      type="checkbox"
                      checked={applyAllStyle}
                      onChange={(e) => setApplyAllStyle(e.target.checked)}
                    />
                    <span className="ez-switch-track">
                      <span className="ez-switch-thumb" />
                    </span>
                  </label>
                </div>

                {propSubTab === 'style' ? (
                  <>
                    <div className="prop-field">
                      <label className="prop-label">Nội dung phụ đề</label>
                      <input
                        type="text"
                        className="studio-input"
                        value={selectedSeg.subtitleText || selectedSeg.translation || ''}
                        onChange={(e) =>
                          onUpdateSegment(selectedSeg.id, {
                            translation: e.target.value,
                            subtitleText: e.target.value,
                            dubbingText: e.target.value,
                          })
                        }
                      />
                    </div>

                    <div className="prop-field">
                      <label className="prop-label">Cỡ chữ (px)</label>
                      <div className="prop-fx-row">
                        <input
                          type="range"
                          min={14}
                          max={72}
                          step={1}
                          style={{ flex: 1 }}
                          value={selectedSeg.fontSize || 30}
                          onChange={(e) => updateStyle({ fontSize: Number(e.target.value) })}
                        />
                        <span className="prop-fx-val">{selectedSeg.fontSize || 30}</span>
                      </div>
                    </div>

                    <div className="prop-field">
                      <label className="prop-label">Phông chữ</label>
                      <select
                        className="studio-select"
                        value={selectedSeg.fontFamily || 'Manrope'}
                        onChange={(e) => updateStyle({ fontFamily: e.target.value })}
                      >
                        {FONT_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="prop-field">
                      <label className="prop-label">Màu chữ</label>
                      <div className="prop-color-row">
                        <input
                          type="color"
                          value={selectedSeg.fontColor || '#FFFFFF'}
                          onChange={(e) => updateStyle({ fontColor: e.target.value })}
                          style={{
                            width: 34,
                            height: 28,
                            border: '1px solid var(--border-input)',
                            borderRadius: 6,
                            background: '#1c1c1a',
                            cursor: 'pointer',
                          }}
                        />
                        <input
                          type="text"
                          className="studio-input"
                          style={{ flex: 1, fontFamily: 'var(--mono)' }}
                          value={selectedSeg.fontColor || '#FFFFFF'}
                          onChange={(e) => updateStyle({ fontColor: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="prop-field">
                      <label className="prop-label">Kiểu hiển thị</label>
                      <select
                        className="studio-select"
                        value={selectedSeg.captionStyle || 'box'}
                        onChange={(e) => updateStyle({ captionStyle: e.target.value as 'box' | 'outline' })}
                      >
                        <option value="box">Hộp nền mờ (Box)</option>
                        <option value="outline">Viền chữ (Outline)</option>
                      </select>
                    </div>

                    {(selectedSeg.captionStyle || 'box') === 'box' && (
                      <div className="prop-field">
                        <label className="prop-label">Độ mờ nền</label>
                        <div className="prop-fx-row">
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            style={{ flex: 1 }}
                            value={selectedSeg.bgOpacity ?? 0.68}
                            onChange={(e) => updateStyle({ bgOpacity: parseFloat(e.target.value) })}
                          />
                          <span className="prop-fx-val">
                            {Math.round((selectedSeg.bgOpacity ?? 0.68) * 100)}%
                          </span>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="prop-grid--2">
                      <div className="prop-field">
                        <label className="prop-label">Bắt đầu (s)</label>
                        <input
                          type="number"
                          step={0.05}
                          className="studio-input"
                          style={{ fontFamily: 'var(--mono)' }}
                          value={Number(selectedSeg.startTime.toFixed(2))}
                          onChange={(e) =>
                            onUpdateSegment(selectedSeg.id, {
                              startTime: Math.max(0, parseFloat(e.target.value) || 0),
                            })
                          }
                        />
                      </div>
                      <div className="prop-field">
                        <label className="prop-label">Kết thúc (s)</label>
                        <input
                          type="number"
                          step={0.05}
                          className="studio-input"
                          style={{ fontFamily: 'var(--mono)' }}
                          value={Number(selectedSeg.endTime.toFixed(2))}
                          onChange={(e) =>
                            onUpdateSegment(selectedSeg.id, {
                              endTime: Math.max(selectedSeg.startTime + 0.1, parseFloat(e.target.value) || 0.2),
                            })
                          }
                        />
                      </div>
                    </div>

                    <div className="prop-field">
                      <label className="prop-label">Văn bản đọc TTS (dubbingText)</label>
                      <textarea
                        rows={3}
                        className="studio-input"
                        style={{ resize: 'vertical' }}
                        value={selectedSeg.dubbingText || selectedSeg.translation || ''}
                        onChange={(e) => onUpdateSegment(selectedSeg.id, { dubbingText: e.target.value })}
                      />
                    </div>

                    {selectedSeg.audioPath && (
                      <button
                        type="button"
                        className="btn--secondary w-full"
                        onClick={() => playSegmentAudio(selectedSeg.audioPath)}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 15, color: 'var(--green)' }}>
                          volume_up
                        </span>
                        Nghe audio ({(selectedSeg.audioDuration || 0).toFixed(2)}s)
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn--primary w-full"
                      style={{ height: 34 }}
                      disabled={busySegId === selectedSeg.id}
                      onClick={() => onGenerateSingleTts(selectedSeg)}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                        graphic_eq
                      </span>
                      {busySegId === selectedSeg.id ? 'Đang tạo giọng...' : 'Tạo lại giọng đọc'}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
