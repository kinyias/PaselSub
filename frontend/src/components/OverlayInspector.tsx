import React, { useState } from 'react';
import { useSubtitleFonts } from '../subtitleFonts';
import type { BlurStyle, OverlayItem } from '../types';
import { baseName, fmtTime } from '../utils';
import { FontPickerModal } from './FontPickerModal';

interface OverlayInspectorProps {
  overlays: OverlayItem[];
  selectedOverlay: OverlayItem | null;
  videoDuration?: number;
  onSelectOverlay: (id: string | null) => void;
  onUpdateOverlay: (id: string, patch: Partial<OverlayItem>) => void;
  onMoveOverlayLayer?: (id: string, direction: 'up' | 'down') => void;
  onDeleteOverlay: (id: string) => void;
  onDuplicateOverlay: (id: string) => void;
  onChangeImage?: (id: string) => void;
  onSeek?: (time: number) => void;
}

const TYPE_META: Record<OverlayItem['type'], { icon: string; label: string; color: string }> = {
  text: { icon: 'title', label: 'Chữ', color: '#5dbaa0' },
  rect: { icon: 'crop_square', label: 'Khối màu', color: '#ba8f5d' },
  image: { icon: 'image', label: 'Ảnh', color: '#5d93ba' },
  blur: { icon: 'blur_on', label: 'Làm mờ', color: '#ba5d7a' },
};

const BLUR_STYLES: Array<{ value: BlurStyle; label: string }> = [
  { value: 'gaussian', label: 'Gaussian Blur' },
  { value: 'pixelate', label: 'Pixelate / Mosaic' },
  { value: 'blurStrip', label: 'Blur Strip (phủ tối)' },
  { value: 'frostedGlass', label: 'Frosted Glass' },
  { value: 'removeLogo', label: 'Xóa Logo (Delogo)' },
  { value: 'removeSubtitle', label: 'Xóa Phụ Đề (Delogo)' },
];

