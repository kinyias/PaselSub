"""Translation, model listing, and condense action handlers.

Converted from `tm`, `nm`, and `ym` in `node_helper.js`.
Provider `ezmax` is excluded per user request.
"""

from __future__ import annotations

import json
import re
import time
from typing import Any, Callable

import requests

from ..helpers import emit_event, log_message
from ..translation.providers import resolve_provider
from ..translation.translator import DeepSeekTranslator

_CACHE_MAX_ENTRIES = 400


_PROVIDER_MODELS_URLS: dict[str, tuple[str, str]] = {
    "deepseek": ("https://api.deepseek.com/v1/models", "deepseekApiKey"),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai/models", "geminiApiKey"),
    "openai": ("https://api.openai.com/v1/models", "openaiApiKey"),
    "grok": ("https://api.x.ai/v1/models", "grokApiKey"),
    "groq": ("https://api.groq.com/openai/v1/models", "groqApiKey"),
}

_PROVIDER_DEFAULT_CHAT_URLS: dict[str, tuple[str, str, str]] = {
    "deepseek": ("DeepSeek", "https://api.deepseek.com/v1/chat/completions", "deepseekApiKey"),
    "gemini": ("Gemini", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "geminiApiKey"),
    "openai": ("OpenAI", "https://api.openai.com/v1/chat/completions", "openaiApiKey"),
    "grok": ("Grok", "https://api.x.ai/v1/chat/completions", "grokApiKey"),
    "groq": ("Groq", "https://api.groq.com/openai/v1/chat/completions", "groqApiKey"),
}


def _resolve_endpoint_and_key(
    data: dict[str, Any],
    settings: dict[str, Any],
) -> tuple[str, dict[str, Any], str, str, bool]:
    provider_name = str(data.get("provider") or settings.get("translateProvider") or "").strip().lower()
    is_custom = provider_name == "custom"
    model = str(data.get("model") or "").strip()
    if not model:
        if provider_name == "openai":
            model = str(settings.get("chatgptModel") or "")
        elif provider_name == "gemini":
            model = str(settings.get("geminiModel") or "")
        elif provider_name == "grok":
            model = str(settings.get("grokModel") or "")
        elif provider_name == "groq":
            model = str(settings.get("groqModel") or "")
        elif provider_name == "custom":
            model = str(settings.get("customModel") or "")
        else:
            model = str(settings.get("deepseekModel") or "")
    if not model:
        raise RuntimeError("Chưa chọn model dịch thuật. Hãy bấm Fetch để tải danh sách model.")

    provider = resolve_provider(model, None, is_custom)
    if not is_custom and provider_name in _PROVIDER_DEFAULT_CHAT_URLS:
        p_label, p_url, p_key_field = _PROVIDER_DEFAULT_CHAT_URLS[provider_name]
        provider["id"] = provider_name
        provider["name"] = p_label
        provider["url"] = p_url
        provider["apiKeySettingKey"] = p_key_field
        provider["isGeminiLike"] = provider_name == "gemini"
        provider["isDeepSeek"] = provider_name == "deepseek"
        provider["groqVi"] = provider_name == "groq"

    api_key = settings.get(provider["apiKeySettingKey"]) or ""
    url = provider["url"]

    if is_custom:
        url = str(settings.get("customApiEndpoint") or "").strip().rstrip("/")
        if url and not re.search(r"/chat/completions$", url):
            url += "/chat/completions"
        if not url:
            raise RuntimeError("No custom API endpoint configured in settings")
    elif provider["id"] == "deepseek":
        url = settings.get("deepseekBaseUrl") or provider["url"]

    if not api_key:
        raise RuntimeError(f"No {provider['name']} API key configured in settings")

    return model, provider, api_key, str(url or ""), is_custom


def _load_lru_cache(cache_file: str | None) -> dict[str, Any]:
    if not cache_file:
        return {}
    try:
        with open(cache_file, "r", encoding="utf-8") as f:
            raw = json.load(f)
        cache = raw if isinstance(raw, dict) else {}
    except Exception:
        return {}
    if len(cache) > _CACHE_MAX_ENTRIES:
        keys = sorted(
            cache.keys(),
            key=lambda k: (cache.get(k) or {}).get("ts", 0) if isinstance(cache.get(k), dict) else 0,
        )
        for k in keys[: len(cache) - _CACHE_MAX_ENTRIES]:
            cache.pop(k, None)
    return cache


