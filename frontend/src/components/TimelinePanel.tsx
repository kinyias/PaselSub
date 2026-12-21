import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  BatchMode,
  BatchQueueState,
  BatchVideoEntry,
  BatchVideoStatus,
  OverlayItem,
  Segment,
  SpeakerProfile,
  VoiceAnalysisMode,
} from '../types';
import { fmtTime } from '../utils';
import { BatchRail } from './BatchRail';

interface TimelinePanelProps {
  segments: Segment[];
  duration: number;
  currentTime: number;
  isPlaying: boolean;
  showSubtitles: boolean;
  playbackRate: number;
  videoVolume: number;
  ttsVolume: number;
  muteTts: boolean;
  selectedId: string | null;
  speakers?: SpeakerProfile[];
  voiceAnalysisMode?: VoiceAnalysisMode;
  onTogglePlay: () => void;
  onToggleSubtitles: () => void;
  onToggleMuteTts: () => void;
  onChangePlaybackRate: (v: number) => void;
  onChangeVideoVolume: (v: number) => void;
  onChangeTtsVolume: (v: number) => void;
  onSelect: (id: string) => void;
  onSeek: (time: number) => void;
  onAddAtPlayhead: () => void;
  onSplitAtPlayhead: () => void;
  onTrimLeft: () => void;
  onTrimRight: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  // Overlays
  overlays?: OverlayItem[];
  selectedOverlayId?: string | null;
  onSelectOverlay?: (id: string | null) => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayItem>) => void;
  // Multi-select (marquee)
  selectedSegmentIds?: string[];
  selectedOverlayIds?: string[];
  onMarqueeSelect?: (segmentIds: string[], overlayIds: string[]) => void;
  // Batch Mode props
  batchActive?: boolean;
  batchMode?: BatchMode;
  batchSamplePath?: string | null;
  batchVideos?: BatchVideoEntry[];
  batchStatuses?: Record<string, BatchVideoStatus>;
  batchQueue?: BatchQueueState | null;
  batchSwitchingPath?: string | null;
  activeVideoPath?: string;
  onToggleBatch?: () => void;
  onChangeBatchMode?: (mode: BatchMode) => void;
  onBatchAddVideos?: () => void;
  onBatchSelectVideo?: (path: string) => void;
  onBatchRemoveVideo?: (path: string) => void;
  onBatchSetSample?: (path: string) => void;
  onBatchRelinkVideo?: (path: string) => void;
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  segments,
  duration,
  currentTime,
  isPlaying,
  showSubtitles,
  playbackRate,
  videoVolume,
  ttsVolume,
  muteTts,
  selectedId,
  speakers = [],
  voiceAnalysisMode = 'off',
  onTogglePlay,
  onToggleSubtitles,
  onToggleMuteTts,
  onChangePlaybackRate,
  onChangeVideoVolume,
  onChangeTtsVolume,
  onSelect,
  onSeek,
  onAddAtPlayhead,
  onSplitAtPlayhead,
  onTrimLeft,
  onTrimRight,
  onDuplicateSelected,
  onDeleteSelected,
  overlays = [],
  selectedOverlayId = null,
  onSelectOverlay,
  onUpdateOverlay,
  selectedSegmentIds = [],
  selectedOverlayIds = [],
  onMarqueeSelect,
  batchActive = false,
  batchMode = 'independent',
  batchSamplePath = null,
  batchVideos = [],
  batchStatuses = {},
  batchQueue = null,
  batchSwitchingPath = null,
  activeVideoPath = '',
  onToggleBatch,
  onChangeBatchMode,
  onBatchAddVideos,
  onBatchSelectVideo,
  onBatchRemoveVideo,
  onBatchSetSample,
  onBatchRelinkVideo,
}) => {
  const batchQueueLocked = Boolean(
    batchQueue && (batchQueue.status === 'running' || batchQueue.status === 'paused' || batchQueue.status === 'stopping'),
  );
  const [pxPerSec, setPxPerSec] = useState(44);
  const [height, setHeight] = useState(263);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const marqueeRef = useRef<{ startX: number; startY: number; curX: number; curY: number; active: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  const selSegSet = useMemo(() => new Set(selectedSegmentIds), [selectedSegmentIds]);
  const speakerById = useMemo(() => {
    const map = new Map<string, SpeakerProfile>();
    speakers.forEach((s) => map.set(s.id, s));
    return map;
  }, [speakers]);
  const colorByVoice = useMemo(
    () =>
      voiceAnalysisMode !== 'off' ||
      speakers.length > 0 ||
      segments.some((s) => Boolean(s.speakerId || s.gender)),
    [voiceAnalysisMode, speakers.length, segments],
  );
  const selOvSet = useMemo(() => new Set(selectedOverlayIds), [selectedOverlayIds]);

  const handleMarqueePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !onMarqueeSelect) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest('#timeline-ruler') ||
      target.closest('#playhead-stick') ||
      target.closest('#playhead-handle') ||
      target.closest('#timeline-horizontal-scrollbar') ||
      target.closest('#timeline-horizontal-scrollbar-thumb') ||
      target.closest('#timeline-bookmarks-row') ||
      target.closest('.tl-el') ||
      target.closest('.tl-bookmark')
    ) {
      return;
    }
    const area = trackAreaRef.current;
    if (!area) return;
    const rect = area.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    marqueeRef.current = { startX: x, startY: y, curX: x, curY: y, active: false };
  };

  const handleMarqueePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = marqueeRef.current;
    const area = trackAreaRef.current;
    if (!m || !area) return;
    const rect = area.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    m.curX = x;
    m.curY = y;
    if (!m.active && (Math.abs(x - m.startX) > 4 || Math.abs(y - m.startY) > 4)) {
      m.active = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (m.active) {
      setMarquee({ x1: m.startX, y1: m.startY, x2: x, y2: y });
    }
  };

  const handleMarqueePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const m = marqueeRef.current;
    const area = trackAreaRef.current;
    marqueeRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (!m || !m.active || !area || !onMarqueeSelect) {
      setMarquee(null);
      if (m && !m.active && onMarqueeSelect) {
        onMarqueeSelect([], []);
      }
      return;
    }
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);

    const left = Math.min(m.startX, m.curX);
    const right = Math.max(m.startX, m.curX);
    const top = Math.min(m.startY, m.curY);
    const bottom = Math.max(m.startY, m.curY);
    const areaRect = area.getBoundingClientRect();

    const segIds = new Set<string>();
    const ovIds = new Set<string>();
    area.querySelectorAll<HTMLElement>('[data-tl-id]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const elL = r.left - areaRect.left;
      const elR = r.right - areaRect.left;
      const elT = r.top - areaRect.top;
      const elB = r.bottom - areaRect.top;
      const hits = elL < right && elR > left && elT < bottom && elB > top;
      if (!hits) return;
      const id = el.dataset.tlId;
      const kind = el.dataset.tlKind;
      if (!id) return;
      if (kind === 'ov') ovIds.add(id);
      else if (kind === 'seg') segIds.add(id);
    });
    setMarquee(null);
    onMarqueeSelect(Array.from(segIds), Array.from(ovIds));
  };
  const [bookmarks, setBookmarks] = useState<number[]>([]);
  const scrubbingRef = useRef(false);
  const scrubCleanupRef = useRef<(() => void) | null>(null);
  const thumbDragCleanupRef = useRef<(() => void) | null>(null);
  const ovDragCleanupRef = useRef<(() => void) | null>(null);
  const labelsScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const trackAreaRef = useRef<HTMLDivElement | null>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportW, setViewportW] = useState(900);
  const [ovDragState, setOvDragState] = useState<{
    id: string;
    mode: 'move' | 'resize-l' | 'resize-r';
    startTime: number;
    endTime: number;
    snapTime: number | null;
  } | null>(null);

  const safeDur = useMemo(() => {
    const segMax = segments.reduce((m, s) => Math.max(m, s.endTime || 0, s.plannedEnd || 0), 0);
    const ovMax = overlays.reduce((m, o) => Math.max(m, o.endTime || 0), 0);
    return Math.max(12, duration || 0, segMax + 2, ovMax + 2);
  }, [segments, overlays, duration]);

  const pxPerSecRef = useRef(pxPerSec);
  const safeDurRef = useRef(safeDur);
  const onSeekRef = useRef(onSeek);
  const onUpdateOverlayRef = useRef(onUpdateOverlay);
  const segmentsRef = useRef(segments);
  const overlaysRef = useRef(overlays);
  const currentTimeRef = useRef(currentTime);
  const durationRef = useRef(duration);
  pxPerSecRef.current = pxPerSec;
  safeDurRef.current = safeDur;
  onSeekRef.current = onSeek;
  onUpdateOverlayRef.current = onUpdateOverlay;
  segmentsRef.current = segments;
  overlaysRef.current = overlays;
  currentTimeRef.current = currentTime;
  durationRef.current = duration;

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const syncViewport = () => {
      setViewportW(el.clientWidth || 900);
      setScrollLeft(el.scrollLeft || 0);
    };
    syncViewport();
    const ro = new ResizeObserver(syncViewport);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  useEffect(() => {
    return () => {
      scrubCleanupRef.current?.();
      thumbDragCleanupRef.current?.();
      ovDragCleanupRef.current?.();
    };
  }, []);

  const trackWidth = Math.max(820, Math.round(safeDur * pxPerSec));

  const ticks = useMemo(() => {
    const step = pxPerSec >= 75 ? 1 : pxPerSec >= 35 ? 2 : pxPerSec >= 18 ? 5 : 10;
    const out: number[] = [];
    for (let t = 0; t <= safeDur; t += step) out.push(t);
    return out;
  }, [safeDur, pxPerSec]);

  const seekAtClientX = (clientX: number) => {
    const track = trackAreaRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const x = clientX - rect.left;
    const nextTime = Math.max(0, Math.min(safeDurRef.current, x / Math.max(1, pxPerSecRef.current)));
    onSeekRef.current(nextTime);
  };

  const seekFromEvent = (e: React.MouseEvent<HTMLDivElement>) => {
    seekAtClientX(e.clientX);
  };

  const startScrub = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    scrubCleanupRef.current?.();
    scrubbingRef.current = true;
    seekAtClientX(e.clientX);

    let lastClientX = e.clientX;
    let rafId = 0;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const autoScrollIfNeeded = (clientX: number) => {
      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      const rect = scroller.getBoundingClientRect();
      const edge = 28;
      if (clientX < rect.left + edge) {
        const strength = Math.min(1, (rect.left + edge - clientX) / 80);
        scroller.scrollLeft = Math.max(0, scroller.scrollLeft - Math.max(4, strength * 24));
      } else if (clientX > rect.right - edge) {
        const strength = Math.min(1, (clientX - (rect.right - edge)) / 80);
        scroller.scrollLeft = Math.min(
          Math.max(0, scroller.scrollWidth - scroller.clientWidth),
          scroller.scrollLeft + Math.max(4, strength * 24),
        );
      }
    };

    const flush = () => {
      rafId = 0;
      autoScrollIfNeeded(lastClientX);
      seekAtClientX(lastClientX);
    };

    const onMove = (mv: MouseEvent) => {
      lastClientX = mv.clientX;
      if (!rafId) {
        rafId = window.requestAnimationFrame(flush);
      }
    };

    const cleanup = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      scrubbingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      scrubCleanupRef.current = null;
    };

    const onUp = (up: MouseEvent | FocusEvent) => {
      if (up instanceof MouseEvent) {
        lastClientX = up.clientX;
      }
      cleanup();
      seekAtClientX(lastClientX);
    };

    scrubCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const startOverlayDrag = (
    e: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>,
    ov: OverlayItem,
    mode: 'move' | 'resize-l' | 'resize-r',
  ) => {
    if (e.button !== 0 || !onUpdateOverlayRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    onSelectOverlay?.(ov.id);

    ovDragCleanupRef.current?.();

    const MIN_DUR = 0.2;
    const maxTime = durationRef.current > 0 ? durationRef.current : safeDurRef.current;
    const origStart = ov.startTime;
    const origEnd = Math.max(origStart + MIN_DUR, ov.endTime);
    const origDur = origEnd - origStart;
    const startClientX = e.clientX;
    const startScrollLeft = scrollContainerRef.current?.scrollLeft ?? 0;

    const snapTargetsSet = new Set<number>([0, currentTimeRef.current, maxTime]);
    for (const seg of segmentsRef.current) {
      snapTargetsSet.add(seg.startTime);
      snapTargetsSet.add(seg.endTime);
    }
    for (const other of overlaysRef.current) {
      if (other.id === ov.id) continue;
      snapTargetsSet.add(other.startTime);
      snapTargetsSet.add(other.endTime);
    }
    const snapTargets = Array.from(snapTargetsSet).filter((t) => Number.isFinite(t));

    const snapValue = (t: number, disableSnap: boolean): { value: number; snapped: number | null } => {
      if (disableSnap) return { value: t, snapped: null };
      const threshold = 7 / Math.max(1, pxPerSecRef.current);
      let best: number | null = null;
      let bestDist = threshold;
      for (const target of snapTargets) {
        const d = Math.abs(target - t);
        if (d <= bestDist) {
          bestDist = d;
          best = target;
        }
      }
      return best !== null ? { value: best, snapped: best } : { value: t, snapped: null };
    };

    let lastClientX = e.clientX;
    let lastAltKey = e.altKey;
    let moved = false;
    let rafId = 0;

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = mode === 'move' ? 'grabbing' : 'ew-resize';
    document.body.style.userSelect = 'none';

    const autoScrollIfNeeded = (clientX: number) => {
      const scroller = scrollContainerRef.current;
      if (!scroller) return;
      const rect = scroller.getBoundingClientRect();
      const edge = 28;
      if (clientX < rect.left + edge) {
        const strength = Math.min(1, (rect.left + edge - clientX) / 80);
        scroller.scrollLeft = Math.max(0, scroller.scrollLeft - Math.max(4, strength * 24));
      } else if (clientX > rect.right - edge) {
        const strength = Math.min(1, (clientX - (rect.right - edge)) / 80);
        scroller.scrollLeft = Math.min(
          Math.max(0, scroller.scrollWidth - scroller.clientWidth),
          scroller.scrollLeft + Math.max(4, strength * 24),
        );
      }
    };

    const flush = () => {
      rafId = 0;
      const scroller = scrollContainerRef.current;
      if (moved) autoScrollIfNeeded(lastClientX);
      const scrollDelta = (scroller?.scrollLeft ?? startScrollLeft) - startScrollLeft;
      const dxPx = lastClientX - startClientX + scrollDelta;
      if (!moved && Math.abs(dxPx) <= 3) return;
      moved = true;

      const dt = dxPx / Math.max(1, pxPerSecRef.current);
      let nextStart = origStart;
      let nextEnd = origEnd;
      let snapTime: number | null = null;

      if (mode === 'move') {
        const maxStart = Math.max(0, maxTime - origDur);
        const rawStart = Math.max(0, Math.min(maxStart, origStart + dt));
        const sL = snapValue(rawStart, lastAltKey);
        const sR = snapValue(rawStart + origDur, lastAltKey);
        const distL = sL.snapped !== null ? Math.abs(sL.snapped - rawStart) : Infinity;
        const distR = sR.snapped !== null ? Math.abs(sR.snapped - (rawStart + origDur)) : Infinity;
        if (sL.snapped !== null && distL <= distR && sL.snapped >= 0 && sL.snapped <= maxStart) {
          nextStart = sL.snapped;
          snapTime = sL.snapped;
        } else if (sR.snapped !== null && sR.snapped - origDur >= 0 && sR.snapped - origDur <= maxStart) {
          nextStart = sR.snapped - origDur;
          snapTime = sR.snapped;
        } else {
          nextStart = rawStart;
        }
        nextEnd = nextStart + origDur;
      } else if (mode === 'resize-l') {
        const rawStart = Math.max(0, Math.min(origEnd - MIN_DUR, origStart + dt));
        const s = snapValue(rawStart, lastAltKey);
        nextStart = Math.max(0, Math.min(origEnd - MIN_DUR, s.value));
        snapTime = s.snapped !== null && Math.abs(s.snapped - nextStart) < 1e-4 ? s.snapped : null;
        nextEnd = origEnd;
      } else {
        const rawEnd = Math.max(origStart + MIN_DUR, Math.min(maxTime, origEnd + dt));
        const s = snapValue(rawEnd, lastAltKey);
        nextEnd = Math.max(origStart + MIN_DUR, Math.min(maxTime, s.value));
        snapTime = s.snapped !== null && Math.abs(s.snapped - nextEnd) < 1e-4 ? s.snapped : null;
        nextStart = origStart;
      }

      const rStart = Number(nextStart.toFixed(3));
      const rEnd = Number(nextEnd.toFixed(3));
      setOvDragState({ id: ov.id, mode, startTime: rStart, endTime: rEnd, snapTime });
      onUpdateOverlayRef.current?.(ov.id, { startTime: rStart, endTime: rEnd });
    };

    const onMove = (mv: MouseEvent) => {
      lastClientX = mv.clientX;
      lastAltKey = mv.altKey;
      if (!rafId) rafId = window.requestAnimationFrame(flush);
    };

    const cleanup = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      ovDragCleanupRef.current = null;
      setOvDragState(null);
    };

    const onUp = (up: MouseEvent | FocusEvent) => {
      if (up instanceof MouseEvent) {
        lastClientX = up.clientX;
        lastAltKey = up.altKey;
      }
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
        flush();
      }
      const didMove = moved;
      cleanup();
      if (didMove) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      } else {
        onSeekRef.current(ov.startTime);
      }
    };

    ovDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const startThumbDrag = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const scroller = scrollContainerRef.current;
    const bar = e.currentTarget.parentElement;
    if (!scroller || !bar) return;

    e.preventDefault();
    e.stopPropagation();
    thumbDragCleanupRef.current?.();

    const startX = e.clientX;
    const startScrollLeft = scroller.scrollLeft;
    const maxScrollPx = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const barWidth = Math.max(1, bar.clientWidth);
    const currentThumbW = e.currentTarget.getBoundingClientRect().width;
    const maxThumbTravel = Math.max(1, barWidth - currentThumbW);

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    const onMove = (mv: MouseEvent) => {
      const dx = mv.clientX - startX;
      const ratio = dx / maxThumbTravel;
      scroller.scrollLeft = Math.max(0, Math.min(maxScrollPx, startScrollLeft + ratio * maxScrollPx));
    };

    const cleanup = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', cleanup);
      window.removeEventListener('blur', cleanup);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      thumbDragCleanupRef.current = null;
    };

    thumbDragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const toggleBookmarkAtPlayhead = () => {
    setBookmarks((prev) => {
      const hit = prev.findIndex((b) => Math.abs(b - currentTime) < 0.05);
      if (hit >= 0) return prev.filter((_, i) => i !== hit);
      return [...prev, currentTime].sort((a, b) => a - b);
    });
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const onMove = (mv: MouseEvent) => {
      setHeight(Math.max(170, Math.min(420, startH - (mv.clientY - startY))));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const rangeFill = (val: number, min: number, max: number) =>
    ({ '--tl-range-fill': `${Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100))}%` }) as React.CSSProperties;

  const zoomSliderVal = Math.round(((pxPerSec - 12) / (150 - 12)) * 1000);
  const thumbW = Math.max(34, Math.min(viewportW, (viewportW / Math.max(1, trackWidth)) * viewportW));
  const maxScroll = Math.max(1, trackWidth - viewportW);
  const thumbLeft = (scrollLeft / maxScroll) * Math.max(0, viewportW - thumbW);

  return (
    <div id="timeline-panel" style={{ height }}>
      <div
        id="timeline-panel-resize-handle"
        role="separator"
        aria-orientation="horizontal"
        title="Kéo để đổi chiều cao · nhấp đúp để đặt lại"
        onMouseDown={startResize}
        onDoubleClick={() => setHeight(263)}
      />

      {/* Timeline Toolbar (1:1 with reference #timeline-toolbar) */}
      <div id="timeline-toolbar">
        {/* Left: timestamp + edit tools */}
        <div className="tl-toolbar-side" style={{ justifyContent: 'flex-start' }}>
          <span id="timestamp-viewer">{fmtTime(currentTime, true)}</span>
          <div className="tl-toolbar-sep" />
          <button
            id="timeline-split-btn"
            type="button"
            title="Cắt tại playhead (S)"
            className="timeline-toolbar-btn"
            onClick={onSplitAtPlayhead}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              content_cut
            </span>
          </button>
          <button
            id="timeline-split-left-btn"
            type="button"
            title="Cắt bỏ phần trái"
            className="timeline-toolbar-btn"
            disabled={!selectedId}
            onClick={onTrimLeft}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              format_align_left
            </span>
          </button>
          <button
            id="timeline-split-right-btn"
            type="button"
            title="Cắt bỏ phần phải"
            className="timeline-toolbar-btn"
            disabled={!selectedId}
            onClick={onTrimRight}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              format_align_right
            </span>
          </button>
          <button
            id="timeline-duplicate-btn"
            type="button"
            title="Nhân bản (D)"
            className="timeline-toolbar-btn"
            disabled={!selectedId}
            onClick={onDuplicateSelected}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              content_copy
            </span>
          </button>
          <button
            type="button"
            title="Thêm câu tại playhead"
            className="timeline-toolbar-btn"
            onClick={onAddAtPlayhead}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              add
            </span>
          </button>
          <button
            id="timeline-delete-btn"
            type="button"
            title="Xóa (Delete)"
            className="timeline-toolbar-btn"
            disabled={!selectedId}
            onClick={onDeleteSelected}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              delete
            </span>
          </button>
          <button
            id="timeline-bookmark-btn"
            type="button"
            title="Thêm/xóa đánh dấu tại playhead"
            className="timeline-toolbar-btn"
            onClick={toggleBookmarkAtPlayhead}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
              bookmark
            </span>
          </button>

          <div className="tl-toolbar-sep" />

          {/* Batch Mode power button + count chip (1:1 with reference) */}
          <button
            id="batch-toggle-btn"
            type="button"
            className={batchActive ? 'on' : undefined}
            title="Bật/tắt Batch Mode"
            onClick={onToggleBatch}
          >
            <span className="batch-toggle-inner">
              <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                stacks
              </span>
              <span className="batch-toggle-label">Batch Mode</span>
              <span id="batch-chip">{batchActive ? 'BẬT' : 'TẮT'}</span>
            </span>
          </button>

          {batchActive && (
            <span
              id="batch-mode-seg"
              className={batchQueueLocked ? 'locked' : undefined}
              title={batchQueueLocked ? 'Chờ hàng đợi xong hoặc hủy trước' : undefined}
            >
              <button
                id="batch-mode-sample-btn"
                type="button"
                className={batchMode === 'sample' ? 'active' : undefined}
                title="Chỉnh video mẫu, tự áp dụng cho tất cả"
                onClick={() => batchMode !== 'sample' && onChangeBatchMode?.('sample')}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  star
                </span>
                Video mẫu
              </button>
              <button
                id="batch-mode-independent-btn"
                type="button"
                className={batchMode === 'independent' ? 'active' : undefined}
                title="Chỉnh từng video độc lập"
                onClick={() => batchMode !== 'independent' && onChangeBatchMode?.('independent')}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  tune
                </span>
                Độc lập
              </button>
            </span>
          )}
        </div>

        {/* Center: round gold play button */}
        <div className="tl-toolbar-center">
          <button
            id="play-btn"
            type="button"
            title="Phát / tạm dừng (Space)"
            onClick={onTogglePlay}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              {isPlaying ? 'pause' : 'play_arrow'}
            </span>
          </button>
        </div>

        {/* Right: speed + audio mix + zoom */}
        <div className="tl-toolbar-side" style={{ justifyContent: 'flex-end' }}>
          <span className="tl-speed-group" title="Tốc độ phát">
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              speed
            </span>
            <input
              id="speed-slider"
              type="range"
              min={0.5}
              max={2}
              step={0.1}
              value={playbackRate}
              style={rangeFill(playbackRate, 0.5, 2)}
              onChange={(e) => onChangePlaybackRate(parseFloat(e.target.value))}
            />
            <span
              id="speed-val"
              style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-2)', minWidth: 28 }}
            >
              {playbackRate.toFixed(1)}x
            </span>
          </span>

          <span id="video-volume-group" className="tl-volume-group" title="Âm lượng video">
            <span id="video-volume-icon" className="material-symbols-rounded" style={{ fontSize: 15 }}>
              movie
            </span>
            <input
              id="video-volume-slider"
              type="range"
              min={0}
              max={2}
              step={0.1}
              value={videoVolume}
              style={rangeFill(videoVolume, 0, 2)}
              onChange={(e) => onChangeVideoVolume(parseFloat(e.target.value))}
            />
            <span
              id="video-volume-val"
              style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-2)', minWidth: 28 }}
            >
              {videoVolume.toFixed(1)}x
            </span>
          </span>

          <span className="tl-volume-group" title="Âm lượng TTS">
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              record_voice_over
            </span>
            <input
              id="tts-volume-slider"
              type="range"
              min={0}
              max={4}
              step={0.1}
              value={ttsVolume}
              style={rangeFill(ttsVolume, 0, 4)}
              onChange={(e) => onChangeTtsVolume(parseFloat(e.target.value))}
            />
            <span
              id="tts-volume-val"
              style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--ink-2)', minWidth: 28 }}
            >
              {ttsVolume.toFixed(1)}x
            </span>
          </span>

          <div className="tl-toolbar-sep" />

          <button
            id="zoom-out-btn"
            type="button"
            title="Thu nhỏ timeline"
            className="timeline-toolbar-btn"
            onClick={() => setPxPerSec((z) => Math.max(12, z - 10))}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              zoom_out
            </span>
          </button>
          <input
            id="zoom-slider"
            className="tl-zoom-slider"
            type="range"
            min={0}
            max={1000}
            step={1}
            value={zoomSliderVal}
            style={rangeFill(zoomSliderVal, 0, 1000)}
            onChange={(e) => setPxPerSec(12 + (Number(e.target.value) / 1000) * (150 - 12))}
          />
          <button
            id="zoom-in-btn"
            type="button"
            title="Phóng to timeline"
            className="timeline-toolbar-btn"
            onClick={() => setPxPerSec((z) => Math.min(150, z + 10))}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              zoom_in
            </span>
          </button>
        </div>
      </div>

      {/* Tracks Area */}
      <div id="timeline-tracks-area" className="flex-1 relative flex overflow-hidden" style={{ minHeight: 0 }}>
        {/* Batch Mode: video rail left of the timeline label column */}
        {batchActive && (
          <BatchRail
            videos={batchVideos}
            mode={batchMode}
            samplePath={batchSamplePath}
            activeVideoPath={activeVideoPath}
            switchingPath={batchSwitchingPath}
            statuses={batchStatuses}
            queue={batchQueue}
            onSelectVideo={(p) => onBatchSelectVideo?.(p)}
            onAddVideos={() => onBatchAddVideos?.()}
            onRemoveVideo={(p) => onBatchRemoveVideo?.(p)}
            onSetSample={(p) => onBatchSetSample?.(p)}
            onRelinkVideo={(p) => onBatchRelinkVideo?.(p)}
          />
        )}

        {/* Left Labels Column (64px matching reference) */}
        <div
          id="timeline-labels-column"
          className="flex flex-col select-none shrink-0 min-h-0"
          style={{ width: 64, borderRight: '1px solid var(--oc-border)', background: 'transparent' }}
        >
          <div style={{ height: 39, flexShrink: 0, borderBottom: '1px solid #141414' }} />

          <div
            ref={labelsScrollRef}
            id="timeline-labels-scroll"
            className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col"
            onScroll={(e) => {
              const sc = scrollContainerRef.current;
              if (sc && sc.scrollTop !== e.currentTarget.scrollTop) {
                sc.scrollTop = e.currentTarget.scrollTop;
              }
            }}
          >
            {overlays.length > 0 &&
              [...overlays]
                .sort((a, b) => (b.layer || 1) - (a.layer || 1))
                .map((ov) => {
                  const iconByType: Record<OverlayItem['type'], string> = {
                    text: 'title',
                    rect: 'crop_square',
                    image: 'image',
                    blur: 'blur_on',
                  };
                  const colorByType: Record<OverlayItem['type'], string> = {
                    text: '#5dbaa0',
                    rect: '#ba8f5d',
                    image: '#5d93ba',
                    blur: '#ba5d7a',
                  };
                  const isSel = ov.id === selectedOverlayId;
                  return (
                    <div
                      key={ov.id}
                      className="tl-track-label"
                      style={{
                        height: 30,
                        cursor: 'pointer',
                        background: isSel ? 'rgba(226, 180, 81, 0.08)' : undefined,
                        opacity: ov.visible === false ? 0.45 : 1,
                      }}
                      title={`Layer ${ov.layer || 1} · ${ov.label || ov.type}`}
                      onClick={() => onSelectOverlay?.(ov.id)}
                    >
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 14, color: colorByType[ov.type] || 'var(--muted)' }}
                      >
                        {iconByType[ov.type] || 'layers'}
                      </span>
                      <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: isSel ? 'var(--accent)' : 'var(--faint)' }}>
                        L{ov.layer || 1}
                      </span>
                    </div>
                  );
                })}

            <div className="tl-track-label" style={{ height: 38 }}>
              <span
                role="button"
                tabIndex={0}
                className={`tl-label-toggle${!showSubtitles ? ' muted' : ''}`}
                title="Ẩn/hiện phụ đề"
                onClick={onToggleSubtitles}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                  {showSubtitles ? 'visibility' : 'visibility_off'}
                </span>
              </span>
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                subtitles
              </span>
            </div>

            <div className="tl-track-label" style={{ height: 38 }}>
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                movie
              </span>
            </div>

            <div className="tl-track-label" style={{ height: 38 }}>
              <span
                role="button"
                tabIndex={0}
                className={`tl-label-toggle${muteTts ? ' muted' : ''}`}
                title="Bật/tắt track TTS"
                onClick={onToggleMuteTts}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                  {muteTts ? 'volume_off' : 'volume_up'}
                </span>
              </span>
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                record_voice_over
              </span>
            </div>
          </div>

          <div style={{ height: 11, flexShrink: 0 }} />
        </div>

        {/* Right Scrollable Content */}
        <div id="timeline-scroll-shell" className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div
            ref={scrollContainerRef}
            id="timeline-scroll-container"
            className="flex-1 min-w-0 min-h-0 overflow-x-auto overflow-y-auto flex flex-col"
            onScroll={(e) => {
              setScrollLeft(e.currentTarget.scrollLeft);
              setViewportW(e.currentTarget.clientWidth);
              const lbl = labelsScrollRef.current;
              if (lbl && lbl.scrollTop !== e.currentTarget.scrollTop) {
                lbl.scrollTop = e.currentTarget.scrollTop;
              }
            }}
          >
            <div
              ref={trackAreaRef}
              style={{ width: trackWidth, minWidth: '100%', minHeight: '100%', position: 'relative', display: 'flex', flexDirection: 'column', userSelect: 'none' }}
              onPointerDown={handleMarqueePointerDown}
              onPointerMove={handleMarqueePointerMove}
              onPointerUp={handleMarqueePointerUp}
              onPointerCancel={handleMarqueePointerUp}
              onClickCapture={(e) => {
                if (suppressClickRef.current) {
                  e.stopPropagation();
                  e.preventDefault();
                }
              }}
            >
              {marquee && (
                <div
                  style={{
                    position: 'absolute',
                    left: Math.min(marquee.x1, marquee.x2),
                    top: Math.min(marquee.y1, marquee.y2),
                    width: Math.abs(marquee.x2 - marquee.x1),
                    height: Math.abs(marquee.y2 - marquee.y1),
                    background: 'rgba(226, 180, 81, 0.14)',
                    border: '1px solid var(--accent)',
                    borderRadius: 3,
                    pointerEvents: 'none',
                    zIndex: 40,
                  }}
                />
              )}
              {/* Sticky Ruler + Bookmarks Header */}
              <div className="tl-sticky-header">
                <div
                  id="timeline-ruler"
                  onMouseDown={startScrub}
                >
                  {ticks.map((t) => (
                    <div
                      key={t}
                      className="tl-ruler-label"
                      style={{ left: t * pxPerSec }}
                    >
                      {fmtTime(t)}
                    </div>
                  ))}
                </div>

                <div id="timeline-bookmarks-row">
                  {bookmarks.map((b) => (
                    <div
                      key={b}
                      className="tl-bookmark"
                      style={{ left: b * pxPerSec - 5 }}
                      title={`Bookmark ${fmtTime(b, true)} (bấm để tua)`}
                      onClick={() => onSeek(b)}
                    />
                  ))}
                </div>
              </div>

              {/* Stacked Overlay Layers (one row per overlay, highest layer on top) */}
              {overlays.length > 0 &&
                [...overlays]
                  .sort((a, b) => (b.layer || 1) - (a.layer || 1))
                  .map((ov) => {
                    const left = ov.startTime * pxPerSec + 1;
                    const width = Math.max(10, (ov.endTime - ov.startTime) * pxPerSec - 2);
                    const colorByType: Record<OverlayItem['type'], string> = {
                      text: '#5dbaa0',
                      rect: '#ba8f5d',
                      image: '#5d93ba',
                      blur: '#ba5d7a',
                    };
                    const c = colorByType[ov.type] || '#8f8f8b';
                    const isSel = ov.id === selectedOverlayId || selOvSet.has(ov.id);
                    const isDraggingThis = ovDragState?.id === ov.id;
                    const label =
                      ov.type === 'text'
                        ? ov.text || 'Chữ'
                        : ov.type === 'rect'
                          ? 'Khối màu'
                          : ov.type === 'image'
                            ? ov.label || 'Ảnh'
                            : `Blur · ${ov.blurStyle || 'gaussian'}`;
                    return (
                      <div
                        key={ov.id}
                        style={{
                          position: 'relative',
                          height: 30,
                          borderBottom: '1px solid #141414',
                          background: isSel ? 'rgba(226, 180, 81, 0.04)' : undefined,
                          flexShrink: 0,
                        }}
                        onClick={seekFromEvent}
                      >
                        <div
                          className={`tl-el${isSel ? ' tl-selected' : ''}${isDraggingThis ? ' tl-ov-dragging' : ''}`}
                          data-tl-kind="ov"
                          data-tl-id={ov.id}
                          style={{
                            left,
                            width,
                            top: 3,
                            height: 24,
                            cursor: onUpdateOverlay
                              ? isDraggingThis && ovDragState?.mode === 'move'
                                ? 'grabbing'
                                : 'grab'
                              : 'pointer',
                            background: `${c}2e`,
                            border: `1px solid ${isSel ? 'var(--accent)' : c}`,
                            borderRadius: 4,
                            opacity: ov.visible === false ? 0.4 : 1,
                          }}
                          onMouseDown={(e) => startOverlayDrag(e, ov, 'move')}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!onUpdateOverlay) {
                              onSelectOverlay?.(ov.id);
                              onSeek(ov.startTime);
                            }
                          }}
                          title={`Layer ${ov.layer || 1} · ${label} (${fmtTime(ov.startTime, true)} → ${fmtTime(ov.endTime, true)}) · Kéo để di chuyển, kéo 2 mép để co giãn (giữ Alt tắt hít)`}
                        >
                          {onUpdateOverlay && (
                            <div
                              className="tl-ov-handle tl-ov-handle-l"
                              onMouseDown={(e) => startOverlayDrag(e, ov, 'resize-l')}
                              onClick={(e) => e.stopPropagation()}
                              title="Kéo mép trái để chỉnh thời điểm bắt đầu (giữ Alt để tắt hít)"
                            />
                          )}
                          {width >= 24 && (
                            <span
                              className="tl-el-label"
                              style={{
                                color: '#e9e9e7',
                                fontSize: 10.5,
                                paddingLeft: onUpdateOverlay ? 10 : 6,
                                paddingRight: onUpdateOverlay ? 10 : 6,
                              }}
                            >
                              {label}
                            </span>
                          )}
                          {onUpdateOverlay && (
                            <div
                              className="tl-ov-handle tl-ov-handle-r"
                              onMouseDown={(e) => startOverlayDrag(e, ov, 'resize-r')}
                              onClick={(e) => e.stopPropagation()}
                              title="Kéo mép phải để chỉnh thời điểm kết thúc (giữ Alt để tắt hít)"
                            />
                          )}
                        </div>
                        {isDraggingThis && (
                          <div
                            className="tl-ov-time-badge"
                            style={{
                              position: 'absolute',
                              left: left + width / 2,
                              top: -18,
                              transform: 'translateX(-50%)',
                            }}
                          >
                            {fmtTime(ovDragState.startTime, true)} → {fmtTime(ovDragState.endTime, true)}
                          </div>
                        )}
                      </div>
                    );
                  })}

              {/* Fixed Subtitle Track (#5DBAA0 teal) */}
              <div
                className={!showSubtitles ? 'tl-row-off' : ''}
                style={{
                  position: 'relative',
                  height: 38,
                  borderBottom: '1px solid #141414',
                  flexShrink: 0,
                }}
                onClick={seekFromEvent}
              >
                {segments.map((seg) => {
                  const left = seg.startTime * pxPerSec + 1;
                  const width = Math.max(8, (seg.endTime - seg.startTime) * pxPerSec - 2);
                  const spk = seg.speakerId ? speakerById.get(seg.speakerId) : undefined;
                  const gender = spk?.gender ?? seg.gender ?? null;
                  let chipBg: string | undefined;
                  let metaPrefix = '';
                  if (colorByVoice) {
                    if (spk?.color) {
                      chipBg = spk.color;
                    } else if (gender === 'nam') {
                      chipBg = '#5b9bd5';
                    } else if (gender === 'nữ') {
                      chipBg = '#e07a9a';
                    }
                    const tags = [spk?.name, gender === 'nam' ? 'Nam' : gender === 'nữ' ? 'Nữ' : null].filter(Boolean);
                    if (tags.length > 0) metaPrefix = `[${tags.join(' · ')}] `;
                  }
                  const textContent = seg.translation || seg.text || '';
                  const tooltip = `${metaPrefix}${textContent}${seg.speakerMixed ? ' (chồng giọng)' : ''}`;
                  const clipStyle: React.CSSProperties = {
                    left,
                    width,
                    top: 4,
                    height: 30,
                    cursor: 'pointer',
                    ...(chipBg
                      ? {
                          background: seg.speakerMixed
                            ? `repeating-linear-gradient(-45deg, ${chipBg}, ${chipBg} 6px, color-mix(in srgb, ${chipBg} 72%, #000) 6px, color-mix(in srgb, ${chipBg} 72%, #000) 10px)`
                            : chipBg,
                        }
                      : {}),
                  };
                  return (
                    <div
                      key={seg.id}
                      className={`tl-el tl-el-sub${seg.id === selectedId || selSegSet.has(seg.id) ? ' tl-selected' : ''}`}
                      data-tl-kind="seg"
                      data-tl-id={seg.id}
                      style={clipStyle}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(seg.id);
                        onSeek(seg.startTime);
                      }}
                      title={tooltip}
                    >
                      {width >= 20 && (
                        <span
                          className="tl-el-label"
                          style={chipBg ? { color: '#0a1016', fontWeight: 600 } : undefined}
                        >
                          {textContent || '...'}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Video Track */}
              <div
                style={{
                  position: 'relative',
                  height: 38,
                  borderBottom: '1px solid #141414',
                  flexShrink: 0,
                }}
                onClick={seekFromEvent}
              >
                {duration > 0 && (
                  <div
                    className="tl-el tl-el-video"
                    style={{ left: 1, width: Math.max(20, duration * pxPerSec - 2), top: 4, height: 30 }}
                  >
                    <span className="tl-el-label" style={{ color: 'var(--muted)' }}>
                      Video gốc · {fmtTime(duration)}
                    </span>
                  </div>
                )}
              </div>

              {/* TTS Audio Track (#8F5DBA purple with waveform stripes) */}
              <div
                className={muteTts ? 'tl-row-off' : ''}
                style={{
                  position: 'relative',
                  height: 38,
                  borderBottom: '1px solid #141414',
                  flexShrink: 0,
                }}
                onClick={seekFromEvent}
              >
                {segments
                  .filter((s) => Boolean(s.audioPath))
                  .map((seg) => {
                    const start = seg.plannedStart ?? seg.startTime;
                    const dur = seg.audioDuration || Math.max(0.2, seg.endTime - seg.startTime);
                    const left = start * pxPerSec + 1;
                    const width = Math.max(8, dur * pxPerSec - 2);
                    return (
                      <div
                        key={`tts-${seg.id}`}
                        className={`tl-el tl-el-tts${seg.id === selectedId || selSegSet.has(seg.id) ? ' tl-selected' : ''}`}
                      data-tl-kind="seg"
                      data-tl-id={seg.id}
                        style={{ left, width, top: 4, height: 30, cursor: 'pointer' }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelect(seg.id);
                          onSeek(start);
                        }}
                        title={`TTS · ${dur.toFixed(2)}s`}
                      >
                        {width >= 26 && (
                          <span className="tl-el-label" style={{ textShadow: '0 1px 2px rgba(0,0,0,0.6)' }}>
                            {dur.toFixed(1)}s
                          </span>
                        )}
                      </div>
                    );
                  })}
              </div>

              {/* Snap Guide Line during overlay drag/resize */}
              {ovDragState?.snapTime !== null && ovDragState?.snapTime !== undefined && (
                <div
                  className="tl-snap-guide"
                  style={{ left: ovDragState.snapTime * pxPerSec }}
                />
              )}

              {/* Playhead Stick + Handle */}
              <div
                id="playhead-stick"
                style={{ left: currentTime * pxPerSec }}
                onMouseDown={startScrub}
              >
                <div id="playhead-handle" onMouseDown={startScrub} />
              </div>
            </div>
          </div>

          {/* Custom Horizontal Scrollbar */}
          <div
            id="timeline-horizontal-scrollbar"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                const el = scrollContainerRef.current;
                if (!el) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = (e.clientX - rect.left) / Math.max(1, rect.width);
                el.scrollLeft = ratio * Math.max(0, el.scrollWidth - el.clientWidth);
              }
            }}
          >
            <div
              id="timeline-horizontal-scrollbar-thumb"
              style={{
                width: trackWidth > viewportW ? thumbW : '100%',
                transform: `translateX(${thumbLeft}px)`,
              }}
              onMouseDown={startThumbDrag}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
