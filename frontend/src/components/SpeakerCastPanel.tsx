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
  onAnalyzeSpeakers: () => void;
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
    segments.forEach((seg) => {
      const dur = Math.max(0, seg.endTime - seg.startTime);
      if (seg.speakerMixed) totalMixed += 1;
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
    return { byId, unassigned, totalMixed, maleCount, femaleCount };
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

  const modelsReady = diarizationStatus?.ready !== false;

  return (
    <div id="right-tab-speakers" className="speaker-panel">
      {/* Summary & Primary Action */}
      <div className="speaker-panel-header">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="speaker-panel-title">Nhân vật &amp; giới tính</div>
            <div className="speaker-panel-summary">
              {speakers.length > 0 ? (
                <>
                  <span>{speakers.length} người</span>
                  <span>·</span>
                  <span>{stats.maleCount} nam</span>
                  <span>·</span>
                  <span>{stats.femaleCount} nữ</span>
                  {stats.totalMixed > 0 && (
                    <>
                      <span>·</span>
                      <span style={{ color: 'var(--accent)' }}>{stats.totalMixed} câu chồng giọng</span>
                    </>
                  )}
                </>
              ) : (
                <span>Tách người nói bằng sherpa-onnx + ECAPA-TDNN v2</span>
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

        <button
          id="analyze-speakers-btn"
          type="button"
          className="btn--primary w-full"
          style={{ height: 34, fontSize: 12 }}
          disabled={!hasVideo || segments.length === 0 || busyAnalyzing}
          onClick={modelsReady ? onAnalyzeSpeakers : onOpenSettings}
        >
          <span
            className={`material-symbols-rounded${busyAnalyzing ? ' animate-spin' : ''}`}
            style={{ fontSize: 16 }}
          >
            {busyAnalyzing ? 'progress_activity' : modelsReady ? 'record_voice_over' : 'download'}
          </span>
          {busyAnalyzing
            ? 'Đang phân tích giọng nói…'
            : !modelsReady
              ? 'Tải model trong Cài đặt'
              : speakers.length > 0
                ? 'Phân tích lại giọng nói'
                : 'Phân tích giọng (Nam / Nữ)'}
        </button>

        {!modelsReady && (
          <div className="speaker-notice">
            Chưa tải đủ 3 model ONNX (~60 MB). Mở Cài đặt → Hệ thống để tải một lần và dùng offline.
          </div>
        )}
      </div>

      {/* Speaker List */}
      <div className="speaker-list">
        {speakers.length === 0 ? (
          <div className="speaker-empty">
            <span className="material-symbols-rounded" style={{ fontSize: 28, color: 'var(--faint)' }}>
              groups
            </span>
            <p className="speaker-empty-title">Chưa có danh sách nhân vật</p>
            <p className="speaker-empty-desc">
              {segments.length === 0
                ? 'Hãy nhận dạng phụ đề trước, sau đó bấm Phân tích giọng để tự động tách nhân vật và đoán Nam/Nữ.'
                : 'Bấm “Phân tích giọng (Nam / Nữ)” ở trên để tự động tách từng nhân vật, hoặc thêm thủ công.'}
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
