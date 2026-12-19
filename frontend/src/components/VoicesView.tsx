import React, { useMemo, useState } from 'react';
import { message } from 'antd';
import { api } from '../api';
import type { VoiceItem } from '../types';
import { ENGINE_LABEL } from '../utils';

interface VoicesViewProps {
  voices: VoiceItem[];
  favorites: string[];
  selectedVoiceId: string;
  onSelectVoice: (voiceId: string) => void;
  onToggleFavorite: (voiceId: string) => void;
  onVoicesChanged: () => void;
}

export const VoicesView: React.FC<VoicesViewProps> = ({
  voices,
  favorites,
  selectedVoiceId,
  onSelectVoice,
  onToggleFavorite,
  onVoicesChanged,
}) => {
  const [query, setQuery] = useState('');
  const [engine, setEngine] = useState('all');
  const [lang, setLang] = useState('all');
  const [cloneOpen, setCloneOpen] = useState(false);
  const [cloneName, setCloneName] = useState('');
  const [cloneEngine, setCloneEngine] = useState('omnivoice');
  const [cloneRefText, setCloneRefText] = useState('');
  const [cloneFile, setCloneFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
      const vl = v.lang || v.language || '';
      if (lang !== 'all' && vl !== lang) return false;
      if (!q) return true;
      return (
        (v.label || '').toLowerCase().includes(q) ||
        (v.name || '').toLowerCase().includes(q) ||
        (v.voiceId || '').toLowerCase().includes(q) ||
        (v.engine || '').toLowerCase().includes(q)
      );
    });
  }, [voices, query, engine, lang, favSet]);

  const handleCreateClone = async () => {
    if (!cloneName.trim()) {
      message.warning('Hãy nhập tên giọng đọc.');
      return;
    }
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('name', cloneName.trim());
      fd.append('engine', cloneEngine);
      fd.append('ref_text', cloneRefText.trim());
      if (cloneFile) fd.append('ref_audio', cloneFile);
      await api.createUserVoice(fd);
      message.success(`Đã thêm giọng “${cloneName.trim()}” vào kho.`);
      setCloneOpen(false);
      setCloneName('');
      setCloneRefText('');
      setCloneFile(null);
      onVoicesChanged();
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Thêm giọng thất bại');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteVoice = async (v: VoiceItem) => {
    try {
      await api.deleteUserVoice(v.voiceId);
      message.success('Đã xóa giọng tùy chỉnh.');
      onVoicesChanged();
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Xóa giọng thất bại');
    }
  };

  return (
    <section id="view-voices" className="workspace-view" style={{ background: 'var(--bg)' }}>
      <header className="voice-library-header">
        <div className="flex items-center gap-2.5">
          <span className="material-symbols-rounded" style={{ fontSize: 20, color: 'var(--accent)' }}>
            graphic_eq
          </span>
          <h1 style={{ margin: 0, fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>
            Kho Mẫu Giọng
          </h1>
          <span
            style={{
              fontFamily: 'var(--mono)',
              fontSize: 11,
              color: 'var(--muted)',
              paddingLeft: 8,
              borderLeft: '1px solid var(--border-2)',
            }}
          >
            {filtered.length} giọng
          </span>
        </div>

        <button
          type="button"
          className="btn--primary"
          style={{ height: 32, padding: '0 14px', fontSize: 12 }}
          onClick={() => setCloneOpen(true)}
        >
          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
            add
          </span>
          Thêm giọng clone
        </button>
      </header>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: 12,
          overflow: 'hidden',
        }}
      >
        <section className="voice-filter-toolbar" aria-label="Bộ lọc kho giọng">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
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
                style={{ paddingLeft: 34, height: 34 }}
                placeholder="Tìm theo tên giọng, mã ID, engine..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="voice-filters-row">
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

          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <label style={{ fontSize: 10, color: 'var(--muted)', textTransform: 'uppercase', fontWeight: 600 }}>
              Ngôn ngữ
            </label>
            <select
              className="studio-select"
              style={{ height: 34 }}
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
        </section>

        <div className="voice-library-grid" style={{ padding: '4px 0 24px' }}>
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
              <span style={{ fontSize: 12.5 }}>Không có giọng đọc nào khớp bộ lọc.</span>
            </div>
          ) : (
            filtered.slice(0, 240).map((v) => {
              const isActive = v.voiceId === selectedVoiceId;
              const isFav = favSet.has(v.voiceId);
              const engineLabel = v.engine ? ENGINE_LABEL[v.engine] || v.engine.toUpperCase() : 'TTS';

              return (
                <div
                  key={v.voiceId}
                  className={`voice-library-card${isActive ? ' active' : ''}`}
                  onClick={() => onSelectVoice(v.voiceId)}
                >
                  <div className="voice-card-top">
                    <div className="voice-avatar">
                      <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                        {v.engine === 'omnivoice' ? 'record_voice_over' : 'graphic_eq'}
                      </span>
                    </div>
                    <div className="voice-card-title-wrap">
                      <div className="voice-card-title">{v.label || v.name || v.voiceId}</div>
                      <div className="voice-card-desc">{v.description || v.region || v.lang || v.voiceId}</div>
                    </div>
                    <span className="voice-engine-chip">{engineLabel}</span>
                  </div>

                  <div className="voice-card-meta">
                    <span style={{ textTransform: 'capitalize' }}>
                      {v.gender === 'male'
                        ? 'nam'
                        : v.gender === 'female'
                          ? 'nữ'
                          : v.userCreated
                            ? 'cá nhân'
                            : v.lang || v.language || 'voice'}
                    </span>

                    <div className="voice-card-actions">
                      {v.previewUrl && (
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          title="Nghe thử"
                          onClick={(e) => {
                            e.stopPropagation();
                            new Audio(v.previewUrl).play().catch(() => message.warning('Không phát được bản nghe thử.'));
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
                      {v.userCreated && (
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          title="Xóa giọng này"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteVoice(v);
                          }}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 15, color: 'var(--danger)' }}>
                            delete
                          </span>
                        </button>
                      )}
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

      {/* Add Clone Voice Modal */}
      {cloneOpen && (
        <div
          className="fixed inset-0 bg-black/65 backdrop-blur-sm z-[96] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCloneOpen(false);
          }}
        >
          <div className="export-card" style={{ width: 'min(560px, 94vw)' }}>
            <header className="export-header">
              <div>
                <h2>Thêm giọng clone</h2>
                <p>Tải mẫu giọng tham chiếu để lưu vào kho cục bộ.</p>
              </div>
              <button type="button" className="export-close" onClick={() => setCloneOpen(false)}>
                ×
              </button>
            </header>

            <div className="export-view">
              <div className="export-field">
                <label className="export-label">Tên giọng</label>
                <input
                  type="text"
                  className="export-input"
                  placeholder="Ví dụ: Nam trầm kể chuyện"
                  value={cloneName}
                  onChange={(e) => setCloneName(e.target.value)}
                />
              </div>

              <div className="export-field">
                <label className="export-label">Engine</label>
                <select
                  className="export-select"
                  value={cloneEngine}
                  onChange={(e) => setCloneEngine(e.target.value)}
                >
                  <option value="omnivoice">OmniVoice / Clone</option>
                  <option value="vieneu">VieNeu</option>
                </select>
              </div>

              <div className="export-field">
                <label className="export-label">Văn bản mẫu (ref_text)</label>
                <textarea
                  rows={2}
                  className="studio-input"
                  placeholder="Câu nói tương ứng trong file audio mẫu..."
                  value={cloneRefText}
                  onChange={(e) => setCloneRefText(e.target.value)}
                />
              </div>

              <div className="export-field">
                <label className="export-label">File audio mẫu (.wav / .mp3)</label>
                <input
                  type="file"
                  accept=".wav,.mp3,.m4a,.ogg"
                  className="studio-input"
                  onChange={(e) => setCloneFile(e.target.files?.[0] || null)}
                />
              </div>
            </div>

            <footer className="export-footer">
              <button
                type="button"
                className="export-btn export-btn-secondary"
                onClick={() => setCloneOpen(false)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="export-btn export-btn-primary"
                disabled={submitting}
                onClick={handleCreateClone}
              >
                {submitting ? 'Đang thêm…' : 'Thêm giọng'}
              </button>
            </footer>
          </div>
        </div>
      )}
    </section>
  );
};
