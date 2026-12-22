import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Modal, Select, message, notification } from 'antd';
import { api } from './api';
import {
  applySubtitleStyleToSegments,
  buildSampleConfig,
  classifyBatchError,
  createBatchItemSteps,
  emptyBatchSession,
  formatAsrEngineName,
  joinPath,
  normBatchKey,
} from './batchHelpers';
import { BatchQueueModal } from './components/BatchQueueModal';
import { ExportModal } from './components/ExportModal';
import { GenerateView } from './components/GenerateView';
import { GlossaryBibleModal, type GlossaryModalTab } from './components/GlossaryBibleModal';
import { LeftPanel } from './components/LeftPanel';
import { LogDrawer } from './components/LogDrawer';
import { PreviewCanvas } from './components/PreviewCanvas';
import { RightPanel } from './components/RightPanel';
import { SettingsModal } from './components/SettingsModal';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import { StartupScreen } from './components/StartupScreen';
import { TimelinePanel } from './components/TimelinePanel';
import { TopBar } from './components/TopBar';
import { VoicePickerModal } from './components/VoicePickerModal';
import { VoicesView } from './components/VoicesView';
import type {
  AppSettings,
  AspectRatioOption,
  AutoDuckingConfig,
  BatchExportOptions,
  BatchMode,
  BatchOp,
  BatchQueueItem,
  BatchQueueState,
  BatchSampleConfig,
  BatchSession,
  BatchVideoStatus,
  BgmConfig,
  BlurStyle,
  BuiltinPromptPreset,
  ColorPresetItem,
  DiarizationStatus,
  GlossaryEntry,
  LogEntry,
  LoreBible,
  MediaInfo,
  OverlayItem,
  Segment,
  SpeakerProfile,
  TaskProgressState,
  TimingPlan,
  VideoBackgroundConfig,
  VideoTransformConfig,
  ViewMode,
  VocalSeparationState,
  VocalSeparationStatus,
  VoiceItem,
  WhisperStatus,
  WsEvent,
} from './types';
import { useBackendWs } from './useBackendWs';
import { useOcrTool } from './useOcrTool';
import { baseName, DEFAULT_VIDEO_BACKGROUND, DEFAULT_VIDEO_TRANSFORM, dirName, exportSubtitlesText, uid } from './utils';

const SPEAKER_PALETTE = [
  '#5b9bd5',
  '#e07a9a',
  '#58b38f',
  '#e2b451',
  '#9e86d4',
  '#56b4c4',
  '#d98b5f',
  '#8eb86b',
];

function getEffectiveAnalysisMode(
  cfg: AppSettings,
  status: DiarizationStatus | null,
): 'off' | 'gender' | 'diarize' {
  const raw = cfg.voiceAnalysisMode || (cfg.diarizationEnabled ? 'diarize' : 'off');
  if (raw === 'diarize') {
    if (status && !status.ready) {
      return status.genderReady ? 'gender' : 'off';
    }
    return 'diarize';
  }
  if (raw === 'gender') {
    if (status && !status.genderReady) return 'off';
    return 'gender';
  }
  return 'off';
}

function resolveVoiceForSegment(
  seg: Segment,
  speakers: SpeakerProfile[],
  settings: AppSettings,
  fallbackVoiceId: string,
): string {
  if (seg.voiceId && seg.voiceId.trim()) return seg.voiceId.trim();
  const mode = settings.voiceAssignMode || 'single';
  const useSpeaker = mode === 'speaker' || speakers.length > 0 || Boolean(seg.gender);
  if (!useSpeaker) return fallbackVoiceId;
  if (seg.speakerId) {
    const spk = speakers.find((s) => s.id === seg.speakerId);
    if (spk) {
      if (spk.voiceId && spk.voiceId.trim()) return spk.voiceId.trim();
      if (spk.gender === 'nam' && settings.defaultMaleVoice) return settings.defaultMaleVoice;
      if (spk.gender === 'nữ' && settings.defaultFemaleVoice) return settings.defaultFemaleVoice;
    }
  }
  if (seg.gender === 'nam' && settings.defaultMaleVoice) return settings.defaultMaleVoice;
  if (seg.gender === 'nữ' && settings.defaultFemaleVoice) return settings.defaultFemaleVoice;
  return fallbackVoiceId;
}

