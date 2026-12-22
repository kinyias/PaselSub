import React, { useState } from 'react';
import type {
  AppSettings,
  AutoDuckingConfig,
  BgmConfig,
  DiarizationStatus,
  SpeakerProfile,
  TimingPlan,
  VocalSeparationState,
  VocalSeparationStatus,
  VoiceItem,
  WhisperStatus,
} from '../types';
import { baseName, ENGINE_LABEL, SOURCE_LANGS, TARGET_LANGS, TRANSLATE_PRESETS } from '../utils';
import { BatchSplitButton } from './BatchSplitButton';

interface LeftPanelProps {
  settings: AppSettings;
  videoPath: string;
  hasSegments: boolean;
  speakers?: SpeakerProfile[];
  voices?: VoiceItem[];
  diarizationStatus?: DiarizationStatus | null;
  whisperStatus?: WhisperStatus | null;
  selectedVoice: VoiceItem | null;
  voiceId: string;
  ttsSpeed: number;
  fitMode: 'natural_flow' | 'speed_up_tts' | 'stretch_video';
  fitRecheck: boolean;
  globalVoiceRate: number;
  videoVolume: number;
  ttsVolume: number;
  timingPlan: TimingPlan | null;
  busyOp: string | null;
  progressPct: number;
  progressLabel: string;
  providerModelsMap: Record<string, Array<{ value: string; label: string }>>;
  fetchingModels?: boolean;
  onUpdateSetting: (patch: Partial<AppSettings>) => void;
  onChangeTtsSpeed: (v: number) => void;
  onChangeFitMode: (m: 'natural_flow' | 'speed_up_tts' | 'stretch_video') => void;
  onChangeFitRecheck: (v: boolean) => void;
  onChangeGlobalVoiceRate: (v: number) => void;
  onOpenVoicePicker: () => void;
  onPickGenderVoice?: (gender: 'male' | 'female') => void;
  onOpenSettings?: () => void;
  onAnalyzeSpeakers?: (mode: 'gender' | 'diarize') => void;
  onTranscribe: () => void;
  onTranslate: () => void;
  onOpenGlossary?: (tab?: 'glossary' | 'bible' | 'prompts') => void;
  glossaryCount?: number;
  bibleCount?: number;
  onFetchModels: (provider: string, endpoint?: string, apiKey?: string) => void;
  onGenerateTtsAll: () => void;
  onComputeTiming: () => void;
  onVerifyFit: () => void;
  onRunPipeline: () => void;
  onCancelActive: () => void;
  onRevertAudio?: () => void;
  onRevertTranslate?: () => void;
  onRevertTranscript?: () => void;
  // Batch mode
  batchActive?: boolean;
  batchCount?: number;
  onBatchRunOp?: (op: 'process' | 'asr' | 'translate' | 'tts') => void;
  // Vocal separation, BGM & auto-ducking
  vocalSepStatus?: VocalSeparationStatus | null;
  vocalSepState?: VocalSeparationState;
  vocalSepBusy?: boolean;
  vocalSepPct?: number;
  vocalSepMessage?: string;
  bgm?: BgmConfig;
  autoDucking?: AutoDuckingConfig;
  onChangeVocalSep?: (patch: Partial<VocalSeparationState>) => void;
  onRunVocalSep?: () => void;
  onCancelVocalSep?: () => void;
  onPickBgm?: () => void;
  onChangeBgm?: (patch: Partial<BgmConfig>) => void;
  onChangeAutoDucking?: (patch: Partial<AutoDuckingConfig>) => void;
}

const CollapsibleCard: React.FC<{
  title: string;
  icon: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}> = ({ title, icon, open, onToggle, children }) => (
  <div className="left-collapsible">
    <button
      type="button"
      className={`left-collapsible-header${open ? ' is-open' : ''}`}
      onClick={onToggle}
    >
      <span className="flex items-center gap-2 select-none pnl-eyebrow">
        <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--accent)' }}>
          {icon}
        </span>
        {title}
      </span>
      <span
        className="material-symbols-rounded"
        style={{
          fontSize: 19,
          color: 'var(--faint)',
          transition: 'transform 0.2s ease',
          transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
        }}
      >
        chevron_right
      </span>
    </button>
    {open && <div className="left-collapsible-body">{children}</div>}
  </div>
);

const PROVIDER_KEY_MAP: Record<string, { label: string; field: keyof AppSettings }> = {
  deepseek: { label: 'DeepSeek API Key', field: 'deepseekApiKey' },
  gemini: { label: 'Gemini API Key', field: 'geminiApiKey' },
  openai: { label: 'OpenAI API Key', field: 'openaiApiKey' },
  grok: { label: 'Grok API Key', field: 'grokApiKey' },
  groq: { label: 'Groq API Key', field: 'groqApiKey' },
};

const PROVIDER_MODEL_FIELD: Record<string, keyof AppSettings> = {
  custom: 'customModel',
  deepseek: 'deepseekModel',
  gemini: 'geminiModel',
  openai: 'chatgptModel',
  grok: 'grokModel',
  groq: 'groqModel',
};

