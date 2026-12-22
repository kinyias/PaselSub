import React, { useEffect, useState } from 'react';
import { message } from 'antd';
import { api, type VieneuWorkerStatus } from '../api';
import type {
  AppSettings,
  DiarizationStatus,
  TempStorageInfo,
  VocalSeparationStatus,
  VoiceItem,
  WhisperStatus,
} from '../types';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  voices?: VoiceItem[];
  diarizationStatus?: DiarizationStatus | null;
  diarizationDownload?: { active: boolean; pct: number; message: string } | null;
  onDownloadDiarizationModels?: (scope?: 'gender' | 'all') => void;
  onDeleteDiarizationModels?: () => void;
  onRefreshDiarizationStatus?: () => void;
  vocalSepStatus?: VocalSeparationStatus | null;
  vocalSepDownload?: { active: boolean; pct: number; message: string } | null;
  onDownloadVocalSepModel?: () => void;
  onDeleteVocalSepModel?: () => void;
  onRefreshVocalSepStatus?: () => void;
  whisperStatus?: WhisperStatus | null;
  whisperDownload?: { active: boolean; pct: number; message: string } | null;
  onDownloadWhisperModels?: () => void;
  onDeleteWhisperModels?: () => void;
  onRefreshWhisperStatus?: () => void;
  onPickGenderVoice?: (gender: 'male' | 'female') => void;
  onSaved: (next: AppSettings) => void;
  onClose: () => void;
}

