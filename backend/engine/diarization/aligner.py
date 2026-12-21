"""Align ASR transcript segments with diarized speaker spans and build SpeakerProfile list."""

from __future__ import annotations

from typing import Any

# Studio-friendly distinct colors tuned for dark surfaces (#101010 / #161616).
SPEAKER_PALETTE: list[str] = [
    "#5b9bd5",  # muted blue
    "#e07a9a",  # soft rose
    "#58b38f",  # sage green
    "#e2b451",  # PaselSub warm gold
    "#9e86d4",  # dusty violet
    "#56b4c4",  # slate cyan
    "#d98b5f",  # terracotta
    "#8eb86b",  # olive green
]

MIXED_RATIO_THRESHOLD = 0.30
NEAREST_FALLBACK_SEC = 0.75


def pick_sample_window(segments: list[dict[str, Any]]) -> tuple[float | None, float | None]:
    """Pick the cleanest clip (prefer non-mixed, 1.5s..4.5s) for speaker preview playback."""
    if not segments:
        return None, None

    def _score(seg: dict[str, Any]) -> tuple[int, float]:
        dur = max(0.0, float(seg.get("endTime", 0.0)) - float(seg.get("startTime", 0.0)))
        non_mixed = 1 if not seg.get("speakerMixed") else 0
        # Prefer clips near 3.0s inside [1.5, 4.5]
        in_ideal = 1 if 1.5 <= dur <= 4.5 else 0
        dist_score = -abs(dur - 3.0)
        return (non_mixed * 2 + in_ideal, dist_score)

    best = max(segments, key=_score)
    start = float(best.get("startTime", 0.0))
    end = float(best.get("endTime", 0.0))
    if end - start > 5.0:
        end = start + 5.0
    if end <= start:
        return None, None
    return round(start, 3), round(end, 3)


def _cluster_overlaps(
    seg_start: float,
    seg_end: float,
    spans: list[dict[str, Any]],
) -> dict[int, float]:
    overlaps: dict[int, float] = {}
    for sp in spans:
        sp_s = float(sp["start"])
        sp_e = float(sp["end"])
        if sp_e <= seg_start:
            continue
        if sp_s >= seg_end:
            break
        ov = min(seg_end, sp_e) - max(seg_start, sp_s)
        if ov > 0:
            cid = int(sp["cluster"])
            overlaps[cid] = overlaps.get(cid, 0.0) + ov
    return overlaps


def _nearest_cluster(
    seg_start: float,
    seg_end: float,
    spans: list[dict[str, Any]],
    max_gap_sec: float = NEAREST_FALLBACK_SEC,
) -> int | None:
    best_cid: int | None = None
    best_gap = max_gap_sec + 1e-9
    for sp in spans:
        sp_s = float(sp["start"])
        sp_e = float(sp["end"])
        if sp_e < seg_start:
            gap = seg_start - sp_e
        elif sp_s > seg_end:
            gap = sp_s - seg_end
        else:
            gap = 0.0
        if gap < best_gap:
            best_gap = gap
            best_cid = int(sp["cluster"])
    return best_cid


def align_segments_with_spans(
    segments: list[dict[str, Any]],
    spans: list[dict[str, Any]],
    existing_speakers: list[dict[str, Any]] | None = None,
    mixed_ratio_threshold: float = MIXED_RATIO_THRESHOLD,
    nearest_fallback_sec: float = NEAREST_FALLBACK_SEC,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Assign `speakerId` and `speakerMixed` to each segment and build SpeakerProfile list.

    Cluster IDs are renamed sequentially (`spk_1`, `spk_2`, ...) by first appearance order.
    Existing speaker metadata (name, locked gender, custom voiceId, color) is preserved by ID.
    """
    sorted_spans = sorted(
        (sp for sp in spans if float(sp.get("end", 0.0)) > float(sp.get("start", 0.0))),
        key=lambda sp: (float(sp["start"]), float(sp["end"])),
    )

    existing_by_id: dict[str, dict[str, Any]] = {
        str(s["id"]): s for s in (existing_speakers or []) if isinstance(s, dict) and s.get("id")
    }

    raw_assignments: list[tuple[int | None, bool]] = []
    for seg in segments:
        seg_s = float(seg.get("startTime", 0.0))
        seg_e = float(seg.get("endTime", 0.0))
        if seg_e <= seg_s or not sorted_spans:
            raw_assignments.append((None, False))
            continue

        overlaps = _cluster_overlaps(seg_s, seg_e, sorted_spans)
        if overlaps:
            ranked = sorted(overlaps.items(), key=lambda item: item[1], reverse=True)
            primary_cid = ranked[0][0]
            total_ov = sum(v for _, v in ranked)
            second_ratio = (ranked[1][1] / total_ov) if (len(ranked) > 1 and total_ov > 0) else 0.0
            raw_assignments.append((primary_cid, second_ratio >= mixed_ratio_threshold))
        else:
            nearest = _nearest_cluster(seg_s, seg_e, sorted_spans, max_gap_sec=nearest_fallback_sec)
            raw_assignments.append((nearest, False))

    # Map raw cluster IDs to canonical `spk_1`, `spk_2`, ... by first appearance.
    cluster_to_sid: dict[int, str] = {}
    ordered_sids: list[str] = []
    updated_segments: list[dict[str, Any]] = []
    segs_by_sid: dict[str, list[dict[str, Any]]] = {}

    for seg, (cid, is_mixed) in zip(segments, raw_assignments):
        item = dict(seg)
        if cid is not None:
            if cid not in cluster_to_sid:
                sid = f"spk_{len(ordered_sids) + 1}"
                cluster_to_sid[cid] = sid
                ordered_sids.append(sid)
            sid = cluster_to_sid[cid]
            item["speakerId"] = sid
            item["speakerMixed"] = bool(is_mixed)
            segs_by_sid.setdefault(sid, []).append(item)
        else:
            item["speakerId"] = None
            item["speakerMixed"] = False
        updated_segments.append(item)

    profiles: list[dict[str, Any]] = []
    for idx, sid in enumerate(ordered_sids):
        spk_segs = segs_by_sid.get(sid) or []
        total_dur = round(
            sum(max(0.0, float(s.get("endTime", 0.0)) - float(s.get("startTime", 0.0))) for s in spk_segs),
            2,
        )
        sample_s, sample_e = pick_sample_window(spk_segs)
        prev = existing_by_id.get(sid) or {}
        locked = bool(prev.get("genderLocked"))

        profile: dict[str, Any] = {
            "id": sid,
            "name": str(prev.get("name") or f"Nhân vật {idx + 1}"),
            "gender": prev.get("gender") if locked else None,
            "genderConfidence": prev.get("genderConfidence") if locked else None,
            "genderLocked": locked,
            "voiceId": prev.get("voiceId") or None,
            "color": str(prev.get("color") or SPEAKER_PALETTE[idx % len(SPEAKER_PALETTE)]),
            "sampleStart": sample_s,
            "sampleEnd": sample_e,
            "segmentCount": len(spk_segs),
            "totalDuration": total_dur,
        }
        profiles.append(profile)

    return updated_segments, profiles