export const LeftPanel: React.FC<LeftPanelProps> = ({
  settings,
  videoPath,
  hasSegments,
  speakers = [],
  voices = [],
  diarizationStatus = null,
  whisperStatus = null,
  selectedVoice,
  voiceId,
  ttsSpeed,
  fitMode,
  fitRecheck,
  globalVoiceRate,
  timingPlan,
  busyOp,
  providerModelsMap,
  fetchingModels,
  onUpdateSetting,
  onChangeTtsSpeed,
  onChangeFitMode,
  onChangeFitRecheck,
  onChangeGlobalVoiceRate,
  onOpenVoicePicker,
  onPickGenderVoice,
  onOpenSettings,
  onAnalyzeSpeakers,
  onTranscribe,
  onTranslate,
  onOpenGlossary,
  glossaryCount = 0,
  bibleCount = 0,
  onFetchModels,
  onGenerateTtsAll,
  onComputeTiming,
  onVerifyFit,
  onRunPipeline,
  onCancelActive,
  onRevertAudio,
  onRevertTranslate,
  onRevertTranscript,
  batchActive = false,
  batchCount = 0,
  onBatchRunOp,
  vocalSepStatus = null,
  vocalSepState = { enabled: false, mode: 'mdx_onnx', instrumentalPath: null, vocalsPath: null },
  vocalSepBusy = false,
  vocalSepPct = 0,
  vocalSepMessage = '',
  bgm = { path: null, volume: 0.25, loop: true },
  autoDucking = { enabled: false, strength: 'medium' },
  onChangeVocalSep,
  onRunVocalSep,
  onCancelVocalSep,
  onPickBgm,
  onChangeBgm,
  onChangeAutoDucking,
}) => {
  const [tab, setTab] = useState<'transcript' | 'tts'>('transcript');
  const [openAsr, setOpenAsr] = useState(true);
  const [openTrans, setOpenTrans] = useState(true);
  const [openAudioBg, setOpenAudioBg] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [rateMode, setRateMode] = useState<'auto' | 'manual'>('auto');

  const provider = String(settings.translateProvider || 'custom').toLowerCase();
  const providerKeyInfo = PROVIDER_KEY_MAP[provider];
  const modelField = PROVIDER_MODEL_FIELD[provider] || 'deepseekModel';
  const modelVal = String(settings[modelField] || '');
  const isBusy = Boolean(busyOp);

  const engineBadge = selectedVoice?.engine
    ? ENGINE_LABEL[selectedVoice.engine] || selectedVoice.engine.toUpperCase()
    : voiceId.split(':')[0]?.toUpperCase() || 'TTS';

  const fetchedModels = providerModelsMap[provider] || [];
  const activeApiKey = provider === 'custom'
    ? String(settings.customApiKey || '')
    : providerKeyInfo
      ? String(settings[providerKeyInfo.field] || '')
      : '';
  const activeEndpoint = provider === 'custom' ? String(settings.customApiEndpoint || '') : undefined;

  return (
    <aside className="left-panel-aside">
      {/* Section Tabs (1:1 with dubbing/frontend #tab-transcript / #tab-tts) */}
      <div className="left-panel-tabs">
        <button
          id="tab-transcript"
          type="button"
          className={`left-tab-btn${tab === 'transcript' ? ' active' : ''}`}
          onClick={() => setTab('transcript')}
        >
          <span className="material-symbols-rounded">subtitles</span>
          Phụ đề
        </button>
        <button
          id="tab-tts"
          type="button"
          className={`left-tab-btn${tab === 'tts' ? ' active' : ''}`}
          onClick={() => setTab('tts')}
        >
          <span className="material-symbols-rounded">graphic_eq</span>
          Thuyết minh
        </button>
      </div>

      {/* Scrollable Tab Content */}
      <div className="left-panel-scroll">
        {tab === 'transcript' ? (
          <>
            <CollapsibleCard
              title="NHẬN DẠNG GIỌNG NÓI"
              icon="graphic_eq"
              open={openAsr}
              onToggle={() => setOpenAsr((v) => !v)}
            >
              <div>
                <label className="block text-[10px] text-[#7c7c78] font-medium mb-1">Ngôn ngữ gốc</label>
                <select
                  id="source-lang-select"
                  className="studio-select"
                  value={String(settings.translateSourceLang || 'auto')}
                  onChange={(e) => onUpdateSetting({ translateSourceLang: e.target.value })}
                >
                  {SOURCE_LANGS.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[#7c7c78] font-medium mb-1">Mô hình nhận dạng</label>
                <select
                  id="transcribeEngineSelect"
                  className="studio-select"
                  value={String(settings.transcribeEngine || 'auto')}
                  onChange={(e) => onUpdateSetting({ transcribeEngine: e.target.value })}
                >
                  <option value="auto">Tự động (chọn theo ngôn ngữ gốc)</option>
                  <option value="capcut_intl">CapCut Quốc tế (đa ngôn ngữ)</option>
                  <option value="capcut">CapCut ASR (Trung / Anh)</option>
                  <option value="bcut">BCut Bilibili (Trung / Anh)</option>
                  <option value="groq">Groq Whisper (đa ngôn ngữ)</option>
                  <option value="whisper_turbo">Whisper Turbo Offline (Local)</option>
                </select>
                {settings.transcribeEngine === 'whisper_turbo' && whisperStatus && !whisperStatus.ready && (
                  <button
                    type="button"
                    className="diar-link-btn"
                    style={{ marginTop: 4 }}
                    onClick={onOpenSettings}
                  >
                    Chưa tải model Whisper Turbo — mở Cài đặt để tải (~1 GB)
                  </button>
                )}
              </div>

              <div className="diar-inline-block">
                <div>
                  <label className="block text-[10px] text-[#7c7c78] font-medium mb-1">
                    Phân tích giọng nói sau nhận dạng
                  </label>
                  <select
                    id="voice-analysis-mode-select"
                    className="studio-select"
                    value={
                      settings.voiceAnalysisMode ||
                      (settings.diarizationEnabled ? 'diarize' : 'off')
                    }
                    onChange={(e) => {
                      const next = e.target.value as 'off' | 'gender' | 'diarize';
                      if (next === 'gender' && diarizationStatus && !diarizationStatus.genderReady) {
                        onOpenSettings?.();
                        return;
                      }
                      if (next === 'diarize' && diarizationStatus && !diarizationStatus.ready) {
                        onOpenSettings?.();
                        return;
                      }
                      onUpdateSetting({
                        voiceAnalysisMode: next,
                        diarizationEnabled: next === 'diarize',
                      });
                    }}
                  >
                    <option value="off">Tắt (1 giọng mặc định)</option>
                    <option value="gender">Chỉ phân biệt Nam / Nữ (Nhanh)</option>
                    <option value="diarize">Tách nhân vật + Nam / Nữ</option>
                  </select>
                </div>

                {((settings.voiceAnalysisMode || (settings.diarizationEnabled ? 'diarize' : 'off')) === 'diarize' ||
                  speakers.length > 0) && (
                  <div className="flex items-center gap-2">
                    <label className="text-[10px] text-[#7c7c78] font-medium whitespace-nowrap">Số người</label>
                    <select
                      className="studio-select"
                      style={{ flex: 1, height: 28, fontSize: 11 }}
                      value={Number(settings.diarizationNumSpeakers ?? -1)}
                      onChange={(e) => onUpdateSetting({ diarizationNumSpeakers: Number(e.target.value) })}
                    >
                      <option value={-1}>Tự động</option>
                      {[2, 3, 4, 5, 6, 8].map((n) => (
                        <option key={n} value={n}>
                          {n} nhân vật
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {diarizationStatus && !diarizationStatus.genderReady && (
                  <button
                    type="button"
                    className="diar-link-btn"
                    onClick={onOpenSettings}
                  >
                    Chưa tải model — mở Cài đặt (gói Nam / Nữ chỉ ~16 MB)
                  </button>
                )}

                {hasSegments && onAnalyzeSpeakers && (
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      className="btn--secondary"
                      style={{ height: 30, fontSize: 11, padding: '0 6px' }}
                      disabled={!videoPath || (isBusy && busyOp !== 'diarize')}
                      title="Phân biệt nhanh Nam / Nữ theo từng câu (~16 MB)"
                      onClick={
                        diarizationStatus && !diarizationStatus.genderReady
                          ? onOpenSettings
                          : busyOp === 'diarize'
                            ? onCancelActive
                            : () => onAnalyzeSpeakers('gender')
                      }
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                        {busyOp === 'diarize' ? 'stop' : 'wc'}
                      </span>
                      {busyOp === 'diarize' ? 'Hủy' : 'Nam / Nữ'}
                    </button>
                    <button
                      type="button"
                      className="btn--secondary"
                      style={{ height: 30, fontSize: 11, padding: '0 6px' }}
                      disabled={!videoPath || (isBusy && busyOp !== 'diarize')}
                      title="Tách từng nhân vật cụ thể (tái sử dụng kết quả Nam / Nữ đã có)"
                      onClick={
                        diarizationStatus && !diarizationStatus.ready
                          ? onOpenSettings
                          : busyOp === 'diarize'
                            ? onCancelActive
                            : () => onAnalyzeSpeakers('diarize')
                      }
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                        {busyOp === 'diarize' ? 'stop' : 'groups'}
                      </span>
                      {busyOp === 'diarize'
                        ? 'Hủy'
                        : speakers.length > 0
                          ? `Phân vai (${speakers.length})`
                          : 'Phân vai'}
                    </button>
                  </div>
                )}
              </div>
            </CollapsibleCard>

            <CollapsibleCard
              title="DỊCH THUẬT AI"
              icon="translate"
              open={openTrans}
              onToggle={() => setOpenTrans((v) => !v)}
            >
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">Provider</label>
                  <select
                    id="translationProviderSelect"
                    className="studio-select"
                    value={provider}
                    onChange={(e) => onUpdateSetting({ translateProvider: e.target.value })}
                  >
                    <option value="custom">Custom</option>
                    <option value="deepseek">DeepSeek</option>
                    <option value="gemini">Gemini</option>
                    <option value="openai">OpenAI</option>
                    <option value="grok">Grok</option>
                    <option value="groq">Groq</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">Đích</label>
                  <select
                    className="studio-select"
                    value={String(settings.translateTargetLang || 'vi')}
                    onChange={(e) => onUpdateSetting({ translateTargetLang: e.target.value })}
                  >
                    {TARGET_LANGS.map((l) => (
                      <option key={l.value} value={l.value}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10px] text-[#7c7c78] uppercase font-medium" style={{ margin: 0 }}>
                    Model {fetchedModels.length > 0 ? `(${fetchedModels.length})` : ''}
                  </label>
                  {provider !== 'custom' && (
                    <button
                      type="button"
                      disabled={fetchingModels}
                      onClick={() => onFetchModels(provider, activeEndpoint, activeApiKey)}
                      className="flex items-center gap-1 text-[10px] font-medium cursor-pointer border-0 bg-transparent p-0"
                      style={{ color: 'var(--accent)', opacity: fetchingModels ? 0.6 : 1 }}
                      title="Tải danh sách model mới nhất từ API của provider"
                    >
                      <span
                        className={`material-symbols-rounded${fetchingModels ? ' animate-spin' : ''}`}
                        style={{ fontSize: 13 }}
                      >
                        {fetchingModels ? 'progress_activity' : 'refresh'}
                      </span>
                      {fetchingModels ? 'Đang tải…' : 'Fetch Models'}
                    </button>
                  )}
                </div>
                {fetchedModels.length > 0 ? (
                  <select
                    id="translationModelSelect"
                    className="studio-select"
                    value={modelVal}
                    onChange={(e) => onUpdateSetting({ [modelField]: e.target.value })}
                  >
                    {!fetchedModels.some((m) => m.value === modelVal) && modelVal && (
                      <option value={modelVal}>{modelVal} (đã lưu)</option>
                    )}
                    {!modelVal && <option value="">— Chọn model —</option>}
                    {fetchedModels.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="translationModelSelect"
                    type="text"
                    className="studio-input"
                    placeholder="Bấm Fetch Models hoặc nhập tên model..."
                    value={modelVal}
                    onChange={(e) => onUpdateSetting({ [modelField]: e.target.value })}
                  />
                )}
              </div>

              {provider !== 'custom' && providerKeyInfo && (
                <div>
                  <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">
                    {providerKeyInfo.label}
                  </label>
                  <div className="settings-secret">
                    <input
                      type={showKey ? 'text' : 'password'}
                      className="studio-input"
                      placeholder="..."
                      value={String(settings[providerKeyInfo.field] || '')}
                      onChange={(e) => onUpdateSetting({ [providerKeyInfo.field]: e.target.value })}
                    />
                    <button
                      type="button"
                      className="settings-eye"
                      onClick={() => setShowKey((v) => !v)}
                      title={showKey ? 'Ẩn key' : 'Hiện key'}
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                        {showKey ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {provider === 'custom' && (
                <div
                  style={{
                    border: '1px solid var(--border-input)',
                    borderRadius: 6,
                    padding: 8,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div>
                    <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">
                      Custom API Endpoint
                    </label>
                    <input
                      type="text"
                      className="studio-input"
                      placeholder="https://your-provider.com/v1"
                      value={String(settings.customApiEndpoint || '')}
                      onChange={(e) => onUpdateSetting({ customApiEndpoint: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">
                      Custom API Key
                    </label>
                    <div className="settings-secret">
                      <input
                        type={showKey ? 'text' : 'password'}
                        className="studio-input"
                        placeholder="sk-..."
                        value={String(settings.customApiKey || '')}
                        onChange={(e) => onUpdateSetting({ customApiKey: e.target.value })}
                      />
                      <button
                        type="button"
                        className="settings-eye"
                        onClick={() => setShowKey((v) => !v)}
                        title={showKey ? 'Ẩn key' : 'Hiện key'}
                      >
                        <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                          {showKey ? 'visibility_off' : 'visibility'}
                        </span>
                      </button>
                    </div>
                  </div>
                  <button
                    id="fetchCustomModelsBtn"
                    type="button"
                    className="btn-sec w-full"
                    style={{ height: 30, fontSize: 11.5 }}
                    disabled={fetchingModels}
                    onClick={() => onFetchModels('custom', activeEndpoint, activeApiKey)}
                  >
                    <span
                      className={`material-symbols-rounded${fetchingModels ? ' animate-spin' : ''}`}
                      style={{ fontSize: 14 }}
                    >
                      {fetchingModels ? 'progress_activity' : 'refresh'}
                    </span>
                    {fetchingModels ? 'Đang tải…' : 'Fetch Models'}
                  </button>
                </div>
              )}

              <div>
                <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">Phong cách dịch</label>
                <select
                  id="promptPresetSelect"
                  className="studio-select"
                  value={String(settings.translatePromptPreset || 'default')}
                  onChange={(e) => onUpdateSetting({ translatePromptPreset: e.target.value })}
                >
                  <optgroup label="Mặc định">
                    {TRANSLATE_PRESETS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  {settings.translatePrompts && Object.keys(settings.translatePrompts).length > 0 && (
                    <optgroup label="Tùy chỉnh">
                      {Object.entries(settings.translatePrompts).map(([key, entry]) => (
                        <option key={key} value={key}>
                          {entry.label || key}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {onOpenGlossary && (
                  <div className="grid grid-cols-2 gap-1.5 mt-1.5">
                    <button
                      type="button"
                      className="btn--secondary"
                      style={{ height: 28, fontSize: 10.5, padding: '0 6px' }}
                      onClick={() => onOpenGlossary('glossary')}
                      title="Quản lý Từ điển thuật ngữ & Lore Bible xưng hô"
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 13 }}>menu_book</span>
                      Từ điển{(glossaryCount + bibleCount) > 0 ? ` (${glossaryCount + bibleCount})` : ''}
                    </button>
                    <button
                      type="button"
                      className="btn--secondary"
                      style={{ height: 28, fontSize: 10.5, padding: '0 6px' }}
                      onClick={() => onOpenGlossary('prompts')}
                      title="Tạo hoặc chỉnh sửa Custom Prompt dịch thuật"
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 13 }}>edit_note</span>
                      Prompt
                    </button>
                  </div>
                )}
              </div>
            </CollapsibleCard>

            {/* Primary & Secondary Action Buttons (1:1 with reference #transcribe-btn, #transcribe-only-btn, #translate-btn) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 }}>
              <BatchSplitButton
                batchActive={batchActive}
                batchCount={batchCount}
                actionLabel="Xử lý video"
                currentVideoPath={videoPath}
                grad
                disabled={isBusy && busyOp !== 'pipeline'}
                style={{ width: '100%' }}
                onRunAll={() => onBatchRunOp?.('process')}
                onRunCurrent={onRunPipeline}
              >
                <button
                  id="transcribe-btn"
                  type="button"
                  className="btn--primary"
                  style={{ width: '100%', height: 40, fontSize: 13 }}
                  disabled={!videoPath || (isBusy && busyOp !== 'pipeline')}
                  onClick={busyOp === 'pipeline' ? onCancelActive : onRunPipeline}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 18 }}>
                    {busyOp === 'pipeline' ? 'stop_circle' : 'auto_awesome'}
                  </span>
                  {busyOp === 'pipeline' ? 'Hủy xử lý' : 'Xử lý video'}
                </button>
              </BatchSplitButton>

              <div style={{ display: 'flex', gap: 8 }}>
                <BatchSplitButton
                  batchActive={batchActive}
                  batchCount={batchCount}
                  actionLabel="Nhận dạng"
                  currentVideoPath={videoPath}
                  disabled={isBusy && busyOp !== 'transcribe'}
                  style={{ flex: 1 }}
                  onRunAll={() => onBatchRunOp?.('asr')}
                  onRunCurrent={onTranscribe}
                >
                  <button
                    id="transcribe-only-btn"
                    type="button"
                    className="btn--secondary"
                    style={{ width: '100%', height: 36, fontSize: 12 }}
                    disabled={!videoPath || (isBusy && busyOp !== 'transcribe')}
                    onClick={busyOp === 'transcribe' ? onCancelActive : onTranscribe}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                      {busyOp === 'transcribe' ? 'stop' : 'subtitles'}
                    </span>
                    {busyOp === 'transcribe' ? 'Hủy' : 'Nhận dạng'}
                  </button>
                </BatchSplitButton>
                <BatchSplitButton
                  batchActive={batchActive}
                  batchCount={batchCount}
                  actionLabel="Dịch"
                  currentVideoPath={videoPath}
                  disabled={isBusy && busyOp !== 'translate'}
                  style={{ flex: 1 }}
                  onRunAll={() => onBatchRunOp?.('translate')}
                  onRunCurrent={onTranslate}
                >
                  <button
                    id="translate-btn"
                    type="button"
                    className="btn--secondary"
                    style={{ width: '100%', height: 36, fontSize: 12 }}
                    disabled={!hasSegments || (isBusy && busyOp !== 'translate')}
                    onClick={busyOp === 'translate' ? onCancelActive : onTranslate}
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 16 }}>
                      {busyOp === 'translate' ? 'stop' : 'translate'}
                    </span>
                    {busyOp === 'translate' ? 'Hủy' : 'Dịch'}
                  </button>
                </BatchSplitButton>
              </div>
            </div>

            {/* Revert Tools Row (1:1 with reference HOÀN TÁC) */}
            <div style={{ paddingTop: 8, marginTop: 2, borderTop: '1px solid var(--border-2)' }}>
              <div className="flex items-center" style={{ gap: 6, marginBottom: 6 }}>
                <span className="material-symbols-rounded" style={{ fontSize: 15, color: 'var(--muted)' }}>
                  restore
                </span>
                <span style={{ fontWeight: 600, fontSize: 10.5, letterSpacing: '0.04em', color: 'var(--muted)' }}>
                  HOÀN TÁC
                </span>
              </div>
              <div className="flex" style={{ gap: 6 }}>
                <button
                  id="revert-audio-btn"
                  type="button"
                  className="btn--secondary"
                  style={{ flex: 1, height: 32, padding: '0 4px', fontSize: 11 }}
                  disabled={!hasSegments || isBusy}
                  onClick={onRevertAudio}
                  title="Xóa toàn bộ audio TTS đã tạo"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    delete
                  </span>
                  Audio
                </button>
                <button
                  id="revert-translate-btn"
                  type="button"
                  className="btn--secondary"
                  style={{ flex: 1, height: 32, padding: '0 4px', fontSize: 11 }}
                  disabled={!hasSegments || isBusy}
                  onClick={onRevertTranslate}
                  title="Xóa bản dịch về transcript gốc"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    restore
                  </span>
                  Bản dịch
                </button>
                <button
                  id="revert-transcript-btn"
                  type="button"
                  className="btn--secondary"
                  style={{ flex: 1, height: 32, padding: '0 4px', fontSize: 11 }}
                  disabled={!hasSegments || isBusy}
                  onClick={onRevertTranscript}
                  title="Xóa toàn bộ phân đoạn phụ đề"
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    cancel
                  </span>
                  Phụ đề
                </button>
              </div>
            </div>
          </>
        ) : (
          /* ═══ TTS / Thuyết minh Tab (1:1 with reference #tts-tab-content) ═══ */
          <>
            <div id="speaker-models-section" className="tts-section-card">
              <span className="pnl-eyebrow flex items-center gap-2">
                <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--acc)' }}>
                  record_voice_over
                </span>
                GIỌNG ĐỌC
              </span>

              <div className="tts-mode-switch" role="group" aria-label="Chế độ gán giọng">
                <button
                  type="button"
                  className={`tts-mode-btn${(settings.voiceAssignMode || 'single') === 'single' ? ' active' : ''}`}
                  onClick={() => onUpdateSetting({ voiceAssignMode: 'single' })}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    person
                  </span>
                  Giọng chung
                </button>
                <button
                  type="button"
                  className={`tts-mode-btn${settings.voiceAssignMode === 'speaker' ? ' active' : ''}`}
                  onClick={() => onUpdateSetting({ voiceAssignMode: 'speaker' })}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    groups
                  </span>
                  Phân vai
                </button>
              </div>

              <button
                id="active-voice-trigger"
                type="button"
                className="voice-trigger"
                onClick={onOpenVoicePicker}
                title="Bấm để chọn giọng đọc từ kho giọng"
              >
                <span className="voice-trigger-body">
                  <span className="voice-trigger-cap">
                    {settings.voiceAssignMode === 'speaker' ? 'Giọng dự phòng' : 'Giọng đang chọn'}
                  </span>
                  <span id="active-voice-name" className="voice-trigger-name">
                    {selectedVoice?.label || selectedVoice?.name || voiceId || 'Chọn giọng đọc'}
                  </span>
                </span>
                <span id="active-voice-engine" className="voice-trigger-engine">
                  {engineBadge}
                </span>
                <span className="material-symbols-rounded voice-trigger-caret">unfold_more</span>
              </button>

              {settings.voiceAssignMode === 'speaker' && (
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    className="voice-trigger"
                    style={{ padding: '7px 10px' }}
                    onClick={() => onPickGenderVoice?.('male')}
                  >
                    <span className="voice-trigger-body">
                      <span className="voice-trigger-cap">♂ Giọng Nam mặc định</span>
                      <span className="voice-trigger-name" style={{ fontSize: 11.5 }}>
                        {voices.find((v) => v.voiceId === settings.defaultMaleVoice)?.label ||
                          settings.defaultMaleVoice ||
                          'Chọn giọng nam'}
                      </span>
                    </span>
                    <span className="material-symbols-rounded voice-trigger-caret">unfold_more</span>
                  </button>
                  <button
                    type="button"
                    className="voice-trigger"
                    style={{ padding: '7px 10px' }}
                    onClick={() => onPickGenderVoice?.('female')}
                  >
                    <span className="voice-trigger-body">
                      <span className="voice-trigger-cap">♀ Giọng Nữ mặc định</span>
                      <span className="voice-trigger-name" style={{ fontSize: 11.5 }}>
                        {voices.find((v) => v.voiceId === settings.defaultFemaleVoice)?.label ||
                          settings.defaultFemaleVoice ||
                          'Chọn giọng nữ'}
                      </span>
                    </span>
                    <span className="material-symbols-rounded voice-trigger-caret">unfold_more</span>
                  </button>
                  <span className="settings-hint">
                    {speakers.length > 0
                      ? `Đang có ${speakers.length} nhân vật (${speakers.filter((s) => s.gender === 'nam').length} nam, ${speakers.filter((s) => s.gender === 'nữ').length} nữ). Chỉnh riêng ở tab Nhân vật bên phải.`
                      : 'Chưa tách nhân vật. Chạy “Phân tích giọng” để gán tự động.'}
                  </span>
                </div>
              )}
            </div>

            <div id="generation-parameters-section" className="tts-section-card">
              <span className="pnl-eyebrow flex items-center gap-2">
                <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--acc)' }}>
                  tune
                </span>
                THAM SỐ GIỌNG ĐỌC
              </span>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <span
                    style={{
                      fontSize: 10,
                      fontWeight: 600,
                      letterSpacing: '0.07em',
                      textTransform: 'uppercase',
                      color: 'var(--mut)',
                      fontFamily: 'var(--disp)',
                    }}
                  >
                    Tốc độ đọc
                  </span>
                  <span
                    id="tab-speed-val"
                    style={{
                      fontSize: 12,
                      fontWeight: 500,
                      color: 'var(--acc)',
                      fontFamily: 'var(--mono)',
                    }}
                  >
                    {rateMode === 'auto' ? 'tự động' : `${ttsSpeed.toFixed(2)}x`}
                  </span>
                </div>
                <select
                  id="tts-rate-mode"
                  className="studio-select"
                  style={{ marginBottom: 8 }}
                  value={rateMode}
                  onChange={(e) => {
                    const next = e.target.value as 'auto' | 'manual';
                    setRateMode(next);
                    if (next === 'auto') onChangeTtsSpeed(1.0);
                  }}
                >
                  <option value="auto">Tự động khớp thời lượng (khuyên dùng)</option>
                  <option value="manual">Chỉnh tay bằng thanh trượt</option>
                </select>
                <input
                  id="tab-speed-slider"
                  type="range"
                  min={0.6}
                  max={1.8}
                  step={0.05}
                  disabled={rateMode === 'auto'}
                  value={ttsSpeed}
                  onChange={(e) => onChangeTtsSpeed(parseFloat(e.target.value))}
                  style={{ width: '100%', cursor: rateMode === 'auto' ? 'not-allowed' : 'pointer' }}
                />
              </div>

              <div>
                <label className="block text-[10px] text-[#7c7c78] uppercase font-medium mb-1">
                  Khớp giọng đọc với video
                </label>
                <select
                  className="studio-select"
                  value={fitMode}
                  onChange={(e) =>
                    onChangeFitMode(e.target.value as 'natural_flow' | 'speed_up_tts' | 'stretch_video')
                  }
                >
                  <option value="natural_flow">Tự nhiên (mượn khoảng trống + slow cụm)</option>
                  <option value="speed_up_tts">Tăng tốc TTS (giữ tốc độ video)</option>
                  <option value="stretch_video">Kéo dãn video theo giọng đọc</option>
                </select>
              </div>

              <div className="ez-toggle-row" title="Tốc độ thoại toàn cục cho solver Timing Plan">
                <span className="ez-toggle-title">Hệ số thoại (global rate)</span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    className="studio-input"
                    style={{ width: 68, padding: '3px 6px', fontFamily: 'var(--mono)', fontSize: 11.5 }}
                    value={globalVoiceRate}
                    onChange={(e) => onChangeGlobalVoiceRate(parseFloat(e.target.value) || 1.0)}
                  />
                </div>
              </div>

              <div className="ez-toggle-row" title="Tự động kiểm tra khớp thời lượng sau khi tạo giọng">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="material-symbols-rounded" style={{ fontSize: 16, color: 'var(--acc)', flexShrink: 0 }}>
                    straighten
                  </span>
                  <span className="ez-toggle-title">Rà khớp thời lượng</span>
                </div>
                <label className="ez-switch">
                  <input
                    type="checkbox"
                    checked={fitRecheck}
                    onChange={(e) => onChangeFitRecheck(e.target.checked)}
                  />
                  <span className="ez-switch-track">
                    <span className="ez-switch-thumb" />
                  </span>
                </label>
              </div>

              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="btn--secondary"
                  style={{ flex: 1, height: 30, fontSize: 11 }}
                  disabled={!hasSegments || isBusy}
                  onClick={onComputeTiming}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    schedule
                  </span>
                  Tính timing
                </button>
                <button
                  type="button"
                  className="btn--secondary"
                  style={{ flex: 1, height: 30, fontSize: 11 }}
                  disabled={!hasSegments || isBusy}
                  onClick={onVerifyFit}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                    fact_check
                  </span>
                  Kiểm tra fit
                </button>
              </div>

              {timingPlan && (
                <div
                  style={{
                    padding: '6px 9px',
                    borderRadius: 6,
                    fontSize: 11,
                    fontFamily: 'var(--mono)',
                    background: timingPlan.feasible
                      ? 'rgba(62, 207, 142, 0.1)'
                      : 'rgba(229, 72, 77, 0.12)',
                    border: `1px solid ${
                      timingPlan.feasible ? 'rgba(62, 207, 142, 0.3)' : 'rgba(229, 72, 77, 0.35)'
                    }`,
                    color: timingPlan.feasible ? 'var(--green)' : 'var(--danger)',
                  }}
                >
                  {timingPlan.feasible
                    ? `✓ Khả thi (${timingPlan.units?.length || 0} câu)`
                    : `⚠ Quá tải (${timingPlan.infeasibleUnitIds?.length || 0} câu)`}
                </div>
              )}
            </div>

            {/* Audio Background: Vocal Separation, BGM & Auto-Ducking */}
            <CollapsibleCard
              title="ÂM THANH NỀN & TÁCH GIỌNG"
              icon="music_note"
              open={openAudioBg}
              onToggle={() => setOpenAudioBg((v) => !v)}
            >
              <div>
                <label className="block text-[10px] text-[#7c7c78] font-medium mb-1">Chế độ tách giọng gốc</label>
                <select
                  className="studio-select"
                  value={vocalSepState.mode}
                  onChange={(e) => onChangeVocalSep?.({ mode: e.target.value as 'mdx_onnx' | 'ffmpeg_fast' })}
                >
                  <option value="mdx_onnx">AI MDX-Net (Giữ nhạc nền sạch)</option>
                  <option value="ffmpeg_fast">Nhanh (FFmpeg giảm giọng trung tâm)</option>
                </select>
              </div>

              {vocalSepState.mode === 'mdx_onnx' && vocalSepStatus && !vocalSepStatus.ready && (
                <button
                  type="button"
                  className="diar-link-btn"
                  onClick={onOpenSettings}
                >
                  Chưa tải model MDX-Net (~64 MB) — mở Cài đặt để tải
                </button>
              )}

              <button
                type="button"
                className="btn--secondary w-full"
                style={{ height: 32, fontSize: 11.5 }}
                disabled={!videoPath || (isBusy && !vocalSepBusy)}
                onClick={
                  vocalSepBusy
                    ? onCancelVocalSep
                    : vocalSepState.mode === 'mdx_onnx' && vocalSepStatus && !vocalSepStatus.ready
                      ? onOpenSettings
                      : onRunVocalSep
                }
              >
                <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
                  {vocalSepBusy ? 'stop' : 'spatial_audio_off'}
                </span>
                {vocalSepBusy
                  ? `Hủy tách (${Math.round(vocalSepPct)}%)`
                  : vocalSepState.instrumentalPath
                    ? 'Tách lại giọng gốc'
                    : 'Tách giọng giữ nhạc nền'}
              </button>

              {vocalSepBusy && (
                <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                  <div style={{ height: 4, background: 'var(--elev)', borderRadius: 4, overflow: 'hidden', marginBottom: 4 }}>
                    <div style={{ width: `${Math.min(100, Math.max(2, vocalSepPct))}%`, height: '100%', background: 'var(--accent)' }} />
                  </div>
                  <span>{vocalSepMessage || 'Đang xử lý âm thanh...'}</span>
                </div>
              )}

              {vocalSepState.instrumentalPath && (
                <div className="ez-toggle-row">
                  <span className="ez-toggle-title">Dùng nhạc nền đã tách</span>
                  <label className="ez-switch">
                    <input
                      type="checkbox"
                      checked={vocalSepState.enabled}
                      onChange={(e) => onChangeVocalSep?.({ enabled: e.target.checked })}
                    />
                    <span className="ez-switch-track">
                      <span className="ez-switch-thumb" />
                    </span>
                  </label>
                </div>
              )}

              <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-[#7c7c78] uppercase font-medium">Nhạc nền (BGM)</span>
                  {bgm.path && (
                    <button
                      type="button"
                      onClick={() => onChangeBgm?.({ path: null })}
                      style={{ background: 'transparent', border: 0, color: 'var(--danger)', fontSize: 10, cursor: 'pointer', padding: 0 }}
                    >
                      Xóa
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="btn--secondary w-full"
                  style={{ height: 30, fontSize: 11, justifyContent: 'flex-start', overflow: 'hidden' }}
                  onClick={onPickBgm}
                >
                  <span className="material-symbols-rounded" style={{ fontSize: 14, flexShrink: 0 }}>library_music</span>
                  <span className="truncate">{bgm.path ? baseName(bgm.path) : 'Chọn file nhạc nền (MP3/WAV)...'}</span>
                </button>
                {bgm.path && (
                  <>
                    <div className="prop-fx-row">
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', minWidth: 52 }}>Âm lượng</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        style={{ flex: 1 }}
                        value={Math.round((bgm.volume ?? 0.25) * 100)}
                        onChange={(e) => onChangeBgm?.({ volume: Number(e.target.value) / 100 })}
                      />
                      <span className="prop-fx-val">{Math.round((bgm.volume ?? 0.25) * 100)}%</span>
                    </div>
                    <div className="ez-toggle-row">
                      <span className="ez-toggle-title">Lặp lại (Loop)</span>
                      <label className="ez-switch">
                        <input
                          type="checkbox"
                          checked={bgm.loop}
                          onChange={(e) => onChangeBgm?.({ loop: e.target.checked })}
                        />
                        <span className="ez-switch-track">
                          <span className="ez-switch-thumb" />
                        </span>
                      </label>
                    </div>
                  </>
                )}
              </div>

              <div style={{ borderTop: '1px solid var(--border-2)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="ez-toggle-row">
                  <span className="ez-toggle-title">Auto-Ducking (hạ nền khi TTS nói)</span>
                  <label className="ez-switch">
                    <input
                      type="checkbox"
                      checked={autoDucking.enabled}
                      onChange={(e) => onChangeAutoDucking?.({ enabled: e.target.checked })}
                    />
                    <span className="ez-switch-track">
                      <span className="ez-switch-thumb" />
                    </span>
                  </label>
                </div>
                {autoDucking.enabled && (
                  <select
                    className="studio-select"
                    value={autoDucking.strength}
                    onChange={(e) => onChangeAutoDucking?.({ strength: e.target.value as 'light' | 'medium' | 'strong' })}
                  >
                    <option value="light">Nhẹ (hạ vừa phải)</option>
                    <option value="medium">Vừa (khuyên dùng)</option>
                    <option value="strong">Mạnh (nổi bật tối đa giọng TTS)</option>
                  </select>
                )}
              </div>
            </CollapsibleCard>

            {/* Generate All TTS Button (exact 48px gold button from reference) */}
            <BatchSplitButton
              batchActive={batchActive}
              batchCount={batchCount}
              actionLabel="Tạo giọng"
              currentVideoPath={videoPath}
              grad
              disabled={isBusy && busyOp !== 'tts'}
              style={{ width: '100%', flexShrink: 0 }}
              onRunAll={() => onBatchRunOp?.('tts')}
              onRunCurrent={onGenerateTtsAll}
            >
              <button
                id="tab-generate-all-tts-btn"
                type="button"
                className="btn--primary"
                style={{ width: '100%', height: 48, fontSize: 14, flexShrink: 0 }}
                disabled={!hasSegments || (isBusy && busyOp !== 'tts')}
                onClick={busyOp === 'tts' ? onCancelActive : onGenerateTtsAll}
              >
                <span className="material-symbols-rounded" style={{ fontSize: 20 }}>
                  {busyOp === 'tts' ? 'stop_circle' : 'graphic_eq'}
                </span>
                {busyOp === 'tts' ? 'Hủy tạo giọng' : 'Tạo giọng cho tất cả'}
              </button>
            </BatchSplitButton>
          </>
        )}
      </div>

      <span className="version-label">
        <span>PaselSub Studio</span>
        <span>v1.0</span>
      </span>
    </aside>
  );
};
