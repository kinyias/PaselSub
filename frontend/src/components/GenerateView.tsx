import React, { useEffect, useRef, useState } from 'react';
import { message } from 'antd';
import { api, streamFileUrl } from '../api';
import type { VoiceGenHistoryItem, VoiceItem } from '../types';
import { ENGINE_LABEL, uid } from '../utils';
import { VoicePickerModal } from './VoicePickerModal';

interface GenerateViewProps {
  selectedVoice: VoiceItem | null;
  voiceId: string;
  speed: number;
  outputDir: string;
  voices?: VoiceItem[];
  favorites?: string[];
  onToggleFavorite?: (voiceId: string) => void;
  onChangeSpeed: (v: number) => void;
  onChangeOutputDir: (dir: string) => void;
  onOpenVoicePicker: () => void;
}

interface ScriptRole {
  id: string;
  name: string;
  voiceId: string;
  speed: number;
}

interface ScriptLine {
  id: string;
  roleId: string;
  text: string;
  pauseAfterSec: number;
}

function parseSrtToLines(raw: string): string[] {
  const blocks = raw.replace(/\r\n/g, '\n').split(/\n{2,}/);
  const lines: string[] = [];
  for (const b of blocks) {
    const rows = b
      .split('\n')
      .map((r) => r.trim())
      .filter(Boolean);
    const cleaned = rows.filter((r) => !/^\d+$/.test(r) && !r.includes('-->'));
    if (cleaned.length > 0) lines.push(cleaned.join(' '));
  }
  return lines;
}

