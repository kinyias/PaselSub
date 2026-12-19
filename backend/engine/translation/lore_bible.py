"""Translation Lore Bible manager (converted from module `Un`)."""

from __future__ import annotations

from typing import Any

_rel_seq = 0
_MALE_PRONOUNS = frozenset({"anh", "ông", "chú", "bố", "ba", "cha", "thầy", "chàng", "ổng"})
_FEMALE_PRONOUNS = frozenset({"chị", "cô", "bà", "dì", "mẹ", "má", "mợ", "thím", "nàng", "bả"})


def empty_bible() -> dict[str, Any]:
    return {
        "version": 2,
        "rev": 0,
        "detected": None,
        "entities": [],
        "relationships": [],
        "sceneSummaries": {},
        "decisions": [],
    }


def _next_rel_id(bible: dict[str, Any]) -> str:
    global _rel_seq
    _rel_seq += 1
    return f"rel_{bible.get('rev') or 0}_{len(bible.get('relationships') or [])}_{_rel_seq}"


def _norm_rel(rel: dict[str, Any] | None, idx: int) -> dict[str, Any] | None:
    if not rel:
        return None
    spk = rel.get("speakerId") or rel.get("speaker")
    lst = rel.get("listenerId") or rel.get("listener")
    if not spk or not lst:
        return None
    return {
        "id": rel.get("id") or f"rel_legacy_{idx}",
        "speakerId": spk,
        "listenerId": lst,
        "fromScene": rel["fromScene"] if rel.get("fromScene") is not None else 0,
        "toScene": rel.get("toScene"),
        "selfPronoun": rel.get("selfPronoun") or None,
        "addressTerm": rel.get("addressTerm") or None,
        "relation": rel.get("relation") or None,
        "register": rel.get("register") or None,
        "confidence": rel["confidence"] if rel.get("confidence") is not None else 0.6,
        "evidenceUnitIds": list(rel["evidenceUnitIds"]) if isinstance(rel.get("evidenceUnitIds"), list) else [],
        "locked": bool(rel.get("locked")),
    }


def normalize_bible(bible: dict[str, Any] | None) -> dict[str, Any]:
    if not bible or not isinstance(bible, dict):
        return empty_bible()
    rels = [_norm_rel(r, i) for i, r in enumerate(bible["relationships"] if isinstance(bible.get("relationships"), list) else [])]
    return {
        "version": 2,
        "rev": bible.get("rev") or 0,
        "detected": bible.get("detected") or None,
        "entities": list(bible["entities"]) if isinstance(bible.get("entities"), list) else [],
        "relationships": [r for r in rels if r is not None],
        "sceneSummaries": dict(bible.get("sceneSummaries") or {}),
        "decisions": list(bible["decisions"]) if isinstance(bible.get("decisions"), list) else [],
    }


def active_relation_at(
    bible: dict[str, Any] | None,
    speaker_id: str,
    listener_id: str,
    scene_index: int,
) -> dict[str, Any] | None:
    if not bible or not isinstance(bible.get("relationships"), list):
        return None
    matches = [
        r
        for r in bible["relationships"]
        if r.get("speakerId") == speaker_id
        and r.get("listenerId") == listener_id
        and (r.get("fromScene") if r.get("fromScene") is not None else 0) <= scene_index
        and (r.get("toScene") is None or r["toScene"] >= scene_index)
    ]
    if not matches:
        return None
    locked = [r for r in matches if r.get("locked")]
    pool = locked if locked else matches
    best = pool[0]
    for r in pool[1:]:
        if (r.get("fromScene") or 0) >= (best.get("fromScene") or 0):
            best = r
    return best


def _norm_gender(val: Any) -> str | None:
    s = str(val or "").strip().lower()
    if s in ("nam", "male", "m", "trai", "nam giới", "đàn ông"):
        return "male"
    if s in ("nữ", "nu", "female", "f", "gái", "nữ giới", "phụ nữ", "đàn bà"):
        return "female"
    return None


