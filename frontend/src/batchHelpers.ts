import type {
  AspectRatioOption,
  BatchOp,
  BatchSampleConfig,
  BatchSession,
  Segment,
  SubtitleStyleSnapshot,
  TaskStepItem,
} from './types';

export const normBatchKey = (p: string): string => (p || '').replace(/\\/g, '/').toLowerCase();

export const emptyBatchSession = (): BatchSession => ({
  active: false,
  mode: 'independent',
  samplePath: null,
  videos: [],
  sampleConfig: null,
  exportDone: {},
  syncState: {},
  updatedAt: Date.now(),
});

const STYLE_KEYS: Array<keyof SubtitleStyleSnapshot> = [
  'fontFamily',
  'fontSize',
  'fontColor',
  'textOpacity',
  'wordsPerLine',
  'linesPerSegment',
  'captionStyle',
  'backgroundColor',
  'bgOpacity',
  'bgRadius',
  'bgEnabled',
  'strokeEnabled',
  'strokeColor',
  'strokeWidth',
  'shadowEnabled',
  'shadowColor',
  'shadowBlur',
  'subX',
  'subY',
];

export function extractSubtitleStyle(segments: Segment[]): SubtitleStyleSnapshot | null {
  const first = segments.find((s) =>
    STYLE_KEYS.some((k) => s[k] !== undefined && s[k] !== null),
  );
  if (!first) return null;
  const snap: SubtitleStyleSnapshot = {};
  for (const k of STYLE_KEYS) {
    if (first[k] !== undefined) {
      (snap as Record<string, unknown>)[k] = first[k];
    }
  }
  return snap;
}

export function applySubtitleStyleToSegments(
  segments: Segment[],
  style?: SubtitleStyleSnapshot | null,
): Segment[] {
  if (!style) return segments;
  return segments.map((s) => ({ ...s, ...style }));
}

export function buildSampleConfig(params: {
  voiceId: string;
  ttsSpeed: number;
  fitMode: 'natural_flow' | 'speed_up_tts' | 'stretch_video';
  globalVoiceRate: number;
  videoVolume: number;
  ttsVolume: number;
  aspectRatio: AspectRatioOption;
  segments: Segment[];
  exportOptions?: Record<string, unknown> | null;
}): BatchSampleConfig {
  return {
    voiceId: params.voiceId,
    ttsSpeed: params.ttsSpeed,
    fitMode: params.fitMode,
    globalVoiceRate: params.globalVoiceRate,
    videoVolume: params.videoVolume,
    ttsVolume: params.ttsVolume,
    aspectRatio: params.aspectRatio,
    subtitleStyle: extractSubtitleStyle(params.segments),
    exportOptions: params.exportOptions ?? null,
    updatedAt: Date.now(),
  };
}

export function classifyBatchError(err: unknown): 'cancelled' | 'network' | 'auth' | 'disk_full' | 'unknown' {
  const msg = String(err instanceof Error ? err.message : err || '').toLowerCase();
  if (/cancel|hủy|huỷ|aborted/.test(msg)) return 'cancelled';
  if (/enospc|no space left|not enough space|disk full/.test(msg)) return 'disk_full';
  if (/unauthorized|forbidden|api key|401|403/.test(msg)) return 'auth';
  if (/timeout|timed out|econn|socket|fetch failed|network|502|503|504/.test(msg)) return 'network';
  return 'unknown';
}

export function joinPath(dir: string, fileName: string): string {
  const cleanDir = (dir || '').replace(/[\\/]+$/, '');
  const sep = cleanDir.includes('\\') ? '\\' : '/';
  return cleanDir ? `${cleanDir}${sep}${fileName}` : fileName;
}

export function createBatchItemSteps(
  op: BatchOp,
  opts?: { engineLabel?: string; providerLabel?: string; segCount?: number },
): TaskStepItem[] {
  const engine = opts?.engineLabel ? opts.engineLabel.toUpperCase() : undefined;
  const provider = opts?.providerLabel ? opts.providerLabel.toUpperCase() : undefined;
  const segDetail = opts?.segCount !== undefined ? `${opts.segCount} câu` : undefined;

  switch (op) {
    case 'asr':
      return [
        { id: 'denoise', label: 'Tách & lọc âm thanh', status: 'active' },
        { id: 'asr', label: 'Nhận dạng giọng nói', status: 'pending', detail: engine },
        { id: 'done', label: 'Hoàn tất phụ đề', status: 'pending' },
      ];
    case 'translate':
    case 'translateMissing':
      return [
        { id: 'prepare', label: 'Chuẩn bị ngữ cảnh', status: 'active', detail: segDetail },
        { id: 'translate', label: 'Dịch thuật AI', status: 'pending', detail: provider },
        { id: 'done', label: 'Áp dụng bản dịch', status: 'pending' },
      ];
    case 'tts':
    case 'ttsMissing':
      return [
        { id: 'prepare', label: 'Chuẩn bị câu thoại', status: 'active', detail: segDetail },
        { id: 'tts', label: 'Tạo giọng đọc TTS', status: 'pending' },
        { id: 'done', label: 'Lưu audio vào dự án', status: 'pending' },
      ];
    case 'process':
      return [
        { id: 'denoise', label: 'Tách & lọc âm thanh', status: 'active' },
        { id: 'asr', label: 'Nhận dạng giọng nói', status: 'pending', detail: engine },
        { id: 'translate', label: 'Dịch thuật AI', status: 'pending', detail: provider },
        { id: 'tts', label: 'Tạo giọng đọc TTS', status: 'pending' },
      ];
    case 'export':
      return [
        { id: 'prepare', label: 'Chuẩn bị dữ liệu & timing', status: 'active' },
        { id: 'export', label: 'Render video FFmpeg', status: 'pending' },
        { id: 'done', label: 'Hoàn tất xuất file', status: 'pending' },
      ];
    case 'subs':
      return [
        { id: 'prepare', label: 'Đọc phụ đề dự án', status: 'active' },
        { id: 'done', label: 'Ghi file phụ đề', status: 'pending' },
      ];
  }
}

export function formatAsrEngineName(engineRaw?: string): string {
  const e = String(engineRaw || '').toLowerCase();
  if (e === 'bcut') return 'BCut';
  if (e === 'capcut_intl') return 'CapCut QT';
  if (e === 'capcut') return 'CapCut';
  if (e === 'groq') return 'Groq';
  return e ? e.toUpperCase() : '';
}