export const OverlayInspector: React.FC<OverlayInspectorProps> = ({
  overlays,
  selectedOverlay,
  videoDuration = 0,
  onSelectOverlay,
  onUpdateOverlay,
  onMoveOverlayLayer,
  onDeleteOverlay,
  onDuplicateOverlay,
  onChangeImage,
  onSeek,
}) => {
  const subtitleFonts = useSubtitleFonts();
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fxOpen, setFxOpen] = useState({ blend: true, stroke: true, bg: true, shadow: false });
  const ov = selectedOverlay;
  const sortedOverlays = [...overlays].sort((a, b) => (b.layer || 1) - (a.layer || 1));
  const ovIdx = ov ? sortedOverlays.findIndex((item) => item.id === ov.id) : -1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Overlay list */}
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 6,
          }}
        >
          <span style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Lớp phủ ({overlays.length})
          </span>
          {ov && (
            <button
              type="button"
              onClick={() => onSelectOverlay(null)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--accent)',
                fontSize: 11,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              Chỉnh phụ đề
            </button>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 150, overflowY: 'auto' }}>
          {sortedOverlays.map((item) => {
            const meta = TYPE_META[item.type];
            const active = item.id === ov?.id;
            const name =
              item.label ||
              (item.type === 'text'
                ? item.text?.slice(0, 24) || 'Lớp chữ'
                : item.type === 'image' && item.src
                  ? baseName(item.src)
                  : meta.label);
            return (
              <div
                key={item.id}
                onClick={() => {
                  onSelectOverlay(item.id);
                  onSeek?.(item.startTime);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '5px 7px',
                  borderRadius: 6,
                  border: `1px solid ${active ? 'var(--acc-brd)' : 'var(--border-2)'}`,
                  background: active ? 'var(--acc-dim)' : 'var(--panel-2)',
                  cursor: 'pointer',
                  opacity: item.visible === false ? 0.45 : 1,
                }}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: meta.color, flexShrink: 0 }}>
                  {meta.icon}
                </span>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 11.5,
                    color: 'var(--ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {name}
                </span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--muted)', flexShrink: 0 }}>
                  {fmtTime(item.startTime)}
                </span>
                <button
                  type="button"
                  title={item.visible === false ? 'Hiện lớp' : 'Ẩn lớp'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateOverlay(item.id, { visible: item.visible === false ? true : false });
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--muted)',
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    {item.visible === false ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected overlay inspector */}
      {ov && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            paddingTop: 10,
            borderTop: '1px solid var(--border-2)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--ink)' }}>
              <span className="material-symbols-rounded" style={{ fontSize: 16, color: TYPE_META[ov.type].color }}>
                {TYPE_META[ov.type].icon}
              </span>
              {TYPE_META[ov.type].label}
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              {onMoveOverlayLayer && (
                <>
                  <button
                    type="button"
                    className="btn-sec"
                    style={{ height: 24, padding: '0 6px', fontSize: 11 }}
                    title="Đưa lên layer trên"
                    disabled={ovIdx <= 0}
                    onClick={() => onMoveOverlayLayer(ov.id, 'up')}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 13 }}>arrow_upward</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sec"
                    style={{ height: 24, padding: '0 6px', fontSize: 11 }}
                    title="Đưa xuống layer dưới"
                    disabled={ovIdx < 0 || ovIdx >= sortedOverlays.length - 1}
                    onClick={() => onMoveOverlayLayer(ov.id, 'down')}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 13 }}>arrow_downward</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="btn-sec"
                style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                title="Nhân bản lớp"
                onClick={() => onDuplicateOverlay(ov.id)}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>content_copy</span>
              </button>
              <button
                type="button"
                className="btn-sec"
                style={{ height: 24, padding: '0 8px', fontSize: 11, color: 'var(--danger)' }}
                title="Xóa lớp"
                onClick={() => onDeleteOverlay(ov.id)}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 13 }}>delete</span>
              </button>
            </div>
          </div>

          {/* Timing */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Bắt đầu (s)
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  className="studio-input"
                  style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}
                  value={Number(ov.startTime.toFixed(2))}
                  onChange={(e) => {
                    const v = Math.max(0, parseFloat(e.target.value) || 0);
                    onUpdateOverlay(ov.id, { startTime: v, endTime: Math.max(v + 0.2, ov.endTime) });
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Kết thúc (s)
                <input
                  type="number"
                  step={0.1}
                  min={0.2}
                  className="studio-input"
                  style={{ fontFamily: 'var(--mono)', fontSize: 11.5 }}
                  value={Number(ov.endTime.toFixed(2))}
                  onChange={(e) => {
                    const v = Math.max(ov.startTime + 0.2, parseFloat(e.target.value) || 0.2);
                    onUpdateOverlay(ov.id, { endTime: v });
                  }}
                />
              </label>
            </div>
            <button
              type="button"
              className="btn-sec"
              style={{ width: '100%', height: 28, fontSize: 11.5 }}
              disabled={videoDuration <= 0}
              title={
                videoDuration > 0
                  ? `Đặt thời gian phủ toàn bộ video (00:00 → ${fmtTime(videoDuration)})`
                  : 'Cần mở video để lấy tổng thời lượng'
              }
              onClick={() => {
                if (videoDuration <= 0) return;
                onUpdateOverlay(ov.id, {
                  startTime: 0,
                  endTime: Number(videoDuration.toFixed(3)),
                });
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                width_full
              </span>
              Full timeline ({videoDuration > 0 ? fmtTime(videoDuration) : '--:--'})
            </button>
          </div>

          {/* Position & size (%) */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
            {(
              [
                ['x', 'X %'],
                ['y', 'Y %'],
                ['width', 'W %'],
                ['height', 'H %'],
              ] as const
            ).map(([field, label]) => (
              <label key={field} style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10, color: 'var(--muted)' }}>
                {label}
                <input
                  type="number"
                  step={1}
                  min={field === 'width' || field === 'height' ? 2 : 0}
                  max={100}
                  className="studio-input"
                  style={{ fontFamily: 'var(--mono)', fontSize: 11, padding: '4px 5px' }}
                  value={Math.round(ov[field])}
                  onChange={(e) => {
                    const num = parseFloat(e.target.value);
                    if (!Number.isFinite(num)) return;
                    const min = field === 'width' || field === 'height' ? 2 : 0;
                    onUpdateOverlay(ov.id, { [field]: Math.max(min, Math.min(100, num)) });
                  }}
                />
              </label>
            ))}
          </div>

          {/* TEXT controls (full parity with Subtitle inspector) */}
          {ov.type === 'text' && (
            <>
              <div className="prop-field">
                <label className="prop-label">Nội dung chữ</label>
                <textarea
                  rows={2}
                  className="studio-input"
                  style={{ resize: 'vertical', fontSize: 12 }}
                  value={ov.text || ''}
                  onChange={(e) => onUpdateOverlay(ov.id, { text: e.target.value })}
                />
              </div>

              <div className="prop-field">
                <label className="prop-label">Cỡ chữ (px)</label>
                <div className="prop-fx-row">
                  <input
                    type="range"
                    min={12}
                    max={96}
                    step={1}
                    style={{ flex: 1 }}
                    value={ov.fontSize ?? 28}
                    onChange={(e) => onUpdateOverlay(ov.id, { fontSize: parseInt(e.target.value, 10) })}
                  />
                  <span className="prop-fx-val">{ov.fontSize ?? 28}</span>
                </div>
              </div>

              <div className="prop-field">
                <label className="prop-label">Phông chữ ({subtitleFonts.length})</label>
                <button
                  id="ov-prop-font-family-btn"
                  type="button"
                  onClick={() => setFontPickerOpen(true)}
                  className="studio-input flex items-center justify-between cursor-pointer"
                  style={{ height: 34, padding: '0 10px', textAlign: 'left' }}
                >
                  <span
                    style={{
                      fontFamily: `"${ov.fontFamily || 'Manrope'}", sans-serif`,
                      fontSize: 13.5,
                      color: 'var(--ink)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ov.fontFamily || 'Manrope'}
                  </span>
                  <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--muted)' }}>
                    unfold_more
                  </span>
                </button>
              </div>

              <div className="prop-field">
                <label className="prop-label">Màu chữ</label>
                <div className="prop-color-row">
                  <input
                    type="color"
                    value={ov.fontColor || '#FFFFFF'}
                    onChange={(e) => onUpdateOverlay(ov.id, { fontColor: e.target.value })}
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
                    value={ov.fontColor || '#FFFFFF'}
                    onChange={(e) => onUpdateOverlay(ov.id, { fontColor: e.target.value })}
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
                      value={Math.round((ov.opacity ?? 1) * 100)}
                      style={{ flex: 1 }}
                      onChange={(e) => onUpdateOverlay(ov.id, { opacity: Number(e.target.value) / 100 })}
                    />
                    <span className="prop-fx-val">{Math.round((ov.opacity ?? 1) * 100)}%</span>
                  </div>
                )}
              </div>

              {/* Viền (Stroke) */}
              <div style={{ border: '1px solid var(--border-2)', borderRadius: 8, padding: '8px 10px', background: 'rgba(255,255,255,0.015)' }}>
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 cursor-pointer" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={ov.strokeEnabled ?? false}
                      onChange={(e) => onUpdateOverlay(ov.id, { strokeEnabled: e.target.checked })}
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
                        value={ov.strokeColor || '#000000'}
                        onChange={(e) => onUpdateOverlay(ov.id, { strokeColor: e.target.value })}
                        style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ flex: 1, fontFamily: 'var(--mono)' }}
                        value={ov.strokeColor || '#000000'}
                        onChange={(e) => onUpdateOverlay(ov.id, { strokeColor: e.target.value })}
                      />
                    </div>
                    <div className="prop-fx-row">
                      <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Độ dày</span>
                      <input
                        type="range"
                        min={0}
                        max={40}
                        value={ov.strokeWidth ?? 15}
                        style={{ flex: 1 }}
                        onChange={(e) => onUpdateOverlay(ov.id, { strokeWidth: Number(e.target.value) })}
                      />
                      <span className="prop-fx-val">{ov.strokeWidth ?? 15}</span>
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
                      checked={ov.bgEnabled ?? true}
                      onChange={(e) => onUpdateOverlay(ov.id, { bgEnabled: e.target.checked })}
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
                        value={ov.backgroundColor || '#000000'}
                        onChange={(e) => onUpdateOverlay(ov.id, { backgroundColor: e.target.value })}
                        style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ flex: 1, fontFamily: 'var(--mono)' }}
                        value={ov.backgroundColor || '#000000'}
                        onChange={(e) => onUpdateOverlay(ov.id, { backgroundColor: e.target.value })}
                      />
                    </div>
                    <div className="prop-fx-row">
                      <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Độ mờ</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round(((ov.bgOpacity ?? 0.5) <= 1 ? (ov.bgOpacity ?? 0.5) * 100 : (ov.bgOpacity ?? 50)))}
                        style={{ flex: 1 }}
                        onChange={(e) => onUpdateOverlay(ov.id, { bgOpacity: Number(e.target.value) / 100 })}
                      />
                      <span className="prop-fx-val">
                        {Math.round(((ov.bgOpacity ?? 0.5) <= 1 ? (ov.bgOpacity ?? 0.5) * 100 : (ov.bgOpacity ?? 50)))}%
                      </span>
                    </div>
                    <div className="prop-fx-row">
                      <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Bo góc</span>
                      <input
                        id="ov-prop-bg-radius"
                        type="range"
                        min={0}
                        max={30}
                        step={1}
                        value={ov.bgRadius ?? 6}
                        style={{ flex: 1 }}
                        onChange={(e) => onUpdateOverlay(ov.id, { bgRadius: Number(e.target.value) })}
                      />
                      <span className="prop-fx-val">{ov.bgRadius ?? 6}px</span>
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
                      checked={Boolean(ov.shadowEnabled)}
                      onChange={(e) => onUpdateOverlay(ov.id, { shadowEnabled: e.target.checked })}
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
                        value={ov.shadowColor || '#000000'}
                        onChange={(e) => onUpdateOverlay(ov.id, { shadowColor: e.target.value })}
                        style={{ width: 32, height: 26, border: '1px solid var(--border-input)', borderRadius: 5, background: '#1c1c1a', cursor: 'pointer' }}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ flex: 1, fontFamily: 'var(--mono)' }}
                        value={ov.shadowColor || '#000000'}
                        onChange={(e) => onUpdateOverlay(ov.id, { shadowColor: e.target.value })}
                      />
                    </div>
                    <div className="prop-fx-row">
                      <span style={{ fontSize: 11, color: 'var(--muted)', minWidth: 52 }}>Nhòe</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={ov.shadowBlur ?? 20}
                        style={{ flex: 1 }}
                        onChange={(e) => onUpdateOverlay(ov.id, { shadowBlur: Number(e.target.value) })}
                      />
                      <span className="prop-fx-val">{ov.shadowBlur ?? 20}%</span>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {/* RECT / SHAPE controls */}
          {ov.type === 'rect' && (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Màu nền
                  <input
                    type="color"
                    value={ov.color || '#10b981'}
                    onChange={(e) => onUpdateOverlay(ov.id, { color: e.target.value })}
                    style={{ width: '100%', height: 28, background: 'transparent', border: '1px solid var(--border-input)', borderRadius: 6, cursor: 'pointer' }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Màu viền
                  <input
                    type="color"
                    value={ov.borderColor || ov.color || '#10b981'}
                    onChange={(e) => onUpdateOverlay(ov.id, { borderColor: e.target.value })}
                    style={{ width: '100%', height: 28, background: 'transparent', border: '1px solid var(--border-input)', borderRadius: 6, cursor: 'pointer' }}
                  />
                </label>
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Độ trong suốt ({Math.round((ov.opacity ?? 0.65) * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={ov.opacity ?? 0.65}
                  onChange={(e) => onUpdateOverlay(ov.id, { opacity: parseFloat(e.target.value) })}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Độ dày viền ({ov.borderWidth ?? 2}px)
                <input
                  type="range"
                  min={0}
                  max={20}
                  step={1}
                  value={ov.borderWidth ?? 2}
                  onChange={(e) => onUpdateOverlay(ov.id, { borderWidth: parseInt(e.target.value, 10) })}
                />
              </label>
            </>
          )}

          {/* IMAGE controls */}
          {ov.type === 'image' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontFamily: 'var(--mono)',
                    fontSize: 11,
                    color: 'var(--muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={ov.src}
                >
                  {ov.src ? baseName(ov.src) : 'Chưa chọn ảnh'}
                </span>
                {onChangeImage && (
                  <button type="button" className="btn-sec" style={{ height: 26, fontSize: 11 }} onClick={() => onChangeImage(ov.id)}>
                    Đổi ảnh
                  </button>
                )}
              </div>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Độ rõ ảnh ({Math.round((ov.opacity ?? 1) * 100)}%)
                <input
                  type="range"
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={ov.opacity ?? 1}
                  onChange={(e) => onUpdateOverlay(ov.id, { opacity: parseFloat(e.target.value) })}
                />
              </label>
            </>
          )}

          {/* BLUR controls */}
          {ov.type === 'blur' && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Kiểu làm mờ
                <select
                  className="studio-select"
                  value={ov.blurStyle || 'gaussian'}
                  onChange={(e) => onUpdateOverlay(ov.id, { blurStyle: e.target.value as BlurStyle })}
                >
                  {BLUR_STYLES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                Làm mềm viền ({(ov.softness ?? 0.5).toFixed(2)})
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={ov.softness ?? 0.5}
                  onChange={(e) => onUpdateOverlay(ov.id, { softness: parseFloat(e.target.value) })}
                />
              </label>
              {(ov.blurStyle === 'gaussian' || ov.blurStyle === 'blurStrip' || ov.blurStyle === 'frostedGlass' || !ov.blurStyle) && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Cường độ mờ ({ov.blurOpacity ?? 100}%)
                  <input
                    type="range"
                    min={0}
                    max={500}
                    step={5}
                    value={ov.blurOpacity ?? 100}
                    onChange={(e) => onUpdateOverlay(ov.id, { blurOpacity: parseInt(e.target.value, 10) })}
                  />
                </label>
              )}
              {ov.blurStyle === 'pixelate' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Cỡ ô mosaic ({ov.pixelSize ?? 16}px)
                  <input
                    type="range"
                    min={4}
                    max={48}
                    step={1}
                    value={ov.pixelSize ?? 16}
                    onChange={(e) => onUpdateOverlay(ov.id, { pixelSize: parseInt(e.target.value, 10) })}
                  />
                </label>
              )}
              {ov.blurStyle === 'blurStrip' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Độ phủ tối ({ov.stripDarkness ?? 35}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={ov.stripDarkness ?? 35}
                    onChange={(e) => onUpdateOverlay(ov.id, { stripDarkness: parseInt(e.target.value, 10) })}
                  />
                </label>
              )}
              {ov.blurStyle === 'frostedGlass' && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Độ nhiễu hạt ({ov.frostGrain ?? 30}%)
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={ov.frostGrain ?? 30}
                    onChange={(e) => onUpdateOverlay(ov.id, { frostGrain: parseInt(e.target.value, 10) })}
                  />
                </label>
              )}
              {(ov.blurStyle === 'removeLogo' || ov.blurStyle === 'removeSubtitle') && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Viền hòa nền ({ov.delogoBand ?? 4}px)
                  <input
                    type="range"
                    min={1}
                    max={24}
                    step={1}
                    value={ov.delogoBand ?? 4}
                    onChange={(e) => onUpdateOverlay(ov.id, { delogoBand: parseInt(e.target.value, 10) })}
                  />
                </label>
              )}
            </>
          )}
        </div>
      )}
      <FontPickerModal
        open={fontPickerOpen && ov?.type === 'text'}
        selectedFont={ov?.fontFamily || 'Manrope'}
        sampleText={ov?.text || 'Nhập nội dung chữ'}
        onSelect={(family) => ov && onUpdateOverlay(ov.id, { fontFamily: family })}
        onClose={() => setFontPickerOpen(false)}
      />
    </div>
  );
};
