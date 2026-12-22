import React, { useEffect, useRef, useState } from 'react';
import { message } from 'antd';
import type {
  BuiltinPromptPreset,
  CustomPromptEntry,
  GlossaryEntry,
  LoreBible,
  LoreEntity,
  LoreRelationship,
} from '../types';
import { uid } from '../utils';

export type GlossaryModalTab = 'glossary' | 'bible' | 'prompts';

interface GlossaryBibleModalProps {
  open: boolean;
  initialTab?: GlossaryModalTab;
  projectGlossary: GlossaryEntry[];
  globalGlossary: GlossaryEntry[];
  bible: LoreBible | null;
  builtinPresets: BuiltinPromptPreset[];
  customPrompts: Record<string, CustomPromptEntry>;
  onChangeProjectGlossary: (next: GlossaryEntry[]) => void;
  onSaveGlobalGlossary: (next: GlossaryEntry[]) => void;
  onChangeBible: (next: LoreBible | null) => void;
  onSaveCustomPrompts: (next: Record<string, CustomPromptEntry>, selectKey?: string) => void;
  onClose: () => void;
}

const EMPTY_BIBLE: LoreBible = {
  version: 2,
  rev: 0,
  entities: [],
  relationships: [],
  sceneSummaries: {},
  decisions: [],
};

