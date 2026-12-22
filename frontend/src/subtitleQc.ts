import type { Segment } from './types';
import { uid } from './utils';

export interface QcSettings {
  maxCps: number;
  minDurationSec: number;
  maxDurationSec: number;
  maxCharsPerLine: number;
}

export const DEFAULT_QC_SETTINGS: QcSettings = {
  maxCps: 22,
  minDurationSec: 0.5,
  maxDurationSec: 8.0,
  maxCharsPerLine: 48,
};

export type QcIssueType =
  | 'invalid_time'
  | 'overlap'
  | 'high_cps'
  | 'too_short'
  | 'too_long'
  | 'long_text'
  | 'tts_overflow'
  | 'untranslated'
  | 'empty';

export interface QcIssue {
  id: string;
  segmentId: string;
  index: number;
  startTime: number;
  type: QcIssueType;
  severity: 'error' | 'warning';
  message: string;
  detail: string;
  autoFixable: boolean;
}

export interface QcReport {
  issues: QcIssue[];
  errorCount: number;
  warningCount: number;
  byType: Record<QcIssueType, number>;
}

const textOf = (seg: Segment): string =>
  (seg.subtitleText || seg.translation || seg.text || '').replace(/\s+/g, ' ').trim();

export function analyzeSegmentsQc(
  segments: Segment[],
  partial?: Partial<QcSettings>,
): QcReport {
  const cfg: QcSettings = { ...DEFAULT_QC_SETTINGS, ...partial };
  const issues: QcIssue[] = [];
  const byType: Record<QcIssueType, number> = {
    invalid_time: 0,
    overlap: 0,
    high_cps: 0,
    too_short: 0,
    too_long: 0,
    long_text: 0,
    tts_overflow: 0,
    untranslated: 0,
    empty: 0,
  };

  const push = (issue: Omit<QcIssue, 'id'>) => {
    issues.push({ ...issue, id: `${issue.type}:${issue.segmentId}:${issues.length}` });
    byType[issue.type] += 1;
  };

  const sortedIdx = segments
    .map((s, idx) => ({ s, idx }))
    .sort((a, b) => a.s.startTime - b.s.startTime || a.s.endTime - b.s.endTime);

  for (let k = 0; k < sortedIdx.length; k++) {
    const { s: seg, idx } = sortedIdx[k];
    const dur = seg.endTime - seg.startTime;
    const body = textOf(seg);
    const hasTrans = Boolean((seg.translation || '').trim() && seg.translation.trim() !== (seg.text || '').trim());

    if (dur <= 0.05) {
      push({
        segmentId: seg.id,
        index: idx,
        startTime: seg.startTime,
        type: 'invalid_time',
        severity: 'error',
        message: 'Mốc thời gian không hợp lệ',
        detail: `${seg.startTime.toFixed(2)}s → ${seg.endTime.toFixed(2)}s`,
        autoFixable: true,
      });
    } else {
      if (dur < cfg.minDurationSec) {
        push({
          segmentId: seg.id,
          index: idx,
          startTime: seg.startTime,
          type: 'too_short',
          severity: 'warning',
          message: `Câu quá ngắn (${dur.toFixed(2)}s)`,
          detail: `Ngưỡng tối thiểu: ${cfg.minDurationSec.toFixed(1)}s`,
          autoFixable: true,
        });
      }
      if (dur > cfg.maxDurationSec) {
        push({
          segmentId: seg.id,
          index: idx,
          startTime: seg.startTime,
          type: 'too_long',
          severity: 'warning',
          message: `Câu quá dài (${dur.toFixed(2)}s)`,
          detail: `Ngưỡng tối đa: ${cfg.maxDurationSec.toFixed(1)}s`,
          autoFixable: body.split(/\s+/).length >= 4,
        });
      }
    }

    if (k + 1 < sortedIdx.length) {
      const next = sortedIdx[k + 1].s;
      if (seg.endTime > next.startTime + 0.01) {
        const ov = seg.endTime - next.startTime;
        push({
          segmentId: seg.id,
          index: idx,
          startTime: seg.startTime,
          type: 'overlap',
          severity: 'error',
          message: `Chồng chéo câu sau (${ov.toFixed(2)}s)`,
          detail: `Kết thúc ${seg.endTime.toFixed(2)}s > bắt đầu câu kế ${next.startTime.toFixed(2)}s`,
          autoFixable: true,
        });
      }
    }

    if (!body) {
      push({
        segmentId: seg.id,
        index: idx,
        startTime: seg.startTime,
        type: 'empty',
        severity: 'error',
        message: 'Câu phụ đề trống',
        detail: 'Không có nội dung gốc hoặc bản dịch',
        autoFixable: false,
      });
    } else {
      const safeDur = Math.max(0.1, dur);
      const cps = body.length / safeDur;
      if (cps > cfg.maxCps) {
        push({
          segmentId: seg.id,
          index: idx,
          startTime: seg.startTime,
          type: 'high_cps',
          severity: 'warning',
          message: `Tốc độ đọc quá nhanh (${cps.toFixed(1)} CPS)`,
          detail: `Ngưỡng: ${cfg.maxCps} ký tự/giây (${body.length} ký tự / ${safeDur.toFixed(2)}s)`,
          autoFixable: false,
        });
      }
      if (body.length > cfg.maxCharsPerLine * 2) {
        push({
          segmentId: seg.id,
          index: idx,
          startTime: seg.startTime,
          type: 'long_text',
          severity: 'warning',
          message: `Nội dung quá dài (${body.length} ký tự)`,
          detail: `Nên tách thành 2 câu (tối đa ~${cfg.maxCharsPerLine * 2} ký tự)`,
          autoFixable: body.split(/\s+/).length >= 4,
        });
      }
    }

    if (seg.audioDuration && dur > 0.1 && seg.audioDuration > dur * 1.15) {
      push({
        segmentId: seg.id,
        index: idx,
        startTime: seg.startTime,
        type: 'tts_overflow',
        severity: 'warning',
        message: `Audio TTS tràn khung (${seg.audioDuration.toFixed(2)}s / ${dur.toFixed(2)}s)`,
        detail: 'Nên bật Tự nhiên (natural_flow) hoặc rút gọn lời thoại',
        autoFixable: false,
      });
    }

    if ((seg.text || '').trim() && !hasTrans) {
      push({
        segmentId: seg.id,
        index: idx,
        startTime: seg.startTime,
        type: 'untranslated',
        severity: 'warning',
        message: 'Chưa dịch',
        detail: seg.text.slice(0, 60),
        autoFixable: false,
      });
    }
  }

  return {
    issues,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    warningCount: issues.filter((i) => i.severity === 'warning').length,
    byType,
  };
}

