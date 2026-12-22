import type {
  AppSettings,
  BatchSession,
  BatchVideoStatus,
  BuiltinPromptPreset,
  ColorPresetItem,
  CustomPromptEntry,
  DiarizationStatus,
  GlossaryEntry,
  LoreBible,
  MediaInfo,
  OcrEngine,
  OcrExtractResponse,
  OcrModelSize,
  OcrSettings,
  OcrStatus,
  OcrTimingResponse,
  OcrTranslateResponse,
  OcrVideoRoiNorm,
  OcrVisionProvider,
  Segment,
  SpeakerProfile,
  SubtitleStylePreset,
  SubtitleStyleSnapshot,
  TempStorageInfo,
  TimingPlan,
  VocalSeparationStatus,
  VoiceGenHistoryItem,
  VoiceItem,
  WhisperStatus,
} from './types';

declare global {
  interface Window {
    pywebview?: {
      api?: Record<string, (...args: unknown[]) => Promise<unknown>>;
    };
  }
}

export interface VieneuWorkerStatus {
  installed: boolean;
  venvInstalled: boolean;
  systemInstalled: boolean;
  installing: boolean;
  uninstalling: boolean;
  status: 'not_installed' | 'installing' | 'uninstalling' | 'ready' | 'error' | 'unknown';
  mode: 'cuda' | 'cpu' | 'system' | null;
  venvPath: string;
  pythonPath: string;
  sizeBytes: number;
  torchVersion: string | null;
  vieneuVersion: string | null;
  cudaAvailable: boolean;
  gpuPresent: boolean;
  gpuName: string | null;
  installerTool: string | null;
  error: string | null;
  progressLog: string[];
}

export const isPyWebView = (): boolean => Boolean(window.pywebview);

export function apiBase(): string {
  // When served by FastAPI (production / PyWebView), same-origin relative URLs work everywhere.
  return '';
}

