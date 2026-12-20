import React from 'react';
import type { BlurStyle, OverlayItem } from '../types';
import { baseName, fmtTime } from '../utils';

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

          {/* TEXT controls */}
          {ov.type === 'text' && (
            <>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10.5, color: 'var(--muted)' }}>
                Nội dung chữ
                <textarea
                  rows={2}
                  className="studio-input"
                  style={{ resize: 'vertical', fontSize: 12 }}
                  value={ov.text || ''}
                  onChange={(e) => onUpdateOverlay(ov.id, { text: e.target.value })}
                />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 64px', gap: 8 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Cỡ chữ ({ov.fontSize ?? 28}px)
                  <input
                    type="range"
                    min={12}
                    max={96}
                    value={ov.fontSize ?? 28}
                    onChange={(e) => onUpdateOverlay(ov.id, { fontSize: parseInt(e.target.value, 10) })}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Màu chữ
                  <input
                    type="color"
                    value={ov.fontColor || '#ffffff'}
                    onChange={(e) => onUpdateOverlay(ov.id, { fontColor: e.target.value })}
                    style={{ width: '100%', height: 28, background: 'transparent', border: '1px solid var(--border-input)', borderRadius: 6, cursor: 'pointer' }}
                  />
                </label>
              </div>
              <div className="ez-toggle-row">
                <span className="ez-toggle-title">Nền chữ</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="color"
                    value={ov.backgroundColor || '#000000'}
                    onChange={(e) => onUpdateOverlay(ov.id, { backgroundColor: e.target.value })}
                    style={{ width: 26, height: 22, background: 'transparent', border: '1px solid var(--border-input)', borderRadius: 4, cursor: 'pointer' }}
                  />
                  <label className="ez-switch">
                    <input
                      type="checkbox"
                      checked={ov.bgEnabled ?? true}
                      onChange={(e) => onUpdateOverlay(ov.id, { bgEnabled: e.target.checked })}
                    />
                    <span className="ez-switch-track"><span className="ez-switch-thumb" /></span>
                  </label>
                </div>
              </div>
              {(ov.bgEnabled ?? true) && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: 'var(--muted)' }}>
                  Độ mờ nền ({Math.round((ov.bgOpacity ?? 0.5) * 100)}%)
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={ov.bgOpacity ?? 0.5}
                    onChange={(e) => onUpdateOverlay(ov.id, { bgOpacity: parseFloat(e.target.value) })}
                  />
                </label>
              )}
              <div className="ez-toggle-row">
                <span className="ez-toggle-title">Viền chữ</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    type="color"
                    value={ov.strokeColor || '#000000'}
                    onChange={(e) => onUpdateOverlay(ov.id, { strokeColor: e.target.value })}
                    style={{ width: 26, height: 22, background: 'transparent', border: '1px solid var(--border-input)', borderRadius: 4, cursor: 'pointer' }}
                  />
                  <label className="ez-switch">
                    <input
                      type="checkbox"
                      checked={ov.strokeEnabled ?? false}
                      onChange={(e) => onUpdateOverlay(ov.id, { strokeEnabled: e.target.checked })}
                    />
                    <span className="ez-switch-track"><span className="ez-switch-thumb" /></span>
                  </label>
                </div>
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
    </div>
  );
};
