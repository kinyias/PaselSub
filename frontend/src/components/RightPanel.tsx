import React, { useEffect, useMemo, useRef, useState } from 'react';
import { message } from 'antd';
import { api, streamFileUrl } from '../api';
import { ensureSubtitleFontLoaded, useSubtitleFonts } from '../subtitleFonts';
import type {
  AspectRatioOption,
  ColorPresetItem,
  DiarizationStatus,
  OverlayItem,
  Segment,
  SpeakerProfile,
  SubtitleStylePreset,
  SubtitleStyleSnapshot,
  VideoBackgroundConfig,
  VideoTransformConfig,
  VoiceItem,
} from '../types';
import type { OcrRoiPct, OcrToolController } from '../useOcrTool';
import { DEFAULT_VIDEO_BACKGROUND, DEFAULT_VIDEO_TRANSFORM, fmtTime } from '../utils';
import { FontPickerModal } from './FontPickerModal';
import { OcrResultPanel } from './OcrResultPanel';
import { OverlayInspector } from './OverlayInspector';
import { SpeakerCastPanel } from './SpeakerCastPanel';
import { SubtitleQcModal } from './SubtitleQcModal';
import { analyzeSegmentsQc } from '../subtitleQc';

interface RightPanelProps {
  segments: Segment[];
  selectedId: string | null;
  currentTime: number;
  speakers?: SpeakerProfile[];
  voices?: VoiceItem[];
  diarizationStatus?: DiarizationStatus | null;
  defaultMaleVoice?: string;
  defaultFemaleVoice?: string;
  defaultVoiceId?: string;
  busyAnalyzingSpeakers?: boolean;
  hasVideo?: boolean;
  onAnalyzeSpeakers?: (mode: 'gender' | 'diarize') => void;
  onOpenSettings?: () => void;
  onUpdateSpeaker?: (id: string, patch: Partial<SpeakerProfile>) => void;
  onMergeSpeakers?: (sourceId: string, targetId: string) => void;
  onDeleteSpeaker?: (id: string) => void;
  onAddSpeaker?: () => void;
  onPickSpeakerVoice?: (speaker: SpeakerProfile) => void;
  onPlaySpeakerSample?: (speaker: SpeakerProfile) => void;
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
  // Overlays
  overlays?: OverlayItem[];
  videoDuration?: number;
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string | null) => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayItem>) => void;
  onMoveOverlayLayer?: (id: string, direction: 'up' | 'down') => void;
  onDeleteOverlay?: (id: string) => void;
  onDuplicateOverlay?: (id: string) => void;
  onChangeOverlayImage?: (id: string) => void;
  // Docked OCR Result tab
  ocr?: OcrToolController;
  onInsertOcrOverlays?: (
    text: string,
    roi: OcrRoiPct | null,
    withBlur: boolean,
    timingRange?: { startTime: number; endTime: number } | null,
  ) => void;
  onScanFullFrameOcr?: () => void;
  // Video color presets & transform
  aspectRatio?: AspectRatioOption;
  colorPresets?: ColorPresetItem[];
  videoTransform?: VideoTransformConfig;
  videoBackground?: VideoBackgroundConfig;
  onChangeVideoTransform?: (patch: Partial<VideoTransformConfig>) => void;
  onChangeVideoBackground?: (patch: Partial<VideoBackgroundConfig>) => void;
  onResetVideoTransform?: () => void;
}

type FilterKey = 'all' | 'untranslated' | 'attention' | 'missing-audio';

