import React, { useEffect, useMemo, useRef, useState } from 'react';
import { streamFileUrl } from '../api';
import type { AspectRatioOption, MediaInfo, Segment } from '../types';

interface PreviewCanvasProps {
  videoPath: string;
  mediaInfo: MediaInfo | null;
  segments: Segment[];
  currentTime: number;
  isPlaying: boolean;
  showSubtitles: boolean;
  videoVolume: number;
  playbackRate: number;
  aspectRatio: AspectRatioOption;
  onChangeAspectRatio: (ar: AspectRatioOption) => void;
  onTimeUpdate: (t: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onDurationDetected: (dur: number) => void;
  onImportVideo: () => void;
  onAddSegmentAtCurrent: () => void;
  seekRequest: { time: number; seq: number } | null;
  playToggleSeq: number;
}

const ASPECT_CLASS: Record<string, string> = {
  original: '',
  '16:9': 'aspect-video',
  '9:16': 'aspect-[9/16]',
  '1:1': 'aspect-square',
  '4:3': 'aspect-[4/3]',
  '3:4': 'aspect-[3/4]',
  '21:9': 'aspect-[21/9]',
  '4:5': 'aspect-[4/5]',
};

export const PreviewCanvas: React.FC<PreviewCanvasProps> = ({
  videoPath,
  mediaInfo,
  segments,
  currentTime,
  showSubtitles,
  videoVolume,
  playbackRate,
  aspectRatio,
  onChangeAspectRatio,
  onTimeUpdate,
  onPlayStateChange,
  onDurationDetected,
  onImportVideo,
  onAddSegmentAtCurrent,
  seekRequest,
  playToggleSeq,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<'select' | 'hand'>('select');
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const srcUrl = useMemo(() => (videoPath ? streamFileUrl(videoPath) : ''), [videoPath]);

  const activeSegment = useMemo(() => {
    return segments.find((s) => currentTime >= s.startTime && currentTime <= s.endTime) || null;
  }, [segments, currentTime]);

  useEffect(() => {
    if (!videoRef.current || !seekRequest) return;
    if (Number.isFinite(seekRequest.time)) {
      videoRef.current.currentTime = Math.max(0, seekRequest.time);
    }
  }, [seekRequest]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || playToggleSeq === 0) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, [playToggleSeq]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = Math.max(0, Math.min(1, videoVolume));
  }, [videoVolume]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = playbackRate;
  }, [playbackRate]);

  const subText =
    showSubtitles && activeSegment
      ? (activeSegment.subtitleText || activeSegment.translation || activeSegment.text || '').trim()
      : '';

  const onStageMouseDown = (e: React.MouseEvent) => {
    if (tool !== 'hand') return;
    dragRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
  };
  const onStageMouseMove = (e: React.MouseEvent) => {
    if (!dragRef.current) return;
    setPan({
      x: dragRef.current.px + (e.clientX - dragRef.current.x),
      y: dragRef.current.py + (e.clientY - dragRef.current.y),
    });
  };
  const onStageMouseUp = () => {
    dragRef.current = null;
  };

  return (
    <main className="canvas-main">
      {/* Canvas Toolbar (1:1 match with dubbing/frontend) */}
      <div className="canvas-toolbar">
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 30,
            height: 30,
            borderRadius: 7,
            color: 'var(--faint)',
          }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            crop
          </span>
        </span>

        <select
          id="ratio-select"
          title="Tỷ lệ khung hình"
          value={aspectRatio}
          onChange={(e) => onChangeAspectRatio(e.target.value as AspectRatioOption)}
        >
          <option value="original">Original</option>
          <option value="16:9">16:9</option>
          <option value="9:16">9:16</option>
          <option value="1:1">1:1</option>
          <option value="4:5">4:5</option>
        </select>

        <span style={{ width: 1, height: 20, background: 'var(--border-2)', margin: '0 3px' }} />

        <button
          id="preview-zoom-out"
          type="button"
          className="canvas-icon-btn"
          title="Thu nhỏ"
          onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            zoom_out
          </span>
        </button>

        <span
          id="preview-zoom-label"
          style={{
            fontFamily: 'var(--mono)',
            fontSize: 11,
            color: 'var(--ink-2)',
            width: 38,
            textAlign: 'center',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {Math.round(zoom * 100)}%
        </span>

        <button
          id="preview-zoom-in"
          type="button"
          className="canvas-icon-btn"
          title="Phóng to"
          onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            zoom_in
          </span>
        </button>

        <button
          id="preview-zoom-reset"
          type="button"
          className="canvas-icon-btn"
          title="Khôi phục 100%"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            fit_screen
          </span>
        </button>

        <div style={{ flex: 1 }} />

        {/* Right tool pill group matching reference */}
        <div className="canvas-tool-pill">
          <button
            id="toolbar-select"
            type="button"
            className={`canvas-tool-btn${tool === 'select' ? ' toolbar-active' : ''}`}
            title="Chọn phần tử"
            onClick={() => setTool('select')}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              arrow_selector_tool
            </span>
          </button>
          <button
            id="toolbar-hand"
            type="button"
            className={`canvas-tool-btn${tool === 'hand' ? ' toolbar-active' : ''}`}
            title="Kéo di chuyển khung nhìn"
            onClick={() => setTool('hand')}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              pan_tool
            </span>
          </button>
          <button
            id="toolbar-text"
            type="button"
            className="canvas-tool-btn"
            title="Thêm câu phụ đề tại playhead"
            disabled={!videoPath}
            onClick={onAddSegmentAtCurrent}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              title
            </span>
          </button>
        </div>
      </div>

      {/* Canvas Area */}
      <div
        id="canvas-area"
        onMouseDown={onStageMouseDown}
        onMouseMove={onStageMouseMove}
        onMouseUp={onStageMouseUp}
        onMouseLeave={onStageMouseUp}
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          overflow: 'hidden',
          background:
            'radial-gradient(circle at center, rgba(226, 180, 81, 0.03) 0%, transparent 65%), var(--canvas-bg)',
          cursor: tool === 'hand' ? 'grab' : 'default',
        }}
      >
        {!videoPath ? (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              padding: '32px 24px',
              border: '1px dashed var(--border-input)',
              borderRadius: 14,
              background: 'rgba(16,16,16,0.65)',
              maxWidth: 380,
              gap: 10,
            }}
          >
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: 12,
                background: 'var(--elev)',
                border: '1px solid var(--border-input)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent)',
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 24 }}>
                video_file
              </span>
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)' }}>
              Chưa có video nào được mở
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.5 }}>
              Nhập video từ máy để bắt đầu nhận dạng giọng nói, dịch AI, tạo giọng đọc và xuất thành phẩm.
            </div>
            <button
              type="button"
              onClick={onImportVideo}
              className="btn--primary"
              style={{ height: 34, padding: '0 16px', fontSize: 12.5, marginTop: 4 }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                folder_open
              </span>
              Nhập video
            </button>
          </div>
        ) : (
          <div
            id="video-preview-wrapper"
            className={`relative group flex items-center justify-center max-w-full max-h-full ${
              ASPECT_CLASS[aspectRatio] || ''
            }`}
            style={{
              width: aspectRatio === 'original' ? 'min(100%, 820px)' : 'auto',
              height: aspectRatio === 'original' ? 'auto' : '100%',
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: dragRef.current ? 'none' : 'transform 0.14s ease',
            }}
          >
            <div
              id="preview-frame"
              style={{
                position: 'relative',
                width: '100%',
                height: '100%',
                background: '#000',
                border: '1px solid #2c2c29',
                borderRadius: 6,
                boxShadow: '0 18px 48px rgba(0,0,0,0.65)',
                overflow: 'hidden',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <video
                ref={videoRef}
                src={srcUrl}
                controls={false}
                onClick={() => {
                  const v = videoRef.current;
                  if (!v || tool === 'hand') return;
                  if (v.paused) v.play().catch(() => {});
                  else v.pause();
                }}
                onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime)}
                onPlay={() => onPlayStateChange(true)}
                onPause={() => onPlayStateChange(false)}
                onEnded={() => onPlayStateChange(false)}
                onLoadedMetadata={(e) => {
                  if (Number.isFinite(e.currentTarget.duration)) {
                    onDurationDetected(e.currentTarget.duration);
                  }
                }}
                style={{
                  maxWidth: '100%',
                  maxHeight: '100%',
                  width: aspectRatio === 'original' ? '100%' : '100%',
                  height: aspectRatio === 'original' ? 'auto' : '100%',
                  objectFit: aspectRatio === 'original' ? 'contain' : 'cover',
                  display: 'block',
                  cursor: tool === 'hand' ? 'grab' : 'pointer',
                }}
              />

              {/* Live Subtitle Overlay */}
              {subText && (
                <div
                  style={{
                    position: 'absolute',
                    left: '5%',
                    right: '5%',
                    bottom: '8%',
                    display: 'flex',
                    justifyContent: 'center',
                    pointerEvents: 'none',
                    zIndex: 10,
                  }}
                >
                  <div
                    style={{
                      fontFamily: activeSegment?.fontFamily || 'Manrope, Arial, sans-serif',
                      fontSize: Math.max(12, Math.round((activeSegment?.fontSize || 30) * 0.62)),
                      color: activeSegment?.fontColor || '#FFFFFF',
                      background:
                        activeSegment?.captionStyle === 'outline'
                          ? 'transparent'
                          : `rgba(0, 0, 0, ${activeSegment?.bgOpacity ?? 0.68})`,
                      textShadow:
                        activeSegment?.captionStyle === 'outline'
                          ? '-1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000, 0 2px 6px rgba(0,0,0,0.85)'
                          : '0 1px 3px rgba(0,0,0,0.65)',
                      padding: activeSegment?.captionStyle === 'outline' ? '2px 6px' : '5px 12px',
                      borderRadius: 6,
                      textAlign: 'center',
                      lineHeight: 1.35,
                      fontWeight: 600,
                      maxWidth: '100%',
                      wordBreak: 'break-word',
                    }}
                  >
                    {subText}
                  </div>
                </div>
              )}

              {/* Subtle resolution chip on hover */}
              {mediaInfo && mediaInfo.width > 0 && (
                <div
                  className="opacity-0 group-hover:opacity-100 transition-opacity"
                  style={{
                    position: 'absolute',
                    top: 8,
                    left: 8,
                    padding: '2px 7px',
                    borderRadius: 5,
                    background: 'rgba(10,10,10,0.78)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    fontFamily: 'var(--mono)',
                    fontSize: 10,
                    color: 'var(--ink-2)',
                    pointerEvents: 'none',
                  }}
                >
                  {mediaInfo.width}×{mediaInfo.height} · {mediaInfo.fps ? `${Math.round(mediaInfo.fps)}fps` : '—'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
};
