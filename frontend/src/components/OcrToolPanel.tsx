import React, { useMemo } from 'react';
import type {
  OcrEngine,
  OcrModelSize,
  OcrSettings,
  OcrStatus,
  OcrVisionProvider,
} from '../types';

export interface OcrPanelStatusMessage {
  mode: 'info' | 'loading' | 'ok' | 'error';
  text: string;
}

interface OcrToolPanelProps {
  settings: OcrSettings;
  status: OcrStatus | null;
  drawMode: boolean;
  busy: boolean;
  hasVideo: boolean;
  cropPreviewUrl: string;
  resultMeta: string;
  originalText: string;
  translatedText: string;
  hasResult: boolean;
  message: OcrPanelStatusMessage | null;
  onClose: () => void;
  onToggleDrawMode: () => void;
  onScanFullFrame: () => void;
  onUpdateSettings: (patch: Partial<OcrSettings>) => void;
  onPreloadModel: (size: OcrModelSize) => void;
  onOriginalTextChange: (val: string) => void;
  onTranslatedTextChange: (val: string) => void;
  onManualTranslate: () => void;
  onCopy: (text: string, label: string) => void;
  onInsertText: () => void;
  onInsertBlurAndText: () => void;
}

const MODEL_TIERS: Array<{ key: OcrModelSize; title: string; sub: string }> = [
  { key: 'tiny', title: 'Tiny', sub: 'Siêu nhanh' },
  { key: 'small', title: 'Small', sub: 'Cân bằng' },
  { key: 'medium', title: 'Medium', sub: 'Chính xác' },
];

const VISION_PROVIDER_OPTIONS: Array<{ value: OcrVisionProvider; label: string }> = [
  { value: 'auto', label: 'Tự động (theo cài đặt)' },
  { value: 'gemini', label: 'Gemini API' },
  { value: 'custom', label: 'Custom Endpoint' },
  { value: 'openai', label: 'OpenAI API' },
  { value: 'grok', label: 'Grok (xAI)' },
  { value: 'groq', label: 'Groq API' },
];

