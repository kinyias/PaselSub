import React, { useMemo, useState } from 'react';
import type { DiarizationStatus, Segment, SpeakerGender, SpeakerProfile, VoiceItem } from '../types';
import { ENGINE_LABEL, fmtTime } from '../utils';

interface SpeakerCastPanelProps {
  speakers: SpeakerProfile[];
  segments: Segment[];
  voices: VoiceItem[];
  diarizationStatus: DiarizationStatus | null;
  defaultMaleVoice?: string;
  defaultFemaleVoice?: string;
  defaultVoiceId: string;
  busyAnalyzing: boolean;
  hasVideo: boolean;
  onAnalyzeSpeakers: (mode: 'gender' | 'diarize') => void;
  onOpenSettings: () => void;
  onUpdateSpeaker: (id: string, patch: Partial<SpeakerProfile>) => void;
  onMergeSpeakers: (sourceId: string, targetId: string) => void;
  onDeleteSpeaker: (id: string) => void;
  onAddSpeaker: () => void;
  onPickSpeakerVoice: (speaker: SpeakerProfile) => void;
  onPlaySample: (speaker: SpeakerProfile) => void;
  onFilterBySpeaker: (speakerId: string) => void;
}

const formatDurationShort = (sec: number): string => {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m}p ${s}s` : `${m}p`;
};

export const SpeakerCastPanel: React.FC<SpeakerCastPanelProps> = ({
  speakers,
  segments,
  voices,
  diarizationStatus,
  defaultMaleVoice,
  defaultFemaleVoice,
  defaultVoiceId,
  busyAnalyzing,
  hasVideo,
  onAnalyzeSpeakers,
  onOpenSettings,
  onUpdateSpeaker,
  onMergeSpeakers,
  onDeleteSpeaker,
  onAddSpeaker,
  onPickSpeakerVoice,
  onPlaySample,
  onFilterBySpeaker,
}) => {
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null);

  const voiceById = useMemo(() => {
    const map = new Map<string, VoiceItem>();
    voices.forEach((v) => map.set(v.voiceId, v));
    return map;
  }, [voices]);

  const stats = useMemo(() => {
    const byId = new Map<string, { count: number; duration: number; mixed: number }>();
    let unassigned = 0;
    let totalMixed = 0;
    let segMale = 0;
    let segFemale = 0;
    segments.forEach((seg) => {
      const dur = Math.max(0, seg.endTime - seg.startTime);
      if (seg.speakerMixed) totalMixed += 1;
      if (seg.gender === 'nam') segMale += 1;
      else if (seg.gender === 'nữ') segFemale += 1;
      if (!seg.speakerId) {
        unassigned += 1;
        return;
      }
      const cur = byId.get(seg.speakerId) || { count: 0, duration: 0, mixed: 0 };
      cur.count += 1;
      cur.duration += dur;
      if (seg.speakerMixed) cur.mixed += 1;
      byId.set(seg.speakerId, cur);
    });
    const maleCount = speakers.filter((s) => s.gender === 'nam').length;
    const femaleCount = speakers.filter((s) => s.gender === 'nữ').length;
    return { byId, unassigned, totalMixed, maleCount, femaleCount, segMale, segFemale };
  }, [segments, speakers]);

  const resolveVoiceDisplay = (spk: SpeakerProfile): { label: string; engine: string; isFallback: boolean } => {
    const explicit = spk.voiceId;
    if (explicit) {
      const v = voiceById.get(explicit);
      return {
        label: v?.label || v?.name || explicit,
        engine: v?.engine ? ENGINE_LABEL[v.engine] || v.engine.toUpperCase() : '',
        isFallback: false,
      };
    }
    const fallbackId =
      spk.gender === 'nam' && defaultMaleVoice
        ? defaultMaleVoice
        : spk.gender === 'nữ' && defaultFemaleVoice
          ? defaultFemaleVoice
          : defaultVoiceId;
    const v = voiceById.get(fallbackId);
    return {
      label: v?.label || v?.name || fallbackId || 'Giọng mặc định',
      engine: v?.engine ? ENGINE_LABEL[v.engine] || v.engine.toUpperCase() : '',
      isFallback: true,
    };
  };

  const genderReady = diarizationStatus?.genderReady !== false;
  const diarizeReady = diarizationStatus?.ready !== false;
  const hasStep1Genders = stats.segMale + stats.segFemale > 0;

  return (
    <div id="right-tab-speakers" className="speaker-panel">
      {/* Summary & Two-Step Actions */}
      <div className="speaker-panel-header">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="speaker-panel-title">Giới tính &amp; nhân vật</div>
            <div className="speaker-panel-summary">
              {speakers.length > 0 ? (
                <>
                  <span>{speakers.length} vai</span>
                  <span>·</span>
                  <span>{stats.maleCount} nam</span>
                  <span>·</span>
                  <span>{stats.femaleCount} nữ</span>
                  {stats.totalMixed > 0 && (
                    <>
                      <span>·</span>
                      <span style={{ color: 'var(--accent)' }}>{stats.totalMixed} chồng giọng</span>
                    </>
                  )}
                </>
              ) : hasStep1Genders ? (
                <>
                  <span>Bước 1 xong:</span>
                  <span style={{ color: '#8fc1ee' }}>{stats.segMale} câu nam</span>
                  <span>·</span>
                  <span style={{ color: '#f2a9c0' }}>{stats.segFemale} câu nữ</span>
                </>
              ) : (
                <span>Bước 1: Nam/Nữ (nhanh) · Bước 2: Tách từng vai</span>
              )}
            </div>
          </div>
          <button
            type="button"
            className="subtitle-search-icon-btn"
            style={{ width: 24, height: 24, border: '1px solid var(--border-2)' }}
            onClick={onAddSpeaker}
            title="Thêm nhân vật thủ công"
          >
            <span className="material-symbols-rounded" style={{ fontSize: 15 }}>
              person_add
            </span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            id="analyze-gender-btn"
            type="button"
            className={speakers.length === 0 ? 'btn--primary' : 'btn--secondary'}
            style={{ height: 32, fontSize: 11.5, padding: '0 8px' }}
            disabled={!hasVideo || segments.length === 0 || busyAnalyzing}
            onClick={genderReady ? () => onAnalyzeSpeakers('gender') : onOpenSettings}
            title="Bước 1: Chỉ phân biệt Nam/Nữ theo từng câu (nhanh, chỉ cần 16 MB)"
          >
            <span
              className={`material-symbols-rounded${busyAnalyzing ? ' animate-spin' : ''}`}
              style={{ fontSize: 15 }}
            >
              {busyAnalyzing ? 'progress_activity' : genderReady ? 'wc' : 'download'}
            </span>
            {genderReady ? '1. Nam / Nữ' : 'Tải Bước 1'}
          </button>

          <button
            id="analyze-speakers-btn"
            type="button"
            className={speakers.length > 0 ? 'btn--primary' : 'btn--secondary'}
            style={{ height: 32, fontSize: 11.5, padding: '0 8px' }}
            disabled={!hasVideo || segments.length === 0 || busyAnalyzing}
            onClick={diarizeReady ? () => onAnalyzeSpeakers('diarize') : onOpenSettings}
            title="Bước 2 (tùy chọn): Tách từng nhân vật cụ thể, tái sử dụng kết quả Bước 1"
          >
            <span
              className={`material-symbols-rounded${busyAnalyzing ? ' animate-spin' : ''}`}
              style={{ fontSize: 15 }}
            >
              {busyAnalyzing ? 'progress_activity' : diarizeReady ? 'groups' : 'download'}
            </span>
            {diarizeReady ? '2. Phân vai' : 'Tải Bước 2'}
          </button>
        </div>

        {!genderReady && (
          <div className="speaker-notice">
            Chưa tải model. Mở Cài đặt → Hệ thống để tải Bước 1 (~16 MB) hoặc trọn gói Phân vai (~62 MB).
          </div>
        )}
      </div>

      {/* Speaker List */}
      <div className="speaker-list">
        {speakers.length === 0 ? (
          <div className="speaker-empty">
            <span className="material-symbols-rounded" style={{ fontSize: 28, color: 'var(--faint)' }}>
              {hasStep1Genders ? 'check_circle' : 'groups'}
            </span>
            <p className="speaker-empty-title">
              {hasStep1Genders ? 'Đã phân giới tính (Bước 1)' : 'Chưa tách nhân vật'}
            </p>
            <p className="speaker-empty-desc">
              {segments.length === 0
                ? 'Hãy nhận dạng phụ đề trước, sau đó chọn Bước 1 (Nam/Nữ nhanh) hoặc Bước 2 (Phân vai chi tiết).'
                : hasStep1Genders
                  ? `Có ${stats.segMale} câu nam và ${stats.segFemale} câu nữ. Bạn có thể tạo TTS luôn bằng cặp Giọng Nam/Nữ, hoặc bấm “2. Phân vai” nếu muốn tách riêng từng nhân vật.`
                  : 'Bấm “1. Nam / Nữ” để gán giới tính nhanh, hoặc “2. Phân vai” để tách từng nhân vật riêng.'}
            </p>
          </div>
        ) : (
          speakers.map((spk) => {
            const st = stats.byId.get(spk.id) || { count: spk.segmentCount || 0, duration: spk.totalDuration || 0, mixed: 0 };
            const voiceInfo = resolveVoiceDisplay(spk);
            const hasSample =
              typeof spk.sampleStart === 'number' &&
              typeof spk.sampleEnd === 'number' &&
              spk.sampleEnd > spk.sampleStart;
            const otherSpeakers = speakers.filter((o) => o.id !== spk.id);
            const confPct =
              typeof spk.genderConfidence === 'number' && spk.genderConfidence > 0
                ? Math.round(spk.genderConfidence * 100)
                : null;
            const isMerging = mergeSourceId === spk.id;

            const setGender = (g: SpeakerGender) => {
              onUpdateSpeaker(spk.id, {
                gender: g,
                genderLocked: true,
              });
            };

            return (
              <div key={spk.id} className="speaker-card">
                {/* Row 1: Identity + metrics + actions */}
                <div className="speaker-card-head">
                  <span
                    className="speaker-dot"
                    style={{ background: spk.color || '#5b9bd5' }}
                    title={spk.id}
                  />
                  <input
                    type="text"
                    className="speaker-name-input"
                    value={spk.name}
                    onChange={(e) => onUpdateSpeaker(spk.id, { name: e.target.value })}
                    placeholder="Tên nhân vật"
                    aria-label={`Tên nhân vật ${spk.id}`}
                  />
                  <button
                    type="button"
                    className="speaker-metric-btn"
                    onClick={() => onFilterBySpeaker(spk.id)}
                    title="Lọc các câu của nhân vật này ở tab Phụ đề"
                  >
                    {st.count} câu · {formatDurationShort(st.duration)}
                  </button>
                </div>

                {/* Row 2: Gender toggle + sample preview */}
                <div className="speaker-card-controls">
                  <div className="speaker-gender-group" role="group" aria-label={`Giới tính ${spk.name}`}>
                    <button
                      type="button"
                      className={`speaker-gender-btn${spk.gender === 'nam' ? ' is-male active' : ''}`}
                      onClick={() => setGender('nam')}
                      title={
                        spk.gender === 'nam' && confPct && !spk.genderLocked
                          ? `Độ tin cậy: ${confPct}%`
                          : 'Đặt là Nam (khóa khi phân tích lại)'
                      }
                    >
                      Nam
                    </button>
                    <button
                      type="button"
                      className={`speaker-gender-btn${spk.gender === 'nữ' ? ' is-female active' : ''}`}
                      onClick={() => setGender('nữ')}
                      title={
                        spk.gender === 'nữ' && confPct && !spk.genderLocked
                          ? `Độ tin cậy: ${confPct}%`
                          : 'Đặt là Nữ (khóa khi phân tích lại)'
                      }
                    >
                      Nữ
                    </button>
                    <button
                      type="button"
                      className={`speaker-gender-btn${!spk.gender ? ' active' : ''}`}
                      onClick={() => setGender(null)}
                      title="Chưa rõ giới tính"
                    >
                      ?
                    </button>
                  </div>

                  <span className="speaker-conf-label" title={spk.genderLocked ? 'Đã khóa thủ công' : 'Độ tin cậy tự động'}>
                    {spk.genderLocked ? (
                      <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                        lock
                      </span>
                    ) : confPct !== null ? (
                      `${confPct}%`
                    ) : null}
                  </span>

                  <button
                    type="button"
                    className="speaker-sample-btn"
                    disabled={!hasSample}
                    onClick={() => onPlaySample(spk)}
                    title={
                      hasSample
                        ? `Nghe giọng gốc (${fmtTime(spk.sampleStart || 0, true)} – ${fmtTime(spk.sampleEnd || 0, true)})`
                        : 'Chưa có đoạn thoại mẫu'
                    }
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                      play_arrow
                    </span>
                    Mẫu
                  </button>
                </div>

                {/* Row 3: TTS Voice assignment */}
                <div className="speaker-voice-row">
                  <button
                    type="button"
                    className="speaker-voice-btn"
                    onClick={() => onPickSpeakerVoice(spk)}
                    title="Chọn giọng TTS riêng cho nhân vật này"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 14, color: 'var(--accent)', flexShrink: 0 }}>
                      graphic_eq
                    </span>
                    <span className="speaker-voice-name">
                      {voiceInfo.label}
                    </span>
                    {voiceInfo.isFallback && (
                      <span className="speaker-voice-tag">mặc định</span>
                    )}
                    {!voiceInfo.isFallback && voiceInfo.engine && (
                      <span className="speaker-voice-tag">{voiceInfo.engine}</span>
                    )}
                  </button>

                  {spk.voiceId && (
                    <button
                      type="button"
                      className="seg-card-icon-btn"
                      onClick={() => onUpdateSpeaker(spk.id, { voiceId: null })}
                      title="Quay về giọng mặc định theo giới tính"
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                        close
                      </span>
                    </button>
                  )}

                  {otherSpeakers.length > 0 && (
                    <button
                      type="button"
                      className={`seg-card-icon-btn${isMerging ? ' active' : ''}`}
                      onClick={() => setMergeSourceId(isMerging ? null : spk.id)}
                      title="Gộp nhân vật này vào nhân vật khác"
                    >
                      <span className="material-symbols-rounded" style={{ fontSize: 14 }}>
                        call_merge
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    className="seg-card-icon-btn"
                    onClick={() => onDeleteSpeaker(spk.id)}
                    title="Xóa nhân vật"
                  >
                    <span className="material-symbols-rounded" style={{ fontSize: 13 }}>
                      delete
                    </span>
                  </button>
                </div>

                {/* Inline Merge Drawer */}
                {isMerging && otherSpeakers.length > 0 && (
                  <div className="speaker-merge-row">
                    <span className="speaker-merge-label">Gộp toàn bộ {st.count} câu vào:</span>
                    <div className="speaker-merge-targets">
                      {otherSpeakers.map((target) => (
                        <button
                          key={target.id}
                          type="button"
                          className="speaker-merge-target-btn"
                          onClick={() => {
                            onMergeSpeakers(spk.id, target.id);
                            setMergeSourceId(null);
                          }}
                        >
                          <span
                            className="speaker-dot"
                            style={{ width: 7, height: 7, background: target.color || '#5b9bd5' }}
                          />
                          {target.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}

        {speakers.length > 0 && stats.unassigned > 0 && (
          <div className="speaker-unassigned-note">
            Còn {stats.unassigned} câu chưa gán nhân vật (sẽ dùng giọng mặc định).
          </div>
        )}
      </div>
    </div>
  );
};
