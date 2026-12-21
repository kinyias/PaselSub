import React, { useMemo } from 'react';
import type { OcrEngine, OcrModelSize, OcrVisionProvider } from '../types';
import type { OcrToolController } from '../useOcrTool';

interface OcrResultPanelProps {
  ocr: OcrToolController;
  hasVideo: boolean;
  onScanFullFrame: () => void;
  onToggleDrawMode: () => void;
  onInsert: (withBlur: boolean) => void;
  onSeek?: (time: number) => void;
}

const MODEL_TIERS: Array<{ key: OcrModelSize; title: string; sub: string }> = [
  { key: 'tiny', title: 'Tiny', sub: 'Siêu nhanh' },
  { key: 'small', title: 'Small', sub: 'Cân bằng' },
  { key: 'medium', title: 'Medium', sub: 'Chính xác' },
];

const VISION_PROVIDERS: Array<{ value: OcrVisionProvider; label: string }> = [
  { value: 'auto', label: 'Tự động (theo cài đặt)' },
  { value: 'gemini', label: 'Gemini API' },
  { value: 'custom', label: 'Custom Endpoint' },
  { value: 'openai', label: 'OpenAI API' },
  { value: 'grok', label: 'Grok (xAI)' },
  { value: 'groq', label: 'Groq API' },
];

const TARGET_LANGS = [
  { value: 'vi', label: 'Tiếng Việt' },
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文 (Chinese)' },
  { value: 'ja', label: '日本語 (Japanese)' },
  { value: 'ko', label: '한국어 (Korean)' },
];