const TARGET_LANG_OPTIONS = [
  { value: 'vi', label: 'Tiếng Việt' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文 (Chinese)' },
  { value: 'ja', label: '日本語 (Japanese)' },
  { value: 'ko', label: '한국어 (Korean)' },
];

export const OcrToolPanel: React.FC<OcrToolPanelProps> = ({
  settings,
  status,
  drawMode,
  busy,
  hasVideo,
  cropPreviewUrl,
  resultMeta,
  originalText,
  translatedText,
  hasResult,
  message,
  onClose,
  onToggleDrawMode,
  onScanFullFrame,
  onUpdateSettings,
  onPreloadModel,
  onOriginalTextChange,
  onTranslatedTextChange,
  onManualTranslate,
  onCopy,
  onInsertText,
  onInsertBlurAndText,
}) => {
  const isRapid = settings.engine === 'rapidocr';
  const rapidAvailable = status ? status.rapidocrAvailable : true;
  const loadedSizes = status?.loadedSizes || [];
  const isCurrentLoaded = loadedSizes.includes(settings.rapidocrModelSize);

  const modelSuggestions = useMemo(() => {
    const out: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    const addList = (arr?: Array<{ value: string; label: string }>) => {
      if (!arr) return;
      for (const item of arr) {
        if (!item?.value || seen.has(item.value)) continue;
        seen.add(item.value);
        out.push(item);
      }
    };
    if (settings.visionProvider !== 'auto') {
      addList(status?.providerModelsMap?.[settings.visionProvider]);
    }
    if (settings.visionProvider === 'custom' || settings.visionProvider === 'auto') {
      addList(status?.customModelsList);
    }
    return out;
  }, [settings.visionProvider, status]);

  const panelBtnBase: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    padding: '6px 9px',
    borderRadius: 7,
    border: '1px solid var(--border-2)',
    background: 'rgba(255,255,255,0.04)',
    color: 'var(--ink)',
    fontSize: 11.5,
    fontWeight: 500,
    cursor: busy ? 'not-allowed' : 'pointer',
    opacity: busy ? 0.55 : 1,
    transition: 'background 0.12s, border-color 0.12s, color 0.12s',
    lineHeight: 1.2,
  };

  const activeBtnStyle: React.CSSProperties = {
    background: 'var(--accent)',
    borderColor: 'var(--accent)',
    color: '#181203',
    fontWeight: 600,
  };

  const outlineAccStyle: React.CSSProperties = {
    background: 'var(--acc-dim)',
    borderColor: 'var(--acc-brd)',
    color: 'var(--accent)',
  };

  const labelRowStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    fontSize: 10,
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
    color: 'var(--muted)',
    fontWeight: 600,
    marginBottom: 4,
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    background: '#171715',
    border: '1px solid var(--border-2)',
    borderRadius: 6,
    color: 'var(--ink)',
    fontSize: 11.5,
    padding: '5px 8px',
    outline: 'none',
    fontFamily: 'inherit',
  };

  const miniIconBtn: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    border: 'none',
    background: 'transparent',
    color: 'var(--muted)',
    fontSize: 10.5,
    fontWeight: 500,
    cursor: busy ? 'not-allowed' : 'pointer',
    padding: '2px 4px',
    borderRadius: 4,
  };

  const msgColors =
    message?.mode === 'error'
      ? { bg: 'rgba(239,68,68,0.12)', bd: 'rgba(239,68,68,0.35)', fg: '#fca5a5', icon: 'error' }
      : message?.mode === 'loading'
        ? { bg: 'rgba(226,180,81,0.1)', bd: 'rgba(226,180,81,0.32)', fg: '#f5d88b', icon: 'progress_activity' }
        : message?.mode === 'ok'
          ? { bg: 'rgba(34,197,94,0.1)', bd: 'rgba(34,197,94,0.32)', fg: '#86efac', icon: 'check_circle' }
          : { bg: 'rgba(255,255,255,0.04)', bd: 'var(--border-2)', fg: 'var(--ink-2)', icon: 'info' };

  return (
    <div
      id="ocr-tool-panel"
      role="dialog"
      aria-label="Công cụ OCR quét chữ video"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        top: 10,
        right: 12,
        zIndex: 55,
        width: 326,
        maxHeight: 'calc(100% - 20px)',
        overflowY: 'auto',
        background: 'rgba(18, 18, 17, 0.96)',
        border: '1px solid var(--border-2)',
        borderRadius: 11,
        padding: 11,
        boxShadow: 'var(--shadow-2)',
        backdropFilter: 'blur(14px)',
        color: 'var(--ink)',
        fontSize: 12,
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 8,
          marginBottom: 9,
          borderBottom: '1px solid var(--border)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12.5 }}>
          <span className="material-symbols-rounded" style={{ fontSize: 17, color: 'var(--accent)' }}>
            document_scanner
          </span>
          <span>Quét chữ (OCR)</span>
        </div>
        <button
          type="button"
          title="Đóng"
          onClick={onClose}
          style={{ ...miniIconBtn, padding: 3 }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            close
          </span>
        </button>
      </div>

      {/* Primary actions */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <button
          type="button"
          disabled={busy || !hasVideo}
          onClick={onToggleDrawMode}
          style={{
            ...panelBtnBase,
            ...(drawMode ? activeBtnStyle : outlineAccStyle),
            opacity: busy || !hasVideo ? 0.5 : 1,
          }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
            crop_free
          </span>
          <span>{drawMode ? 'Đang chọn vùng' : 'Kéo chọn vùng'}</span>
        </button>
        <button
          type="button"
          disabled={busy || !hasVideo}
          onClick={onScanFullFrame}
          style={{ ...panelBtnBase, opacity: busy || !hasVideo ? 0.5 : 1 }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
            fit_screen
          </span>
          <span>Quét toàn khung</span>
        </button>
      </div>

      {/* Engine mode selector */}
      <div style={{ marginTop: 10 }}>
        <div style={labelRowStyle}>
          <span>Chế độ nhận diện</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {(
            [
              { key: 'rapidocr', label: 'RapidOCR v6' },
              { key: 'vision', label: 'Vision AI' },
            ] as Array<{ key: OcrEngine; label: string }>
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              disabled={busy}
              onClick={() => onUpdateSettings({ engine: item.key })}
              style={{
                ...panelBtnBase,
                ...(settings.engine === item.key ? activeBtnStyle : {}),
              }}
            >
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* RapidOCR PP-OCRv6 tiers */}
      {isRapid ? (
        <div style={{ marginTop: 10 }}>
          <div style={labelRowStyle}>
            <span>Model PP-OCRv6 (Local)</span>
            <button
              type="button"
              disabled={busy || !rapidAvailable}
              title="Tải trước model đã chọn"
              onClick={() => onPreloadModel(settings.rapidocrModelSize)}
              style={{ ...miniIconBtn, color: 'var(--accent)', fontSize: 10 }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                download
              </span>
              <span>Tải trước</span>
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 5 }}>
            {MODEL_TIERS.map((tier) => {
              const active = settings.rapidocrModelSize === tier.key;
              return (
                <button
                  key={tier.key}
                  type="button"
                  disabled={busy}
                  onClick={() => onUpdateSettings({ rapidocrModelSize: tier.key })}
                  style={{
                    ...panelBtnBase,
                    flexDirection: 'column',
                    gap: 1,
                    padding: '6px 4px',
                    ...(active ? activeBtnStyle : {}),
                  }}
                >
                  <span style={{ fontSize: 11.5, fontWeight: 600 }}>{tier.title}</span>
                  <span style={{ fontSize: 9.5, opacity: 0.78, fontWeight: 400 }}>{tier.sub}</span>
                </button>
              );
            })}
          </div>
          <div
            style={{
              marginTop: 5,
              fontSize: 10.5,
              color: !rapidAvailable ? '#fca5a5' : isCurrentLoaded ? '#86efac' : 'var(--muted)',
            }}
          >
            {!rapidAvailable
              ? 'Chưa cài gói rapidocr trên backend.'
              : isCurrentLoaded
                ? `RapidOCR ${status?.rapidocrVersion ? `v${status.rapidocrVersion}` : 'ONNX'} · PP-OCRv6 ${settings.rapidocrModelSize} đã nạp sẵn`
                : `RapidOCR ${status?.rapidocrVersion ? `v${status.rapidocrVersion}` : 'ONNX'} · PP-OCRv6 ${settings.rapidocrModelSize} (tự tải lần đầu dùng)`}
          </div>
        </div>
      ) : (
        /* Vision AI options */
        <div style={{ marginTop: 10 }}>
          <div style={labelRowStyle}>
            <span>Cấu hình Vision AI</span>
          </div>
          <select
            value={settings.visionProvider}
            onChange={(e) =>
              onUpdateSettings({ visionProvider: e.target.value as OcrVisionProvider })
            }
            style={{ ...inputStyle, marginBottom: 6 }}
            aria-label="Nhà cung cấp Vision AI"
          >
            {VISION_PROVIDER_OPTIONS.map((opt) => {
              const info =
                opt.value !== 'auto' ? status?.visionProviders?.[opt.value] : undefined;
              const suffix = info && !info.configured ? ' (chưa cấu hình)' : '';
              return (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                  {suffix}
                </option>
              );
            })}
          </select>
          <input
            type="text"
            value={settings.visionModel}
            list="paselsub-ocr-vision-models"
            onChange={(e) => onUpdateSettings({ visionModel: e.target.value })}
            placeholder={
              settings.visionProvider !== 'auto' &&
              status?.visionProviders?.[settings.visionProvider]?.defaultModel
                ? `Mặc định: ${status.visionProviders[settings.visionProvider].defaultModel}`
                : 'Model (để trống = mặc định)'
            }
            style={inputStyle}
            autoComplete="off"
          />
          <datalist id="paselsub-ocr-vision-models">
            {modelSuggestions.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </datalist>
        </div>
      )}

      {/* Auto-translate settings */}
      <div
        style={{
          marginTop: 10,
          paddingTop: 9,
          borderTop: '1px solid var(--border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 7,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span style={{ fontSize: 11.5, color: 'var(--ink)' }}>Tự động dịch sau khi quét</span>
          <label
            className="ez-switch"
            title="Bật để dịch ngay sau khi OCR, tắt để chỉ lấy text gốc"
          >
            <input
              type="checkbox"
              checked={settings.autoTranslate}
              onChange={(e) => onUpdateSettings({ autoTranslate: e.target.checked })}
            />
            <span className="ez-switch-track">
              <span className="ez-switch-thumb" />
            </span>
          </label>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>Dịch sang</span>
          <select
            value={settings.targetLang}
            onChange={(e) => onUpdateSettings({ targetLang: e.target.value })}
            style={inputStyle}
            aria-label="Ngôn ngữ đích OCR"
          >
            {TARGET_LANG_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Status message */}
      {message && (
        <div
          role="status"
          aria-live="polite"
          style={{
            marginTop: 9,
            padding: '6px 8px',
            borderRadius: 7,
            background: msgColors.bg,
            border: `1px solid ${msgColors.bd}`,
            color: msgColors.fg,
            fontSize: 11,
            lineHeight: 1.35,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 6,
          }}
        >
          <span
            className={`material-symbols-rounded${
              message.mode === 'loading' ? ' ez-update-spin' : ''
            }`}
            style={{ fontSize: 15, flex: 'none' }}
          >
            {msgColors.icon}
          </span>
          <span style={{ flex: 1, wordBreak: 'break-word' }}>{message.text}</span>
        </div>
      )}

      {/* Results */}
      {hasResult && (
        <div style={{ marginTop: 10, paddingTop: 9, borderTop: '1px solid var(--border)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            {cropPreviewUrl && (
              <img
                src={cropPreviewUrl}
                alt="Vùng ảnh OCR"
                style={{
                  width: 64,
                  height: 38,
                  objectFit: 'contain',
                  background: '#0a0a0a',
                  border: '1px solid var(--border-2)',
                  borderRadius: 5,
                  flex: 'none',
                }}
              />
            )}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--ink)' }}>
                Kết quả nhận diện
              </div>
              <div
                style={{
                  fontSize: 10.5,
                  color: 'var(--muted)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {resultMeta || '—'}
              </div>
            </div>
          </div>

          {/* Original text */}
          <div style={{ marginBottom: 7 }}>
            <div style={labelRowStyle}>
              <span>Text gốc</span>
              <button
                type="button"
                onClick={() => onCopy(originalText.trim(), 'text gốc')}
                style={miniIconBtn}
                title="Copy text gốc"
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                  content_copy
                </span>
                <span>Copy</span>
              </button>
            </div>
            <textarea
              rows={3}
              value={originalText}
              onChange={(e) => onOriginalTextChange(e.target.value)}
              placeholder="Chưa có văn bản…"
              style={{ ...inputStyle, resize: 'vertical', minHeight: 54, lineHeight: 1.4 }}
            />
          </div>

          {/* Translated text */}
          <div style={{ marginBottom: 9 }}>
            <div style={labelRowStyle}>
              <span>Bản dịch</span>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={onManualTranslate}
                  style={{ ...miniIconBtn, color: 'var(--accent)' }}
                  title="Dịch / Dịch lại"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                    translate
                  </span>
                  <span>Dịch</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCopy(translatedText.trim(), 'bản dịch')}
                  style={miniIconBtn}
                  title="Copy bản dịch"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                    content_copy
                  </span>
                  <span>Copy</span>
                </button>
              </div>
            </div>
            <textarea
              rows={3}
              value={translatedText}
              onChange={(e) => onTranslatedTextChange(e.target.value)}
              placeholder="Tắt tự dịch hoặc nhấn 'Dịch' khi cần…"
              style={{ ...inputStyle, resize: 'vertical', minHeight: 54, lineHeight: 1.4 }}
            />
          </div>

          {/* Insert to canvas */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <button
              type="button"
              disabled={!hasVideo}
              onClick={onInsertText}
              style={{ ...panelBtnBase, ...activeBtnStyle, opacity: hasVideo ? 1 : 0.5 }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                title
              </span>
              <span>Chèn lớp chữ</span>
            </button>
            <button
              type="button"
              disabled={!hasVideo}
              onClick={onInsertBlurAndText}
              style={{ ...panelBtnBase, ...outlineAccStyle, opacity: hasVideo ? 1 : 0.5 }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                blur_on
              </span>
              <span>Che mờ + Chữ</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
