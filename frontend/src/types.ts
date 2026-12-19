export type ViewMode = 'transcript' | 'voices' | 'generate';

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

export interface AppSettings {
  ffmpegPath?: string;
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
  customApiEndpoint?: string;
  customApiKey?: string;
  customModel?: string;
  customModelsList?: Array<{ value: string; label: string }>;
  providerModelsMap?: Record<string, Array<{ value: string; label: string }>>;
  transcribeEngine?: string;
  capcutTdid?: string;
  defaultTtsVoice?: string;
  defaultTtsSpeed?: number;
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
  [key: string]: unknown;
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
  op: 'transcribe' | 'translate' | 'pipeline';
  title: string;
  status: 'running' | 'done' | 'error';
  pct: number;
  detail?: string;
  steps: TaskStepItem[];
}

export type AspectRatioOption = 'original' | '16:9' | '9:16' | '1:1' | '4:5';