type SettingsTab = 'performance' | 'apikeys' | 'general';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const API_KEY_FIELDS: Array<{ key: keyof AppSettings; label: string; placeholder?: string }> = [
  { key: 'customApiEndpoint', label: 'Custom API Endpoint', placeholder: 'https://your-provider.com/v1' },
  { key: 'customApiKey', label: 'Custom API Key', placeholder: 'sk-...' },
  { key: 'deepseekApiKey', label: 'DeepSeek API Key' },
  { key: 'geminiApiKey', label: 'Gemini API Key' },
  { key: 'openaiApiKey', label: 'OpenAI API Key' },
  { key: 'grokApiKey', label: 'Grok API Key' },
  { key: 'groqApiKey', label: 'Groq API Key (ASR Whisper / Translate)' },
  { key: 'fptApiKey', label: 'FPT.AI TTS API Key' },
  { key: 'vbeeApiKey', label: 'Vbee TTS API Key' },
  { key: 'zaloApiKey', label: 'Zalo AI TTS API Key' },
  { key: 'elevenLabsApiKey', label: 'ElevenLabs API Key' },
  { key: 'minimaxApiKey', label: 'MiniMax API Key' },
  { key: 'siliconflowApiKey', label: 'SiliconFlow API Key' },
];

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  voices = [],
  diarizationStatus = null,
  diarizationDownload = null,
  onDownloadDiarizationModels,
  onDeleteDiarizationModels,
  onRefreshDiarizationStatus,
  vocalSepStatus = null,
  vocalSepDownload = null,
  onDownloadVocalSepModel,
  onDeleteVocalSepModel,
  onRefreshVocalSepStatus,
  whisperStatus = null,
  whisperDownload = null,
  onDownloadWhisperModels,
  onDeleteWhisperModels,
  onRefreshWhisperStatus,
  onPickGenderVoice,
  onSaved,
  onClose,
}) => {
  const [tab, setTab] = useState<SettingsTab>('performance');
  const [draft, setDraft] = useState<AppSettings>({});
  const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [tempInfo, setTempInfo] = useState<TempStorageInfo | null>(null);
  const [clearingTemp, setClearingTemp] = useState(false);
  const [vieneuStatus, setVieneuStatus] = useState<VieneuWorkerStatus | null>(null);
  const [vieneuMode, setVieneuMode] = useState<'cuda' | 'cpu'>('cpu');
  const [vieneuBusy, setVieneuBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft({
      ffmpegPath: settings.ffmpegPath || 'ffmpeg',
      projectsDir: settings.projectsDir || '',
      tempAudioDir: settings.tempAudioDir || '',
      capcutTdid: settings.capcutTdid || '',
      diarizationThreshold: settings.diarizationThreshold ?? 0.5,
      diarizationNumSpeakers: settings.diarizationNumSpeakers ?? -1,
      defaultMaleVoice: settings.defaultMaleVoice || '',
      defaultFemaleVoice: settings.defaultFemaleVoice || '',
      customApiEndpoint: settings.customApiEndpoint || '',
      customApiKey: settings.customApiKey || '',
      deepseekApiKey: settings.deepseekApiKey || '',
      geminiApiKey: settings.geminiApiKey || '',
      openaiApiKey: settings.openaiApiKey || '',
      grokApiKey: settings.grokApiKey || '',
      groqApiKey: settings.groqApiKey || '',
      fptApiKey: settings.fptApiKey || '',
      vbeeApiKey: settings.vbeeApiKey || '',
      zaloApiKey: settings.zaloApiKey || '',
      elevenLabsApiKey: settings.elevenLabsApiKey || '',
      minimaxApiKey: settings.minimaxApiKey || '',
      siliconflowApiKey: settings.siliconflowApiKey || '',
      translateParallelJobs: settings.translateParallelJobs ?? 10,
      localTts: {
        vieneu: {
          maxBatchSize: settings.localTts?.vieneu?.maxBatchSize ?? 32,
          temperature: settings.localTts?.vieneu?.temperature ?? 0.5,
          gpuSlot: settings.localTts?.vieneu?.gpuSlot || 'on',
        },
      },
    });
    api.getTempInfo().then(setTempInfo).catch(() => setTempInfo(null));
    onRefreshDiarizationStatus?.();
    onRefreshVocalSepStatus?.();
    onRefreshWhisperStatus?.();
    api
      .getVieneuStatus()
      .then((st) => {
        setVieneuStatus(st);
        setVieneuMode(st.gpuPresent ? 'cuda' : 'cpu');
      })
      .catch(() => setVieneuStatus(null));
  }, [open, settings]);

  useEffect(() => {
    if (!open || (!vieneuStatus?.installing && !vieneuStatus?.uninstalling)) return;
    const timer = window.setInterval(() => {
      api
        .getVieneuStatus()
        .then((st) => {
          setVieneuStatus(st);
          if (!st.installing && !st.uninstalling) {
            if (st.status === 'ready') {
              message.success('Đã cập nhật môi trường VieNeu-TTS & PyTorch.');
            } else if (st.status === 'error' && st.error) {
              message.error(st.error);
            }
          }
        })
        .catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [open, vieneuStatus?.installing, vieneuStatus?.uninstalling]);

  const handleInstallVieneu = async () => {
    setVieneuBusy(true);
    try {
      const st = await api.installVieneu(vieneuMode);
      setVieneuStatus(st);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không thể bắt đầu cài đặt VieNeu-TTS.');
    } finally {
      setVieneuBusy(false);
    }
  };

  const handleUninstallVieneu = async () => {
    setVieneuBusy(true);
    try {
      const st = await api.uninstallVieneu();
      setVieneuStatus(st);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không thể gỡ cài đặt VieNeu-TTS.');
    } finally {
      setVieneuBusy(false);
    }
  };

  if (!open) return null;

  const pickFolderFor = async (field: 'projectsDir' | 'tempAudioDir') => {
    try {
      const res = await api.openFolderDialog();
      if (res.dirPath) {
        setDraft((p) => ({ ...p, [field]: res.dirPath || '' }));
      }
    } catch {
      message.error('Không mở được hộp thoại chọn thư mục.');
    }
  };

  const handleClearTemp = async () => {
    setClearingTemp(true);
    try {
      const res = await api.clearTemp();
      message.success(`Đã dọn ${res.removed} mục (${formatBytes(res.freedBytes)}).`);
      api.getTempInfo().then(setTempInfo).catch(() => {});
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Dọn dẹp thư mục tạm thất bại');
    } finally {
      setClearingTemp(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.patchSettings(draft);
      onSaved(updated);
      message.success('Đã lưu cài đặt.');
      onClose();
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Lưu cài đặt thất bại');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      id="app-settings-modal"
      className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[95] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="app-settings-card">
        <header className="app-settings-header">
          <div className="settings-tabs" id="app-settings-tabs">
            <button
              type="button"
              className={`settings-tab-btn${tab === 'performance' ? ' active' : ''}`}
              onClick={() => setTab('performance')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="7" y="7" width="10" height="10" rx="1" />
                <path d="M10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3" />
              </svg>
              Hiệu năng máy
            </button>
            <button
              type="button"
              className={`settings-tab-btn${tab === 'apikeys' ? ' active' : ''}`}
              onClick={() => setTab('apikeys')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="15" r="4" />
                <path d="M11 12l8-8 2 2M16 7l2 2" />
              </svg>
              Khóa API
            </button>
            <button
              type="button"
              className={`settings-tab-btn${tab === 'general' ? ' active' : ''}`}
              onClick={() => setTab('general')}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
              </svg>
              Hệ thống
            </button>
          </div>

          <button
            id="app-settings-close"
            type="button"
            onClick={onClose}
            title="Đóng"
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

        <div className="app-settings-body">
          {tab === 'performance' && (
            <section className="app-settings-pane">
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                Cấu hình hiệu năng tạo giọng VieNeu (local GPU) và số luồng dịch AI song song.
              </p>

              <div
                id="vieneu-env-card"
                style={{
                  border: '1px solid var(--border-2)',
                  borderRadius: 10,
                  padding: '12px 14px',
                  background: 'var(--panel-2)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ fontWeight: 600, fontSize: 13, color: 'var(--ink)' }}>
                      VieNeu-TTS &amp; PyTorch (venv riêng)
                    </span>
                    <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                      {vieneuStatus?.gpuPresent
                        ? `Phát hiện GPU: ${vieneuStatus.gpuName || 'NVIDIA'}`
                        : 'Không phát hiện GPU NVIDIA — khuyên dùng bản CPU'}
                    </span>
                  </div>
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      padding: '3px 8px',
                      borderRadius: 999,
                      whiteSpace: 'nowrap',
                      background:
                        vieneuStatus?.status === 'ready'
                          ? 'rgba(62, 207, 142, 0.14)'
                          : vieneuStatus?.status === 'error'
                            ? 'rgba(229, 72, 77, 0.14)'
                            : vieneuStatus?.installing || vieneuStatus?.uninstalling
                              ? 'rgba(226, 180, 81, 0.14)'
                              : 'rgba(255, 255, 255, 0.06)',
                      color:
                        vieneuStatus?.status === 'ready'
                          ? 'var(--green)'
                          : vieneuStatus?.status === 'error'
                            ? 'var(--danger)'
                            : vieneuStatus?.installing || vieneuStatus?.uninstalling
                              ? 'var(--accent)'
                              : 'var(--muted)',
                    }}
                  >
                    {vieneuStatus?.installing
                      ? 'Đang cài...'
                      : vieneuStatus?.uninstalling
                        ? 'Đang gỡ...'
                        : vieneuStatus?.status === 'ready'
                          ? `Đã cài (${(vieneuStatus.mode || 'cpu').toUpperCase()})`
                          : vieneuStatus?.status === 'error'
                            ? 'Lỗi cài đặt'
                            : 'Chưa cài'}
                  </span>
                </div>

                {vieneuStatus?.installed && (
                  <div style={{ fontSize: 11.5, color: 'var(--muted)', display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                    {vieneuStatus.torchVersion && <span>PyTorch: {vieneuStatus.torchVersion}</span>}
                    {vieneuStatus.vieneuVersion && <span>VieNeu: {vieneuStatus.vieneuVersion}</span>}
                    {vieneuStatus.sizeBytes > 0 && <span>Dung lượng: {formatBytes(vieneuStatus.sizeBytes)}</span>}
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <select
                    className="studio-select"
                    style={{ width: 'auto', minWidth: 190 }}
                    value={vieneuMode}
                    disabled={Boolean(vieneuStatus?.installing || vieneuStatus?.uninstalling || vieneuBusy)}
                    onChange={(e) => setVieneuMode(e.target.value === 'cuda' ? 'cuda' : 'cpu')}
                  >
                    <option value="cuda">PyTorch CUDA 12.4 (GPU NVIDIA)</option>
                    <option value="cpu">PyTorch CPU (nhẹ hơn)</option>
                  </select>

                  <button
                    type="button"
                    className="btn--primary"
                    style={{ height: 32, fontSize: 12, padding: '0 12px' }}
                    disabled={Boolean(vieneuStatus?.installing || vieneuStatus?.uninstalling || vieneuBusy)}
                    onClick={handleInstallVieneu}
                  >
                    {vieneuStatus?.installing
                      ? 'Đang cài đặt...'
                      : vieneuStatus?.venvInstalled
                        ? 'Cài lại / Đổi bản'
                        : 'Cài đặt VieNeu & PyTorch'}
                  </button>

                  {vieneuStatus?.venvInstalled && (
                    <button
                      type="button"
                      className="btn-sec"
                      style={{ height: 32, fontSize: 12, padding: '0 12px', color: 'var(--danger)' }}
                      disabled={Boolean(vieneuStatus?.installing || vieneuStatus?.uninstalling || vieneuBusy)}
                      onClick={handleUninstallVieneu}
                    >
                      Gỡ cài đặt
                    </button>
                  )}
                </div>

                {vieneuStatus?.installerTool === null && !vieneuStatus.installed && (
                  <span style={{ fontSize: 11.5, color: 'var(--accent)' }}>
                    Cần có <code>uv</code> hoặc <code>Python 3.10–3.12</code> trên máy để tạo venv riêng.
                  </span>
                )}

                {(vieneuStatus?.progressLog?.length || 0) > 0 && (
                  <pre
                    style={{
                      margin: 0,
                      maxHeight: 110,
                      overflowY: 'auto',
                      padding: '8px 10px',
                      borderRadius: 6,
                      background: '#0b0b0b',
                      border: '1px solid var(--border)',
                      fontSize: 11,
                      lineHeight: 1.45,
                      color: 'var(--ink-2)',
                      fontFamily: 'var(--font-mono)',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {vieneuStatus?.progressLog.slice(-12).join('\n')}
                  </pre>
                )}

                {vieneuStatus?.venvPath && (
                  <span style={{ fontSize: 11, color: 'var(--faint)', fontFamily: 'var(--font-mono)' }}>
                    {vieneuStatus.venvPath}
                  </span>
                )}
              </div>

              <div className="settings-field">
                <label>Số câu dịch song song</label>
                <input
                  type="number"
                  min={1}
                  max={32}
                  className="studio-input"
                  value={Number(draft.translateParallelJobs ?? 10)}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, translateParallelJobs: Math.max(1, Number(e.target.value) || 1) }))
                  }
                />
                <span className="settings-hint">Cao hơn = dịch nhanh hơn nhưng tốn quota API nhanh hơn.</span>
              </div>

              <div className="settings-field">
                <label>VieNeu Max Batch Size</label>
                <input
                  type="number"
                  min={1}
                  max={128}
                  className="studio-input"
                  value={draft.localTts?.vieneu?.maxBatchSize ?? 32}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      localTts: {
                        vieneu: {
                          ...p.localTts?.vieneu,
                          maxBatchSize: Math.max(1, Number(e.target.value) || 1),
                        },
                      },
                    }))
                  }
                />
              </div>

              <div className="settings-field">
                <label>VieNeu GPU Slot</label>
                <select
                  className="studio-select"
                  value={draft.localTts?.vieneu?.gpuSlot || 'on'}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      localTts: {
                        vieneu: { ...p.localTts?.vieneu, gpuSlot: e.target.value },
                      },
                    }))
                  }
                >
                  <option value="on">Bật (GPU Slot)</option>
                  <option value="off">Tắt (CPU / Single)</option>
                </select>
              </div>

              <div className="settings-field">
                <label>VieNeu Temperature</label>
                <input
                  type="number"
                  min={0.1}
                  max={1.5}
                  step={0.05}
                  className="studio-input"
                  value={draft.localTts?.vieneu?.temperature ?? 0.5}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      localTts: {
                        vieneu: { ...p.localTts?.vieneu, temperature: parseFloat(e.target.value) || 0.5 },
                      },
                    }))
                  }
                />
              </div>
            </section>
          )}

          {tab === 'apikeys' && (
            <section className="app-settings-pane">
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                Khóa được lưu cục bộ trên máy bạn và chỉ gửi tới nhà cung cấp tương ứng khi dùng.
              </p>
              {API_KEY_FIELDS.map(({ key, label, placeholder }) => {
                const isEndpoint = key === 'customApiEndpoint';
                const shown = isEndpoint || Boolean(visibleKeys[String(key)]);
                return (
                  <div key={String(key)} className="settings-field">
                    <label>{label}</label>
                    <div className="settings-secret">
                      <input
                        type={shown ? 'text' : 'password'}
                        className="studio-input"
                        placeholder={placeholder || '...'}
                        autoComplete="off"
                        spellCheck={false}
                        value={String(draft[key] || '')}
                        onChange={(e) => setDraft((p) => ({ ...p, [key]: e.target.value }))}
                      />
                      {!isEndpoint && (
                        <button
                          type="button"
                          className="settings-eye"
                          onClick={() =>
                            setVisibleKeys((prev) => ({ ...prev, [String(key)]: !prev[String(key)] }))
                          }
                          aria-label="Hiện/ẩn key"
                        >
                          <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                            {shown ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          )}

          {tab === 'general' && (
            <section className="app-settings-pane">
              <div className="settings-field">
                <label>Thư mục lưu Project (phụ đề, TTS clips &amp; batch_session.json)</label>
                <div className="settings-path-row">
                  <input
                    type="text"
                    className="studio-input"
                    style={{ fontFamily: 'var(--mono)', flex: 1 }}
                    placeholder="Mặc định: PaselSub/projects"
                    value={String(draft.projectsDir || '')}
                    onChange={(e) => setDraft((p) => ({ ...p, projectsDir: e.target.value }))}
                  />
                  <button type="button" className="btn-sec" onClick={() => pickFolderFor('projectsDir')}>
                    Chọn thư mục
                  </button>
                </div>
                <span className="settings-hint">Để trống để dùng thư mục mặc định trong ứng dụng.</span>
              </div>

              <div className="settings-field">
                <label>Thư mục Temp (Audio Chunks, file trộn tạm)</label>
                <div className="settings-path-row">
                  <input
                    type="text"
                    className="studio-input"
                    style={{ fontFamily: 'var(--mono)', flex: 1 }}
                    placeholder="Mặc định: thư mục TEMP của hệ thống"
                    value={String(draft.tempAudioDir || '')}
                    onChange={(e) => setDraft((p) => ({ ...p, tempAudioDir: e.target.value }))}
                  />
                  <button type="button" className="btn-sec" onClick={() => pickFolderFor('tempAudioDir')}>
                    Chọn thư mục
                  </button>
                </div>
                <div className="settings-temp-bar">
                  <span
                    style={{
                      fontFamily: 'var(--mono)',
                      fontSize: 11.5,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={tempInfo?.tempDir}
                  >
                    {tempInfo
                      ? `${tempInfo.fileCount} mục · ${formatBytes(tempInfo.sizeBytes)}`
                      : 'Đang kiểm tra dung lượng...'}
                  </span>
                  <button
                    type="button"
                    className="btn-sec"
                    style={{ height: 26, fontSize: 11.5, flexShrink: 0 }}
                    disabled={clearingTemp}
                    onClick={handleClearTemp}
                  >
                    {clearingTemp ? 'Đang dọn…' : 'Dọn dẹp file tạm'}
                  </button>
                </div>
              </div>

              <div className="settings-field">
                <label>Đường dẫn FFmpeg binary</label>
                <input
                  type="text"
                  className="studio-input"
                  style={{ fontFamily: 'var(--mono)' }}
                  placeholder="ffmpeg"
                  value={String(draft.ffmpegPath || 'ffmpeg')}
                  onChange={(e) => setDraft((p) => ({ ...p, ffmpegPath: e.target.value }))}
                />
                <span className="settings-hint">Để mặc định là `ffmpeg` nếu đã thêm vào PATH hệ thống.</span>
              </div>

              <div className="settings-field">
                <label>CapCut Device ID (tdid)</label>
                <input
                  type="text"
                  className="studio-input"
                  style={{ fontFamily: 'var(--mono)' }}
                  placeholder="Tùy chọn..."
                  value={String(draft.capcutTdid || '')}
                  onChange={(e) => setDraft((p) => ({ ...p, capcutTdid: e.target.value }))}
                />
              </div>

              <div className="settings-diar-card">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="settings-diar-title">Nhận diện nhân vật &amp; phân biệt Nam / Nữ</div>
                    <div className="settings-hint" style={{ marginTop: 2 }}>
                      Dùng sherpa-onnx (Pyannote 3.0 + 3D-Speaker) và ECAPA-TDNN gender q8 v2 (offline CPU).
                    </div>
                  </div>
                  <span
                    className={`settings-diar-status${diarizationStatus?.ready || diarizationStatus?.genderReady ? ' is-ready' : ''}`}
                  >
                    {diarizationStatus?.ready
                      ? `Đầy đủ (${formatBytes(diarizationStatus.totalSizeBytes)})`
                      : diarizationStatus?.genderReady
                        ? `Nam / Nữ sẵn sàng (${formatBytes(diarizationStatus.totalSizeBytes)})`
                        : diarizationStatus
                          ? 'Chưa tải model'
                          : 'Đang kiểm tra…'}
                  </span>
                </div>

                {diarizationStatus && !diarizationStatus.runtimeReady && (
                  <div className="settings-diar-warn">
                    Thiếu thư viện Python:{' '}
                    {Object.entries(diarizationStatus.packages)
                      .filter(([, ok]) => !ok)
                      .map(([name]) => name)
                      .join(', ')}
                    . Hãy cài qua <code>pip install -r requirements.txt</code>.
                  </div>
                )}

                {diarizationStatus?.models && (
                  <div className="settings-diar-models">
                    {diarizationStatus.models.map((m) => (
                      <div key={m.id} className="settings-diar-model-row">
                        <span
                          className="material-symbols-rounded"
                          style={{
                            fontSize: 15,
                            color: m.downloaded ? 'var(--green)' : 'var(--faint)',
                          }}
                        >
                          {m.downloaded ? 'check_circle' : 'radio_button_unchecked'}
                        </span>
                        <span className="flex-1 min-w-0 truncate">{m.label}</span>
                        <span className="settings-diar-size">
                          {formatBytes(m.downloaded ? m.sizeBytes : m.expectedSizeBytes)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {diarizationDownload?.active && (
                  <div className="settings-diar-progress">
                    <div className="settings-diar-progress-track">
                      <div
                        className="settings-diar-progress-fill"
                        style={{ width: `${Math.min(100, Math.max(2, diarizationDownload.pct))}%` }}
                      />
                    </div>
                    <div className="settings-hint">
                      {diarizationDownload.message || `Đang tải… ${diarizationDownload.pct.toFixed(0)}%`}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {!diarizationStatus?.genderReady && (
                    <button
                      type="button"
                      className="btn--primary"
                      style={{ height: 30, fontSize: 11.5, padding: '0 11px' }}
                      disabled={Boolean(diarizationDownload?.active)}
                      onClick={() => onDownloadDiarizationModels?.('gender')}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                        download
                      </span>
                      Tải gói Nam / Nữ (~{formatBytes(diarizationStatus?.genderExpectedBytes || 16_057_697)})
                    </button>
                  )}
                  <button
                    type="button"
                    className={diarizationStatus?.genderReady ? 'btn--primary' : 'btn-sec'}
                    style={{ height: 30, fontSize: 11.5, padding: '0 11px' }}
                    disabled={Boolean(diarizationDownload?.active) || Boolean(diarizationStatus?.modelsReady)}
                    onClick={() => onDownloadDiarizationModels?.('all')}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                      download
                    </span>
                    {diarizationStatus?.modelsReady
                      ? 'Đã tải đủ 3 model'
                      : diarizationStatus?.genderReady
                        ? `Tải thêm Phân vai (~${formatBytes(Math.max(1, (diarizationStatus?.expectedTotalBytes || 62_609_903) - (diarizationStatus?.genderExpectedBytes || 16_057_697)))})`
                        : `Tải đầy đủ (~${formatBytes(diarizationStatus?.expectedTotalBytes || 62_609_903)})`}
                  </button>
                  {diarizationStatus && diarizationStatus.totalSizeBytes > 0 && (
                    <button
                      type="button"
                      className="btn-sec"
                      style={{ height: 30, fontSize: 11.5 }}
                      disabled={Boolean(diarizationDownload?.active)}
                      onClick={onDeleteDiarizationModels}
                    >
                      Xóa model
                    </button>
                  )}
                </div>

                <div className="settings-field" style={{ marginTop: 4 }}>
                  <div className="flex justify-between items-center">
                    <label style={{ margin: 0 }}>Độ nhạy gom cụm (threshold)</label>
                    <span style={{ fontFamily: 'var(--mono)', fontSize: 11.5, color: 'var(--accent)' }}>
                      {Number(draft.diarizationThreshold ?? 0.5).toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.35}
                    max={0.75}
                    step={0.01}
                    value={Number(draft.diarizationThreshold ?? 0.5)}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, diarizationThreshold: parseFloat(e.target.value) }))
                    }
                    style={{ width: '100%' }}
                  />
                  <span className="settings-hint">
                    Thấp hơn = tách nhiều nhân vật hơn; cao hơn = gộp chặt hơn.
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="settings-field">
                    <label>Giọng Nam mặc định</label>
                    <button
                      type="button"
                      className="btn-sec w-full justify-between"
                      style={{ height: 30, fontSize: 11.5, overflow: 'hidden' }}
                      onClick={() => onPickGenderVoice?.('male')}
                    >
                      <span className="truncate">
                        {voices.find((v) => v.voiceId === (settings.defaultMaleVoice || draft.defaultMaleVoice))
                          ?.label ||
                          settings.defaultMaleVoice ||
                          'Chọn giọng nam'}
                      </span>
                      <span className="material-symbols-rounded" style={{ fontSize: 14, flexShrink: 0 }}>
                        unfold_more
                      </span>
                    </button>
                  </div>
                  <div className="settings-field">
                    <label>Giọng Nữ mặc định</label>
                    <button
                      type="button"
                      className="btn-sec w-full justify-between"
                      style={{ height: 30, fontSize: 11.5, overflow: 'hidden' }}
                      onClick={() => onPickGenderVoice?.('female')}
                    >
                      <span className="truncate">
                        {voices.find((v) => v.voiceId === (settings.defaultFemaleVoice || draft.defaultFemaleVoice))
                          ?.label ||
                          settings.defaultFemaleVoice ||
                          'Chọn giọng nữ'}
                      </span>
                      <span className="material-symbols-rounded" style={{ fontSize: 14, flexShrink: 0 }}>
                        unfold_more
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="settings-diar-card" style={{ marginTop: 10 }}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="settings-diar-title">Tách giọng gốc giữ nhạc nền (UVR-MDX-NET ONNX)</div>
                    <div className="settings-hint" style={{ marginTop: 2 }}>
                      Tách riêng lời thoại khỏi nhạc nền &amp; SFX bằng ONNX Runtime (không cần PyTorch).
                    </div>
                  </div>
                  <span className={`settings-diar-status${vocalSepStatus?.ready ? ' is-ready' : ''}`}>
                    {vocalSepStatus?.ready
                      ? `Sẵn sàng (${formatBytes(vocalSepStatus.sizeBytes)})`
                      : vocalSepStatus
                        ? 'Chưa tải model'
                        : 'Đang kiểm tra…'}
                  </span>
                </div>

                {vocalSepDownload?.active && (
                  <div className="settings-diar-progress">
                    <div className="settings-diar-progress-track">
                      <div
                        className="settings-diar-progress-fill"
                        style={{ width: `${Math.min(100, Math.max(2, vocalSepDownload.pct))}%` }}
                      />
                    </div>
                    <div className="settings-hint">
                      {vocalSepDownload.message || `Đang tải… ${vocalSepDownload.pct.toFixed(0)}%`}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn--primary"
                    style={{ height: 30, fontSize: 11.5, padding: '0 11px' }}
                    disabled={Boolean(vocalSepDownload?.active) || Boolean(vocalSepStatus?.modelDownloaded)}
                    onClick={onDownloadVocalSepModel}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>download</span>
                    {vocalSepStatus?.modelDownloaded
                      ? 'Đã tải model'
                      : `Tải MDX-Net (~${formatBytes(vocalSepStatus?.expectedSizeBytes || 66_868_624)})`}
                  </button>
                  {vocalSepStatus && vocalSepStatus.sizeBytes > 0 && (
                    <button
                      type="button"
                      className="btn-sec"
                      style={{ height: 30, fontSize: 11.5 }}
                      disabled={Boolean(vocalSepDownload?.active)}
                      onClick={onDeleteVocalSepModel}
                    >
                      Xóa model
                    </button>
                  )}
                </div>
              </div>

              <div className="settings-diar-card" style={{ marginTop: 10 }}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="settings-diar-title">Whisper Turbo Offline (Nhận dạng giọng nói Local)</div>
                    <div className="settings-hint" style={{ marginTop: 2 }}>
                      Chạy hoàn toàn offline qua sherpa-onnx (đa ngôn ngữ, không phụ thuộc API hay mạng).
                    </div>
                  </div>
                  <span className={`settings-diar-status${whisperStatus?.ready ? ' is-ready' : ''}`}>
                    {whisperStatus?.ready
                      ? `Sẵn sàng (${formatBytes(whisperStatus.totalSizeBytes)})`
                      : whisperStatus
                        ? 'Chưa tải model'
                        : 'Đang kiểm tra…'}
                  </span>
                </div>

                {whisperStatus?.models && (
                  <div className="settings-diar-models">
                    {whisperStatus.models.map((m) => (
                      <div key={m.id} className="settings-diar-model-row">
                        <span
                          className="material-symbols-rounded"
                          style={{ fontSize: 15, color: m.downloaded ? 'var(--green)' : 'var(--faint)' }}
                        >
                          {m.downloaded ? 'check_circle' : 'radio_button_unchecked'}
                        </span>
                        <span className="flex-1 min-w-0 truncate">{m.label}</span>
                        <span className="settings-diar-size">
                          {formatBytes(m.downloaded ? m.sizeBytes : m.expectedSizeBytes)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {whisperDownload?.active && (
                  <div className="settings-diar-progress">
                    <div className="settings-diar-progress-track">
                      <div
                        className="settings-diar-progress-fill"
                        style={{ width: `${Math.min(100, Math.max(2, whisperDownload.pct))}%` }}
                      />
                    </div>
                    <div className="settings-hint">
                      {whisperDownload.message || `Đang tải… ${whisperDownload.pct.toFixed(0)}%`}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn--primary"
                    style={{ height: 30, fontSize: 11.5, padding: '0 11px' }}
                    disabled={Boolean(whisperDownload?.active) || Boolean(whisperStatus?.modelsReady)}
                    onClick={onDownloadWhisperModels}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 15 }}>download</span>
                    {whisperStatus?.modelsReady
                      ? 'Đã tải đủ model'
                      : `Tải Whisper Turbo (~${formatBytes(whisperStatus?.expectedTotalBytes || 1_051_807_522)})`}
                  </button>
                  {whisperStatus && whisperStatus.totalSizeBytes > 0 && (
                    <button
                      type="button"
                      className="btn-sec"
                      style={{ height: 30, fontSize: 11.5 }}
                      disabled={Boolean(whisperDownload?.active)}
                      onClick={onDeleteWhisperModels}
                    >
                      Xóa model
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>

        <footer className="export-footer">
          <button type="button" className="export-btn export-btn-secondary" onClick={onClose}>
            Đóng
          </button>
          <button
            type="button"
            className="export-btn export-btn-primary"
            disabled={saving}
            onClick={handleSave}
          >
            {saving ? 'Đang lưu…' : 'Lưu cài đặt'}
          </button>
        </footer>
      </div>
    </div>
  );
};
