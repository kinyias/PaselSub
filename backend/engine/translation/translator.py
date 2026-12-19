"""Universal LLM translator client (converted from module `Kn`)."""

from __future__ import annotations

import copy
import email.utils
import hashlib
import json
import math
import random
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

import requests

from ..timing.dubbing_plan import DEFAULT_POLICY
from ..timing.scene_split import scene_index_by_start, scene_split
from ..timing.voice_rate import RATE_CEILING, base_syl_per_sec
from .cast_analysis import CAST_MIN_LINES, build_cast_prompt, parse_cast_analysis
from .chunking import chunk_by_run, chunk_token_aware
from .context_resolver import resolve_listeners
from .lang_detect import detect_source_lang
from .languages import lang_code_of, lang_name
from .lore_bible import (
    bible_context_for_chunk,
    merge_bible_delta,
    normalize_bible,
    parse_bible_delta,
    seed_from_glossary,
)
from .preset_registry import get_preset_template
from .prompt_utils import (
    build_condense_prompt,
    build_glossary_block,
    build_polish_prompt,
    build_system_prompt,
    build_user_text,
    build_user_text_with_context,
    cjk_ratio,
    extract_memory,
    merge_translated,
    parse_id_pipe_response,
    vi_syllables_spoken,
)
from .providers import resolve_provider
from .semantic import semantic_anchor_issues

_TIMEOUT_SEC = 120
_CHUNK_BUDGET = 30
_MAX_SYL_PER_SEC = base_syl_per_sec(None) * RATE_CEILING
_SYL_FIT_FACTOR = 0.95
_CONDENSE_MAX_FRAC = 0.85
_CONDENSE_MIN_FRAC = 0.70
_CONDENSE_FLOOR_FRAC = 0.65
_DEEP_FLOOR_FRAC = 0.50
_CONDENSE_MIN_CHUNK = 15
_CONDENSE_MIN_PAR = 3
_RESIDUAL_CAP = DEFAULT_POLICY["residualTempoCap"]
_OVERHEAD_BASE = 200
_OVERHEAD_NORMAL = 400
_OVERHEAD_BIBLE = 1000
_PUNCT_SET = set(".,!?;:'\"“”‘’…()[]{}-–—")


class _PermanentHttpError(Exception):
    permanent = True

    def __init__(self, message: str) -> None:
        super().__init__(message)


def _strip_single_pipe(text: str | None) -> str:
    s = str(text or "").strip()
    return "" if "|" in s.replace("||", "") else s


def _is_permanent_status(status: int | None) -> bool:
    if not status or status in (408, 429):
        return False
    return 400 <= status < 500


def _extract_content(resp: Any, provider_name: str) -> str:
    data = resp.json() if hasattr(resp, "json") else getattr(resp, "data", None)
    choices = data.get("choices") if isinstance(data, dict) else None
    first = choices[0] if isinstance(choices, list) and choices else None
    msg = first.get("message") if isinstance(first, dict) else None
    content = msg.get("content") if isinstance(msg, dict) else None
    if not isinstance(content, str):
        snippet = json.dumps(data, ensure_ascii=False)[:200]
        raise _PermanentHttpError(
            f"{provider_name} trả HTTP 200 nhưng sai định dạng phản hồi "
            f"(thiếu choices[0].message.content). Kiểm tra base URL/model. Nội dung: {snippet}"
        )
    return content


def _retry_after_sec(err: Exception) -> float | None:
    resp = getattr(err, "response", None)
    headers = getattr(resp, "headers", None) if resp is not None else None
    if not headers:
        return None
    val = headers.get("retry-after") or headers.get("Retry-After")
    if not val:
        return None
    try:
        secs = float(val)
        if math.isfinite(secs):
            return min(60.0, max(0.0, secs))
    except (TypeError, ValueError):
        pass
    try:
        dt = email.utils.parsedate_to_datetime(str(val))
        return min(60.0, max(0.0, dt.timestamp() - time.time()))
    except Exception:
        return None


def _disable_gemini_thinking(body: dict[str, Any], model: str | None) -> None:
    if re.search(r"gemini-[3-9]", str(model or ""), re.I):
        body["reasoning_effort"] = "minimal"
        return
    body["reasoning_effort"] = "none"
    body["google"] = {"thinking_config": {"thinking_budget": 0}}


def _tokenize_words(text: str) -> list[str]:
    out = "".join(" " if ch in _PUNCT_SET else ch for ch in text.lower())
    return out.split()


def build_retry_context(
    targets: list[dict[str, Any]],
    translated: list[str],
    miss_idx: list[int],
) -> list[dict[str, Any]]:
    miss_set = set(miss_idx)
    ctx_map: dict[int, dict[str, Any]] = {}
    for mi in miss_idx:
        for nb in (mi - 2, mi - 1, mi + 1):
            if nb < 0 or nb >= len(targets) or nb in miss_set or nb in ctx_map:
                continue
            tr = translated[nb]
            if tr and tr != targets[nb].get("text"):
                ctx_map[nb] = {**targets[nb], "translation": tr, "contextOnly": True}
    return [ctx_map[k] for k in sorted(ctx_map.keys())][:8]


def bible_is_empty(bible: dict[str, Any] | None) -> bool:
    if not bible:
        return True
    return not (bible.get("entities") or []) and not (bible.get("relationships") or [])