export const OcrResultPanel: React.FC<OcrResultPanelProps> = ({
  ocr,
  hasVideo,
  onScanFullFrame,
  onToggleDrawMode,
  onInsert,
  onSeek,
}) => {
  const {
    busy,
    detectingTiming,
    drawMode,
    status,
    settings,
    hasResult,
    cropPreviewUrl,
    resultMeta,
    originalText,
    translatedText,
    timing,
    message,
  } = ocr;

  const isRapid = settings.engine === 'rapidocr';
  const rapidAvailable = status ? status.rapidocrAvailable : true;
  const isCurrentLoaded = (status?.loadedSizes || []).includes(settings.rapidocrModelSize);

  const modelSuggestions = useMemo(() => {
    const out: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    const add = (list?: Array<{ value: string; label: string }>) => {
      if (!list) return;
      for (const item of list) {
        if (!item?.value || seen.has(item.value)) continue;
        seen.add(item.value);
        out.push(item);
      }
    };
    if (settings.visionProvider !== 'auto') {
      add(status?.providerModelsMap?.[settings.visionProvider]);
    }
    if (settings.visionProvider === 'custom' || settings.visionProvider === 'auto') {
      add(status?.customModelsList);
    }
    return out;
  }, [settings.visionProvider, status]);

  const modelPlaceholder =
    settings.visionProvider !== 'auto' &&
    status?.visionProviders?.[settings.visionProvider]?.defaultModel
      ? `Mặc định: ${status.visionProviders[settings.visionProvider].defaultModel}`
      : 'Model (để trống = mặc định)';

  const msgColors =
    message?.mode === 'error'
      ? { bg: 'rgba(239,68,68,0.12)', bd: 'rgba(239,68,68,0.35)', fg: '#fca5a5', icon: 'error' }
      : message?.mode === 'loading'
        ? { bg: 'rgba(226,180,81,0.1)', bd: 'rgba(226,180,81,0.32)', fg: '#f5d88b', icon: 'progress_activity' }
        : message?.mode === 'ok'
          ? { bg: 'rgba(34,197,94,0.1)', bd: 'rgba(34,197,94,0.32)', fg: '#86efac', icon: 'check_circle' }
          : { bg: 'rgba(255,255,255,0.04)', bd: 'var(--border-2)', fg: 'var(--ink-2)', icon: 'info' };

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Header strip */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '10px 12px',
          borderBottom: '1px solid var(--line2)',
          flexShrink: 0,
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            style={{
              fontFamily: 'var(--disp)',
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.05em',
              textTransform: 'uppercase',
              color: 'var(--acc)',
              display: 'flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              document_scanner
            </span>
            Quét chữ (OCR)
          </div>
          {resultMeta && (
            <div
              style={{
                fontSize: 10.5,
                color: 'var(--muted)',
                marginTop: 2,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {resultMeta}
            </div>
          )}
        </div>
        <button
          type="button"
          className="ocr-panel-mini-btn"
          title="Đóng chế độ OCR (Esc)"
          onClick={ocr.closeOcr}
          style={{ padding: 4 }}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            close
          </span>
        </button>
      </div>

      {/* Scrollable body containing ALL OCR settings + results */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        {/* Primary scan actions */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          <button
            type="button"
            className={`ocr-sub-btn${drawMode ? ' active' : ' is-accent-tint'}`}
            disabled={busy || !hasVideo}
            onClick={onToggleDrawMode}
            style={{ height: 32, justifyContent: 'center' }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              crop_free
            </span>
            <span>{drawMode ? 'Đang chọn vùng' : 'Kéo chọn vùng'}</span>
          </button>
          <button
            type="button"
            className="ocr-sub-btn"
            disabled={busy || !hasVideo}
            onClick={onScanFullFrame}
            style={{
              height: 32,
              justifyContent: 'center',
              borderColor: 'var(--border-2)',
              background: 'rgba(255,255,255,0.03)',
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              fit_screen
            </span>
            <span>Toàn khung</span>
          </button>
        </div>

        {/* Settings card */}
        <div
          style={{
            background: 'rgba(255,255,255,0.02)',
            border: '1px solid var(--border-2)',
            borderRadius: 9,
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {/* Engine segmented switch */}
          <div>
            <label className="prop-label" style={{ display: 'block', marginBottom: 5 }}>
              Chế độ nhận diện
            </label>
            <div className="ocr-sub-seg" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', width: '100%' }}>
              {(
                [
                  { key: 'rapidocr', label: 'RapidOCR v6' },
                  { key: 'vision', label: 'Vision AI' },
                ] as Array<{ key: OcrEngine; label: string }>
              ).map((eng) => (
                <button
                  key={eng.key}
                  type="button"
                  className={`ocr-sub-btn${settings.engine === eng.key ? ' active' : ''}`}
                  disabled={busy}
                  onClick={() => ocr.updateSettings({ engine: eng.key })}
                  style={{ height: 26, width: '100%' }}
                >
                  {eng.label}
                </button>
              ))}
            </div>
          </div>

          {/* Engine-specific controls */}
          {isRapid ? (
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 5,
                }}
              >
                <label className="prop-label" style={{ margin: 0 }}>
                  Model PP-OCRv6 (Local)
                </label>
                <button
                  type="button"
                  className="ocr-panel-mini-btn"
                  disabled={busy || !rapidAvailable}
                  onClick={() => ocr.preloadModel(settings.rapidocrModelSize)}
                  title="Tải trước model đã chọn"
                  style={{ color: 'var(--accent)' }}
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
                      className={`ocr-sub-btn${active ? ' active' : ''}`}
                      disabled={busy}
                      onClick={() => ocr.updateSettings({ rapidocrModelSize: tier.key })}
                      style={{
                        height: 'auto',
                        flexDirection: 'column',
                        gap: 1,
                        padding: '6px 4px',
                        borderColor: active ? 'var(--accent)' : 'var(--border-2)',
                        background: active ? 'var(--accent)' : 'rgba(255,255,255,0.03)',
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
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label className="prop-label" style={{ margin: 0 }}>
                Cấu hình Vision AI
              </label>
              <select
                className="studio-select"
                value={settings.visionProvider}
                onChange={(e) =>
                  ocr.updateSettings({ visionProvider: e.target.value as OcrVisionProvider })
                }
                aria-label="Nhà cung cấp Vision AI"
              >
                {VISION_PROVIDERS.map((opt) => {
                  const info =
                    opt.value !== 'auto' ? status?.visionProviders?.[opt.value] : undefined;
                  return (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                      {info && !info.configured ? ' (chưa cấu hình)' : ''}
                    </option>
                  );
                })}
              </select>
              <input
                type="text"
                className="studio-input"
                value={settings.visionModel}
                list="paselsub-ocr-vision-models"
                onChange={(e) => ocr.updateSettings({ visionModel: e.target.value })}
                placeholder={modelPlaceholder}
                aria-label="Model Vision AI"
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
              paddingTop: 9,
              borderTop: '1px solid var(--border)',
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div className="ez-toggle-row" style={{ padding: 0 }}>
              <span className="ez-toggle-title" style={{ fontSize: 11.5 }}>
                Tự động dịch sau khi quét
              </span>
              <label
                className="ez-switch"
                title="Bật để dịch ngay sau khi OCR, tắt để chỉ lấy text gốc"
              >
                <input
                  type="checkbox"
                  checked={settings.autoTranslate}
                  onChange={(e) => ocr.updateSettings({ autoTranslate: e.target.checked })}
                />
                <span className="ez-switch-track">
                  <span className="ez-switch-thumb" />
                </span>
              </label>
            </div>
            <div className="ez-toggle-row" style={{ padding: 0 }}>
              <span className="ez-toggle-title" style={{ fontSize: 11.5 }}>
                Tự dò thời gian xuất hiện
              </span>
              <label
                className="ez-switch"
                title="Dùng PP-OCRv6 Tiny + so khớp biên để tự dò mốc start/end trên timeline"
              >
                <input
                  type="checkbox"
                  checked={settings.autoDetectTiming ?? true}
                  onChange={(e) => ocr.updateSettings({ autoDetectTiming: e.target.checked })}
                />
                <span className="ez-switch-track">
                  <span className="ez-switch-thumb" />
                </span>
              </label>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 11, color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                Dịch sang
              </span>
              <select
                className="studio-select"
                value={settings.targetLang}
                onChange={(e) => ocr.updateSettings({ targetLang: e.target.value })}
                aria-label="Ngôn ngữ đích OCR"
                style={{ flex: 1 }}
              >
                {TARGET_LANGS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Status banner */}
        {message && (
          <div
            role="status"
            aria-live="polite"
            style={{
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

        {/* Results or compact empty hint */}
        {!hasResult ? (
          <div
            style={{
              padding: '16px 12px',
              borderRadius: 8,
              border: '1px dashed var(--border-2)',
              textAlign: 'center',
              color: 'var(--faint)',
              fontSize: 11,
              lineHeight: 1.45,
            }}
          >
            {drawMode
              ? 'Kéo chuột khoanh bất kỳ vùng title / note nào trên video để quét — nhấn Esc để hủy.'
              : 'Nhấn "Kéo chọn vùng" hoặc "Toàn khung" để bắt đầu nhận diện chữ trên video.'}
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              paddingTop: 4,
              borderTop: '1px solid var(--border)',
            }}
          >
            {cropPreviewUrl && (
              <div
                style={{
                  width: '100%',
                  background: '#0a0a0a',
                  border: '1px solid var(--border-2)',
                  borderRadius: 8,
                  overflow: 'hidden',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 4,
                }}
              >
                <img
                  src={cropPreviewUrl}
                  alt="Vùng ảnh đã quét OCR"
                  style={{
                    width: '100%',
                    maxHeight: 116,
                    objectFit: 'contain',
                    display: 'block',
                    borderRadius: 4,
                  }}
                />
              </div>
            )}

            <div className="prop-field">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 4,
                }}
              >
                <label className="prop-label" style={{ margin: 0 }}>
                  Text gốc
                </label>
                <button
                  type="button"
                  className="ocr-panel-mini-btn"
                  onClick={() => ocr.copyText(originalText.trim(), 'text gốc')}
                  title="Copy text gốc"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                    content_copy
                  </span>
                  Copy
                </button>
              </div>
              <textarea
                rows={4}
                className="studio-input"
                value={originalText}
                onChange={(e) => ocr.setOriginalText(e.target.value)}
                placeholder="Chưa có văn bản…"
                style={{ resize: 'vertical', minHeight: 72, lineHeight: 1.45, fontSize: 12 }}
              />
            </div>

            <div className="prop-field">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 4,
                }}
              >
                <label className="prop-label" style={{ margin: 0 }}>
                  Bản dịch
                </label>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    className="ocr-panel-mini-btn"
                    disabled={busy}
                    onClick={ocr.runManualTranslate}
                    title="Dịch hoặc dịch lại từ text gốc"
                    style={{ color: 'var(--accent)' }}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                      translate
                    </span>
                    Dịch
                  </button>
                  <button
                    type="button"
                    className="ocr-panel-mini-btn"
                    onClick={() => ocr.copyText(translatedText.trim(), 'bản dịch')}
                    title="Copy bản dịch"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                      content_copy
                    </span>
                    Copy
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                className="studio-input"
                value={translatedText}
                onChange={(e) => ocr.setTranslatedText(e.target.value)}
                placeholder="Tắt tự dịch hoặc nhấn 'Dịch' khi cần…"
                style={{ resize: 'vertical', minHeight: 72, lineHeight: 1.45, fontSize: 12 }}
              />
            </div>

            {/* Timing range detection */}
            <div
              style={{
                background: 'rgba(255,255,255,0.02)',
                border: '1px solid var(--border-2)',
                borderRadius: 8,
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
              >
                <label className="prop-label" style={{ margin: 0 }}>
                  Thời gian hiển thị
                  {timing?.method && timing.method !== 'manual' && (
                    <span style={{ color: 'var(--faint)', fontWeight: 500, marginLeft: 5, textTransform: 'none' }}>
                      {timing.method === 'ocr_hybrid' ? 'OCR' : 'Edge'}
                      {timing.elapsedMs ? ` · ${timing.elapsedMs >= 1000 ? `${(timing.elapsedMs / 1000).toFixed(1)}s` : `${timing.elapsedMs}ms`}` : ''}
                    </span>
                  )}
                </label>
                <button
                  type="button"
                  className="ocr-panel-mini-btn"
                  disabled={busy || detectingTiming || !hasVideo}
                  onClick={() => ocr.runDetectTiming()}
                  title="Dò lại mốc xuất hiện / biến mất của chữ trên video"
                  style={{ color: 'var(--accent)' }}
                >
                  <span
                    className={`material-symbols-rounded${detectingTiming ? ' ez-update-spin' : ''}`}
                    style={{ fontSize: 13 }}
                  >
                    {detectingTiming ? 'progress_activity' : 'manage_search'}
                  </span>
                  <span>{detectingTiming ? 'Đang dò…' : 'Dò thời gian'}</span>
                </button>
              </div>

              {timing ? (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 5 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                      <input
                        type="number"
                        step={0.05}
                        min={0}
                        className="studio-input"
                        value={timing.startTime}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (Number.isFinite(v)) ocr.setTimingRange(v, Math.max(v + 0.1, timing.endTime));
                        }}
                        style={{ fontFamily: 'var(--mono)', fontSize: 11, padding: '3px 6px' }}
                        aria-label="Mốc bắt đầu (giây)"
                      />
                      {onSeek && (
                        <button
                          type="button"
                          className="ocr-panel-mini-btn"
                          title="Nhảy tới mốc bắt đầu"
                          onClick={() => onSeek(timing.startTime)}
                          style={{ padding: 3 }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                            first_page
                          </span>
                        </button>
                      )}
                    </div>
                    <span style={{ color: 'var(--muted)', fontSize: 11 }}>→</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                      <input
                        type="number"
                        step={0.05}
                        min={0}
                        className="studio-input"
                        value={timing.endTime}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (Number.isFinite(v)) ocr.setTimingRange(Math.min(timing.startTime, v - 0.1), v);
                        }}
                        style={{ fontFamily: 'var(--mono)', fontSize: 11, padding: '3px 6px' }}
                        aria-label="Mốc kết thúc (giây)"
                      />
                      {onSeek && (
                        <button
                          type="button"
                          className="ocr-panel-mini-btn"
                          title="Nhảy tới mốc kết thúc"
                          onClick={() => onSeek(timing.endTime)}
                          style={{ padding: 3 }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                            last_page
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--muted)' }}>
                    <span>Thời lượng: {Math.max(0, timing.endTime - timing.startTime).toFixed(2)}s</span>
                    {timing.probes !== undefined && <span>{timing.probes} frame</span>}
                  </div>
                  {(timing.hitStartBoundary || timing.hitEndBoundary) && (
                    <div style={{ fontSize: 10, color: '#f5d88b' }}>
                      Chữ vẫn còn ở giới hạn dò — hãy kiểm tra hoặc chỉnh tay nếu cần.
                    </div>
                  )}
                </>
              ) : (
                <div style={{ fontSize: 10.5, color: 'var(--faint)' }}>
                  {detectingTiming
                    ? 'Đang quét nhanh quanh mốc hiện tại…'
                    : 'Chưa có mốc dò — khi chèn sẽ mặc định 5s từ vị trí hiện tại.'}
                </div>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button
                type="button"
                className="btn--primary"
                disabled={!hasVideo}
                onClick={() => onInsert(false)}
                style={{ height: 34, fontSize: 11.5, padding: '0 8px' }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                  title
                </span>
                Chèn lớp chữ
              </button>
              <button
                type="button"
                className="ocr-sub-btn is-accent-tint"
                disabled={!hasVideo}
                onClick={() => onInsert(true)}
                style={{ height: 34, fontSize: 11.5, justifyContent: 'center' }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                  blur_on
                </span>
                Che mờ + Chữ
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