function splitLongSegment(seg: Segment): Segment[] {
  const srcText = (seg.text || '').trim();
  const trText = (seg.translation || '').trim();
  const target = trText || srcText;
  const words = target.split(/\s+/).filter(Boolean);
  if (words.length < 4) return [seg];

  const mid = Math.floor(words.length / 2);
  let splitAt = mid;
  for (let offset = 0; offset <= Math.min(4, mid - 1); offset++) {
    if (mid + offset < words.length - 1 && /[,.;:!?…]$/.test(words[mid + offset])) {
      splitAt = mid + offset + 1;
      break;
    }
    if (mid - offset > 1 && /[,.;:!?…]$/.test(words[mid - offset - 1])) {
      splitAt = mid - offset;
      break;
    }
  }

  const partA = words.slice(0, splitAt).join(' ').trim();
  const partB = words.slice(splitAt).join(' ').trim();
  if (!partA || !partB) return [seg];

  const ratio = Math.max(0.2, Math.min(0.8, partA.length / Math.max(1, partA.length + partB.length)));
  const tMid = Number((seg.startTime + (seg.endTime - seg.startTime) * ratio).toFixed(3));

  const srcWords = srcText.split(/\s+/).filter(Boolean);
  const srcSplit = Math.max(1, Math.round(srcWords.length * ratio));
  const srcA = srcWords.length >= 2 ? srcWords.slice(0, srcSplit).join(' ') : srcText;
  const srcB = srcWords.length >= 2 ? srcWords.slice(srcSplit).join(' ') : srcText;

  return [
    {
      ...seg,
      endTime: Math.max(seg.startTime + 0.1, tMid - 0.01),
      text: trText ? srcA : partA,
      translation: trText ? partA : '',
      subtitleText: trText ? partA : partA,
      dubbingText: trText ? partA : partA,
      audioPath: null,
      audioDuration: null,
    },
    {
      ...seg,
      id: uid('seg'),
      startTime: tMid + 0.01,
      text: trText ? srcB : partB,
      translation: trText ? partB : '',
      subtitleText: trText ? partB : partB,
      dubbingText: trText ? partB : partB,
      audioPath: null,
      audioDuration: null,
    },
  ];
}