def _save_lru_cache(cache_file: str | None, cache: dict[str, Any]) -> None:
    if not cache_file:
        return
    try:
        with open(cache_file, "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False)
    except OSError:
        pass


def translate_segments(
    data: dict[str, Any],
    settings: dict[str, Any] | None = None,
    log_fn: Callable[[str], None] | None = None,
    event_fn: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    settings = settings or {}
    send_log = log_fn or log_message
    send_event = event_fn or emit_event
    op_id = data.get("opId")

    model, _provider, api_key, url, is_custom = _resolve_endpoint_and_key(data, settings)

    cache_file = data.get("cacheFile") or None
    cache = _load_lru_cache(cache_file)

    def cache_get(key: str) -> Any:
        return cache.get(key)

    def cache_set(key: str, val: Any) -> None:
        entry = dict(val) if isinstance(val, dict) else {"value": val}
        entry["ts"] = int(time.time() * 1000)
        cache[key] = entry
        _save_lru_cache(cache_file, cache)

    polish_raw = data.get("polish")
    polish = (polish_raw is True) if polish_raw is not None else (settings.get("translatePolishPass") is True)

    translator = DeepSeekTranslator(api_key)
    result = translator.translate_segments(
        segments=data.get("segments") or [],
        target_lang=data.get("targetLang") or settings.get("translateTargetLang") or "vi",
        source=data.get("source") or data.get("sourceLang") or settings.get("translateSourceLang") or None,
        preset=data.get("preset") or settings.get("translatePromptPreset") or "default",
        model=model,
        url=url,
        is_custom_provider=is_custom,
        prompt_overrides=settings.get("translatePrompts") or {},
        parallel_jobs=data.get("parallelJobs") or settings.get("translateParallelJobs") or 1,
        on_status=lambda msg: send_log(f"[Translate] {msg}"),
        on_progress=(
            (lambda info: send_event({"type": "progress", "op": "translate", "opId": op_id, **info}))
            if op_id
            else None
        ),
        on_chunk_result=(
            (lambda info: send_event({"type": "chunk-result", "op": "translate", "opId": op_id, **info}))
            if op_id
            else None
        ),
        glossary=data.get("glossary") or [],
        bible=data.get("bible") or None,
        speakers=data.get("speakers") or [],
        polish=polish,
        cache_get=cache_get if cache_file else None,
        cache_set=cache_set if cache_file else None,
    )
    _save_lru_cache(cache_file, cache)
    return result


def fetch_translate_models(
    data: dict[str, Any] | None = None,
    settings: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    data = data or {}
    settings = settings or {}
    provider_name = str(data.get("provider") or "").strip().lower()

    if provider_name and provider_name in _PROVIDER_MODELS_URLS:
        default_url, key_field = _PROVIDER_MODELS_URLS[provider_name]
        if provider_name == "deepseek" and settings.get("deepseekBaseUrl"):
            base = str(settings.get("deepseekBaseUrl")).strip().rstrip("/")
            base = re.sub(r"/chat/completions$", "", base)
            endpoint = str(data.get("endpoint") or base).strip().rstrip("/")
        else:
            endpoint = str(data.get("endpoint") or default_url).strip().rstrip("/")
        api_key = str(data.get("apiKey") or settings.get(key_field) or "").strip()
        if not api_key:
            raise RuntimeError(f"Chưa có API Key cho provider '{provider_name}'. Vui lòng nhập API Key trước khi Fetch Models.")
    else:
        endpoint = str(data.get("endpoint") or settings.get("customApiEndpoint") or "").strip().rstrip("/")
        api_key = str(data.get("apiKey") or settings.get("customApiKey") or "").strip()
        if not endpoint:
            raise RuntimeError("Chưa cấu hình Custom API Endpoint.")

    endpoint = re.sub(r"/chat/completions$", "", endpoint)
    if not re.search(r"/models$", endpoint):
        endpoint += "/models"

    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    resp = requests.get(endpoint, headers=headers, timeout=15)
    resp.raise_for_status()
    body = resp.json()
    if isinstance(body, dict) and isinstance(body.get("data"), list):
        raw_items = body["data"]
    elif isinstance(body, dict) and isinstance(body.get("models"), list):
        raw_items = body["models"]
    elif isinstance(body, list):
        raw_items = body
    else:
        raw_items = []

    seen: set[str] = set()
    ids: list[str] = []
    for item in raw_items:
        if isinstance(item, str):
            mid = item
        elif isinstance(item, dict):
            mid = item.get("id") or item.get("name")
        else:
            mid = None
        if not mid:
            continue
        clean = str(mid).strip()
        if provider_name == "gemini" and clean.startswith("models/"):
            clean = clean[len("models/"):]
        if clean and clean not in seen:
            seen.add(clean)
            ids.append(clean)
    ids.sort()
    return [{"value": mid, "label": mid} for mid in ids]


def condense_lines(
    data: dict[str, Any] | None = None,
    settings: dict[str, Any] | None = None,
    log_fn: Callable[[str], None] | None = None,
    event_fn: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    data = data or {}
    settings = settings or {}
    send_log = log_fn or log_message
    send_event = event_fn or emit_event
    op_id = data.get("opId")

    model, _provider, api_key, url, is_custom = _resolve_endpoint_and_key(data, settings)
    translator = DeepSeekTranslator(api_key)

    def emit_progress(stage: str, extra: dict[str, Any] | None = None) -> None:
        if op_id:
            payload: dict[str, Any] = {
                "type": "progress",
                "op": "condense",
                "opId": op_id,
                "stage": stage,
            }
            if extra:
                payload.update(extra)
            send_event(payload)

    return translator.condense_with_budgets(
        data.get("items") or [],
        {
            "targetLang": data.get("targetLang") or settings.get("translateTargetLang") or "vi",
            "model": model,
            "url": url,
            "isCustomProvider": is_custom,
            "entities": data.get("entities") or [],
            "parallelJobs": data.get("parallelJobs") or settings.get("translateParallelJobs") or 1,
            "onStatus": lambda msg: send_log(f"[Condense] {msg}"),
            "onProgress": lambda info: emit_progress("condense", info),
        },
    )
