"""Shared per-segment / per-speaker TTS voice resolution helpers."""

from __future__ import annotations

from typing import Any, Dict, Mapping, Optional


def is_vieneu_voice(voice_id: Optional[str]) -> bool:
    return str(voice_id or "").strip().lower().startswith("vieneu:")


def normalize_gender_key(val: Any) -> Optional[str]:
    s = str(val or "").strip().lower()
    if s in ("nam", "male", "m"):
        return "nam"
    if s in ("nữ", "nu", "female", "f"):
        return "nữ"
    return None


def resolve_segment_voice(
    segment: Mapping[str, Any],
    speakers_by_id: Mapping[str, Mapping[str, Any]] | None = None,
    *,
    default_voice: str = "bv:vi_female_huong",
    default_male_voice: Optional[str] = None,
    default_female_voice: Optional[str] = None,
    speaker_voice_map: Mapping[str, str] | None = None,
    use_speaker_mode: bool = True,
) -> str:
    """Resolve effective TTS voice for a segment.

    Priority:
      1. `segment["voiceId"]` (explicit per-line override)
      2. `speaker_voice_map[speakerId]` (pipeline override map)
      3. `speaker["voiceId"]` (assigned in SpeakerCastPanel)
      4. `default_male_voice` / `default_female_voice` by `speaker["gender"]`
      5. `default_voice` fallback
    """
    seg_voice = str(segment.get("voiceId") or "").strip()
    if seg_voice:
        return seg_voice

    if not use_speaker_mode:
        return default_voice

    sid = str(segment.get("speakerId") or "").strip()
    if sid:
        if speaker_voice_map:
            mapped = str(speaker_voice_map.get(sid) or "").strip()
            if mapped:
                return mapped

        spk = (speakers_by_id or {}).get(sid)
        if spk:
            spk_voice = str(spk.get("voiceId") or "").strip()
            if spk_voice:
                return spk_voice
            g = normalize_gender_key(spk.get("gender"))
            if g == "nam" and default_male_voice:
                return str(default_male_voice).strip()
            if g == "nữ" and default_female_voice:
                return str(default_female_voice).strip()

    seg_gender = normalize_gender_key(segment.get("gender"))
    if seg_gender == "nam" and default_male_voice:
        return str(default_male_voice).strip()
    if seg_gender == "nữ" and default_female_voice:
        return str(default_female_voice).strip()

    return default_voice