export const RightPanel: React.FC<RightPanelProps> = ({
  segments,
  selectedId,
  currentTime,
  speakers = [],
  voices = [],
  diarizationStatus = null,
  defaultMaleVoice,
  defaultFemaleVoice,
  defaultVoiceId = '',
  busyAnalyzingSpeakers = false,
  hasVideo = false,
  onAnalyzeSpeakers,
  onOpenSettings,
  onUpdateSpeaker,
  onMergeSpeakers,
  onDeleteSpeaker,
  onAddSpeaker,
  onPickSpeakerVoice,
  onPlaySpeakerSample,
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
  overlays = [],
  videoDuration = 0,
  selectedOverlayId = null,
  onSelectOverlay,
  onUpdateOverlay,
  onMoveOverlayLayer,
  onDeleteOverlay,
  onDuplicateOverlay,
  onChangeOverlayImage,
  ocr,
  onInsertOcrOverlays,
  onScanFullFrameOcr,
  aspectRatio = 'original',
  colorPresets = [],
  videoTransform = DEFAULT_VIDEO_TRANSFORM,
  videoBackground = DEFAULT_VIDEO_BACKGROUND,
  onChangeVideoTransform,
  onChangeVideoBackground,
  onResetVideoTransform,
}) => {
  const subtitleFonts = useSubtitleFonts();
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fxOpen, setFxOpen] = useState({ blend: true, stroke: true, bg: true, shadow: false, karaoke: false });
  const [stylePresets, setStylePresets] = useState<SubtitleStylePreset[]>([]);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState('');
  const [showPresetForm, setShowPresetForm] = useState(false);
  const [qcOpen, setQcOpen] = useState(false);
  const [tab, setTab] = useState<'subs' | 'speakers' | 'props' | 'ocr'>('subs');
  const [speakerFilter, setSpeakerFilter] = useState<string>('all');
  const [propSubTab, setPropSubTab] = useState<'style' | 'transform' | 'video'>('style');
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

  useEffect(() => {
    if (selectedOverlayId) {
      setTab('props');
    }
  }, [selectedOverlayId]);

  useEffect(() => {
    api
      .getStylePresets()
      .then((res) => setStylePresets(res.presets || []))
      .catch(() => {});
  }, []);

  const captureCurrentStyle = (seg: Segment): SubtitleStyleSnapshot => ({
    fontFamily: seg.fontFamily,
    fontSize: seg.fontSize,
    fontColor: seg.fontColor,
    textOpacity: seg.textOpacity,
    wordsPerLine: seg.wordsPerLine,
    linesPerSegment: seg.linesPerSegment,
    captionStyle: seg.captionStyle,
    backgroundColor: seg.backgroundColor,
    bgOpacity: seg.bgOpacity,
    bgRadius: seg.bgRadius,
    bgEnabled: seg.bgEnabled,
    strokeEnabled: seg.strokeEnabled,
    strokeColor: seg.strokeColor,
    strokeWidth: seg.strokeWidth,
    shadowEnabled: seg.shadowEnabled,
    shadowColor: seg.shadowColor,
    shadowBlur: seg.shadowBlur,
    karaokeEnabled: seg.karaokeEnabled,
    karaokeMode: seg.karaokeMode,
    karaokeColor: seg.karaokeColor,
    karaokeScale: seg.karaokeScale,
  });

  const handleSavePreset = async (seg: Segment) => {
    const name = presetNameInput.trim();
    if (!name) {
      message.warning('Hãy nhập tên Style Preset.');
      return;
    }
    setSavingPreset(true);
    try {
      const res = await api.saveStylePreset({ name, style: captureCurrentStyle(seg) });
      setStylePresets(res.presets || []);
      setPresetNameInput('');
      setShowPresetForm(false);
      message.success(`Đã lưu preset “${name}”.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Lưu preset thất bại');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    try {
      const res = await api.deleteStylePreset(presetId);
      setStylePresets(res.presets || []);
      message.success('Đã xóa preset.');
    } catch {
      message.error('Không xóa được preset.');
    }
  };

  const showOcrTab = Boolean(ocr && (ocr.active || ocr.hasResult));

  useEffect(() => {
    if (ocr && ocr.openSeq > 0) {
      setTab('ocr');
    }
  }, [ocr?.openSeq]);

  useEffect(() => {
    if (ocr && ocr.resultSeq > 0) {
      setTab('ocr');
    }
  }, [ocr?.resultSeq]);

  useEffect(() => {
    if (!showOcrTab && tab === 'ocr') {
      setTab('subs');
    }
  }, [showOcrTab, tab]);

  const selectedOverlay = useMemo(
    () => overlays.find((o) => o.id === selectedOverlayId) || null,
    [overlays, selectedOverlayId],
  );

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

  const speakerById = useMemo(() => {
    const map = new Map<string, SpeakerProfile>();
    speakers.forEach((s) => map.set(s.id, s));
    return map;
  }, [speakers]);

  const qcReport = useMemo(() => analyzeSegmentsQc(segments), [segments]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return segments.filter((s) => {
      if (speakerFilter !== 'all') {
        if (speakerFilter === '__unassigned__' && s.speakerId) return false;
        if (speakerFilter !== '__unassigned__' && s.speakerId !== speakerFilter) return false;
      }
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
  }, [segments, query, filter, speakerFilter]);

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
          id="right-tab-speakers-btn"
          type="button"
          className={tab === 'speakers' ? 'active' : ''}
          onClick={() => setTab('speakers')}
          title="Quản lý nhân vật & giới tính"
        >
          <span className="material-symbols-rounded">groups</span>
          Nhân vật{speakers.length > 0 ? ` (${speakers.length})` : ''}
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

      {tab === 'ocr' && ocr ? (
        <OcrResultPanel
          ocr={ocr}
          hasVideo={hasVideo}
          onSeek={onSeek}
          onScanFullFrame={() => onScanFullFrameOcr?.()}
          onToggleDrawMode={() => {
            if (!hasVideo) return;
            if (!ocr.active) ocr.openOcr(true);
            else ocr.setDrawMode(!ocr.drawMode);
          }}
          onInsert={(withBlur) => {
            const text = ocr.translatedText.trim() || ocr.originalText.trim();
            if (!text) {
              ocr.setMessage({ mode: 'error', text: 'Chưa có văn bản để chèn vào video.' });
              return;
            }
            ocr.setDrawMode(false);
            onInsertOcrOverlays?.(
              text,
              ocr.lastRoiPct,
              withBlur,
              ocr.timing ? { startTime: ocr.timing.startTime, endTime: ocr.timing.endTime } : null,
            );
            ocr.setMessage({
              mode: 'ok',
              text: withBlur ? 'Đã chèn vùng che mờ + lớp chữ.' : 'Đã chèn lớp chữ lên video.',
            });
          }}
        />
      ) : tab === 'subs' ? (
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
                {segments.length > 0 && (
                  <button
                    id="open-subtitle-qc-btn"
                    type="button"
                    onClick={() => setQcOpen(true)}
                    title="Kiểm tra lỗi phụ đề (QC) & Tự động sửa"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      height: 20,
                      padding: '0 6px',
                      borderRadius: 5,
                      fontSize: 9.5,
                      fontWeight: 700,
                      fontFamily: 'var(--mono)',
                      cursor: 'pointer',
                      border: `1px solid ${
                        qcReport.errorCount > 0
                          ? 'rgba(229,72,77,0.45)'
                          : qcReport.warningCount > 0
                            ? 'rgba(200,155,70,0.45)'
                            : 'rgba(62,207,142,0.45)'
                      }`,
                      background:
                        qcReport.errorCount > 0
                          ? 'rgba(229,72,77,0.14)'
                          : qcReport.warningCount > 0
                            ? 'rgba(200,155,70,0.14)'
                            : 'rgba(62,207,142,0.12)',
                      color:
                        qcReport.errorCount > 0
                          ? 'var(--danger)'
                          : qcReport.warningCount > 0
                            ? 'var(--accent)'
                            : 'var(--green)',
                    }}
                  >
                    {qcReport.issues.length > 0 ? `QC ${qcReport.issues.length}` : 'QC ✓'}
                  </button>
                )}
                <span
                  id="total-segments-badge-r"
                  style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--mut)' }}
                >
                  {filtered.length !== segments.length
                    ? `${filtered.length} / ${segments.length} câu`
                    : `${segments.length} phân đoạn`}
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
            {speakers.length > 0 && (
              <div className="speaker-filter-bar">
                <button
                  type="button"
                  className={`speaker-filter-chip${speakerFilter === 'all' ? ' active' : ''}`}
                  onClick={() => setSpeakerFilter('all')}
                >
                  Mọi NV
                </button>
                {speakers.map((spk) => (
                  <button
                    key={spk.id}
                    type="button"
                    className={`speaker-filter-chip${speakerFilter === spk.id ? ' active' : ''}`}
                    onClick={() => setSpeakerFilter(speakerFilter === spk.id ? 'all' : spk.id)}
                    title={`${spk.name}${spk.gender ? ` (${spk.gender})` : ''}`}
                  >
                    <span
                      className="speaker-dot"
                      style={{ width: 6, height: 6, background: spk.color || '#5b9bd5' }}
                    />
                    <span className="truncate" style={{ maxWidth: 74 }}>{spk.name}</span>
                  </button>
                ))}
              </div>
            )}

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

                      {(speakers.length > 0 || seg.gender) && (
                        <span
                          className="seg-speaker-pill-wrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {speakers.length > 0 && (
                            <>
                              <span
                                className="speaker-dot"
                                style={{
                                  width: 6,
                                  height: 6,
                                  background: (seg.speakerId && speakerById.get(seg.speakerId)?.color) || '#666',
                                }}
                              />
                              <select
                                className="seg-speaker-select"
                                value={seg.speakerId || ''}
                                onChange={(e) =>
                                  onUpdateSegment(seg.id, {
                                    speakerId: e.target.value || null,
                                    speakerMixed: false,
                                  })
                                }
                                aria-label="Chọn nhân vật cho câu này"
                              >
                                <option value="">—</option>
                                {speakers.map((sp) => (
                                  <option key={sp.id} value={sp.id}>
                                    {sp.gender === 'nam' ? '♂ ' : sp.gender === 'nữ' ? '♀ ' : ''}
                                    {sp.name}
                                  </option>
                                ))}
                              </select>
                            </>
                          )}
                          {!seg.speakerId && seg.gender && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateSegment(seg.id, {
                                  gender: seg.gender === 'nam' ? 'nữ' : 'nam',
                                  genderLocked: true,
                                })
                              }
                              title={
                                seg.genderConfidence
                                  ? `Chưa rõ nhân vật · Tự động đoán (${Math.round(seg.genderConfidence * 100)}%). Bấm để đổi Nam/Nữ.`
                                  : 'Chưa rõ nhân vật · Bấm để đổi Nam/Nữ.'
                              }
                              style={{
                                background: 'transparent',
                                border: 'none',
                                padding: '0 2px',
                                fontSize: 9.5,
                                fontWeight: 700,
                                color: seg.gender === 'nam' ? '#8fc1ee' : '#f2a9c0',
                                cursor: 'pointer',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {seg.gender === 'nam' ? '♂ Nam' : '♀ Nữ'}
                            </button>
                          )}
                          {seg.speakerMixed && (
                            <span
                              className="material-symbols-rounded"
                              style={{ fontSize: 12, color: 'var(--accent)' }}
                              title="Phát hiện có từ 2 người nói chồng giọng"
                            >
                              warning
                            </span>
                          )}
                        </span>
                      )}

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
      ) : tab === 'speakers' ? (
        <SpeakerCastPanel
          speakers={speakers}
          segments={segments}
          voices={voices}
          diarizationStatus={diarizationStatus}
          defaultMaleVoice={defaultMaleVoice}
          defaultFemaleVoice={defaultFemaleVoice}
          defaultVoiceId={defaultVoiceId}
          busyAnalyzing={busyAnalyzingSpeakers}
          hasVideo={hasVideo}
          onAnalyzeSpeakers={(mode) => onAnalyzeSpeakers?.(mode)}
          onOpenSettings={() => onOpenSettings?.()}
          onUpdateSpeaker={(id, patch) => onUpdateSpeaker?.(id, patch)}
          onMergeSpeakers={(src, dst) => onMergeSpeakers?.(src, dst)}
          onDeleteSpeaker={(id) => onDeleteSpeaker?.(id)}
          onAddSpeaker={() => onAddSpeaker?.()}
          onPickSpeakerVoice={(spk) => onPickSpeakerVoice?.(spk)}
          onPlaySample={(spk) => onPlaySpeakerSample?.(spk)}
          onFilterBySpeaker={(sid) => {
            setSpeakerFilter(sid);
            setTab('subs');
          }}
        />
      ) : (
        /* ═══ Tab 3: Properties Inspector (1:1 with reference #right-tab-props) ═══ */
        <div id="right-tab-props" className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {selectedOverlay || (overlays.length > 0 && !selectedSeg) ? (
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12 }}>
              <OverlayInspector
                overlays={overlays}
                selectedOverlay={selectedOverlay}
                videoDuration={videoDuration}
                onSelectOverlay={(id) => onSelectOverlay?.(id)}
                onUpdateOverlay={(id, patch) => onUpdateOverlay?.(id, patch)}
                onMoveOverlayLayer={onMoveOverlayLayer}
                onDeleteOverlay={(id) => onDeleteOverlay?.(id)}
                onDuplicateOverlay={(id) => onDuplicateOverlay?.(id)}
                onChangeImage={onChangeOverlayImage}
                onSeek={onSeek}
              />
            </div>
          ) : (
          <>
          <div className="props-subtab-bar">
            <div className="props-selection-header">
              <span className="props-section-title">Thuộc tính</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {overlays.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onSelectOverlay?.(overlays[0].id)}
                    style={{
                      background: 'transparent',
                      border: '1px solid var(--border-2)',
                      borderRadius: 5,
                      color: 'var(--accent)',
                      fontSize: 10.5,
                      padding: '2px 6px',
                      cursor: 'pointer',
                    }}
                  >
                    Lớp phủ ({overlays.length})
                  </button>
                )}
                <span id="prop-type-badge" className="prop-type-badge">
                  {propSubTab === 'video' ? 'Video' : selectedSeg ? 'Phụ đề' : 'Trống'}
                </span>
              </div>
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
              <button
                id="prop-tab-video"
                type="button"
                className={propSubTab === 'video' ? 'active' : ''}
                onClick={() => setPropSubTab('video')}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                  movie_filter
                </span>
                Video
              </button>
            </div>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 12 }}>
            {propSubTab === 'video' ? (
              <div className="prop-section">
                {/* Bộ lọc màu */}
                <div className="prop-field">
                  <div className="flex items-center justify-between">
                    <label className="prop-label">Bộ lọc màu ({colorPresets.length})</label>
                    {videoTransform.colorPreset && (
                      <button
                        type="button"
                        onClick={() => onChangeVideoTransform?.({ colorPreset: null, colorIntensity: 1 })}
                        style={{
                          fontSize: 10,
                          color: 'var(--accent)',
                          background: 'transparent',
                          border: 'none',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        Bỏ lọc
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => onChangeVideoTransform?.({ colorPreset: null })}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 4,
                        padding: 6,
                        borderRadius: 7,
                        border: !videoTransform.colorPreset ? '1.5px solid var(--accent)' : '1px solid var(--border-2)',
                        background: !videoTransform.colorPreset ? 'rgba(200,155,70,0.1)' : 'var(--elev)',
                        color: 'var(--ink-2)',
                        cursor: 'pointer',
                        fontSize: 10,
                      }}
                    >
                      <span
                        style={{
                          width: '100%',
                          height: 18,
                          borderRadius: 4,
                          background: 'linear-gradient(135deg, #2a2a28, #555550)',
                          display: 'block',
                        }}
                      />
                      <span>Gốc</span>
                    </button>
                    {colorPresets.map((preset) => {
                      const active = videoTransform.colorPreset === preset.id;
                      const sw = preset.swatch && preset.swatch.length >= 2 ? preset.swatch : ['#555', '#999'];
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          title={preset.sub || preset.label}
                          onClick={() => onChangeVideoTransform?.({ colorPreset: preset.id })}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: 4,
                            padding: 6,
                            borderRadius: 7,
                            border: active ? '1.5px solid var(--accent)' : '1px solid var(--border-2)',
                            background: active ? 'rgba(200,155,70,0.12)' : 'var(--elev)',
                            color: active ? 'var(--ink)' : 'var(--ink-2)',
                            cursor: 'pointer',
                            fontSize: 10,
                          }}
                        >
                          <span
                            style={{
                              width: '100%',
                              height: 18,
                              borderRadius: 4,
                              background: `linear-gradient(135deg, ${sw[0]}, ${sw[1]})`,
                              display: 'block',
                            }}
                          />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                            {preset.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {videoTransform.colorPreset && (
                  <div className="prop-field">
                    <label className="prop-label">Cường độ màu</label>
                    <div className="prop-fx-row">
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        style={{ flex: 1 }}
                        value={Math.round((videoTransform.colorIntensity ?? 1) * 100)}
                        onChange={(e) => onChangeVideoTransform?.({ colorIntensity: Number(e.target.value) / 100 })}
                      />
                      <span className="prop-fx-val">{Math.round((videoTransform.colorIntensity ?? 1) * 100)}%</span>
                    </div>
                  </div>
                )}

                {/* Lật & Cắt khung hình */}
                <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 10 }} className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="prop-label">Chỉnh khung hình</span>
                    <button
                      type="button"
                      onClick={() => onResetVideoTransform?.()}
                      style={{
                        fontSize: 10,
                        color: 'var(--accent)',
                        background: 'transparent',
                        border: 'none',
                        cursor: 'pointer',
                        padding: 0,
                      }}
                    >
                      Đặt lại
                    </button>
                  </div>
                  <div className="prop-grid--2">
                    <button
                      type="button"
                      className={videoTransform.flipH ? 'btn--primary' : 'btn--secondary'}
                      style={{ height: 32, fontSize: 11 }}
                      onClick={() => onChangeVideoTransform?.({ flipH: !videoTransform.flipH })}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 15 }}>flip</span>
                      Lật ngang
                    </button>
                    <button
                      type="button"
                      className={videoTransform.flipV ? 'btn--primary' : 'btn--secondary'}
                      style={{ height: 32, fontSize: 11 }}
                      onClick={() => onChangeVideoTransform?.({ flipV: !videoTransform.flipV })}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 15, transform: 'rotate(90deg)' }}>flip</span>
                      Lật dọc
                    </button>
                  </div>

                  <div className="prop-field">
                    <label className="prop-label">Cắt viền (Crop %)</label>
                    {(
                      [
                        ['cropTop', 'Trên'],
                        ['cropBottom', 'Dưới'],
                        ['cropLeft', 'Trái'],
                        ['cropRight', 'Phải'],
                      ] as const
                    ).map(([field, label]) => (
                      <div key={field} className="prop-fx-row">
                        <span style={{ fontSize: 10.5, color: 'var(--muted)', minWidth: 34 }}>{label}</span>
                        <input
                          type="range"
                          min={0}
                          max={40}
                          step={1}
                          style={{ flex: 1 }}
                          value={Math.round(videoTransform[field] || 0)}
                          onChange={(e) => onChangeVideoTransform?.({ [field]: Number(e.target.value) })}
                        />
                        <span className="prop-fx-val">{Math.round(videoTransform[field] || 0)}%</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Nền khung hình khi đổi tỷ lệ */}
                <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 10 }} className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="prop-label">Nền khung hình ({aspectRatio === 'original' ? 'Gốc' : aspectRatio})</span>
                  </div>
                  {aspectRatio === 'original' && (
                    <span style={{ fontSize: 10, color: 'var(--faint)' }}>
                      Đổi tỷ lệ khung (9:16, 1:1, 4:5…) trên thanh công cụ video để thấy nền.
                    </span>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
                    {(
                      [
                        ['solid', 'Màu đặc'],
                        ['blur', 'Nền mờ'],
                        ['gradient', 'Gradient'],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        className={videoBackground.mode === mode ? 'btn--primary' : 'btn--secondary'}
                        style={{ height: 30, fontSize: 10.5, padding: '0 4px' }}
                        onClick={() => onChangeVideoBackground?.({ mode })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {videoBackground.mode === 'solid' && (
                    <div className="prop-color-row">
                      <input
                        type="color"
                        value={videoBackground.color || '#000000'}
                        onChange={(e) => onChangeVideoBackground?.({ color: e.target.value })}
                        style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ flex: 1, fontFamily: 'var(--mono)' }}
                        value={videoBackground.color || '#000000'}
                        onChange={(e) => onChangeVideoBackground?.({ color: e.target.value })}
                      />
                    </div>
                  )}
                  {videoBackground.mode === 'blur' && (
                    <div className="prop-fx-row">
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', minWidth: 42 }}>Độ mờ</span>
                      <input
                        type="range"
                        min={4}
                        max={80}
                        step={2}
                        style={{ flex: 1 }}
                        value={videoBackground.blur ?? 24}
                        onChange={(e) => onChangeVideoBackground?.({ blur: Number(e.target.value) })}
                      />
                      <span className="prop-fx-val">{videoBackground.blur ?? 24}px</span>
                    </div>
                  )}
                  {videoBackground.mode === 'gradient' && (
                    <div className="flex flex-col gap-2">
                      <div className="prop-grid--2">
                        <div className="prop-color-row">
                          <input
                            type="color"
                            value={videoBackground.color || '#000000'}
                            onChange={(e) => onChangeVideoBackground?.({ color: e.target.value })}
                            style={{ width: 28, height: 24, border: '1px solid var(--border-input)', borderRadius: 4, background: '#1c1c1a', cursor: 'pointer' }}
                          />
                          <span style={{ fontSize: 10, color: 'var(--muted)' }}>Màu 1</span>
                        </div>
                        <div className="prop-color-row">
                          <input
                            type="color"
                            value={videoBackground.color2 || '#0e0e12'}
                            onChange={(e) => onChangeVideoBackground?.({ color2: e.target.value })}
                            style={{ width: 28, height: 24, border: '1px solid var(--border-input)', borderRadius: 4, background: '#1c1c1a', cursor: 'pointer' }}
                          />
                          <span style={{ fontSize: 10, color: 'var(--muted)' }}>Màu 2</span>
                        </div>
                      </div>
                      <select
                        className="studio-select"
                        value={videoBackground.angle || 180}
                        onChange={(e) => onChangeVideoBackground?.({ angle: Number(e.target.value) as 45 | 90 | 135 | 180 })}
                      >
                        <option value={180}>Dọc (180°)</option>
                        <option value={90}>Ngang (90°)</option>
                        <option value={45}>Chéo lên (45°)</option>
                        <option value={135}>Chéo xuống (135°)</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
            ) : !selectedSeg ? (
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
                    {/* Style Presets */}
                    <div className="prop-field" style={{ paddingBottom: 8, borderBottom: '1px solid var(--border-2)' }}>
                      <div className="flex items-center justify-between">
                        <label className="prop-label">Mẫu nhanh (Style Preset)</label>
                        <button
                          type="button"
                          onClick={() => setShowPresetForm((v) => !v)}
                          style={{
                            fontSize: 10,
                            color: 'var(--accent)',
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          {showPresetForm ? 'Hủy' : '+ Lưu mẫu'}
                        </button>
                      </div>
                      {showPresetForm && (
                        <div className="flex gap-1.5 mt-1">
                          <input
                            type="text"
                            className="studio-input"
                            style={{ flex: 1, height: 28, fontSize: 11.5 }}
                            placeholder="Tên preset..."
                            value={presetNameInput}
                            onChange={(e) => setPresetNameInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleSavePreset(selectedSeg);
                            }}
                          />
                          <button
                            type="button"
                            className="btn--primary"
                            style={{ height: 28, fontSize: 11, padding: '0 10px' }}
                            disabled={savingPreset}
                            onClick={() => handleSavePreset(selectedSeg)}
                          >
                            Lưu
                          </button>
                        </div>
                      )}
                      {stylePresets.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginTop: 4 }}>
                          {stylePresets.map((p) => (
                            <span
                              key={p.id}
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                borderRadius: 6,
                                border: '1px solid var(--border-2)',
                                background: 'var(--elev)',
                                overflow: 'hidden',
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  if (p.style.fontFamily) ensureSubtitleFontLoaded(p.style.fontFamily);
                                  updateStyle(p.style);
                                  message.success(`Đã áp dụng “${p.name}”.`);
                                }}
                                style={{
                                  background: 'transparent',
                                  border: 0,
                                  color: 'var(--ink-2)',
                                  fontSize: 10.5,
                                  padding: '3px 7px',
                                  cursor: 'pointer',
                                }}
                              >
                                {p.name}
                              </button>
                              {!p.builtin && (
                                <button
                                  type="button"
                                  title="Xóa preset"
                                  onClick={() => handleDeletePreset(p.id)}
                                  style={{
                                    background: 'transparent',
                                    border: 0,
                                    borderLeft: '1px solid var(--border-2)',
                                    color: 'var(--faint)',
                                    fontSize: 11,
                                    padding: '2px 5px',
                                    cursor: 'pointer',
                                  }}
                                >
                                  ×
                                </button>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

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
                      <label className="prop-label">Phông chữ ({subtitleFonts.length})</label>
                      <button
                        id="prop-font-family-btn"
                        type="button"
                        onClick={() => setFontPickerOpen(true)}
                        className="studio-input flex items-center justify-between cursor-pointer"
                        style={{ height: 34, padding: '0 10px', textAlign: 'left' }}
                      >
                        <span
                          style={{
                            fontFamily: `"${selectedSeg.fontFamily || 'Manrope'}", sans-serif`,
                            fontSize: 13.5,
                            color: 'var(--ink)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {selectedSeg.fontFamily || 'Manrope'}
                        </span>
                        <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                          unfold_more
                        </span>
                      </button>
                    </div>

                    <div className="prop-grid--2">
                      <div className="prop-field">
                        <label className="prop-label">Từ / dòng</label>
                        <input
                          id="prop-words-per-line"
                          type="number"
                          min={1}
                          max={30}
                          className="studio-input"
                          style={{ fontFamily: 'var(--mono)' }}
                          value={selectedSeg.wordsPerLine ?? 12}
                          onChange={(e) =>
                            updateStyle({ wordsPerLine: Math.max(1, Math.min(30, Number(e.target.value) || 12)) })
                          }
                        />
                      </div>
                      <div className="prop-field">
                        <label className="prop-label">Dòng / câu</label>
                        <input
                          id="prop-lines-per-segment"
                          type="number"
                          min={1}
                          max={6}
                          className="studio-input"
                          style={{ fontFamily: 'var(--mono)' }}
                          value={selectedSeg.linesPerSegment ?? 2}
                          onChange={(e) =>
                            updateStyle({ linesPerSegment: Math.max(1, Math.min(6, Number(e.target.value) || 2)) })
                          }
                        />
                      </div>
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

                    {/* Hòa trộn */}
                    <div style={{ border: '1px solid var(--border-2)', borderRadius: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.015)' }}>
                      <button
                        type="button"
                        onClick={() => setFxOpen((p) => ({ ...p, blend: !p.blend }))}
                        className="flex items-center justify-between w-full bg-transparent border-0 p-0 cursor-pointer"
                      >
                        <span className="prop-label">Hòa trộn</span>
                        <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                          {fxOpen.blend ? 'expand_less' : 'expand_more'}
                        </span>
                      </button>
                      {fxOpen.blend && (
                        <div className="prop-fx-row mt-2">
                          <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Độ mờ</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={selectedSeg.textOpacity ?? 100}
                            style={{ flex: 1 }}
                            onChange={(e) => updateStyle({ textOpacity: Number(e.target.value) })}
                          />
                          <span className="prop-fx-val">{selectedSeg.textOpacity ?? 100}%</span>
                        </div>
                      )}
                    </div>

                    {/* Viền (Stroke) */}
                    <div style={{ border: '1px solid var(--border-2)', borderRadius: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.015)' }}>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 cursor-pointer" style={{ margin: 0 }}>
                          <input
                            type="checkbox"
                            checked={selectedSeg.strokeEnabled ?? (selectedSeg.captionStyle === 'outline')}
                            onChange={(e) => {
                              const curBg =
                                selectedSeg.bgEnabled ?? (selectedSeg.captionStyle || 'box') === 'box';
                              updateStyle({
                                strokeEnabled: e.target.checked,
                                bgEnabled: curBg,
                                captionStyle: curBg ? 'box' : 'outline',
                              });
                            }}
                            style={{ accentColor: 'var(--accent)' }}
                          />
                          <span className="prop-label">Viền</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setFxOpen((p) => ({ ...p, stroke: !p.stroke }))}
                          className="bg-transparent border-0 p-0 cursor-pointer flex"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                            {fxOpen.stroke ? 'expand_less' : 'expand_more'}
                          </span>
                        </button>
                      </div>
                      {fxOpen.stroke && (
                        <div className="flex flex-col gap-2 mt-2">
                          <div className="prop-color-row">
                            <input
                              type="color"
                              value={selectedSeg.strokeColor || '#000000'}
                              onChange={(e) => updateStyle({ strokeColor: e.target.value })}
                              style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                            />
                            <input
                              type="text"
                              className="studio-input"
                              style={{ flex: 1, fontFamily: 'var(--mono)' }}
                              value={selectedSeg.strokeColor || '#000000'}
                              onChange={(e) => updateStyle({ strokeColor: e.target.value })}
                            />
                          </div>
                          <div className="prop-fx-row">
                            <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Độ dày</span>
                            <input
                              type="range"
                              min={0}
                              max={40}
                              value={selectedSeg.strokeWidth ?? 15}
                              style={{ flex: 1 }}
                              onChange={(e) => updateStyle({ strokeWidth: Number(e.target.value) })}
                            />
                            <span className="prop-fx-val">{selectedSeg.strokeWidth ?? 15}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Nền (Background) */}
                    <div style={{ border: '1px solid var(--border-2)', borderRadius: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.015)' }}>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 cursor-pointer" style={{ margin: 0 }}>
                          <input
                            type="checkbox"
                            checked={selectedSeg.bgEnabled ?? ((selectedSeg.captionStyle || 'box') === 'box')}
                            onChange={(e) => {
                              const curStroke =
                                selectedSeg.strokeEnabled ?? selectedSeg.captionStyle === 'outline';
                              updateStyle({
                                bgEnabled: e.target.checked,
                                strokeEnabled: curStroke,
                                captionStyle: e.target.checked ? 'box' : 'outline',
                              });
                            }}
                            style={{ accentColor: 'var(--accent)' }}
                          />
                          <span className="prop-label">Nền</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setFxOpen((p) => ({ ...p, bg: !p.bg }))}
                          className="bg-transparent border-0 p-0 cursor-pointer flex"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                            {fxOpen.bg ? 'expand_less' : 'expand_more'}
                          </span>
                        </button>
                      </div>
                      {fxOpen.bg && (
                        <div className="flex flex-col gap-2 mt-2">
                          <div className="prop-color-row">
                            <input
                              type="color"
                              value={selectedSeg.backgroundColor || '#000000'}
                              onChange={(e) => updateStyle({ backgroundColor: e.target.value })}
                              style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                            />
                            <input
                              type="text"
                              className="studio-input"
                              style={{ flex: 1, fontFamily: 'var(--mono)' }}
                              value={selectedSeg.backgroundColor || '#000000'}
                              onChange={(e) => updateStyle({ backgroundColor: e.target.value })}
                            />
                          </div>
                          <div className="prop-fx-row">
                            <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Độ mờ</span>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={5}
                              value={Math.round(((selectedSeg.bgOpacity ?? 0.68) <= 1 ? (selectedSeg.bgOpacity ?? 0.68) * 100 : (selectedSeg.bgOpacity ?? 68)))}
                              style={{ flex: 1 }}
                              onChange={(e) => updateStyle({ bgOpacity: Number(e.target.value) / 100 })}
                            />
                            <span className="prop-fx-val">
                              {Math.round(((selectedSeg.bgOpacity ?? 0.68) <= 1 ? (selectedSeg.bgOpacity ?? 0.68) * 100 : (selectedSeg.bgOpacity ?? 68)))}%
                            </span>
                          </div>
                          <div className="prop-fx-row">
                            <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Bo góc</span>
                            <input
                              id="prop-bg-radius"
                              type="range"
                              min={0}
                              max={30}
                              step={1}
                              value={selectedSeg.bgRadius ?? 6}
                              style={{ flex: 1 }}
                              onChange={(e) => updateStyle({ bgRadius: Number(e.target.value) })}
                            />
                            <span className="prop-fx-val">{selectedSeg.bgRadius ?? 6}px</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Đổ bóng (Shadow) */}
                    <div style={{ border: '1px solid var(--border-2)', borderRadius: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.015)' }}>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 cursor-pointer" style={{ margin: 0 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedSeg.shadowEnabled)}
                            onChange={(e) => updateStyle({ shadowEnabled: e.target.checked })}
                            style={{ accentColor: 'var(--accent)' }}
                          />
                          <span className="prop-label">Đổ bóng</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setFxOpen((p) => ({ ...p, shadow: !p.shadow }))}
                          className="bg-transparent border-0 p-0 cursor-pointer flex"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                            {fxOpen.shadow ? 'expand_less' : 'expand_more'}
                          </span>
                        </button>
                      </div>
                      {fxOpen.shadow && (
                        <div className="flex flex-col gap-2 mt-2">
                          <div className="prop-color-row">
                            <input
                              type="color"
                              value={selectedSeg.shadowColor || '#000000'}
                              onChange={(e) => updateStyle({ shadowColor: e.target.value })}
                              style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                            />
                            <input
                              type="text"
                              className="studio-input"
                              style={{ flex: 1, fontFamily: 'var(--mono)' }}
                              value={selectedSeg.shadowColor || '#000000'}
                              onChange={(e) => updateStyle({ shadowColor: e.target.value })}
                            />
                          </div>
                          <div className="prop-fx-row">
                            <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Nhòe</span>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              value={selectedSeg.shadowBlur ?? 20}
                              style={{ flex: 1 }}
                              onChange={(e) => updateStyle({ shadowBlur: Number(e.target.value) })}
                            />
                            <span className="prop-fx-val">{selectedSeg.shadowBlur ?? 20}%</span>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Hiệu ứng Karaoke / Highlight từng từ */}
                    <div style={{ border: '1px solid var(--border-2)', borderRadius: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.015)' }}>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 cursor-pointer" style={{ margin: 0 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(selectedSeg.karaokeEnabled)}
                            onChange={(e) => {
                              updateStyle({
                                karaokeEnabled: e.target.checked,
                                karaokeMode: selectedSeg.karaokeMode || 'highlight',
                                karaokeColor: selectedSeg.karaokeColor || '#FFD700',
                                karaokeScale: selectedSeg.karaokeScale || 108,
                              });
                              if (e.target.checked) setFxOpen((p) => ({ ...p, karaoke: true }));
                            }}
                            style={{ accentColor: 'var(--accent)' }}
                          />
                          <span className="prop-label">Karaoke / Nổi từng từ</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setFxOpen((p) => ({ ...p, karaoke: !p.karaoke }))}
                          className="bg-transparent border-0 p-0 cursor-pointer flex"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                            {fxOpen.karaoke ? 'expand_less' : 'expand_more'}
                          </span>
                        </button>
                      </div>
                      {fxOpen.karaoke && (
                        <div className="flex flex-col gap-2 mt-2">
                          <select
                            className="studio-select"
                            value={selectedSeg.karaokeMode || 'highlight'}
                            onChange={(e) =>
                              updateStyle({ karaokeMode: e.target.value as 'highlight' | 'fill' | 'box' })
                            }
                          >
                            <option value="highlight">Nổi màu từng từ (TikTok)</option>
                            <option value="fill">Quét màu mượt (Karaoke)</option>
                            <option value="box">Hộp nền nổi từng từ</option>
                          </select>
                          <div className="prop-color-row">
                            <input
                              type="color"
                              value={selectedSeg.karaokeColor || '#FFD700'}
                              onChange={(e) => updateStyle({ karaokeColor: e.target.value })}
                              style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                            />
                            <input
                              type="text"
                              className="studio-input"
                              style={{ flex: 1, fontFamily: 'var(--mono)' }}
                              value={selectedSeg.karaokeColor || '#FFD700'}
                              onChange={(e) => updateStyle({ karaokeColor: e.target.value })}
                            />
                          </div>
                          {(selectedSeg.karaokeMode || 'highlight') !== 'fill' && (
                            <div className="prop-fx-row">
                              <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Phóng to</span>
                              <input
                                type="range"
                                min={100}
                                max={130}
                                step={2}
                                value={selectedSeg.karaokeScale ?? 108}
                                style={{ flex: 1 }}
                                onChange={(e) => updateStyle({ karaokeScale: Number(e.target.value) })}
                              />
                              <span className="prop-fx-val">{selectedSeg.karaokeScale ?? 108}%</span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="prop-field">
                      <div className="flex items-center justify-between">
                        <label className="prop-label">Vị trí (kéo trên video)</label>
                        <button
                          type="button"
                          onClick={() => updateStyle({ subX: 0.5, subY: 0.86 })}
                          style={{
                            fontSize: 10,
                            color: 'var(--accent)',
                            background: 'transparent',
                            border: 'none',
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          Căn giữa
                        </button>
                      </div>
                      <div className="prop-grid--2">
                        <div className="prop-field">
                          <label className="prop-label" style={{ fontSize: 9 }}>X (%)</label>
                          <input
                            type="number"
                            min={6}
                            max={94}
                            step={1}
                            className="studio-input"
                            style={{ fontFamily: 'var(--mono)' }}
                            value={Math.round((selectedSeg.subX ?? 0.5) * 100)}
                            onChange={(e) =>
                              updateStyle({
                                subX: Math.max(0.06, Math.min(0.94, (Number(e.target.value) || 50) / 100)),
                              })
                            }
                          />
                        </div>
                        <div className="prop-field">
                          <label className="prop-label" style={{ fontSize: 9 }}>Y (%)</label>
                          <input
                            type="number"
                            min={6}
                            max={94}
                            step={1}
                            className="studio-input"
                            style={{ fontFamily: 'var(--mono)' }}
                            value={Math.round((selectedSeg.subY ?? 0.86) * 100)}
                            onChange={(e) =>
                              updateStyle({
                                subY: Math.max(0.06, Math.min(0.94, (Number(e.target.value) || 86) / 100)),
                              })
                            }
                          />
                        </div>
                      </div>
                    </div>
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
          </>
          )}
        </div>
      )}
      <FontPickerModal
        open={fontPickerOpen}
        selectedFont={selectedSeg?.fontFamily || 'Manrope'}
        sampleText={selectedSeg?.dubbingText || selectedSeg?.subtitleText || selectedSeg?.translation || selectedSeg?.text}
        onSelect={(family) => updateStyle({ fontFamily: family })}
        onClose={() => setFontPickerOpen(false)}
      />
      <SubtitleQcModal
        open={qcOpen}
        segments={segments}
        videoDuration={videoDuration}
        onApplySegments={(next) => onBulkUpdateSegments(() => next)}
        onJumpToSegment={(segId, t) => {
          onSelect(segId);
          onSeek(t);
          setQcOpen(false);
        }}
        onClose={() => setQcOpen(false)}
      />
    </aside>
  );
};