def _entity_gender(name_or_id: Any, entities: list[dict[str, Any]] | None, speakers: list[dict[str, Any]] | None) -> str | None:
    key = str(name_or_id or "").strip().lower()
    if not key:
        return None
    for spk in speakers or []:
        if spk and (str(spk.get("id") or "").lower() == key or str(spk.get("name") or "").lower() == key):
            g = _norm_gender(spk.get("gender"))
            if g:
                return g
    for ent in entities or []:
        if not ent:
            continue
        names = [ent.get("tgt"), ent.get("src"), *(ent.get("aliases") or [])]
        if any(str(n).lower() == key for n in names if n):
            g = _norm_gender(ent.get("gender"))
            if g:
                return g
    return None


def _pronoun_gender(pronoun: Any) -> str | None:
    p = str(pronoun or "").strip().lower()
    if p in _MALE_PRONOUNS:
        return "male"
    if p in _FEMALE_PRONOUNS:
        return "female"
    return None


def relationship_gender_issue(
    rel: dict[str, Any] | None,
    entities: list[dict[str, Any]] | None = None,
    speakers: list[dict[str, Any]] | None = None,
) -> str | None:
    if not rel:
        return None
    sg = _pronoun_gender(rel.get("selfPronoun"))
    if sg:
        eg = _entity_gender(rel.get("speakerId") or rel.get("speaker"), entities, speakers)
        if eg and eg != sg:
            return f"người nói giới '{eg}' không thể tự xưng '{rel['selfPronoun']}'"
    ag = _pronoun_gender(rel.get("addressTerm"))
    if ag:
        eg = _entity_gender(rel.get("listenerId") or rel.get("listener"), entities, speakers)
        if eg and eg != ag:
            return f"người nghe giới '{eg}' không thể bị gọi là '{rel['addressTerm']}'"
    return None


