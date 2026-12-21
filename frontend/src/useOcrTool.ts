import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { OcrModelSize, OcrSettings, OcrStatus } from './types';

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

const DEFAULT_SETTINGS: OcrSettings = {
  engine: 'rapidocr',
  rapidocrModelSize: 'small',
  visionProvider: 'auto',
  visionModel: '',
  autoTranslate: true,
  targetLang: 'vi',
  sourceLang: 'auto',
};

export function useOcrTool() {
  const [active, setActive] = useState(false);
  const [drawMode, setDrawMode] = useState(false);
  const [busy, setBusy] = useState(false);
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
      if (st.settings) setSettings(st.settings);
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

  const runExtract = useCallback(
    async (dataUrl: string, roiPct: OcrRoiPct | null) => {
      setCropPreviewUrl(dataUrl);
      setLastRoiPct(roiPct);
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
        setOriginalText(res.text || '');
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

        if (!res.text?.trim()) {
          setMessage({ mode: 'info', text: 'Không phát hiện chữ trong vùng đã chọn.' });
        } else if (res.translateError) {
          setMessage({ mode: 'error', text: `Đã lấy text nhưng lỗi dịch: ${res.translateError}` });
        } else {
          setMessage({ mode: 'ok', text: `Hoàn tất trong ${timeStr}.` });
        }
      } catch (err) {
        setMessage({
          mode: 'error',
          text: `Lỗi OCR: ${err instanceof Error ? err.message : String(err)}`,
        });
      } finally {
        setBusy(false);
      }
    },
    [settings],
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
    setMessage(null);
  }, []);

  return {
    active,
    drawMode,
    busy,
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
    refreshStatus,
    openOcr,
    closeOcr,
    toggleOcr,
    setDrawMode,
    updateSettings,
    preloadModel,
    runExtract,
    runManualTranslate,
    copyText,
    setOriginalText,
    setTranslatedText,
    setMessage,
    clearResult,
  };
}

export type OcrToolController = ReturnType<typeof useOcrTool>;