export default function App() {
  const [activeView, setActiveView] = useState<ViewMode>('transcript');
  const fromSplash = useMemo(
    () => new URLSearchParams(window.location.search).get('splash') === '1',
    [],
  );
  const [backendReady, setBackendReady] = useState(false);
  const [bootState, setBootState] = useState<{
    visible: boolean;
    exiting: boolean;
    pct: number;
    label: string;
    hint?: string;
    error?: { title: string; detail?: string } | null;
  }>(() => ({
    visible: true,
    exiting: false,
    pct: fromSplash ? 90 : 12,
    label: fromSplash ? 'Đang nạp cấu hình & kho giọng...' : 'Đang kết nối máy chủ backend...',
    hint: '',
    error: null,
  }));
  const bootRunIdRef = useRef(0);
  const bootTimersRef = useRef<number[]>([]);
  const [settings, setSettings] = useState<AppSettings>({});
  const [voices, setVoices] = useState<VoiceItem[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [providerModelsMap, setProviderModelsMap] = useState<Record<string, Array<{ value: string; label: string }>>>({});
  const [fetchingModels, setFetchingModels] = useState(false);

  // Shared OCR state (toolbar sub-bar on PreviewCanvas + docked result tab on RightPanel)
  const ocr = useOcrTool();
  const ocrFullFrameRef = useRef<(() => void) | null>(null);

  // Project state
  const [videoPath, setVideoPath] = useState('');
  const [dataDir, setDataDir] = useState('');
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [speakers, setSpeakers] = useState<SpeakerProfile[]>([]);
  const [diarizationStatus, setDiarizationStatus] = useState<DiarizationStatus | null>(null);
  const [diarizationDownload, setDiarizationDownload] = useState<{
    active: boolean;
    pct: number;
    message: string;
  } | null>(null);
  const [vocalSepStatus, setVocalSepStatus] = useState<VocalSeparationStatus | null>(null);
  const [vocalSepDownload, setVocalSepDownload] = useState<{
    active: boolean;
    pct: number;
    message: string;
  } | null>(null);
  const [vocalSepState, setVocalSepState] = useState<VocalSeparationState>({
    enabled: false,
    mode: 'mdx_onnx',
    instrumentalPath: null,
    vocalsPath: null,
  });
  const [vocalSepProgress, setVocalSepProgress] = useState<{ pct: number; message: string } | null>(null);
  const vocalSepOpIdRef = useRef<string>('');
  const [whisperStatus, setWhisperStatus] = useState<WhisperStatus | null>(null);
  const [whisperDownload, setWhisperDownload] = useState<{
    active: boolean;
    pct: number;
    message: string;
  } | null>(null);
  const [bgm, setBgm] = useState<BgmConfig>({ path: null, volume: 0.25, loop: true });
  const [autoDucking, setAutoDucking] = useState<AutoDuckingConfig>({ enabled: false, strength: 'medium' });
  const [overlays, setOverlays] = useState<OverlayItem[]>([]);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<string[]>([]);
  const [selectedOverlayIds, setSelectedOverlayIds] = useState<string[]>([]);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(null);
  const [aspectRatio, setAspectRatio] = useState<AspectRatioOption>('original');
  const [colorPresets, setColorPresets] = useState<ColorPresetItem[]>([]);
  const [videoTransform, setVideoTransform] = useState<VideoTransformConfig>(DEFAULT_VIDEO_TRANSFORM);
  const [videoBackground, setVideoBackground] = useState<VideoBackgroundConfig>(DEFAULT_VIDEO_BACKGROUND);
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);
  const [loreBible, setLoreBible] = useState<LoreBible | null>(null);
  const [builtinPresets, setBuiltinPresets] = useState<BuiltinPromptPreset[]>([]);
  const [glossaryModalOpen, setGlossaryModalOpen] = useState(false);
  const [glossaryModalTab, setGlossaryModalTab] = useState<GlossaryModalTab>('glossary');
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [playToggleSeq, setPlayToggleSeq] = useState(0);

  // Dubbing state
  const [voiceId, setVoiceId] = useState('bv:vi_female_huong');
  const [ttsSpeed, setTtsSpeed] = useState(1.0);
  const [fitMode, setFitMode] = useState<'natural_flow' | 'speed_up_tts' | 'stretch_video'>('natural_flow');
  const [fitRecheck, setFitRecheck] = useState(true);
  const [globalVoiceRate, setGlobalVoiceRate] = useState(1.0);
  const [videoVolume, setVideoVolume] = useState(0.2);
  const [ttsVolume, setTtsVolume] = useState(2.5);
  const [muteTts, setMuteTts] = useState(false);
  const [timingPlan, setTimingPlan] = useState<TimingPlan | null>(null);

  // Busy & progress state
  const [busyOp, setBusyOp] = useState<string | null>(null);
  const [busySegId, setBusySegId] = useState<string | null>(null);
  const activeOpIdRef = useRef<string>('');
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [taskProgress, setTaskProgress] = useState<TaskProgressState | null>(null);
  const taskHideTimerRef = useRef<number | null>(null);
  const [exportProgress, setExportProgress] = useState<{
    pct: number;
    stage: string;
    fps: string;
    speed: string;
    encoder: string;
  } | null>(null);
  const [lastExportedPath, setLastExportedPath] = useState<string | null>(null);

  // Modals & drawers
  const [voicePickerOpen, setVoicePickerOpen] = useState(false);
  const [voicePickerTarget, setVoicePickerTarget] = useState<{
    kind: 'default' | 'male' | 'female' | 'speaker';
    speakerId?: string;
    initialGender?: 'all' | 'male' | 'female';
    title?: string;
  }>({ kind: 'default' });
  const sampleStopTimerRef = useRef<number | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [logDrawerOpen, setLogDrawerOpen] = useState(false);
  const [manualPathOpen, setManualPathOpen] = useState(false);
  const [manualPathInput, setManualPathInput] = useState('');
  const [confirmState, setConfirmState] = useState<{
    title: string;
    content: string;
    okText: string;
    onConfirm: () => void;
  } | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  // Batch Mode state
  const [batchSession, setBatchSession] = useState<BatchSession>(() => emptyBatchSession());
  const [batchStatuses, setBatchStatuses] = useState<Record<string, BatchVideoStatus>>({});
  const [batchSwitchingPath, setBatchSwitchingPath] = useState<string | null>(null);
  const [batchQueue, setBatchQueue] = useState<BatchQueueState | null>(null);
  const [batchQueueModalOpen, setBatchQueueModalOpen] = useState(false);
  const [batchExportMode, setBatchExportMode] = useState(false);
  const [batchRestoreOpen, setBatchRestoreOpen] = useState(false);
  const [batchSamplePickerOpen, setBatchSamplePickerOpen] = useState(false);
  const [batchSampleChoice, setBatchSampleChoice] = useState<string>('');
  const [batchAddManualOpen, setBatchAddManualOpen] = useState(false);
  const [batchAddManualInput, setBatchAddManualInput] = useState('');

  const batchSessionRef = useRef<BatchSession>(batchSession);
  batchSessionRef.current = batchSession;
  const batchQueueRef = useRef<BatchQueueState | null>(batchQueue);
  batchQueueRef.current = batchQueue;
  const batchCancelRef = useRef(false);
  const batchPauseResumeRef = useRef<(() => void) | null>(null);
  const batchActiveOpIdRef = useRef<string>('');
  const batchActiveOpTypeRef = useRef<BatchOp | null>(null);
  const batchActivePathRef = useRef<string>('');
  const batchSaveTimerRef = useRef<number | null>(null);
  const batchExtraRef = useRef<{
    exportOptions?: BatchExportOptions;
    subs?: { format: 'srt' | 'vtt'; lang: 'translation' | 'original'; folderPath: string };
    sampleConfig?: BatchSampleConfig | null;
  }>({});
  const videoPathRef = useRef(videoPath);
  videoPathRef.current = videoPath;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const voiceIdRef = useRef(voiceId);
  voiceIdRef.current = voiceId;
  const ttsSpeedRef = useRef(ttsSpeed);
  ttsSpeedRef.current = ttsSpeed;
  const fitModeRef = useRef(fitMode);
  fitModeRef.current = fitMode;
  const globalVoiceRateRef = useRef(globalVoiceRate);
  globalVoiceRateRef.current = globalVoiceRate;
  const videoVolumeRef = useRef(videoVolume);
  videoVolumeRef.current = videoVolume;
  const ttsVolumeRef = useRef(ttsVolume);
  ttsVolumeRef.current = ttsVolume;
  const aspectRatioRef = useRef(aspectRatio);
  aspectRatioRef.current = aspectRatio;

  const appendLog = useCallback((msg: string, level: LogEntry['level'] = 'info', opId?: string) => {
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    setLogs((prev) => [
      { id: uid('log'), ts, opId, message: msg, level },
      ...prev.slice(0, 299),
    ]);
  }, []);

  const clearTaskHideTimer = useCallback(() => {
    if (taskHideTimerRef.current !== null) {
      window.clearTimeout(taskHideTimerRef.current);
      taskHideTimerRef.current = null;
    }
  }, []);

  const scheduleDismissTaskProgress = useCallback(
    (delayMs = 4000) => {
      clearTaskHideTimer();
      taskHideTimerRef.current = window.setTimeout(() => {
        setTaskProgress(null);
        taskHideTimerRef.current = null;
      }, delayMs);
    },
    [clearTaskHideTimer],
  );

  useEffect(() => clearTaskHideTimer, [clearTaskHideTimer]);

  const handleWsEvent = useCallback(
    (evt: WsEvent) => {
      if (evt.type === 'log' && evt.message) {
        appendLog(evt.message, 'info', evt.opId);
        const cleanMsg = evt.message.replace(/^\[(?:Transcribe|Translate|Pipeline)\]\s*/i, '').trim();
        if (cleanMsg) {
          const chunkMatch = cleanMsg.match(/Translating chunk\s+(\d+\/\d+)(?:\s*\((\d+)\s*segments?\))?/i);
          // Also forward log detail & chunk progress into active batch queue item
          if (
            batchQueueRef.current &&
            batchQueueRef.current.status === 'running' &&
            batchActivePathRef.current &&
            (!evt.opId || !batchActiveOpIdRef.current || evt.opId === batchActiveOpIdRef.current)
          ) {
            const targetPath = batchActivePathRef.current;
            setBatchQueue((prev) => {
              if (!prev || prev.status !== 'running') return prev;
              return {
                ...prev,
                items: prev.items.map((it) => {
                  if (it.path !== targetPath || it.status !== 'running') return it;
                  if (chunkMatch && it.steps) {
                    const stepBadge = chunkMatch[2] ? `${chunkMatch[1]} · ${chunkMatch[2]} câu` : chunkMatch[1];
                    return {
                      ...it,
                      detail: cleanMsg,
                      label: `Dịch ${chunkMatch[1]}`,
                      steps: it.steps.map((s) =>
                        s.id === 'translate' ? { ...s, status: 'active', detail: stepBadge } : s,
                      ),
                    };
                  }
                  return { ...it, detail: cleanMsg };
                }),
              };
            });
          }
          setTaskProgress((prev) => {
            if (!prev || prev.status !== 'running') return prev;
            if (evt.opId && activeOpIdRef.current && evt.opId !== activeOpIdRef.current) return prev;
            if (chunkMatch) {
              const stepBadge = chunkMatch[2] ? `${chunkMatch[1]} · ${chunkMatch[2]} câu` : chunkMatch[1];
              return {
                ...prev,
                detail: cleanMsg,
                steps: prev.steps.map((s) =>
                  s.id === 'translate'
                    ? { ...s, status: 'active', detail: stepBadge }
                    : s,
                ),
              };
            }
            return { ...prev, detail: cleanMsg };
          });
        }
      } else if (evt.type === 'error' && evt.message) {
        appendLog(evt.message, 'error', evt.opId);
      } else if (evt.type === 'export_finished') {
        appendLog(`Xuất video xong: ${evt.outputFilePath || ''}`, 'success', evt.opId);
        if (evt.outputFilePath) setLastExportedPath(evt.outputFilePath);
      } else if (evt.type === 'progress' || evt.type === 'export_progress') {
        const pct = Number(evt.pct ?? evt.percent ?? 0);
        if (evt.op === 'diarization-download') {
          const st = String(evt.stage || '');
          if (st === 'done') {
            setDiarizationDownload(null);
            api.getDiarizationStatus().then(setDiarizationStatus).catch(() => {});
          } else {
            setDiarizationDownload({
              active: true,
              pct: Number.isFinite(pct) ? pct : 0,
              message: String(evt.message || 'Đang tải model...'),
            });
          }
          return;
        }
        if (evt.op === 'vocal_sep_download') {
          const st = String(evt.stage || '');
          const pct = Number(evt.pct ?? evt.percent ?? 0);
          if (st === 'done') {
            setVocalSepDownload(null);
            api.getVocalSepStatus().then(setVocalSepStatus).catch(() => {});
          } else {
            setVocalSepDownload({
              active: true,
              pct: Number.isFinite(pct) ? pct : 0,
              message: String(evt.message || 'Đang tải model tách giọng...'),
            });
          }
          return;
        }
        if (evt.op === 'vocal_sep') {
          const st = String(evt.stage || '');
          const pct = Number(evt.pct ?? evt.percent ?? 0);
          if (st === 'done') {
            setVocalSepProgress(null);
          } else {
            setVocalSepProgress({
              pct: Number.isFinite(pct) ? pct : 0,
              message: String(evt.message || 'Đang tách giọng gốc...'),
            });
          }
          return;
        }
        if (evt.op === 'whisper_download') {
          const st = String(evt.stage || '');
          const pct = Number(evt.pct ?? evt.percent ?? 0);
          if (st === 'done') {
            setWhisperDownload(null);
            api.getWhisperStatus().then(setWhisperStatus).catch(() => {});
          } else {
            setWhisperDownload({
              active: true,
              pct: Number.isFinite(pct) ? pct : 0,
              message: String(evt.message || 'Đang tải Whisper Turbo...'),
            });
          }
          return;
        }
        if (evt.op === 'diarize') {
          const stage = String(evt.stage || '');
          setTaskProgress((prev) => {
            if (!prev) return prev;
            if (prev.op === 'diarize') {
              return {
                ...prev,
                pct: Math.max(prev.pct, Number.isFinite(pct) ? pct : prev.pct),
                detail: String(evt.message || prev.detail || ''),
                steps: prev.steps.map((s) =>
                  s.id === stage
                    ? { ...s, status: 'active' }
                    : s.id === 'extract_audio' && stage !== 'extract_audio'
                      ? { ...s, status: 'done' }
                      : s.id === 'diarize' && (stage === 'align' || stage === 'gender_classify' || stage === 'done')
                        ? { ...s, status: 'done' }
                        : s.id === 'align' && (stage === 'gender_classify' || stage === 'done')
                          ? { ...s, status: 'done' }
                          : s,
                ),
              };
            }
            if (prev.op === 'transcribe' && stage !== 'done') {
              return {
                ...prev,
                pct: Math.max(prev.pct, 92),
                detail: String(evt.message || 'Đang tách nhân vật & Nam/Nữ...'),
              };
            }
            if (prev.op === 'pipeline' && stage !== 'done') {
              return {
                ...prev,
                detail: String(evt.message || 'Đang tách nhân vật & Nam/Nữ...'),
              };
            }
            return prev;
          });
          return;
        }
        // Forward real-time step-by-step progress to active batch queue item if matching
        if (batchQueueRef.current && batchQueueRef.current.status === 'running' && batchActivePathRef.current) {
          const matchesOp =
            !evt.opId ||
            !batchActiveOpIdRef.current ||
            evt.opId === batchActiveOpIdRef.current;
          if (matchesOp) {
            const targetPath = batchActivePathRef.current;
            const stage = String(evt.stage || '');
            const done = typeof evt.done === 'number' ? evt.done : undefined;
            const total = typeof evt.total === 'number' ? evt.total : undefined;
            const engineName = formatAsrEngineName(evt.engine ? String(evt.engine) : '');

            const advanceSteps = (
              steps: BatchQueueItem['steps'],
              stepId: string,
              opts: { stepDetail?: string; markDone?: boolean } = {},
            ) => {
              if (!steps || steps.length === 0) return steps;
              const idx = steps.findIndex((s) => s.id === stepId);
              if (idx < 0) return steps;
              return steps.map((s, i) => {
                if (i < idx) return { ...s, status: 'done' as const };
                if (i === idx) {
                  return {
                    ...s,
                    status: (opts.markDone ? 'done' : 'active') as 'done' | 'active',
                    detail: opts.stepDetail ?? s.detail,
                  };
                }
                return { ...s, status: 'pending' as const };
              });
            };

            setBatchQueue((prev) => {
              if (!prev || prev.status !== 'running') return prev;
              const op = prev.op;
              return {
                ...prev,
                items: prev.items.map((it) => {
                  if (it.path !== targetPath || it.status !== 'running') return it;
                  let nextPct = it.pct;
                  let nextKnown = it.pctKnown;
                  let nextLabel = it.label;
                  let nextDetail = it.detail;
                  let nextSteps = it.steps;

                  if (evt.op === 'transcribe') {
                    if (stage === 'denoise') {
                      nextPct = op === 'process' ? Math.max(it.pct, 10) : Math.max(it.pct, 22);
                      nextKnown = true;
                      nextLabel = 'Tách âm…';
                      nextDetail = 'Đang tách âm & lọc nhiễu audio...';
                      nextSteps = advanceSteps(it.steps, 'denoise');
                    } else if (stage === 'asr') {
                      const chunkText = done !== undefined && total ? `${done}/${total}` : '';
                      const stepDetail = [engineName, chunkText].filter(Boolean).join(' · ') || undefined;
                      const calcPct =
                        op === 'process'
                          ? done !== undefined && total && total > 0
                            ? Math.round(15 + (done / total) * 18)
                            : 20
                          : done !== undefined && total && total > 0
                            ? Math.round(35 + (done / total) * 55)
                            : Math.max(it.pct, 48);
                      nextPct = Math.min(op === 'process' ? 34 : 92, calcPct);
                      nextKnown = true;
                      nextLabel = stepDetail || 'Nhận dạng…';
                      nextDetail = stepDetail
                        ? `Đang nhận dạng qua ${stepDetail}...`
                        : 'Đang nhận dạng giọng nói...';
                      nextSteps = advanceSteps(it.steps, 'asr', { stepDetail });
                    } else if (stage === 'done') {
                      const segCount = typeof evt.segments === 'number' ? evt.segments : undefined;
                      nextPct = op === 'process' ? 34 : 96;
                      nextKnown = true;
                      nextLabel = segCount !== undefined ? `${segCount} câu` : 'Hoàn tất';
                      nextDetail = segCount !== undefined ? `Đã tách ${segCount} câu phụ đề` : nextDetail;
                      nextSteps = advanceSteps(it.steps, op === 'process' ? 'asr' : 'done', {
                        markDone: op === 'process',
                        stepDetail: segCount !== undefined ? `${segCount} câu` : undefined,
                      });
                    }
                  } else if (evt.op === 'translate') {
                    if (stage === 'condense') {
                      const dText = done !== undefined && total ? `${done}/${total}` : '';
                      nextPct = Math.max(it.pct, 94);
                      nextKnown = true;
                      nextLabel = dText ? `Rút gọn ${dText}` : 'Rút gọn…';
                      nextDetail = dText ? `Đang rút gọn câu (${dText})...` : 'Đang rút gọn câu...';
                      nextSteps = advanceSteps(it.steps, 'done', { stepDetail: dText || undefined });
                    } else if (done !== undefined && total && total > 0) {
                      const dText = `${done}/${total}`;
                      nextPct =
                        op === 'process'
                          ? Math.round(35 + (done / total) * 18)
                          : Math.min(94, Math.max(it.pct, Math.round(18 + (done / total) * 74)));
                      nextKnown = true;
                      nextLabel = `Dịch ${dText}`;
                      nextDetail =
                        it.detail && /Translating chunk/i.test(it.detail)
                          ? it.detail
                          : `Đang dịch (${dText})...`;
                      nextSteps = advanceSteps(it.steps, 'translate', { stepDetail: dText });
                    } else {
                      nextSteps = advanceSteps(it.steps, 'translate');
                      nextLabel = 'Đang dịch…';
                    }
                  } else if (evt.op === 'tts-batch' || evt.op === 'tts') {
                    const dText = done !== undefined && total ? `${done}/${total}` : undefined;
                    const subPct =
                      op === 'process'
                        ? done !== undefined && total && total > 0
                          ? Math.round(55 + (done / total) * 20)
                          : Number.isFinite(pct) && pct > 0
                            ? Math.round(55 + (pct / 100) * 20)
                            : 58
                        : done !== undefined && total && total > 0
                          ? Math.round(10 + (done / total) * 85)
                          : Number.isFinite(pct) && pct > 0
                            ? Math.round(pct)
                            : it.pct;
                    nextPct = Math.min(96, Math.max(it.pct, subPct));
                    nextKnown = true;
                    nextLabel = dText ? `TTS ${dText}` : 'Tạo giọng…';
                    nextDetail = evt.message
                      ? String(evt.message)
                      : dText
                        ? `Đang tạo giọng TTS (${dText})...`
                        : 'Đang tạo giọng đọc TTS...';
                    nextSteps = advanceSteps(it.steps, 'tts', { stepDetail: dText });
                  } else if (evt.op === 'export') {
                    const safePct = Number.isFinite(pct) && pct > 0 ? Math.min(99, Math.round(pct)) : it.pct;
                    nextPct = safePct;
                    nextKnown = Number.isFinite(pct) && pct > 0;
                    const meta = [evt.fps ? `${evt.fps} fps` : '', evt.speed ? `${evt.speed}x` : '']
                      .filter(Boolean)
                      .join(' · ');
                    nextLabel = nextKnown ? `${safePct}%` : 'Render…';
                    nextDetail = evt.message
                      ? String(evt.message)
                      : meta
                        ? `Đang xuất video (${meta})`
                        : stage
                          ? `Đang xuất video (${stage})...`
                          : 'Đang xuất video...';
                    nextSteps = advanceSteps(it.steps, 'export', {
                      stepDetail: nextKnown ? `${safePct}%` : undefined,
                    });
                  } else if (evt.op === 'pipeline') {
                    const stageMap: Record<string, string> = {
                      init: 'denoise',
                      denoise: 'denoise',
                      transcribe: 'asr',
                      asr: 'asr',
                      translate: 'translate',
                      tts: 'tts',
                    };
                    if (stage === 'done') {
                      nextPct = 100;
                      nextKnown = true;
                      nextLabel = 'Hoàn tất';
                      nextDetail = evt.message ? String(evt.message) : 'Hoàn tất xử lý video';
                      nextSteps = it.steps?.map((s) => ({ ...s, status: 'done' as const }));
                    } else if (stageMap[stage]) {
                      if (Number.isFinite(pct) && pct > 0) {
                        nextPct = Math.min(99, Math.max(it.pct, pct));
                        nextKnown = true;
                      }
                      nextDetail = evt.message ? String(evt.message) : nextDetail;
                      nextSteps = advanceSteps(it.steps, stageMap[stage]);
                    }
                  } else if (Number.isFinite(pct) && pct > 0) {
                    nextPct = Math.min(99, Math.max(it.pct, pct));
                    nextKnown = true;
                    if (evt.message) nextDetail = String(evt.message);
                  }

                  return {
                    ...it,
                    pct: nextPct,
                    pctKnown: nextKnown,
                    label: nextLabel,
                    detail: nextDetail,
                    steps: nextSteps,
                  };
                }),
              };
            });
          }
        }
        if (evt.op === 'export') {
          setExportProgress({
            pct: Number.isFinite(pct) ? pct : 0,
            stage: String(evt.stage || ''),
            fps: String(evt.fps || ''),
            speed: String(evt.speed || ''),
            encoder: String(evt.encoder || ''),
          });
        }
        if (Number.isFinite(pct) && pct >= 0) {
          setProgressPct(pct);
        }
        if (evt.message) {
          setProgressLabel(String(evt.message));
        } else if (evt.stage) {
          setProgressLabel(String(evt.stage));
        }

        // Real-time step-by-step updates for STT / AI Translation / Pipeline HUD
        const updatePipelineStep = (
          prev: TaskProgressState,
          stepId: string,
          opts: { detail?: string; stepDetail?: string; nextPct?: number; markDone?: boolean },
        ): TaskProgressState => {
          const idx = prev.steps.findIndex((s) => s.id === stepId);
          if (idx < 0) return prev;
          return {
            ...prev,
            pct:
              opts.nextPct !== undefined
                ? Math.min(99, Math.max(prev.pct, opts.nextPct))
                : prev.pct,
            detail: opts.detail ?? prev.detail,
            steps: prev.steps.map((s, i) => {
              if (i < idx) return { ...s, status: 'done' };
              if (i === idx) {
                return {
                  ...s,
                  status: opts.markDone ? 'done' : 'active',
                  detail: opts.stepDetail ?? s.detail,
                };
              }
              return { ...s, status: 'pending' };
            }),
          };
        };

        if (evt.op === 'transcribe') {
          const stage = String(evt.stage || '');
          const engineRaw = String(evt.engine || '').toLowerCase();
          const engineName =
            engineRaw === 'bcut'
              ? 'BCut'
              : engineRaw === 'capcut_intl'
                ? 'CapCut QT'
                : engineRaw === 'capcut'
                  ? 'CapCut'
                  : engineRaw === 'groq'
                    ? 'Groq'
                    : engineRaw
                      ? engineRaw.toUpperCase()
                      : '';
          const done = typeof evt.done === 'number' ? evt.done : undefined;
          const total = typeof evt.total === 'number' ? evt.total : undefined;
          setTaskProgress((prev) => {
            if (!prev) return prev;
            if (prev.op === 'pipeline') {
              if (stage === 'denoise') {
                return updatePipelineStep(prev, 'denoise', {
                  nextPct: 10,
                  detail: 'Đang tách âm & lọc nhiễu audio...',
                });
              }
              if (stage === 'asr') {
                const chunkText = done !== undefined && total ? `${done}/${total}` : '';
                const stepDetail = [engineName, chunkText].filter(Boolean).join(' · ') || undefined;
                const subPct =
                  done !== undefined && total && total > 0
                    ? Math.round(15 + (done / total) * 18)
                    : 20;
                return updatePipelineStep(prev, 'asr', {
                  nextPct: subPct,
                  stepDetail,
                  detail: stepDetail
                    ? `Đang nhận dạng qua ${stepDetail}...`
                    : 'Đang nhận dạng giọng nói...',
                });
              }
              if (stage === 'done') {
                const segCount = typeof evt.segments === 'number' ? evt.segments : undefined;
                return updatePipelineStep(prev, 'asr', {
                  nextPct: 34,
                  markDone: true,
                  stepDetail: segCount !== undefined ? `${segCount} câu` : undefined,
                  detail: segCount !== undefined ? `Đã tách ${segCount} câu phụ đề` : prev.detail,
                });
              }
              return prev;
            }
            if (prev.op !== 'transcribe') return prev;
            if (stage === 'denoise') {
              return {
                ...prev,
                pct: Math.max(prev.pct, 22),
                detail: 'Đang tách âm & lọc nhiễu audio...',
                steps: prev.steps.map((s) =>
                  s.id === 'denoise'
                    ? { ...s, status: 'active' }
                    : s.id === 'asr' || s.id === 'done'
                      ? { ...s, status: 'pending' }
                      : s,
                ),
              };
            }
            if (stage === 'asr') {
              const chunkText = done !== undefined && total ? `${done}/${total}` : '';
              const detailText = [engineName, chunkText].filter(Boolean).join(' · ');
              const nextPct =
                done !== undefined && total && total > 0
                  ? Math.round(35 + (done / total) * 55)
                  : Math.max(prev.pct, 48);
              return {
                ...prev,
                pct: Math.min(92, nextPct),
                detail: detailText
                  ? `Đang nhận dạng qua ${detailText}...`
                  : 'Đang nhận dạng giọng nói...',
                steps: prev.steps.map((s) =>
                  s.id === 'denoise'
                    ? { ...s, status: 'done' }
                    : s.id === 'asr'
                      ? { ...s, status: 'active', detail: detailText || s.detail }
                      : s,
                ),
              };
            }
            if (stage === 'done') {
              const segCount = typeof evt.segments === 'number' ? evt.segments : undefined;
              return {
                ...prev,
                pct: 96,
                detail: segCount !== undefined ? `Đã tách ${segCount} câu phụ đề` : prev.detail,
                steps: prev.steps.map((s) =>
                  s.id === 'denoise' || s.id === 'asr'
                    ? { ...s, status: 'done' }
                    : s.id === 'done'
                      ? {
                          ...s,
                          status: 'active',
                          detail: segCount !== undefined ? `${segCount} câu` : s.detail,
                        }
                      : s,
                ),
              };
            }
            return prev;
          });
        } else if (evt.op === 'translate') {
          const stage = String(evt.stage || '');
          const done = typeof evt.done === 'number' ? evt.done : undefined;
          const total = typeof evt.total === 'number' ? evt.total : undefined;
          setTaskProgress((prev) => {
            if (!prev) return prev;
            if (prev.op === 'pipeline') {
              const keepChunkDetail = prev.detail && /Translating chunk/i.test(prev.detail) ? prev.detail : undefined;
              if (done !== undefined && total && total > 0) {
                const stepDetail = `${done}/${total}`;
                const subPct = Math.round(35 + (done / total) * 18);
                return updatePipelineStep(prev, 'translate', {
                  nextPct: subPct,
                  stepDetail,
                  detail: keepChunkDetail || `Translating chunk ${stepDetail}...`,
                });
              }
              return updatePipelineStep(prev, 'translate', {
                nextPct: 35,
                detail: keepChunkDetail || (evt.message ? String(evt.message) : 'Translating...'),
              });
            }
            if (prev.op !== 'translate') return prev;
            if (stage === 'condense') {
              const detailText = done !== undefined && total ? `${done}/${total}` : '';
              return {
                ...prev,
                pct: Math.max(prev.pct, 94),
                detail: detailText ? `Đang rút gọn câu (${detailText})...` : 'Đang rút gọn câu...',
                steps: prev.steps.map((s) =>
                  s.id === 'prepare' || s.id === 'translate'
                    ? { ...s, status: 'done' }
                    : s.id === 'done'
                      ? { ...s, status: 'active', detail: detailText || s.detail }
                      : s,
                ),
              };
            }
            if (done !== undefined && total && total > 0) {
              const nextPct = Math.round(18 + (done / total) * 74);
              const detailText = `${done}/${total}`;
              const keepChunkDetail = prev.detail && /Translating chunk/i.test(prev.detail) ? prev.detail : undefined;
              return {
                ...prev,
                pct: Math.min(94, Math.max(prev.pct, nextPct)),
                detail: keepChunkDetail || `Translating chunk ${detailText}...`,
                steps: prev.steps.map((s) =>
                  s.id === 'prepare'
                    ? { ...s, status: 'done' }
                    : s.id === 'translate'
                      ? { ...s, status: 'active', detail: detailText }
                      : s,
                ),
              };
            }
            return prev;
          });
        } else if (evt.op === 'tts-batch' || evt.op === 'tts') {
          const done = typeof evt.done === 'number' ? evt.done : undefined;
          const total = typeof evt.total === 'number' ? evt.total : undefined;
          setTaskProgress((prev) => {
            if (!prev) return prev;
            if (prev.op === 'pipeline') {
              const stepDetail = done !== undefined && total ? `${done}/${total}` : undefined;
              const subPct =
                done !== undefined && total && total > 0
                  ? Math.round(55 + (done / total) * 20)
                  : Number.isFinite(pct) && pct > 0
                    ? Math.round(55 + (pct / 100) * 20)
                    : 58;
              return updatePipelineStep(prev, 'tts', {
                nextPct: subPct,
                stepDetail,
                detail: evt.message
                  ? String(evt.message)
                  : stepDetail
                    ? `Đang tạo giọng TTS (${stepDetail})...`
                    : 'Đang tạo giọng đọc TTS...',
              });
            }
            if (prev.op !== 'tts') return prev;
            const stepDetail = done !== undefined && total ? `${done}/${total}` : undefined;
            const nextPct =
              done !== undefined && total && total > 0
                ? Math.round(12 + (done / total) * 82)
                : Number.isFinite(pct) && pct > 0
                  ? Math.round(12 + (pct / 100) * 82)
                  : prev.pct;
            return {
              ...prev,
              pct: Math.min(96, Math.max(prev.pct, nextPct)),
              detail: evt.message
                ? String(evt.message)
                : stepDetail
                  ? `Đang tạo giọng TTS (${stepDetail})...`
                  : prev.detail,
              steps: prev.steps.map((s) =>
                s.id === 'prepare'
                  ? { ...s, status: 'done' }
                  : s.id === 'tts'
                    ? { ...s, status: 'active', detail: stepDetail || s.detail }
                    : s,
              ),
            };
          });
        } else if (evt.op === 'export') {
          setTaskProgress((prev) => {
            if (!prev || prev.op !== 'pipeline') return prev;
            const subPct =
              Number.isFinite(pct) && pct > 0 ? Math.round(85 + (pct / 100) * 14) : 85;
            return updatePipelineStep(prev, 'export', {
              nextPct: subPct,
              stepDetail: Number.isFinite(pct) && pct > 0 ? `${Math.round(pct)}%` : undefined,
              detail: evt.message
                ? String(evt.message)
                : evt.stage
                  ? `Đang xuất video (${String(evt.stage)})...`
                  : 'Đang xuất video...',
            });
          });
        } else if (evt.op === 'pipeline') {
          const stage = String(evt.stage || '');
          const stageToStep: Record<string, string> = {
            init: 'denoise',
            denoise: 'denoise',
            transcribe: 'asr',
            asr: 'asr',
            translate: 'translate',
            tts: 'tts',
            timing_plan: 'export',
            export: 'export',
          };
          setTaskProgress((prev) => {
            if (!prev || prev.op !== 'pipeline') return prev;
            if (stage === 'done') {
              return {
                ...prev,
                status: 'done',
                pct: 100,
                detail: evt.message ? String(evt.message) : 'Quy trình lồng tiếng hoàn tất!',
                steps: prev.steps.map((s) => ({ ...s, status: 'done' })),
              };
            }
            if (stage === 'error') {
              return {
                ...prev,
                status: 'error',
                detail: evt.message ? String(evt.message) : 'Pipeline gặp lỗi',
                steps: prev.steps.map((s) => (s.status === 'active' ? { ...s, status: 'error' } : s)),
              };
            }
            const targetStep = stageToStep[stage];
            if (!targetStep) return prev;
            return updatePipelineStep(prev, targetStep, {
              nextPct: Number.isFinite(pct) && pct > 0 ? pct : undefined,
              detail: evt.message ? String(evt.message) : prev.detail,
            });
          });
        }
        // Apply streaming TTS batch results
        if (evt.op === 'tts-batch' && Array.isArray(evt.results)) {
          const map = new Map<string, Record<string, unknown>>();
          evt.results.forEach((r) => {
            if (r && r.id != null && r.success) {
              map.set(String(r.id), r);
            }
          });
          if (map.size > 0) {
            setSegments((prev) =>
              prev.map((s) => {
                const hit = map.get(String(s.id));
                if (!hit) return s;
                return {
                  ...s,
                  audioPath: String(hit.outputPath || s.audioPath || ''),
                  audioDuration: Number(hit.durationSeconds || s.audioDuration || 0),
                };
              }),
            );
          }
        }
      }
    },
    [appendLog],
  );

  const wsConnected = useBackendWs(handleWsEvent);

  const loadVoices = useCallback(async () => {
    try {
      const [vs, favs] = await Promise.all([api.getVoices(), api.getVoiceFavorites().catch(() => ({ favorites: [] }))]);
      setVoices(vs || []);
      setFavorites(favs.favorites || []);
    } catch {
      // backend might not be running yet
    }
  }, []);

  const clearBootTimers = useCallback(() => {
    for (const id of bootTimersRef.current) {
      window.clearTimeout(id);
    }
    bootTimersRef.current = [];
  }, []);

  const runBootstrap = useCallback(async () => {
    clearBootTimers();
    const runId = ++bootRunIdRef.current;
    const isStale = () => bootRunIdRef.current !== runId;

    const withTimeout = <T,>(promise: Promise<T>, ms = 6000): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const tid = window.setTimeout(() => reject(new Error('timeout')), ms);
        promise.then(
          (val) => {
            window.clearTimeout(tid);
            resolve(val);
          },
          (err) => {
            window.clearTimeout(tid);
            reject(err);
          },
        );
      });

    const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

    const updateBoot = (pct: number, label: string, hint = '') => {
      if (isStale()) return;
      setBootState((prev) => ({
        ...prev,
        visible: true,
        exiting: false,
        pct: Math.max(prev.pct, pct),
        label,
        hint,
        error: null,
      }));
    };

    setBootState({
      visible: true,
      exiting: false,
      pct: fromSplash ? 90 : 12,
      label: fromSplash ? 'Đang nạp cấu hình & kho giọng...' : 'Đang kết nối máy chủ backend...',
      hint: '',
      error: null,
    });

    // Clean ?splash=1 so manual refresh runs the full health check cleanly.
    if (window.location.search.includes('splash=1')) {
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.hash}`);
    }

    // Wait for FastAPI /health before issuing workspace requests.
    let healthy = false;
    const deadline = Date.now() + 30000;
    let attempt = 0;
    let lastErr = '';
    while (Date.now() < deadline) {
      if (isStale()) return;
      try {
        await withTimeout(api.health(), 2500);
        healthy = true;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        attempt += 1;
        if (!fromSplash) {
          const pct = Math.min(52, 14 + attempt * 2.5);
          updateBoot(
            pct,
            attempt <= 2 ? 'Đang kết nối máy chủ backend...' : 'Đang chờ máy chủ backend khởi động...',
          );
        }
        await sleep(attempt <= 3 ? 250 : 450);
      }
    }

    if (isStale()) return;
    if (!healthy) {
      setBootState((prev) => ({
        ...prev,
        visible: true,
        exiting: false,
        error: {
          title: 'Không thể kết nối máy chủ backend',
          detail: lastErr || 'Máy chủ chưa phản hồi tại /health sau 30 giây.',
        },
      }));
      return;
    }

    setBackendReady(true);

    const startPct = fromSplash ? 92 : 58;
    const stepSize = fromSplash ? 2.5 : 13;
    let completed = 0;
    const advance = (nextLabel: string) => {
      completed += 1;
      updateBoot(Math.min(99, startPct + completed * stepSize), nextLabel);
    };

    updateBoot(startPct, 'Đang nạp cài đặt ứng dụng...');

    const settingsTask = withTimeout(api.getSettings(), 6000)
      .then((s) => {
        if (isStale()) return;
        setSettings(s || {});
        if (s.defaultTtsVoice) setVoiceId(s.defaultTtsVoice);
        if (typeof s.defaultTtsSpeed === 'number') setTtsSpeed(s.defaultTtsSpeed);
        if (s.ttsFitMode) setFitMode(s.ttsFitMode);
        if (typeof s.videoVolume === 'number') setVideoVolume(s.videoVolume);
        if (typeof s.ttsVolume === 'number') setTtsVolume(s.ttsVolume);
        const initialMap: Record<string, Array<{ value: string; label: string }>> =
          s.providerModelsMap && typeof s.providerModelsMap === 'object' ? { ...s.providerModelsMap } : {};
        if (Array.isArray(s.customModelsList) && s.customModelsList.length > 0 && !initialMap.custom) {
          initialMap.custom = s.customModelsList;
        }
        setProviderModelsMap(initialMap);
      })
      .catch(() => {})
      .finally(() => advance('Đang nạp kho giọng đọc...'));

    const voicesTask = withTimeout(loadVoices(), 6000)
      .catch(() => {})
      .finally(() => advance('Đang khôi phục phiên làm việc...'));

    const batchTask = withTimeout(api.getBatchSession(), 6000)
      .then((res) => {
        if (isStale()) return;
        if (res.corrupt) {
          message.warning('File phiên batch bị hỏng — đã tạo phiên mới.');
        }
        if (res.session) {
          // Always start with batch off after reload, keeping saved list ready to restore (matching reference)
          setBatchSession({ ...res.session, active: false });
        }
        if (res.exists) {
          setBatchStatuses(res.exists);
        }
      })
      .catch(() => {})
      .finally(() => advance('Đang hoàn tất khởi tạo...'));

    await Promise.allSettled([settingsTask, voicesTask, batchTask]);
    if (isStale()) return;

    setBootState((prev) => ({
      ...prev,
      visible: true,
      exiting: false,
      pct: 100,
      label: 'Sẵn sàng!',
      hint: '',
      error: null,
    }));

    const t1 = window.setTimeout(() => {
      if (isStale()) return;
      setBootState((prev) => ({ ...prev, exiting: true }));
      const t2 = window.setTimeout(() => {
        if (isStale()) return;
        setBootState((prev) => ({ ...prev, visible: false, exiting: false }));
      }, 300);
      bootTimersRef.current.push(t2);
    }, 120);
    bootTimersRef.current.push(t1);
  }, [clearBootTimers, fromSplash, loadVoices]);

  useEffect(() => {
    runBootstrap();
    return () => {
      bootRunIdRef.current += 1;
      clearBootTimers();
    };
  }, [runBootstrap, clearBootTimers]);

  const persistBatchSession = useCallback((next: BatchSession, immediate = false) => {
    setBatchSession(next);
    batchSessionRef.current = next;
    if (batchSaveTimerRef.current !== null) {
      window.clearTimeout(batchSaveTimerRef.current);
      batchSaveTimerRef.current = null;
    }
    const doSave = () => {
      api.saveBatchSession(next).catch(() => {});
    };
    if (immediate) doSave();
    else batchSaveTimerRef.current = window.setTimeout(doSave, 300);
  }, []);

  const refreshBatchStatuses = useCallback(async (paths: string[], probe = true) => {
    if (!paths.length) return;
    try {
      const res = await api.getBatchVideoStatus(paths, probe);
      if (res.statuses) {
        setBatchStatuses((prev) => ({ ...prev, ...res.statuses }));
      }
    } catch {
      // ignore offline
    }
  }, []);

  const isBatchQueueActive = useMemo(
    () =>
      Boolean(
        batchQueue &&
          (batchQueue.status === 'running' ||
            batchQueue.status === 'paused' ||
            batchQueue.status === 'stopping'),
      ),
    [batchQueue],
  );

  const activeBatchIndex = useMemo(() => {
    if (!batchSession.active || !videoPath) return -1;
    const key = normBatchKey(videoPath);
    return batchSession.videos.findIndex((v) => normBatchKey(v.path) === key);
  }, [batchSession.active, batchSession.videos, videoPath]);

  const batchActiveItemStatus = useMemo(() => {
    if (!batchSession.active || !batchQueue || !videoPath) return null;
    if (batchQueue.status === 'finished') return null;
    const key = normBatchKey(videoPath);
    return batchQueue.items.find((it) => normBatchKey(it.path) === key) || null;
  }, [batchSession.active, batchQueue, videoPath]);

  // Capture live sample config when editing the sample video in sample mode
  const captureCurrentSampleConfig = useCallback((): BatchSampleConfig => {
    return buildSampleConfig({
      voiceId: voiceIdRef.current,
      ttsSpeed: ttsSpeedRef.current,
      fitMode: fitModeRef.current,
      globalVoiceRate: globalVoiceRateRef.current,
      videoVolume: videoVolumeRef.current,
      ttsVolume: ttsVolumeRef.current,
      aspectRatio: aspectRatioRef.current,
      segments: segmentsRef.current,
      exportOptions: batchSessionRef.current.sampleConfig?.exportOptions ?? null,
    });
  }, []);

  const batchSampleIsCurrent =
    batchSession.active &&
    batchSession.mode === 'sample' &&
    Boolean(videoPath) &&
    normBatchKey(videoPath) === normBatchKey(batchSession.samplePath || '');

  useEffect(() => {
    if (!batchSampleIsCurrent) return;
    const timer = window.setTimeout(() => {
      const cfg = captureCurrentSampleConfig();
      const cur = batchSessionRef.current;
      persistBatchSession({ ...cur, sampleConfig: cfg });
    }, 600);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    batchSampleIsCurrent,
    voiceId,
    ttsSpeed,
    fitMode,
    globalVoiceRate,
    videoVolume,
    ttsVolume,
    aspectRatio,
    segments,
  ]);

  const selectedVoice = useMemo(
    () => voices.find((v) => v.voiceId === voiceId) || null,
    [voices, voiceId],
  );

  const updateSetting = useCallback(async (patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    try {
      await api.patchSettings(patch);
    } catch {
      // ignore offline
    }
  }, []);

  const seekTo = useCallback((time: number) => {
    setCurrentTime(time);
    setSeekRequest((prev) => ({ time, seq: (prev?.seq || 0) + 1 }));
  }, []);

  const openVideoPath = useCallback(
    async (path: string) => {
      try {
        const [info, proj] = await Promise.all([
          api.probeMedia(path, settings.ffmpegPath),
          api.importVideoProject(path),
        ]);
        setVideoPath(proj.videoPath || path);
        setDataDir(proj.dataDir || '');
        setMediaInfo(info);
        setTimingPlan(null);
        setCurrentTime(0);
        if (proj.projectExists && proj.projectData && Array.isArray(proj.projectData.segments)) {
          const pd = proj.projectData as Record<string, unknown>;
          const loaded = pd.segments as Segment[];
          setSegments(loaded);
          setSpeakers(Array.isArray(pd.speakers) ? (pd.speakers as SpeakerProfile[]) : []);
          setSelectedId(loaded[0]?.id || null);
          if (typeof pd.voiceId === 'string' && pd.voiceId) setVoiceId(pd.voiceId);
          if (typeof pd.ttsSpeed === 'number') setTtsSpeed(pd.ttsSpeed);
          if (pd.fitMode === 'natural_flow' || pd.fitMode === 'speed_up_tts' || pd.fitMode === 'stretch_video') {
            setFitMode(pd.fitMode);
          }
          if (typeof pd.globalVoiceRate === 'number') setGlobalVoiceRate(pd.globalVoiceRate);
          if (typeof pd.videoVolume === 'number') setVideoVolume(pd.videoVolume);
          if (typeof pd.ttsVolume === 'number') setTtsVolume(pd.ttsVolume);
          setOverlays(Array.isArray(pd.overlays) ? (pd.overlays as OverlayItem[]) : []);
          if (pd.videoTransform && typeof pd.videoTransform === 'object') {
            setVideoTransform({ ...DEFAULT_VIDEO_TRANSFORM, ...(pd.videoTransform as Partial<VideoTransformConfig>) });
          } else {
            setVideoTransform(DEFAULT_VIDEO_TRANSFORM);
          }
          if (pd.videoBackground && typeof pd.videoBackground === 'object') {
            setVideoBackground({ ...DEFAULT_VIDEO_BACKGROUND, ...(pd.videoBackground as Partial<VideoBackgroundConfig>) });
          } else {
            setVideoBackground(DEFAULT_VIDEO_BACKGROUND);
          }
          setGlossary(Array.isArray(pd.glossary) ? (pd.glossary as GlossaryEntry[]) : []);
          setLoreBible(pd.loreBible && typeof pd.loreBible === 'object' ? (pd.loreBible as LoreBible) : null);
          if (pd.vocalSeparation && typeof pd.vocalSeparation === 'object') {
            const vs = pd.vocalSeparation as Record<string, unknown>;
            setVocalSepState({
              enabled: Boolean(vs.enabled),
              mode: vs.mode === 'ffmpeg_fast' ? 'ffmpeg_fast' : 'mdx_onnx',
              instrumentalPath: typeof vs.instrumentalPath === 'string' ? vs.instrumentalPath : (typeof vs.backgroundPath === 'string' ? vs.backgroundPath : null),
              vocalsPath: typeof vs.vocalsPath === 'string' ? vs.vocalsPath : null,
            });
          } else {
            setVocalSepState({ enabled: false, mode: 'mdx_onnx', instrumentalPath: null, vocalsPath: null });
          }
          if (pd.bgm && typeof pd.bgm === 'object') {
            const b = pd.bgm as Partial<BgmConfig>;
            setBgm({ path: b.path || null, volume: typeof b.volume === 'number' ? b.volume : 0.25, loop: b.loop !== false });
          } else {
            setBgm({ path: null, volume: 0.25, loop: true });
          }
          if (pd.autoDucking && typeof pd.autoDucking === 'object') {
            const d = pd.autoDucking as Partial<AutoDuckingConfig>;
            setAutoDucking({ enabled: Boolean(d.enabled), strength: d.strength || 'medium' });
          } else {
            setAutoDucking({ enabled: false, strength: 'medium' });
          }
          setSelectedOverlayId(null);
          message.success(`Đã mở lại dự án (${loaded.length} câu phụ đề).`);
        } else {
          setSegments([]);
          setSpeakers([]);
          setSelectedId(null);
          setOverlays([]);
          setVideoTransform(DEFAULT_VIDEO_TRANSFORM);
          setVideoBackground(DEFAULT_VIDEO_BACKGROUND);
          setGlossary([]);
          setLoreBible(null);
          setVocalSepState({ enabled: false, mode: 'mdx_onnx', instrumentalPath: null, vocalsPath: null });
          setBgm({ path: null, volume: 0.25, loop: true });
          setAutoDucking({ enabled: false, strength: 'medium' });
          setSelectedOverlayId(null);
          message.success('Đã nhập video thành công.');
        }
        setActiveView('transcript');
        appendLog(`Đã mở video: ${path}`, 'info');
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'Không mở được video');
      }
    },
    [settings.ffmpegPath, appendLog],
  );

  const handleImportVideo = async () => {
    try {
      const res = await api.openVideoDialog(false);
      if (res.filePath) {
        await openVideoPath(res.filePath);
        return;
      }
    } catch {
      setManualPathInput(videoPath);
      setManualPathOpen(true);
    }
  };

  const handleSaveProject = async () => {
    if (!videoPath) return;
    try {
      await api.autoSaveProject(videoPath, {
        videoPath,
        segments,
        speakers,
        overlays,
        videoTransform,
        videoBackground,
        glossary,
        loreBible,
        vocalSeparation: { ...vocalSepState, backgroundPath: vocalSepState.instrumentalPath },
        bgm,
        autoDucking,
        voiceId,
        ttsSpeed,
        fitMode,
        globalVoiceRate,
        videoVolume,
        ttsVolume,
      });
      message.success('Đã lưu dự án.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Lưu dự án thất bại');
    }
  };

  // Auto-compute timing plan when TTS audio files are present so preview matches export timing.
  const ttsSignature = useMemo(
    () =>
      segments
        .filter((s) => Boolean(s.audioPath))
        .map((s) => `${s.id}:${s.audioDuration || 0}`)
        .join('|'),
    [segments],
  );
  useEffect(() => {
    if (!ttsSignature || busyOp === 'tts') return;
    const timer = window.setTimeout(() => {
      api
        .computeTimingPlan({
          segments,
          totalDuration: mediaInfo?.duration,
          mediaDuration: mediaInfo?.duration,
          globalVoiceRate,
          suggestRate: false,
          voiceId,
        })
        .then((plan) => {
          setTimingPlan(plan);
          const map = new Map(plan.units.map((u) => [String(u.unitId), u]));
          setSegments((prev) =>
            prev.map((s) => {
              const u = map.get(String(s.id));
              return u
                ? {
                    ...s,
                    plannedStart: u.plannedStart,
                    plannedEnd: u.plannedEnd,
                    audioTempo: u.audioTempo,
                    videoSpeed: u.videoSpeed,
                    status: u.status,
                  }
                : s;
            }),
          );
        })
        .catch(() => {
          // ignore offline/timing error during background preview sync
        });
    }, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ttsSignature, busyOp, globalVoiceRate, mediaInfo?.duration, voiceId]);

  // Auto-save project.json whenever segments or dubbing parameters change
  useEffect(() => {
    if (!videoPath || (segments.length === 0 && overlays.length === 0)) return;
    const timer = window.setTimeout(() => {
      api
        .autoSaveProject(videoPath, {
          videoPath,
          segments,
          speakers,
          overlays,
          videoTransform,
          videoBackground,
          glossary,
          loreBible,
          vocalSeparation: { ...vocalSepState, backgroundPath: vocalSepState.instrumentalPath },
          bgm,
          autoDucking,
          voiceId,
          ttsSpeed,
          fitMode,
          globalVoiceRate,
          videoVolume,
          ttsVolume,
        })
        .catch(() => {
          // ignore transient autosave error
        });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [videoPath, segments, speakers, overlays, videoTransform, videoBackground, glossary, loreBible, vocalSepState, bgm, autoDucking, voiceId, ttsSpeed, fitMode, globalVoiceRate, videoVolume, ttsVolume]);

  const refreshDiarizationStatus = useCallback(async () => {
    try {
      const st = await api.getDiarizationStatus();
      setDiarizationStatus(st);
    } catch {
      // ignore if backend not ready
    }
  }, []);

  const refreshVocalSepStatus = useCallback(async () => {
    try {
      const st = await api.getVocalSepStatus();
      setVocalSepStatus(st);
    } catch {
      // ignore
    }
  }, []);

  const refreshWhisperStatus = useCallback(async () => {
    try {
      const st = await api.getWhisperStatus();
      setWhisperStatus(st);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!backendReady) return;
    refreshDiarizationStatus();
    refreshVocalSepStatus();
    refreshWhisperStatus();
    api
      .getColorPresets()
      .then((res) => setColorPresets(res.presets || []))
      .catch(() => {});
    api
      .getTranslatePresets()
      .then((res) => {
        setBuiltinPresets(res.presets || []);
      })
      .catch(() => {});
  }, [backendReady, refreshDiarizationStatus, refreshVocalSepStatus, refreshWhisperStatus]);

  const addBatchPaths = useCallback(
    async (rawPaths: string[]) => {
      const cur = batchSessionRef.current;
      const existingKeys = new Set(cur.videos.map((v) => normBatchKey(v.path)));
      const toAdd: string[] = [];
      let duplicates = 0;

      // Auto-include the currently open video first if the batch is empty
      if (cur.videos.length === 0 && videoPathRef.current) {
        const vk = normBatchKey(videoPathRef.current);
        if (!rawPaths.some((p) => normBatchKey(p) === vk) && !existingKeys.has(vk)) {
          existingKeys.add(vk);
          toAdd.push(videoPathRef.current);
        }
      }

      for (const p of rawPaths) {
        const clean = (p || '').trim();
        if (!clean) continue;
        const k = normBatchKey(clean);
        if (existingKeys.has(k)) {
          duplicates += 1;
          continue;
        }
        existingKeys.add(k);
        toAdd.push(clean);
      }

      if (toAdd.length === 0) {
        if (duplicates > 0) message.info(`${duplicates} video đã có trong batch.`);
        return;
      }

      const now = Date.now();
      const nextVideos = [
        ...cur.videos,
        ...toAdd.map((p) => ({ path: p, addedAt: now })),
      ];
      const nextSession: BatchSession = {
        ...cur,
        active: true,
        videos: nextVideos,
        samplePath: cur.samplePath || videoPathRef.current || nextVideos[0]?.path || null,
      };
      persistBatchSession(nextSession, true);
      refreshBatchStatuses(toAdd, true);
      if (duplicates > 0) {
        message.success(`Đã thêm ${toAdd.length} video · bỏ qua ${duplicates} trùng.`);
      } else {
        message.success(`Đã thêm ${toAdd.length} video vào batch.`);
      }
      // If no video is open yet, open the first added one
      if (!videoPathRef.current && toAdd[0]) {
        await openVideoPath(toAdd[0]);
      }
    },
    [persistBatchSession, refreshBatchStatuses, openVideoPath],
  );

  const handleBatchAddVideos = useCallback(async () => {
    try {
      const res = await api.openVideoDialog(true);
      const list = Array.isArray(res.filePaths)
        ? res.filePaths
        : res.filePath
          ? [res.filePath]
          : [];
      if (list.length > 0) {
        await addBatchPaths(list);
      }
    } catch {
      setBatchAddManualInput('');
      setBatchAddManualOpen(true);
    }
  }, [addBatchPaths]);

  const handleToggleBatch = useCallback(() => {
    const cur = batchSessionRef.current;
    if (cur.active) {
      if (isBatchQueueActive) {
        message.warning('Hàng đợi đang chạy — hãy hủy hàng đợi trước khi tắt Batch Mode.');
        return;
      }
      setConfirmState({
        title: 'Tắt Batch Mode?',
        content: 'Danh sách video và cấu hình video mẫu được lưu lại — bật lại để tiếp tục.',
        okText: 'Tắt Batch Mode',
        onConfirm: () => {
          persistBatchSession({ ...batchSessionRef.current, active: false }, true);
        },
      });
      return;
    }

    if (cur.videos.length >= 1) {
      setBatchRestoreOpen(true);
      return;
    }

    const initialVideos = videoPathRef.current
      ? [{ path: videoPathRef.current, addedAt: Date.now() }]
      : [];
    const next: BatchSession = {
      ...emptyBatchSession(),
      active: true,
      mode: 'independent',
      samplePath: videoPathRef.current || null,
      videos: initialVideos,
    };
    persistBatchSession(next, true);
    if (initialVideos.length > 0) {
      refreshBatchStatuses(initialVideos.map((v) => v.path), true);
    }
    message.success('Đã bật Batch Mode — bấm + ở thanh VIDEO để thêm nhiều video.');
  }, [isBatchQueueActive, persistBatchSession, refreshBatchStatuses]);

  const handleChangeBatchMode = useCallback(
    (nextMode: BatchMode) => {
      if (isBatchQueueActive) {
        message.warning('Chờ hàng đợi xong hoặc hủy trước khi đổi chế độ.');
        return;
      }
      const cur = batchSessionRef.current;
      if (nextMode === 'independent') {
        persistBatchSession({ ...cur, mode: 'independent' }, true);
        message.info('Chế độ Độc lập — mỗi video giữ cấu hình riêng.');
        return;
      }
      if (cur.videos.length === 0) {
        persistBatchSession(
          {
            ...cur,
            mode: 'sample',
            samplePath: videoPathRef.current || null,
            sampleConfig: captureCurrentSampleConfig(),
          },
          true,
        );
        message.success('Đã bật chế độ Video mẫu.');
        return;
      }
      setBatchSampleChoice(cur.samplePath || videoPathRef.current || cur.videos[0].path);
      setBatchSamplePickerOpen(true);
    },
    [isBatchQueueActive, persistBatchSession, captureCurrentSampleConfig],
  );

  const handleBatchSetSample = useCallback(
    async (samplePath: string) => {
      const cur = batchSessionRef.current;
      const cfg =
        normBatchKey(samplePath) === normBatchKey(videoPathRef.current)
          ? captureCurrentSampleConfig()
          : cur.sampleConfig || captureCurrentSampleConfig();
      persistBatchSession(
        {
          ...cur,
          mode: 'sample',
          samplePath,
          sampleConfig: cfg,
        },
        true,
      );
      message.success(`Đã đặt video mẫu: ${baseName(samplePath)}`);
    },
    [captureCurrentSampleConfig, persistBatchSession],
  );

  const handleBatchRemoveVideo = useCallback(
    (targetPath: string) => {
      const cur = batchSessionRef.current;
      const targetKey = normBatchKey(targetPath);
      const isSample = normBatchKey(cur.samplePath || '') === targetKey;
      const remaining = cur.videos.filter((v) => normBatchKey(v.path) !== targetKey);
      const nextSample = isSample ? remaining[0]?.path || null : cur.samplePath;
      setConfirmState({
        title: 'Xóa video khỏi batch?',
        content: isSample
          ? `Xóa "${baseName(targetPath)}" khỏi batch? Không xóa file gốc. "${nextSample ? baseName(nextSample) : 'video khác'}" sẽ thành video mẫu mới.`
          : `Xóa "${baseName(targetPath)}" khỏi batch? Không xóa file gốc hay dữ liệu chỉnh sửa.`,
        okText: 'Xóa khỏi batch',
        onConfirm: () => {
          persistBatchSession(
            {
              ...batchSessionRef.current,
              videos: remaining,
              samplePath: nextSample,
            },
            true,
          );
        },
      });
    },
    [persistBatchSession],
  );

  const handleBatchRelinkVideo = useCallback(
    async (oldPath: string) => {
      try {
        const res = await api.openVideoDialog(false);
        if (!res.filePath) return;
        const out = await api.relinkBatchVideo(oldPath, res.filePath);
        if (out.session) {
          setBatchSession(out.session);
          batchSessionRef.current = out.session;
        }
        if (out.status) {
          setBatchStatuses((prev) => ({ ...prev, [res.filePath!]: out.status }));
        }
        message.success(`Đã chọn lại file: ${baseName(res.filePath)}`);
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'Chọn lại file thất bại');
      }
    },
    [],
  );

  const handleBatchSelectVideo = useCallback(
    async (targetPath: string) => {
      if (normBatchKey(targetPath) === normBatchKey(videoPathRef.current)) return;
      if (busyOp === 'export') {
        message.warning('Đang xuất video hiện tại — chờ xong hoặc hủy trước khi chuyển.');
        return;
      }
      setBatchSwitchingPath(targetPath);
      try {
        // Save current video project & capture sample config if leaving sample video
        if (videoPathRef.current) {
          await api
            .autoSaveProject(videoPathRef.current, {
              videoPath: videoPathRef.current,
              segments: segmentsRef.current,
              voiceId: voiceIdRef.current,
              ttsSpeed: ttsSpeedRef.current,
              fitMode: fitModeRef.current,
              globalVoiceRate: globalVoiceRateRef.current,
              videoVolume: videoVolumeRef.current,
              ttsVolume: ttsVolumeRef.current,
              aspectRatio: aspectRatioRef.current,
            })
            .catch(() => {});
          const cur = batchSessionRef.current;
          if (
            cur.mode === 'sample' &&
            normBatchKey(videoPathRef.current) === normBatchKey(cur.samplePath || '')
          ) {
            const cfg = captureCurrentSampleConfig();
            persistBatchSession({ ...cur, sampleConfig: cfg });
          }
        }

        await openVideoPath(targetPath);

        // Apply sample config automatically when switching to a non-sample video in sample mode
        const curAfter = batchSessionRef.current;
        if (
          curAfter.mode === 'sample' &&
          curAfter.sampleConfig &&
          normBatchKey(targetPath) !== normBatchKey(curAfter.samplePath || '')
        ) {
          const cfg = curAfter.sampleConfig;
          setVoiceId(cfg.voiceId);
          setTtsSpeed(cfg.ttsSpeed);
          setFitMode(cfg.fitMode);
          setGlobalVoiceRate(cfg.globalVoiceRate);
          setVideoVolume(cfg.videoVolume);
          setTtsVolume(cfg.ttsVolume);
          setAspectRatio(cfg.aspectRatio);
          if (cfg.subtitleStyle) {
            setSegments((prev) => applySubtitleStyleToSegments(prev, cfg.subtitleStyle));
          }
          message.info('Đã áp dụng cấu hình từ video mẫu.');
        }
      } finally {
        setBatchSwitchingPath(null);
      }
    },
    [busyOp, captureCurrentSampleConfig, persistBatchSession, openVideoPath],
  );

  // Batch sequential queue runner (supports process, asr, translate, translateMissing, tts, ttsMissing, export, subs)
  const executeBatchItem = useCallback(
    async (
      op: BatchOp,
      item: BatchQueueItem,
      isCancelled: () => boolean,
    ): Promise<{ outputPath?: string; warnings?: string[] }> => {
      const targetPath = item.path;
      const isCurrentOpen = normBatchKey(targetPath) === normBatchKey(videoPathRef.current);
      const curSettings = settingsRef.current;
      const curSession = batchSessionRef.current;
      const sampleCfg =
        curSession.mode === 'sample'
          ? batchExtraRef.current.sampleConfig || curSession.sampleConfig
          : null;

      const updateItem = (patch: Partial<BatchQueueItem>) => {
        setBatchQueue((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            items: prev.items.map((it) => (it.path === targetPath ? { ...it, ...patch } : it)),
          };
        });
      };

      const loadTargetProject = async () => {
        const proj = await api.importVideoProject(targetPath);
        const pd = (proj.projectData || {}) as Record<string, unknown>;
        const segs: Segment[] = isCurrentOpen
          ? segmentsRef.current
          : Array.isArray(pd.segments)
            ? (pd.segments as Segment[])
            : [];
        return {
          dataDir: proj.dataDir || '',
          projectData: pd,
          segments: segs,
          overlays: isCurrentOpen
            ? overlaysRef.current
            : Array.isArray(pd.overlays)
              ? (pd.overlays as OverlayItem[])
              : [],
          voiceId: sampleCfg?.voiceId || (typeof pd.voiceId === 'string' && pd.voiceId) || voiceIdRef.current,
          ttsSpeed: sampleCfg?.ttsSpeed ?? (typeof pd.ttsSpeed === 'number' ? pd.ttsSpeed : ttsSpeedRef.current),
          fitMode:
            sampleCfg?.fitMode ||
            (pd.fitMode === 'natural_flow' || pd.fitMode === 'speed_up_tts' || pd.fitMode === 'stretch_video'
              ? pd.fitMode
              : fitModeRef.current),
          globalVoiceRate:
            sampleCfg?.globalVoiceRate ??
            (typeof pd.globalVoiceRate === 'number' ? pd.globalVoiceRate : globalVoiceRateRef.current),
          videoVolume:
            sampleCfg?.videoVolume ??
            (typeof pd.videoVolume === 'number' ? pd.videoVolume : videoVolumeRef.current),
          ttsVolume:
            sampleCfg?.ttsVolume ??
            (typeof pd.ttsVolume === 'number' ? pd.ttsVolume : ttsVolumeRef.current),
        };
      };

      const saveTargetProject = async (
        proj: Awaited<ReturnType<typeof loadTargetProject>>,
        nextSegments: Segment[],
      ) => {
        const styled = sampleCfg?.subtitleStyle
          ? applySubtitleStyleToSegments(nextSegments, sampleCfg.subtitleStyle)
          : nextSegments;
        await api.autoSaveProject(targetPath, {
          ...proj.projectData,
          videoPath: targetPath,
          segments: styled,
          voiceId: proj.voiceId,
          ttsSpeed: proj.ttsSpeed,
          fitMode: proj.fitMode,
          globalVoiceRate: proj.globalVoiceRate,
          videoVolume: proj.videoVolume,
          ttsVolume: proj.ttsVolume,
        });
        if (normBatchKey(targetPath) === normBatchKey(videoPathRef.current)) {
          setSegments(styled);
        }
        return styled;
      };

      const getModel = () => {
        const p = String(curSettings.translateProvider || 'custom').toLowerCase();
        const fieldByProvider: Record<string, keyof AppSettings> = {
          custom: 'customModel',
          deepseek: 'deepseekModel',
          gemini: 'geminiModel',
          openai: 'chatgptModel',
          grok: 'grokModel',
          groq: 'groqModel',
        };
        return String(curSettings[fieldByProvider[p] || 'deepseekModel'] || '');
      };

      const opId = uid(`b_${op}`);
      batchActiveOpIdRef.current = opId;
      batchActiveOpTypeRef.current = op;
      batchActivePathRef.current = targetPath;
      const initialSteps = createBatchItemSteps(op, {
        engineLabel: formatAsrEngineName(curSettings.transcribeEngine || 'auto'),
        providerLabel: String(curSettings.translateProvider || 'custom'),
      });
      updateItem({
        opId,
        label: 'Đang chuẩn bị…',
        detail:
          op === 'asr' || op === 'process'
            ? 'Đang tách âm & lọc nhiễu audio...'
            : 'Đang khởi tạo tác vụ...',
        pct: 5,
        pctKnown: true,
        steps: initialSteps,
      });

      if (op === 'subs') {
        const subsCfg = batchExtraRef.current.subs;
        if (!subsCfg) throw new Error('Thiếu cấu hình xuất phụ đề.');
        const proj = await loadTargetProject();
        if (!proj.segments.length) throw new Error('Chưa nhận dạng — không có phụ đề để xuất.');
        const content = exportSubtitlesText(proj.segments, subsCfg.format, subsCfg.lang);
        if (!content.trim() || content.trim() === 'WEBVTT') {
          throw new Error('Không có nội dung phụ đề cho lựa chọn này.');
        }
        const stem = baseName(targetPath).replace(/\.[^.]+$/, '');
        const tag = subsCfg.lang === 'translation' ? 'translated' : 'original';
        const candidate = joinPath(subsCfg.folderPath, `${stem}.${tag}.${subsCfg.format}`);
        const resolved = await api.resolveOutputPath(candidate).catch(() => ({ outputPath: candidate }));
        await api.saveSubtitles(resolved.outputPath, content);
        updateItem({ pct: 100, pctKnown: true, label: 'Xong' });
        return { outputPath: resolved.outputPath };
      }

      if (op === 'process') {
        const proj = await loadTargetProject();
        updateItem({ label: 'Đang chạy pipeline…', pct: 5, pctKnown: true });
        const res = await api.runPipeline({
          opId,
          videoPath: targetPath,
          sourceLang: curSettings.translateSourceLang || 'auto',
          targetLang: curSettings.translateTargetLang || 'vi',
          transcribeEngine: curSettings.transcribeEngine || 'auto',
          preset: curSettings.translatePromptPreset || 'default',
          provider: curSettings.translateProvider || 'custom',
          model: getModel(),
          parallelJobs: curSettings.translateParallelJobs || 6,
          voiceId: proj.voiceId,
          ttsSpeed: proj.ttsSpeed,
          fitMode: proj.fitMode,
          voiceRate: proj.globalVoiceRate,
          videoVolume: proj.videoVolume,
          ttsVolume: proj.ttsVolume,
          skipExport: true,
          initialSegments: proj.segments.length > 0 ? proj.segments : undefined,
        });
        if (res.cancelled || isCancelled()) throw new Error('Đã hủy');
        if (Array.isArray(res.segments)) {
          await saveTargetProject(proj, res.segments);
          if (normBatchKey(targetPath) === normBatchKey(videoPathRef.current) && res.timingPlan) {
            setTimingPlan(res.timingPlan);
          }
        }
        refreshBatchStatuses([targetPath], false);
        return {};
      }

      if (op === 'asr') {
        const proj = await loadTargetProject();
        updateItem({
          label: 'Tách âm…',
          detail: 'Đang tách âm & lọc nhiễu audio...',
          pct: 12,
          pctKnown: true,
        });
        const analysisMode = getEffectiveAnalysisMode(curSettings, diarizationStatus);
        const res = await api.transcribeVideo({
          videoPath: targetPath,
          sourceLang: curSettings.translateSourceLang || 'auto',
          targetLang: curSettings.translateTargetLang || 'vi',
          transcribeEngine: curSettings.transcribeEngine || 'auto',
          analysisMode,
          enableDiarization: analysisMode === 'diarize',
          numSpeakers: Number(curSettings.diarizationNumSpeakers ?? -1),
          threshold: Number(curSettings.diarizationThreshold ?? 0.5),
          returnMeta: analysisMode !== 'off',
          opId,
        });
        if (isCancelled()) throw new Error('Đã hủy');
        const rawList = Array.isArray(res) ? res : res.segments || [];
        const norm: Segment[] = rawList.map((s, i) => ({
          id: String(s.id || i + 1),
          startTime: Number(s.startTime || 0),
          endTime: Number(s.endTime || 0),
          text: String(s.text || ''),
          translation: String(s.translation || ''),
          speakerId: s.speakerId ?? null,
          speakerMixed: Boolean(s.speakerMixed),
          gender: s.gender ?? null,
          genderConfidence: s.genderConfidence ?? null,
          pMale: s.pMale ?? null,
          pFemale: s.pFemale ?? null,
        }));
        if (!norm.length) throw new Error('Không nhận dạng được câu phụ đề nào.');
        await saveTargetProject(proj, norm);
        refreshBatchStatuses([targetPath], false);
        return {};
      }

      if (op === 'translate' || op === 'translateMissing') {
        const proj = await loadTargetProject();
        if (!proj.segments.length) throw new Error('Chưa nhận dạng phụ đề — hãy chạy Nhận dạng trước.');
        const targetSegs =
          op === 'translateMissing'
            ? proj.segments.filter((s) => !(s.translation || '').trim())
            : proj.segments;
        if (op === 'translateMissing' && targetSegs.length === 0) {
          return { warnings: ['Tất cả câu đã được dịch'] };
        }
        updateItem({
          label: `Dịch (${targetSegs.length} câu)…`,
          detail: `Đang chuẩn bị ngữ cảnh (${targetSegs.length} câu)...`,
          pct: 12,
          pctKnown: true,
          steps: createBatchItemSteps(op, {
            providerLabel: String(curSettings.translateProvider || 'custom'),
            segCount: targetSegs.length,
          }),
        });
        const res = await api.translateSegments({
          segments: targetSegs,
          targetLang: curSettings.translateTargetLang || 'vi',
          sourceLang: curSettings.translateSourceLang || 'auto',
          preset: curSettings.translatePromptPreset || 'default',
          model: getModel(),
          provider: String(curSettings.translateProvider || 'custom').toLowerCase(),
          parallelJobs: Number(curSettings.translateParallelJobs || 6),
          videoPath: targetPath,
          opId,
        });
        if (isCancelled()) throw new Error('Đã hủy');
        const translations = res.translations || [];
        const ids = res.ids || [];
        const dubbing = res.dubbing || {};
        const byId = new Map<string, string>();
        ids.forEach((id, idx) => {
          if (idx < translations.length) byId.set(String(id), translations[idx]);
        });
        const merged = proj.segments.map((seg) => {
          const tIdx = targetSegs.findIndex((x) => x.id === seg.id);
          if (tIdx < 0) return seg;
          const t = byId.get(String(seg.id)) ?? translations[tIdx] ?? seg.translation;
          return { ...seg, translation: t, subtitleText: t, dubbingText: dubbing[String(seg.id)] || t };
        });
        await saveTargetProject(proj, merged);
        refreshBatchStatuses([targetPath], false);
        return {};
      }

      if (op === 'tts' || op === 'ttsMissing') {
        const proj = await loadTargetProject();
        if (!proj.segments.length) throw new Error('Chưa có phụ đề để tạo giọng đọc.');
        const targetSegs =
          op === 'ttsMissing' ? proj.segments.filter((s) => !s.audioPath) : proj.segments;
        if (targetSegs.length === 0) return { warnings: ['Tất cả câu đã có audio'] };
        const outDir = proj.dataDir
          ? joinPath(proj.dataDir, 'tts')
          : joinPath(dirName(targetPath), 'paselsub_tts');

        let updatedSegs = [...proj.segments];
        if (proj.voiceId.startsWith('vieneu:')) {
          updateItem({ label: `Đang tạo TTS (${targetSegs.length} câu)…`, pct: 5, pctKnown: true });
          const ttsItems = targetSegs.map((s) => ({
            id: s.id,
            text: (s.dubbingText || s.translation || s.text || '.').trim() || '.',
            voiceId: proj.voiceId,
            destPath: joinPath(outDir, `tts_${s.id}.wav`),
            speed: proj.ttsSpeed,
            startTime: s.startTime,
            endTime: s.endTime,
          }));
          const res = await api.generateTtsBatch({
            opId,
            language: curSettings.translateTargetLang || 'vi',
            items: ttsItems,
          });
          if (res.cancelled || isCancelled()) throw new Error('Đã hủy');
          const rMap = new Map(res.results.filter((r) => r.success).map((r) => [String(r.id), r]));
          updatedSegs = updatedSegs.map((s) => {
            const hit = rMap.get(String(s.id));
            return hit ? { ...s, audioPath: hit.outputPath, audioDuration: hit.durationSeconds } : s;
          });
        } else {
          let done = 0;
          for (const s of targetSegs) {
            if (isCancelled()) throw new Error('Đã hủy');
            const txt = (s.dubbingText || s.translation || s.text || '').trim();
            if (txt) {
              const r = await api.generateTtsSingle({
                text: txt,
                voiceId: proj.voiceId,
                destPath: joinPath(outDir, `tts_${s.id}.mp3`),
                speed: proj.ttsSpeed,
                opId,
              });
              updatedSegs = updatedSegs.map((x) =>
                x.id === s.id
                  ? { ...x, audioPath: r.outputPath, audioDuration: r.durationSeconds }
                  : x,
              );
            }
            done += 1;
            const pct = Math.round((done / targetSegs.length) * 100);
            updateItem({ pct, pctKnown: true, label: `TTS ${done}/${targetSegs.length}` });
          }
        }
        await saveTargetProject(proj, updatedSegs);
        refreshBatchStatuses([targetPath], false);
        return {};
      }

      if (op === 'export') {
        const expOpts = batchExtraRef.current.exportOptions;
        if (!expOpts) throw new Error('Thiếu cấu hình xuất video.');
        const proj = await loadTargetProject();
        const styledSegs = sampleCfg?.subtitleStyle
          ? applySubtitleStyleToSegments(proj.segments, sampleCfg.subtitleStyle)
          : proj.segments;
        const stem = baseName(targetPath).replace(/\.[^.]+$/, '');
        const candidate = joinPath(expOpts.folderPath, `${stem}_paselsub.${expOpts.container}`);
        const resolved = await api.resolveOutputPath(candidate).catch(() => ({ outputPath: candidate }));
        updateItem({ label: 'Đang xuất video…', pct: 2, pctKnown: true });
        const res = await api.exportVideo({
          opId,
          sourceVideo: targetPath,
          outputFilePath: resolved.outputPath,
          segments: styledSegs,
          overlays: proj.overlays,
          fitMode: expOpts.fitMode,
          voiceRate: expOpts.voiceRate,
          videoVolume: expOpts.videoVolume,
          ttsVolume: expOpts.ttsVolume,
          resolutionH: expOpts.resolutionH,
          fps: expOpts.fps,
          bitrateKbps: expOpts.bitrateKbps,
          codec: expOpts.codec,
          container: expOpts.container,
          preset: expOpts.preset,
          crf: expOpts.crf,
          burnSubtitles: expOpts.burnSubtitles,
          burnOverlays: expOpts.burnOverlays,
          allowInfeasible: true,
        });
        if (res.cancelled || isCancelled()) throw new Error('Đã hủy');
        if (!res.success || !res.outputFilePath) throw new Error('Xuất video thất bại.');
        const cur = batchSessionRef.current;
        persistBatchSession({
          ...cur,
          exportDone: { ...cur.exportDone, [targetPath]: res.outputFilePath },
        });
        return { outputPath: res.outputFilePath };
      }

      throw new Error(`Tác vụ không hỗ trợ: ${op}`);
    },
    [persistBatchSession, refreshBatchStatuses],
  );

  const driveBatchLoop = useCallback(
    async (op: BatchOp, itemsSnapshot: BatchQueueItem[], errorPolicy: 'skip' | 'stop') => {
      batchCancelRef.current = false;
      let consecutiveErrors = 0;

      for (let i = 0; i < itemsSnapshot.length; i++) {
        const curQ = batchQueueRef.current;
        if (!curQ || batchCancelRef.current) {
          setBatchQueue((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'finished',
                  currentPath: null,
                  items: prev.items.map((it) =>
                    it.status === 'pending' ? { ...it, status: 'cancelled' } : it,
                  ),
                }
              : prev,
          );
          break;
        }

        const item = curQ.items[i];
        if (!item || (item.status !== 'pending' && item.status !== 'running')) continue;

        // Mark running
        setBatchQueue((prev) =>
          prev
            ? {
                ...prev,
                status: 'running',
                currentPath: item.path,
                items: prev.items.map((it) =>
                  it.path === item.path
                    ? { ...it, status: 'running', pct: 0, pctKnown: false, error: undefined, label: 'Đang chuẩn bị…' }
                    : it,
                ),
              }
            : prev,
        );

        try {
          const result = await executeBatchItem(op, item, () => batchCancelRef.current);
          consecutiveErrors = 0;
          setBatchQueue((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((it) =>
                    it.path === item.path
                      ? {
                          ...it,
                          status: 'done',
                          pct: 100,
                          pctKnown: true,
                          label: 'Xong',
                          detail: undefined,
                          steps: it.steps?.map((s) => ({ ...s, status: 'done' as const })),
                          outputPath: result.outputPath ?? it.outputPath,
                          warnings: result.warnings,
                        }
                      : it,
                  ),
                }
              : prev,
          );
        } catch (err) {
          const errClass = classifyBatchError(err);
          const errMsg = err instanceof Error ? err.message : String(err);
          if (errClass === 'cancelled' || batchCancelRef.current) {
            setBatchQueue((prev) =>
              prev
                ? {
                    ...prev,
                    status: 'finished',
                    currentPath: null,
                    items: prev.items.map((it) =>
                      it.path === item.path
                        ? { ...it, status: 'cancelled', label: 'Đã hủy' }
                        : it.status === 'pending'
                          ? { ...it, status: 'cancelled' }
                          : it,
                    ),
                  }
                : prev,
            );
            break;
          }

          consecutiveErrors += 1;
          setBatchQueue((prev) =>
            prev
              ? {
                  ...prev,
                  items: prev.items.map((it) =>
                    it.path === item.path
                      ? {
                          ...it,
                          status: 'error',
                          error: errMsg,
                          label: 'Lỗi',
                          steps: it.steps?.map((s) =>
                            s.status === 'active' ? { ...s, status: 'error' as const } : s,
                          ),
                        }
                      : it,
                  ),
                }
              : prev,
          );

          if (errorPolicy === 'stop') {
            setBatchQueue((prev) =>
              prev
                ? {
                    ...prev,
                    status: 'finished',
                    currentPath: null,
                    items: prev.items.map((it) =>
                      it.status === 'pending' ? { ...it, status: 'skipped', skipReason: 'Dừng do có video lỗi' } : it,
                    ),
                  }
                : prev,
            );
            break;
          }

          // Match reference behavior: pause automatically after 3 consecutive failures
          const hasRemaining = (batchQueueRef.current?.items || []).some(
            (it, idx) => idx > i && it.status === 'pending',
          );
          if (consecutiveErrors >= 3 && hasRemaining) {
            consecutiveErrors = 0;
            setBatchQueue((prev) =>
              prev
                ? { ...prev, status: 'paused', pausedClass: errClass === 'network' ? 'network' : 'unknown' }
                : prev,
            );
            await new Promise<void>((resolve) => {
              batchPauseResumeRef.current = resolve;
            });
            batchPauseResumeRef.current = null;
          }
        }
      }

      batchActiveOpIdRef.current = '';
      batchActiveOpTypeRef.current = null;
      batchActivePathRef.current = '';
      setBatchQueue((prev) => {
        if (!prev) return prev;
        if (prev.status === 'finished') return prev;
        const done = prev.items.filter((x) => x.status === 'done').length;
        const errs = prev.items.filter((x) => x.status === 'error').length;
        notification[errs > 0 ? 'warning' : 'success']({
          message: `Hoàn tất hàng loạt (${done}/${prev.items.length})`,
          description: errs > 0 ? `${errs} video gặp lỗi — mở hàng đợi để thử lại.` : 'Tất cả video đã xử lý xong.',
          placement: 'topRight',
          duration: 6,
        });
        return { ...prev, status: 'finished', currentPath: null };
      });
    },
    [executeBatchItem],
  );

  const startBatchQueue = useCallback(
    async (
      op: BatchOp,
      opts?: {
        exportOptions?: BatchExportOptions;
        subs?: { format: 'srt' | 'vtt'; lang: 'translation' | 'original'; folderPath: string };
      },
    ) => {
      if (isBatchQueueActive) {
        message.warning('Đang có hàng đợi batch chạy — chờ hoàn tất hoặc hủy trước.');
        return;
      }
      const cur = batchSessionRef.current;
      if (!cur.videos.length) {
        message.warning('Chưa có video nào trong batch.');
        return;
      }
      if (cur.mode === 'sample' && videoPathRef.current && normBatchKey(videoPathRef.current) === normBatchKey(cur.samplePath || '')) {
        const cfg = captureCurrentSampleConfig();
        persistBatchSession({ ...cur, sampleConfig: cfg });
        batchExtraRef.current.sampleConfig = cfg;
      } else {
        batchExtraRef.current.sampleConfig = cur.sampleConfig;
      }
      batchExtraRef.current.exportOptions = opts?.exportOptions;
      batchExtraRef.current.subs = opts?.subs;

      // Save currently open video edits first so batch reads latest segments
      if (videoPathRef.current && segmentsRef.current.length > 0) {
        await api
          .autoSaveProject(videoPathRef.current, {
            videoPath: videoPathRef.current,
            segments: segmentsRef.current,
            voiceId: voiceIdRef.current,
            ttsSpeed: ttsSpeedRef.current,
            fitMode: fitModeRef.current,
            globalVoiceRate: globalVoiceRateRef.current,
            videoVolume: videoVolumeRef.current,
            ttsVolume: ttsVolumeRef.current,
            aspectRatio: aspectRatioRef.current,
          })
          .catch(() => {});
      }

      const items: BatchQueueItem[] = cur.videos.map((v) => ({
        path: v.path,
        name: baseName(v.path),
        status: 'pending',
        pct: 0,
        pctKnown: false,
      }));
      const errorPolicy = opts?.exportOptions?.onError || 'skip';
      const newQueue: BatchQueueState = {
        op,
        opLabel: op,
        mode: cur.mode,
        errorPolicy,
        status: 'running',
        startedAt: Date.now(),
        currentPath: null,
        items,
      };
      setBatchQueue(newQueue);
      batchQueueRef.current = newQueue;
      setBatchQueueModalOpen(true);
      driveBatchLoop(op, items, errorPolicy);
    },
    [isBatchQueueActive, captureCurrentSampleConfig, persistBatchSession, driveBatchLoop],
  );

  const handleCancelBatchQueue = useCallback(() => {
    batchCancelRef.current = true;
    setBatchQueue((prev) => (prev ? { ...prev, status: 'stopping' } : prev));
    const opId = batchActiveOpIdRef.current;
    const opType = batchActiveOpTypeRef.current;
    if (opId && opType) {
      if (opType === 'process') api.cancelPipeline(opId).catch(() => {});
      else if (opType === 'asr') api.cancelTranscribe(opId).catch(() => {});
      else if (opType === 'translate' || opType === 'translateMissing') api.cancelTranslate(opId).catch(() => {});
      else if (opType === 'tts' || opType === 'ttsMissing') api.cancelTts(opId).catch(() => {});
      else if (opType === 'export') api.cancelExport(opId).catch(() => {});
    }
    if (batchPauseResumeRef.current) {
      batchPauseResumeRef.current();
      batchPauseResumeRef.current = null;
    }
  }, []);

  const handleResumeBatchQueue = useCallback(() => {
    setBatchQueue((prev) => (prev ? { ...prev, status: 'running', pausedClass: undefined } : prev));
    if (batchPauseResumeRef.current) {
      batchPauseResumeRef.current();
      batchPauseResumeRef.current = null;
    }
  }, []);

  const handleRetryBatchItem = useCallback(
    async (targetPath: string) => {
      const curQ = batchQueueRef.current;
      if (!curQ || isBatchQueueActive) return;
      const item = curQ.items.find((it) => it.path === targetPath);
      if (!item) return;

      batchCancelRef.current = false;
      setBatchQueue((prev) =>
        prev
          ? {
              ...prev,
              status: 'running',
              currentPath: targetPath,
              items: prev.items.map((it) =>
                it.path === targetPath
                  ? { ...it, status: 'running', pct: 0, pctKnown: false, error: undefined, label: 'Thử lại…' }
                  : it,
              ),
            }
          : prev,
      );
      try {
        const res = await executeBatchItem(curQ.op, item, () => batchCancelRef.current);
        setBatchQueue((prev) =>
          prev
            ? {
                ...prev,
                status: 'finished',
                currentPath: null,
                items: prev.items.map((it) =>
                  it.path === targetPath
                    ? {
                        ...it,
                        status: 'done',
                        pct: 100,
                        pctKnown: true,
                        label: 'Xong',
                        outputPath: res.outputPath ?? it.outputPath,
                      }
                    : it,
                ),
              }
            : prev,
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setBatchQueue((prev) =>
          prev
            ? {
                ...prev,
                status: 'finished',
                currentPath: null,
                items: prev.items.map((it) =>
                  it.path === targetPath ? { ...it, status: 'error', error: errMsg, label: 'Lỗi' } : it,
                ),
              }
            : prev,
        );
      } finally {
        batchActiveOpIdRef.current = '';
        batchActiveOpTypeRef.current = null;
        batchActivePathRef.current = '';
      }
    },
    [executeBatchItem, isBatchQueueActive],
  );

  const handleExportSubs = async (
    format: 'srt' | 'vtt' | 'ass',
    lang: 'translation' | 'original',
    scope: 'current' | 'all' = 'current',
  ) => {
    if (scope === 'all' && batchSession.active && batchSession.videos.length > 0) {
      if (format === 'ass') {
        message.info('Xuất hàng loạt ASS hiện chưa hỗ trợ — hãy chọn SRT/VTT hoặc xuất ASS cho video đang mở.');
        return;
      }
      try {
        const dlg = await api.openFolderDialog();
        if (!dlg.dirPath) return;
        await startBatchQueue('subs', { subs: { format, lang, folderPath: dlg.dirPath } });
      } catch {
        message.warning('Không mở được hộp thoại chọn thư mục.');
      }
      return;
    }
    if (segments.length === 0) return;
    let text = '';
    if (format === 'ass') {
      try {
        const res = await api.generateAssContent({
          segments,
          width: mediaInfo?.width || 1920,
          height: mediaInfo?.height || 1080,
          lang,
        });
        text = res.content;
      } catch (err) {
        message.error(err instanceof Error ? err.message : 'Không tạo được file ASS.');
        return;
      }
    } else {
      text = exportSubtitlesText(segments, format, lang);
    }
    try {
      const dlg = await api.saveSubtitlesDialog();
      if (dlg.filePath) {
        await api.saveSubtitles(dlg.filePath, text);
        message.success(`Đã lưu phụ đề: ${dlg.filePath}`);
        return;
      }
    } catch {
      // fallback browser download
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `subtitles_${lang}.${format}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleToggleFavorite = async (vId: string) => {
    const nextFav = !favorites.includes(vId);
    try {
      const res = await api.setVoiceFavorite(vId, nextFav);
      setFavorites(res.favorites || []);
    } catch {
      message.error('Không cập nhật được mục yêu thích.');
    }
  };

  const handleTranscribe = async () => {
    if (!videoPath) return;
    const opId = uid('asr');
    activeOpIdRef.current = opId;
    clearTaskHideTimer();
    setBusyOp('transcribe');
    setProgressPct(5);
    setProgressLabel('Đang tách âm & nhận dạng...');
    const engineLabel = String(settings.transcribeEngine || 'auto').toUpperCase();
    setTaskProgress({
      op: 'transcribe',
      title: 'Nhận dạng giọng nói',
      status: 'running',
      pct: 10,
      detail: 'Đang tách âm & lọc nhiễu audio...',
      steps: [
        { id: 'denoise', label: 'Tách & lọc âm thanh', status: 'active' },
        { id: 'asr', label: 'Nhận dạng giọng nói', status: 'pending', detail: engineLabel },
        { id: 'done', label: 'Hoàn tất phụ đề', status: 'pending' },
      ],
    });
    try {
      const analysisMode = getEffectiveAnalysisMode(settings, diarizationStatus);
      const res = await api.transcribeVideo({
        videoPath,
        sourceLang: settings.translateSourceLang || 'auto',
        targetLang: settings.translateTargetLang || 'vi',
        transcribeEngine: settings.transcribeEngine || 'auto',
        analysisMode,
        enableDiarization: analysisMode === 'diarize',
        numSpeakers: Number(settings.diarizationNumSpeakers ?? -1),
        threshold: Number(settings.diarizationThreshold ?? 0.5),
        returnMeta: analysisMode !== 'off',
        opId,
      });
      const rawList = Array.isArray(res) ? res : res.segments || [];
      const nextSpeakers = Array.isArray(res) ? [] : res.speakers || [];
      const norm: Segment[] = rawList.map((s, i) => ({
        id: String(s.id || i + 1),
        startTime: Number(s.startTime || 0),
        endTime: Number(s.endTime || 0),
        text: String(s.text || ''),
        translation: String(s.translation || ''),
        speakerId: s.speakerId ?? null,
        speakerMixed: Boolean(s.speakerMixed),
        gender: s.gender ?? null,
        genderConfidence: s.genderConfidence ?? null,
        pMale: s.pMale ?? null,
        pFemale: s.pFemale ?? null,
      }));
      setSegments(norm);
      if (analysisMode === 'diarize') {
        setSpeakers(nextSpeakers);
      } else if (analysisMode === 'gender') {
        setSpeakers([]);
      }
      setSelectedId(norm[0]?.id || null);
      setTaskProgress((prev) =>
        prev && prev.op === 'transcribe'
          ? {
              ...prev,
              status: 'done',
              pct: 100,
              detail: `Hoàn tất ${norm.length} câu phụ đề`,
              steps: prev.steps.map((s) => ({
                ...s,
                status: 'done',
                detail: s.id === 'done' ? `${norm.length} câu` : s.detail,
              })),
            }
          : prev,
      );
      scheduleDismissTaskProgress(4000);
      message.success(`Nhận dạng xong ${norm.length} câu phụ đề.`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Nhận dạng thất bại';
      setTaskProgress((prev) =>
        prev && prev.op === 'transcribe'
          ? {
              ...prev,
              status: 'error',
              detail: errMsg,
              steps: prev.steps.map((s) =>
                s.status === 'active' ? { ...s, status: 'error' } : s,
              ),
            }
          : prev,
      );
      message.error(errMsg);
    } finally {
      setBusyOp(null);
      setProgressPct(0);
      setProgressLabel('');
    }
  };

  const handleFetchModels = async (providerArg?: string, endpointArg?: string, apiKeyArg?: string) => {
    const provider = String(providerArg || settings.translateProvider || 'custom').toLowerCase();
    setFetchingModels(true);
    try {
      const list = await api.fetchTranslateModels({
        provider,
        endpoint: endpointArg,
        apiKey: apiKeyArg,
      });
      const nextMap = { ...providerModelsMap, [provider]: list || [] };
      setProviderModelsMap(nextMap);

      const fieldByProvider: Record<string, keyof AppSettings> = {
        custom: 'customModel',
        deepseek: 'deepseekModel',
        gemini: 'geminiModel',
        openai: 'chatgptModel',
        grok: 'grokModel',
        groq: 'groqModel',
      };
      const modelField = fieldByProvider[provider] || 'deepseekModel';
      const currentModel = String(settings[modelField] || '');
      const patch: Partial<AppSettings> = { providerModelsMap: nextMap };
      if (provider === 'custom') patch.customModelsList = list || [];
      if (list.length > 0 && (!currentModel || !list.some((m) => m.value === currentModel))) {
        patch[modelField] = list[0].value as never;
      }
      await updateSetting(patch);
      message.success(`Đã tải ${list.length} model từ ${provider.toUpperCase()}.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không tải được danh sách model');
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTranslate = async () => {
    if (segments.length === 0) return;
    const opId = uid('tr');
    activeOpIdRef.current = opId;
    clearTaskHideTimer();
    setBusyOp('translate');
    setProgressPct(5);
    setProgressLabel('Đang dịch phụ đề...');
    const provider = String(settings.translateProvider || 'custom').toLowerCase();
    const fieldByProvider: Record<string, keyof AppSettings> = {
      custom: 'customModel',
      deepseek: 'deepseekModel',
      gemini: 'geminiModel',
      openai: 'chatgptModel',
      grok: 'grokModel',
      groq: 'groqModel',
    };
    const model = String(settings[fieldByProvider[provider] || 'deepseekModel'] || '');
    setTaskProgress({
      op: 'translate',
      title: 'Dịch thuật AI',
      status: 'running',
      pct: 10,
      detail: `Đang chuẩn bị ngữ cảnh (${segments.length} câu)...`,
      steps: [
        { id: 'prepare', label: 'Chuẩn bị ngữ cảnh', status: 'active', detail: `${segments.length} câu` },
        { id: 'translate', label: 'Dịch thuật AI', status: 'pending', detail: provider.toUpperCase() },
        { id: 'done', label: 'Áp dụng bản dịch', status: 'pending' },
      ],
    });
    try {
      const res = await api.translateSegments({
        segments,
        targetLang: settings.translateTargetLang || 'vi',
        sourceLang: settings.translateSourceLang || 'auto',
        preset: settings.translatePromptPreset || 'default',
        model,
        provider,
        parallelJobs: Number(settings.translateParallelJobs || 6),
        glossary,
        bible: loreBible,
        speakers,
        videoPath,
        opId,
      });
      if (res.bible && typeof res.bible === 'object') {
        setLoreBible(res.bible as LoreBible);
      }
      const translations = res.translations || [];
      const ids = res.ids || [];
      const dubbing = res.dubbing || {};
      const byId = new Map<string, string>();
      ids.forEach((id, idx) => {
        if (idx < translations.length) byId.set(String(id), translations[idx]);
      });
      setSegments((prev) =>
        prev.map((seg, idx) => {
          const t = byId.get(String(seg.id)) ?? translations[idx] ?? seg.translation;
          return {
            ...seg,
            translation: t,
            subtitleText: t,
            dubbingText: dubbing[String(seg.id)] || t,
          };
        }),
      );
      setTaskProgress((prev) =>
        prev && prev.op === 'translate'
          ? {
              ...prev,
              status: 'done',
              pct: 100,
              detail: `Đã dịch xong ${translations.length || segments.length} câu`,
              steps: prev.steps.map((s) => ({
                ...s,
                status: 'done',
                detail: s.id === 'done' ? `${translations.length || segments.length} câu` : s.detail,
              })),
            }
          : prev,
      );
      scheduleDismissTaskProgress(4000);
      message.success('Đã dịch xong phụ đề.');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Dịch thất bại';
      setTaskProgress((prev) =>
        prev && prev.op === 'translate'
          ? {
              ...prev,
              status: 'error',
              detail: errMsg,
              steps: prev.steps.map((s) =>
                s.status === 'active' ? { ...s, status: 'error' } : s,
              ),
            }
          : prev,
      );
      message.error(errMsg);
    } finally {
      setBusyOp(null);
      setProgressPct(0);
      setProgressLabel('');
    }
  };

  const handleGenerateSingleTts = async (seg: Segment) => {
    const txt = (seg.dubbingText || seg.translation || seg.text || '').trim();
    if (!txt) {
      message.warning('Câu này chưa có nội dung để đọc.');
      return;
    }
    setBusySegId(seg.id);
    try {
      const segVoice = resolveVoiceForSegment(seg, speakers, settings, voiceId);
      const outDir = dataDir ? `${dataDir}\\tts` : undefined;
      const ext = segVoice.startsWith('vieneu:') ? 'wav' : 'mp3';
      const destPath = outDir ? `${outDir}\\tts_${seg.id}.${ext}` : undefined;
      const res = await api.generateTtsSingle({
        text: txt,
        voiceId: segVoice,
        destPath,
        speed: ttsSpeed,
      });
      setSegments((prev) =>
        prev.map((s) =>
          s.id === seg.id
            ? { ...s, audioPath: res.outputPath, audioDuration: res.durationSeconds || s.audioDuration }
            : s,
        ),
      );
      message.success(`Đã tạo TTS cho câu #${segments.findIndex((x) => x.id === seg.id) + 1}`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Tạo TTS thất bại');
    } finally {
      setBusySegId(null);
    }
  };

  const handleGenerateTtsAll = async () => {
    if (segments.length === 0) return;
    const opId = uid('tts');
    activeOpIdRef.current = opId;
    setBusyOp('tts');
    setProgressPct(0);
    setProgressLabel('Đang tạo giọng đọc...');
    const outDir = dataDir ? `${dataDir}\\tts` : dirName(videoPath) ? `${dirName(videoPath)}\\paselsub_tts` : '';
    setTaskProgress({
      op: 'tts',
      title: 'Tạo giọng đọc TTS',
      status: 'running',
      pct: 8,
      detail: `Đang chuẩn bị câu thoại (${segments.length} câu)...`,
      steps: [
        { id: 'prepare', label: 'Chuẩn bị câu thoại', status: 'active', detail: `${segments.length} câu` },
        { id: 'tts', label: 'Tạo giọng đọc TTS', status: 'pending', detail: `0/${segments.length}` },
        { id: 'done', label: 'Áp dụng audio', status: 'pending' },
      ],
    });
    try {
      let latestSegs = segments;
      const resolvedMap = new Map<string, string>();
      segments.forEach((s) => {
        resolvedMap.set(String(s.id), resolveVoiceForSegment(s, speakers, settings, voiceId));
      });
      const vieneuSegs = segments.filter((s) => (resolvedMap.get(String(s.id)) || voiceId).startsWith('vieneu:'));
      const builtinSegs = segments.filter((s) => !(resolvedMap.get(String(s.id)) || voiceId).startsWith('vieneu:'));
      const nextMap = new Map<string, { audioPath: string; audioDuration?: number }>();
      let done = 0;
      setTaskProgress((prev) =>
        prev && prev.op === 'tts'
          ? {
              ...prev,
              pct: 12,
              detail: `Đang tạo giọng TTS (0/${segments.length})...`,
              steps: prev.steps.map((s) =>
                s.id === 'prepare'
                  ? { ...s, status: 'done' }
                  : s.id === 'tts'
                    ? { ...s, status: 'active', detail: `0/${segments.length}` }
                    : s,
              ),
            }
          : prev,
      );

      if (vieneuSegs.length > 0) {
        const items = vieneuSegs.map((s) => ({
          id: s.id,
          text: (s.dubbingText || s.translation || s.text || '.').trim() || '.',
          voiceId: resolvedMap.get(String(s.id)) || voiceId,
          destPath: outDir ? `${outDir}\\tts_${s.id}.wav` : `tts_${s.id}.wav`,
          speed: ttsSpeed,
          startTime: s.startTime,
          endTime: s.endTime,
        }));
        const res = await api.generateTtsBatch({
          opId,
          language: settings.translateTargetLang || 'vi',
          items,
        });
        res.results
          .filter((r) => r.success)
          .forEach((r) => {
            nextMap.set(String(r.id), { audioPath: r.outputPath, audioDuration: r.durationSeconds });
          });
        setSegments((prev) =>
          prev.map((s) => {
            const hit = nextMap.get(String(s.id));
            return hit ? { ...s, audioPath: hit.audioPath, audioDuration: hit.audioDuration } : s;
          }),
        );
        done += vieneuSegs.length;
        const pctNow = Math.round(12 + (done / segments.length) * 82);
        setProgressPct((done / segments.length) * 100);
        setTaskProgress((prev) =>
          prev && prev.op === 'tts'
            ? {
                ...prev,
                pct: Math.min(96, Math.max(prev.pct, pctNow)),
                detail: `Đang tạo giọng TTS (${done}/${segments.length})...`,
                steps: prev.steps.map((s) =>
                  s.id === 'tts' ? { ...s, status: 'active', detail: `${done}/${segments.length}` } : s,
                ),
              }
            : prev,
        );
      }

      if (builtinSegs.length > 0) {
        for (const s of builtinSegs) {
          if (activeOpIdRef.current !== opId) break;
          const txt = (s.dubbingText || s.translation || s.text || '').trim();
          if (!txt) {
            done += 1;
            continue;
          }
          const segVoice = resolvedMap.get(String(s.id)) || voiceId;
          const destPath = outDir ? `${outDir}\\tts_${s.id}.mp3` : undefined;
          try {
            const r = await api.generateTtsSingle({ text: txt, voiceId: segVoice, destPath, speed: ttsSpeed, opId });
            nextMap.set(String(s.id), { audioPath: r.outputPath, audioDuration: r.durationSeconds });
            setSegments((prev) =>
              prev.map((x) =>
                x.id === s.id ? { ...x, audioPath: r.outputPath, audioDuration: r.durationSeconds } : x,
              ),
            );
          } catch (err) {
            appendLog(`TTS câu ${s.id} lỗi: ${err instanceof Error ? err.message : err}`, 'error', opId);
          }
          done += 1;
          const pctNow = Math.round(12 + (done / segments.length) * 82);
          setProgressPct((done / segments.length) * 100);
          setProgressLabel(`Đang tạo TTS ${done}/${segments.length}`);
          setTaskProgress((prev) =>
            prev && prev.op === 'tts'
              ? {
                  ...prev,
                  pct: Math.min(96, Math.max(prev.pct, pctNow)),
                  detail: `Đang tạo giọng TTS (${done}/${segments.length})...`,
                  steps: prev.steps.map((st) =>
                    st.id === 'tts' ? { ...st, status: 'active', detail: `${done}/${segments.length}` } : st,
                  ),
                }
              : prev,
          );
        }
      }

      latestSegs = segments.map((s) => {
        const hit = nextMap.get(String(s.id));
        return hit ? { ...s, audioPath: hit.audioPath, audioDuration: hit.audioDuration } : s;
      });
      setTaskProgress((prev) =>
        prev && prev.op === 'tts'
          ? {
              ...prev,
              status: 'done',
              pct: 100,
              detail: `Đã tạo xong ${nextMap.size}/${segments.length} câu`,
              steps: prev.steps.map((st) => ({
                ...st,
                status: 'done',
                detail: st.id === 'done' ? `${nextMap.size}/${segments.length} câu` : st.detail,
              })),
            }
          : prev,
      );
      scheduleDismissTaskProgress(4000);
      message.success(`Đã hoàn tất tạo TTS (${nextMap.size}/${segments.length} câu).`);
      if (fitRecheck && activeOpIdRef.current === opId) {
        await runVerifyFit(latestSegs, true);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Tạo TTS hàng loạt thất bại';
      setTaskProgress((prev) =>
        prev && prev.op === 'tts'
          ? {
              ...prev,
              status: 'error',
              detail: errMsg,
              steps: prev.steps.map((st) =>
                st.status === 'active' ? { ...st, status: 'error' } : st,
              ),
            }
          : prev,
      );
      message.error(errMsg);
    } finally {
      setBusyOp(null);
      setProgressPct(0);
      setProgressLabel('');
    }
  };

  const handleComputeTiming = async () => {
    try {
      const plan = await api.computeTimingPlan({
        segments,
        totalDuration: mediaInfo?.duration,
        mediaDuration: mediaInfo?.duration,
        globalVoiceRate,
        suggestRate: true,
        voiceId,
      });
      setTimingPlan(plan);
      const map = new Map(plan.units.map((u) => [String(u.unitId), u]));
      setSegments((prev) =>
        prev.map((s) => {
          const u = map.get(String(s.id));
          return u
            ? {
                ...s,
                plannedStart: u.plannedStart,
                plannedEnd: u.plannedEnd,
                audioTempo: u.audioTempo,
                videoSpeed: u.videoSpeed,
                status: u.status,
              }
            : s;
        }),
      );
      message.success(plan.feasible ? 'Timing plan hợp lệ.' : `Có ${plan.infeasibleUnitIds?.length || 0} câu quá dài.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không tính được timing plan');
    }
  };

  const runVerifyFit = async (targetSegs: Segment[], quietIfOk = false) => {
    try {
      const res = await api.verifyDubbingFit({
        segments: targetSegs,
        totalDuration: mediaInfo?.duration,
        globalVoiceRate,
      });
      if (res.condense.length > 0) {
        const idxMap = new Map(targetSegs.map((s, i) => [String(s.id), i + 1]));
        const preview = res.condense
          .slice(0, 6)
          .map((c) => `#${idxMap.get(String(c.id)) ?? c.id} (≤${c.budgetSyl} âm tiết)`)
          .join(', ');
        const more = res.condense.length > 6 ? ` và ${res.condense.length - 6} câu khác` : '';
        notification.warning({
          message: `Cần rút gọn ${res.condense.length} câu để khớp thời lượng`,
          description: `Gợi ý câu: ${preview}${more}.`,
          duration: 7,
        });
        appendLog(
          `[Fit] Đã đo ${res.stats.measured} câu · Cần rút gọn ${res.condense.length} câu: ${preview}${more}`,
          'info',
        );
      } else if (res.restores.length > 0) {
        notification.info({
          message: `Có thể khôi phục ${res.restores.length} câu`,
          description: `Đã đo ${res.stats.measured} câu, không có câu nào vượt thời lượng.`,
          duration: 5,
        });
      } else if (!quietIfOk) {
        message.success(`Đã đo ${res.stats.measured} câu — tất cả đều khớp thời lượng.`);
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Kiểm tra độ khớp thất bại');
    }
  };

  const handleVerifyFit = async () => {
    await runVerifyFit(segments, false);
  };

  const getModelForProvider = (providerName?: string) => {
    const p = String(providerName || settings.translateProvider || 'custom').toLowerCase();
    const fieldByProvider: Record<string, keyof AppSettings> = {
      custom: 'customModel',
      deepseek: 'deepseekModel',
      gemini: 'geminiModel',
      openai: 'chatgptModel',
      grok: 'grokModel',
      groq: 'groqModel',
    };
    return String(settings[fieldByProvider[p] || 'deepseekModel'] || '');
  };

  const handleCondenseLines = async () => {
    const items = segments
      .filter((s) => (s.translation || '').trim())
      .map((s) => {
        const dur = Math.max(0.5, s.endTime - s.startTime);
        return {
          id: s.id,
          source: s.text,
          full: s.translation,
          read: s.dubbingText || s.translation,
          budgetSyl: Math.max(3, Math.floor(dur * 4.5)),
        };
      });
    if (items.length === 0) return;
    setBusyOp('translate');
    setProgressLabel('Đang rút gọn câu thoại...');
    try {
      const res = await api.condenseLines({
        items,
        targetLang: settings.translateTargetLang || 'vi',
        provider: settings.translateProvider,
        model: getModelForProvider(settings.translateProvider),
      });
      let changed = 0;
      setSegments((prev) =>
        prev.map((s) => {
          const shortened = res.takes?.[s.id];
          if (shortened) {
            changed += 1;
            return {
              ...s,
              dubbingText: shortened,
              subtitleText: shortened,
            };
          }
          return s;
        }),
      );
      message.success(`Đã rút gọn ${changed} câu.`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Rút gọn thất bại');
    } finally {
      setBusyOp(null);
      setProgressLabel('');
    }
  };

  const handleAddOverlay = (type: 'text' | 'rect' | 'blur', blurStyle?: BlurStyle) => {
    const dur = mediaInfo?.duration || 30;
    const start = Math.max(0, Math.min(currentTime, Math.max(0, dur - 0.5)));
    const end = Math.min(dur, start + 5);
    const id = uid('ov');
    const nextLayer = overlays.length + 1;
    let item: OverlayItem;
    if (type === 'text') {
      item = {
        id,
        type: 'text',
        label: 'Lớp chữ',
        layer: nextLayer,
        startTime: start,
        endTime: end,
        x: 20,
        y: 12,
        width: 60,
        height: 12,
        visible: true,
        text: 'Nhập nội dung chữ',
        fontFamily: 'Manrope',
        fontSize: 32,
        fontColor: '#ffffff',
        opacity: 1,
        bgEnabled: true,
        backgroundColor: '#000000',
        bgOpacity: 0.5,
        bgRadius: 6,
        strokeEnabled: false,
        strokeColor: '#000000',
        strokeWidth: 15,
        shadowEnabled: false,
        shadowColor: '#000000',
        shadowBlur: 20,
      };
    } else if (type === 'rect') {
      item = {
        id,
        type: 'rect',
        label: 'Khối màu',
        layer: nextLayer,
        startTime: start,
        endTime: end,
        x: 25,
        y: 35,
        width: 50,
        height: 18,
        visible: true,
        color: '#10b981',
        opacity: 0.65,
        borderWidth: 2,
        borderColor: '#10b981',
      };
    } else {
      const style: BlurStyle = blurStyle || 'gaussian';
      const defaultOpacity = style === 'frostedGlass' ? 160 : style === 'blurStrip' ? 120 : 100;
      const defaultBand = style === 'removeSubtitle' ? 6 : 4;
      item = {
        id,
        type: 'blur',
        label: `Blur · ${style}`,
        layer: nextLayer,
        startTime: start,
        endTime: end,
        x: style === 'removeSubtitle' || style === 'blurStrip' ? 10 : style === 'removeLogo' ? 6 : 30,
        y: style === 'removeSubtitle' || style === 'blurStrip' ? 76 : style === 'removeLogo' ? 8 : 30,
        width: style === 'removeSubtitle' || style === 'blurStrip' ? 80 : style === 'removeLogo' ? 20 : 36,
        height: style === 'removeSubtitle' || style === 'blurStrip' ? 14 : style === 'removeLogo' ? 12 : 16,
        visible: true,
        blurStyle: style,
        blurOpacity: defaultOpacity,
        softness: 0.5,
        pixelSize: 16,
        stripDarkness: 35,
        frostGrain: 30,
        delogoBand: defaultBand,
      };
    }
    setOverlays((prev) => [...prev, item]);
    setSelectedOverlayId(id);
  };

  const handleAddImageOverlay = async () => {
    try {
      const res = await api.openMediaDialog();
      if (!res.filePath) return;
      const dur = mediaInfo?.duration || 30;
      const start = Math.max(0, Math.min(currentTime, Math.max(0, dur - 0.5)));
      const end = Math.min(dur, start + 5);
      const id = uid('ov');
      const item: OverlayItem = {
        id,
        type: 'image',
        label: baseName(res.filePath),
        layer: overlays.length + 1,
        startTime: start,
        endTime: end,
        x: 32,
        y: 25,
        width: 36,
        height: 36,
        visible: true,
        src: res.filePath,
        opacity: 1,
      };
      setOverlays((prev) => [...prev, item]);
      setSelectedOverlayId(id);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không chọn được ảnh');
    }
  };

  const handleInsertOcrOverlays = (
    text: string,
    roi: { x: number; y: number; width: number; height: number } | null,
    withBlur: boolean,
    timingRange?: { startTime: number; endTime: number } | null,
  ) => {
    const clean = text.trim();
    if (!clean) return;
    const dur = mediaInfo?.duration || 30;
    const start = timingRange
      ? Math.max(0, Math.min(Math.max(0, dur - 0.1), timingRange.startTime))
      : Math.max(0, Math.min(currentTime, Math.max(0, dur - 0.5)));
    const end = timingRange
      ? Math.max(start + 0.1, Math.min(dur, timingRange.endTime))
      : Math.min(dur, start + 5);
    const x = roi ? Math.max(0, Math.min(90, Number(roi.x.toFixed(2)))) : 20;
    const y = roi ? Math.max(0, Math.min(94, Number(roi.y.toFixed(2)))) : 12;
    const width = roi ? Math.max(10, Math.min(100 - x, Number(roi.width.toFixed(2)))) : 60;
    const height = roi ? Math.max(6, Math.min(100 - y, Number(roi.height.toFixed(2)))) : 12;
    const nextLayer = overlays.length + 1;

    const toAdd: OverlayItem[] = [];
    if (withBlur) {
      toAdd.push({
        id: uid('ov'),
        type: 'blur',
        label: 'OCR Blur',
        layer: nextLayer,
        startTime: start,
        endTime: end,
        x,
        y,
        width,
        height,
        visible: true,
        blurStyle: 'blurStrip',
        blurOpacity: 120,
        softness: 0.5,
        pixelSize: 16,
        stripDarkness: 35,
        frostGrain: 30,
        delogoBand: 4,
      });
    }

    const textId = uid('ov');
    const estimatedFont = Math.max(18, Math.min(44, Math.round(height * 1.9)));
    toAdd.push({
      id: textId,
      type: 'text',
      label: 'OCR Text',
      layer: nextLayer + (withBlur ? 1 : 0),
      startTime: start,
      endTime: end,
      x,
      y,
      width,
      height,
      visible: true,
      text: clean,
      fontFamily: 'Manrope',
      fontSize: estimatedFont,
      fontColor: '#ffffff',
      opacity: 1,
      bgEnabled: !withBlur,
      backgroundColor: '#000000',
      bgOpacity: 0.55,
      bgRadius: 6,
      strokeEnabled: withBlur,
      strokeColor: '#000000',
      strokeWidth: 15,
      shadowEnabled: false,
      shadowColor: '#000000',
      shadowBlur: 20,
    });

    setOverlays((prev) => [...prev, ...toAdd]);
    setSelectedOverlayId(textId);
  };

  const handleChangeOverlayImage = async (id: string) => {
    try {
      const res = await api.openMediaDialog();
      if (!res.filePath) return;
      setOverlays((prev) =>
        prev.map((o) =>
          o.id === id ? { ...o, src: res.filePath || o.src, label: baseName(res.filePath || '') } : o,
        ),
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Không đổi được ảnh');
    }
  };

  const handleUpdateOverlay = (id: string, patch: Partial<OverlayItem>) => {
    setOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)));
  };

  const handleMoveOverlayLayer = (id: string, direction: 'up' | 'down') => {
    setOverlays((prev) => {
      const sorted = [...prev].sort((a, b) => (a.layer || 1) - (b.layer || 1));
      const idx = sorted.findIndex((o) => o.id === id);
      if (idx < 0) return prev;
      const targetIdx = direction === 'up' ? idx + 1 : idx - 1;
      if (targetIdx < 0 || targetIdx >= sorted.length) return prev;
      const [moved] = sorted.splice(idx, 1);
      sorted.splice(targetIdx, 0, moved);
      return sorted.map((o, i) => ({ ...o, layer: i + 1 }));
    });
  };

  const handleDeleteOverlay = (id: string) => {
    setOverlays((prev) => {
      const remaining = prev
        .filter((o) => o.id !== id)
        .sort((a, b) => (a.layer || 1) - (b.layer || 1))
        .map((o, i) => ({ ...o, layer: i + 1 }));
      return remaining;
    });
    setSelectedOverlayId((prev) => (prev === id ? null : prev));
  };

  const handleDuplicateOverlay = (id: string) => {
    const src = overlays.find((o) => o.id === id);
    if (!src) return;
    const copyId = uid('ov');
    const copy: OverlayItem = {
      ...src,
      id: copyId,
      layer: overlays.length + 1,
      x: Math.min(95, src.x + 2),
      y: Math.min(95, src.y + 2),
    };
    setOverlays((prev) => [...prev, copy]);
    setSelectedOverlayId(copyId);
  };

  const handleStartExport = async (payload: Record<string, unknown>) => {
    const opId = uid('exp');
    activeOpIdRef.current = opId;
    setBusyOp('export');
    setExportProgress({ pct: 0, stage: 'Chuẩn bị...', fps: '', speed: '', encoder: '' });
    try {
      const composition =
        aspectRatio !== 'original' && mediaInfo && mediaInfo.width > 0 && mediaInfo.height > 0
          ? {
              previewRatio: aspectRatio,
              refCanvasWidth: mediaInfo.width,
              refCanvasHeight: mediaInfo.height,
            }
          : undefined;
      const res = await api.exportVideo({
        ...payload,
        composition,
        background: aspectRatio !== 'original' ? videoBackground : undefined,
        videoTransform,
        backgroundAudioPath: vocalSepState.enabled && vocalSepState.instrumentalPath ? vocalSepState.instrumentalPath : undefined,
        bgmPath: bgm.path || undefined,
        bgmVolume: bgm.volume,
        bgmLoop: bgm.loop,
        autoDucking: autoDucking.enabled,
        duckingStrength: autoDucking.strength,
        overlays,
        burnOverlays: payload.burnOverlays !== false,
        opId,
      });
      if (res.success && res.outputFilePath) {
        setLastExportedPath(res.outputFilePath);
        setExportOpen(false);
        const outPath = res.outputFilePath;
        notification.success({
          message: 'Xuất video thành công',
          description: outPath,
          placement: 'topRight',
          duration: 6,
          btn: (
            <Button
              type="primary"
              size="small"
              onClick={() => api.revealInExplorer(dirName(outPath) || outPath).catch(() => {})}
            >
              Mở thư mục
            </Button>
          ),
        });
      } else if (res.cancelled) {
        setExportOpen(false);
        notification.info({
          message: 'Đã hủy xuất video',
          placement: 'topRight',
          duration: 3,
        });
      } else {
        notification.error({
          message: 'Xuất video thất bại',
          description: 'Không nhận được file đầu ra từ backend.',
          placement: 'topRight',
          duration: 6,
        });
      }
    } catch (err) {
      notification.error({
        message: 'Xuất video thất bại',
        description: err instanceof Error ? err.message : 'Có lỗi xảy ra khi xuất video.',
        placement: 'topRight',
        duration: 6,
      });
    } finally {
      setBusyOp(null);
      setExportProgress(null);
    }
  };

  const handleRunPipeline = async () => {
    if (!videoPath) return;
    const opId = uid('pipe');
    activeOpIdRef.current = opId;
    clearTaskHideTimer();
    setBusyOp('pipeline');
    setProgressPct(5);
    setProgressLabel('Đang chạy pipeline toàn trình...');
    setTaskProgress({
      op: 'pipeline',
      title: 'Xử lý video',
      status: 'running',
      pct: 5,
      detail: 'Đang khởi chạy pipeline toàn trình...',
      steps: [
        { id: 'denoise', label: 'Tách & lọc âm thanh', status: 'active' },
        { id: 'asr', label: 'Nhận dạng giọng nói', status: 'pending' },
        { id: 'translate', label: 'Dịch thuật AI', status: 'pending' },
        { id: 'tts', label: 'Tạo giọng đọc TTS', status: 'pending' },
      ],
    });
    try {
      const analysisMode = getEffectiveAnalysisMode(settings, diarizationStatus);
      const res = await api.runPipeline({
        opId,
        videoPath,
        sourceLang: settings.translateSourceLang || 'auto',
        targetLang: settings.translateTargetLang || 'vi',
        transcribeEngine: settings.transcribeEngine || 'auto',
        analysisMode,
        enableDiarization: analysisMode === 'diarize',
        numSpeakers: Number(settings.diarizationNumSpeakers ?? -1),
        speakers,
        voiceAssignMode: settings.voiceAssignMode || 'single',
        defaultMaleVoice: settings.defaultMaleVoice,
        defaultFemaleVoice: settings.defaultFemaleVoice,
        preset: settings.translatePromptPreset || 'default',
        provider: settings.translateProvider || 'custom',
        model: getModelForProvider(settings.translateProvider),
        parallelJobs: settings.translateParallelJobs || 6,
        voiceId,
        ttsSpeed,
        fitMode,
        voiceRate: globalVoiceRate,
        videoVolume,
        ttsVolume,
        skipExport: true,
        initialSegments: segments.length > 0 ? segments : undefined,
      });
      if (Array.isArray(res.segments)) setSegments(res.segments);
      if (Array.isArray(res.speakers) && res.speakers.length > 0) setSpeakers(res.speakers);
      if (res.timingPlan) setTimingPlan(res.timingPlan);
      setTaskProgress((prev) =>
        prev && prev.op === 'pipeline'
          ? {
              ...prev,
              status: 'done',
              pct: 100,
              detail: res.outputFilePath
                ? 'Đã hoàn tất xuất video'
                : 'Đã hoàn tất tạo giọng TTS',
              steps: prev.steps.map((s) => ({ ...s, status: 'done' })),
            }
          : prev,
      );
      scheduleDismissTaskProgress(4500);
      if (res.outputFilePath) {
        setLastExportedPath(res.outputFilePath);
        message.success(`Hoàn tất! File xuất: ${res.outputFilePath}`);
      } else {
        message.success('Đã hoàn tất nhận dạng, dịch và tạo giọng TTS!');
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Pipeline thất bại';
      setTaskProgress((prev) =>
        prev && prev.op === 'pipeline'
          ? {
              ...prev,
              status: 'error',
              detail: errMsg,
              steps: prev.steps.map((s) =>
                s.status === 'active' ? { ...s, status: 'error' } : s,
              ),
            }
          : prev,
      );
      message.error(errMsg);
    } finally {
      setBusyOp(null);
      setProgressPct(0);
      setProgressLabel('');
    }
  };

  const handleCancelActive = async () => {
    const opId = activeOpIdRef.current;
    activeOpIdRef.current = '';
    if (!opId) return;
    if (busyOp === 'transcribe') await api.cancelTranscribe(opId).catch(() => {});
    else if (busyOp === 'translate') await api.cancelTranslate(opId).catch(() => {});
    else if (busyOp === 'tts') await api.cancelTts(opId).catch(() => {});
    else if (busyOp === 'export') await api.cancelExport(opId).catch(() => {});
    else if (busyOp === 'pipeline') await api.cancelPipeline(opId).catch(() => {});
    clearTaskHideTimer();
    setTaskProgress(null);
    setBusyOp(null);
  };

  const updateSegment = (id: string, patch: Partial<Segment>) => {
    setSegments((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addSegmentAt = (start: number) => {
    const seg: Segment = {
      id: uid('seg'),
      startTime: Number(start.toFixed(2)),
      endTime: Number((start + 2.5).toFixed(2)),
      text: '',
      translation: '',
    };
    setSegments((prev) => [...prev, seg].sort((a, b) => a.startTime - b.startTime));
    setSelectedId(seg.id);
  };

  const splitAtPlayhead = () => {
    const target = segments.find((s) => currentTime > s.startTime + 0.2 && currentTime < s.endTime - 0.2);
    if (!target) {
      message.info('Đặt playhead vào giữa một câu phụ đề để cắt.');
      return;
    }
    const splitT = Number(currentTime.toFixed(2));
    const right: Segment = {
      ...target,
      id: uid('seg'),
      startTime: splitT,
      audioPath: null,
      audioDuration: null,
    };
    setSegments((prev) =>
      prev
        .flatMap((s) => (s.id === target.id ? [{ ...s, endTime: splitT }, right] : [s]))
        .sort((a, b) => a.startTime - b.startTime),
    );
    setSelectedId(right.id);
  };

  const deleteSegment = useCallback(
    (id: string) => {
      setSegments((prev) => prev.filter((s) => s.id !== id));
      if (selectedId === id) setSelectedId(null);
    },
    [selectedId],
  );

  const trimSelectedLeft = useCallback(() => {
    if (!selectedId) return;
    setSegments((prev) =>
      prev.map((s) =>
        s.id === selectedId && currentTime > s.startTime && currentTime < s.endTime - 0.15
          ? { ...s, startTime: Number(currentTime.toFixed(2)) }
          : s,
      ),
    );
  }, [selectedId, currentTime]);

  const trimSelectedRight = useCallback(() => {
    if (!selectedId) return;
    setSegments((prev) =>
      prev.map((s) =>
        s.id === selectedId && currentTime > s.startTime + 0.15 && currentTime < s.endTime
          ? { ...s, endTime: Number(currentTime.toFixed(2)) }
          : s,
      ),
    );
  }, [selectedId, currentTime]);

  const duplicateSelected = useCallback(() => {
    if (!selectedId) return;
    setSegments((prev) => {
      const target = prev.find((s) => s.id === selectedId);
      if (!target) return prev;
      const dur = Math.max(0.5, target.endTime - target.startTime);
      const copy: Segment = {
        ...target,
        id: uid('seg'),
        startTime: Number(target.endTime.toFixed(2)),
        endTime: Number((target.endTime + dur).toFixed(2)),
        audioPath: null,
        audioDuration: null,
      };
      return [...prev, copy].sort((a, b) => a.startTime - b.startTime);
    });
  }, [selectedId]);

  const handleResetEdits = () => {
    if (!videoPath) return;
    setConfirmState({
      title: 'Đặt lại toàn bộ phụ đề?',
      content: 'Thao tác này sẽ xóa toàn bộ danh sách phụ đề hiện tại trên dự án.',
      okText: 'Xóa phụ đề',
      onConfirm: () => {
        setSegments([]);
        setSpeakers([]);
        setSelectedId(null);
        setTimingPlan(null);
        api
          .autoSaveProject(videoPath, {
            videoPath,
            segments: [],
            voiceId,
            ttsSpeed,
            fitMode,
            globalVoiceRate,
            videoVolume,
            ttsVolume,
          })
          .catch(() => {});
        message.success('Đã xóa toàn bộ phụ đề.');
      },
    });
  };

  const handleRevertAudio = () => {
    setConfirmState({
      title: 'Xóa toàn bộ audio TTS?',
      content: 'Phụ đề và bản dịch vẫn được giữ nguyên.',
      okText: 'Xóa audio',
      onConfirm: () => {
        setSegments((prev) => prev.map((s) => ({ ...s, audioPath: null, audioDuration: null })));
        setTimingPlan(null);
        message.success('Đã xóa toàn bộ audio TTS.');
      },
    });
  };

  const handleRevertTranslate = () => {
    setConfirmState({
      title: 'Hoàn tác bản dịch?',
      content: 'Tất cả bản dịch sẽ được xóa về phụ đề gốc.',
      okText: 'Hoàn tác',
      onConfirm: () => {
        setSegments((prev) =>
          prev.map((s) => ({ ...s, translation: '', subtitleText: '', dubbingText: '' })),
        );
        message.success('Đã xóa bản dịch.');
      },
    });
  };

  const handleImportSubtitlesFile = async (file: File) => {
    try {
      const txt = await file.text();
      const blocks = txt.replace(/\r/g, '').replace(/^WEBVTT[^\n]*\n+/i, '').trim().split(/\n{2,}/);
      const parseTs = (t: string) => {
        const parts = t.trim().replace(',', '.').split(':').map(Number);
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        return 0;
      };
      const imported: Segment[] = [];
      blocks.forEach((b, i) => {
        const lines = b.split('\n').filter(Boolean);
        const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
        if (timeLineIdx < 0) return;
        const [sRaw, eRaw] = lines[timeLineIdx].split('-->');
        const body = lines.slice(timeLineIdx + 1).join(' ').trim();
        if (!body) return;
        imported.push({
          id: uid('seg'),
          startTime: parseTs(sRaw),
          endTime: parseTs(eRaw),
          text: body,
          translation: '',
        });
      });
      if (imported.length === 0) {
        message.warning('Không đọc được câu phụ đề nào từ file.');
        return;
      }
      setSegments(imported);
      setSelectedId(imported[0]?.id || null);
      message.success(`Đã nhập ${imported.length} câu từ ${file.name}.`);
    } catch {
      message.error('Không đọc được file phụ đề.');
    }
  };

  const handleDownloadDiarizationModels = async (scope: 'gender' | 'all' = 'all') => {
    const opId = uid('diar_dl');
    setDiarizationDownload({ active: true, pct: 1, message: 'Đang kết nối...' });
    try {
      const res = await api.downloadDiarizationModels(opId, false, scope);
      setDiarizationStatus(res.status);
      setDiarizationDownload(null);
      message.success(
        scope === 'gender'
          ? 'Đã tải xong model phân biệt Nam / Nữ.'
          : 'Đã tải xong bộ model tách nhân vật & Nam / Nữ.',
      );
    } catch (err) {
      setDiarizationDownload(null);
      message.error(err instanceof Error ? err.message : 'Tải model thất bại');
    }
  };

  const handleDeleteDiarizationModels = async () => {
    try {
      const res = await api.deleteDiarizationModels();
      setDiarizationStatus(res.status);
      message.success(`Đã xóa model (${(res.freedBytes / (1024 * 1024)).toFixed(1)} MB).`);
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Xóa model thất bại');
    }
  };

  const handleDownloadVocalSepModel = async () => {
    const opId = uid('vsep_dl');
    setVocalSepDownload({ active: true, pct: 1, message: 'Đang kết nối...' });
    try {
      const res = await api.downloadVocalSepModel(opId, false);
      setVocalSepStatus(res.status);
      setVocalSepDownload(null);
      message.success('Đã tải xong model tách giọng UVR-MDX-NET.');
    } catch (err) {
      setVocalSepDownload(null);
      message.error(err instanceof Error ? err.message : 'Tải model thất bại');
    }
  };

  const handleDeleteVocalSepModel = async () => {
    try {
      const res = await api.deleteVocalSepModel();
      setVocalSepStatus(res.status);
      message.success('Đã xóa model tách giọng.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Xóa model thất bại');
    }
  };

  const handleDownloadWhisperModels = async () => {
    const opId = uid('whisper_dl');
    setWhisperDownload({ active: true, pct: 1, message: 'Đang kết nối...' });
    try {
      const res = await api.downloadWhisperModels(opId, false);
      setWhisperStatus(res.status);
      setWhisperDownload(null);
      message.success('Đã tải xong Whisper Turbo Offline.');
    } catch (err) {
      setWhisperDownload(null);
      message.error(err instanceof Error ? err.message : 'Tải Whisper Turbo thất bại');
    }
  };

  const handleDeleteWhisperModels = async () => {
    try {
      const res = await api.deleteWhisperModels();
      setWhisperStatus(res.status);
      message.success('Đã xóa model Whisper Turbo.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Xóa model thất bại');
    }
  };

  const handleRunVocalSep = async () => {
    if (!videoPath) return;
    const opId = uid('vsep');
    vocalSepOpIdRef.current = opId;
    setBusyOp('vocal_sep');
    setVocalSepProgress({ pct: 3, message: 'Đang bắt đầu tách giọng gốc...' });
    try {
      const res = await api.separateVocals({
        videoPath,
        mode: vocalSepState.mode,
        opId,
      });
      setVocalSepState((prev) => ({
        ...prev,
        enabled: true,
        instrumentalPath: res.instrumentalPath,
        vocalsPath: res.vocalsPath,
      }));
      setVocalSepProgress(null);
      message.success('Đã tách giọng gốc giữ nhạc nền & bật tự động.');
    } catch (err) {
      setVocalSepProgress(null);
      message.error(err instanceof Error ? err.message : 'Tách giọng thất bại');
    } finally {
      setBusyOp((cur) => (cur === 'vocal_sep' ? null : cur));
    }
  };

  const handleCancelVocalSep = async () => {
    if (vocalSepOpIdRef.current) {
      await api.cancelVocalSep(vocalSepOpIdRef.current).catch(() => {});
    }
  };

  const handlePickBgm = async () => {
    try {
      const res = await api.openMediaDialog();
      if (res.filePath) {
        setBgm((prev) => ({ ...prev, path: res.filePath || null }));
        message.success(`Đã chọn nhạc nền: ${baseName(res.filePath)}`);
      }
    } catch {
      message.warning('Không mở được hộp thoại chọn nhạc nền.');
    }
  };

  const handleAnalyzeSpeakers = async (mode: 'gender' | 'diarize' = 'diarize') => {
    if (!videoPath || segments.length === 0) return;
    const opId = uid('diar');
    activeOpIdRef.current = opId;
    clearTaskHideTimer();
    setBusyOp('diarize');
    const isGenderOnly = mode === 'gender';
    setTaskProgress({
      op: 'diarize',
      title: isGenderOnly ? 'Phân biệt Nam / Nữ' : 'Tách nhân vật & Nam / Nữ',
      status: 'running',
      pct: 10,
      detail: 'Đang chuẩn bị âm thanh 16kHz...',
      steps: isGenderOnly
        ? [
            { id: 'extract_audio', label: 'Tách âm thanh 16kHz', status: 'active' },
            { id: 'gender_classify', label: 'Phân biệt Nam / Nữ (ECAPA-TDNN v2)', status: 'pending' },
          ]
        : [
            { id: 'extract_audio', label: 'Tách âm thanh 16kHz', status: 'active' },
            { id: 'diarize', label: 'Tách người nói (sherpa-onnx)', status: 'pending' },
            { id: 'align', label: 'Khớp phụ đề', status: 'pending' },
            { id: 'gender_classify', label: 'Tổng hợp Nam / Nữ', status: 'pending' },
          ],
    });
    try {
      const res = await api.analyzeSpeakers({
        videoPath,
        mode,
        segments,
        existingSpeakers: speakers,
        numSpeakers: Number(settings.diarizationNumSpeakers ?? -1),
        threshold: Number(settings.diarizationThreshold ?? 0.5),
        opId,
      });
      const nextSegs = res.segments || segments;
      setSegments(nextSegs);
      if (mode === 'diarize') {
        setSpeakers(res.speakers || []);
      }
      const maleN = nextSegs.filter((s) => s.gender === 'nam').length;
      const femaleN = nextSegs.filter((s) => s.gender === 'nữ').length;
      const doneDetail = isGenderOnly
        ? `${maleN} câu nam · ${femaleN} câu nữ`
        : `Đã nhận diện ${res.speakers?.length || 0} nhân vật`;
      setTaskProgress((prev) =>
        prev && prev.op === 'diarize'
          ? {
              ...prev,
              status: 'done',
              pct: 100,
              detail: doneDetail,
              steps: prev.steps.map((s) => ({ ...s, status: 'done' })),
            }
          : prev,
      );
      scheduleDismissTaskProgress(4000);
      message.success(
        isGenderOnly
          ? `Hoàn tất phân giới tính: ${maleN} câu nam, ${femaleN} câu nữ.`
          : `Đã tách xong ${res.speakers?.length || 0} nhân vật.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Phân tích giọng nói thất bại';
      setTaskProgress((prev) =>
        prev && prev.op === 'diarize'
          ? {
              ...prev,
              status: 'error',
              detail: msg,
              steps: prev.steps.map((s) => (s.status === 'active' ? { ...s, status: 'error' } : s)),
            }
          : prev,
      );
      message.error(msg);
    } finally {
      setBusyOp(null);
    }
  };

  const handleUpdateSpeaker = (id: string, patch: Partial<SpeakerProfile>) => {
    setSpeakers((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const handleMergeSpeakers = (sourceId: string, targetId: string) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    setSegments((prev) =>
      prev.map((seg) => (seg.speakerId === sourceId ? { ...seg, speakerId: targetId } : seg)),
    );
    setSpeakers((prev) => prev.filter((s) => s.id !== sourceId));
    message.success('Đã gộp nhân vật.');
  };

  const handleDeleteSpeaker = (id: string) => {
    setSegments((prev) =>
      prev.map((seg) => (seg.speakerId === id ? { ...seg, speakerId: null, speakerMixed: false } : seg)),
    );
    setSpeakers((prev) => prev.filter((s) => s.id !== id));
  };

  const handleAddSpeaker = () => {
    setSpeakers((prev) => {
      const nextNum = prev.length + 1;
      let id = `spk_${nextNum}`;
      while (prev.some((s) => s.id === id)) {
        id = `spk_${Date.now().toString(36).slice(-4)}`;
      }
      return [
        ...prev,
        {
          id,
          name: `Nhân vật ${nextNum}`,
          gender: null,
          genderLocked: true,
          color: SPEAKER_PALETTE[prev.length % SPEAKER_PALETTE.length],
        },
      ];
    });
  };

  const handlePlaySpeakerSample = (spk: SpeakerProfile) => {
    if (typeof spk.sampleStart !== 'number' || typeof spk.sampleEnd !== 'number') return;
    if (sampleStopTimerRef.current) {
      window.clearTimeout(sampleStopTimerRef.current);
      sampleStopTimerRef.current = null;
    }
    const durMs = Math.max(400, Math.min(6000, (spk.sampleEnd - spk.sampleStart) * 1000));
    seekTo(spk.sampleStart);
    if (!isPlaying) {
      setPlayToggleSeq((n) => n + 1);
    }
    sampleStopTimerRef.current = window.setTimeout(() => {
      setPlayToggleSeq((n) => n + 1);
      sampleStopTimerRef.current = null;
    }, durMs);
  };

  const handleGenerateMissingTts = async () => {
    const missing = segments.filter((s) => !s.audioPath);
    if (missing.length === 0) {
      message.info('Tất cả câu đều đã có audio.');
      return;
    }
    const opId = uid('tts');
    activeOpIdRef.current = opId;
    setBusyOp('tts');
    setProgressPct(0);
    setProgressLabel(`Đang tạo giọng thiếu (${missing.length} câu)...`);
    const outDir = dataDir ? `${dataDir}\\tts` : dirName(videoPath) ? `${dirName(videoPath)}\\paselsub_tts` : '';
    setTaskProgress({
      op: 'tts',
      title: 'Tạo giọng đọc còn thiếu',
      status: 'running',
      pct: 8,
      detail: `Đang chuẩn bị câu thoại (${missing.length} câu)...`,
      steps: [
        { id: 'prepare', label: 'Chuẩn bị câu thoại', status: 'active', detail: `${missing.length} câu` },
        { id: 'tts', label: 'Tạo giọng đọc TTS', status: 'pending', detail: `0/${missing.length}` },
        { id: 'done', label: 'Áp dụng audio', status: 'pending' },
      ],
    });
    try {
      const resolvedMap = new Map<string, string>();
      missing.forEach((s) => {
        resolvedMap.set(String(s.id), resolveVoiceForSegment(s, speakers, settings, voiceId));
      });
      const vieneuMissing = missing.filter((s) => (resolvedMap.get(String(s.id)) || voiceId).startsWith('vieneu:'));
      const builtinMissing = missing.filter((s) => !(resolvedMap.get(String(s.id)) || voiceId).startsWith('vieneu:'));
      let done = 0;
      let created = 0;
      setTaskProgress((prev) =>
        prev && prev.op === 'tts'
          ? {
              ...prev,
              pct: 12,
              detail: `Đang tạo giọng thiếu (0/${missing.length})...`,
              steps: prev.steps.map((s) =>
                s.id === 'prepare'
                  ? { ...s, status: 'done' }
                  : s.id === 'tts'
                    ? { ...s, status: 'active', detail: `0/${missing.length}` }
                    : s,
              ),
            }
          : prev,
      );

      if (vieneuMissing.length > 0) {
        const items = vieneuMissing.map((s) => ({
          id: s.id,
          text: (s.dubbingText || s.translation || s.text || '.').trim() || '.',
          voiceId: resolvedMap.get(String(s.id)) || voiceId,
          destPath: outDir ? `${outDir}\\tts_${s.id}.wav` : `tts_${s.id}.wav`,
          speed: ttsSpeed,
          startTime: s.startTime,
          endTime: s.endTime,
        }));
        const res = await api.generateTtsBatch({
          opId,
          language: settings.translateTargetLang || 'vi',
          items,
        });
        const map = new Map(res.results.filter((r) => r.success).map((r) => [String(r.id), r]));
        created += map.size;
        setSegments((prev) =>
          prev.map((s) => {
            const r = map.get(String(s.id));
            return r ? { ...s, audioPath: r.outputPath, audioDuration: r.durationSeconds } : s;
          }),
        );
        done += vieneuMissing.length;
        const pctNow = Math.round(12 + (done / missing.length) * 82);
        setProgressPct((done / missing.length) * 100);
        setTaskProgress((prev) =>
          prev && prev.op === 'tts'
            ? {
                ...prev,
                pct: Math.min(96, Math.max(prev.pct, pctNow)),
                detail: `Đang tạo giọng thiếu (${done}/${missing.length})...`,
                steps: prev.steps.map((s) =>
                  s.id === 'tts' ? { ...s, status: 'active', detail: `${done}/${missing.length}` } : s,
                ),
              }
            : prev,
        );
      }

      if (builtinMissing.length > 0) {
        for (const s of builtinMissing) {
          if (activeOpIdRef.current !== opId) break;
          const txt = (s.dubbingText || s.translation || s.text || '').trim();
          if (txt) {
            const segVoice = resolvedMap.get(String(s.id)) || voiceId;
            const destPath = outDir ? `${outDir}\\tts_${s.id}.mp3` : undefined;
            const r = await api.generateTtsSingle({ text: txt, voiceId: segVoice, destPath, speed: ttsSpeed, opId });
            created += 1;
            setSegments((prev) =>
              prev.map((x) =>
                x.id === s.id ? { ...x, audioPath: r.outputPath, audioDuration: r.durationSeconds } : x,
              ),
            );
          }
          done += 1;
          const pctNow = Math.round(12 + (done / missing.length) * 82);
          setProgressPct((done / missing.length) * 100);
          setProgressLabel(`Đang tạo giọng thiếu ${done}/${missing.length}`);
          setTaskProgress((prev) =>
            prev && prev.op === 'tts'
              ? {
                  ...prev,
                  pct: Math.min(96, Math.max(prev.pct, pctNow)),
                  detail: `Đang tạo giọng thiếu (${done}/${missing.length})...`,
                  steps: prev.steps.map((st) =>
                    st.id === 'tts' ? { ...st, status: 'active', detail: `${done}/${missing.length}` } : st,
                  ),
                }
              : prev,
          );
        }
      }
      setTaskProgress((prev) =>
        prev && prev.op === 'tts'
          ? {
              ...prev,
              status: 'done',
              pct: 100,
              detail: `Đã tạo xong ${created}/${missing.length} câu`,
              steps: prev.steps.map((st) => ({
                ...st,
                status: 'done',
                detail: st.id === 'done' ? `${created}/${missing.length} câu` : st.detail,
              })),
            }
          : prev,
      );
      scheduleDismissTaskProgress(4000);
      message.success('Đã tạo xong audio còn thiếu.');
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Tạo giọng thiếu thất bại';
      setTaskProgress((prev) =>
        prev && prev.op === 'tts'
          ? {
              ...prev,
              status: 'error',
              detail: errMsg,
              steps: prev.steps.map((st) =>
                st.status === 'active' ? { ...st, status: 'error' } : st,
              ),
            }
          : prev,
      );
      message.error(errMsg);
    } finally {
      setBusyOp(null);
      setProgressPct(0);
      setProgressLabel('');
    }
  };

  const handleMarqueeSelect = (segIds: string[], ovIds: string[]) => {
    setSelectedSegmentIds(segIds);
    setSelectedOverlayIds(ovIds);
    if (ovIds.length > 0 && segIds.length === 0) {
      setSelectedOverlayId(ovIds[0]);
      setSelectedId(null);
    } else if (segIds.length > 0 && ovIds.length === 0) {
      setSelectedId(segIds[0]);
      setSelectedOverlayId(null);
    } else if (ovIds.length > 0) {
      setSelectedOverlayId(ovIds[0]);
      setSelectedId(segIds[0] || null);
    } else {
      setSelectedId(null);
      setSelectedOverlayId(null);
    }
  };

  const handleDeleteSelectedItems = () => {
    const segSet = new Set(selectedSegmentIds);
    const ovSet = new Set(selectedOverlayIds);
    if (segSet.size === 0 && ovSet.size === 0) {
      if (selectedOverlayId) {
        handleDeleteOverlay(selectedOverlayId);
        return;
      }
      if (selectedId) {
        deleteSegment(selectedId);
      }
      return;
    }
    if (ovSet.size > 0) {
      setOverlays((prev) =>
        prev
          .filter((o) => !ovSet.has(o.id))
          .sort((a, b) => (a.layer || 1) - (b.layer || 1))
          .map((o, i) => ({ ...o, layer: i + 1 })),
      );
      setSelectedOverlayId(null);
      setSelectedOverlayIds([]);
    }
    if (segSet.size > 0) {
      setSegments((prev) => prev.filter((s) => !segSet.has(s.id)));
      setSelectedId(null);
      setSelectedSegmentIds([]);
    }
  };

  // Global studio hotkeys: Space, S, Delete, ArrowLeft/Right
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (activeView !== 'transcript') return;
      if (e.code === 'Space' && videoPath) {
        e.preventDefault();
        setPlayToggleSeq((n) => n + 1);
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        splitAtPlayhead();
      } else if (e.key === 'Delete') {
        if (
          selectedSegmentIds.length > 0 ||
          selectedOverlayIds.length > 0 ||
          selectedOverlayId ||
          selectedId
        ) {
          e.preventDefault();
          handleDeleteSelectedItems();
        }
      } else if (e.key === 'ArrowLeft' && videoPath) {
        e.preventDefault();
        seekTo(Math.max(0, currentTime - 1));
      } else if (e.key === 'ArrowRight' && videoPath) {
        e.preventDefault();
        seekTo(Math.min(mediaInfo?.duration || currentTime + 1, currentTime + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  return (
    <div className="app-layout">
      <TopBar
        activeView={activeView}
        onChangeView={setActiveView}
        videoPath={videoPath}
        duration={mediaInfo?.duration || 0}
        wsConnected={wsConnected}
        onImportVideo={handleImportVideo}
        onCloseVideo={() => {
          setVideoPath('');
          setMediaInfo(null);
          setSegments([]);
          setSpeakers([]);
          setSelectedId(null);
          setTimingPlan(null);
        }}
        onResetEdits={handleResetEdits}
        onSaveProject={handleSaveProject}
        onExportSubs={handleExportSubs}
        onOpenExport={(scope = 'current') => {
          setBatchExportMode(scope === 'all' && batchSession.active && batchSession.videos.length > 0);
          setExportOpen(true);
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenLogs={() => setLogDrawerOpen(true)}
        hasSegments={segments.length > 0}
        batchActive={batchSession.active}
        batchCount={batchSession.videos.length}
        batchIndex={activeBatchIndex}
      />

      {activeView === 'transcript' && (
        <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex overflow-hidden gap-[8px] pt-[8px] px-[8px]">
            <LeftPanel
              settings={settings}
              videoPath={videoPath}
              hasSegments={segments.length > 0}
              speakers={speakers}
              voices={voices}
              diarizationStatus={diarizationStatus}
              whisperStatus={whisperStatus}
              selectedVoice={selectedVoice}
              voiceId={voiceId}
              ttsSpeed={ttsSpeed}
              fitMode={fitMode}
              fitRecheck={fitRecheck}
              globalVoiceRate={globalVoiceRate}
              videoVolume={videoVolume}
              ttsVolume={ttsVolume}
              timingPlan={timingPlan}
              busyOp={busyOp}
              progressPct={progressPct}
              progressLabel={progressLabel}
              providerModelsMap={providerModelsMap}
              fetchingModels={fetchingModels}
              onUpdateSetting={updateSetting}
              onChangeTtsSpeed={(v) => {
                setTtsSpeed(v);
                updateSetting({ defaultTtsSpeed: v });
              }}
              onChangeFitMode={(m) => {
                setFitMode(m);
                updateSetting({ ttsFitMode: m });
              }}
              onChangeFitRecheck={setFitRecheck}
              onChangeGlobalVoiceRate={setGlobalVoiceRate}
              onOpenVoicePicker={() => {
                setVoicePickerTarget({ kind: 'default', initialGender: 'all', title: 'Chọn giọng đọc' });
                setVoicePickerOpen(true);
              }}
              onPickGenderVoice={(gender) => {
                setVoicePickerTarget({
                  kind: gender,
                  initialGender: gender,
                  title: gender === 'male' ? 'Chọn giọng Nam mặc định' : 'Chọn giọng Nữ mặc định',
                });
                setVoicePickerOpen(true);
              }}
              onOpenSettings={() => setSettingsOpen(true)}
              onAnalyzeSpeakers={handleAnalyzeSpeakers}
              onTranscribe={handleTranscribe}
              onTranslate={handleTranslate}
              onOpenGlossary={(t = 'glossary') => {
                setGlossaryModalTab(t);
                setGlossaryModalOpen(true);
              }}
              glossaryCount={glossary.length + (settings.globalGlossary?.length || 0)}
              bibleCount={loreBible?.entities?.length || 0}
              onFetchModels={handleFetchModels}
              onGenerateTtsAll={handleGenerateTtsAll}
              onComputeTiming={handleComputeTiming}
              onVerifyFit={handleVerifyFit}
              onRunPipeline={handleRunPipeline}
              onCancelActive={handleCancelActive}
              onRevertAudio={handleRevertAudio}
              onRevertTranslate={handleRevertTranslate}
              onRevertTranscript={handleResetEdits}
              batchActive={batchSession.active}
              batchCount={batchSession.videos.length}
              onBatchRunOp={(op) => startBatchQueue(op)}
              vocalSepStatus={vocalSepStatus}
              vocalSepState={vocalSepState}
              vocalSepBusy={busyOp === 'vocal_sep'}
              vocalSepPct={vocalSepProgress?.pct || 0}
              vocalSepMessage={vocalSepProgress?.message || ''}
              bgm={bgm}
              autoDucking={autoDucking}
              onChangeVocalSep={(patch) => setVocalSepState((prev) => ({ ...prev, ...patch }))}
              onRunVocalSep={handleRunVocalSep}
              onCancelVocalSep={handleCancelVocalSep}
              onPickBgm={handlePickBgm}
              onChangeBgm={(patch) => setBgm((prev) => ({ ...prev, ...patch }))}
              onChangeAutoDucking={(patch) => setAutoDucking((prev) => ({ ...prev, ...patch }))}
            />

            <PreviewCanvas
              videoPath={videoPath}
              mediaInfo={mediaInfo}
              segments={segments}
              currentTime={currentTime}
              isPlaying={isPlaying}
              showSubtitles={showSubtitles}
              videoVolume={videoVolume}
              ttsVolume={ttsVolume}
              muteTts={muteTts}
              playbackRate={playbackRate}
              aspectRatio={aspectRatio}
              onChangeAspectRatio={setAspectRatio}
              videoTransform={videoTransform}
              videoBackground={videoBackground}
              colorPresets={colorPresets}
              vocalSepState={vocalSepState}
              bgm={bgm}
              autoDucking={autoDucking}
              onTimeUpdate={setCurrentTime}
              onPlayStateChange={setIsPlaying}
              onDurationDetected={(dur) => {
                setMediaInfo((prev) => (prev ? { ...prev, duration: dur } : prev));
              }}
              onImportVideo={handleImportVideo}
              onAddSegmentAtCurrent={() => addSegmentAt(currentTime)}
              onUpdateSubtitlePosition={(subX, subY) => {
                setSegments((prev) => prev.map((s) => ({ ...s, subX, subY })));
              }}
              overlays={overlays}
              selectedOverlayId={selectedOverlayId}
              onSelectOverlay={setSelectedOverlayId}
              onAddOverlay={handleAddOverlay}
              onAddImageOverlay={handleAddImageOverlay}
              onUpdateOverlay={handleUpdateOverlay}
              ocr={ocr}
              onRegisterOcrFullFrame={(fn) => {
                ocrFullFrameRef.current = fn;
              }}
              taskProgress={taskProgress}
              onDismissTaskProgress={() => {
                clearTaskHideTimer();
                setTaskProgress(null);
              }}
              seekRequest={seekRequest}
              playToggleSeq={playToggleSeq}
              batchIsSample={batchSampleIsCurrent}
              batchSwitchingPath={batchSwitchingPath}
              batchItemStatus={batchActiveItemStatus}
            />

            <RightPanel
              segments={segments}
              selectedId={selectedId}
              currentTime={currentTime}
              speakers={speakers}
              voices={voices}
              diarizationStatus={diarizationStatus}
              defaultMaleVoice={settings.defaultMaleVoice}
              defaultFemaleVoice={settings.defaultFemaleVoice}
              defaultVoiceId={voiceId}
              busyAnalyzingSpeakers={busyOp === 'diarize'}
              hasVideo={Boolean(videoPath)}
              onAnalyzeSpeakers={handleAnalyzeSpeakers}
              onOpenSettings={() => setSettingsOpen(true)}
              onUpdateSpeaker={handleUpdateSpeaker}
              onMergeSpeakers={handleMergeSpeakers}
              onDeleteSpeaker={handleDeleteSpeaker}
              onAddSpeaker={handleAddSpeaker}
              onPickSpeakerVoice={(spk) => {
                setVoicePickerTarget({
                  kind: 'speaker',
                  speakerId: spk.id,
                  initialGender: spk.gender === 'nam' ? 'male' : spk.gender === 'nữ' ? 'female' : 'all',
                  title: `Chọn giọng cho ${spk.name}`,
                });
                setVoicePickerOpen(true);
              }}
              onPlaySpeakerSample={handlePlaySpeakerSample}
              onSelect={(id) => {
              setSelectedId(id);
              setSelectedSegmentIds([id]);
              setSelectedOverlayIds([]);
              setSelectedOverlayId(null);
            }}
              onSeek={seekTo}
              onUpdateSegment={updateSegment}
              onBulkUpdateSegments={setSegments}
              onDeleteSegment={deleteSegment}
              onAddSegment={() => addSegmentAt(currentTime)}
              onGenerateSingleTts={handleGenerateSingleTts}
              onCondenseLines={handleCondenseLines}
              busySegId={busySegId}
              onTranslateMissing={handleTranslate}
              onGenerateMissingTts={handleGenerateMissingTts}
              onImportSubtitlesFile={handleImportSubtitlesFile}
              onOpenShortcuts={() => setShortcutHelpOpen(true)}
              overlays={overlays}
              videoDuration={mediaInfo?.duration || 0}
              selectedOverlayId={selectedOverlayId}
              onSelectOverlay={setSelectedOverlayId}
              onUpdateOverlay={handleUpdateOverlay}
              onMoveOverlayLayer={handleMoveOverlayLayer}
              onDeleteOverlay={handleDeleteOverlay}
              onDuplicateOverlay={handleDuplicateOverlay}
              onChangeOverlayImage={handleChangeOverlayImage}
              ocr={ocr}
              onInsertOcrOverlays={handleInsertOcrOverlays}
              onScanFullFrameOcr={() => ocrFullFrameRef.current?.()}
              aspectRatio={aspectRatio}
              colorPresets={colorPresets}
              videoTransform={videoTransform}
              videoBackground={videoBackground}
              onChangeVideoTransform={(patch) => setVideoTransform((prev) => ({ ...prev, ...patch }))}
              onChangeVideoBackground={(patch) => setVideoBackground((prev) => ({ ...prev, ...patch }))}
              onResetVideoTransform={() => setVideoTransform(DEFAULT_VIDEO_TRANSFORM)}
            />
          </div>

          <TimelinePanel
            segments={segments}
            duration={mediaInfo?.duration || 0}
            currentTime={currentTime}
            isPlaying={isPlaying}
            showSubtitles={showSubtitles}
            playbackRate={playbackRate}
            videoVolume={videoVolume}
            ttsVolume={ttsVolume}
            muteTts={muteTts}
            selectedId={selectedId}
            speakers={speakers}
            voiceAnalysisMode={
              settings.voiceAnalysisMode || (settings.diarizationEnabled ? 'diarize' : 'off')
            }
            overlays={overlays}
            selectedOverlayId={selectedOverlayId}
            onSelectOverlay={(id) => {
              setSelectedOverlayId(id);
              setSelectedOverlayIds(id ? [id] : []);
              setSelectedSegmentIds([]);
            }}
            onUpdateOverlay={handleUpdateOverlay}
            selectedSegmentIds={selectedSegmentIds}
            selectedOverlayIds={selectedOverlayIds}
            onMarqueeSelect={handleMarqueeSelect}
            onTogglePlay={() => setPlayToggleSeq((n) => n + 1)}
            onToggleSubtitles={() => setShowSubtitles((v) => !v)}
            onToggleMuteTts={() => setMuteTts((v) => !v)}
            onChangePlaybackRate={setPlaybackRate}
            onChangeVideoVolume={(v) => {
              setVideoVolume(v);
              updateSetting({ videoVolume: v });
            }}
            onChangeTtsVolume={(v) => {
              setTtsVolume(v);
              updateSetting({ ttsVolume: v });
            }}
            onSelect={(id) => {
              setSelectedId(id);
              setSelectedSegmentIds([id]);
              setSelectedOverlayIds([]);
              setSelectedOverlayId(null);
            }}
            onSeek={seekTo}
            onAddAtPlayhead={() => addSegmentAt(currentTime)}
            onSplitAtPlayhead={splitAtPlayhead}
            onTrimLeft={trimSelectedLeft}
            onTrimRight={trimSelectedRight}
            onDuplicateSelected={duplicateSelected}
            onDeleteSelected={handleDeleteSelectedItems}
            batchActive={batchSession.active}
            batchMode={batchSession.mode}
            batchSamplePath={batchSession.samplePath}
            batchVideos={batchSession.videos}
            batchStatuses={batchStatuses}
            batchQueue={batchQueue}
            batchSwitchingPath={batchSwitchingPath}
            activeVideoPath={videoPath}
            onToggleBatch={handleToggleBatch}
            onChangeBatchMode={handleChangeBatchMode}
            onBatchAddVideos={handleBatchAddVideos}
            onBatchSelectVideo={handleBatchSelectVideo}
            onBatchRemoveVideo={handleBatchRemoveVideo}
            onBatchSetSample={handleBatchSetSample}
            onBatchRelinkVideo={handleBatchRelinkVideo}
          />
        </main>
      )}

      {activeView === 'voices' && (
        <VoicesView
          voices={voices}
          favorites={favorites}
          selectedVoiceId={voiceId}
          onSelectVoice={(vId) => {
            setVoiceId(vId);
            updateSetting({ defaultTtsVoice: vId });
          }}
          onToggleFavorite={handleToggleFavorite}
          onVoicesChanged={loadVoices}
        />
      )}

      {activeView === 'generate' && (
        <GenerateView
          selectedVoice={selectedVoice}
          voiceId={voiceId}
          speed={ttsSpeed}
          outputDir={settings.voiceGenOutputDir || ''}
          voices={voices}
          favorites={favorites}
          onToggleFavorite={handleToggleFavorite}
          onChangeSpeed={(v) => {
            setTtsSpeed(v);
            updateSetting({ defaultTtsSpeed: v });
          }}
          onChangeOutputDir={(dir) => {
            updateSetting({ voiceGenOutputDir: dir });
          }}
          onOpenVoicePicker={() => {
            setVoicePickerTarget({ kind: 'default', initialGender: 'all', title: 'Chọn giọng đọc' });
            setVoicePickerOpen(true);
          }}
        />
      )}

      <VoicePickerModal
        open={voicePickerOpen}
        voices={voices}
        favorites={favorites}
        selectedVoiceId={
          voicePickerTarget.kind === 'male'
            ? settings.defaultMaleVoice || ''
            : voicePickerTarget.kind === 'female'
              ? settings.defaultFemaleVoice || ''
              : voicePickerTarget.kind === 'speaker'
                ? speakers.find((s) => s.id === voicePickerTarget.speakerId)?.voiceId || ''
                : voiceId
        }
        title={voicePickerTarget.title}
        initialGender={voicePickerTarget.initialGender}
        onSelect={(vId) => {
          if (voicePickerTarget.kind === 'male') {
            updateSetting({ defaultMaleVoice: vId });
          } else if (voicePickerTarget.kind === 'female') {
            updateSetting({ defaultFemaleVoice: vId });
          } else if (voicePickerTarget.kind === 'speaker' && voicePickerTarget.speakerId) {
            handleUpdateSpeaker(voicePickerTarget.speakerId, { voiceId: vId });
          } else {
            setVoiceId(vId);
            updateSetting({ defaultTtsVoice: vId });
          }
        }}
        onToggleFavorite={handleToggleFavorite}
        onClose={() => setVoicePickerOpen(false)}
      />

      <ExportModal
        open={exportOpen}
        onClose={() => {
          setExportOpen(false);
          setBatchExportMode(false);
        }}
        onOpenModal={() => setExportOpen(true)}
        sourceVideo={videoPath}
        segments={segments}
        fitMode={fitMode}
        globalVoiceRate={globalVoiceRate}
        videoVolume={videoVolume}
        ttsVolume={ttsVolume}
        aspectRatio={aspectRatio}
        exportProgress={exportProgress}
        exporting={busyOp === 'export'}
        onStartExport={handleStartExport}
        onCancelExport={handleCancelActive}
        lastExportedPath={lastExportedPath}
        batchCount={batchExportMode ? batchSession.videos.length : 0}
        onStartBatchExport={(opts) => {
          setExportOpen(false);
          setBatchExportMode(false);
          startBatchQueue('export', { exportOptions: opts });
        }}
      />

      <BatchQueueModal
        open={batchQueueModalOpen}
        queue={batchQueue}
        onCloseModal={() => setBatchQueueModalOpen(false)}
        onOpenModal={() => setBatchQueueModalOpen(true)}
        onCancelQueue={handleCancelBatchQueue}
        onResumeQueue={handleResumeBatchQueue}
        onRetryItem={handleRetryBatchItem}
      />

      <Modal
        title="Khôi phục batch trước?"
        open={batchRestoreOpen}
        onCancel={() => setBatchRestoreOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setBatchRestoreOpen(false)}>
            Hủy
          </Button>,
          <Button
            key="new"
            onClick={() => {
              setBatchRestoreOpen(false);
              const initialVideos = videoPathRef.current
                ? [{ path: videoPathRef.current, addedAt: Date.now() }]
                : [];
              persistBatchSession(
                {
                  ...emptyBatchSession(),
                  active: true,
                  samplePath: videoPathRef.current || null,
                  videos: initialVideos,
                },
                true,
              );
              if (initialVideos.length > 0) {
                refreshBatchStatuses(initialVideos.map((v) => v.path), true);
              }
            }}
          >
            Tạo batch mới
          </Button>,
          <Button
            key="restore"
            type="primary"
            onClick={() => {
              setBatchRestoreOpen(false);
              const cur = batchSessionRef.current;
              persistBatchSession({ ...cur, active: true }, true);
              refreshBatchStatuses(cur.videos.map((v) => v.path), true);
            }}
          >
            Khôi phục ({batchSession.videos.length})
          </Button>,
        ]}
      >
        <p style={{ margin: 0, color: 'var(--ink-2)', fontSize: 13 }}>
          Có batch trước với {batchSession.videos.length} video. Khôi phục để dùng tiếp, hay tạo batch mới?
        </p>
      </Modal>

      <Modal
        title="Chọn video mẫu"
        open={batchSamplePickerOpen}
        onCancel={() => setBatchSamplePickerOpen(false)}
        onOk={() => {
          setBatchSamplePickerOpen(false);
          if (batchSampleChoice) {
            handleBatchSetSample(batchSampleChoice);
          }
        }}
        okText="Áp dụng chế độ Video mẫu"
        cancelText="Hủy"
      >
        <p style={{ margin: '0 0 10px', color: 'var(--ink-2)', fontSize: 12.5 }}>
          Mọi thiết lập giọng đọc, tốc độ, âm lượng, tỷ lệ khung hình và kiểu phụ đề của video mẫu sẽ tự áp dụng khi chuyển video hoặc chạy hàng loạt.
        </p>
        <Select
          style={{ width: '100%' }}
          value={batchSampleChoice}
          onChange={setBatchSampleChoice}
          options={batchSession.videos.map((v) => ({
            value: v.path,
            label: baseName(v.path),
          }))}
        />
      </Modal>

      <Modal
        title="Thêm nhiều đường dẫn video (mỗi dòng 1 file)"
        open={batchAddManualOpen}
        onCancel={() => setBatchAddManualOpen(false)}
        onOk={async () => {
          const lines = batchAddManualInput
            .split(/\r?\n/)
            .map((l) => l.trim().replace(/^"|"$/g, ''))
            .filter(Boolean);
          setBatchAddManualOpen(false);
          if (lines.length > 0) await addBatchPaths(lines);
        }}
        okText="Thêm vào batch"
        cancelText="Hủy"
      >
        <Input.TextArea
          rows={5}
          placeholder={'D:\\videos\\ep01.mp4\nD:\\videos\\ep02.mp4'}
          value={batchAddManualInput}
          onChange={(e) => setBatchAddManualInput(e.target.value)}
        />
      </Modal>

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        voices={voices}
        diarizationStatus={diarizationStatus}
        diarizationDownload={diarizationDownload}
        onDownloadDiarizationModels={handleDownloadDiarizationModels}
        onDeleteDiarizationModels={handleDeleteDiarizationModels}
        onRefreshDiarizationStatus={refreshDiarizationStatus}
        vocalSepStatus={vocalSepStatus}
        vocalSepDownload={vocalSepDownload}
        onDownloadVocalSepModel={handleDownloadVocalSepModel}
        onDeleteVocalSepModel={handleDeleteVocalSepModel}
        onRefreshVocalSepStatus={refreshVocalSepStatus}
        whisperStatus={whisperStatus}
        whisperDownload={whisperDownload}
        onDownloadWhisperModels={handleDownloadWhisperModels}
        onDeleteWhisperModels={handleDeleteWhisperModels}
        onRefreshWhisperStatus={refreshWhisperStatus}
        onPickGenderVoice={(gender) => {
          setVoicePickerTarget({
            kind: gender,
            initialGender: gender,
            title: gender === 'male' ? 'Chọn giọng Nam mặc định' : 'Chọn giọng Nữ mặc định',
          });
          setVoicePickerOpen(true);
        }}
        onSaved={setSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <ShortcutHelpModal
        open={shortcutHelpOpen}
        onClose={() => setShortcutHelpOpen(false)}
      />

      <GlossaryBibleModal
        open={glossaryModalOpen}
        initialTab={glossaryModalTab}
        projectGlossary={glossary}
        globalGlossary={settings.globalGlossary || []}
        bible={loreBible}
        builtinPresets={builtinPresets}
        customPrompts={settings.translatePrompts || {}}
        onChangeProjectGlossary={setGlossary}
        onSaveGlobalGlossary={(next) => updateSetting({ globalGlossary: next })}
        onChangeBible={setLoreBible}
        onSaveCustomPrompts={(next, selectKey) => {
          updateSetting(
            selectKey
              ? { translatePrompts: next, translatePromptPreset: selectKey }
              : { translatePrompts: next },
          );
        }}
        onClose={() => setGlossaryModalOpen(false)}
      />

      <LogDrawer
        open={logDrawerOpen}
        onClose={() => setLogDrawerOpen(false)}
        logs={logs}
        onClear={() => setLogs([])}
      />

      <Modal
        title={confirmState?.title}
        open={Boolean(confirmState)}
        onCancel={() => setConfirmState(null)}
        onOk={() => {
          const fn = confirmState?.onConfirm;
          setConfirmState(null);
          fn?.();
        }}
        okText={confirmState?.okText || 'Xác nhận'}
        okButtonProps={{ danger: true }}
        cancelText="Hủy"
      >
        <p style={{ margin: 0, color: 'var(--ink-2)', fontSize: 13 }}>{confirmState?.content}</p>
      </Modal>

      <Modal
        title="Nhập đường dẫn video cục bộ"
        open={manualPathOpen}
        onCancel={() => setManualPathOpen(false)}
        onOk={async () => {
          if (manualPathInput.trim()) {
            setManualPathOpen(false);
            await openVideoPath(manualPathInput.trim());
          }
        }}
        okText="Mở video"
        cancelText="Hủy"
      >
        <Input
          placeholder="D:\videos\sample.mp4"
          value={manualPathInput}
          onChange={(e) => setManualPathInput(e.target.value)}
          onPressEnter={async () => {
            if (manualPathInput.trim()) {
              setManualPathOpen(false);
              await openVideoPath(manualPathInput.trim());
            }
          }}
        />
      </Modal>

      <StartupScreen
        visible={bootState.visible}
        exiting={bootState.exiting}
        pct={bootState.pct}
        label={bootState.label}
        hint={bootState.hint}
        error={bootState.error}
        onRetry={runBootstrap}
      />
    </div>
  );
}
