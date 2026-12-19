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
  ttsVolume: number;
  muteTts: boolean;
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
  isPlaying,
  showSubtitles,
  videoVolume,
  ttsVolume,
  muteTts,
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
  const ttsAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const videoGainRef = useRef<GainNode | null>(null);
  const videoSourceBoundRef = useRef<HTMLVideoElement | null>(null);
  const ttsGainRef = useRef<GainNode | null>(null);
  const ttsSourceBoundRef = useRef<boolean>(false);
  const activeTtsKeyRef = useRef<string | null>(null);

  const segmentsRef = useRef<Segment[]>(segments);
  const videoVolumeRef = useRef<number>(videoVolume);
  const ttsVolumeRef = useRef<number>(ttsVolume);
  const muteTtsRef = useRef<boolean>(muteTts);
  const playbackRateRef = useRef<number>(playbackRate);
  segmentsRef.current = segments;
  videoVolumeRef.current = videoVolume;
  ttsVolumeRef.current = ttsVolume;
  muteTtsRef.current = muteTts;
  playbackRateRef.current = playbackRate;

  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<'select' | 'hand'>('select');
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const srcUrl = useMemo(() => (videoPath ? streamFileUrl(videoPath) : ''), [videoPath]);

  const activeSegment = useMemo(() => {
    return segments.find((s) => currentTime >= s.startTime && currentTime <= s.endTime) || null;
  }, [segments, currentTime]);

  const ensureAudioGraph = () => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const v = videoRef.current;
      if (v && videoSourceBoundRef.current !== v) {
        const src = ctx.createMediaElementSource(v);
        const gain = ctx.createGain();
        gain.gain.value = Math.max(0, videoVolumeRef.current);
        src.connect(gain);
        gain.connect(ctx.destination);
        v.volume = 1;
        videoGainRef.current = gain;
        videoSourceBoundRef.current = v;
      }

      const tts = ttsAudioRef.current;
      if (tts && !ttsSourceBoundRef.current) {
        const src = ctx.createMediaElementSource(tts);
        const gain = ctx.createGain();
        gain.gain.value = muteTtsRef.current ? 0 : Math.max(0, ttsVolumeRef.current);
        src.connect(gain);
        gain.connect(ctx.destination);
        tts.volume = 1;
        ttsGainRef.current = gain;
        ttsSourceBoundRef.current = true;
      }
    } catch {
      // Fallback to native element volume clamping [0..1]
    }
  };

  const applyVideoVolume = (vol: number) => {
    const safeVol = Math.max(0, Number.isFinite(vol) ? vol : 0);
    if (videoGainRef.current) {
      videoGainRef.current.gain.value = safeVol;
      if (videoRef.current) {
        videoRef.current.volume = 1;
        videoRef.current.muted = safeVol === 0;
      }
    } else if (videoRef.current) {
      videoRef.current.volume = Math.min(1, safeVol);
      videoRef.current.muted = safeVol === 0;
    }
  };

  const applyTtsVolume = (vol: number, muted: boolean) => {
    const safeVol = muted ? 0 : Math.max(0, Number.isFinite(vol) ? vol : 0);
    if (ttsGainRef.current) {
      ttsGainRef.current.gain.value = safeVol;
      if (ttsAudioRef.current) {
        ttsAudioRef.current.volume = 1;
        ttsAudioRef.current.muted = safeVol === 0;
      }
    } else if (ttsAudioRef.current) {
      ttsAudioRef.current.volume = Math.min(1, safeVol);
      ttsAudioRef.current.muted = safeVol === 0;
    }
  };

  const stopTtsPlayback = () => {
    const tts = ttsAudioRef.current;
    if (tts && !tts.paused) {
      tts.pause();
    }
    activeTtsKeyRef.current = null;
  };

  const syncTtsToVideo = (t: number, playing: boolean) => {
    const tts = ttsAudioRef.current;
    if (!tts) return;
    if (!playing || muteTtsRef.current || ttsVolumeRef.current <= 0) {
      stopTtsPlayback();
      return;
    }

    const active = segmentsRef.current.find((s) => {
      if (!s.audioPath) return false;
      const start = s.plannedStart ?? s.startTime;
      const dur = s.audioDuration && s.audioDuration > 0 ? s.audioDuration : Math.max(0.2, s.endTime - s.startTime);
      return t >= start && t < start + dur;
    });

    if (!active || !active.audioPath) {
      stopTtsPlayback();
      return;
    }

    const start = active.plannedStart ?? active.startTime;
    const dur = active.audioDuration && active.audioDuration > 0 ? active.audioDuration : Math.max(0.2, active.endTime - active.startTime);
    const key = `${active.id}::${active.audioPath}`;
    const targetOffset = Math.max(0, Math.min(Math.max(0, dur - 0.02), t - start));
    const targetRate = Math.max(0.5, Math.min(2.5, (active.audioTempo || 1) * playbackRateRef.current));

    applyTtsVolume(ttsVolumeRef.current, muteTtsRef.current);

    if (activeTtsKeyRef.current !== key) {
      activeTtsKeyRef.current = key;
      const url = streamFileUrl(active.audioPath);
      if (tts.src !== new URL(url, window.location.href).href) {
        tts.src = url;
      }
      tts.playbackRate = targetRate;
      const seekAndPlay = () => {
        try {
          tts.currentTime = targetOffset;
        } catch {
          // ignore if metadata not ready yet
        }
        tts.play().catch(() => {});
      };
      if (tts.readyState >= 1) {
        seekAndPlay();
      } else {
        tts.addEventListener('loadedmetadata', seekAndPlay, { once: true });
        tts.load();
      }
      return;
    }

    if (Math.abs(tts.playbackRate - targetRate) > 0.01) {
      tts.playbackRate = targetRate;
    }
    if (Math.abs(tts.currentTime - targetOffset) > 0.35) {
      try {
        tts.currentTime = targetOffset;
      } catch {
        // ignore
      }
    }
    if (tts.paused && !tts.ended) {
      tts.play().catch(() => {});
    }
  };

  // Initialize hidden TTS audio element once
  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'auto';
    ttsAudioRef.current = audio;
    return () => {
      audio.pause();
      audio.src = '';
      ttsAudioRef.current = null;
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!videoRef.current || !seekRequest) return;
    if (Number.isFinite(seekRequest.time)) {
      const nextTime = Math.max(0, seekRequest.time);
      videoRef.current.currentTime = nextTime;
      syncTtsToVideo(nextTime, !videoRef.current.paused);
    }
  }, [seekRequest]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || playToggleSeq === 0) return;
    ensureAudioGraph();
    applyVideoVolume(videoVolumeRef.current);
    applyTtsVolume(ttsVolumeRef.current, muteTtsRef.current);
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  }, [playToggleSeq]);

  useEffect(() => {
    applyVideoVolume(videoVolume);
  }, [videoVolume, videoPath]);

  useEffect(() => {
    applyTtsVolume(ttsVolume, muteTts);
    if (muteTts || ttsVolume <= 0) {
      stopTtsPlayback();
    } else if (isPlaying && videoRef.current) {
      syncTtsToVideo(videoRef.current.currentTime, true);
    }
  }, [ttsVolume, muteTts]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = playbackRate;
    if (isPlaying) {
      syncTtsToVideo(v.currentTime, true);
    }
  }, [playbackRate]);

  // Reset TTS playback when video changes or stops
  useEffect(() => {
    if (!isPlaying) {
      stopTtsPlayback();
      return;
    }
    let rafId = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v && !v.paused) {
        onTimeUpdate(v.currentTime);
        syncTtsToVideo(v.currentTime, true);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying]);

  useEffect(() => {
    stopTtsPlayback();
  }, [videoPath]);

  const subText =
    showSubtitles && activeSegment
      ? (activeSegment.dubbingText || activeSegment.subtitleText || activeSegment.translation || activeSegment.text || '').trim()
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
                  ensureAudioGraph();
                  applyVideoVolume(videoVolumeRef.current);
                  applyTtsVolume(ttsVolumeRef.current, muteTtsRef.current);
                  if (v.paused) v.play().catch(() => {});
                  else v.pause();
                }}
                onTimeUpdate={(e) => {
                  const t = e.currentTarget.currentTime;
                  onTimeUpdate(t);
                  if (!e.currentTarget.paused) {
                    syncTtsToVideo(t, true);
                  }
                }}
                onPlay={() => {
                  ensureAudioGraph();
                  applyVideoVolume(videoVolumeRef.current);
                  applyTtsVolume(ttsVolumeRef.current, muteTtsRef.current);
                  onPlayStateChange(true);
                  if (videoRef.current) {
                    syncTtsToVideo(videoRef.current.currentTime, true);
                  }
                }}
                onPause={() => {
                  stopTtsPlayback();
                  onPlayStateChange(false);
                }}
                onEnded={() => {
                  stopTtsPlayback();
                  onPlayStateChange(false);
                }}
                onLoadedMetadata={(e) => {
                  applyVideoVolume(videoVolumeRef.current);
                  e.currentTarget.playbackRate = playbackRateRef.current;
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
