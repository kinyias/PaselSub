import React, { useEffect, useState } from 'react';
import { message } from 'antd';
import { api, streamFileUrl } from '../api';
import type { VoiceGenHistoryItem, VoiceItem } from '../types';
import { ENGINE_LABEL } from '../utils';

interface GenerateViewProps {
  selectedVoice: VoiceItem | null;
  voiceId: string;
  speed: number;
  outputDir: string;
  onChangeSpeed: (v: number) => void;
  onChangeOutputDir: (dir: string) => void;
  onOpenVoicePicker: () => void;
}

export const GenerateView: React.FC<GenerateViewProps> = ({
  selectedVoice,
  voiceId,
  speed,
  outputDir,
  onChangeSpeed,
  onChangeOutputDir,
  onOpenVoicePicker,
}) => {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [dockOpen, setDockOpen] = useState(false);
  const [history, setHistory] = useState<VoiceGenHistoryItem[]>([]);
  const [lastOutput, setLastOutput] = useState<VoiceGenHistoryItem | null>(null);
  const [defaultOutputDir, setDefaultOutputDir] = useState('');

  const effectiveOutputDir = outputDir || defaultOutputDir;

  useEffect(() => {
    let cancelled = false;
    api
      .getVoiceHistory()
      .then((res) => {
        if (cancelled) return;
        const items = res.items || [];
        setHistory(items);
        if (res.outputDir) setDefaultOutputDir(res.outputDir);
        const latestValid = items.find((item) => item.exists !== false);
        if (latestValid) {
          setLastOutput((prev) => prev ?? latestValid);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const engineBadge = selectedVoice?.engine
    ? ENGINE_LABEL[selectedVoice.engine] || selectedVoice.engine.toUpperCase()
    : voiceId.split(':')[0]?.toUpperCase() || 'TTS';

  const handlePickOutputDir = async () => {
    try {
      const res = await api.openFolderDialog();
      if (res?.dirPath) {
        onChangeOutputDir(res.dirPath);
        message.success('Đã cập nhật thư mục lưu giọng nói.');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không mở được hộp thoại chọn thư mục');
    }
  };

  const handleOpenOutputDir = () => {
    if (!effectiveOutputDir) return;
    api.revealInExplorer(effectiveOutputDir).catch(() => {
      message.warning('Không thể mở thư mục này.');
    });
  };

  const handleGenerate = async () => {
    if (!text.trim()) {
      message.warning('Hãy nhập nội dung cần đọc.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.generateTtsSingle({
        text: text.trim(),
        voiceId,
        outputDir: effectiveOutputDir || undefined,
        speed,
      });
      const item: VoiceGenHistoryItem = {
        id: `${Date.now()}`,
        text: text.trim().slice(0, 120),
        voiceId,
        voiceLabel: selectedVoice?.label || selectedVoice?.name || voiceId,
        path: res.outputPath,
        dur: res.durationSeconds || 0,
        size: res.sizeBytes || 0,
        createdAt: Date.now(),
        exists: true,
      };
      setLastOutput(item);
      setHistory((prev) => [item, ...prev.slice(0, 199)]);
      api.addVoiceHistory(item).catch(() => {});
      message.success('Đã tạo giọng đọc thành công.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Tạo giọng đọc thất bại');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteHistoryItem = async (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
    if (lastOutput?.id === id) setLastOutput(null);
    try {
      await api.deleteVoiceHistoryItem(id);
    } catch {
      // ignore
    }
  };

  const handleClearHistory = async () => {
    setHistory([]);
    try {
      await api.clearVoiceHistory();
    } catch {
      // ignore
    }
  };

  return (
    <section id="view-generate" className="workspace-view" style={{ background: 'var(--bg)' }}>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 8px 8px' }}>
        <div
          style={{
            maxWidth: 1120,
            margin: '0 auto',
            display: 'grid',
            gridTemplateColumns: 'minmax(0, 1.45fr) minmax(300px, 1fr)',
            gap: 10,
          }}
        >
          {/* Left: Text Input Card */}
          <div
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div className="flex items-center justify-between">
              <span className="pnl-eyebrow flex items-center gap-2">
                <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--accent)' }}>
                  edit_note
                </span>
                Nội dung văn bản
              </span>
              <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--faint)' }}>
                {text.length} ký tự
              </span>
            </div>

            <textarea
              rows={12}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Gõ hoặc dán nội dung tiếng Việt / Anh / Trung cần chuyển thành giọng nói..."
              className="studio-input"
              style={{
                background: '#0b0b0b',
                borderColor: 'var(--border-input)',
                fontSize: 13.5,
                lineHeight: 1.6,
                resize: 'vertical',
                minHeight: 260,
                padding: 12,
              }}
            />

            <div className="flex justify-end">
              <button
                type="button"
                className="btn--secondary"
                style={{ height: 30, fontSize: 11.5 }}
                onClick={() => setText('')}
              >
                Xóa nội dung
              </button>
            </div>
          </div>

          {/* Right: Voice Config & Synthesize Card */}
          <div
            style={{
              background: 'var(--panel)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <span className="pnl-eyebrow flex items-center gap-2">
              <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--accent)' }}>
                record_voice_over
              </span>
              Cấu hình giọng đọc
            </span>

            <button type="button" className="voice-trigger" onClick={onOpenVoicePicker}>
              <span className="voice-trigger-body">
                <span className="voice-trigger-cap">Giọng đang chọn</span>
                <span className="voice-trigger-name">
                  {selectedVoice?.label || selectedVoice?.name || voiceId}
                </span>
              </span>
              <span className="voice-trigger-engine">{engineBadge}</span>
              <span className="material-symbols-rounded voice-trigger-caret">unfold_more</span>
            </button>

            <div>
              <div className="flex justify-between items-center mb-1.5">
                <span className="prop-label">Tốc độ đọc</span>
                <span style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--accent)' }}>
                  {speed.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.6}
                max={1.8}
                step={0.05}
                value={speed}
                onChange={(e) => onChangeSpeed(parseFloat(e.target.value))}
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <div className="flex justify-between items-center mb-1.5">
                <span className="prop-label">Thư mục lưu file & lịch sử</span>
                {effectiveOutputDir && (
                  <button
                    type="button"
                    onClick={handleOpenOutputDir}
                    style={{
                      background: 'transparent',
                      border: 0,
                      color: 'var(--accent)',
                      fontSize: 11,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: 0,
                    }}
                    title="Mở thư mục lưu giọng nói"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                      folder_open
                    </span>
                    Mở
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="text"
                  readOnly
                  className="studio-input"
                  value={effectiveOutputDir}
                  title={effectiveOutputDir}
                  placeholder="Chưa chọn thư mục lưu..."
                  style={{
                    flex: 1,
                    minWidth: 0,
                    height: 32,
                    fontSize: 11.5,
                    fontFamily: 'var(--mono)',
                    color: 'var(--muted)',
                  }}
                />
                <button
                  type="button"
                  className="btn--secondary"
                  style={{ height: 32, padding: '0 10px', fontSize: 11.5, flexShrink: 0 }}
                  onClick={handlePickOutputDir}
                >
                  Chọn
                </button>
              </div>
            </div>

            <button
              type="button"
              className="btn--primary"
              style={{ width: '100%', height: 44, fontSize: 13.5 }}
              disabled={busy}
              onClick={handleGenerate}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 19 }}>
                {busy ? 'hourglass_top' : 'graphic_eq'}
              </span>
              {busy ? 'Đang tổng hợp…' : 'Tạo giọng nói'}
            </button>

            {lastOutput && (
              <div
                style={{
                  border: '1px solid var(--border-2)',
                  borderRadius: 10,
                  padding: 12,
                  background: 'var(--panel-2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span style={{ color: 'var(--green)', fontWeight: 600 }}>✓ Kết quả gần nhất</span>
                  <span style={{ fontFamily: 'var(--mono)', color: 'var(--muted)' }}>
                    {lastOutput.dur.toFixed(2)}s · {(lastOutput.size / 1024).toFixed(1)} KB
                  </span>
                </div>
                <audio controls src={streamFileUrl(lastOutput.path)} style={{ width: '100%', height: 34 }} />
                <button
                  type="button"
                  className="btn--secondary w-full"
                  style={{ height: 30, fontSize: 11.5 }}
                  onClick={() => api.revealInExplorer(lastOutput.path).catch(() => {})}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                    folder_open
                  </span>
                  Mở thư mục chứa file
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible History Dock (1:1 with reference .gen-dock) */}
      <section id="generate-history-dock" className={`gen-dock${dockOpen ? ' is-open' : ''}`}>
        <div className="gen-dock-head" style={{ cursor: 'pointer' }} onClick={() => setDockOpen((v) => !v)}>
          <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--accent)' }}>
            history
          </span>
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>
            Lịch sử tạo giọng ({history.length})
          </span>
          {history.length > 0 && (
            <button
              type="button"
              className="btn--secondary"
              style={{ height: 24, padding: '0 8px', fontSize: 11, marginLeft: 'auto' }}
              onClick={(e) => {
                e.stopPropagation();
                handleClearHistory();
              }}
            >
              Xóa lịch sử
            </button>
          )}
          <span
            className="material-symbols-rounded"
            style={{
              fontSize: 18,
              color: 'var(--muted)',
              marginLeft: history.length > 0 ? 6 : 'auto',
              transform: dockOpen ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: 'transform 0.18s ease',
            }}
          >
            expand_less
          </span>
        </div>

        {dockOpen && (
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '0 14px 12px' }}>
            {history.length === 0 ? (
              <div style={{ color: 'var(--faint)', fontSize: 12, paddingTop: 12 }}>
                Chưa có bản ghi âm nào.
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {history.map((item) => {
                  const missing = item.exists === false;
                  return (
                    <div
                      key={item.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--border-2)',
                        background: 'var(--panel-2)',
                        opacity: missing ? 0.6 : 1,
                      }}
                    >
                      <button
                        type="button"
                        className="seg-card-icon-btn"
                        disabled={missing}
                        onClick={() => new Audio(streamFileUrl(item.path)).play().catch(() => {})}
                        title={missing ? 'File không còn tồn tại' : 'Phát'}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 18, color: 'var(--accent)' }}>
                          play_circle
                        </span>
                      </button>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 12,
                            color: 'var(--ink)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.text}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--muted)', fontFamily: 'var(--mono)' }}>
                          {item.voiceLabel} · {item.dur.toFixed(2)}s
                          {missing ? ' · (file đã bị xóa)' : ''}
                        </div>
                      </div>
                      {!missing && (
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          onClick={() => api.revealInExplorer(item.path).catch(() => {})}
                          title="Mở thư mục chứa file"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                            folder_open
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="seg-card-icon-btn"
                        onClick={() => handleDeleteHistoryItem(item.id)}
                        title="Xóa khỏi lịch sử"
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--danger)' }}>
                          delete
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>
    </section>
  );
};
