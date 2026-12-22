import React, { useEffect, useMemo, useState } from 'react';
import type { VoiceItem } from '../types';
import { ENGINE_LABEL } from '../utils';

interface VoicePickerModalProps {
  open: boolean;
  voices: VoiceItem[];
  favorites: string[];
  selectedVoiceId: string;
  title?: string;
  initialGender?: 'all' | 'male' | 'female';
  onSelect: (voiceId: string) => void;
  onToggleFavorite: (voiceId: string) => void;
  onClose: () => void;
}

export const VoicePickerModal: React.FC<VoicePickerModalProps> = ({
  open,
  voices,
  favorites,
  selectedVoiceId,
  title = 'Chọn giọng đọc',
  initialGender = 'all',
  onSelect,
  onToggleFavorite,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [engine, setEngine] = useState('all');
  const [lang, setLang] = useState('vi');
  const [genderFilter, setGenderFilter] = useState<'all' | 'male' | 'female'>(initialGender);

  useEffect(() => {
    if (open) {
      setGenderFilter(initialGender);
      setLang('vi');
    }
  }, [open, initialGender]);

  const engines = useMemo(() => {
    const s = new Set<string>();
    voices.forEach((v) => {
      if (v.engine) s.add(v.engine);
    });
    return ['all', 'favorites', ...Array.from(s).sort()];
  }, [voices]);

  const langs = useMemo(() => {
    const s = new Set<string>();
    voices.forEach((v) => {
      const l = v.lang || v.language;
      if (l) s.add(l);
    });
    return ['all', ...Array.from(s).sort()];
  }, [voices]);

  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return voices.filter((v) => {
      if (engine === 'favorites' && !favSet.has(v.voiceId)) return false;
      if (engine !== 'all' && engine !== 'favorites' && v.engine !== engine) return false;
      if (genderFilter !== 'all') {
        const g = String(v.gender || '').toLowerCase();
        if (genderFilter === 'male' && g !== 'male' && g !== 'nam') return false;
        if (genderFilter === 'female' && g !== 'female' && g !== 'nữ' && g !== 'nu') return false;
      }
      const vl = v.lang || v.language || '';
      if (lang !== 'all' && vl !== lang) return false;
      if (!q) return true;
      return (
        (v.label || '').toLowerCase().includes(q) ||
        (v.name || '').toLowerCase().includes(q) ||
        (v.voiceId || '').toLowerCase().includes(q) ||
        vl.toLowerCase().includes(q)
      );
    });
  }, [voices, query, engine, lang, genderFilter, favSet]);

  if (!open) return null;

  return (
    <div
      id="voice-picker-modal"
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[95] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 'min(880px, 95vw)',
          height: 'min(640px, 88vh)',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--panel)',
          border: '1px solid var(--border-2)',
          borderRadius: 16,
          color: 'var(--ink)',
          overflow: 'hidden',
          boxShadow: 'var(--shadow-3)',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '14px 18px',
            borderBottom: '1px solid var(--line2)',
            flexShrink: 0,
          }}
        >
          <strong style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--acc)' }}>
              record_voice_over
            </span>
            {title}
            <span style={{ color: 'var(--mut)', fontWeight: 500, fontSize: 12 }}>
              ({filtered.length} giọng)
            </span>
          </strong>
          <button
            id="voice-picker-close"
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

        <div className="voice-picker-toolbar">
          <div className="voice-picker-search-row">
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
                id="voice-picker-search"
                type="text"
                className="studio-input"
                placeholder="Tìm theo tên, ngôn ngữ, engine..."
                style={{ paddingLeft: 34, height: 36 }}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <select
              id="voice-picker-lang"
              className="studio-select"
              style={{ height: 36 }}
              value={lang}
              onChange={(e) => setLang(e.target.value)}
            >
              <option value="all">Tất cả ngôn ngữ</option>
              {langs
                .filter((l) => l !== 'all')
                .map((l) => (
                  <option key={l} value={l}>
                    {l.toUpperCase()}
                  </option>
                ))}
            </select>
          </div>

          <div id="voice-picker-filters" className="voice-filters-row">
            {(['all', 'male', 'female'] as const).map((g) => (
              <button
                key={`g-${g}`}
                type="button"
                className={`voice-filter-pill${genderFilter === g ? ' active' : ''}`}
                onClick={() => setGenderFilter(g)}
              >
                {g === 'all' ? 'Mọi giới tính' : g === 'male' ? '♂ Nam' : '♀ Nữ'}
              </button>
            ))}
            <span style={{ width: 1, height: 16, background: 'var(--border-2)', margin: '0 2px', alignSelf: 'center' }} />
            {engines.map((e) => (
              <button
                key={e}
                type="button"
                className={`voice-filter-pill${engine === e ? ' active' : ''}`}
                onClick={() => setEngine(e)}
              >
                {e === 'all' ? 'Tất cả' : e === 'favorites' ? '★ Yêu thích' : ENGINE_LABEL[e] || e}
              </button>
            ))}
          </div>
        </div>

        <div id="voice-picker-grid" className="voice-picker-grid">
          {filtered.length === 0 ? (
            <div
              style={{
                gridColumn: '1 / -1',
                minHeight: 180,
                border: '1px dashed var(--border-2)',
                borderRadius: 12,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                color: 'var(--muted)',
              }}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 28, color: 'var(--faint)' }}>
                voice_selection_off
              </span>
              <span style={{ fontSize: 12.5 }}>Không tìm thấy giọng đọc phù hợp</span>
            </div>
          ) : (
            filtered.slice(0, 180).map((v) => {
              const isActive = v.voiceId === selectedVoiceId;
              const isFav = favSet.has(v.voiceId);
              const engineLabel = v.engine ? ENGINE_LABEL[v.engine] || v.engine.toUpperCase() : 'TTS';
              const genderText =
                v.gender === 'male'
                  ? 'nam'
                  : v.gender === 'female'
                    ? 'nữ'
                    : v.gender === 'cloned'
                      ? 'cá nhân'
                      : v.lang || v.language || 'voice';

              return (
                <div
                  key={v.voiceId}
                  className={`voice-library-card${isActive ? ' active' : ''}`}
                  onClick={() => {
                    onSelect(v.voiceId);
                    onClose();
                  }}
                >
                  <div className="voice-card-top">
                    <div className="voice-avatar">
                      <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                        {v.userCreated ? 'record_voice_over' : 'graphic_eq'}
                      </span>
                    </div>
                    <div className="voice-card-title-wrap">
                      <div className="voice-card-title">{v.label || v.name || v.voiceId}</div>
                      <div className="voice-card-desc">{v.description || v.region || v.lang || v.voiceId}</div>
                    </div>
                    <span className="voice-engine-chip">{engineLabel}</span>
                  </div>

                  <div className="voice-card-meta">
                    <span style={{ textTransform: 'capitalize' }}>{genderText}</span>
                    <div className="voice-card-actions">
                      {v.previewUrl && (
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          title="Nghe thử"
                          onClick={(e) => {
                            e.stopPropagation();
                            new Audio(v.previewUrl).play().catch(() => {});
                          }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                            play_arrow
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="seg-card-icon-btn"
                        title={isFav ? 'Bỏ yêu thích' : 'Yêu thích'}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(v.voiceId);
                        }}
                      >
                        <span
                          className="material-symbols-rounded"
                          style={{ fontSize: 15, color: isFav ? 'var(--accent)' : undefined }}
                        >
                          star
                        </span>
                      </button>
                      <span
                        className="material-symbols-rounded"
                        style={{ fontSize: 16, color: isActive ? 'var(--accent)' : 'var(--faint)' }}
                      >
                        {isActive ? 'check_circle' : 'arrow_forward'}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
