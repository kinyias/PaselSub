"""Translation provider resolver (converted from module `Gt`).

Ezmax Translate provider and license bearer helpers are excluded per user request.
"""

from __future__ import annotations

from typing import Any

_DEEPSEEK_URL = "https://api.deepseek.com/v1/chat/completions"


def _lines_for_tokens(max_tokens: int) -> int:
    return max(20, (max_tokens - 1200) // 30)


_PROVIDERS: list[dict[str, Any]] = [
    {
        "id": "grok",
        "match": lambda m: m.startswith("grok"),
        "name": "Grok",
        "defaultUrl": "https://api.x.ai/v1/chat/completions",
        "apiKeySettingKey": "grokApiKey",
        "maxTokCap": lambda m: 16384 if "grok-4.20" in m else 8192,
        "chunkLines": 120,
        "inputTokenBudget": 24000,
    },
    {
        "id": "groq",
        "match": lambda m: ("gpt-oss" in m) or ("llama" in m) or ("qwen" in m),
        "name": "Groq",
        "defaultUrl": "https://api.groq.com/openai/v1/chat/completions",
        "apiKeySettingKey": "groqApiKey",
        "maxTokCap": lambda _m: 4096,
        "fixedTokens": 4096,
        "groqVi": True,
        "chunkLines": _lines_for_tokens(4096),
        "inputTokenBudget": 8000,
    },
    {
        "id": "openai",
        "match": lambda m: m.startswith("gpt"),
        "name": "OpenAI",
        "defaultUrl": "https://api.openai.com/v1/chat/completions",
        "apiKeySettingKey": "openaiApiKey",
        "maxTokCap": lambda _m: 4096,
        "fixedTokens": 4096,
        "chunkLines": _lines_for_tokens(4096),
        "inputTokenBudget": 24000,
    },
    {
        "id": "gemini",
        "match": lambda m: m.startswith("gemini"),
        "name": "Gemini",
        "defaultUrl": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        "apiKeySettingKey": "geminiApiKey",
        "maxTokCap": lambda _m: 32768,
        "isGeminiLike": True,
        "chunkLines": 300,
        "inputTokenBudget": 100000,
    },
    {
        "id": "deepseek",
        "match": lambda _m: True,
        "name": "DeepSeek",
        "defaultUrl": _DEEPSEEK_URL,
        "apiKeySettingKey": "deepseekApiKey",
        "isDeepSeek": True,
        "chunkLines": 120,
        "inputTokenBudget": 24000,
    },
]


def _pick_spec(model: str | None, is_custom: Any = False) -> dict[str, Any]:
    m = (model or "").lower()
    if is_custom:
        gem_like = "gemini" in m
        return {
            "id": "custom",
            "name": "Custom",
            "defaultUrl": None,
            "apiKeySettingKey": "customApiKey",
            "maxTokCap": lambda _m: 32768 if gem_like else 8192,
            "isGeminiLike": gem_like,
            "chunkLines": 60,
            "inputTokenBudget": 8000,
        }
    return next(p for p in _PROVIDERS if p["match"](m))


def chunk_lines_for(model: str | None, is_custom: Any = False) -> int:
    m = (model or "").lower()
    if is_custom:
        return 60
    spec = _pick_spec(model, False)
    if spec["id"] == "gemini":
        if "lite" in m:
            return 600
        if "flash" in m:
            return 400
        if "pro" in m:
            return 120
    return spec["chunkLines"]


def resolve_provider(
    model: str | None,
    custom_url: str | None = None,
    is_custom: Any = False,
) -> dict[str, Any]:
    spec = _pick_spec(model, is_custom)
    m = (model or "").lower()
    return {
        "id": spec["id"],
        "name": spec["name"],
        "url": custom_url or spec["defaultUrl"],
        "apiKeySettingKey": spec["apiKeySettingKey"],
        "maxTokCap": spec["maxTokCap"](m) if "maxTokCap" in spec else None,
        "fixedTokens": spec.get("fixedTokens"),
        "groqVi": bool(spec.get("groqVi")),
        "isDeepSeek": bool(spec.get("isDeepSeek")),
        "isGeminiLike": bool(spec.get("isGeminiLike")),
        "inputTokenBudget": spec.get("inputTokenBudget") or 16000,
        "chunkLines": chunk_lines_for(model, is_custom),
    }