def seed_from_glossary(
    bible: dict[str, Any] | None,
    glossary: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    out = normalize_bible(bible)
    for g in glossary or []:
        if not g or not g.get("source") or not g.get("target"):
            continue
        src_low = str(g["source"]).lower()
        existing = next((e for e in out["entities"] if str(e.get("src") or "").lower() == src_low), None)
        if existing:
            existing["tgt"] = str(g["target"])
            existing["locked"] = True
            existing["confidence"] = 1
        else:
            out["entities"].append(
                {
                    "id": f"g:{g['source']}",
                    "src": str(g["source"]),
                    "tgt": str(g["target"]),
                    "aliases": [],
                    "type": "term",
                    "gender": None,
                    "confidence": 1,
                    "locked": True,
                    "evidence": [],
                }
            )
    return out


def parse_bible_delta(raw: str | None) -> dict[str, list[Any]] | None:
    import json

    if not raw:
        return None
    idx = raw.find("[BIBLE]")
    if idx == -1:
        return None
    tail = raw[idx + 7 :]
    start = tail.find("{")
    if start == -1:
        return None
    depth = 0
    end = -1
    for i in range(start, len(tail)):
        if tail[i] == "{":
            depth += 1
        elif tail[i] == "}":
            depth -= 1
            if depth == 0:
                end = i
                break
    if end == -1:
        return None
    try:
        parsed = json.loads(tail[start : end + 1])
        return {
            "entities": parsed["entities"] if isinstance(parsed.get("entities"), list) else [],
            "relationships": parsed["relationships"] if isinstance(parsed.get("relationships"), list) else [],
        }
    except Exception:
        return None


def merge_bible_delta(
    bible: dict[str, Any] | None,
    delta: dict[str, Any] | None,
    scene_index: int,
    opts: dict[str, Any] | None = None,
) -> dict[str, Any]:
    out = normalize_bible(bible)
    conflicts: list[dict[str, Any]] = []
    if not delta:
        return {"bible": out, "conflicts": conflicts}
    speakers = (opts or {}).get("speakers") or []
    changed = False

    for ent in delta.get("entities") or []:
        if not ent or not ent.get("src") or not ent.get("tgt"):
            continue
        src_low = str(ent["src"]).lower()
        existing = next((e for e in out["entities"] if str(e.get("src") or "").lower() == src_low), None)
        if not existing:
            changed = True
            out["entities"].append(
                {
                    "id": ent.get("id") or f"e:{ent['src']}",
                    "src": str(ent["src"]),
                    "tgt": str(ent["tgt"]),
                    "aliases": list(ent["aliases"]) if isinstance(ent.get("aliases"), list) else [],
                    "type": ent.get("type") or "term",
                    "gender": ent.get("gender") or None,
                    "confidence": ent["confidence"] if ent.get("confidence") is not None else 0.6,
                    "locked": False,
                    "sceneIndex": scene_index,
                    "evidence": list(ent["evidence"]) if isinstance(ent.get("evidence"), list) else [],
                }
            )
        elif not existing.get("locked") and existing.get("tgt") != str(ent["tgt"]):
            conf = ent["confidence"] if ent.get("confidence") is not None else 0.6
            if conf > (existing.get("confidence") or 0):
                changed = True
                conflicts.append({"src": ent["src"], "kept": ent["tgt"], "rejected": existing["tgt"], "sceneIndex": scene_index})
                existing["tgt"] = str(ent["tgt"])
                existing["confidence"] = conf
            else:
                conflicts.append({"src": ent["src"], "kept": existing["tgt"], "rejected": ent["tgt"], "sceneIndex": scene_index})

    for rel in delta.get("relationships") or []:
        spk = rel and (rel.get("speakerId") or rel.get("speaker"))
        lst = rel and (rel.get("listenerId") or rel.get("listener"))
        if not spk or not lst:
            continue
        self_p = rel.get("selfPronoun") or None
        addr_t = rel.get("addressTerm") or None
        conf = rel["confidence"] if rel.get("confidence") is not None else 0.6
        ev = (
            list(rel["evidenceUnitIds"])
            if isinstance(rel.get("evidenceUnitIds"), list)
            else (list(rel["evidence"]) if isinstance(rel.get("evidence"), list) else [])
        )
        issue = relationship_gender_issue(
            {"speakerId": spk, "listenerId": lst, "selfPronoun": self_p, "addressTerm": addr_t},
            out["entities"],
            speakers,
        )
        if issue:
            conflicts.append(
                {
                    "type": "relationship_gender_mismatch",
                    "speakerId": spk,
                    "listenerId": lst,
                    "rejected": f"{self_p}/{addr_t}",
                    "reason": issue,
                    "sceneIndex": scene_index,
                }
            )
            continue

        cur = active_relation_at(out, spk, lst, scene_index)
        if not cur:
            changed = True
            out["relationships"].append(
                {
                    "id": _next_rel_id(out),
                    "speakerId": spk,
                    "listenerId": lst,
                    "fromScene": scene_index,
                    "toScene": None,
                    "selfPronoun": self_p,
                    "addressTerm": addr_t,
                    "relation": rel.get("relation") or None,
                    "register": rel.get("register") or None,
                    "confidence": conf,
                    "evidenceUnitIds": ev,
                    "locked": False,
                }
            )
            continue

        if (cur.get("selfPronoun") or None) == self_p and (cur.get("addressTerm") or None) == addr_t:
            if ev:
                cur["evidenceUnitIds"] = list(dict.fromkeys([*(cur.get("evidenceUnitIds") or []), *ev]))
                changed = True
            if conf > (cur.get("confidence") or 0):
                cur["confidence"] = conf
                changed = True
            continue

        if cur.get("locked"):
            conflicts.append(
                {
                    "type": "relationship_locked",
                    "speakerId": spk,
                    "listenerId": lst,
                    "kept": f"{cur['selfPronoun']}/{cur['addressTerm']}",
                    "rejected": f"{self_p}/{addr_t}",
                    "sceneIndex": scene_index,
                }
            )
            continue

        cur_from = cur["fromScene"] if cur.get("fromScene") is not None else 0
        if scene_index > cur_from:
            changed = True
            cur["toScene"] = scene_index - 1
            new_rel = {
                "id": _next_rel_id(out),
                "speakerId": spk,
                "listenerId": lst,
                "fromScene": scene_index,
                "toScene": None,
                "selfPronoun": self_p,
                "addressTerm": addr_t,
                "relation": rel.get("relation") or None,
                "register": rel.get("register") or None,
                "confidence": conf,
                "evidenceUnitIds": ev,
                "locked": False,
            }
            out["relationships"].append(new_rel)
            conflicts.append(
                {
                    "type": "relation_transition",
                    "speakerId": spk,
                    "listenerId": lst,
                    "from": f"{cur['selfPronoun']}/{cur['addressTerm']}",
                    "to": f"{self_p}/{addr_t}",
                    "sceneIndex": scene_index,
                    "decisionId": new_rel["id"],
                    "closedDecisionId": cur["id"],
                }
            )
        elif conf > (cur.get("confidence") or 0):
            changed = True
            conflicts.append(
                {
                    "type": "relationship_conflict",
                    "speakerId": spk,
                    "listenerId": lst,
                    "kept": f"{self_p}/{addr_t}",
                    "rejected": f"{cur['selfPronoun']}/{cur['addressTerm']}",
                    "sceneIndex": scene_index,
                }
            )
            cur["selfPronoun"] = self_p
            cur["addressTerm"] = addr_t
            cur["confidence"] = conf
            if ev:
                cur["evidenceUnitIds"] = list(dict.fromkeys([*(cur.get("evidenceUnitIds") or []), *ev]))
        else:
            conflicts.append(
                {
                    "type": "relationship_conflict",
                    "speakerId": spk,
                    "listenerId": lst,
                    "kept": f"{cur['selfPronoun']}/{cur['addressTerm']}",
                    "rejected": f"{self_p}/{addr_t}",
                    "sceneIndex": scene_index,
                }
            )

    if changed:
        out["rev"] = (out.get("rev") or 0) + 1
    return {"bible": out, "conflicts": conflicts}


def bible_context_for_chunk(
    bible: dict[str, Any] | None,
    chunk: list[dict[str, Any]] | None,
    speakers: list[dict[str, Any]] | None = None,
    scene_index: int | None = None,
) -> str:
    b = normalize_bible(bible)
    joined = "\n".join((s.get("text") or "") for s in (chunk or [])).lower()
    entities = [e for e in b["entities"] if e.get("src") and str(e["src"]).lower() in joined][:40]
    spk_ids = {s["speakerId"] for s in (chunk or []) if s.get("speakerId")}

    def in_scene(rel: dict[str, Any]) -> bool:
        if scene_index is None:
            return rel.get("toScene") is None
        fr = rel["fromScene"] if rel.get("fromScene") is not None else 0
        to = rel.get("toScene")
        return fr <= scene_index and (to is None or to >= scene_index)

    rels = [
        r
        for r in b["relationships"]
        if in_scene(r)
        and (not spk_ids or r["speakerId"] in spk_ids or r["listenerId"] in spk_ids)
        and (r.get("locked") or not relationship_gender_issue(r, b["entities"], speakers))
    ][: (10 if not spk_ids else 20)]

    spk_lines = [
        f"{s['id']}={s['name']}" + (f"({s['gender']})" if s.get("gender") else "")
        for s in (speakers or [])
        if s.get("id") in spk_ids
    ]
    parts: list[str] = []
    if spk_lines:
        parts.append("Nhân vật: " + "; ".join(spk_lines))
    if entities:
        parts.append(
            "Tên/thuật ngữ (giữ nhất quán): "
            + "; ".join(
                f"{e['src']}={e['tgt']}" + (f"({e['gender']})" if e.get("gender") else "")
                for e in entities
            )
        )
    if rels:
        parts.append(
            "Xưng hô theo CHIỀU nói→nghe (chỉ áp dụng khi đúng người nói và người nghe đó): "
            + "; ".join(
                f"khi {r['speakerId']} nói với {r['listenerId']} thì {r['speakerId']} "
                f"tự xưng '{r.get('selfPronoun') or '?'}' và gọi {r['listenerId']} là '{r.get('addressTerm') or '?'}'"
                + (" (đã khóa)" if r.get("locked") else "")
                for r in rels
            )
        )
    return "\n".join(parts)
