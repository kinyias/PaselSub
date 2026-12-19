"""Context listener & vocative resolver (converted from module `Gr`)."""

from __future__ import annotations

from typing import Any

from .lore_bible import active_relation_at

GROUP_VOCATIVES: list[str] = [
    "大家", "各位", "同志们", "兄弟们", "诸位",
    "mọi người", "các bạn", "cả nhà",
    "everyone", "everybody", "you all", "y'all",
    "여러분", "みんな", "皆さん", "ทุกคน",
]


def _is_latin_char(ch: str) -> bool:
    if not ch:
        return False
    cp = ord(ch[0])
    return (
        (65 <= cp <= 90)
        or (97 <= cp <= 122)
        or (192 <= cp <= 591)
        or (7680 <= cp <= 7935)
    )


def _has_cjk_or_thai(text: str) -> bool:
    for ch in text:
        cp = ord(ch)
        if (
            (11904 <= cp <= 40959)
            or (12352 <= cp <= 12543)
            or (44032 <= cp <= 55215)
            or (3584 <= cp <= 3711)
        ):
            return True
    return False


def _match_term(haystack: str, needle: str) -> bool:
    if not needle:
        return False
    if _has_cjk_or_thai(needle):
        return needle in haystack
    start = 0
    while True:
        idx = haystack.find(needle, start)
        if idx < 0:
            return False
        prev_ch = haystack[idx - 1] if idx > 0 else ""
        next_ch = haystack[idx + len(needle)] if idx + len(needle) < len(haystack) else ""
        if not _is_latin_char(prev_ch) and not _is_latin_char(next_ch):
            return True
        start = idx + 1


def build_name_index(
    speakers: list[dict[str, Any]] | None,
    bible: dict[str, Any] | None = None,
) -> dict[str, list[str]]:
    idx: dict[str, list[str]] = {}
    entities = (bible or {}).get("entities") or []
    for spk in speakers or []:
        if not spk or not spk.get("id"):
            continue
        names: set[str] = set()
        if spk.get("name"):
            names.add(str(spk["name"]).lower())
        for ent in entities:
            if (
                ent
                and ent.get("tgt")
                and spk.get("name")
                and str(ent["tgt"]).lower() == str(spk["name"]).lower()
            ):
                if ent.get("src"):
                    names.add(str(ent["src"]).lower())
                for alias in ent.get("aliases") or []:
                    names.add(str(alias).lower())
        idx[spk["id"]] = [n for n in names if len(n) >= 2]
    return idx


def _match_vocative(
    text: str | None,
    scene_speakers: list[str],
    name_index: dict[str, list[str]],
    speaker_id: str,
) -> dict[str, Any] | None:
    low = str(text or "").lower()
    if not low:
        return None
    for voc in GROUP_VOCATIVES:
        if _match_term(low, voc):
            return {"listenerId": "group", "confidence": 0.85, "evidence": f"vocative:{voc}"}
    for sid in scene_speakers:
        if sid == speaker_id:
            continue
        for name in name_index.get(sid) or []:
            if _match_term(low, name):
                return {"listenerId": sid, "confidence": 0.9, "evidence": f"vocative:{name}"}
    return None


def resolve_listeners(
    segments: list[dict[str, Any]] | None,
    opts: dict[str, Any] | None = None,
) -> dict[Any, dict[str, Any]]:
    options = opts or {}
    scene_idx_by_pos = options.get("sceneIdxByPos") or []
    bible = options.get("bible")
    speakers = options.get("speakers") or []

    segs = segments or []
    name_index = build_name_index(speakers, bible)
    result: dict[Any, dict[str, Any]] = {}

    by_scene: dict[int, list[int]] = {}
    for pos in range(len(segs)):
        sc = scene_idx_by_pos[pos] if pos < len(scene_idx_by_pos) and scene_idx_by_pos[pos] else 0
        by_scene.setdefault(sc, []).append(pos)

    for scene_idx, positions in by_scene.items():
        scene_speakers = list(dict.fromkeys(segs[p]["speakerId"] for p in positions if segs[p].get("speakerId")))
        for local_i, pos in enumerate(positions):
            seg = segs[pos]
            sid = seg.get("speakerId") or None
            seg_id = seg.get("id")
            if not sid:
                result[seg_id] = {"listenerId": None, "confidence": 0, "evidence": "no_speaker"}
                continue
            others = [s for s in scene_speakers if s != sid]
            locked_rels = [
                r
                for r in ((bible or {}).get("relationships") or [])
                if r.get("locked")
                and r.get("speakerId") == sid
                and (r.get("fromScene") if r.get("fromScene") is not None else 0) <= scene_idx
                and (r.get("toScene") is None or r["toScene"] >= scene_idx)
                and (not others or r.get("listenerId") in others)
            ]
            if len(locked_rels) == 1:
                result[seg_id] = {
                    "listenerId": locked_rels[0]["listenerId"],
                    "confidence": 1,
                    "evidence": "user_lock",
                    "decisionId": locked_rels[0]["id"],
                }
                continue

            voc = _match_vocative(seg.get("text"), scene_speakers, name_index, sid)
            if voc:
                rel = active_relation_at(bible, sid, voc["listenerId"], scene_idx) if voc["listenerId"] != "group" else None
                result[seg_id] = {**voc, "decisionId": rel["id"] if rel else None}
                continue

            if len(others) == 1:
                rel = active_relation_at(bible, sid, others[0], scene_idx)
                result[seg_id] = {
                    "listenerId": others[0],
                    "confidence": 0.85 if rel else 0.8,
                    "evidence": "two_party_scene+relation" if rel else "two_party_scene",
                    "decisionId": rel["id"] if rel else None,
                }
                continue

            if len(others) > 1:
                adj: str | None = None
                for j in range(local_i - 1, -1, -1):
                    cand = segs[positions[j]]
                    if cand.get("speakerId") and not cand.get("speakerMixed") and cand["speakerId"] != sid:
                        adj = cand["speakerId"]
                        break
                if not adj:
                    for j in range(local_i + 1, len(positions)):
                        cand = segs[positions[j]]
                        if cand.get("speakerId") and not cand.get("speakerMixed") and cand["speakerId"] != sid:
                            adj = cand["speakerId"]
                            break
                if adj:
                    rel = active_relation_at(bible, sid, adj, scene_idx)
                    result[seg_id] = {
                        "listenerId": adj,
                        "confidence": 0.5,
                        "evidence": "turn_adjacency",
                        "decisionId": rel["id"] if rel else None,
                    }
                    continue

            result[seg_id] = {"listenerId": None, "confidence": 0, "evidence": "unresolved"}

    return result