export const GlossaryBibleModal: React.FC<GlossaryBibleModalProps> = ({
  open,
  initialTab = 'glossary',
  projectGlossary,
  globalGlossary,
  bible,
  builtinPresets,
  customPrompts,
  onChangeProjectGlossary,
  onSaveGlobalGlossary,
  onChangeBible,
  onSaveCustomPrompts,
  onClose,
}) => {
  const [tab, setTab] = useState<GlossaryModalTab>(initialTab);
  const [glossScope, setGlossScope] = useState<'project' | 'global'>('project');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [newSrc, setNewSrc] = useState('');
  const [newTgt, setNewTgt] = useState('');
  const [newNote, setNewNote] = useState('');
  const importFileRef = useRef<HTMLInputElement | null>(null);

  // Custom prompt editor state
  const [editingPromptKey, setEditingPromptKey] = useState<string>('');
  const [promptLabel, setPromptLabel] = useState('');
  const [promptContent, setPromptContent] = useState('');

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const activeGlossary = glossScope === 'project' ? projectGlossary : globalGlossary;
  const setActiveGlossary = (next: GlossaryEntry[]) => {
    if (glossScope === 'project') onChangeProjectGlossary(next);
    else onSaveGlobalGlossary(next);
  };

  const handleAddTerm = () => {
    const source = newSrc.trim();
    const target = newTgt.trim();
    if (!source || !target) {
      message.warning('Nhập cả Từ gốc và Bản dịch.');
      return;
    }
    const next = [
      ...activeGlossary.filter((g) => g.source.toLowerCase() !== source.toLowerCase()),
      { id: uid('gl'), source, target, note: newNote.trim() || undefined },
    ];
    setActiveGlossary(next);
    setNewSrc('');
    setNewTgt('');
    setNewNote('');
  };

  const handleBulkImport = () => {
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const added: GlossaryEntry[] = [];
    for (const line of lines) {
      const sepIdx = line.includes('=') ? line.indexOf('=') : line.indexOf('→');
      if (sepIdx <= 0) continue;
      const source = line.slice(0, sepIdx).trim();
      const target = line.slice(sepIdx + 1).trim();
      if (source && target) added.push({ id: uid('gl'), source, target });
    }
    if (added.length === 0) {
      message.warning('Không tìm thấy dòng hợp lệ (định dạng: từ gốc = bản dịch).');
      return;
    }
    const byKey = new Map<string, GlossaryEntry>();
    activeGlossary.forEach((g) => byKey.set(g.source.toLowerCase(), g));
    added.forEach((g) => byKey.set(g.source.toLowerCase(), g));
    setActiveGlossary(Array.from(byKey.values()));
    setBulkText('');
    setBulkOpen(false);
    message.success(`Đã nhập ${added.length} thuật ngữ.`);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(activeGlossary, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = glossScope === 'project' ? 'glossary_project.json' : 'glossary_global.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (file: File) => {
    try {
      const raw = JSON.parse(await file.text());
      if (!Array.isArray(raw)) throw new Error('File JSON phải là một mảng thuật ngữ.');
      const valid = raw
        .filter((x) => x && typeof x.source === 'string' && typeof x.target === 'string')
        .map((x) => ({
          id: uid('gl'),
          source: String(x.source).trim(),
          target: String(x.target).trim(),
          note: x.note ? String(x.note).trim() : undefined,
        }))
        .filter((x) => x.source && x.target);
      setActiveGlossary(valid);
      message.success(`Đã nhập ${valid.length} thuật ngữ từ JSON.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không đọc được file JSON.');
    }
  };

  const curBible = bible || EMPTY_BIBLE;

  const updateEntity = (idx: number, patch: Partial<LoreEntity>) => {
    const entities = curBible.entities.map((e, i) => (i === idx ? { ...e, ...patch } : e));
    onChangeBible({ ...curBible, entities, rev: (curBible.rev || 0) + 1 });
  };

  const deleteEntity = (idx: number) => {
    const entities = curBible.entities.filter((_, i) => i !== idx);
    onChangeBible({ ...curBible, entities, rev: (curBible.rev || 0) + 1 });
  };

  const addEntity = () => {
    const next: LoreEntity = {
      id: uid('ent'),
      src: '',
      tgt: '',
      type: 'person',
      gender: null,
      locked: true,
      confidence: 1,
    };
    onChangeBible({ ...curBible, entities: [...curBible.entities, next], rev: (curBible.rev || 0) + 1 });
  };

  const updateRelation = (idx: number, patch: Partial<LoreRelationship>) => {
    const relationships = curBible.relationships.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    onChangeBible({ ...curBible, relationships, rev: (curBible.rev || 0) + 1 });
  };

  const deleteRelation = (idx: number) => {
    const relationships = curBible.relationships.filter((_, i) => i !== idx);
    onChangeBible({ ...curBible, relationships, rev: (curBible.rev || 0) + 1 });
  };

  const addRelation = () => {
    const next: LoreRelationship = {
      id: uid('rel'),
      speakerId: '',
      listenerId: '',
      fromScene: 0,
      selfPronoun: 'tôi',
      addressTerm: 'anh',
      relation: '',
      locked: true,
      confidence: 1,
    };
    onChangeBible({
      ...curBible,
      relationships: [...curBible.relationships, next],
      rev: (curBible.rev || 0) + 1,
    });
  };

  const handleSavePrompt = () => {
    const label = promptLabel.trim();
    const content = promptContent.trim();
    if (!label || !content) {
      message.warning('Hãy nhập cả tên phong cách và nội dung prompt.');
      return;
    }
    const key =
      editingPromptKey && editingPromptKey !== '__new__'
        ? editingPromptKey
        : `custom_${label
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 32) || Date.now().toString(36)}`;
    onSaveCustomPrompts({ ...customPrompts, [key]: { label, content } }, key);
    setEditingPromptKey(key);
    message.success(`Đã lưu prompt “${label}”.`);
  };

  const handleDeletePrompt = (key: string) => {
    const next = { ...customPrompts };
    delete next[key];
    onSaveCustomPrompts(next);
    if (editingPromptKey === key) {
      setEditingPromptKey('');
      setPromptLabel('');
      setPromptContent('');
    }
    message.success('Đã xóa custom prompt.');
  };

  return (
    <div
      id="glossary-bible-modal"
      className="fixed inset-0 bg-black/65 backdrop-blur-sm z-[96] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="app-settings-card"
        style={{ width: 'min(860px, 95vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}
      >
        <header className="app-settings-header">
          <div className="settings-tabs">
            <button
              type="button"
              className={`settings-tab-btn${tab === 'glossary' ? ' active' : ''}`}
              onClick={() => setTab('glossary')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>menu_book</span>
              Từ điển ({projectGlossary.length + globalGlossary.length})
            </button>
            <button
              type="button"
              className={`settings-tab-btn${tab === 'bible' ? ' active' : ''}`}
              onClick={() => setTab('bible')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>diversity_3</span>
              Lore Bible ({curBible.entities.length})
            </button>
            <button
              type="button"
              className={`settings-tab-btn${tab === 'prompts' ? ' active' : ''}`}
              onClick={() => setTab('prompts')}
            >
              <span className="material-symbols-rounded" style={{ fontSize: 15 }}>edit_note</span>
              Custom Prompt ({Object.keys(customPrompts).length})
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--muted)',
              cursor: 'pointer',
              padding: 4,
              marginBottom: 8,
              display: 'inline-flex',
            }}
          >
            <span className="material-symbols-rounded">close</span>
          </button>
        </header>

        <div className="app-settings-body" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {tab === 'glossary' && (
            <section className="app-settings-pane" style={{ gap: 12 }}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className={glossScope === 'project' ? 'btn--primary' : 'btn--secondary'}
                    style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                    onClick={() => setGlossScope('project')}
                  >
                    Dự án hiện tại ({projectGlossary.length})
                  </button>
                  <button
                    type="button"
                    className={glossScope === 'global' ? 'btn--primary' : 'btn--secondary'}
                    style={{ height: 30, fontSize: 11.5, padding: '0 10px' }}
                    onClick={() => setGlossScope('global')}
                  >
                    Toàn cục / Series ({globalGlossary.length})
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    className="btn--secondary"
                    style={{ height: 28, fontSize: 11, padding: '0 8px' }}
                    onClick={() => setBulkOpen((v) => !v)}
                  >
                    Nhập nhanh nhiều dòng
                  </button>
                  <button
                    type="button"
                    className="btn--secondary"
                    style={{ height: 28, fontSize: 11, padding: '0 8px' }}
                    onClick={() => importFileRef.current?.click()}
                  >
                    Nhập JSON
                  </button>
                  <button
                    type="button"
                    className="btn--secondary"
                    style={{ height: 28, fontSize: 11, padding: '0 8px' }}
                    onClick={handleExportJson}
                    disabled={activeGlossary.length === 0}
                  >
                    Xuất JSON
                  </button>
                  <input
                    ref={importFileRef}
                    type="file"
                    accept=".json"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleImportJson(f);
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>

              <p style={{ margin: 0, fontSize: 11.5, color: 'var(--muted)' }}>
                {glossScope === 'project'
                  ? 'Từ điển riêng cho video này (ưu tiên cao hơn từ điển toàn cục khi trùng từ gốc).'
                  : 'Từ điển dùng chung cho mọi video & Batch Mode — giữ nhất quán tên nhân vật, môn phái, thuật ngữ xuyên suốt series.'}
              </p>

              {bulkOpen && (
                <div style={{ background: 'var(--elev)', border: '1px solid var(--border-2)', borderRadius: 8, padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <textarea
                    rows={4}
                    className="studio-input"
                    placeholder={'Mỗi dòng 1 cặp:\n林凡 = Lâm Phàm\n天尊 = Thiên Tôn\nHokage = Hỏa Ảnh'}
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                  />
                  <div className="flex justify-end gap-2">
                    <button type="button" className="btn--secondary" style={{ height: 28, fontSize: 11 }} onClick={() => setBulkOpen(false)}>
                      Đóng
                    </button>
                    <button type="button" className="btn--primary" style={{ height: 28, fontSize: 11 }} onClick={handleBulkImport}>
                      Áp dụng
                    </button>
                  </div>
                </div>
              )}

              {/* Add row */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 6 }}>
                <input
                  type="text"
                  className="studio-input"
                  placeholder="Từ gốc (vd: 林凡)"
                  value={newSrc}
                  onChange={(e) => setNewSrc(e.target.value)}
                />
                <input
                  type="text"
                  className="studio-input"
                  placeholder="Bản dịch bắt buộc (vd: Lâm Phàm)"
                  value={newTgt}
                  onChange={(e) => setNewTgt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddTerm();
                  }}
                />
                <input
                  type="text"
                  className="studio-input"
                  placeholder="Ghi chú (tùy chọn)"
                  value={newNote}
                  onChange={(e) => setNewNote(e.target.value)}
                />
                <button
                  type="button"
                  className="btn--primary"
                  style={{ height: 34, padding: '0 12px', fontSize: 12 }}
                  onClick={handleAddTerm}
                >
                  Thêm
                </button>
              </div>

              {/* Terms table */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 320, overflowY: 'auto' }}>
                {activeGlossary.length === 0 ? (
                  <div style={{ padding: 24, textAlign: 'center', color: 'var(--faint)', fontSize: 12, border: '1px dashed var(--border-2)', borderRadius: 8 }}>
                    Chưa có thuật ngữ nào.
                  </div>
                ) : (
                  activeGlossary.map((item, idx) => (
                    <div
                      key={`${item.source}-${idx}`}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr 0.9fr auto',
                        gap: 6,
                        alignItems: 'center',
                      }}
                    >
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 12 }}
                        value={item.source}
                        onChange={(e) => {
                          const next = activeGlossary.map((g, i) => (i === idx ? { ...g, source: e.target.value } : g));
                          setActiveGlossary(next);
                        }}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 12 }}
                        value={item.target}
                        onChange={(e) => {
                          const next = activeGlossary.map((g, i) => (i === idx ? { ...g, target: e.target.value } : g));
                          setActiveGlossary(next);
                        }}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 11.5 }}
                        placeholder="Ghi chú"
                        value={item.note || ''}
                        onChange={(e) => {
                          const next = activeGlossary.map((g, i) => (i === idx ? { ...g, note: e.target.value } : g));
                          setActiveGlossary(next);
                        }}
                      />
                      <button
                        type="button"
                        className="seg-card-icon-btn"
                        title="Xóa"
                        onClick={() => setActiveGlossary(activeGlossary.filter((_, i) => i !== idx))}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 15 }}>delete</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {tab === 'bible' && (
            <section className="app-settings-pane" style={{ gap: 14 }}>
              <div className="flex items-center justify-between gap-2">
                <p style={{ margin: 0, fontSize: 11.5, color: 'var(--muted)' }}>
                  AI tự trích xuất thực thể & quan hệ xưng hô khi dịch. Khóa mục quan trọng để AI giữ nguyên ở các lần dịch tiếp theo.
                </p>
                <button
                  type="button"
                  className="btn--secondary"
                  style={{ height: 28, fontSize: 11, color: 'var(--danger)' }}
                  onClick={() => {
                    onChangeBible(null);
                    message.success('Đã đặt lại Lore Bible.');
                  }}
                >
                  Đặt lại Bible
                </button>
              </div>

              {/* Entities */}
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="prop-label">Thực thể / Nhân vật ({curBible.entities.length})</span>
                  <button type="button" className="btn--secondary" style={{ height: 26, fontSize: 11 }} onClick={addEntity}>
                    + Thêm thực thể
                  </button>
                </div>
                {curBible.entities.length === 0 ? (
                  <div style={{ padding: 14, textAlign: 'center', color: 'var(--faint)', fontSize: 11.5, border: '1px dashed var(--border-2)', borderRadius: 8 }}>
                    Chưa có thực thể nào. Chạy dịch AI để tự động phân tích hoặc tự thêm.
                  </div>
                ) : (
                  curBible.entities.map((ent, idx) => (
                    <div
                      key={ent.id || idx}
                      style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 90px 80px auto auto', gap: 6, alignItems: 'center' }}
                    >
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 12 }}
                        placeholder="Tên gốc"
                        value={ent.src || ''}
                        onChange={(e) => updateEntity(idx, { src: e.target.value })}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 12 }}
                        placeholder="Tên dịch"
                        value={ent.tgt || ''}
                        onChange={(e) => updateEntity(idx, { tgt: e.target.value })}
                      />
                      <select
                        className="studio-select"
                        style={{ height: 30, fontSize: 11 }}
                        value={ent.type || 'person'}
                        onChange={(e) => updateEntity(idx, { type: e.target.value })}
                      >
                        <option value="person">Người</option>
                        <option value="place">Địa danh</option>
                        <option value="term">Thuật ngữ</option>
                      </select>
                      <select
                        className="studio-select"
                        style={{ height: 30, fontSize: 11 }}
                        value={ent.gender || ''}
                        onChange={(e) => updateEntity(idx, { gender: e.target.value || null })}
                      >
                        <option value="">—</option>
                        <option value="nam">Nam</option>
                        <option value="nữ">Nữ</option>
                      </select>
                      <button
                        type="button"
                        className="seg-card-icon-btn"
                        title={ent.locked ? 'Đang khóa (AI giữ nguyên)' : 'Chưa khóa'}
                        onClick={() => updateEntity(idx, { locked: !ent.locked })}
                      >
                        <span
                          className="material-symbols-rounded"
                          style={{ fontSize: 15, color: ent.locked ? 'var(--accent)' : 'var(--faint)' }}
                        >
                          {ent.locked ? 'lock' : 'lock_open'}
                        </span>
                      </button>
                      <button type="button" className="seg-card-icon-btn" title="Xóa" onClick={() => deleteEntity(idx)}>
                        <span className="material-symbols-rounded" style={{ fontSize: 15 }}>delete</span>
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Relationships */}
              <div className="flex flex-col gap-2" style={{ borderTop: '1px solid var(--border-2)', paddingTop: 10 }}>
                <div className="flex items-center justify-between">
                  <span className="prop-label">Quan hệ xưng hô ({curBible.relationships.length})</span>
                  <button type="button" className="btn--secondary" style={{ height: 26, fontSize: 11 }} onClick={addRelation}>
                    + Thêm quan hệ
                  </button>
                </div>
                {curBible.relationships.length === 0 ? (
                  <div style={{ padding: 14, textAlign: 'center', color: 'var(--faint)', fontSize: 11.5, border: '1px dashed var(--border-2)', borderRadius: 8 }}>
                    Chưa có quan hệ xưng hô nào.
                  </div>
                ) : (
                  curBible.relationships.map((rel, idx) => (
                    <div
                      key={rel.id || idx}
                      style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 0.7fr 0.7fr 0.8fr auto auto', gap: 5, alignItems: 'center' }}
                    >
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 11.5 }}
                        placeholder="Người nói"
                        value={rel.speakerId || ''}
                        onChange={(e) => updateRelation(idx, { speakerId: e.target.value })}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 11.5 }}
                        placeholder="Người nghe"
                        value={rel.listenerId || ''}
                        onChange={(e) => updateRelation(idx, { listenerId: e.target.value })}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 11.5 }}
                        placeholder="Tự xưng"
                        value={rel.selfPronoun || ''}
                        onChange={(e) => updateRelation(idx, { selfPronoun: e.target.value })}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 11.5 }}
                        placeholder="Gọi đối phương"
                        value={rel.addressTerm || ''}
                        onChange={(e) => updateRelation(idx, { addressTerm: e.target.value })}
                      />
                      <input
                        type="text"
                        className="studio-input"
                        style={{ height: 30, fontSize: 11.5 }}
                        placeholder="Quan hệ"
                        value={rel.relation || ''}
                        onChange={(e) => updateRelation(idx, { relation: e.target.value })}
                      />
                      <button
                        type="button"
                        className="seg-card-icon-btn"
                        title={rel.locked ? 'Đang khóa' : 'Chưa khóa'}
                        onClick={() => updateRelation(idx, { locked: !rel.locked })}
                      >
                        <span
                          className="material-symbols-rounded"
                          style={{ fontSize: 15, color: rel.locked ? 'var(--accent)' : 'var(--faint)' }}
                        >
                          {rel.locked ? 'lock' : 'lock_open'}
                        </span>
                      </button>
                      <button type="button" className="seg-card-icon-btn" title="Xóa" onClick={() => deleteRelation(idx)}>
                        <span className="material-symbols-rounded" style={{ fontSize: 15 }}>delete</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {tab === 'prompts' && (
            <section style={{ display: 'grid', gridTemplateColumns: '230px 1fr', gap: 12, minHeight: 340 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderRight: '1px solid var(--border-2)', paddingRight: 10, maxHeight: 420, overflowY: 'auto' }}>
                <button
                  type="button"
                  className="btn--primary"
                  style={{ height: 30, fontSize: 11.5 }}
                  onClick={() => {
                    setEditingPromptKey('__new__');
                    setPromptLabel('');
                    setPromptContent('');
                  }}
                >
                  + Tạo Prompt mới
                </button>

                {Object.keys(customPrompts).length > 0 && (
                  <>
                    <span className="prop-label" style={{ marginTop: 4 }}>Của bạn</span>
                    {Object.entries(customPrompts).map(([key, entry]) => (
                      <div key={key} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                        <button
                          type="button"
                          className={editingPromptKey === key ? 'btn--primary' : 'btn--secondary'}
                          style={{ flex: 1, justifyContent: 'flex-start', height: 28, fontSize: 11, padding: '0 8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          onClick={() => {
                            setEditingPromptKey(key);
                            setPromptLabel(entry.label || key);
                            setPromptContent(entry.content || '');
                          }}
                        >
                          {entry.label || key}
                        </button>
                        <button
                          type="button"
                          className="seg-card-icon-btn"
                          title="Xóa prompt"
                          onClick={() => handleDeletePrompt(key)}
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 14 }}>delete</span>
                        </button>
                      </div>
                    ))}
                  </>
                )}

                <span className="prop-label" style={{ marginTop: 6 }}>Mẫu có sẵn (bấm để nhân bản)</span>
                {builtinPresets
                  .filter((p) => p.id !== 'default')
                  .map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="btn--secondary"
                      style={{ justifyContent: 'flex-start', height: 28, fontSize: 11, padding: '0 8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      onClick={() => {
                        setEditingPromptKey('__new__');
                        setPromptLabel(`${p.label} (Tùy chỉnh)`);
                        setPromptContent(p.content || '');
                      }}
                    >
                      {p.label}
                    </button>
                  ))}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="prop-field">
                  <label className="prop-label">Tên phong cách dịch</label>
                  <input
                    type="text"
                    className="studio-input"
                    placeholder="Ví dụ: Tu tiên hài hước, Review TikTok ngắn..."
                    value={promptLabel}
                    onChange={(e) => setPromptLabel(e.target.value)}
                  />
                </div>
                <div className="prop-field" style={{ flex: 1 }}>
                  <label className="prop-label">Hướng dẫn phong cách (System Prompt)</label>
                  <textarea
                    rows={12}
                    className="studio-input"
                    style={{ resize: 'vertical', lineHeight: 1.5, fontSize: 12, minHeight: 220 }}
                    placeholder="Mô tả bối cảnh, cách xưng hô, văn phong, quy tắc giữ tên riêng..."
                    value={promptContent}
                    onChange={(e) => setPromptContent(e.target.value)}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="btn--primary"
                    style={{ height: 34, padding: '0 16px', fontSize: 12 }}
                    onClick={handleSavePrompt}
                  >
                    Lưu & Chọn Prompt này
                  </button>
                </div>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
