export type ViewMode = 'transcript' | 'voices' | 'generate';

export type OcrEngine = 'rapidocr' | 'vision';
export type OcrModelSize = 'tiny' | 'small' | 'medium';
export type OcrVisionProvider = 'auto' | 'custom' | 'gemini' | 'openai' | 'grok' | 'groq';

export interface OcrSettings {
  engine: OcrEngine;
  rapidocrModelSize: OcrModelSize;
  visionProvider: OcrVisionProvider;
  visionModel: string;
  autoTranslate: boolean;
  autoDetectTiming?: boolean;
  timingMaxSearchSec?: number;
  targetLang: string;
  sourceLang: string;
}

export interface OcrVideoRoiNorm {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OcrTimingResponse {
  success: boolean;
  startTime: number;
  endTime: number;
  duration: number;
  anchorTime: number;
  videoDuration: number;
  method: 'ocr_hybrid' | 'visual_fallback';
  probes: number;
  hitStartBoundary: boolean;
  hitEndBoundary: boolean;
  elapsedMs: number;
}

export interface OcrVisionProviderInfo {
  configured: boolean;
  defaultModel: string;
}

export interface OcrStatus {
  rapidocrAvailable: boolean;
  rapidocrVersion: string | null;
  ocrVersion: string;
  ppocrv6Sizes: OcrModelSize[];
  loadedSizes: OcrModelSize[];
  visionProviders: Record<string, OcrVisionProviderInfo>;
  customModelsList: Array<{ value: string; label: string }>;
  providerModelsMap: Record<string, Array<{ value: string; label: string }>>;
  settings: OcrSettings;
}

export interface OcrLine {
  text: string;
  confidence: number;
  box: number[][];
}

export interface OcrExtractResponse {
  success: boolean;
  text: string;
  translated: string;
  translateError?: string;
  detectedLang?: string;
  lines: OcrLine[];
  engine: OcrEngine;
  ocrVersion?: string;
  modelSize?: string;
  provider?: string;
  model?: string;
  elapsedMs: number;
}

export interface OcrTranslateResponse {
  success: boolean;
  translated: string;
  provider?: string;
  model?: string;
  elapsedMs: number;
}

export type OverlayType = 'text' | 'rect' | 'image' | 'blur';
export type BlurStyle =
  | 'gaussian'
  | 'pixelate'
  | 'blurStrip'
  | 'frostedGlass'
  | 'removeLogo'
  | 'removeSubtitle';

export interface OverlayItem {
  id: string;
  type: OverlayType;
  label?: string;
  layer?: number;
  startTime: number;
  endTime: number;
  /** Normalized percentages (0..100) relative to video frame */
  x: number;
  y: number;
  width: number;
  height: number;
  visible?: boolean;
  // Text
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  fontColor?: string;
  opacity?: number;
  bgEnabled?: boolean;
  backgroundColor?: string;
  bgOpacity?: number;
  bgRadius?: number;
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  shadowEnabled?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  // Rect / Shape
  color?: string;
  borderWidth?: number;
  borderColor?: string;
  // Image
  src?: string;
  // Blur
  blurStyle?: BlurStyle;
  blurOpacity?: number;
  softness?: number;
  pixelSize?: number;
  stripDarkness?: number;
  frostGrain?: number;
  delogoBand?: number;
}

export interface TempStorageInfo {
  tempDir: string;
  configuredDir: string;
  isCustom: boolean;
  fileCount: number;
  sizeBytes: number;
}

export type SpeakerGender = 'nam' | 'nữ' | null;
export type VoiceAnalysisMode = 'off' | 'gender' | 'diarize';

export interface SpeakerProfile {
  id: string;
  name: string;
  gender: SpeakerGender;
  genderConfidence?: number | null;
  genderLocked?: boolean;
  voiceId?: string | null;
  color?: string;
  sampleStart?: number | null;
  sampleEnd?: number | null;
  segmentCount?: number;
  totalDuration?: number;
}

export interface DiarizationModelInfo {
  id: string;
  label: string;
  downloaded: boolean;
  path?: string | null;
  sizeBytes: number;
  expectedSizeBytes: number;
}

export interface DiarizationStatus {
  ready: boolean;
  diarizeReady?: boolean;
  genderReady?: boolean;
  runtimeReady: boolean;
  modelsReady: boolean;
  packages: Record<string, boolean>;
  modelsDir: string;
  models: DiarizationModelInfo[];
  totalSizeBytes: number;
  expectedTotalBytes: number;
  genderExpectedBytes?: number;
  downloading: boolean;
}

export interface Segment {
  id: string;
  startTime: number;
  endTime: number;
  text: string;
  translation: string;
  dubbingText?: string;
  subtitleText?: string;
  audioPath?: string | null;
  audioDuration?: number | null;
  plannedStart?: number;
  plannedEnd?: number;
  audioTempo?: number;
  videoSpeed?: number;
  status?: string;
  speakerId?: string | null;
  speakerMixed?: boolean;
  gender?: SpeakerGender;
  genderConfidence?: number | null;
  genderLocked?: boolean;
  pMale?: number | null;
  pFemale?: number | null;
  voiceId?: string | null;
  fontFamily?: string;
  fontSize?: number;
  fontColor?: string;
  textOpacity?: number;
  wordsPerLine?: number;
  linesPerSegment?: number;
  captionStyle?: 'box' | 'outline';
  backgroundColor?: string;
  bgOpacity?: number;
  bgRadius?: number;
  bgEnabled?: boolean;
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  shadowEnabled?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  subX?: number;
  subY?: number;
  karaokeEnabled?: boolean;
  karaokeMode?: 'highlight' | 'fill' | 'box';
  karaokeColor?: string;
  karaokeScale?: number;
}

export interface MediaInfo {
  filePath: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasVideo: boolean;
  hasAudio: boolean;
  format?: string;
}

export interface VoiceItem {
  id: string;
  voiceId: string;
  label: string;
  name?: string;
  engine?: string;
  gender?: string;
  region?: string;
  lang?: string;
  language?: string;
  style?: string;
  description?: string;
  previewUrl?: string;
  userCreated?: boolean;
}

export interface TimingPlanUnit {
  unitId: string;
  plannedStart: number;
  plannedEnd: number;
  audioDuration: number;
  audioTempo: number;
  videoSpeed: number;
  status: string;
}

export interface TimingPlan {
  feasible: boolean;
  totalDuration?: number;
  units: TimingPlanUnit[];
  clusters?: Array<{ videoSpeed: number }>;
  infeasibleUnitIds?: string[];
  rateSuggestion?: { rate: number; candidates?: Array<Record<string, unknown>> };
}

export interface GlossaryEntry {
  id?: string;
  source: string;
  target: string;
  note?: string;
  type?: 'person' | 'place' | 'term' | 'org';
  gender?: SpeakerGender;
}

export interface LoreEntity {
  id: string;
  src: string;
  tgt: string;
  aliases?: string[];
  type?: string;
  gender?: string | null;
  confidence?: number;
  locked?: boolean;
  evidence?: string[];
}

export interface LoreRelationship {
  id: string;
  speakerId: string;
  listenerId: string;
  fromScene?: number;
  toScene?: number | null;
  selfPronoun?: string | null;
  addressTerm?: string | null;
  relation?: string | null;
  register?: string | null;
  confidence?: number;
  locked?: boolean;
}

export interface LoreBible {
  version: number;
  rev: number;
  detected?: { sourceLang?: string; confidence?: number } | null;
  entities: LoreEntity[];
  relationships: LoreRelationship[];
  sceneSummaries?: Record<string, string>;
  decisions?: unknown[];
}

export interface CustomPromptEntry {
  label: string;
  content: string;
}

export interface BuiltinPromptPreset {
  id: string;
  label: string;
  content: string;
  enContent?: string;
}

export interface AppSettings {
  ffmpegPath?: string;
  projectsDir?: string;
  tempAudioDir?: string;
  geminiApiKey?: string;
  openaiApiKey?: string;
  chatgptModel?: string;
  deepseekApiKey?: string;
  deepseekModel?: string;
  geminiModel?: string;
  grokModel?: string;
  groqModel?: string;
  groqApiKey?: string;
  grokApiKey?: string;
  fptApiKey?: string;
  vbeeApiKey?: string;
  zaloApiKey?: string;
  elevenLabsApiKey?: string;
  minimaxApiKey?: string;
  siliconflowApiKey?: string;
  translateProvider?: string;
  translateSourceLang?: string;
  translateTargetLang?: string;
  translatePromptPreset?: string;
  translateParallelJobs?: number;
  translatePolishPass?: boolean;
  translatePrompts?: Record<string, CustomPromptEntry>;
  globalGlossary?: GlossaryEntry[];
  customApiEndpoint?: string;
  customApiKey?: string;
  customModel?: string;
  customModelsList?: Array<{ value: string; label: string }>;
  providerModelsMap?: Record<string, Array<{ value: string; label: string }>>;
  transcribeEngine?: string;
  capcutTdid?: string;
  voiceAnalysisMode?: VoiceAnalysisMode;
  diarizationEnabled?: boolean;
  diarizationNumSpeakers?: number;
  diarizationThreshold?: number;
  diarizationMinDurationOn?: number;
  diarizationMinDurationOff?: number;
  defaultMaleVoice?: string;
  defaultFemaleVoice?: string;
  voiceAssignMode?: 'single' | 'speaker';
  modelsDir?: string;
  defaultTtsVoice?: string;
  defaultTtsSpeed?: number;
  voiceGenOutputDir?: string;
  ttsFitMode?: 'natural_flow' | 'speed_up_tts' | 'stretch_video';
  ttsGlobalVoiceRate?: string | number;
  videoVolume?: number;
  ttsVolume?: number;
  localTts?: {
    vieneu?: {
      maxBatchSize?: number;
      threads?: number;
      gpuSlot?: string;
      temperature?: number;
    };
  };
  ocr?: OcrSettings;
  [key: string]: unknown;
}

export interface VoiceGenHistoryItem {
  id: string;
  text: string;
  voiceId?: string;
  voiceLabel: string;
  path: string;
  dur: number;
  size: number;
  createdAt?: number;
  exists?: boolean;
}

export interface WsEvent {
  type?: string;
  op?: string;
  opId?: string;
  stage?: string;
  pct?: number;
  percent?: number;
  done?: number;
  total?: number;
  fps?: string;
  speed?: string;
  encoder?: string;
  message?: string;
  outputFilePath?: string;
  results?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

export interface LogEntry {
  id: string;
  ts: string;
  opId?: string;
  message: string;
  level: 'info' | 'error' | 'success';
}

export type TaskStepStatus = 'pending' | 'active' | 'done' | 'error';

export interface TaskStepItem {
  id: string;
  label: string;
  status: TaskStepStatus;
  detail?: string;
}

export interface TaskProgressState {
  op: 'transcribe' | 'translate' | 'tts' | 'pipeline' | 'diarize';
  title: string;
  status: 'running' | 'done' | 'error';
  pct: number;
  detail?: string;
  steps: TaskStepItem[];
}

export type AspectRatioOption = 'original' | '16:9' | '9:16' | '1:1' | '4:5';

export interface ColorPresetItem {
  id: string;
  label: string;
  sub?: string;
  swatch?: string[];
  bright?: number;
  contrast?: number;
  sat?: number;
  gamma?: number;
  sepia?: number;
  hue?: number;
  tint?: { color: string; alpha: number } | null;
}

export interface VideoTransformConfig {
  flipH: boolean;
  flipV: boolean;
  cropTop: number;
  cropBottom: number;
  cropLeft: number;
  cropRight: number;
  colorPreset: string | null;
  colorIntensity: number;
}

export interface VideoBackgroundConfig {
  mode: 'solid' | 'blur' | 'gradient';
  color: string;
  color2: string;
  angle: 45 | 90 | 135 | 180;
  blur: number;
}

export interface VocalSeparationStatus {
  ready: boolean;
  runtimeReady: boolean;
  modelDownloaded: boolean;
  modelPath: string | null;
  modelsDir: string;
  modelLabel: string;
  sizeBytes: number;
  expectedSizeBytes: number;
  packages: Record<string, boolean>;
  downloading: boolean;
}

export interface VocalSeparationState {
  enabled: boolean;
  mode: 'mdx_onnx' | 'ffmpeg_fast';
  instrumentalPath: string | null;
  vocalsPath: string | null;
}

export interface BgmConfig {
  path: string | null;
  volume: number;
  loop: boolean;
}

export interface AutoDuckingConfig {
  enabled: boolean;
  strength: 'light' | 'medium' | 'strong';
}

export interface WhisperModelInfo {
  id: string;
  label: string;
  downloaded: boolean;
  sizeBytes: number;
  expectedSizeBytes: number;
}

export interface WhisperStatus {
  ready: boolean;
  runtimeReady: boolean;
  modelsReady: boolean;
  packages: Record<string, boolean>;
  modelsDir: string;
  models: WhisperModelInfo[];
  totalSizeBytes: number;
  expectedTotalBytes: number;
  downloading: boolean;
}

export type BatchMode = 'sample' | 'independent';

export interface BatchVideoMeta {
  width?: number;
  height?: number;
  duration?: number | null;
  probedAt?: number;
}

export interface BatchVideoEntry {
  path: string;
  addedAt: number;
  meta?: BatchVideoMeta;
}

export interface BatchVideoStatus {
  fileExists: boolean;
  dataDir?: string;
  projectExists: boolean;
  segmentsCount: number;
  translatedCount: number;
  ttsCount: number;
  durationSec?: number | null;
}

export interface SubtitleStyleSnapshot {
  fontFamily?: string;
  fontSize?: number;
  fontColor?: string;
  textOpacity?: number;
  wordsPerLine?: number;
  linesPerSegment?: number;
  captionStyle?: 'box' | 'outline';
  backgroundColor?: string;
  bgOpacity?: number;
  bgRadius?: number;
  bgEnabled?: boolean;
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number;
  shadowEnabled?: boolean;
  shadowColor?: string;
  shadowBlur?: number;
  subX?: number;
  subY?: number;
  karaokeEnabled?: boolean;
  karaokeMode?: 'highlight' | 'fill' | 'box';
  karaokeColor?: string;
  karaokeScale?: number;
}

export interface SubtitleStylePreset {
  id: string;
  name: string;
  builtin?: boolean;
  style: SubtitleStyleSnapshot;
}

export interface BatchSampleConfig {
  voiceId: string;
  ttsSpeed: number;
  fitMode: 'natural_flow' | 'speed_up_tts' | 'stretch_video';
  globalVoiceRate: number;
  videoVolume: number;
  ttsVolume: number;
  aspectRatio: AspectRatioOption;
  subtitleStyle?: SubtitleStyleSnapshot | null;
  exportOptions?: Record<string, unknown> | null;
  updatedAt: number;
}

export interface BatchSession {
  active: boolean;
  mode: BatchMode;
  samplePath: string | null;
  videos: BatchVideoEntry[];
  sampleConfig: BatchSampleConfig | null;
  exportDone: Record<string, string>;
  syncState: Record<string, number>;
  updatedAt?: number;
}

export type BatchOp =
  | 'process'
  | 'asr'
  | 'translate'
  | 'translateMissing'
  | 'tts'
  | 'ttsMissing'
  | 'export'
  | 'subs';

export type BatchQueueItemStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'error'
  | 'skipped'
  | 'cancelled';

export interface BatchQueueItem {
  path: string;
  name: string;
  status: BatchQueueItemStatus;
  pct: number;
  pctKnown: boolean;
  label?: string;
  detail?: string;
  steps?: TaskStepItem[];
  error?: string;
  outputPath?: string;
  opId?: string;
  warnings?: string[];
  skipReason?: string;
}

export interface BatchQueueState {
  op: BatchOp;
  opLabel: string;
  mode: BatchMode | 'all' | 'current';
  errorPolicy: 'skip' | 'stop';
  status: 'running' | 'stopping' | 'paused' | 'finished';
  startedAt: number;
  currentPath: string | null;
  pausedClass?: string;
  items: BatchQueueItem[];
}

export interface BatchExportOptions {
  folderPath: string;
  onError: 'skip' | 'stop';
  fitMode: 'natural_flow' | 'speed_up_tts' | 'stretch_video';
  voiceRate: number;
  videoVolume: number;
  ttsVolume: number;
  resolutionH: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  codec: 'h264' | 'hevc';
  container: 'mp4' | 'mov' | 'mkv';
  preset: string;
  crf: number;
  burnSubtitles: boolean;
  burnOverlays: boolean;
}