export const GenerateView: React.FC<GenerateViewProps> = ({
  selectedVoice,
  voiceId,
  speed,
  outputDir,
  voices = [],
  favorites = [],
  onToggleFavorite,
  onChangeSpeed,
  onChangeOutputDir,
  onOpenVoicePicker,
}) => {
  const [mode, setMode] = useState<'single' | 'script'>('single');
  const [text, setText] = useState('');
  const [outputFormat, setOutputFormat] = useState<'mp3' | 'wav'>('mp3');
  const [splitLines, setSplitLines] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dockOpen, setDockOpen] = useState(false);
  const [history, setHistory] = useState<VoiceGenHistoryItem[]>([]);
  const [lastOutput, setLastOutput] = useState<VoiceGenHistoryItem | null>(null);
  const [defaultOutputDir, setDefaultOutputDir] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Multi-speaker script state
  const [roles, setRoles] = useState<ScriptRole[]>([
    { id: 'role_narrator', name: 'Người dẫn chuyện', voiceId: voiceId || 'bv:vi_female_huong', speed: 1.0 },
    { id: 'role_char1', name: 'Nhân vật 1', voiceId: voiceId || 'bv:vi_female_huong', speed: 1.0 },
  ]);
  const [scriptLines, setScriptLines] = useState<ScriptLine[]>([
    { id: 'line_1', roleId: 'role_narrator', text: '', pauseAfterSec: 0.4 },
  ]);
  const [rolePickerTargetId, setRolePickerTargetId] = useState<string | null>(null);
  const [quickImportOpen, setQuickImportOpen] = useState(false);
  const [quickImportText, setQuickImportText] = useState('');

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

  const voiceLabelOf = (vid: string) => {
    const found = voices.find((v) => v.voiceId === vid);
    return found?.label || found?.name || vid;
  };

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

  const insertPauseTag = (sec: number) => {
    const tag = ` [pause ${sec}s] `;
    const el = textareaRef.current;
    if (!el) {
      setText((prev) => prev + tag);
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + tag + text.slice(end);
    setText(next);
    window.setTimeout(() => {
      el.focus();
      const pos = start + tag.length;
      el.setSelectionRange(pos, pos);
    }, 0);
  };

  const handleImportFile = async (file: File) => {
    try {
      const content = await file.text();
      const isSrt = /\.srt$/i.test(file.name);
      const lines = isSrt
        ? parseSrtToLines(content)
        : content
            .replace(/\r\n/g, '\n')
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean);
      if (lines.length === 0) {
        message.warning('File không có nội dung văn bản.');
        return;
      }
      setText(lines.join('\n'));
      if (lines.length > 1) setSplitLines(true);
      message.success(`Đã nhập ${lines.length} dòng từ ${file.name}.`);
    } catch {
      message.error('Không đọc được file.');
    }
  };

  const pushHistory = (item: VoiceGenHistoryItem) => {
    setLastOutput(item);
    setHistory((prev) => [item, ...prev.slice(0, 199)]);
    api.addVoiceHistory(item).catch(() => {});
  };

  const handleGenerateSingle = async () => {
    const trimmed = text.trim();
    if (!trimmed) {
      message.warning('Hãy nhập nội dung cần đọc.');
      return;
    }
    const hasPauseTag = /\[\s*(?:pause|ngh[ỉi])\s+[\d.,]+\s*s?\s*\]/i.test(trimmed);
    const nonEmptyLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    setBusy(true);
    try {
      if (splitLines && nonEmptyLines.length > 1) {
        const res = await api.generateTtsScript({
          items: nonEmptyLines.map((line, i) => ({
            id: String(i + 1),
            text: line,
            voiceId,
            speed,
          })),
          outputDir: effectiveOutputDir || undefined,
          format: outputFormat,
          merge: false,
        });
        const outputs = res.outputs || [];
        if (outputs.length > 0) {
          const last = outputs[outputs.length - 1];
          pushHistory({
            id: `${Date.now()}`,
            text: `[Batch ${outputs.length} file] ${last.text.slice(0, 80)}`,
            voiceId,
            voiceLabel: voiceLabelOf(voiceId),
            path: last.outputPath,
            dur: last.dur || 0,
            size: last.size || 0,
            createdAt: Date.now(),
            exists: true,
          });
        }
        message.success(`Đã xuất ${outputs.length} file audio vào ${res.outputDir || effectiveOutputDir}.`);
        return;
      }

      if (hasPauseTag || outputFormat === 'wav') {
        const res = await api.generateTtsScript({
          items: [{ id: '1', text: trimmed, voiceId, speed }],
          outputDir: effectiveOutputDir || undefined,
          format: outputFormat,
          merge: true,
        });
        if (res.outputPath) {
          pushHistory({
            id: `${Date.now()}`,
            text: trimmed.slice(0, 120),
            voiceId,
            voiceLabel: voiceLabelOf(voiceId),
            path: res.outputPath,
            dur: res.durationSeconds || 0,
            size: res.sizeBytes || 0,
            createdAt: Date.now(),
            exists: true,
          });
        }
        message.success('Đã tạo giọng đọc thành công.');
        return;
      }

      const res = await api.generateTtsSingle({
        text: trimmed,
        voiceId,
        outputDir: effectiveOutputDir || undefined,
        speed,
      });
      pushHistory({
        id: `${Date.now()}`,
        text: trimmed.slice(0, 120),
        voiceId,
        voiceLabel: selectedVoice?.label || selectedVoice?.name || voiceId,
        path: res.outputPath,
        dur: res.durationSeconds || 0,
        size: res.sizeBytes || 0,
        createdAt: Date.now(),
        exists: true,
      });
      message.success('Đã tạo giọng đọc thành công.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Tạo giọng đọc thất bại');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickImportScript = () => {
    const rawLines = quickImportText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length === 0) {
      message.warning('Nhập kịch bản theo dạng: Tên nhân vật: Lời thoại');
      return;
    }
    const nextRoles = [...roles];
    const findOrCreateRole = (name: string): ScriptRole => {
      const clean = name.trim();
      const existing = nextRoles.find((r) => r.name.toLowerCase() === clean.toLowerCase());
      if (existing) return existing;
      const created: ScriptRole = {
        id: uid('role'),
        name: clean,
        voiceId: voiceId || 'bv:vi_female_huong',
        speed: 1.0,
      };
      nextRoles.push(created);
      return created;
    };

    const parsed: ScriptLine[] = [];
    for (const line of rawLines) {
      const sep = line.indexOf(':');
      if (sep > 0 && sep < 40) {
        const speaker = line.slice(0, sep).trim();
        const body = line.slice(sep + 1).trim();
        if (body) {
          const r = findOrCreateRole(speaker);
          parsed.push({ id: uid('sl'), roleId: r.id, text: body, pauseAfterSec: 0.4 });
          continue;
        }
      }
      parsed.push({ id: uid('sl'), roleId: nextRoles[0].id, text: line, pauseAfterSec: 0.4 });
    }
    setRoles(nextRoles);
    setScriptLines(parsed);
    setQuickImportOpen(false);
    setQuickImportText('');
    message.success(`Đã nhập ${parsed.length} dòng thoại (${nextRoles.length} nhân vật).`);
  };

  const handleGenerateScript = async () => {
    const valid = scriptLines.filter((l) => l.text.trim());
    if (valid.length === 0) {
      message.warning('Hãy nhập ít nhất 1 dòng thoại.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.generateTtsScript({
        items: valid.map((l) => {
          const role = roles.find((r) => r.id === l.roleId) || roles[0];
          return {
            id: l.id,
            text: l.text.trim(),
            voiceId: role?.voiceId || voiceId,
            speed: role?.speed || 1.0,
            pauseAfterSec: l.pauseAfterSec,
            speakerName: role?.name,
          };
        }),
        outputDir: effectiveOutputDir || undefined,
        format: outputFormat,
        merge: true,
      });
      if (res.outputPath) {
        pushHistory({
          id: `${Date.now()}`,
          text: `[Kịch bản ${valid.length} câu] ${valid[0].text.slice(0, 80)}`,
          voiceId,
          voiceLabel: `${roles.length} vai`,
          path: res.outputPath,
          dur: res.durationSeconds || 0,
          size: res.sizeBytes || 0,
          createdAt: Date.now(),
          exists: true,
        });
      }
      message.success(`Đã tạo xong kịch bản (${valid.length} câu thoại).`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Tạo kịch bản thất bại');
    } finally {
      setBusy(false);
    }
  };

  const moveLine = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= scriptLines.length) return;
    setScriptLines((prev) => {
      const copy = [...prev];
      [copy[idx], copy[target]] = [copy[target], copy[idx]];
      return copy;
    });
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

  const activeRoleForPicker = rolePickerTargetId
    ? roles.find((r) => r.id === rolePickerTargetId) || null
    : null;

  return (
    <section id="view-generate" className="workspace-view" style={{ background: 'var(--bg)' }}>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px 8px 8px' }}>
        <div style={{ maxWidth: 1120, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* Mode switcher */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={mode === 'single' ? 'btn--primary' : 'btn--secondary'}
              style={{ height: 32, fontSize: 12, padding: '0 14px' }}
              onClick={() => setMode('single')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>edit_note</span>
              Văn bản đơn / Nhập TXT-SRT
            </button>
            <button
              type="button"
              className={mode === 'script' ? 'btn--primary' : 'btn--secondary'}
              style={{ height: 32, fontSize: 12, padding: '0 14px' }}
              onClick={() => setMode('script')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>forum</span>
              Kịch bản nhiều nhân vật
            </button>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(0, 1.45fr) minmax(300px, 1fr)',
              gap: 10,
            }}
          >
            {/* Left column */}
            {mode === 'single' ? (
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
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="pnl-eyebrow flex items-center gap-2">
                    <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--accent)' }}>
                      edit_note
                    </span>
                    Nội dung văn bản
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      className="btn--secondary"
                      style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 14 }}>upload_file</span>
                      Nhập .txt / .srt
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".txt,.srt"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleImportFile(f);
                        e.target.value = '';
                      }}
                    />
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--faint)', marginLeft: 4 }}>
                      {text.length} ký tự
                    </span>
                  </div>
                </div>

                {/* Quick pause chips */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>Chèn khoảng nghỉ:</span>
                  {[0.3, 0.5, 1.0, 2.0].map((s) => (
                    <button
                      key={s}
                      type="button"
                      className="btn--secondary"
                      style={{ height: 24, fontSize: 10.5, padding: '0 8px', fontFamily: 'var(--mono)' }}
                      onClick={() => insertPauseTag(s)}
                    >
                      +{s.toFixed(1)}s
                    </button>
                  ))}
                </div>

                <textarea
                  ref={textareaRef}
                  rows={12}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Gõ hoặc dán nội dung cần chuyển thành giọng nói... Dùng [pause 0.5s] để chèn khoảng nghỉ."
                  className="studio-input"
                  style={{
                    background: '#0b0b0b',
                    borderColor: 'var(--border-input)',
                    fontSize: 13.5,
                    lineHeight: 1.6,
                    resize: 'vertical',
                    minHeight: 250,
                    padding: 12,
                  }}
                />

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label className="flex items-center gap-2 cursor-pointer" style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                    <input
                      type="checkbox"
                      checked={splitLines}
                      onChange={(e) => setSplitLines(e.target.checked)}
                      style={{ accentColor: 'var(--accent)' }}
                    />
                    Xuất mỗi dòng thành 1 file audio riêng
                  </label>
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
            ) : (
              <div
                style={{
                  background: 'var(--panel)',
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                }}
              >
                {/* Roles */}
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="pnl-eyebrow">Nhân vật & Giọng đọc ({roles.length})</span>
                    <button
                      type="button"
                      className="btn--secondary"
                      style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                      onClick={() =>
                        setRoles((prev) => [
                          ...prev,
                          {
                            id: uid('role'),
                            name: `Nhân vật ${prev.length}`,
                            voiceId: voiceId || 'bv:vi_female_huong',
                            speed: 1.0,
                          },
                        ])
                      }
                    >
                      + Thêm vai
                    </button>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {roles.map((role) => (
                      <div
                        key={role.id}
                        style={{ display: 'grid', gridTemplateColumns: '1fr 1.3fr 78px auto', gap: 6, alignItems: 'center' }}
                      >
                        <input
                          type="text"
                          className="studio-input"
                          style={{ height: 30, fontSize: 12 }}
                          value={role.name}
                          onChange={(e) =>
                            setRoles((prev) => prev.map((r) => (r.id === role.id ? { ...r, name: e.target.value } : r)))
                          }
                        />
                        <button
                          type="button"
                          className="btn--secondary"
                          style={{ height: 30, fontSize: 11, justifyContent: 'space-between', overflow: 'hidden' }}
                          onClick={() => setRolePickerTargetId(role.id)}
                        >
                          <span className="truncate">{voiceLabelOf(role.voiceId)}</span>
                          <span className="material-symbols-rounded" style={{ fontSize: 14, flexShrink: 0 }}>unfold_more</span>
                        </button>
                        <input
                          type="number"
                          min={0.6}
                          max={1.8}
                          step={0.05}
                          title="Tốc độ đọc của vai"
                          className="studio-input"
                          style={{ height: 30, fontSize: 11.5, fontFamily: 'var(--mono)' }}
                          value={role.speed}
                          onChange={(e) =>
                            setRoles((prev) =>
                              prev.map((r) =>
                                r.id === role.id ? { ...r, speed: Math.max(0.6, Math.min(1.8, parseFloat(e.target.value) || 1.0)) } : r,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          disabled={roles.length <= 1}
                          onClick={() => setRoles((prev) => prev.filter((r) => r.id !== role.id))}
                          title="Xóa vai"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>delete</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Lines */}
                <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="pnl-eyebrow">Các dòng thoại ({scriptLines.length})</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        className="btn--secondary"
                        style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                        onClick={() => setQuickImportOpen((v) => !v)}
                      >
                        Nhập nhanh kịch bản
                      </button>
                      <button
                        type="button"
                        className="btn--secondary"
                        style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                        onClick={() =>
                          setScriptLines((prev) => [
                            ...prev,
                            { id: uid('sl'), roleId: roles[0]?.id || '', text: '', pauseAfterSec: 0.4 },
                          ])
                        }
                      >
                        + Thêm dòng
                      </button>
                    </div>
                  </div>

                  {quickImportOpen && (
                    <div style={{ background: 'var(--elev)', border: '1px solid var(--border-2)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <textarea
                        rows={4}
                        className="studio-input"
                        placeholder={'Người dẫn chuyện: Ngày xửa ngày xưa...\nNhân vật 1: Chào ngài!'}
                        value={quickImportText}
                        onChange={(e) => setQuickImportText(e.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <button type="button" className="btn--secondary" style={{ height: 26, fontSize: 11 }} onClick={() => setQuickImportOpen(false)}>
                          Đóng
                        </button>
                        <button type="button" className="btn--primary" style={{ height: 26, fontSize: 11 }} onClick={handleQuickImportScript}>
                          Phân tích kịch bản
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-col gap-2" style={{ maxHeight: 310, overflowY: 'auto' }}>
                    {scriptLines.map((line, idx) => (
                      <div
                        key={line.id}
                        style={{
                          border: '1px solid var(--border-2)',
                          borderRadius: 8,
                          padding: 8,
                          background: 'var(--elev)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <span style={{ fontFamily: 'var(--mono)', fontSize: 10, color: 'var(--faint)' }}>
                            #{idx + 1}
                          </span>
                          <select
                            className="studio-select"
                            style={{ height: 26, fontSize: 11, flex: 1 }}
                            value={line.roleId}
                            onChange={(e) =>
                              setScriptLines((prev) =>
                                prev.map((l) => (l.id === line.id ? { ...l, roleId: e.target.value } : l)),
                              )
                            }
                          >
                            {roles.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                          <label className="flex items-center gap-1" style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                            Nghỉ:
                            <input
                              type="number"
                              min={0}
                              max={5}
                              step={0.1}
                              className="studio-input"
                              style={{ width: 52, height: 26, fontSize: 11, fontFamily: 'var(--mono)' }}
                              value={line.pauseAfterSec}
                              onChange={(e) =>
                                setScriptLines((prev) =>
                                  prev.map((l) =>
                                    l.id === line.id
                                      ? { ...l, pauseAfterSec: Math.max(0, Math.min(5, parseFloat(e.target.value) || 0)) }
                                      : l,
                                  ),
                                )
                              }
                            />
                            s
                          </label>
                          <button type="button" className="seg-card-icon-btn" onClick={() => moveLine(idx, -1)} title="Lên">
                            <span className="material-symbols-rounded" style={{ fontSize: 14 }}>arrow_upward</span>
                          </button>
                          <button type="button" className="seg-card-icon-btn" onClick={() => moveLine(idx, 1)} title="Xuống">
                            <span className="material-symbols-rounded" style={{ fontSize: 14 }}>arrow_downward</span>
                          </button>
                          <button
                            type="button"
                            className="seg-card-icon-btn"
                            onClick={() => setScriptLines((prev) => prev.filter((l) => l.id !== line.id))}
                            title="Xóa dòng"
                          >
                            <span className="material-symbols-rounded" style={{ fontSize: 14 }}>close</span>
                          </button>
                        </div>
                        <input
                          type="text"
                          className="studio-input"
                          style={{ height: 30, fontSize: 12.5 }}
                          placeholder="Nội dung thoại..."
                          value={line.text}
                          onChange={(e) =>
                            setScriptLines((prev) =>
                              prev.map((l) => (l.id === line.id ? { ...l, text: e.target.value } : l)),
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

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
                Cấu hình xuất âm thanh
              </span>

              {mode === 'single' && (
                <>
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
                </>
              )}

              <div>
                <label className="prop-label block mb-1.5">Định dạng file</label>
                <select
                  className="studio-select"
                  value={outputFormat}
                  onChange={(e) => setOutputFormat(e.target.value as 'mp3' | 'wav')}
                >
                  <option value="mp3">MP3 — 192 kbps (nhẹ)</option>
                  <option value="wav">WAV — PCM 16-bit (chất lượng cao)</option>
                </select>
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
                onClick={mode === 'single' ? handleGenerateSingle : handleGenerateScript}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 19 }}>
                  {busy ? 'hourglass_top' : 'graphic_eq'}
                </span>
                {busy
                  ? 'Đang tổng hợp…'
                  : mode === 'single'
                    ? splitLines
                      ? 'Tạo tất cả các dòng'
                      : 'Tạo giọng nói'
                    : 'Tạo toàn bộ kịch bản'}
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
      </div>

      {/* Collapsible History Dock */}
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

      <VoicePickerModal
        open={Boolean(activeRoleForPicker)}
        voices={voices}
        favorites={favorites}
        selectedVoiceId={activeRoleForPicker?.voiceId || voiceId}
        title={activeRoleForPicker ? `Chọn giọng cho ${activeRoleForPicker.name}` : 'Chọn giọng'}
        onToggleFavorite={(vId) => onToggleFavorite?.(vId)}
        onSelect={(vId) => {
          if (activeRoleForPicker) {
            setRoles((prev) => prev.map((r) => (r.id === activeRoleForPicker.id ? { ...r, voiceId: vId } : r)));
          }
          setRolePickerTargetId(null);
        }}
        onClose={() => setRolePickerTargetId(null)}
      />
    </section>
  );
};