class DeepSeekTranslator:
    """Universal OpenAI-compatible LLM translator (DeepSeek / OpenAI / Gemini / Grok / Groq / Custom)."""

    def __init__(self, api_key: str | None) -> None:
        self.api_key = api_key

    def _needs_retry(self, orig: str | None, trans: str | None, source: str, target: str) -> bool:
        o = (orig or "").strip()
        if not o:
            return False
        if not re.search(r"[A-Za-z\u00c0-\u024f]", o) and cjk_ratio(o) < 0.05:
            return False
        t = (trans or "").strip()
        if not t:
            return True
        if o == t:
            return True
        if source in ("auto", "zh", "ja", "ko", ""):
            return (target not in ("zh", "ja", "ko")) and cjk_ratio(t) >= 0.05
        if source != target:
            ow = _tokenize_words(o)
            return len(ow) >= 4 and " ".join(ow) == " ".join(_tokenize_words(t))
        return False

    def _groq_extras(self, target: str, provider: dict[str, Any]) -> str:
        if not provider.get("groqVi") or target != "vi":
            return ""
        return (
            "★ HƯỚNG DẪN RIÊNG (Groq, target=vi): GIỮ ĐẦY ĐỦ ý + honorifics "
            "('phu nhân', 'phu quân', 'tướng công', 'đại nhân', 'ngài', tên gọi). "
            "TRÁNH bóp cụt văn vẻ — diễn đạt tự nhiên, đủ ý. "
            "Cụ thể: '夫人' → 'Phu nhân' (không bỏ), '多谢夫人' → 'Cảm ơn phu nhân' (không cắt thành 'Cảm ơn')."
        )

    def _http_post(self, http: Any, url: str, body: dict[str, Any]) -> Any:
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        resp = http.post(url, json=body, headers=headers, timeout=_TIMEOUT_SEC)
        if hasattr(resp, "raise_for_status"):
            resp.raise_for_status()
        return resp

    def translate_chunk(self, chunk: list[dict[str, Any]], opts: dict[str, Any]) -> dict[str, Any]:
        provider = opts["provider"]
        if not self.api_key:
            raise ValueError(f"No {provider['name']} API key configured")

        target = lang_code_of(opts.get("targetLang") or "vi")
        tname = lang_name(target)
        preset = opts.get("preset") or "default"
        style = get_preset_template(preset, opts.get("promptOverrides"), target)
        http = opts.get("http") or requests
        sleep_fn = opts.get("sleep") or time.sleep
        model = opts.get("model") or "deepseek-v4-flash"
        source = opts.get("source")
        on_status = opts.get("onStatus")
        glossary = opts.get("glossary") or []

        orig_targets = [s for s in chunk if not s.get("contextOnly")]
        has_ctx = len(orig_targets) != len(chunk)
        ordered = sorted(chunk, key=lambda x: float(x.get("startTime") or 0)) if has_ctx else chunk
        targets = [s for s in ordered if not s.get("contextOnly")]
        n_targets = len(targets)
        texts = [s.get("text") or "" for s in targets]

        def restore_order(vals: list[str]) -> list[str]:
            if not has_ctx:
                return vals
            by_id = {targets[i].get("id"): vals[i] for i in range(len(targets))}
            return [by_id.get(s.get("id"), vals[i]) for i, s in enumerate(orig_targets)]

        eff_src = None if source in ("auto", None, "") else source
        has_spk = any(s.get("speakerLabel") or s.get("speakerId") for s in targets)
        glossary_block = build_glossary_block(glossary)
        sys_prompt = build_system_prompt(target, tname, n_targets, source or "auto", style, False, has_spk) + glossary_block
        hint = self._groq_extras(target, provider)

        if has_ctx:
            user_prompt = build_user_text_with_context(
                ordered,
                target,
                source or "auto",
                tname,
                {
                    "rolling_memory": opts.get("memory") or "",
                    "extra_hint": hint,
                    "bible_context": opts.get("bibleContext") or "",
                    "prompt_name": preset,
                    "eff_src": eff_src,
                },
            )
        else:
            user_prompt = build_user_text(
                texts,
                target,
                source or "auto",
                tname,
                {
                    "prompt_name": preset,
                    "rolling_memory": opts.get("memory") or "",
                    "extra_hint": hint,
                    "eff_src": eff_src,
                    "speakerLabels": [s.get("speakerLabel") or s.get("speakerId") or None for s in targets],
                    "bible_context": opts.get("bibleContext") or "",
                    "request_bible": opts.get("requestBible") is True,
                },
            )

        overhead = _OVERHEAD_BASE + (_OVERHEAD_BIBLE if opts.get("requestBible") is True else _OVERHEAD_NORMAL)
        est_out = n_targets * 30
        if provider.get("fixedTokens"):
            max_tokens = provider["fixedTokens"]
        elif provider.get("isDeepSeek"):
            raw_tok = max(4096, est_out + overhead)
            max_tokens = raw_tok if "v4" in model.lower() else min(8192, raw_tok)
        elif provider.get("isGeminiLike"):
            max_tokens = min(provider["maxTokCap"], max(16384, n_targets * 280 + overhead))
        else:
            max_tokens = min(provider["maxTokCap"], max(4096, est_out + overhead))

        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.6,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if provider.get("isDeepSeek"):
            body["thinking"] = {"type": "disabled"}
        elif provider.get("isGeminiLike"):
            _disable_gemini_thinking(body, model)

        budget = opts.get("budget")
        stats = opts.get("stats")
        last_err: Exception | None = None

        for attempt in range(10):
            if budget is not None and budget["remaining"] <= 0:
                break
            if budget is not None:
                budget["remaining"] -= 1
            if stats is not None:
                stats["attempts"] += 1
            try:
                resp = self._http_post(http, provider["url"], body)
                content = _extract_content(resp, provider["name"])
                if stats is not None:
                    stats["estTokens"] += math.ceil((len(sys_prompt) + len(user_prompt) + len(content)) / 4)
                parsed = parse_id_pipe_response(content, n_targets)
                if not parsed and on_status:
                    head = content[:120].replace("\n", " ")
                    on_status(
                        f"⚠️ {provider['name']} returned 200 but 0/{n_targets} lines parsed "
                        f"(model may not follow ID|text format). Raw head: {head}"
                    )
                merged = merge_translated(parsed, texts)
                delta = parse_bible_delta(content)
                data = resp.json() if hasattr(resp, "json") else getattr(resp, "data", {})
                finish = (data.get("choices") or [{}])[0].get("finish_reason")
                if on_status and finish == "length":
                    bible_note = "" if delta else ", KHÔNG nhận được [BIBLE]"
                    on_status(
                        f"⚠️ {provider['name']} cắt câu trả lời vì hết max_tokens ({max_tokens}) "
                        f"— {len(parsed)}/{n_targets} dòng đọc được{bible_note}. Giảm số dòng mỗi chunk cho model này."
                    )
                return {
                    "texts": restore_order(merged),
                    "memory": extract_memory(content),
                    "bibleDelta": delta,
                }
            except Exception as err:
                last_err = err
                resp_obj = getattr(err, "response", None)
                status = getattr(resp_obj, "status_code", None) if resp_obj is not None else None
                if status is None and resp_obj is not None:
                    status = getattr(resp_obj, "status", None)
                if on_status:
                    body_snippet = ""
                    if resp_obj is not None:
                        try:
                            raw_text = getattr(resp_obj, "text", "") or ""
                            if raw_text:
                                body_snippet = f" | body={raw_text[:280].replace(chr(10), ' ')}"
                        except Exception:
                            body_snippet = ""
                    detail = f"{str(err)[:200]}{body_snippet}"
                    tag = f" [HTTP {status}]" if status else ""
                    on_status(f"⚠️ {provider['name']} request failed (attempt {attempt + 1}/10){tag}: {detail}")
                if getattr(err, "permanent", False) or _is_permanent_status(status):
                    break
                if attempt < 9 and (budget is None or budget["remaining"] > 0):
                    ra = _retry_after_sec(err)
                    if ra is not None:
                        sleep_fn(ra)
                    else:
                        base = 8.0 if (status == 429 or (status and 500 <= status < 600)) else 2.0
                        wait = min(60.0, base * (2**attempt))
                        sleep_fn(wait * (0.7 + random.random() * 0.6))

        if budget is not None and budget["remaining"] <= 0:
            if on_status:
                on_status(
                    f"⚠️ {provider['name']}: hết ngân sách thử lại cho chunk này; "
                    f"{n_targets} dòng sẽ được đánh dấu để rà lại."
                )
            return {"texts": [s.get("text") or "" for s in orig_targets], "memory": "", "bibleDelta": None}
        assert last_err is not None
        raise last_err

    def analyze_cast(self, segments: list[dict[str, Any]], opts: dict[str, Any]) -> dict[str, Any] | None:
        http = opts.get("http") or requests
        sleep_fn = opts.get("sleep") or time.sleep
        model = opts.get("model") or "deepseek-v4-flash"
        provider = opts["provider"]
        stats = opts.get("stats")
        on_status = opts.get("onStatus")
        target = lang_code_of(opts.get("targetLang") or "vi")
        prompt = build_cast_prompt(segments, target, opts.get("source"), opts.get("speakers") or [])
        if on_status:
            tag = " (lấy mẫu)" if prompt["sampled"] else ""
            on_status(f"Phân tích nhân vật + xưng hô trên {prompt['lineCount']} dòng{tag} trước khi dịch...")

        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": prompt["system"]},
                {"role": "user", "content": prompt["user"]},
            ],
            "temperature": 0.2,
            "max_tokens": min(provider.get("maxTokCap") or 8192, 3000),
            "stream": False,
        }
        if provider.get("isDeepSeek"):
            body["thinking"] = {"type": "disabled"}
        elif provider.get("isGeminiLike"):
            _disable_gemini_thinking(body, model)

        for attempt in range(2):
            if stats is not None:
                stats["attempts"] += 1
            try:
                resp = self._http_post(http, provider["url"], body)
                content = _extract_content(resp, provider["name"])
                if stats is not None:
                    stats["estTokens"] += math.ceil((len(prompt["system"]) + len(prompt["user"]) + len(content)) / 4)
                cast = parse_cast_analysis(content)
                if cast and on_status:
                    setting = f" · bối cảnh: {cast['setting']}" if cast.get("setting") else ""
                    on_status(
                        f"Hồ sơ phim: {len(cast['entities'])} nhân vật, "
                        f"{len(cast['relationships'])} cặp xưng hô{setting}."
                    )
                return {"cast": cast}
            except Exception as err:
                resp_obj = getattr(err, "response", None)
                status = getattr(resp_obj, "status_code", None) if resp_obj is not None else None
                if getattr(err, "permanent", False) or _is_permanent_status(status):
                    break
                if attempt == 0:
                    sleep_fn(1.5)
        if on_status:
            on_status("⚠️ Phân tích nhân vật thất bại — dịch tiếp không có hồ sơ dựng sẵn.")
        return None

    def polish_chunk(self, items: list[dict[str, Any]], opts: dict[str, Any]) -> list[str]:
        http = opts.get("http") or requests
        sleep_fn = opts.get("sleep") or time.sleep
        model = opts.get("model") or "deepseek-v4-flash"
        provider = opts["provider"]
        budget = opts.get("budget")
        stats = opts.get("stats")
        target = lang_code_of(opts.get("targetLang") or "vi")
        prompt = build_polish_prompt(target, lang_name(target), items)
        per_line = 200 if provider.get("isGeminiLike") else 60
        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": prompt["system"]},
                {"role": "user", "content": prompt["user"]},
            ],
            "temperature": 0.45,
            "max_tokens": min(provider.get("maxTokCap") or 8192, max(2048, len(items) * per_line)),
            "stream": False,
        }
        if provider.get("isDeepSeek"):
            body["thinking"] = {"type": "disabled"}
        elif provider.get("isGeminiLike"):
            _disable_gemini_thinking(body, model)

        for attempt in range(2):
            if budget is not None and budget["remaining"] <= 0:
                break
            if budget is not None:
                budget["remaining"] -= 1
            if stats is not None:
                stats["attempts"] += 1
            try:
                resp = self._http_post(http, provider["url"], body)
                content = _extract_content(resp, provider["name"])
                if stats is not None:
                    stats["estTokens"] += math.ceil((len(prompt["system"]) + len(prompt["user"]) + len(content)) / 4)
                parsed = parse_id_pipe_response(content, len(items))
                return [parsed.get(it["n"] - 1, "") for it in items]
            except Exception as err:
                resp_obj = getattr(err, "response", None)
                status = getattr(resp_obj, "status_code", None) if resp_obj is not None else None
                if getattr(err, "permanent", False) or _is_permanent_status(status):
                    break
                if attempt == 0:
                    sleep_fn(1.5)
        return ["" for _ in items]

    def condense_chunk(self, items: list[dict[str, Any]], opts: dict[str, Any]) -> list[str]:
        http = opts.get("http") or requests
        sleep_fn = opts.get("sleep") or time.sleep
        model = opts.get("model") or "deepseek-v4-flash"
        provider = opts["provider"]
        budget = opts.get("budget")
        stats = opts.get("stats")
        target = lang_code_of(opts.get("targetLang") or "vi")
        prompt = build_condense_prompt(target, lang_name(target), items, {"deep": opts.get("deep") is True})
        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": prompt["system"]},
                {"role": "user", "content": prompt["user"]},
            ],
            "temperature": 0.3,
            "max_tokens": max(2048, len(items) * 80),
            "stream": False,
        }
        if provider.get("isDeepSeek"):
            body["thinking"] = {"type": "disabled"}
        elif provider.get("isGeminiLike"):
            _disable_gemini_thinking(body, model)

        for attempt in range(2):
            if budget is not None and budget["remaining"] <= 0:
                break
            if budget is not None:
                budget["remaining"] -= 1
            if stats is not None:
                stats["attempts"] += 1
            try:
                resp = self._http_post(http, provider["url"], body)
                content = _extract_content(resp, provider["name"])
                if stats is not None:
                    stats["estTokens"] += math.ceil((len(prompt["system"]) + len(prompt["user"]) + len(content)) / 4)
                parsed = parse_id_pipe_response(content, len(items))
                return [_strip_single_pipe(parsed.get(it["n"] - 1, "")) for it in items]
            except Exception as err:
                resp_obj = getattr(err, "response", None)
                status = getattr(resp_obj, "status_code", None) if resp_obj is not None else None
                if getattr(err, "permanent", False) or _is_permanent_status(status):
                    break
                if attempt == 0:
                    sleep_fn(1.5)
        return ["" for _ in items]

    def condense_with_budgets(
        self,
        items: list[dict[str, Any]] | None,
        opts: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        options = opts or {}
        target = lang_code_of(options.get("targetLang") or "vi")
        model = options.get("model") or "deepseek-v4-flash"
        provider = resolve_provider(model, options.get("url"), options.get("isCustomProvider"))
        entities = options.get("entities") or []
        http = options.get("http") or requests
        sleep_fn = options.get("sleepFn") or time.sleep
        on_status = options.get("onStatus")
        on_progress = options.get("onProgress")
        try:
            raw_par = int(options.get("parallelJobs") or 1)
        except (TypeError, ValueError):
            raw_par = 1
        max_par = max(_CONDENSE_MIN_PAR, max(1, min(10, raw_par)))

        valid = [
            it
            for it in (items or [])
            if it and it.get("id") is not None and it.get("full") and it.get("read") and isinstance(it.get("budgetSyl"), (int, float)) and math.isfinite(it["budgetSyl"])
        ]
        takes: dict[Any, str | None] = {it["id"]: None for it in valid}
        if not valid:
            return {"takes": takes}

        pseudo = [{"text": f"{it.get('source') or ''} {it['full']}"} for it in valid]
        n_par = min(max_par, max(1, math.ceil(len(valid) / _CONDENSE_MIN_CHUNK)))
        sizes = [
            len(c)
            for c in chunk_token_aware(
                pseudo,
                {
                    "maxLines": max(1, min(math.ceil(len(valid) / n_par), provider.get("chunkLines") or _CONDENSE_MIN_CHUNK)),
                    "tokenBudget": math.floor((provider.get("inputTokenBudget") or 16000) * 0.35),
                },
            )
        ]
        if sum(sizes) != len(valid):
            batches = [valid]
        else:
            batches = []
            pos = 0
            for sz in sizes:
                batches.append(valid[pos : pos + sz])
                pos += sz

        if on_status:
            extra = f" ({len(batches)} lô)" if len(batches) > 1 else ""
            on_status(f"Rút gọn theo số đo thật cho {len(valid)} câu vẫn vượt khung{extra}...")

        lock = threading.Lock()
        done_count = 0
        batches_done = 0

        def emit() -> None:
            if on_progress:
                on_progress({"done": done_count, "total": len(valid), "batchesDone": batches_done, "batches": len(batches)})

        emit()

        def accept(it: dict[str, Any], cand: str | None) -> None:
            c = (cand or "").strip()
            if not c or c == it["full"] or c == it["read"]:
                return
            full_s = vi_syllables_spoken(it["full"])
            cand_s = vi_syllables_spoken(c)
            if cand_s >= vi_syllables_spoken(it["read"]) or cand_s < math.floor(full_s * _DEEP_FLOOR_FRAC):
                return
            if semantic_anchor_issues(it["full"], c, {"target": target, "entities": entities}):
                return
            takes[it["id"]] = c

        def run_batch(batch: list[dict[str, Any]]) -> None:
            nonlocal done_count, batches_done
            payload = [
                {
                    "n": i + 1,
                    "source": it.get("source") or "",
                    "full": it["full"],
                    "budget": it["budgetSyl"],
                    "budgetMin": it["budgetMinSyl"] if isinstance(it.get("budgetMinSyl"), (int, float)) and math.isfinite(it["budgetMinSyl"]) else None,
                }
                for i, it in enumerate(batch)
            ]
            try:
                res = self.condense_chunk(
                    payload,
                    {"http": http, "sleep": sleep_fn, "model": model, "provider": provider, "targetLang": target, "budget": {"remaining": 4}, "deep": True},
                )
            except Exception:
                res = ["" for _ in payload]
            with lock:
                for it, cand in zip(batch, res):
                    accept(it, cand)
                done_count += len(batch)
                batches_done += 1
                emit()

        if len(batches) == 1:
            run_batch(batches[0])
        else:
            with ThreadPoolExecutor(max_workers=min(max_par, len(batches))) as pool:
                list(pool.map(run_batch, batches))
        return {"takes": takes}

    def translate_segments(
        self,
        segments: list[dict[str, Any]],
        target_lang: str = "vi",
        preset: str = "default",
        model: str = "deepseek-v4-flash",
        http: Any = None,
        sleep_fn: Callable[[float], None] | None = None,
        on_status: Callable[[str], None] | None = None,
        url: str | None = None,
        parallel_jobs: int = 1,
        source: str | None = None,
        is_custom_provider: Any = False,
        glossary: list[dict[str, Any]] | None = None,
        on_progress: Callable[[dict[str, int]], None] | None = None,
        on_chunk_result: Callable[[dict[str, Any]], None] | None = None,
        prompt_overrides: dict[str, Any] | None = None,
        bible: dict[str, Any] | None = None,
        speakers: list[dict[str, Any]] | None = None,
        cache_get: Callable[[str], Any] | None = None,
        cache_set: Callable[[str, Any], None] | None = None,
        polish: bool = False,
        cast_analysis: bool = True,
    ) -> dict[str, Any]:
        http_client = http or requests
        sleeper = sleep_fn or time.sleep
        target = lang_code_of(target_lang)
        provider = resolve_provider(model, url, is_custom_provider)
        glossary_list = glossary or []
        speaker_list = speakers or []

        if source and source != "auto":
            detected = {"lang": source, "confidence": 1}
            eff_src = source
        else:
            detected = detect_source_lang(segments)
            eff_src = detected["lang"] if detected["confidence"] >= 0.5 else "auto"

        if on_status and (not source or source == "auto"):
            label = "không chắc → prompt trung tính" if eff_src == "auto" else eff_src
            on_status(f"Ngôn ngữ nguồn (auto): {label} ({round(detected['confidence'] * 100)}%)")

        stats = {"attempts": 0, "estTokens": 0, "polished": 0}
        do_polish = polish is True
        cur_bible = seed_from_glossary(normalize_bible(bible), glossary_list)
        cur_bible["detected"] = {"sourceLang": detected["lang"], "confidence": detected["confidence"]}
        conflicts: list[dict[str, Any]] = []
        initial_mem: str | None = None

        if cast_analysis is not False and bible_is_empty(cur_bible):
            cast_lines = [s for s in segments if s and not s.get("contextOnly") and str(s.get("text") or "").strip()]
            if len(cast_lines) >= CAST_MIN_LINES:
                cast_key = None
                if cache_get or cache_set:
                    payload = json.dumps(
                        {"v": 1, "kind": "cast", "t": [s["text"] for s in cast_lines], "lang": target, "model": model, "src": eff_src or "auto"},
                        ensure_ascii=False,
                    )
                    cast_key = hashlib.sha1(payload.encode("utf-8")).hexdigest()
                cached = cache_get(cast_key) if (cast_key and cache_get) else None
                if not isinstance(cached, dict) or "cast" not in cached:
                    cached = self.analyze_cast(
                        cast_lines,
                        {
                            "http": http_client,
                            "sleep": sleeper,
                            "model": model,
                            "provider": provider,
                            "stats": stats,
                            "onStatus": on_status,
                            "targetLang": target,
                            "source": eff_src,
                            "speakers": speaker_list,
                        },
                    )
                    if cached and cast_key and cache_set:
                        cache_set(cast_key, cached)
                cast_obj = cached.get("cast") if cached else None
                if cast_obj:
                    merged = merge_bible_delta(cur_bible, cast_obj, 0, {"speakers": speaker_list})
                    cur_bible = merged["bible"]
                    conflicts.extend(merged["conflicts"])
                    if cast_obj.get("setting") or cast_obj.get("summary"):
                        parts = ["BỐI CẢNH:", cast_obj.get("setting"), cast_obj.get("summary")]
                        initial_mem = " ".join(p for p in parts if p)

        has_context_items = any(s and s.get("contextOnly") for s in segments)
        working = [
            {**s, "duration": max(0.1, float(s.get("endTime") or 0) - float(s.get("startTime") or 0))}
            for s in segments
        ]
        scene_starts = scene_split(working)["sceneStartIndices"]
        scene_idx_by_pos = scene_index_by_start(scene_starts, len(working))

        def max_side(d: float) -> float:
            return min(DEFAULT_POLICY["borrowSideMaxSec"], DEFAULT_POLICY["borrowSideMaxFrac"] * d)

        def max_tot(d: float) -> float:
            return min(DEFAULT_POLICY["borrowTotalMaxSec"], DEFAULT_POLICY["borrowTotalMaxFrac"] * d)

        for i, seg in enumerate(working):
            d = seg["duration"]
            prev_s = working[i - 1] if i > 0 else None
            next_s = working[i + 1] if i + 1 < len(working) else None
            prev_break = (scene_idx_by_pos[i] != scene_idx_by_pos[i - 1]) if prev_s else True
            next_break = (scene_idx_by_pos[i + 1] != scene_idx_by_pos[i]) if next_s else True
            left_gap = 0.0
            if prev_s and not prev_break:
                left_gap = max(0.0, seg["startTime"] - (prev_s.get("endTime") or 0) - DEFAULT_POLICY["safetyGapSec"]) * 0.5
            elif not prev_s:
                left_gap = max(0.0, float(seg.get("startTime") or 0))
            right_gap = 0.0
            if next_s and not next_break:
                right_gap = max(0.0, next_s["startTime"] - seg["endTime"] - DEFAULT_POLICY["safetyGapSec"]) * 0.5
            elif not next_s:
                right_gap = max_side(d)
            borrow = min(min(left_gap, max_side(d)) + min(right_gap, max_side(d)), max_tot(d))
            seg["budgetSyl"] = max(2, math.floor((d + borrow) * _MAX_SYL_PER_SEC * _SYL_FIT_FACTOR))

        listener_map = resolve_listeners(working, {"sceneIdxByPos": scene_idx_by_pos, "bible": cur_bible, "speakers": speaker_list})
        for seg in working:
            info = listener_map.get(seg.get("id"))
            seg["listenerId"] = info["listenerId"] if info else None
            seg["listenerConfidence"] = info["confidence"] if info else 0
            seg["relationDecisionId"] = info.get("decisionId") if info else None
            if seg.get("speakerId"):
                lbl = "nhóm" if seg["listenerId"] == "group" else ("?" if seg["listenerId"] is None else seg["listenerId"])
                seg["speakerLabel"] = f"{seg['speakerId']}→{lbl}"

        chunks = (
            chunk_by_run(working, provider["chunkLines"])
            if has_context_items
            else chunk_token_aware(
                working,
                {
                    "maxLines": provider["chunkLines"],
                    "tokenBudget": math.floor((provider.get("inputTokenBudget") or 16000) * 0.35),
                    "sceneStart": scene_starts,
                },
            )
        )

        pos_by_id = {s.get("id"): i for i, s in enumerate(segments)}

        def chunk_scene_idx(ch: list[dict[str, Any]]) -> int:
            first = next((x for x in ch if not x.get("contextOnly")), ch[0] if ch else None)
            pos = pos_by_id.get(first.get("id")) if first else None
            return scene_idx_by_pos[pos] if pos is not None and pos < len(scene_idx_by_pos) else 0

        def glossary_for(ch: list[dict[str, Any]]) -> list[dict[str, Any]]:
            joined = "\n".join(x.get("text") or "" for x in ch).lower()
            return [g for g in glossary_list if g and g.get("source") and str(g["source"]).lower() in joined]

        base_opts = {
            "targetLang": target,
            "preset": preset,
            "http": http_client,
            "sleep": sleeper,
            "model": model,
            "source": eff_src,
            "provider": provider,
            "onStatus": on_status,
            "promptOverrides": prompt_overrides,
            "stats": stats,
        }
        try:
            n_workers = max(1, min(10, int(parallel_jobs or 1)))
        except (TypeError, ValueError):
            n_workers = 1

        out_texts: list[str | None] = [None] * len(segments)
        suspect_ids: set[Any] = set()
        dubbing_all: dict[Any, str] = {}
        state_lock = threading.Lock()
        gloss_hash = hashlib.sha1(json.dumps(glossary_list, ensure_ascii=False).encode("utf-8")).hexdigest()[:12]
        preset_hash = hashlib.sha1(str(get_preset_template(preset, prompt_overrides, target) or "").encode("utf-8")).hexdigest()[:12]
        prov_hash = hashlib.sha1(f"{provider.get('name') or ''}|{provider.get('url') or ''}".encode("utf-8")).hexdigest()[:12]

        def cache_key_for(ch: list[dict[str, Any]], req_bible: bool) -> str:
            t_list = [x["text"] for x in ch if not x.get("contextOnly")]
            key = hashlib.sha1(
                json.dumps(
                    {
                        "v": 3, "t": t_list, "lang": target, "model": model, "preset": preset,
                        "pt": preset_hash, "src": eff_src or "auto", "p": prov_hash,
                        "rb": 2 if req_bible else 0, "g": gloss_hash,
                    },
                    ensure_ascii=False,
                ).encode("utf-8")
            ).hexdigest()
            return f"{key}:po1" if do_polish else key

        def run_chunk_core(ch: list[dict[str, Any]], mem: str | None, tag: str, bible_ctx: str, req_bible: bool, entities: list[dict[str, Any]]) -> dict[str, Any]:
            targets = [x for x in ch if not x.get("contextOnly")]
            ctx_items = [x for x in ch if x.get("contextOnly")]
            gl = glossary_for(ch)
            budget = {"remaining": _CHUNK_BUDGET}
            cur_mem = mem or ""

            def call(items: list[dict[str, Any]], m: str) -> dict[str, Any]:
                while budget["remaining"] > 0:
                    try:
                        return self.translate_chunk(
                            items,
                            {**base_opts, "glossary": gl, "memory": m, "budget": budget, "bibleContext": bible_ctx, "requestBible": req_bible},
                        )
                    except Exception as err:
                        status = getattr(getattr(err, "response", None), "status_code", None)
                        if getattr(err, "permanent", False) or _is_permanent_status(status):
                            raise
                        budget["remaining"] -= 1
                return {"texts": [x["text"] for x in items if not x.get("contextOnly")], "memory": "", "bibleDelta": None}

            res = call(ch, cur_mem)
            translated = list(res["texts"])
            delta = res.get("bibleDelta")
            if res.get("memory"):
                cur_mem = res["memory"]

            prev_miss = math.inf
            stagnant = 0
            for rnd in range(20):
                miss = [i for i, t in enumerate(targets) if self._needs_retry(t["text"], translated[i], eff_src, target)]
                if not miss:
                    break
                if len(miss) >= prev_miss:
                    stagnant += 1
                    if stagnant >= 2:
                        with state_lock:
                            for i in miss:
                                suspect_ids.add(targets[i]["id"])
                        break
                else:
                    stagnant = 0
                prev_miss = len(miss)
                if rnd == 19:
                    with state_lock:
                        for i in miss:
                            suspect_ids.add(targets[i]["id"])
                retry_targets = [targets[i] for i in miss]
                if on_status:
                    on_status(f"Retranslating {len(retry_targets)} missed segments{tag} (round {rnd + 1}/20)...")
                retry_ctx = ctx_items if ctx_items else build_retry_context(targets, translated, miss)
                rres = call(retry_targets + retry_ctx, cur_mem)
                if rres.get("memory"):
                    cur_mem = rres["memory"]
                for i, new_t in enumerate(rres["texts"]):
                    if not self._needs_retry(retry_targets[i]["text"], new_t, eff_src, target):
                        translated[miss[i]] = new_t

            if do_polish and budget["remaining"] > 0:
                p_items = [
                    {"n": i + 1, "source": t.get("text") or "", "draft": translated[i], "idx": i}
                    for i, t in enumerate(targets)
                    if translated[i] and translated[i] != t.get("text")
                ]
                # Re-number 1..len(p_items)
                for pi_idx, it in enumerate(p_items):
                    it["n"] = pi_idx + 1
                if p_items:
                    if on_status:
                        on_status(f"Biên tập lại {len(p_items)} câu cho trôi chảy{tag}...")
                    polished = self.polish_chunk(p_items, {**base_opts, "budget": budget})
                    for it, cand in zip(p_items, polished):
                        c = (cand or "").strip()
                        if not c or c == it["draft"] or self._needs_retry(targets[it["idx"]]["text"], c, eff_src, target):
                            continue
                        orig_s = vi_syllables_spoken(it["draft"])
                        if vi_syllables_spoken(c) > max(orig_s + 4, math.ceil(orig_s * 1.35) + 2):
                            continue
                        if semantic_anchor_issues(it["draft"], c, {"target": target, "entities": entities}):
                            continue
                        translated[it["idx"]] = c
                        stats["polished"] += 1

            dub: dict[Any, str] = {}
            over = [
                (t, i)
                for i, t in enumerate(targets)
                if t.get("budgetSyl") and translated[i] and translated[i] != t.get("text") and vi_syllables_spoken(translated[i]) > t["budgetSyl"] * _RESIDUAL_CAP
            ]
            if over and budget["remaining"] > 0:
                if on_status:
                    on_status(f"Rút gọn lời đọc cho {len(over)} câu vượt khung thời lượng{tag}...")
                c_items = []
                for k, (seg, idx) in enumerate(over):
                    fs = vi_syllables_spoken(translated[idx])
                    bud = min(max(2, fs - 1), max(seg["budgetSyl"], math.ceil(fs * _CONDENSE_MAX_FRAC)))
                    bmin = min(bud, math.ceil(fs * _CONDENSE_MIN_FRAC))
                    c_items.append({"n": k + 1, "source": seg.get("text") or "", "full": translated[idx], "budget": bud, "budgetMin": bmin})
                cres = self.condense_chunk(c_items, {**base_opts, "budget": budget})
                for (seg, idx), cand in zip(over, cres):
                    c = (cand or "").strip()
                    full = translated[idx]
                    if not c or c == full:
                        continue
                    fs, cs = vi_syllables_spoken(full), vi_syllables_spoken(c)
                    if cs >= fs or cs < math.floor(fs * _CONDENSE_FLOOR_FRAC):
                        continue
                    if not semantic_anchor_issues(full, c, {"target": target, "entities": entities}):
                        dub[seg["id"]] = c

            still_over = [
                (t, i, dub.get(t["id"]) or translated[i])
                for i, t in enumerate(targets)
                if t.get("budgetSyl") and translated[i] and translated[i] != t.get("text") and vi_syllables_spoken(dub.get(t["id"]) or translated[i]) > t["budgetSyl"] * _RESIDUAL_CAP
            ]
            if still_over and budget["remaining"] > 0:
                if on_status:
                    on_status(f"Rút gọn sâu (tối đa 50%) cho {len(still_over)} câu vẫn vượt sức chứa khung hình{tag}...")
                d_items = []
                for k, (seg, idx, cur_read) in enumerate(still_over):
                    fs = vi_syllables_spoken(translated[idx])
                    rs = vi_syllables_spoken(cur_read)
                    floor = max(2, math.ceil(fs * _DEEP_FLOOR_FRAC))
                    bud = max(floor, min(rs - 1, max(seg["budgetSyl"], floor)))
                    d_items.append({"n": k + 1, "source": seg.get("text") or "", "full": translated[idx], "budget": bud, "budgetMin": min(floor, bud)})
                dres = self.condense_chunk(d_items, {**base_opts, "budget": budget, "deep": True})
                for (seg, idx, cur_read), cand in zip(still_over, dres):
                    c = (cand or "").strip()
                    full = translated[idx]
                    if not c or c == full or c == cur_read:
                        continue
                    fs, cs = vi_syllables_spoken(full), vi_syllables_spoken(c)
                    if cs >= vi_syllables_spoken(cur_read) or cs < math.floor(fs * _DEEP_FLOOR_FRAC):
                        continue
                    if not semantic_anchor_issues(full, c, {"target": target, "entities": entities}):
                        dub[seg["id"]] = c

            return {"translated": translated, "memory": cur_mem, "targets": targets, "bibleDelta": delta, "dubbing": dub}

        def run_chunk_cached(ch: list[dict[str, Any]], mem: str | None, tag: str, bible_ctx: str, req_bible: bool, entities: list[dict[str, Any]]) -> dict[str, Any]:
            ckey = cache_key_for(ch, req_bible) if (cache_get or cache_set) else None
            if ckey and cache_get:
                cached = cache_get(ckey)
                targets = [x for x in ch if not x.get("contextOnly")]
                if isinstance(cached, dict) and isinstance(cached.get("translated"), list) and len(cached["translated"]) == len(targets):
                    return {
                        "translated": cached["translated"],
                        "targets": targets,
                        "memory": cached.get("memory") or mem,
                        "bibleDelta": cached.get("bibleDelta"),
                        "dubbing": cached.get("dubbing") or {},
                    }
            res = run_chunk_core(ch, mem, tag, bible_ctx, req_bible, entities)
            all_ok = all(not self._needs_retry(t["text"], res["translated"][i], eff_src, target) for i, t in enumerate(res["targets"]))
            if ckey and cache_set and all_ok:
                cache_set(ckey, {"translated": res["translated"], "memory": res["memory"] or "", "bibleDelta": res.get("bibleDelta"), "dubbing": res.get("dubbing") or {}})
            return res

        def emit_chunk_result(res: dict[str, Any]) -> None:
            for t, val in zip(res["targets"], res["translated"]):
                pos = pos_by_id.get(t.get("id"))
                if pos is not None:
                    out_texts[pos] = val
            dubbing_all.update(res.get("dubbing") or {})
            if on_chunk_result:
                ids, texts_o, dubs, sts = [], [], [], []
                for t, val in zip(res["targets"], res["translated"]):
                    sid = t.get("id")
                    ids.append(sid)
                    texts_o.append(val)
                    dubs.append((res.get("dubbing") or {}).get(sid))
                    sts.append("suspect" if sid in suspect_ids else ("ok" if val and val != t.get("text") else "source_fallback"))
                on_chunk_result({"ids": ids, "texts": texts_o, "dubbing": dubs, "statuses": sts})

        if n_workers == 1 or len(chunks) <= 1:
            mem = initial_mem
            for ci, ch in enumerate(chunks, 1):
                if on_status:
                    on_status(f"Translating chunk {ci}/{len(chunks)} ({len(ch)} segments)...")
                bctx = bible_context_for_chunk(cur_bible, ch, speaker_list, chunk_scene_idx(ch))
                res = run_chunk_cached(ch, mem, "", bctx, bible_is_empty(cur_bible), cur_bible["entities"])
                if res.get("memory"):
                    mem = res["memory"]
                m = merge_bible_delta(cur_bible, res.get("bibleDelta"), chunk_scene_idx(ch), {"speakers": speaker_list})
                cur_bible = m["bible"]
                conflicts.extend(m["conflicts"])
                emit_chunk_result(res)
                if on_progress:
                    on_progress({"done": ci, "total": len(chunks)})
        else:
            done_c = 0
            if on_status:
                on_status(f"Translating seed chunk 1/{len(chunks)} ({len(chunks[0])} segments)...")
            seed_bctx = bible_context_for_chunk(cur_bible, chunks[0], speaker_list, chunk_scene_idx(chunks[0]))
            seed_res = run_chunk_cached(chunks[0], initial_mem, " in chunk 1", seed_bctx, bible_is_empty(cur_bible), cur_bible["entities"])
            emit_chunk_result(seed_res)
            done_c += 1
            if on_progress:
                on_progress({"done": done_c, "total": len(chunks)})
            seed_mem = seed_res.get("memory")
            m = merge_bible_delta(cur_bible, seed_res.get("bibleDelta"), chunk_scene_idx(chunks[0]), {"speakers": speaker_list})
            cur_bible = m["bible"]
            conflicts.extend(m["conflicts"])
            frozen_bible = normalize_bible(copy.deepcopy(cur_bible))
            deltas: list[tuple[int, dict[str, Any]]] = []

            def run_par(idx: int) -> None:
                nonlocal done_c
                ch = chunks[idx]
                if on_status:
                    on_status(f"Translating chunk {idx + 1}/{len(chunks)} ({len(ch)} segments) in parallel...")
                bctx = bible_context_for_chunk(frozen_bible, ch, speaker_list, chunk_scene_idx(ch))
                res = run_chunk_cached(ch, seed_mem, f" in chunk {idx + 1}", bctx, bible_is_empty(frozen_bible), frozen_bible["entities"])
                with state_lock:
                    if res.get("bibleDelta"):
                        deltas.append((chunk_scene_idx(ch), res["bibleDelta"]))
                    emit_chunk_result(res)
                    done_c += 1
                    if on_progress:
                        on_progress({"done": done_c, "total": len(chunks)})

            with ThreadPoolExecutor(max_workers=min(n_workers, len(chunks) - 1)) as pool:
                list(pool.map(run_par, range(1, len(chunks))))
            deltas.sort(key=lambda x: x[0])
            for sc_i, delta in deltas:
                m = merge_bible_delta(cur_bible, delta, sc_i, {"speakers": speaker_list})
                cur_bible = m["bible"]
                conflicts.extend(m["conflicts"])

        target_segs = [s for s in segments if not s.get("contextOnly")]
        ids = [s.get("id") for s in target_segs]
        statuses: dict[Any, str] = {}
        translations: list[str] = []
        for s in target_segs:
            sid = s.get("id")
            pos = pos_by_id.get(sid)
            val = out_texts[pos] if pos is not None else None
            statuses[sid] = "suspect" if sid in suspect_ids else ("source_fallback" if val is None else "ok")
            translations.append(val if val is not None else s.get("text") or "")

        budgets = {s["id"]: s["budgetSyl"] for s in working if not s.get("contextOnly") and s.get("budgetSyl")}
        listeners = {}
        for s in target_segs:
            info = listener_map.get(s.get("id"))
            if info:
                listeners[s["id"]] = {
                    "listenerId": info["listenerId"],
                    "confidence": info["confidence"],
                    "decisionId": info.get("decisionId"),
                    "evidence": info.get("evidence"),
                }

        if on_status:
            ok_n = sum(1 for i in ids if statuses[i] == "ok")
            fb_n = sum(1 for i in ids if statuses[i] == "source_fallback")
            su_n = sum(1 for i in ids if statuses[i] == "suspect")
            dub_n = len(dubbing_all)
            pct = round(dub_n / len(ids) * 100) if ids else 0
            pol_part = f" · {stats['polished']} câu được biên tập lại" if do_polish else ""
            on_status(
                f"Dịch xong: {ok_n} ok · {fb_n} giữ gốc · {su_n} nghi ngờ · "
                f"{dub_n} câu rút gọn lời đọc ({pct}%){pol_part} · "
                f"{stats['attempts']} lượt gọi · ~{stats['estTokens']} tokens."
            )

        return {
            "translations": translations,
            "ids": ids,
            "suspects": [i for i in ids if statuses[i] == "suspect"],
            "statuses": statuses,
            "dubbing": dubbing_all,
            "budgets": budgets,
            "listeners": listeners,
            "detectedSourceLang": detected["lang"],
            "bible": cur_bible,
            "bibleConflicts": conflicts,
        }