export function buildWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/transcript/ws`;
}

export function streamFileUrl(filePath: string): string {
  if (!filePath) return '';
  return `${apiBase()}/api/transcript/stream-file?path=${encodeURIComponent(filePath)}`;
}

export function batchThumbUrl(filePath: string): string {
  if (!filePath) return '';
  return `${apiBase()}/api/transcript/batch/thumb?path=${encodeURIComponent(filePath)}`;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase()}${url}`, init);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (typeof err?.detail === 'string') {
        detail = err.detail;
      } else if (err?.detail?.message) {
        detail = err.detail.message;
      } else if (err?.message) {
        detail = err.message;
      }
    } catch {
      try {
        const txt = await res.text();
        if (txt) detail = txt.slice(0, 300);
      } catch {
        // ignore
      }
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

const postJson = <T,>(url: string, body: unknown) =>
  reqJson<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const api = {
  // Health & settings
  health: () => reqJson<{ status: string }>('/health'),
  getSettings: () => reqJson<AppSettings>('/api/transcript/settings'),
  patchSettings: (set: Partial<AppSettings>, unset: string[] = []) =>
    reqJson<AppSettings>('/api/transcript/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ set, unset }),
    }),
  getTempInfo: () => reqJson<TempStorageInfo>('/api/transcript/settings/temp-info'),
  clearTemp: () =>
    postJson<{ removed: number; freedBytes: number; tempDir: string }>(
      '/api/transcript/settings/clear-temp',
      {},
    ),
  getVieneuStatus: () => reqJson<VieneuWorkerStatus>('/api/vieneu/status'),
  installVieneu: (mode: 'auto' | 'cuda' | 'cpu') =>
    postJson<VieneuWorkerStatus>('/api/vieneu/install', { mode }),
  uninstallVieneu: () => postJson<VieneuWorkerStatus>('/api/vieneu/uninstall', {}),

  // Native dialogs (work in PyWebView & desktop local server)
  openVideoDialog: (multiple = false) =>
    postJson<{ filePath?: string | null; filePaths?: string[] }>(
      `/api/transcript/dialog/open-video?multiple=${multiple ? 'true' : 'false'}`,
      {},
    ),
  openFolderDialog: () => postJson<{ dirPath?: string | null }>('/api/transcript/dialog/open-folder', {}),
  openMediaDialog: () => postJson<{ filePath?: string | null }>('/api/transcript/dialog/open-media', {}),
  saveSubtitlesDialog: () =>
    postJson<{ filePath?: string | null }>('/api/transcript/dialog/save-subtitles', {}),
  saveProjectDialog: () =>
    postJson<{ filePath?: string | null }>('/api/transcript/dialog/save-project', {}),
  revealInExplorer: (path: string) => postJson<{ success: boolean }>('/api/transcript/reveal-in-explorer', { path }),
  resolveOutputPath: (candidatePath: string) =>
    postJson<{ outputPath: string }>('/api/transcript/resolve-output-path', { candidatePath }),

  // Media & project
  probeMedia: (filePath: string, ffmpegBinPath?: string) =>
    postJson<MediaInfo>('/api/transcript/probe-media', { filePath, ffmpegBinPath }),
  importVideoProject: (videoPath: string) =>
    postJson<{
      success: boolean;
      videoPath: string;
      dataDir: string;
      projectExists: boolean;
      projectData: Record<string, unknown> | null;
      restoredFromBackup: boolean;
    }>('/api/transcript/import-video', { videoPath }),
  autoSaveProject: (videoPath: string, projectData: Record<string, unknown>) =>
    postJson<{ success: boolean; dataDir: string }>('/api/transcript/auto-save-project', {
      videoPath,
      projectData,
    }),
  saveProject: (filePath: string, projectData: Record<string, unknown>) =>
    postJson<{ success: boolean; filePath: string }>('/api/transcript/save-project', {
      filePath,
      projectData,
    }),
  saveSubtitles: (filePath: string, content: string) =>
    postJson<{ success: boolean; filePath: string }>('/api/transcript/save-subtitles', {
      filePath,
      content,
    }),

  // ASR
  transcribeVideo: (payload: {
    videoPath: string;
    sourceLang: string;
    targetLang: string;
    transcribeEngine: string;
    opId: string;
    analysisMode?: 'off' | 'gender' | 'diarize';
    enableDiarization?: boolean;
    numSpeakers?: number;
    threshold?: number;
    returnMeta?: boolean;
  }) => postJson<Segment[] | { segments: Segment[]; speakers: SpeakerProfile[] }>(
    '/api/transcript/transcribe-video',
    payload,
  ),
  cancelTranscribe: (opId: string) => postJson('/api/transcript/cancel-transcribe', { opId }),

  // Speaker Diarization & Gender Classification
  getDiarizationStatus: () => reqJson<DiarizationStatus>('/api/diarization/status'),
  downloadDiarizationModels: (opId?: string, force = false, scope: 'gender' | 'all' = 'all') =>
    postJson<{ success: boolean; opId: string; status: DiarizationStatus }>(
      '/api/diarization/download-models',
      { opId, force, scope },
    ),
  deleteDiarizationModels: () =>
    postJson<{ freedBytes: number; status: DiarizationStatus }>(
      '/api/diarization/delete-models',
      {},
    ),
  analyzeSpeakers: (payload: {
    videoPath: string;
    audioPath?: string;
    mode?: 'gender' | 'diarize';
    segments: Segment[];
    existingSpeakers?: SpeakerProfile[];
    numSpeakers?: number;
    threshold?: number;
    opId?: string;
  }) =>
    postJson<{ segments: Segment[]; speakers: SpeakerProfile[]; mode?: 'gender' | 'diarize' }>(
      '/api/diarization/analyze',
      payload,
    ),
  cancelDiarization: (opId: string) => postJson('/api/diarization/cancel', { opId }),

  // Vocal Separation (UVR-MDX-NET ONNX / FFmpeg fast)
  getVocalSepStatus: () => reqJson<VocalSeparationStatus>('/api/vocal-separation/status'),
  downloadVocalSepModel: (opId?: string, force = false) =>
    postJson<{ success: boolean; opId: string; status: VocalSeparationStatus }>(
      '/api/vocal-separation/download-model',
      { opId, force },
    ),
  deleteVocalSepModel: () =>
    postJson<{ freedBytes: number; status: VocalSeparationStatus }>(
      '/api/vocal-separation/delete-model',
      {},
    ),
  separateVocals: (payload: { videoPath: string; mode: 'mdx_onnx' | 'ffmpeg_fast'; opId?: string }) =>
    postJson<{
      success: boolean;
      opId: string;
      instrumentalPath: string;
      vocalsPath: string | null;
      mode: 'mdx_onnx' | 'ffmpeg_fast';
    }>('/api/vocal-separation/separate', payload),
  cancelVocalSep: (opId: string) => postJson('/api/vocal-separation/cancel', { opId }),

  // Offline Whisper Turbo ASR
  getWhisperStatus: () => reqJson<WhisperStatus>('/api/whisper/status'),
  downloadWhisperModels: (opId?: string, force = false) =>
    postJson<{ success: boolean; opId: string; status: WhisperStatus }>(
      '/api/whisper/download-models',
      { opId, force },
    ),
  deleteWhisperModels: () =>
    postJson<{ freedBytes: number; status: WhisperStatus }>(
      '/api/whisper/delete-models',
      {},
    ),
  cancelWhisperDownload: (opId: string) => postJson('/api/whisper/cancel', { opId }),

  // Translation
  getTranslatePresets: () =>
    reqJson<{ presets: BuiltinPromptPreset[]; customPrompts: Record<string, CustomPromptEntry> }>(
      '/api/transcript/translate-presets',
    ),
  translateSegments: (payload: {
    segments: Segment[];
    targetLang: string;
    sourceLang: string;
    preset: string;
    model: string;
    provider: string;
    parallelJobs: number;
    glossary?: GlossaryEntry[];
    bible?: LoreBible | null;
    speakers?: SpeakerProfile[];
    videoPath?: string;
    opId: string;
    polish?: boolean;
  }) =>
    postJson<{
      translations?: string[];
      ids?: string[];
      dubbing?: Record<string, string>;
      suspects?: unknown[];
      detectedSourceLang?: string;
      bible?: LoreBible | null;
    }>('/api/transcript/translate-segments', payload),
  cancelTranslate: (opId: string) => postJson('/api/transcript/cancel-translate', { opId }),
  fetchTranslateModels: (opts: { provider?: string; endpoint?: string; apiKey?: string }) =>
    postJson<Array<{ value: string; label: string }>>('/api/transcript/fetch-translate-models', opts),
  condenseLines: (payload: {
    items: Array<{ id: string; source?: string; full: string; read: string; budgetSyl: number }>;
    targetLang: string;
    provider?: string;
    model?: string;
    opId?: string;
  }) => postJson<{ takes: Record<string, string | null> }>('/api/transcript/condense-lines', payload),

  // Voices & TTS
  getColorPresets: () => reqJson<{ presets: ColorPresetItem[] }>('/api/transcript/color-presets'),
  getVoices: () => reqJson<VoiceItem[]>('/api/transcript/voices'),
  getVoiceFavorites: () => reqJson<{ favorites: string[] }>('/api/user/voice-favorites'),
  setVoiceFavorite: (voiceId: string, favorite: boolean) =>
    postJson<{ favorites: string[] }>('/api/user/voice-favorites', { voiceId, favorite }),
  createUserVoice: (form: FormData) =>
    reqJson<{ success: boolean; message: string; voice: VoiceItem }>('/api/user/voices', {
      method: 'POST',
      body: form,
    }),
  deleteUserVoice: (voiceId: string) =>
    reqJson<{ success: boolean }>(`/api/user/voices/${encodeURIComponent(voiceId)}`, {
      method: 'DELETE',
    }),
  generateTtsSingle: (payload: {
    text: string;
    voiceId: string;
    engine?: string;
    destPath?: string;
    outputDir?: string;
    speed?: number;
    opId?: string;
  }) =>
    postJson<{
      success: boolean;
      outputPath: string;
      validAudio: boolean;
      durationSeconds: number;
      sizeBytes: number;
      engine: string;
      voiceId: string;
    }>('/api/transcript/generate-tts', payload),
  generateTtsScript: (payload: {
    items: Array<{
      id?: string;
      text: string;
      voiceId: string;
      speed?: number;
      pauseAfterSec?: number;
      speakerName?: string;
    }>;
    outputDir?: string;
    outputFilename?: string;
    format?: 'mp3' | 'wav';
    merge?: boolean;
    opId?: string;
  }) =>
    postJson<{
      success: boolean;
      merge: boolean;
      outputPath?: string;
      outputDir?: string;
      durationSeconds?: number;
      sizeBytes?: number;
      clipCount: number;
      outputs?: Array<{ id: string; text: string; outputPath: string; dur: number; size: number }>;
    }>('/api/transcript/generate-tts-script', payload),
  getVoiceHistory: () =>
    reqJson<{ items: VoiceGenHistoryItem[]; outputDir: string }>('/api/user/voice-history'),
  addVoiceHistory: (item: VoiceGenHistoryItem) =>
    postJson<{ success: boolean; items: VoiceGenHistoryItem[] }>('/api/user/voice-history', item),
  deleteVoiceHistoryItem: (id: string) =>
    reqJson<{ success: boolean; items: VoiceGenHistoryItem[] }>(`/api/user/voice-history/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearVoiceHistory: () =>
    reqJson<{ success: boolean; items: VoiceGenHistoryItem[] }>('/api/user/voice-history', {
      method: 'DELETE',
    }),
  getStylePresets: () =>
    reqJson<{ presets: SubtitleStylePreset[] }>('/api/user/style-presets'),
  saveStylePreset: (payload: { id?: string; name: string; style: SubtitleStyleSnapshot }) =>
    postJson<{ success: boolean; preset: SubtitleStylePreset; presets: SubtitleStylePreset[] }>(
      '/api/user/style-presets',
      payload,
    ),
  deleteStylePreset: (presetId: string) =>
    reqJson<{ success: boolean; presets: SubtitleStylePreset[] }>(
      `/api/user/style-presets/${encodeURIComponent(presetId)}`,
      { method: 'DELETE' },
    ),
  generateTtsBatch: (payload: {
    opId: string;
    language: string;
    items: Array<{
      id: string;
      text: string;
      voiceId: string;
      destPath: string;
      speed: number;
      startTime?: number;
      endTime?: number;
    }>;
  }) =>
    postJson<{
      success: boolean;
      results: Array<{
        id: string;
        success: boolean;
        outputPath: string;
        durationSeconds: number;
        validAudio: boolean;
        error?: string;
      }>;
      failed: number;
      cancelled: boolean;
    }>('/api/transcript/generate-tts-batch', payload),
  cancelTts: (opId: string) => postJson('/api/transcript/cancel-tts', { opId }),

  // Timing
  computeTimingPlan: (payload: {
    segments: Segment[];
    totalDuration?: number;
    mediaDuration?: number;
    globalVoiceRate?: number;
    suggestRate?: boolean;
    voiceId?: string;
  }) => postJson<TimingPlan>('/api/transcript/compute-timing-plan', payload),
  verifyDubbingFit: (payload: {
    segments: Segment[];
    totalDuration?: number;
    globalVoiceRate?: number;
  }) =>
    postJson<{
      restores: string[];
      restoreHints: string[];
      condense: Array<{ id: string; budgetSyl: number; budgetMinSyl: number; realSylPerSec: number }>;
      stats: { measured: number; unreliable: number };
    }>('/api/transcript/verify-dubbing-fit', payload),

  // Export & Pipeline
  getExportEncoders: (codec: 'h264' | 'hevc' = 'h264') =>
    reqJson<{
      codec: string;
      encoders: Array<{ id: string; name: string; label: string; available: boolean; isGpu: boolean }>;
    }>(`/api/transcript/export-encoders?codec=${codec}`),
  generateAssContent: (payload: {
    segments: Segment[];
    width?: number;
    height?: number;
    lang?: 'translation' | 'original';
  }) => postJson<{ content: string }>('/api/transcript/generate-ass', payload),
  exportVideo: (payload: Record<string, unknown>) =>
    postJson<{ success: boolean; opId: string; outputFilePath: string; cancelled?: boolean }>(
      '/api/transcript/export-video',
      payload,
    ),
  cancelExport: (opId: string) => postJson('/api/transcript/cancel-export', { opId }),
  runPipeline: (payload: Record<string, unknown>) =>
    postJson<{
      success: boolean;
      opId: string;
      outputFilePath: string;
      segmentsCount: number;
      segments: Segment[];
      speakers?: SpeakerProfile[];
      timingPlan?: TimingPlan;
      cancelled?: boolean;
    }>('/api/transcript/pipeline', payload),
  cancelPipeline: (opId: string) => postJson('/api/transcript/cancel-pipeline', { opId }),

  // Batch Mode
  getBatchSession: () =>
    reqJson<{
      session: BatchSession | null;
      exists: Record<string, BatchVideoStatus>;
      corrupt: boolean;
    }>('/api/transcript/batch'),
  saveBatchSession: (session: BatchSession) =>
    postJson<{ success: boolean; session: BatchSession }>('/api/transcript/batch', { session }),
  getBatchVideoStatus: (paths: string[], probe = true) =>
    postJson<{ statuses: Record<string, BatchVideoStatus> }>('/api/transcript/batch/video-status', {
      paths,
      probe,
    }),
  relinkBatchVideo: (oldPath: string, newPath: string) =>
    postJson<{ success: boolean; session: BatchSession; status: BatchVideoStatus }>(
      '/api/transcript/batch/relink',
      { oldPath, newPath },
    ),

  // OCR (RapidOCR PP-OCRv6 & Vision AI)
  getOcrStatus: () => reqJson<OcrStatus>('/api/ocr/status'),
  updateOcrSettings: (patch: Partial<OcrSettings>) =>
    postJson<{ status: string; settings: OcrSettings }>('/api/ocr/settings', patch),
  preloadOcr: (modelSize: OcrModelSize) =>
    postJson<{
      status: string;
      modelSize: OcrModelSize;
      ocrVersion: string;
      elapsedMs: number;
      loadedSizes: OcrModelSize[];
    }>('/api/ocr/preload', { modelSize }),
  extractOcr: (payload: {
    imageBase64: string;
    engine?: OcrEngine;
    modelSize?: OcrModelSize;
    autoTranslate?: boolean;
    targetLang?: string;
    sourceLang?: string;
    visionProvider?: OcrVisionProvider;
    visionModel?: string;
  }) => postJson<OcrExtractResponse>('/api/ocr/extract', payload),
  translateOcr: (payload: {
    text: string;
    targetLang?: string;
    sourceLang?: string;
    visionProvider?: OcrVisionProvider;
    visionModel?: string;
  }) => postJson<OcrTranslateResponse>('/api/ocr/translate', payload),
  detectOcrTiming: (payload: {
    videoPath: string;
    anchorTime: number;
    roi: OcrVideoRoiNorm;
    targetText?: string;
    maxSearchSec?: number;
    precisionSec?: number;
  }) => postJson<OcrTimingResponse>('/api/ocr/detect-timing', payload),
};
