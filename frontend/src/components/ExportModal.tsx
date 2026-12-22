import React, { useEffect, useState } from 'react';
import { message } from 'antd';
import { api } from '../api';
import type { AspectRatioOption, BatchExportOptions, Segment } from '../types';
import { dirName } from '../utils';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  onOpenModal?: () => void;
  sourceVideo: string;
  segments: Segment[];
  fitMode: 'natural_flow' | 'speed_up_tts' | 'stretch_video';
  globalVoiceRate: number;
  videoVolume: number;
  ttsVolume: number;
  aspectRatio: AspectRatioOption;
  exportProgress: { pct: number; stage: string; fps: string; speed: string; encoder: string } | null;
  exporting: boolean;
  onStartExport: (payload: Record<string, unknown>) => void;
  onCancelExport: () => void;
  lastExportedPath: string | null;
  batchCount?: number;
  onStartBatchExport?: (opts: BatchExportOptions) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  onClose,
  onOpenModal,
  sourceVideo,
  segments,
  fitMode,
  globalVoiceRate,
  videoVolume,
  ttsVolume,
  exportProgress,
  exporting,
  onStartExport,
  onCancelExport,
  lastExportedPath,
  batchCount = 0,
  onStartBatchExport,
}) => {
  const isBatchMode = batchCount > 0 && Boolean(onStartBatchExport);
  const [outputPath, setOutputPath] = useState('');
  const [batchFolder, setBatchFolder] = useState('');
  const [onErrorPolicy, setOnErrorPolicy] = useState<'skip' | 'stop'>('skip');
  const [resolutionH, setResolutionH] = useState<string>('');
  const [fps, setFps] = useState<string>('');
  const [bitrateKbps, setBitrateKbps] = useState<string>('');
  const [codec, setCodec] = useState<'h264' | 'hevc'>('h264');
  const [container, setContainer] = useState<'mp4' | 'mov' | 'mkv'>('mp4');
  const [qualityPreset, setQualityPreset] = useState('18:medium');
  const [localFitMode, setLocalFitMode] = useState(fitMode);
  const [localVideoVol, setLocalVideoVol] = useState(videoVolume);
  const [localTtsVol, setLocalTtsVol] = useState(ttsVolume);
  const [subtitleMode, setSubtitleMode] = useState<'burn' | 'soft' | 'both' | 'none'>('burn');
  const [exportMode, setExportMode] = useState<'video' | 'audio_only'>('video');
  const [audioFormat, setAudioFormat] = useState<'mp3' | 'wav' | 'flac' | 'm4a'>('mp3');
  const [audioScope, setAudioScope] = useState<'mix' | 'tts_only'>('mix');
  const [encoderPref, setEncoderPref] = useState<'auto' | 'nvenc' | 'qsv' | 'amf' | 'cpu'>('auto');
  const [availableEncoders, setAvailableEncoders] = useState<
    Array<{ id: string; name: string; label: string; available: boolean; isGpu: boolean }>
  >([]);
  const [burnOverlays, setBurnOverlays] = useState(true);

  useEffect(() => {
    if (!open) return;
    setLocalFitMode(fitMode);
    setLocalVideoVol(videoVolume);
    setLocalTtsVol(ttsVolume);
  }, [open, fitMode, videoVolume, ttsVolume]);

  useEffect(() => {
    if (!open || exportMode === 'audio_only') return;
    api
      .getExportEncoders(codec)
      .then((res) => setAvailableEncoders(res.encoders || []))
      .catch(() => setAvailableEncoders([]));
  }, [open, codec, exportMode]);

  useEffect(() => {
    if (!open || !sourceVideo || isBatchMode) return;
    const base = sourceVideo.replace(/\.[^.\\/]+$/, '');
    const ext = exportMode === 'audio_only' ? audioFormat : container;
    const suffix = exportMode === 'audio_only' ? (audioScope === 'tts_only' ? '_tts' : '_audio') : '_paselsub';
    const cand = `${base}${suffix}.${ext}`;
    api
      .resolveOutputPath(cand)
      .then((r) => setOutputPath(r.outputPath || cand))
      .catch(() => setOutputPath(cand));
  }, [open, sourceVideo, container, exportMode, audioFormat, audioScope, isBatchMode]);

  useEffect(() => {
    if (!open || !isBatchMode || batchFolder) return;
    const fallbackDir = dirName(sourceVideo);
    if (fallbackDir) setBatchFolder(fallbackDir);
  }, [open, isBatchMode, batchFolder, sourceVideo]);

  if (!open) {
    if (!exporting) return null;
    const pct = Math.max(0, Math.min(100, Math.round(exportProgress?.pct || 0)));
    const stageText = exportProgress?.stage || 'Đang xuất video…';
    const metaParts = [
      stageText,
      exportProgress?.fps ? `fps ${exportProgress.fps}` : '',
      exportProgress?.speed ? `speed ${exportProgress.speed}` : '',
    ].filter(Boolean);
    return (
      <div id="export-chip-dock">
        <section
          id="export-progress-chip"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          title="Nhấn để mở lại cửa sổ xuất video"
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest('button')) onOpenModal?.();
          }}
        >
          <span className="material-symbols-rounded batch-chip-spin" aria-hidden="true">
            progress_activity
          </span>
          <span className="batch-chip-copy">
            <span className="export-chip-label">
              Đang xuất video · {pct}%
            </span>
            <span className="export-chip-meta">{metaParts.join(' · ')}</span>
            <span className="batch-chip-track" aria-hidden="true">
              <span className="export-chip-fill" style={{ width: `${pct}%` }} />
            </span>
          </span>
          <span className="batch-chip-actions">
            {onOpenModal && (
              <button type="button" onClick={onOpenModal}>
                Xem
              </button>
            )}
            <button
              type="button"
              className="export-chip-cancel"
              onClick={onCancelExport}
            >
              Hủy
            </button>
          </span>
        </section>
      </div>
    );
  }

  const pickFolder = async () => {
    try {
      const res = await api.openFolderDialog();
      if (res.dirPath) {
        if (isBatchMode) {
          setBatchFolder(res.dirPath);
        } else {
          const stem = (sourceVideo.split(/[\\/]/).pop() || 'output').replace(/\.[^.]+$/, '');
          const ext = exportMode === 'audio_only' ? audioFormat : container;
          const suffix = exportMode === 'audio_only' ? (audioScope === 'tts_only' ? '_tts' : '_audio') : '_paselsub';
          setOutputPath(`${res.dirPath}\\${stem}${suffix}.${ext}`);
        }
      }
    } catch {
      message.warning('Không mở được hộp thoại chọn thư mục.');
    }
  };

  const handleSubmit = () => {
    const [crfStr, preset] = qualityPreset.split(':');
    if (isBatchMode && onStartBatchExport) {
      if (!batchFolder.trim()) {
        message.warning('Hãy chọn thư mục xuất cho hàng loạt video.');
        return;
      }
      onStartBatchExport({
        folderPath: batchFolder.trim(),
        onError: onErrorPolicy,
        fitMode: localFitMode,
        voiceRate: globalVoiceRate,
        videoVolume: localVideoVol,
        ttsVolume: localTtsVol,
        resolutionH: resolutionH ? Number(resolutionH) : null,
        fps: fps ? Number(fps) : null,
        bitrateKbps: bitrateKbps ? Number(bitrateKbps) : null,
        codec,
        container,
        preset: preset || 'medium',
        crf: Number(crfStr || 18),
        burnSubtitles: subtitleMode === 'burn' || subtitleMode === 'both',
        burnOverlays,
      });
      return;
    }
    if (!outputPath.trim()) {
      message.warning('Hãy nhập đường dẫn file xuất.');
      return;
    }
    onStartExport({
      sourceVideo,
      outputFilePath: outputPath.trim(),
      segments,
      fitMode: localFitMode,
      voiceRate: globalVoiceRate,
      videoVolume: localVideoVol,
      ttsVolume: localTtsVol,
      resolutionH: resolutionH ? Number(resolutionH) : null,
      fps: fps ? Number(fps) : null,
      bitrateKbps: bitrateKbps ? Number(bitrateKbps) : null,
      codec,
      container,
      encoderPref,
      subtitleMode,
      exportMode,
      audioFormat,
      audioScope,
      preset: preset || 'medium',
      crf: Number(crfStr || 18),
      burnSubtitles: exportMode !== 'audio_only' && (subtitleMode === 'burn' || subtitleMode === 'both'),
      burnOverlays: exportMode !== 'audio_only' && burnOverlays,
      allowInfeasible: true,
    });
  };

  const showProgress = exporting || Boolean(exportProgress && exportProgress.pct > 0);
  const donePath = !exporting && lastExportedPath ? lastExportedPath : null;

  return (
    <div
      id="export-modal"
      className="export-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !exporting) onClose();
      }}
    >
      <div className="export-card">
        <header className="export-header">
          <div>
            <h2>{isBatchMode ? `Xuất hàng loạt — ${batchCount} video` : 'Xuất Video'}</h2>
            <p id="export-source-info">
              {isBatchMode
                ? `Xuất ${batchCount} video — mỗi video giữ độ phân giải gốc nếu không chọn.`
                : resolutionH
                  ? `Độ phân giải xuất: ${resolutionH}p`
                  : 'Đầu ra giữ nguyên độ phân giải gốc.'}
            </p>
          </div>
          <button
            id="export-modal-close"
            type="button"
            className="export-close"
            title="Đóng"
            disabled={exporting}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        {!showProgress ? (
          <>
            <div id="export-options-view" className="export-view">
              {!isBatchMode && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 4 }}>
                  <button
                    type="button"
                    className={exportMode === 'video' ? 'btn--primary' : 'btn--secondary'}
                    style={{ height: 32, fontSize: 12 }}
                    onClick={() => setExportMode('video')}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>movie</span>
                    Xuất Video
                  </button>
                  <button
                    type="button"
                    className={exportMode === 'audio_only' ? 'btn--primary' : 'btn--secondary'}
                    style={{ height: 32, fontSize: 12 }}
                    onClick={() => setExportMode('audio_only')}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>audio_file</span>
                    Chỉ xuất Audio
                  </button>
                </div>
              )}

              {!isBatchMode ? (
                <div className="export-field" id="export-filename-label">
                  <label className="export-label" htmlFor="export-output-filename">
                    Đường dẫn file xuất
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      id="export-output-filename"
                      type="text"
                      className="export-input"
                      style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}
                      value={outputPath}
                      onChange={(e) => setOutputPath(e.target.value)}
                    />
                    <button
                      type="button"
                      className="export-btn export-btn-secondary"
                      style={{ flexShrink: 0, height: 32, padding: '0 10px' }}
                      onClick={pickFolder}
                      title="Chọn thư mục xuất"
                    >
                      Chọn…
                    </button>
                  </div>
                </div>
              ) : (
                <div id="export-batch-options" className="export-batch">
                  <div className="export-field">
                    <label className="export-label" htmlFor="export-batch-folder">
                      Thư mục xuất chung
                    </label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        id="export-batch-folder"
                        type="text"
                        className="export-input"
                        style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}
                        placeholder="Chọn thư mục lưu các video đã xuất..."
                        value={batchFolder}
                        onChange={(e) => setBatchFolder(e.target.value)}
                      />
                      <button
                        type="button"
                        className="export-btn export-btn-secondary"
                        style={{ flexShrink: 0, height: 32, padding: '0 10px' }}
                        onClick={pickFolder}
                      >
                        Chọn…
                      </button>
                    </div>
                  </div>
                  <div className="export-batch-group">
                    <span className="export-label">Khi có video gặp lỗi</span>
                    <div style={{ display: 'flex', gap: 18 }}>
                      <label className="export-radio">
                        <input
                          id="export-onerror-skip"
                          type="radio"
                          name="export-onerror"
                          checked={onErrorPolicy === 'skip'}
                          onChange={() => setOnErrorPolicy('skip')}
                        />
                        <span>Bỏ qua video lỗi & tiếp tục</span>
                      </label>
                      <label className="export-radio">
                        <input
                          id="export-onerror-stop"
                          type="radio"
                          name="export-onerror"
                          checked={onErrorPolicy === 'stop'}
                          onChange={() => setOnErrorPolicy('stop')}
                        />
                        <span>Dừng hàng đợi</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}

              <div className="export-grid">
                <div className="export-field">
                  <label className="export-label" htmlFor="export-fit-mode">
                    Khớp giọng đọc với video
                  </label>
                  <select
                    id="export-fit-mode"
                    className="export-select"
                    value={localFitMode}
                    onChange={(e) =>
                      setLocalFitMode(e.target.value as 'natural_flow' | 'speed_up_tts' | 'stretch_video')
                    }
                  >
                    <option value="natural_flow">Tự nhiên — mượn khoảng trống + slow theo cụm</option>
                    <option value="stretch_video">Kéo dãn video theo giọng đọc</option>
                    <option value="speed_up_tts">Tăng tốc TTS (giữ tốc độ video)</option>
                  </select>
                </div>

                <div className="export-field">
                  <label className="export-label" htmlFor="export-quality-preset">
                    Chất lượng
                  </label>
                  <select
                    id="export-quality-preset"
                    className="export-select"
                    value={qualityPreset}
                    onChange={(e) => setQualityPreset(e.target.value)}
                  >
                    <option value="18:medium">Cao — CRF 18 / medium</option>
                    <option value="21:fast">Cân bằng — CRF 21 / fast</option>
                    <option value="26:veryfast">Nhẹ — CRF 26 / veryfast</option>
                  </select>
                </div>

                <div className="export-grid-2" style={{ gridColumn: '1 / -1' }}>
                  <div className="export-field">
                    <label className="export-label" htmlFor="export-video-volume">
                      Âm lượng video
                    </label>
                    <input
                      id="export-video-volume"
                      type="number"
                      min={0}
                      max={5}
                      step={0.1}
                      className="export-input"
                      style={{ fontFamily: 'var(--mono)' }}
                      value={localVideoVol}
                      onChange={(e) => setLocalVideoVol(parseFloat(e.target.value) || 0)}
                    />
                  </div>
                  <div className="export-field">
                    <label className="export-label" htmlFor="export-tts-volume">
                      Âm lượng TTS
                    </label>
                    <input
                      id="export-tts-volume"
                      type="number"
                      min={0}
                      max={5}
                      step={0.1}
                      className="export-input"
                      style={{ fontFamily: 'var(--mono)' }}
                      value={localTtsVol}
                      onChange={(e) => setLocalTtsVol(parseFloat(e.target.value) || 0)}
                    />
                  </div>
                </div>
              </div>

              {exportMode === 'audio_only' && !isBatchMode ? (
                <div className="export-encode">
                  <span className="export-label" style={{ textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                    Tùy chọn xuất Audio
                  </span>
                  <div className="export-grid">
                    <div className="export-field">
                      <label className="export-label" htmlFor="export-audio-format">Định dạng âm thanh</label>
                      <select
                        id="export-audio-format"
                        className="export-select"
                        value={audioFormat}
                        onChange={(e) => setAudioFormat(e.target.value as 'mp3' | 'wav' | 'flac' | 'm4a')}
                      >
                        <option value="mp3">MP3 — 192 kbps (nhẹ, phổ biến)</option>
                        <option value="wav">WAV — PCM 16-bit (dựng Premiere/CapCut)</option>
                        <option value="flac">FLAC — Lossless</option>
                        <option value="m4a">M4A — AAC 192 kbps</option>
                      </select>
                    </div>
                    <div className="export-field">
                      <label className="export-label" htmlFor="export-audio-scope">Nguồn âm thanh</label>
                      <select
                        id="export-audio-scope"
                        className="export-select"
                        value={audioScope}
                        onChange={(e) => setAudioScope(e.target.value as 'mix' | 'tts_only')}
                      >
                        <option value="mix">Bản mix đầy đủ (Nền + BGM + TTS)</option>
                        <option value="tts_only">Chỉ giọng đọc thuyết minh (TTS)</option>
                      </select>
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div id="export-encode-group" className="export-encode">
                    <span className="export-label" style={{ textTransform: 'uppercase', letterSpacing: '0.04em', fontSize: 10 }}>
                      Thông số xuất
                    </span>
                    <div className="export-grid">
                      <div className="export-field">
                        <label className="export-label" htmlFor="export-resolution">
                          Độ phân giải
                        </label>
                        <select
                          id="export-resolution"
                          className="export-select"
                          value={resolutionH}
                          onChange={(e) => setResolutionH(e.target.value)}
                        >
                          <option value="">Giữ nguyên (như video gốc)</option>
                          <option value="2160">4K — 2160p</option>
                          <option value="1440">2K — 1440p</option>
                          <option value="1080">Full HD — 1080p</option>
                          <option value="720">HD — 720p</option>
                          <option value="480">SD — 480p</option>
                        </select>
                      </div>

                      <div className="export-field">
                        <label className="export-label" htmlFor="export-fps">
                          Tốc độ khung hình
                        </label>
                        <select
                          id="export-fps"
                          className="export-select"
                          value={fps}
                          onChange={(e) => setFps(e.target.value)}
                        >
                          <option value="">Giữ nguyên</option>
                          <option value="24">24 fps</option>
                          <option value="25">25 fps</option>
                          <option value="30">30 fps</option>
                          <option value="50">50 fps</option>
                          <option value="60">60 fps</option>
                        </select>
                      </div>

                      <div className="export-field">
                        <label className="export-label" htmlFor="export-bitrate">
                          Bit rate
                        </label>
                        <select
                          id="export-bitrate"
                          className="export-select"
                          value={bitrateKbps}
                          onChange={(e) => setBitrateKbps(e.target.value)}
                        >
                          <option value="">Đề xuất (theo Chất lượng)</option>
                          <option value="24000">Rất cao — 24 Mbps</option>
                          <option value="16000">Cao — 16 Mbps</option>
                          <option value="8000">Vừa — 8 Mbps</option>
                          <option value="4000">Thấp — 4 Mbps</option>
                        </select>
                      </div>

                      <div className="export-field">
                        <label className="export-label" htmlFor="export-codec">
                          Codec
                        </label>
                        <select
                          id="export-codec"
                          className="export-select"
                          value={codec}
                          onChange={(e) => setCodec(e.target.value as 'h264' | 'hevc')}
                        >
                          <option value="h264">H.264 (mở được trên mọi máy)</option>
                          <option value="hevc">HEVC / H.265 (file nhỏ hơn)</option>
                        </select>
                      </div>

                      <div className="export-field">
                        <label className="export-label" htmlFor="export-encoder-pref">
                          Bộ mã hóa (GPU / CPU)
                        </label>
                        <select
                          id="export-encoder-pref"
                          className="export-select"
                          value={encoderPref}
                          onChange={(e) => setEncoderPref(e.target.value as 'auto' | 'nvenc' | 'qsv' | 'amf' | 'cpu')}
                        >
                          <option value="auto">Tự động (ưu tiên GPU khả dụng)</option>
                          {availableEncoders.map((enc) => (
                            <option key={enc.id} value={enc.id} disabled={!enc.available}>
                              {enc.label}{enc.available ? '' : ' (không khả dụng)'}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="export-field">
                        <label className="export-label" htmlFor="export-format">
                          Định dạng
                        </label>
                        <select
                          id="export-format"
                          className="export-select"
                          value={container}
                          onChange={(e) => setContainer(e.target.value as 'mp4' | 'mov' | 'mkv')}
                        >
                          <option value="mp4">MP4</option>
                          <option value="mov">MOV</option>
                          <option value="mkv">MKV (hỗ trợ softsub ASS giữ style)</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="export-checks" style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: 12 }}>
                    <div className="export-field" style={{ margin: 0 }}>
                      <label className="export-label" htmlFor="export-subtitle-mode">Chế độ phụ đề</label>
                      <select
                        id="export-subtitle-mode"
                        className="export-select"
                        value={subtitleMode}
                        onChange={(e) => setSubtitleMode(e.target.value as 'burn' | 'soft' | 'both' | 'none')}
                      >
                        <option value="burn">Ghi cứng vào video (Hardsub)</option>
                        <option value="soft">Nhúng bật/tắt (Softsub — {container === 'mkv' ? 'ASS' : 'mov_text'})</option>
                        <option value="both">Cả hai (Hardsub + Softsub)</option>
                        <option value="none">Không xuất phụ đề</option>
                      </select>
                    </div>
                    <label className="export-check" style={{ marginTop: 16 }}>
                      <input
                        id="export-burn-overlays"
                        type="checkbox"
                        checked={burnOverlays}
                        onChange={(e) => setBurnOverlays(e.target.checked)}
                      />
                      <span>Ghi lớp phủ</span>
                    </label>
                  </div>
                </>
              )}
            </div>

            <footer id="export-options-footer" className="export-footer">
              <button
                id="export-cancel-options"
                type="button"
                className="export-btn export-btn-secondary"
                onClick={onClose}
              >
                Đóng
              </button>
              <button
                id="export-start-btn"
                type="button"
                className="export-btn export-btn-primary"
                onClick={handleSubmit}
              >
                {isBatchMode ? `Xuất ${batchCount} video` : 'Bắt đầu xuất'}
              </button>
            </footer>
          </>
        ) : (
          <>
            <div id="export-progress-view" className="export-view">
              <div className="export-progress-track">
                <div
                  id="export-progress-fill"
                  className="export-progress-fill"
                  style={{ width: `${Math.min(100, Math.round(exportProgress?.pct || 0))}%` }}
                />
              </div>
              <div className="export-progress-row">
                <span id="export-progress-text">
                  {exportProgress?.stage || (exporting ? 'Đang xuất video…' : 'Hoàn tất')}
                  {' '}
                  ({Math.round(exportProgress?.pct || 0)}%)
                </span>
                <span id="export-speed-text" className="export-progress-meta">
                  fps {exportProgress?.fps || '—'} / speed {exportProgress?.speed || '—'}
                </span>
              </div>
              {donePath && (
                <div id="export-done-view" className="export-done">
                  <div>Xuất video hoàn tất.</div>
                  <div id="export-output-path" className="export-done-path">
                    {donePath}
                  </div>
                </div>
              )}
            </div>

            <footer id="export-progress-footer" className="export-footer">
              {donePath && (
                <button
                  type="button"
                  className="export-btn export-btn-secondary"
                  onClick={() => api.revealInExplorer(dirName(donePath) || donePath).catch(() => {})}
                >
                  Mở thư mục
                </button>
              )}
              <button
                type="button"
                className="export-btn export-btn-secondary"
                onClick={onClose}
              >
                Ẩn
              </button>
              {exporting && (
                <button
                  type="button"
                  className="export-btn export-btn-danger"
                  onClick={onCancelExport}
                >
                  Hủy
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </div>
  );
};
