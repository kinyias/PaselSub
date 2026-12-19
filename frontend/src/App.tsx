import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Modal, message, notification } from 'antd';
import { api } from './api';
import { ExportModal } from './components/ExportModal';
import { GenerateView } from './components/GenerateView';
import { LeftPanel } from './components/LeftPanel';
import { LogDrawer } from './components/LogDrawer';
import { PreviewCanvas } from './components/PreviewCanvas';
import { RightPanel } from './components/RightPanel';
import { SettingsModal } from './components/SettingsModal';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import { TimelinePanel } from './components/TimelinePanel';
import { TopBar } from './components/TopBar';
import { VoicePickerModal } from './components/VoicePickerModal';
import { VoicesView } from './components/VoicesView';
import type {
  AppSettings,
  AspectRatioOption,
  LogEntry,
  MediaInfo,
  Segment,
  TaskProgressState,
  TimingPlan,
  ViewMode,
  VoiceItem,
  WsEvent,
} from './types';
import { useBackendWs } from './useBackendWs';
import { dirName, exportSubtitlesText, uid } from './utils';

export default function App() {
  const [activeView, setActiveView] = useState<ViewMode>('transcript');
  const [settings, setSettings] = useState<AppSettings>({});
  const [voices, setVoices] = useState<VoiceItem[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [providerModelsMap, setProviderModelsMap] = useState<Record<string, Array<{ value: string; label: string }>>>({});
  const [fetchingModels, setFetchingModels] = useState(false);

  // Project state
  const [videoPath, setVideoPath] = useState('');
  const [dataDir, setDataDir] = useState('');
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [seekRequest, setSeekRequest] = useState<{ time: number; seq: number } | null>(null);
  const [aspectRatio, setAspectRatio] = useState<AspectRatioOption>('original');
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [playToggleSeq, setPlayToggleSeq] = useState(0);

  // Dubbing state
  const [voiceId, setVoiceId] = useState('bv:vi_female_huong');
  const [ttsSpeed, setTtsSpeed] = useState(1.0);
  const [fitMode, setFitMode] = useState<'natural_flow' | 'speed_up_tts' | 'stretch_video'>('natural_flow');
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
            if (!prev || prev.op !== 'pipeline') return prev;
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

  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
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
      .catch(() => {});
    loadVoices();
  }, [loadVoices]);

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
          setSelectedId(loaded[0]?.id || null);
          if (typeof pd.voiceId === 'string' && pd.voiceId) setVoiceId(pd.voiceId);
          if (typeof pd.ttsSpeed === 'number') setTtsSpeed(pd.ttsSpeed);
          if (pd.fitMode === 'natural_flow' || pd.fitMode === 'speed_up_tts' || pd.fitMode === 'stretch_video') {
            setFitMode(pd.fitMode);
          }
          if (typeof pd.globalVoiceRate === 'number') setGlobalVoiceRate(pd.globalVoiceRate);
          if (typeof pd.videoVolume === 'number') setVideoVolume(pd.videoVolume);
          if (typeof pd.ttsVolume === 'number') setTtsVolume(pd.ttsVolume);
          message.success(`Đã mở lại dự án (${loaded.length} câu phụ đề).`);
        } else {
          setSegments([]);
          setSelectedId(null);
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
    if (!videoPath || segments.length === 0) return;
    const timer = window.setTimeout(() => {
      api
        .autoSaveProject(videoPath, {
          videoPath,
          segments,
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
  }, [videoPath, segments, voiceId, ttsSpeed, fitMode, globalVoiceRate, videoVolume, ttsVolume]);

  const handleExportSubs = async (format: 'srt' | 'vtt', lang: 'translation' | 'original') => {
    if (segments.length === 0) return;
    const text = exportSubtitlesText(segments, format, lang);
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
      const res = await api.transcribeVideo({
        videoPath,
        sourceLang: settings.translateSourceLang || 'auto',
        targetLang: settings.translateTargetLang || 'vi',
        transcribeEngine: settings.transcribeEngine || 'auto',
        opId,
      });
      const norm: Segment[] = (res || []).map((s, i) => ({
        id: String(s.id || i + 1),
        startTime: Number(s.startTime || 0),
        endTime: Number(s.endTime || 0),
        text: String(s.text || ''),
        translation: String(s.translation || ''),
      }));
      setSegments(norm);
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
        videoPath,
        opId,
      });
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
      const outDir = dataDir ? `${dataDir}\\tts` : undefined;
      const ext = voiceId.startsWith('vieneu:') ? 'wav' : 'mp3';
      const destPath = outDir ? `${outDir}\\tts_${seg.id}.${ext}` : undefined;
      const res = await api.generateTtsSingle({
        text: txt,
        voiceId,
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
    try {
      if (voiceId.startsWith('vieneu:')) {
        const items = segments.map((s) => ({
          id: s.id,
          text: (s.dubbingText || s.translation || s.text || '.').trim() || '.',
          voiceId,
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
        setSegments((prev) =>
          prev.map((s) => {
            const r = map.get(String(s.id));
            return r ? { ...s, audioPath: r.outputPath, audioDuration: r.durationSeconds } : s;
          }),
        );
        message.success(`Hoàn tất TTS (${res.results.length - res.failed}/${res.results.length} câu).`);
      } else {
        let done = 0;
        for (const s of segments) {
          if (activeOpIdRef.current !== opId) break;
          const txt = (s.dubbingText || s.translation || s.text || '').trim();
          if (!txt) {
            done += 1;
            continue;
          }
          const destPath = outDir ? `${outDir}\\tts_${s.id}.mp3` : undefined;
          try {
            const r = await api.generateTtsSingle({ text: txt, voiceId, destPath, speed: ttsSpeed, opId });
            setSegments((prev) =>
              prev.map((x) =>
                x.id === s.id ? { ...x, audioPath: r.outputPath, audioDuration: r.durationSeconds } : x,
              ),
            );
          } catch (err) {
            appendLog(`TTS câu ${s.id} lỗi: ${err instanceof Error ? err.message : err}`, 'error', opId);
          }
          done += 1;
          setProgressPct((done / segments.length) * 100);
          setProgressLabel(`Đang tạo TTS ${done}/${segments.length}`);
        }
        message.success('Đã hoàn tất tạo TTS.');
      }
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Tạo TTS hàng loạt thất bại');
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

  const handleVerifyFit = async () => {
    try {
      const res = await api.verifyDubbingFit({
        segments,
        totalDuration: mediaInfo?.duration,
        globalVoiceRate,
      });
      message.info(
        `Đã đo ${res.stats.measured} câu · Cần rút gọn: ${res.condense.length} · Có thể khôi phục: ${res.restores.length}`,
      );
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Kiểm tra độ khớp thất bại');
    }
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

  const handleStartExport = async (payload: Record<string, unknown>) => {
    const opId = uid('exp');
    activeOpIdRef.current = opId;
    setBusyOp('export');
    setExportProgress({ pct: 0, stage: 'Chuẩn bị...', fps: '', speed: '', encoder: '' });
    try {
      const res = await api.exportVideo({ ...payload, opId });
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
      const res = await api.runPipeline({
        opId,
        videoPath,
        sourceLang: settings.translateSourceLang || 'auto',
        targetLang: settings.translateTargetLang || 'vi',
        transcribeEngine: settings.transcribeEngine || 'auto',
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
    try {
      if (voiceId.startsWith('vieneu:')) {
        const items = missing.map((s) => ({
          id: s.id,
          text: (s.dubbingText || s.translation || s.text || '.').trim() || '.',
          voiceId,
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
        setSegments((prev) =>
          prev.map((s) => {
            const r = map.get(String(s.id));
            return r ? { ...s, audioPath: r.outputPath, audioDuration: r.durationSeconds } : s;
          }),
        );
      } else {
        let done = 0;
        for (const s of missing) {
          if (activeOpIdRef.current !== opId) break;
          const txt = (s.dubbingText || s.translation || s.text || '').trim();
          if (txt) {
            const destPath = outDir ? `${outDir}\\tts_${s.id}.mp3` : undefined;
            const r = await api.generateTtsSingle({ text: txt, voiceId, destPath, speed: ttsSpeed, opId });
            setSegments((prev) =>
              prev.map((x) =>
                x.id === s.id ? { ...x, audioPath: r.outputPath, audioDuration: r.durationSeconds } : x,
              ),
            );
          }
          done += 1;
          setProgressPct((done / missing.length) * 100);
          setProgressLabel(`Đang tạo giọng thiếu ${done}/${missing.length}`);
        }
      }
      message.success('Đã tạo xong audio còn thiếu.');
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Tạo giọng thiếu thất bại');
    } finally {
      setBusyOp(null);
      setProgressPct(0);
      setProgressLabel('');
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
      } else if (e.key === 'Delete' && selectedId) {
        e.preventDefault();
        deleteSegment(selectedId);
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
          setSelectedId(null);
          setTimingPlan(null);
        }}
        onResetEdits={handleResetEdits}
        onSaveProject={handleSaveProject}
        onExportSubs={handleExportSubs}
        onOpenExport={() => setExportOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenLogs={() => setLogDrawerOpen(true)}
        hasSegments={segments.length > 0}
      />

      {activeView === 'transcript' && (
        <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex overflow-hidden gap-[8px] pt-[8px] px-[8px]">
            <LeftPanel
              settings={settings}
              videoPath={videoPath}
              hasSegments={segments.length > 0}
              selectedVoice={selectedVoice}
              voiceId={voiceId}
              ttsSpeed={ttsSpeed}
              fitMode={fitMode}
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
              onChangeGlobalVoiceRate={setGlobalVoiceRate}
              onOpenVoicePicker={() => setVoicePickerOpen(true)}
              onTranscribe={handleTranscribe}
              onTranslate={handleTranslate}
              onFetchModels={handleFetchModels}
              onGenerateTtsAll={handleGenerateTtsAll}
              onComputeTiming={handleComputeTiming}
              onVerifyFit={handleVerifyFit}
              onRunPipeline={handleRunPipeline}
              onCancelActive={handleCancelActive}
              onRevertAudio={handleRevertAudio}
              onRevertTranslate={handleRevertTranslate}
              onRevertTranscript={handleResetEdits}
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
              taskProgress={taskProgress}
              onDismissTaskProgress={() => {
                clearTaskHideTimer();
                setTaskProgress(null);
              }}
              seekRequest={seekRequest}
              playToggleSeq={playToggleSeq}
            />

            <RightPanel
              segments={segments}
              selectedId={selectedId}
              currentTime={currentTime}
              onSelect={setSelectedId}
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
            onSelect={setSelectedId}
            onSeek={seekTo}
            onAddAtPlayhead={() => addSegmentAt(currentTime)}
            onSplitAtPlayhead={splitAtPlayhead}
            onTrimLeft={trimSelectedLeft}
            onTrimRight={trimSelectedRight}
            onDuplicateSelected={duplicateSelected}
            onDeleteSelected={() => selectedId && deleteSegment(selectedId)}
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
          onChangeSpeed={(v) => {
            setTtsSpeed(v);
            updateSetting({ defaultTtsSpeed: v });
          }}
          onOpenVoicePicker={() => setVoicePickerOpen(true)}
        />
      )}

      <VoicePickerModal
        open={voicePickerOpen}
        voices={voices}
        favorites={favorites}
        selectedVoiceId={voiceId}
        onSelect={(vId) => {
          setVoiceId(vId);
          updateSetting({ defaultTtsVoice: vId });
        }}
        onToggleFavorite={handleToggleFavorite}
        onClose={() => setVoicePickerOpen(false)}
      />

      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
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
      />

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onSaved={setSettings}
        onClose={() => setSettingsOpen(false)}
      />

      <ShortcutHelpModal
        open={shortcutHelpOpen}
        onClose={() => setShortcutHelpOpen(false)}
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
    </div>
  );
}
