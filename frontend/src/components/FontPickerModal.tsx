import React, { useEffect, useMemo, useState } from 'react';
import { ensureSubtitleFontLoaded, useSubtitleFonts } from '../subtitleFonts';

interface FontPickerModalProps {
  open: boolean;
  selectedFont: string;
  sampleText?: string;
  onSelect: (family: string) => void;
  onClose: () => void;
}

export const FontPickerModal: React.FC<FontPickerModalProps> = ({
  open,
  selectedFont,
  sampleText,
  onSelect,
  onClose,
}) => {
  const fonts = useSubtitleFonts();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');

  const categories = useMemo(() => {
    const s = new Set<string>();
    fonts.forEach((f) => {
      if (f.category) s.add(f.category);
    });
    return ['all', ...Array.from(s)];
  }, [fonts]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return fonts.filter((f) => {
      if (category !== 'all' && f.category !== category) return false;
      if (!q) return true;
      return f.family.toLowerCase().includes(q) || (f.category || '').toLowerCase().includes(q);
    });
  }, [fonts, query, category]);

  useEffect(() => {
    if (!open) return;
    filtered.forEach((f) => {
      ensureSubtitleFontLoaded(f.family);
    });
  }, [open, filtered]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const previewLine = (sampleText || '').trim().slice(0, 34) || 'Xin chào Việt Nam 123';

  return (
    <div
      id="font-picker-modal"
      className="fixed inset-0 bg-black/65 backdrop-blur-sm z-[96] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Chọn phông chữ"
        style={{
          width: 'min(820px, 95vw)',
          height: 'min(620px, 88vh)',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          border: '1px solid var(--border-2)',
          borderRadius: 16,
          overflow: 'hidden',
          boxShadow: 'var(--shadow-3)',
          color: 'var(--ink)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '13px 18px',
            borderBottom: '1px solid var(--line2)',
            flexShrink: 0,
          }}
        >
          <strong style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--accent)' }}>
              font_download
            </span>
            Phông chữ phụ đề
            <span style={{ color: 'var(--mut)', fontWeight: 500, fontSize: 12 }}>
              ({filtered.length}/{fonts.length})
            </span>
          </strong>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 0,
              color: 'var(--mut)',
              cursor: 'pointer',
              display: 'inline-flex',
              padding: 4,
            }}
          >
            <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
              close
            </span>
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: '12px 18px',
            borderBottom: '1px solid var(--line2)',
            flexShrink: 0,
          }}
        >
          <div style={{ position: 'relative' }}>
            <span
              className="material-symbols-rounded"
              style={{
                position: 'absolute',
                left: 11,
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: 16,
                color: 'var(--faint)',
                pointerEvents: 'none',
              }}
            >
              search
            </span>
            <input
              type="text"
              className="studio-input"
              placeholder="Tìm tên font (vd: Be Vietnam Pro, Anton, Dancing Script...)"
              style={{ paddingLeft: 34, height: 34 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoFocus
            />
          </div>

          <div className="voice-filters-row">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`voice-filter-pill${category === cat ? ' active' : ''}`}
                style={{ height: 28, padding: '0 12px', fontSize: 11.5 }}
                onClick={() => setCategory(cat)}
              >
                {cat === 'all' ? 'Tất cả' : cat}
              </button>
            ))}
          </div>
        </div>

        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '14px 16px',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            gap: 10,
            alignContent: 'start',
          }}
        >
          {filtered.map((f) => {
            const active = f.family.toLowerCase() === (selectedFont || '').toLowerCase();
            return (
              <button
                key={f.family}
                type="button"
                onClick={() => {
                  ensureSubtitleFontLoaded(f.family);
                  onSelect(f.family);
                  onClose();
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  gap: 6,
                  padding: '11px 12px',
                  borderRadius: 10,
                  border: active ? '1px solid var(--accent)' : '1px solid var(--border-2)',
                  background: active
                    ? 'color-mix(in srgb, var(--accent) 10%, var(--panel-2))'
                    : 'var(--panel-2)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  transition: 'border-color 0.14s, background 0.14s',
                  minWidth: 0,
                }}
              >
                <div className="flex items-center justify-between w-full gap-2">
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: active ? 'var(--accent)' : 'var(--ink-2)',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {f.family}
                  </span>
                  <span
                    style={{
                      fontSize: 9,
                      fontFamily: 'var(--mono)',
                      color: 'var(--muted)',
                      textTransform: 'uppercase',
                      flexShrink: 0,
                    }}
                  >
                    {f.category}
                  </span>
                </div>
                <div
                  style={{
                    fontFamily: `"${f.family}", sans-serif`,
                    fontSize: 18,
                    lineHeight: 1.3,
                    color: 'var(--ink)',
                    width: '100%',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {previewLine}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
