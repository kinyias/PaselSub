import type { Segment } from './types';

export function fmtTime(sec: number, showMs = false): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.floor((s - Math.floor(s)) * 100);
  const base = hh > 0
    ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
    : `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return showMs ? `${base}.${String(ms).padStart(2, '0')}` : base;
}

export function fmtSrtTime(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s % 1) * 1000) % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function fmtVttTime(sec: number): string {
  return fmtSrtTime(sec).replace(',', '.');
}

export function wrapSubtitlePages(
  text: string,
  wordsPerLine?: number,
  linesPerSegment?: number,
): string[][] {
  const raw = (text || '').trim();
  if (!raw) return [];
  if (raw.includes('||')) {
    const dual = raw
      .split('||')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `- ${p}`);
    return dual.length > 0 ? [dual] : [];
  }
  const words = raw.replace(/\r?\n/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const wpl = Math.max(1, Math.floor(wordsPerLine || 12));
  const lps = Math.max(1, Math.floor(linesPerSegment || 2));
  const allLines: string[] = [];
  for (let i = 0; i < words.length; i += wpl) {
    allLines.push(words.slice(i, i + wpl).join(' '));
  }
  const pages: string[][] = [];
  for (let i = 0; i < allLines.length; i += lps) {
    pages.push(allLines.slice(i, i + lps));
  }
  return pages;
}

export function getActiveSubtitlePage(
  text: string,
  startTime: number,
  endTime: number,
  currentTime: number,
  wordsPerLine?: number,
  linesPerSegment?: number,
): string[] {
  const pages = wrapSubtitlePages(text, wordsPerLine, linesPerSegment);
  if (pages.length === 0) return [];
  if (pages.length === 1) return pages[0];
  const dur = Math.max(0.001, endTime - startTime);
  const rel = Math.max(0, Math.min(dur, currentTime - startTime));
  const weights = pages.map((page) =>
    Math.max(1, page.reduce((acc, line) => acc + line.split(/\s+/).filter(Boolean).length, 0)),
  );
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  for (let i = 0; i < pages.length; i++) {
    const slice = dur * (weights[i] / totalWeight);
    if (rel < cursor + slice || i === pages.length - 1) {
      return pages[i];
    }
    cursor += slice;
  }
  return pages[pages.length - 1];
}

export function wrapSubtitleLines(
  text: string,
  wordsPerLine?: number,
  linesPerSegment?: number,
): string[] {
  const pages = wrapSubtitlePages(text, wordsPerLine, linesPerSegment);
  return pages[0] || [];
}

export function exportSubtitlesText(
  segments: Segment[],
  format: 'srt' | 'vtt',
  lang: 'translation' | 'original',
): string {
  const blocks = segments.map((seg, i) => {
    const t0 = format === 'srt' ? fmtSrtTime(seg.startTime) : fmtVttTime(seg.startTime);
    const t1 = format === 'srt' ? fmtSrtTime(seg.endTime) : fmtVttTime(seg.endTime);
    const body =
      lang === 'translation'
        ? (seg.dubbingText || seg.subtitleText || seg.translation || seg.text || '').trim()
        : (seg.text || '').trim();
    return `${i + 1}\n${t0} --> ${t1}\n${body}`;
  });
  return format === 'vtt' ? `WEBVTT\n\n${blocks.join('\n\n')}\n` : `${blocks.join('\n\n')}\n`;
}

export function baseName(filePath: string): string {
  if (!filePath) return '';
  return filePath.split(/[\\/]/).pop() || filePath;
}

export function dirName(filePath: string): string {
  if (!filePath) return '';
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  return idx >= 0 ? filePath.slice(0, idx) : '';
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export const TRANSLATE_PRESETS = [
  { value: 'default', label: 'Mặc định' },
  { value: 'ai_tong_hop_thong_minh', label: 'AI Tổng hợp thông minh' },
  { value: 'co_trang', label: 'Cổ trang / Kiếm hiệp' },
  { value: 'hien_dai', label: 'Hiện đại / Đời thường' },
  { value: 'anime', label: 'Anime / Hoạt hình' },
  { value: 'review', label: 'Review phim' },
  { value: 'drama', label: 'Drama / Kịch tính' },
  { value: 'tiktok', label: 'Ngắn gọn (Short/TikTok)' },
];

export const SOURCE_LANGS = [
  { value: 'auto', label: 'Tự nhận diện (auto)' },
  { value: 'zh', label: 'Tiếng Trung (zh)' },
  { value: 'en', label: 'Tiếng Anh (en)' },
  { value: 'vi', label: 'Tiếng Việt (vi)' },
  { value: 'ja', label: 'Tiếng Nhật (ja)' },
  { value: 'ko', label: 'Tiếng Hàn (ko)' },
];

export const TARGET_LANGS = [
  { value: 'vi', label: 'Tiếng Việt (vi)' },
  { value: 'en', label: 'Tiếng Anh (en)' },
  { value: 'zh', label: 'Tiếng Trung (zh)' },
  { value: 'ja', label: 'Tiếng Nhật (ja)' },
  { value: 'ko', label: 'Tiếng Hàn (ko)' },
  { value: 'th', label: 'Tiếng Thái (th)' },
  { value: 'id', label: 'Tiếng Indonesia (id)' },
];

export const ENGINE_LABEL: Record<string, string> = {
  vieneu: 'VieNeu',
  capcut: 'CapCut',
  capcut_intl: 'CapCut QT',
  edge: 'Edge TTS',
  elevenlabs: 'ElevenLabs',
  fpt: 'FPT.AI',
  vbee: 'Vbee',
  zalo: 'Zalo AI',
  minimax: 'MiniMax',
  siliconflow: 'SiliconFlow',
  omnivoice: 'Clone',
  bv: 'CapCut',
  cci: 'CapCut QT',
};
