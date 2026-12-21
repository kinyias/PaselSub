import React, { useEffect, useMemo, useRef, useState } from 'react';
import { streamFileUrl, api } from '../api';
import { ensureSubtitleFontLoaded } from '../subtitleFonts';
import { getActiveSubtitlePage } from '../utils';
import type {
  AspectRatioOption,
  BatchQueueItem,
  BlurStyle,
  MediaInfo,
  OcrSettings,
  OcrStatus,
  OverlayItem,
  Segment,
  TaskProgressState,
} from '../types';
import { baseName } from '../utils';
import { BlurOverlayPreview } from './BlurOverlayPreview';
import { OcrToolPanel, type OcrPanelStatusMessage } from './OcrToolPanel';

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
  onUpdateSubtitlePosition?: (subX: number, subY: number) => void;
  overlays?: OverlayItem[];
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string | null) => void;
  onAddOverlay?: (type: 'text' | 'rect' | 'blur', blurStyle?: BlurStyle) => void;
  onAddImageOverlay?: () => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayItem>) => void;
  onInsertOcrOverlays?: (
    text: string,
    roi: { x: number; y: number; width: number; height: number } | null,
    withBlur: boolean,
  ) => void;
  taskProgress?: TaskProgressState | null;
  onDismissTaskProgress?: () => void;
  seekRequest: { time: number; seq: number } | null;
  playToggleSeq: number;
  // Batch indicators
  batchIsSample?: boolean;
  batchSwitchingPath?: string | null;
  batchItemStatus?: BatchQueueItem | null;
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
  onUpdateSubtitlePosition,
  overlays = [],
  selectedOverlayId = null,
  onSelectOverlay,
  onAddOverlay,
  onAddImageOverlay,
  onUpdateOverlay,
  onInsertOcrOverlays,
  taskProgress,
  onDismissTaskProgress,
  seekRequest,
  playToggleSeq,
  batchIsSample = false,
  batchSwitchingPath = null,
  batchItemStatus = null,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const subDragRef = useRef<{
    pointerId: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [draggingSub, setDraggingSub] = useState(false);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const [snapGuides, setSnapGuides] = useState<{ v: boolean; h: boolean }>({ v: false, h: false });
  const ttsPoolRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const ttsBoundSetRef = useRef<WeakSet<HTMLAudioElement>>(new WeakSet());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const videoGainRef = useRef<GainNode | null>(null);
  const videoSourceBoundRef = useRef<HTMLVideoElement | null>(null);
  const ttsGainRef = useRef<GainNode | null>(null);
  const activeTtsKeyRef = useRef<string | null>(null);
  const lastUiSyncRef = useRef<number>(0);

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
  const [blurMenuOpen, setBlurMenuOpen] = useState(false);
  const blurMenuWrapRef = useRef<HTMLDivElement | null>(null);

  // OCR tool state (RapidOCR PP-OCRv6 & Vision AI)
  const [ocrPanelOpen, setOcrPanelOpen] = useState(false);
  const [ocrDrawMode, setOcrDrawMode] = useState(false);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrStatus, setOcrStatus] = useState<OcrStatus | null>(null);
  const [ocrSettings, setOcrSettings] = useState<OcrSettings>({
    engine: 'rapidocr',
    rapidocrModelSize: 'small',
    visionProvider: 'auto',
    visionModel: '',
    autoTranslate: true,
    targetLang: 'vi',
    sourceLang: 'auto',
  });
  const [ocrMessage, setOcrMessage] = useState<OcrPanelStatusMessage | null>(null);
  const [ocrCropPreview, setOcrCropPreview] = useState('');
  const [ocrResultMeta, setOcrResultMeta] = useState('');
  const [ocrOriginalText, setOcrOriginalText] = useState('');
  const [ocrTranslatedText, setOcrTranslatedText] = useState('');
  const [ocrHasResult, setOcrHasResult] = useState(false);
  const [ocrSelRect, setOcrSelRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const ocrDragStartRef = useRef<{ x: number; y: number } | null>(null);
  const ocrLastRoiPctRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const ocrSettingsTimerRef = useRef<number | null>(null);
  const ovDragRef = useRef<{
    id: string;
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    frameW: number;
    frameH: number;
  } | null>(null);
  const dragRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  useEffect(() => {
    if (!blurMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (blurMenuWrapRef.current && !blurMenuWrapRef.current.contains(e.target as Node)) {
        setBlurMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [blurMenuOpen]);

  const refreshOcrStatus = async () => {
    try {
      const st = await api.getOcrStatus();
      setOcrStatus(st);
      if (st.settings) setOcrSettings(st.settings);
    } catch {
      // Backend might be restarting or offline
    }
  };

  useEffect(() => {
    if (!ocrPanelOpen) return;
    refreshOcrStatus();
  }, [ocrPanelOpen]);

  useEffect(() => {
    if (!ocrPanelOpen && !ocrDrawMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (ocrDrawMode) {
        setOcrDrawMode(false);
        setOcrSelRect(null);
        ocrDragStartRef.current = null;
        e.preventDefault();
      } else if (ocrPanelOpen) {
        setOcrPanelOpen(false);
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ocrPanelOpen, ocrDrawMode]);

  const handleUpdateOcrSettings = (patch: Partial<OcrSettings>) => {
    setOcrSettings((prev) => ({ ...prev, ...patch }));
    const immediate = !('visionModel' in patch);
    if (immediate) {
      api.updateOcrSettings(patch).catch(() => {});
    } else {
      if (ocrSettingsTimerRef.current) window.clearTimeout(ocrSettingsTimerRef.current);
      ocrSettingsTimerRef.current = window.setTimeout(() => {
        api.updateOcrSettings(patch).catch(() => {});
      }, 450);
    }
  };

  const cropVideoForOcr = (selInFrame: { x: number; y: number; w: number; h: number } | null) => {
    const video = videoRef.current;
    const frame = previewFrameRef.current;
    if (!video || !frame || !video.videoWidth || !video.videoHeight) {
      throw new Error('Hãy mở video trước khi quét OCR.');
    }
    const frameRect = frame.getBoundingClientRect();
    if (frameRect.width < 1 || frameRect.height < 1) {
      throw new Error('Khung preview chưa sẵn sàng.');
    }

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const videoAspect = vw / vh;
    const frameAspect = frameRect.width / frameRect.height;

    const rx = selInFrame ? selInFrame.x : 0;
    const ry = selInFrame ? selInFrame.y : 0;
    const rw = selInFrame ? selInFrame.w : frameRect.width;
    const rh = selInFrame ? selInFrame.h : frameRect.height;

    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    let roiPct = { x: 0, y: 0, width: 100, height: 100 };

    if (aspectRatio === 'original') {
      // object-fit: contain — compute actual rendered video rect inside frame
      let renderW: number;
      let renderH: number;
      let offX: number;
      let offY: number;
      if (videoAspect > frameAspect) {
        renderW = frameRect.width;
        renderH = renderW / videoAspect;
        offX = 0;
        offY = (frameRect.height - renderH) / 2;
      } else {
        renderH = frameRect.height;
        renderW = renderH * videoAspect;
        offX = (frameRect.width - renderW) / 2;
        offY = 0;
      }
      const ix1 = Math.max(rx, offX);
      const iy1 = Math.max(ry, offY);
      const ix2 = Math.min(rx + rw, offX + renderW);
      const iy2 = Math.min(ry + rh, offY + renderH);
      const iw = ix2 - ix1;
      const ih = iy2 - iy1;
      if (iw < 6 || ih < 6) {
        throw new Error('Vùng chọn nằm ngoài khung hình video hoặc quá nhỏ.');
      }
      sx = Math.max(0, Math.round(((ix1 - offX) / renderW) * vw));
      sy = Math.max(0, Math.round(((iy1 - offY) / renderH) * vh));
      sw = Math.min(vw - sx, Math.max(1, Math.round((iw / renderW) * vw)));
      sh = Math.min(vh - sy, Math.max(1, Math.round((ih / renderH) * vh)));
      roiPct = {
        x: Number(((ix1 / frameRect.width) * 100).toFixed(2)),
        y: Number(((iy1 / frameRect.height) * 100).toFixed(2)),
        width: Number(((iw / frameRect.width) * 100).toFixed(2)),
        height: Number(((ih / frameRect.height) * 100).toFixed(2)),
      };
    } else {
      // object-fit: cover — video fills frame completely and may be cropped at edges
      let renderW: number;
      let renderH: number;
      let offX: number;
      let offY: number;
      if (videoAspect > frameAspect) {
        renderH = frameRect.height;
        renderW = renderH * videoAspect;
        offX = (frameRect.width - renderW) / 2;
        offY = 0;
      } else {
        renderW = frameRect.width;
        renderH = renderW / videoAspect;
        offX = 0;
        offY = (frameRect.height - renderH) / 2;
      }
      const ix1 = Math.max(0, rx);
      const iy1 = Math.max(0, ry);
      const ix2 = Math.min(frameRect.width, rx + rw);
      const iy2 = Math.min(frameRect.height, ry + rh);
      const iw = ix2 - ix1;
      const ih = iy2 - iy1;
      if (iw < 6 || ih < 6) {
        throw new Error('Vùng chọn quá nhỏ.');
      }
      sx = Math.max(0, Math.min(vw - 1, Math.round(((ix1 - offX) / renderW) * vw)));
      sy = Math.max(0, Math.min(vh - 1, Math.round(((iy1 - offY) / renderH) * vh)));
      sw = Math.max(1, Math.min(vw - sx, Math.round((iw / renderW) * vw)));
      sh = Math.max(1, Math.min(vh - sy, Math.round((ih / renderH) * vh)));
      roiPct = {
        x: Number(((ix1 / frameRect.width) * 100).toFixed(2)),
        y: Number(((iy1 / frameRect.height) * 100).toFixed(2)),
        width: Number(((iw / frameRect.width) * 100).toFixed(2)),
        height: Number(((ih / frameRect.height) * 100).toFixed(2)),
      };
    }

    ocrLastRoiPctRef.current = selInFrame ? roiPct : { x: 10, y: 12, width: 80, height: 18 };

    const minSide = Math.min(sw, sh);
    const maxSide = Math.max(sw, sh);
    let scale = 1;
    if (minSide < 64) {
      scale = Math.min(2.5, 96 / Math.max(1, minSide));
    } else if (maxSide > 1920) {
      scale = 1920 / maxSide;
    }

    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));
    const off = document.createElement('canvas');
    off.width = outW;
    off.height = outH;
    const ctx = off.getContext('2d');
    if (!ctx) throw new Error('Không tạo được canvas cắt ảnh OCR.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);

    const isLargeFull = !selInFrame && maxSide > 1280;
    return isLargeFull ? off.toDataURL('image/jpeg', 0.94) : off.toDataURL('image/png');
  };

  const runOcrExtract = async (selInFrame: { x: number; y: number; w: number; h: number } | null) => {
    let dataUrl = '';
    try {
      dataUrl = cropVideoForOcr(selInFrame);
    } catch (err) {
      setOcrMessage({ mode: 'error', text: err instanceof Error ? err.message : String(err) });
      return;
    }

    setOcrCropPreview(dataUrl);
    setOcrHasResult(true);
    setOcrBusy(true);
    const engLabel =
      ocrSettings.engine === 'vision'
        ? `Vision AI${ocrSettings.visionModel ? ` (${ocrSettings.visionModel})` : ''}`
        : `PP-OCRv6 ${ocrSettings.rapidocrModelSize}`;
    setOcrMessage({
      mode: 'loading',
      text: `${ocrSettings.autoTranslate ? 'Đang nhận diện & dịch' : 'Đang nhận diện'} bằng ${engLabel}…`,
    });

    try {
      const res = await api.extractOcr({
        imageBase64: dataUrl,
        engine: ocrSettings.engine,
        modelSize: ocrSettings.rapidocrModelSize,
        autoTranslate: ocrSettings.autoTranslate,
        targetLang: ocrSettings.targetLang,
        sourceLang: ocrSettings.sourceLang,
        visionProvider: ocrSettings.visionProvider,
        visionModel: ocrSettings.visionModel,
      });
      setOcrOriginalText(res.text || '');
      setOcrTranslatedText(res.translated || '');

      if (res.engine === 'rapidocr' && res.modelSize) {
        setOcrStatus((prev) => {
          if (!prev) return prev;
          const sz = res.modelSize as 'tiny' | 'small' | 'medium';
          if (prev.loadedSizes.includes(sz)) return prev;
          return { ...prev, loadedSizes: [...prev.loadedSizes, sz] };
        });
      }

      const ms = Number(res.elapsedMs || 0);
      const timeStr = ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
      setOcrResultMeta(`${res.model || res.engine} · ${timeStr}`);

      if (!res.text?.trim()) {
        setOcrMessage({ mode: 'info', text: 'Không phát hiện chữ trong vùng đã chọn.' });
      } else if (res.translateError) {
        setOcrMessage({ mode: 'error', text: `Đã lấy text nhưng lỗi dịch: ${res.translateError}` });
      } else {
        setOcrMessage({ mode: 'ok', text: `Hoàn tất trong ${timeStr}.` });
      }
    } catch (err) {
      setOcrMessage({
        mode: 'error',
        text: `Lỗi OCR: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setOcrBusy(false);
    }
  };

  const handleOcrPreload = async (size: 'tiny' | 'small' | 'medium') => {
    setOcrBusy(true);
    setOcrMessage({ mode: 'loading', text: `Đang tải trước model PP-OCRv6 (${size})…` });
    try {
      const res = await api.preloadOcr(size);
      setOcrStatus((prev) => (prev ? { ...prev, loadedSizes: res.loadedSizes } : prev));
      const ms = Number(res.elapsedMs || 0);
      setOcrMessage({
        mode: 'ok',
        text: `Đã nạp sẵn PP-OCRv6 ${size} (${ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`}).`,
      });
    } catch (err) {
      setOcrMessage({
        mode: 'error',
        text: `Lỗi tải model: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setOcrBusy(false);
    }
  };

  const handleOcrManualTranslate = async () => {
    const text = ocrOriginalText.trim();
    if (!text) {
      setOcrMessage({ mode: 'error', text: 'Chưa có text gốc để dịch.' });
      return;
    }
    setOcrBusy(true);
    setOcrMessage({ mode: 'loading', text: 'Đang dịch văn bản OCR…' });
    try {
      const res = await api.translateOcr({
        text,
        targetLang: ocrSettings.targetLang,
        sourceLang: ocrSettings.sourceLang,
        visionProvider: ocrSettings.visionProvider,
        visionModel: ocrSettings.visionModel,
      });
      setOcrTranslatedText(res.translated || '');
      setOcrMessage({ mode: 'ok', text: `Đã dịch (${res.elapsedMs || 0}ms).` });
    } catch (err) {
      setOcrMessage({
        mode: 'error',
        text: `Lỗi dịch: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setOcrBusy(false);
    }
  };

  const handleOcrCopy = async (text: string, label: string) => {
    if (!text) {
      setOcrMessage({ mode: 'info', text: `Không có ${label} để copy.` });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setOcrMessage({ mode: 'ok', text: `Đã copy ${label}.` });
    } catch {
      setOcrMessage({ mode: 'error', text: 'Không thể copy tự động trên trình duyệt.' });
    }
  };

  const handleOcrInsert = (withBlur: boolean) => {
    const text = (ocrTranslatedText.trim() || ocrOriginalText.trim());
    if (!text) {
      setOcrMessage({ mode: 'error', text: 'Chưa có văn bản để chèn vào video.' });
      return;
    }
    setOcrDrawMode(false);
    onInsertOcrOverlays?.(text, ocrLastRoiPctRef.current, withBlur);
    setOcrMessage({
      mode: 'ok',
      text: withBlur ? 'Đã chèn vùng che mờ + lớp chữ.' : 'Đã chèn lớp chữ lên video.',
    });
  };

  const activeOverlays = useMemo(() => {
    return [...overlays]
      .filter(
        (ov) =>
          ov &&
          ov.visible !== false &&
          currentTime >= (ov.startTime ?? 0) &&
          currentTime <= (ov.endTime ?? 99999),
      )
      .sort((a, b) => (a.layer || 1) - (b.layer || 1));
  }, [overlays, currentTime]);

  const beginOverlayDrag = (
    e: React.PointerEvent,
    ov: OverlayItem,
    mode: 'move' | 'resize',
  ) => {
    if (tool === 'hand' || !onUpdateOverlay) return;
    e.stopPropagation();
    const frame = previewFrameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    onSelectOverlay?.(ov.id);
    ovDragRef.current = {
      id: ov.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origX: ov.x,
      origY: ov.y,
      origW: ov.width,
      origH: ov.height,
      frameW: rect.width,
      frameH: rect.height,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const moveOverlayDrag = (e: React.PointerEvent) => {
    const d = ovDragRef.current;
    if (!d || !onUpdateOverlay) return;
    e.stopPropagation();
    const dxPct = ((e.clientX - d.startX) / d.frameW) * 100;
    const dyPct = ((e.clientY - d.startY) / d.frameH) * 100;
    if (d.mode === 'move') {
      let nx = Math.max(0, Math.min(100 - d.origW, d.origX + dxPct));
      let ny = Math.max(0, Math.min(100 - d.origH, d.origY + dyPct));
      const snapPct = SNAP_THRESHOLD * 100;
      const centerX = nx + d.origW / 2;
      const centerY = ny + d.origH / 2;
      const snapV = Math.abs(centerX - 50) < snapPct;
      const snapH = Math.abs(centerY - 50) < snapPct;
      if (snapV) nx = 50 - d.origW / 2;
      if (snapH) ny = 50 - d.origH / 2;
      setSnapGuides({ v: snapV, h: snapH });
      onUpdateOverlay(d.id, { x: Number(nx.toFixed(2)), y: Number(ny.toFixed(2)) });
    } else {
      const nw = Math.max(3, Math.min(100 - d.origX, Number((d.origW + dxPct).toFixed(2))));
      const nh = Math.max(3, Math.min(100 - d.origY, Number((d.origH + dyPct).toFixed(2))));
      setSnapGuides({ v: false, h: false });
      onUpdateOverlay(d.id, { width: nw, height: nh });
    }
  };

  const endOverlayDrag = (e: React.PointerEvent) => {
    if (!ovDragRef.current) return;
    ovDragRef.current = null;
    setSnapGuides({ v: false, h: false });
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };
  const canvasAreaRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    setVideoDims({ w: 0, h: 0 });
  }, [videoPath]);

  useEffect(() => {
    const el = canvasAreaRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(0, el.clientWidth - 32);
      const h = Math.max(0, el.clientHeight - 32);
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const effectiveRatio = useMemo(() => {
    if (aspectRatio !== 'original') {
      const [rw, rh] = aspectRatio.split(':').map(Number);
      if (rw > 0 && rh > 0) return rw / rh;
    }
    if (mediaInfo && mediaInfo.width > 0 && mediaInfo.height > 0) {
      return mediaInfo.width / mediaInfo.height;
    }
    if (videoDims.w > 0 && videoDims.h > 0) {
      return videoDims.w / videoDims.h;
    }
    return null;
  }, [aspectRatio, mediaInfo, videoDims]);

  const wrapperSizeStyle = useMemo<React.CSSProperties>(() => {
    if (effectiveRatio && stageSize.w > 0 && stageSize.h > 0) {
      const stageRatio = stageSize.w / stageSize.h;
      if (stageRatio > effectiveRatio) {
        const h = stageSize.h;
        return { width: Math.round(h * effectiveRatio), height: Math.round(h) };
      }
      const w = stageSize.w;
      return { width: Math.round(w), height: Math.round(w / effectiveRatio) };
    }
    if (effectiveRatio) {
      return effectiveRatio < 1
        ? { height: '100%', width: 'auto', aspectRatio: String(effectiveRatio) }
        : { width: '100%', height: 'auto', aspectRatio: String(effectiveRatio) };
    }
    return { width: 'min(100%, 820px)', height: 'auto' };
  }, [effectiveRatio, stageSize]);

  const srcUrl = useMemo(() => (videoPath ? streamFileUrl(videoPath) : ''), [videoPath]);

  const activeSegment = useMemo(() => {
    return segments.find((s) => currentTime >= s.startTime && currentTime <= s.endTime) || null;
  }, [segments, currentTime]);

  const bindTtsElement = (el: HTMLAudioElement) => {
    const ctx = audioCtxRef.current;
    const gain = ttsGainRef.current;
    if (!ctx || !gain || ttsBoundSetRef.current.has(el)) return;
    try {
      const src = ctx.createMediaElementSource(el);
      src.connect(gain);
      el.volume = 1;
      ttsBoundSetRef.current.add(el);
    } catch {
      // Fallback to native element volume
    }
  };

  const getOrCreateTtsEl = (key: string, audioPath: string): HTMLAudioElement => {
    const pool = ttsPoolRef.current;
    let el = pool.get(key);
    if (!el) {
      el = new Audio();
      el.preload = 'auto';
      el.src = streamFileUrl(audioPath);
      if ('preservesPitch' in el) {
        (el as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
      }
      el.load();
      pool.set(key, el);
    }
    bindTtsElement(el);
    return el;
  };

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

      if (!ttsGainRef.current) {
        const gain = ctx.createGain();
        gain.gain.value = muteTtsRef.current ? 0 : Math.max(0, ttsVolumeRef.current);
        gain.connect(ctx.destination);
        ttsGainRef.current = gain;
      }

      // Bind any already-preloaded TTS elements to the shared GainNode
      ttsPoolRef.current.forEach((el) => bindTtsElement(el));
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
      ttsPoolRef.current.forEach((el) => {
        el.volume = 1;
        el.muted = safeVol === 0;
      });
    } else {
      ttsPoolRef.current.forEach((el) => {
        el.volume = Math.min(1, safeVol);
        el.muted = safeVol === 0;
      });
    }
  };

  const stopTtsPlayback = () => {
    const prevKey = activeTtsKeyRef.current;
    if (prevKey) {
      const prevEl = ttsPoolRef.current.get(prevKey);
      if (prevEl && !prevEl.paused) {
        prevEl.pause();
      }
    }
    ttsPoolRef.current.forEach((el) => {
      if (!el.paused) el.pause();
    });
    activeTtsKeyRef.current = null;
  };

  const clearTtsPool = () => {
    ttsPoolRef.current.forEach((el) => {
      el.pause();
      el.src = '';
    });
    ttsPoolRef.current.clear();
    activeTtsKeyRef.current = null;
  };

  const syncTtsToVideo = (t: number, playing: boolean) => {
    const v = videoRef.current;
    if (!playing || muteTtsRef.current || ttsVolumeRef.current <= 0) {
      stopTtsPlayback();
      if (v && Math.abs(v.playbackRate - playbackRateRef.current) > 0.01) {
        v.playbackRate = playbackRateRef.current;
      }
      return;
    }

    // Build sorted list of playable TTS windows using the same timing plan fields as export.
    const playable = segmentsRef.current
      .filter((s) => Boolean(s.audioPath))
      .map((s) => {
        const start = s.plannedStart ?? s.startTime;
        const rawDur =
          s.audioDuration && s.audioDuration > 0
            ? s.audioDuration
            : Math.max(0.2, s.endTime - s.startTime);
        const tempo = s.audioTempo && s.audioTempo > 0 ? s.audioTempo : 1;
        const effDur = rawDur / tempo;
        return { seg: s, start, rawDur, tempo, effDur, key: `${s.id}::${s.audioPath}` };
      })
      .sort((a, b) => a.start - b.start);

    // Preload current + next 4 upcoming clips so transitions have zero network/decode gap.
    const nextIdx = playable.findIndex((p) => p.start + p.effDur > t);
    if (nextIdx >= 0) {
      for (let j = nextIdx; j < Math.min(playable.length, nextIdx + 5); j += 1) {
        const p = playable[j];
        if (p.seg.audioPath) {
          getOrCreateTtsEl(p.key, p.seg.audioPath);
        }
      }
    }

    // Clamp each segment's end to the next segment's start so a previous line
    // never runs over and swallows the beginning of the next line.
    let active: (typeof playable)[number] | null = null;
    for (let i = 0; i < playable.length; i += 1) {
      const cur = playable[i];
      const next = playable[i + 1];
      const end = next ? Math.min(cur.start + cur.effDur, next.start) : cur.start + cur.effDur;
      if (t >= cur.start && t < end) {
        active = cur;
      }
    }

    if (!active || !active.seg.audioPath) {
      stopTtsPlayback();
      if (v && Math.abs(v.playbackRate - playbackRateRef.current) > 0.01) {
        v.playbackRate = playbackRateRef.current;
      }
      return;
    }

    // Match exported video slowdown factor for this cluster if provided by timing plan
    const vSpeed =
      active.seg.videoSpeed && active.seg.videoSpeed > 0.2 && active.seg.videoSpeed < 2
        ? active.seg.videoSpeed
        : 1;
    const targetVideoRate = Math.max(0.25, Math.min(3, playbackRateRef.current * vSpeed));
    if (v && Math.abs(v.playbackRate - targetVideoRate) > 0.02) {
      v.playbackRate = targetVideoRate;
    }

    const tts = getOrCreateTtsEl(active.key, active.seg.audioPath);
    const targetOffset = Math.max(
      0,
      Math.min(Math.max(0, active.rawDur - 0.02), (t - active.start) * active.tempo),
    );
    const targetRate = Math.max(0.5, Math.min(2.5, active.tempo * playbackRateRef.current));

    applyTtsVolume(ttsVolumeRef.current, muteTtsRef.current);

    if (activeTtsKeyRef.current !== active.key) {
      // Stop only the previously active clip
      if (activeTtsKeyRef.current) {
        const prevEl = ttsPoolRef.current.get(activeTtsKeyRef.current);
        if (prevEl && !prevEl.paused) prevEl.pause();
      }
      activeTtsKeyRef.current = active.key;
      tts.playbackRate = targetRate;
      const playNow = () => {
        try {
          tts.currentTime = targetOffset;
        } catch {
          // ignore if metadata not ready
        }
        tts.play().catch(() => {});
      };
      if (tts.readyState >= 1) {
        playNow();
      } else {
        tts.addEventListener('loadedmetadata', playNow, { once: true });
      }
      return;
    }

    if (Math.abs(tts.playbackRate - targetRate) > 0.01) {
      tts.playbackRate = targetRate;
    }
    if (Math.abs(tts.currentTime - targetOffset) > 0.55) {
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

  // Cleanup pooled audio elements and AudioContext on unmount
  useEffect(() => {
    return () => {
      clearTtsPool();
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
    const tick = (now: number) => {
      const v = videoRef.current;
      if (v && !v.paused) {
        syncTtsToVideo(v.currentTime, true);
        // Throttle React UI time updates (~13fps) to avoid full-app 60fps re-render jank.
        if (now - lastUiSyncRef.current >= 75) {
          lastUiSyncRef.current = now;
          onTimeUpdate(v.currentTime);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying]);

  useEffect(() => {
    clearTtsPool();
  }, [videoPath]);

  const subLines = useMemo(() => {
    if (!showSubtitles || !activeSegment) return [];
    const raw = (
      activeSegment.dubbingText ||
      activeSegment.subtitleText ||
      activeSegment.translation ||
      activeSegment.text ||
      ''
    ).trim();
    return getActiveSubtitlePage(
      raw,
      activeSegment.startTime,
      activeSegment.endTime,
      currentTime,
      activeSegment.wordsPerLine,
      activeSegment.linesPerSegment,
    );
  }, [showSubtitles, activeSegment, currentTime]);

  useEffect(() => {
    ensureSubtitleFontLoaded(activeSegment?.fontFamily || 'Manrope');
  }, [activeSegment?.fontFamily]);

  useEffect(() => {
    activeOverlays.forEach((ov) => {
      if (ov.type === 'text') {
        ensureSubtitleFontLoaded(ov.fontFamily || 'Manrope');
      }
    });
  }, [activeOverlays]);

  const curSubX = dragPos?.x ?? activeSegment?.subX ?? 0.5;
  const curSubY = dragPos?.y ?? activeSegment?.subY ?? 0.86;

  const SNAP_THRESHOLD = 0.025;
  const computeSnappedPos = (clientX: number, clientY: number, offsetX = 0, offsetY = 0) => {
    const frame = previewFrameRef.current;
    if (!frame) return null;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    let nx = (clientX - offsetX - rect.left) / rect.width;
    let ny = (clientY - offsetY - rect.top) / rect.height;
    nx = Math.max(0.06, Math.min(0.94, nx));
    ny = Math.max(0.06, Math.min(0.94, ny));
    const snapV = Math.abs(nx - 0.5) < SNAP_THRESHOLD;
    const snapH = Math.abs(ny - 0.5) < SNAP_THRESHOLD;
    if (snapV) nx = 0.5;
    if (snapH) ny = 0.5;
    return { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)), snapV, snapH };
  };

  const handleSubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tool !== 'select' || !activeSegment) return;
    e.stopPropagation();
    const boxRect = e.currentTarget.getBoundingClientRect();
    const offsetX = e.clientX - (boxRect.left + boxRect.width / 2);
    const offsetY = e.clientY - (boxRect.top + boxRect.height / 2);
    e.currentTarget.setPointerCapture(e.pointerId);
    subDragRef.current = { pointerId: e.pointerId, offsetX, offsetY };
    setDraggingSub(true);
    const snapped = computeSnappedPos(e.clientX, e.clientY, offsetX, offsetY);
    if (snapped) {
      setDragPos({ x: snapped.x, y: snapped.y });
      setSnapGuides({ v: snapped.snapV, h: snapped.snapH });
    }
  };

  const handleSubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!subDragRef.current || subDragRef.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const { offsetX, offsetY } = subDragRef.current;
    const snapped = computeSnappedPos(e.clientX, e.clientY, offsetX, offsetY);
    if (!snapped) return;
    setDragPos({ x: snapped.x, y: snapped.y });
    setSnapGuides({ v: snapped.snapV, h: snapped.snapH });
  };

  const handleSubPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!subDragRef.current || subDragRef.current.pointerId !== e.pointerId) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const { offsetX, offsetY } = subDragRef.current;
    const snapped = computeSnappedPos(e.clientX, e.clientY, offsetX, offsetY);
    subDragRef.current = null;
    setDraggingSub(false);
    setSnapGuides({ v: false, h: false });
    if (snapped && onUpdateSubtitlePosition) {
      onUpdateSubtitlePosition(snapped.x, snapped.y);
    }
    setDragPos(null);
  };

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
            onClick={() => {
              setTool('select');
              setOcrDrawMode(false);
              setOcrSelRect(null);
            }}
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
            onClick={() => {
              setTool('hand');
              setOcrDrawMode(false);
              setOcrSelRect(null);
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              pan_tool
            </span>
          </button>
          <button
            id="toolbar-text"
            type="button"
            className="canvas-tool-btn"
            title="Thêm lớp chữ"
            disabled={!videoPath}
            onClick={() => {
              setOcrDrawMode(false);
              if (onAddOverlay) onAddOverlay('text');
              else onAddSegmentAtCurrent();
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              title
            </span>
          </button>

          <div ref={blurMenuWrapRef} style={{ position: 'relative', display: 'inline-flex' }}>
            <button
              id="toolbar-blur"
              type="button"
              className={`canvas-tool-btn${blurMenuOpen ? ' toolbar-active' : ''}`}
              title="Thêm vùng làm mờ"
              disabled={!videoPath}
              onClick={() => setBlurMenuOpen((v) => !v)}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                blur_on
              </span>
            </button>
            {blurMenuOpen && (
              <div
                id="blur-style-menu"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 6px)',
                  width: 214,
                  background: 'rgba(18, 18, 17, 0.96)',
                  border: '1px solid var(--border-2)',
                  borderRadius: 10,
                  padding: 6,
                  boxShadow: 'var(--shadow-2)',
                  backdropFilter: 'blur(12px)',
                  zIndex: 50,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                }}
              >
                {(
                  [
                    { key: 'gaussian', icon: 'blur_on', title: 'Gaussian Blur', sub: 'Làm mờ mịn tự nhiên' },
                    { key: 'pixelate', icon: 'grid_on', title: 'Pixelate / Mosaic', sub: 'Làm mờ ô vuông' },
                    { key: 'blurStrip', icon: 'blur_linear', title: 'Blur Strip', sub: 'Gaussian + phủ tối' },
                    { key: 'frostedGlass', icon: 'grain', title: 'Frosted Glass', sub: 'Kính mờ có nhiễu hạt' },
                    { key: 'removeLogo', icon: 'auto_fix_high', title: 'Xóa Logo', sub: 'Delogo hòa nền' },
                    { key: 'removeSubtitle', icon: 'subtitles_off', title: 'Xóa Phụ Đề', sub: 'Che vùng phụ đề gốc' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setBlurMenuOpen(false);
                      onAddOverlay?.('blur', opt.key);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 9,
                      width: '100%',
                      padding: '7px 8px',
                      borderRadius: 7,
                      border: 'none',
                      background: 'transparent',
                      color: 'var(--ink)',
                      cursor: 'pointer',
                      textAlign: 'left',
                    }}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.background = 'var(--elev)';
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = 'transparent';
                    }}
                  >
                    <span
                      className="material-symbols-rounded"
                      style={{
                        fontSize: 17,
                        color: 'var(--accent)',
                        width: 26,
                        height: 26,
                        borderRadius: 6,
                        background: 'var(--acc-dim)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      {opt.icon}
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, lineHeight: 1.2 }}>{opt.title}</span>
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', lineHeight: 1.2 }}>{opt.sub}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            id="toolbar-rect"
            type="button"
            className="canvas-tool-btn"
            title="Thêm khối màu / hình chữ nhật"
            disabled={!videoPath}
            onClick={() => onAddOverlay?.('rect')}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              crop_square
            </span>
          </button>

          <button
            id="toolbar-media"
            type="button"
            className="canvas-tool-btn"
            title="Thêm ảnh lên video"
            disabled={!videoPath}
            onClick={() => {
              setOcrDrawMode(false);
              onAddImageOverlay?.();
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              perm_media
            </span>
          </button>

          <button
            id="toolbar-ocr"
            type="button"
            className={`canvas-tool-btn${ocrPanelOpen ? ' toolbar-active' : ''}`}
            title="Quét chữ trên video (OCR)"
            disabled={!videoPath}
            onClick={() => {
              const nextOpen = !ocrPanelOpen;
              setBlurMenuOpen(false);
              setOcrPanelOpen(nextOpen);
              if (nextOpen && videoPath) {
                setTool('select');
                setOcrDrawMode(true);
              } else {
                setOcrDrawMode(false);
                setOcrSelRect(null);
              }
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              document_scanner
            </span>
          </button>
        </div>
      </div>

      {/* Canvas Area */}
      <div
        ref={canvasAreaRef}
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
            className="relative group flex items-center justify-center max-w-full max-h-full"
            style={{
              ...wrapperSizeStyle,
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: dragRef.current ? 'none' : 'transform 0.14s ease',
            }}
          >
            <div
              ref={previewFrameRef}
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
                  onSelectOverlay?.(null);
                  ensureAudioGraph();
                  applyVideoVolume(videoVolumeRef.current);
                  applyTtsVolume(ttsVolumeRef.current, muteTtsRef.current);
                  if (v.paused) v.play().catch(() => {});
                  else v.pause();
                }}
                onTimeUpdate={(e) => {
                  if (e.currentTarget.paused) {
                    onTimeUpdate(e.currentTarget.currentTime);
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
                  const v = e.currentTarget;
                  if (v.videoWidth > 0 && v.videoHeight > 0) {
                    setVideoDims({ w: v.videoWidth, h: v.videoHeight });
                  }
                  applyVideoVolume(videoVolumeRef.current);
                  v.playbackRate = playbackRateRef.current;
                  if (Number.isFinite(v.duration)) {
                    onDurationDetected(v.duration);
                  }
                }}
                style={{
                  maxWidth: '100%',
                  maxHeight: '100%',
                  width: '100%',
                  height: '100%',
                  objectFit: aspectRatio === 'original' ? 'contain' : 'cover',
                  display: 'block',
                  cursor: tool === 'hand' ? 'grab' : 'pointer',
                }}
              />

              {/* Live Draggable & Resizable Video Overlays (text, rect, image, blur) */}
              {activeOverlays.map((ov) => {
                const isSelected = ov.id === selectedOverlayId;
                const op = Math.max(0, Math.min(1, ov.opacity ?? 1));
                const previewFrameH =
                  typeof wrapperSizeStyle.height === 'number' && wrapperSizeStyle.height > 0
                    ? wrapperSizeStyle.height
                    : stageSize.h > 0
                      ? stageSize.h
                      : 720;
                const scale = Math.max(0.05, previewFrameH / 720);
                const scaledFont = Number(Math.max(4, (ov.fontSize ?? 28) * scale).toFixed(2));
                const strokeEn = ov.strokeEnabled ?? false;
                const swPct = ov.strokeWidth ?? 15;
                const strokePx =
                  strokeEn && swPct > 0
                    ? Number(Math.max(0.5, (scaledFont * (swPct / 100)) / 2).toFixed(2))
                    : 0;
                const bgEn = ov.bgEnabled ?? true;
                const rawBgo = ov.bgOpacity ?? 0.5;
                const bgAlpha = Math.max(0, Math.min(1, rawBgo <= 1 ? rawBgo : rawBgo / 100));
                const ovPadX = Number(Math.max(1, scaledFont * 0.25).toFixed(2));
                const ovPadY = Number(Math.max(1, scaledFont * 0.15).toFixed(2));
                const ovBgRadius = Number(Math.max(0, (ov.bgRadius ?? 6) * scale).toFixed(2));
                const hexToRgba = (hex: string, a: number) => {
                  const clean = (hex || '#000000').replace('#', '');
                  const full =
                    clean.length === 3
                      ? clean
                          .split('')
                          .map((c) => c + c)
                          .join('')
                      : clean.padEnd(6, '0').slice(0, 6);
                  const r = parseInt(full.slice(0, 2), 16) || 0;
                  const g = parseInt(full.slice(2, 4), 16) || 0;
                  const b = parseInt(full.slice(4, 6), 16) || 0;
                  return `rgba(${r}, ${g}, ${b}, ${a})`;
                };
                const textShadows: string[] = [];
                if (ov.shadowEnabled) {
                  const sColor = hexToRgba(ov.shadowColor || '#000000', op);
                  const offPx = Number(Math.max(0.5, scaledFont * 0.06).toFixed(2));
                  const shBlur = ov.shadowBlur ?? 20;
                  const blurPx = shBlur > 0 ? Number(((shBlur / 20) * scale).toFixed(2)) : 0;
                  textShadows.push(`${offPx}px ${offPx}px ${blurPx}px ${sColor}`);
                }

                const boxStyle: React.CSSProperties = {
                  position: 'absolute',
                  left: `${ov.x}%`,
                  top: `${ov.y}%`,
                  width: `${ov.width}%`,
                  height: `${ov.height}%`,
                  zIndex: 8 + Math.min(30, ov.layer || 1),
                  cursor: tool === 'hand' ? 'grab' : 'move',
                  boxSizing: 'border-box',
                  outline: isSelected ? '1.5px solid var(--accent)' : '1px solid transparent',
                  userSelect: 'none',
                };

                if (ov.type === 'rect') {
                  boxStyle.background = hexToRgba(ov.color || '#10b981', op);
                  const rawBw = ov.borderWidth ?? 2;
                  if (rawBw > 0) {
                    const scaledBw = Number(Math.max(1, rawBw * scale).toFixed(2));
                    boxStyle.border = `${scaledBw}px solid ${ov.borderColor || ov.color || '#10b981'}`;
                  }
                } else if (ov.type === 'blur') {
                  if (!isSelected) {
                    boxStyle.outline = '1px dashed rgba(226, 180, 81, 0.45)';
                  }
                } else if (ov.type === 'text') {
                  boxStyle.display = 'flex';
                  boxStyle.alignItems = 'center';
                  boxStyle.justifyContent = 'center';
                  boxStyle.textAlign = 'center';
                  boxStyle.padding = `${ovPadY}px ${ovPadX}px`;
                  if (bgEn) {
                    boxStyle.background = hexToRgba(ov.backgroundColor || '#000000', bgAlpha * op);
                    boxStyle.borderRadius = `${ovBgRadius}px`;
                  }
                } else if (ov.type === 'image') {
                  boxStyle.opacity = op;
                }

                return (
                  <div
                    key={ov.id}
                    style={boxStyle}
                    onPointerDown={(e) => beginOverlayDrag(e, ov, 'move')}
                    onPointerMove={moveOverlayDrag}
                    onPointerUp={endOverlayDrag}
                    onPointerCancel={endOverlayDrag}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectOverlay?.(ov.id);
                    }}
                  >
                    {ov.type === 'blur' && (
                      <BlurOverlayPreview
                        videoRef={videoRef}
                        overlay={ov}
                        isPlaying={isPlaying}
                        currentTime={currentTime}
                        aspectRatio={aspectRatio}
                      />
                    )}
                    {ov.type === 'text' && (
                      <span
                        style={{
                          fontFamily: `"${ov.fontFamily || 'Manrope'}", Arial, sans-serif`,
                          fontSize: scaledFont,
                          fontWeight: 400,
                          color: hexToRgba(ov.fontColor || '#ffffff', op),
                          lineHeight: 1.25,
                          whiteSpace: 'pre-wrap',
                          overflowWrap: 'break-word',
                          width: '100%',
                          WebkitTextStroke:
                            strokePx > 0
                              ? `${strokePx * 2}px ${hexToRgba(ov.strokeColor || '#000000', op)}`
                              : undefined,
                          paintOrder: strokePx > 0 ? ('stroke fill' as const) : undefined,
                          textShadow: textShadows.length > 0 ? textShadows.join(', ') : undefined,
                          pointerEvents: 'none',
                        }}
                      >
                        {ov.text || 'Văn bản'}
                      </span>
                    )}
                    {ov.type === 'image' && ov.src && (
                      <img
                        src={streamFileUrl(ov.src)}
                        alt={ov.label || 'Overlay image'}
                        draggable={false}
                        style={{
                          width: '100%',
                          height: '100%',
                          objectFit: 'fill',
                          display: 'block',
                          pointerEvents: 'none',
                        }}
                      />
                    )}
                    {isSelected && (
                      <div
                        title="Kéo để thay đổi kích thước"
                        onPointerDown={(e) => beginOverlayDrag(e, ov, 'resize')}
                        onPointerMove={moveOverlayDrag}
                        onPointerUp={endOverlayDrag}
                        onPointerCancel={endOverlayDrag}
                        style={{
                          position: 'absolute',
                          right: -5,
                          bottom: -5,
                          width: 11,
                          height: 11,
                          borderRadius: 3,
                          background: 'var(--accent)',
                          border: '1.5px solid #121210',
                          cursor: 'nwse-resize',
                          zIndex: 30,
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {/* Center Snap Guide Lines (1:1 gold dashed #c6952b from reference) */}
              {snapGuides.v && (
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: '50%',
                    width: 0,
                    borderLeft: '1px dashed #c6952b',
                    pointerEvents: 'none',
                    zIndex: 50,
                  }}
                />
              )}
              {snapGuides.h && (
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: '50%',
                    height: 0,
                    borderTop: '1px dashed #c6952b',
                    pointerEvents: 'none',
                    zIndex: 50,
                  }}
                />
              )}

              {/* Live Draggable Subtitle Overlay */}
              {subLines.length > 0 && (
                <div
                  onPointerDown={handleSubPointerDown}
                  onPointerMove={handleSubPointerMove}
                  onPointerUp={handleSubPointerUp}
                  onPointerCancel={handleSubPointerUp}
                  onClick={(e) => e.stopPropagation()}
                  title="Kéo để di chuyển vị trí phụ đề (tự canh giữa khi gần tâm)"
                  style={{
                    position: 'absolute',
                    left: `${curSubX * 100}%`,
                    top: `${curSubY * 100}%`,
                    transform: 'translate(-50%, -50%)',
                    width: 'max-content',
                    display: 'flex',
                    justifyContent: 'center',
                    cursor: tool === 'select' ? (draggingSub ? 'grabbing' : 'move') : 'default',
                    userSelect: 'none',
                    touchAction: 'none',
                    zIndex: 40,
                    border: draggingSub ? '1px dashed var(--accent)' : '1px dashed transparent',
                    borderRadius: 6,
                    padding: 1,
                    boxSizing: 'border-box',
                  }}
                >
                  <div
                    style={(() => {
                      const frameH =
                        typeof wrapperSizeStyle.height === 'number' && wrapperSizeStyle.height > 0
                          ? wrapperSizeStyle.height
                          : stageSize.h > 0
                            ? stageSize.h
                            : 720;
                      const scale = Math.max(0.05, frameH / 720);
                      const baseFs = activeSegment?.fontSize || 30;
                      const scaledFs = Number(Math.max(4, baseFs * scale).toFixed(2));
                      const bgEn =
                        activeSegment?.bgEnabled ?? (activeSegment?.captionStyle || 'box') === 'box';
                      const strokeEn =
                        activeSegment?.strokeEnabled ?? activeSegment?.captionStyle === 'outline';
                      const bgHex = activeSegment?.backgroundColor || '#000000';
                      const r = parseInt(bgHex.slice(1, 3) || '00', 16) || 0;
                      const g = parseInt(bgHex.slice(3, 5) || '00', 16) || 0;
                      const b = parseInt(bgHex.slice(5, 7) || '00', 16) || 0;
                      const rawBgo = activeSegment?.bgOpacity ?? 0.68;
                      const bgAlpha = rawBgo <= 1 ? rawBgo : rawBgo / 100;
                      const textOp = (activeSegment?.textOpacity ?? 100) / 100;
                      const strokeColor = activeSegment?.strokeColor || '#000000';
                      const swPct = activeSegment?.strokeWidth ?? 15;
                      const strokePx =
                        strokeEn && swPct > 0
                          ? Number(Math.max(0.5, (scaledFs * (swPct / 100)) / 2).toFixed(2))
                          : 0;
                      const shadows: string[] = [];
                      if (activeSegment?.shadowEnabled) {
                        const sColor = activeSegment?.shadowColor || '#000000';
                        const offPx = Number(Math.max(0.5, scaledFs * 0.06).toFixed(2));
                        const shBlur = activeSegment?.shadowBlur ?? 20;
                        const blurPx = shBlur > 0 ? Number(((shBlur / 20) * scale).toFixed(2)) : 0;
                        shadows.push(`${offPx}px ${offPx}px ${blurPx}px ${sColor}`);
                      }
                      const padX = Number(Math.max(1, scaledFs * 0.45).toFixed(2));
                      const padY = Number(Math.max(1, scaledFs * 0.25).toFixed(2));
                      return {
                        fontFamily: `"${activeSegment?.fontFamily || 'Manrope'}", Arial, sans-serif`,
                        fontSize: scaledFs,
                        color: activeSegment?.fontColor || '#FFFFFF',
                        opacity: textOp,
                        background: bgEn ? `rgba(${r}, ${g}, ${b}, ${bgAlpha})` : 'transparent',
                        WebkitTextStroke: strokePx > 0 ? `${strokePx * 2}px ${strokeColor}` : undefined,
                        paintOrder: strokePx > 0 ? ('stroke fill' as const) : undefined,
                        textShadow: shadows.length > 0 ? shadows.join(', ') : undefined,
                        padding: bgEn ? `${padY}px ${padX}px` : '0px',
                        borderRadius: bgEn ? Number(Math.max(0, (activeSegment?.bgRadius ?? 6) * scale).toFixed(2)) : 0,
                        textAlign: 'center' as const,
                        lineHeight: 1.25,
                        fontWeight: 400,
                        whiteSpace: 'nowrap' as const,
                      };
                    })()}
                  >
                    {subLines.map((line, i) => (
                      <div key={i} style={{ whiteSpace: 'nowrap' }}>
                        {line}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Subtle resolution chip on hover */}
              {mediaInfo && mediaInfo.width > 0 && (
                <div
                  className="opacity-0 group-hover:opacity-100 transition-opacity"
                  style={{
                    position: 'absolute',
                    top: batchIsSample ? 38 : 8,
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

              {/* Batch sample preview badge */}
              {batchIsSample && (
                <div id="batch-sample-preview-badge" aria-label="Video mẫu">
                  <span className="material-symbols-rounded" style={{ fontSize: 12 }}>
                    star
                  </span>
                  Video mẫu
                </div>
              )}

              {/* Interactive ROI drag overlay for OCR */}
              {ocrDrawMode && (
                <div
                  id="ocr-region-overlay"
                  onMouseDown={(e) => {
                    if (e.button !== 0 || ocrBusy) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const sx = e.clientX - rect.left;
                    const sy = e.clientY - rect.top;
                    ocrDragStartRef.current = { x: sx, y: sy };
                    setOcrSelRect({ x: sx, y: sy, w: 0, h: 0 });
                  }}
                  onMouseMove={(e) => {
                    const start = ocrDragStartRef.current;
                    if (!start) return;
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const cx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                    const cy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
                    setOcrSelRect({
                      x: Math.min(start.x, cx),
                      y: Math.min(start.y, cy),
                      w: Math.abs(cx - start.x),
                      h: Math.abs(cy - start.y),
                    });
                  }}
                  onMouseUp={(e) => {
                    const start = ocrDragStartRef.current;
                    if (!start) return;
                    e.stopPropagation();
                    ocrDragStartRef.current = null;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const cx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
                    const cy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
                    const sel = {
                      x: Math.min(start.x, cx),
                      y: Math.min(start.y, cy),
                      w: Math.abs(cx - start.x),
                      h: Math.abs(cy - start.y),
                    };
                    setOcrSelRect(null);
                    if (sel.w < 10 || sel.h < 10) return;
                    setOcrDrawMode(false);
                    runOcrExtract(sel);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    zIndex: 40,
                    cursor: 'crosshair',
                    userSelect: 'none',
                    background: 'rgba(0, 0, 0, 0.14)',
                  }}
                >
                  <div
                    style={{
                      position: 'absolute',
                      top: 10,
                      left: '50%',
                      transform: 'translateX(-50%)',
                      padding: '4px 10px',
                      borderRadius: 999,
                      background: 'rgba(12, 12, 12, 0.9)',
                      border: '1px solid rgba(226, 180, 81, 0.45)',
                      color: '#f3d78a',
                      fontSize: 11,
                      whiteSpace: 'nowrap',
                      pointerEvents: 'none',
                      boxShadow: '0 4px 16px rgba(0,0,0,0.45)',
                    }}
                  >
                    Kéo chuột khoanh vùng title / note cần quét · Esc để hủy
                  </div>
                  {ocrSelRect && ocrSelRect.w > 1 && ocrSelRect.h > 1 && (
                    <div
                      style={{
                        position: 'absolute',
                        left: ocrSelRect.x,
                        top: ocrSelRect.y,
                        width: ocrSelRect.w,
                        height: ocrSelRect.h,
                        border: '1.5px dashed #e2b451',
                        background: 'rgba(226, 180, 81, 0.15)',
                        boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.45)',
                        pointerEvents: 'none',
                      }}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* OCR Tool Popover */}
        {ocrPanelOpen && (
          <OcrToolPanel
            settings={ocrSettings}
            status={ocrStatus}
            drawMode={ocrDrawMode}
            busy={ocrBusy}
            hasVideo={Boolean(videoPath)}
            cropPreviewUrl={ocrCropPreview}
            resultMeta={ocrResultMeta}
            originalText={ocrOriginalText}
            translatedText={ocrTranslatedText}
            hasResult={ocrHasResult}
            message={ocrMessage}
            onClose={() => {
              setOcrDrawMode(false);
              setOcrSelRect(null);
              setOcrPanelOpen(false);
            }}
            onToggleDrawMode={() => {
              if (!videoPath) {
                setOcrMessage({ mode: 'error', text: 'Hãy mở video trước khi kéo chọn vùng.' });
                return;
              }
              setOcrDrawMode((v) => {
                const next = !v;
                if (next) {
                  setTool('select');
                  setOcrMessage({
                    mode: 'info',
                    text: 'Kéo chuột trên khung video để khoanh vùng cần quét.',
                  });
                }
                return next;
              });
            }}
            onScanFullFrame={() => {
              setOcrDrawMode(false);
              setOcrSelRect(null);
              runOcrExtract(null);
            }}
            onUpdateSettings={handleUpdateOcrSettings}
            onPreloadModel={handleOcrPreload}
            onOriginalTextChange={setOcrOriginalText}
            onTranslatedTextChange={setOcrTranslatedText}
            onManualTranslate={handleOcrManualTranslate}
            onCopy={handleOcrCopy}
            onInsertText={() => handleOcrInsert(false)}
            onInsertBlurAndText={() => handleOcrInsert(true)}
          />
        )}

        {/* Batch video switching indicator */}
        {batchSwitchingPath && (
          <div id="batch-switch-status" role="status" aria-live="polite">
            <span className="batch-switch-mark material-symbols-rounded" aria-hidden="true">
              movie
            </span>
            <span className="batch-switch-copy">
              <span className="batch-switch-kicker">Đang mở video</span>
              <span id="batch-switch-name" className="batch-switch-name">
                {baseName(batchSwitchingPath)}
              </span>
            </span>
            <span className="batch-switch-spinner material-symbols-rounded" aria-hidden="true">
              progress_activity
            </span>
            <span className="batch-switch-progress" aria-hidden="true">
              <span />
            </span>
          </div>
        )}

        {/* Selected batch item status indicator (no cancel control; cancel lives in dock) */}
        {batchItemStatus && !taskProgress && (
          <div
            id="batch-item-status-indicator"
            className={batchItemStatus.status}
            role="status"
            aria-live="polite"
          >
            <span id="batch-item-status-icon" className="material-symbols-rounded" aria-hidden="true">
              {batchItemStatus.status === 'running'
                ? 'progress_activity'
                : batchItemStatus.status === 'done'
                  ? 'check_circle'
                  : batchItemStatus.status === 'error'
                    ? 'error'
                    : 'schedule'}
            </span>
            <span id="batch-item-status-text">
              {batchItemStatus.status === 'running'
                ? batchItemStatus.label || (batchItemStatus.pctKnown ? `Đang chạy ${Math.round(batchItemStatus.pct)}%` : 'Đang xử lý…')
                : batchItemStatus.status === 'done'
                  ? 'Hoàn tất'
                  : batchItemStatus.status === 'error'
                    ? batchItemStatus.error || 'Gặp lỗi'
                    : batchItemStatus.status === 'skipped'
                      ? 'Đã bỏ qua'
                      : 'Đang chờ xử lý'}
            </span>
          </div>
        )}

        {/* Corner Step-by-Step Progress HUD (STT / AI Translation / Pipeline) */}
        {taskProgress && (
          <div
            className={`preview-task-hud${
              taskProgress.status === 'done'
                ? ' is-done'
                : taskProgress.status === 'error'
                  ? ' is-error'
                  : ''
            }`}
            role="status"
            aria-live="polite"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="preview-task-hud-head">
              <span
                className={`material-symbols-rounded${
                  taskProgress.status === 'running' ? ' ez-update-spin' : ''
                }`}
                style={{
                  fontSize: 16,
                  color:
                    taskProgress.status === 'done'
                      ? 'var(--green)'
                      : taskProgress.status === 'error'
                        ? 'var(--danger)'
                        : 'var(--accent)',
                  flex: 'none',
                }}
              >
                {taskProgress.status === 'done'
                  ? 'check_circle'
                  : taskProgress.status === 'error'
                    ? 'error'
                    : 'autorenew'}
              </span>
              <span className="preview-task-hud-title">{taskProgress.title}</span>
              <span className="preview-task-hud-pct">
                {Math.round(Math.max(0, Math.min(100, taskProgress.pct)))}%
              </span>
              {taskProgress.status !== 'running' && onDismissTaskProgress && (
                <button
                  type="button"
                  className="preview-task-hud-close"
                  title="Đóng"
                  onClick={onDismissTaskProgress}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    close
                  </span>
                </button>
              )}
            </div>

            <ul className="ez-update-steps">
              {taskProgress.steps.map((step) => {
                const icon =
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
                    <span className="material-symbols-rounded ez-update-step-icon">{icon}</span>
                    <span className="ez-update-step-label">{step.label}</span>
                    {step.detail && <span className="ez-update-step-detail">{step.detail}</span>}
                  </li>
                );
              })}
            </ul>

            <div className="preview-task-hud-track">
              <div
                className="preview-task-hud-fill"
                style={{ width: `${Math.max(0, Math.min(100, taskProgress.pct))}%` }}
              />
            </div>

            {taskProgress.detail && (
              <div className="preview-task-hud-detail" title={taskProgress.detail}>
                {taskProgress.detail}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
};