export function fixSingleIssue(
  segments: Segment[],
  issue: QcIssue,
  videoDuration: number,
  partial?: Partial<QcSettings>,
): Segment[] {
  const cfg: QcSettings = { ...DEFAULT_QC_SETTINGS, ...partial };
  const maxDur = videoDuration > 0 ? videoDuration : Infinity;
  const list = segments.map((s) => ({ ...s }));
  const sorted = list
    .map((s, idx) => ({ s, idx }))
    .sort((a, b) => a.s.startTime - b.s.startTime || a.s.endTime - b.s.endTime);

  const pos = sorted.findIndex((x) => x.s.id === issue.segmentId);
  if (pos < 0) return list;
  const cur = sorted[pos].s;
  const next = pos + 1 < sorted.length ? sorted[pos + 1].s : null;

  if (issue.type === 'invalid_time') {
    const cap = next ? Math.max(cur.startTime + 0.15, next.startTime - 0.02) : cur.startTime + Math.max(cfg.minDurationSec, 1.0);
    cur.endTime = Number(Math.min(maxDur, Math.max(cur.startTime + 0.15, cap)).toFixed(3));
    return list;
  }

  if (issue.type === 'overlap' && next) {
    const targetEnd = Number(Math.max(cur.startTime + 0.12, next.startTime - 0.02).toFixed(3));
    if (targetEnd > cur.startTime + 0.08) {
      cur.endTime = targetEnd;
    } else {
      next.startTime = Number((cur.endTime + 0.02).toFixed(3));
      if (next.endTime <= next.startTime + 0.1) {
        next.endTime = Number((next.startTime + 0.5).toFixed(3));
      }
    }
    return list;
  }

  if (issue.type === 'too_short') {
    const desired = cur.startTime + cfg.minDurationSec;
    const ceiling = next ? Math.min(maxDur, next.startTime - 0.02) : maxDur;
    cur.endTime = Number(Math.max(cur.endTime, Math.min(desired, ceiling)).toFixed(3));
    return list;
  }

  if (issue.type === 'too_long' || issue.type === 'long_text') {
    const origIdx = sorted[pos].idx;
    const parts = splitLongSegment(cur);
    if (parts.length > 1) {
      list.splice(origIdx, 1, ...parts);
    }
    return list;
  }

  return list;
}

export function autoFixAllSegments(
  segments: Segment[],
  videoDuration: number,
  partial?: Partial<QcSettings>,
): { segments: Segment[]; fixedCount: number } {
  const cfg: QcSettings = { ...DEFAULT_QC_SETTINGS, ...partial };
  const maxDur = videoDuration > 0 ? videoDuration : Infinity;
  let fixedCount = 0;

  let working = segments
    .map((s) => {
      const cleanedTr = (s.translation || '').replace(/\s+/g, ' ').trim();
      const cleanedTx = (s.text || '').replace(/\s+/g, ' ').trim();
      return {
        ...s,
        text: cleanedTx,
        translation: cleanedTr,
        subtitleText: s.subtitleText ? s.subtitleText.replace(/\s+/g, ' ').trim() : cleanedTr,
      };
    })
    .sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime);

  // 1. Fix invalid durations & overlaps
  for (let i = 0; i < working.length; i++) {
    const cur = working[i];
    const next = i + 1 < working.length ? working[i + 1] : null;
    if (cur.endTime <= cur.startTime + 0.05) {
      const cap = next ? Math.max(cur.startTime + 0.15, next.startTime - 0.02) : cur.startTime + Math.max(cfg.minDurationSec, 1.0);
      cur.endTime = Number(Math.min(maxDur, Math.max(cur.startTime + 0.15, cap)).toFixed(3));
      fixedCount++;
    }
    if (next && cur.endTime > next.startTime + 0.01) {
      const newEnd = Number(Math.max(cur.startTime + 0.12, next.startTime - 0.02).toFixed(3));
      if (newEnd > cur.startTime + 0.08) {
        cur.endTime = newEnd;
      } else {
        next.startTime = Number((cur.endTime + 0.02).toFixed(3));
      }
      fixedCount++;
    }
    const dur = cur.endTime - cur.startTime;
    if (dur < cfg.minDurationSec) {
      const ceiling = next ? Math.min(maxDur, next.startTime - 0.02) : maxDur;
      const expanded = Number(Math.min(cur.startTime + cfg.minDurationSec, ceiling).toFixed(3));
      if (expanded > cur.endTime + 0.02) {
        cur.endTime = expanded;
        fixedCount++;
      }
    }
  }

  // 2. Split overly long segments
  const splitOut: Segment[] = [];
  for (const seg of working) {
    const dur = seg.endTime - seg.startTime;
    const body = textOf(seg);
    if (dur > cfg.maxDurationSec || body.length > cfg.maxCharsPerLine * 2) {
      const parts = splitLongSegment(seg);
      if (parts.length > 1) {
        splitOut.push(...parts);
        fixedCount++;
        continue;
      }
    }
    splitOut.push(seg);
  }

  return { segments: splitOut, fixedCount };
}
