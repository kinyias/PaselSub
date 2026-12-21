import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { OcrModelSize, OcrSettings, OcrStatus, OcrVideoRoiNorm } from './types';

export interface OcrStatusMessage {
  mode: 'info' | 'loading' | 'ok' | 'error';
  text: string;
}

export interface OcrRoiPct {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrTimingState {
  startTime: number;
  endTime: number;
  method?: 'ocr_hybrid' | 'visual_fallback' | 'manual';
  probes?: number;
  hitStartBoundary?: boolean;
  hitEndBoundary?: boolean;
  elapsedMs?: number;
}

const DEFAULT_SETTINGS: OcrSettings = {
  engine: 'rapidocr',
  rapidocrModelSize: 'small',
  visionProvider: 'auto',
  visionModel: '',
  autoTranslate: true,
  autoDetectTiming: true,
  timingMaxSearchSec: 45,
  targetLang: 'vi',
  sourceLang: 'auto',
};

export function useOcrTool() {
  const [active, setActive] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detectingTiming, setDetectingTiming] = useState(false);
  const [status, setStatus] = useState<OcrStatus | null>(null);
  const [settings, setSettings] = useState<OcrSettings>(DEFAULT_SETTINGS);
  const [message, setMessage] = useState<OcrStatusMessage | null>(null);
  const [cropPreviewUrl, setCropPreviewUrl] = useState('');
  const [resultMeta, setResultMeta] = useState('');
  const [originalText, setOriginalText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [hasResult, setHasResult] = useState(false);
  const [openSeq, setOpenSeq] = useState(0);
  const [resultSeq, setResultSeq] = useState(0);
  const [lastRoiPct, setLastRoiPct] = useState<OcrRoiPct | null>(null);
  const [lastVideoRoiNorm, setLastVideoRoiNorm] = useState<OcrVideoRoiNorm | null>(null);
  const [lastAnchorTime, setLastAnchorTime] = useState<number | null>(null);
  const [lastVideoPath, setLastVideoPath] = useState<string>('');
  const [timing, setTiming] = useState<OcrTimingState | null>(null);

  const settingsTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (settingsTimerRef.current) {
        window.clearTimeout(settingsTimerRef.current);
      }
    };
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const st = await api.getOcrStatus();
      setStatus(st);
      if (st.settings) setSettings({ ...DEFAULT_SETTINGS, ...st.settings });
    } catch {
      // Backend might be restarting or offline
    }
  }, []);

  const openOcr = useCallback(
    (hasVideo: boolean) => {
      setActive(true);
      setDrawMode(hasVideo);
      setOpenSeq((n) => n + 1);
      refreshStatus();
    },
    [refreshStatus],
  );

  const closeOcr = useCallback(() => {
    setActive(false);
    setDrawMode(false);
  }, []);

  const toggleOcr = useCallback(
    (hasVideo: boolean) => {
      if (active) {
        closeOcr();
      } else {
        openOcr(hasVideo);
      }
    },
    [active, closeOcr, openOcr],
  );

  const updateSettings = useCallback((patch: Partial<OcrSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    const immediate = !('visionModel' in patch);
    if (immediate) {
      api.updateOcrSettings(patch).catch(() => {});
    } else {
      if (settingsTimerRef.current) window.clearTimeout(settingsTimerRef.current);
      settingsTimerRef.current = window.setTimeout(() => {
        api.updateOcrSettings(patch).catch(() => {});
      }, 450);
    }
  }, []);

  const preloadModel = useCallback(async (size: OcrModelSize) => {
    setBusy(true);
    setMessage({ mode: 'loading', text: `Đang tải trước PP-OCRv6 ${size}…` });
    try {
      const res = await api.preloadOcr(size);
      setStatus((prev) => (prev ? { ...prev, loadedSizes: res.loadedSizes } : prev));
      const ms = Number(res.elapsedMs || 0);
      setMessage({
        mode: 'ok',
        text: `Đã nạp sẵn PP-OCRv6 ${size} (${ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`}).`,
      });
    } catch (err) {
      setMessage({
        mode: 'error',
        text: `Lỗi tải model: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusy(false);
    }
  }, []);

  const runDetectTiming = useCallback(
    async (opts?: {
      videoPath?: string;
      anchorTime?: number;
      roi?: OcrVideoRoiNorm;
      targetText?: string;
      silentStartMsg?: boolean;
    }) => {
      const vPath = opts?.videoPath ?? lastVideoPath;
      const anchor = opts?.anchorTime ?? lastAnchorTime;
      const roi = opts?.roi ?? lastVideoRoiNorm;
      const text = (opts?.targetText ?? originalText).trim();

      if (!vPath || anchor === null || !roi) {
        setMessage({
          mode: 'error',
          text: 'Chưa có vùng chọn hoặc video để dò thời gian.',
        });
        return;
      }

      setDetectingTiming(true);
      setMessage({ mode: 'loading', text: 'Đang dò thời gian xuất hiện / biến mất…' });
      try {
        const res = await api.detectOcrTiming({
          videoPath: vPath,
          anchorTime: anchor,
          roi,
          targetText: text,
          maxSearchSec: settings.timingMaxSearchSec ?? 45,
          precisionSec: 0.06,
        });
        setTiming({
          startTime: res.startTime,
          endTime: res.endTime,
          method: res.method,
          probes: res.probes,
          hitStartBoundary: res.hitStartBoundary,
          hitEndBoundary: res.hitEndBoundary,
          elapsedMs: res.elapsedMs,
        });
        const dur = Math.max(0, res.endTime - res.startTime).toFixed(2);
        const ms = Number(res.elapsedMs || 0);
        const tStr = ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
        setMessage({
          mode: 'ok',
          text: `Đã dò thời gian: ${res.startTime.toFixed(2)}s → ${res.endTime.toFixed(2)}s (${dur}s · ${tStr}).`,
        });
      } catch (err) {
        setMessage({
          mode: 'error',
          text: `Lỗi dò thời gian: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setDetectingTiming(false);
      }
    },
    [lastVideoPath, lastAnchorTime, lastVideoRoiNorm, originalText, settings.timingMaxSearchSec],
  );

  const runExtract = useCallback(
    async (
      dataUrl: string,
      roiPct: OcrRoiPct | null,
      videoRoiNorm?: OcrVideoRoiNorm | null,
      anchorTime?: number,
      videoPath?: string,
    ) => {
      setCropPreviewUrl(dataUrl);
      setLastRoiPct(roiPct);
      setLastVideoRoiNorm(videoRoiNorm || null);
      setLastAnchorTime(typeof anchorTime === 'number' ? anchorTime : null);
      if (videoPath !== undefined) setLastVideoPath(videoPath);
      setTiming(null);
      setHasResult(true);
      setResultSeq((n) => n + 1);
      setBusy(true);

      const engLabel =
        settings.engine === 'vision'
          ? `Vision AI${settings.visionModel ? ` (${settings.visionModel})` : ''}`
          : `PP-OCRv6 ${settings.rapidocrModelSize}`;
      setMessage({
        mode: 'loading',
        text: `${settings.autoTranslate ? 'Đang nhận diện & dịch' : 'Đang nhận diện'} bằng ${engLabel}…`,
      });

      let extractedText = '';
      let shouldAutoDetect = false;

      try {
        const res = await api.extractOcr({
          imageBase64: dataUrl,
          engine: settings.engine,
          modelSize: settings.rapidocrModelSize,
          autoTranslate: settings.autoTranslate,
          targetLang: settings.targetLang,
          sourceLang: settings.sourceLang,
          visionProvider: settings.visionProvider,
          visionModel: settings.visionModel,
        });
        extractedText = res.text || '';
        setOriginalText(extractedText);
        setTranslatedText(res.translated || '');

        if (res.engine === 'rapidocr' && res.modelSize) {
          setStatus((prev) => {
            if (!prev) return prev;
            const sz = res.modelSize as OcrModelSize;
            if (prev.loadedSizes.includes(sz)) return prev;
            return { ...prev, loadedSizes: [...prev.loadedSizes, sz] };
          });
        }

        const ms = Number(res.elapsedMs || 0);
        const timeStr = ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
        setResultMeta(`${res.model || res.engine} · ${timeStr}`);

        if (!extractedText.trim()) {
          setMessage({ mode: 'info', text: 'Không phát hiện chữ trong vùng đã chọn.' });
        } else if (res.translateError) {
          setMessage({ mode: 'error', text: `Đã lấy text nhưng lỗi dịch: ${res.translateError}` });
        } else {
          setMessage({ mode: 'ok', text: `Hoàn tất trong ${timeStr}.` });
        }

        shouldAutoDetect = Boolean(
          (settings.autoDetectTiming ?? true) &&
            extractedText.trim() &&
            videoPath &&
            videoRoiNorm &&
            typeof anchorTime === 'number',
        );
      } catch (err) {
        setMessage({
          mode: 'error',
          text: `Lỗi OCR: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setBusy(false);
      }

      if (shouldAutoDetect && videoPath && videoRoiNorm && typeof anchorTime === 'number') {
        await runDetectTiming({
          videoPath,
          anchorTime,
          roi: videoRoiNorm,
          targetText: extractedText,
        });
      }
    },
    [settings, runDetectTiming],
  );

  const runManualTranslate = useCallback(async () => {
    const text = originalText.trim();
    if (!text) {
      setMessage({ mode: 'error', text: 'Chưa có text gốc để dịch.' });
      return;
    }
    setBusy(true);
    setMessage({ mode: 'loading', text: 'Đang dịch văn bản OCR…' });
    try {
      const res = await api.translateOcr({
        text,
        targetLang: settings.targetLang,
        sourceLang: settings.sourceLang,
        visionProvider: settings.visionProvider,
        visionModel: settings.visionModel,
      });
      setTranslatedText(res.translated || '');
      setMessage({ mode: 'ok', text: `Đã dịch (${res.elapsedMs || 0}ms).` });
    } catch (err) {
      setMessage({
        mode: 'error',
        text: `Lỗi dịch: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBusy(false);
    }
  }, [originalText, settings]);

  const setTimingRange = useCallback((startTime: number, endTime: number) => {
    setTiming((prev) => ({
      ...(prev || {}),
      startTime: Math.max(0, Number(startTime.toFixed(2))),
      endTime: Math.max(0, Number(endTime.toFixed(2))),
      method: 'manual',
    }));
  }, []);

  const copyText = useCallback(async (text: string, label: string) => {
    if (!text) {
      setMessage({ mode: 'info', text: `Không có ${label} để copy.` });
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setMessage({ mode: 'ok', text: `Đã copy ${label}.` });
    } catch {
      setMessage({ mode: 'error', text: 'Không thể copy tự động trên trình duyệt.' });
    }
  }, []);

  const clearResult = useCallback(() => {
    setHasResult(false);
    setCropPreviewUrl('');
    setResultMeta('');
    setOriginalText('');
    setTranslatedText('');
    setLastRoiPct(null);
    setLastVideoRoiNorm(null);
    setLastAnchorTime(null);
    setTiming(null);
    setMessage(null);
  }, []);

  return {
    active,
    drawMode,
    busy,
    detectingTiming,
    status,
    settings,
    message,
    cropPreviewUrl,
    resultMeta,
    originalText,
    translatedText,
    hasResult,
    openSeq,
    resultSeq,
    lastRoiPct,
    lastVideoRoiNorm,
    lastAnchorTime,
    timing,
    refreshStatus,
    openOcr,
    closeOcr,
    toggleOcr,
    setDrawMode,
    updateSettings,
    preloadModel,
    runExtract,
    runDetectTiming,
    runManualTranslate,
    setTimingRange,
    copyText,
    setOriginalText,
    setTranslatedText,
    setMessage,
    clearResult,
  };
}

export type OcrToolController = ReturnType<typeof useOcrTool>;
