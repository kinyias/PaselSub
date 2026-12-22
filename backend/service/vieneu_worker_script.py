"""Standalone VieNeu-TTS worker process (JSON-lines over stdin/stdout).

Executed inside the isolated VieNeu/PyTorch virtual environment so the main
PaselSub process (including PyInstaller builds) never needs torch or vieneu.
"""

from __future__ import annotations

import json
import os
import sys
import traceback
from typing import Any, Dict, List, Optional

SAMPLE_RATE = 48000

_engine = None
_engine_cfg: Dict[str, Any] = {}


def _reply(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _get_engine(cfg: Dict[str, Any]):
    global _engine, _engine_cfg
    max_batch_size = int(cfg.get("max_batch_size", 8) or 8)
    threads = int(cfg.get("threads", 0) or 0)
    gpu_slot = str(cfg.get("gpu_slot", "on")).lower()
    desired = {"max_batch_size": max_batch_size, "threads": threads, "gpu_slot": gpu_slot}

    if _engine is not None and _engine_cfg == desired:
        return _engine

    from vieneu import Vieneu

    kwargs: Dict[str, Any] = {"max_batch_size": max_batch_size}
    if threads > 0:
        kwargs["threads"] = threads
    if gpu_slot == "off":
        kwargs["backend"] = "onnx"

    _engine = Vieneu(**kwargs)
    _engine_cfg = desired
    return _engine


def _handle_command(msg: Dict[str, Any]) -> Dict[str, Any]:
    cmd = msg.get("cmd")

    if cmd == "ping":
        return {"ok": True}

    if cmd == "probe":
        info: Dict[str, Any] = {"ok": True, "torchVersion": None, "vieneuVersion": None, "cudaAvailable": False}
        try:
            import torch

            info["torchVersion"] = getattr(torch, "__version__", None)
            info["cudaAvailable"] = bool(torch.cuda.is_available())
        except Exception:
            pass
        try:
            import vieneu

            info["vieneuVersion"] = getattr(vieneu, "__version__", "installed")
        except Exception:
            pass
        return info

    if cmd == "voices":
        engine = _get_engine(msg.get("cfg") or {})
        voices = engine.list_preset_voices()
        return {"ok": True, "voices": [[str(a), str(b)] for a, b in voices]}

    if cmd == "infer_batch":
        engine = _get_engine(msg.get("cfg") or {})
        texts: List[str] = [str(t or "").strip() or "." for t in (msg.get("texts") or [])]
        voice: str = str(msg.get("voice") or "Ngọc Huyền")
        dest_paths: List[str] = list(msg.get("dest_paths") or [])
        batch_size = int(msg.get("batch_size", 8) or 8)
        temperature = float(msg.get("temperature", 0.5) if msg.get("temperature") is not None else 0.5)

        batch_error: Optional[str] = None
        try:
            audios = engine.infer_batch(texts, voice=voice, batch_size=batch_size, temperature=temperature)
        except Exception as exc:
            batch_error = str(exc)
            audios = []
            for t in texts:
                try:
                    audios.append(engine.infer(t, voice=voice, temperature=temperature))
                except Exception as ind_exc:
                    batch_error = str(ind_exc)
                    audios.append(None)

        results: List[Dict[str, Any]] = []
        for idx, dest_path in enumerate(dest_paths):
            norm_path = os.path.normpath(dest_path)
            os.makedirs(os.path.dirname(os.path.abspath(norm_path)), exist_ok=True)
            audio_arr = audios[idx] if idx < len(audios) else None
            if audio_arr is None or len(audio_arr) == 0:
                results.append({"ok": False, "path": norm_path, "duration": 0.0, "error": batch_error or "Generation failed"})
                continue
            try:
                engine.save(audio_arr, norm_path)
                results.append({"ok": True, "path": norm_path, "duration": float(len(audio_arr) / SAMPLE_RATE)})
            except Exception as save_err:
                results.append({"ok": False, "path": norm_path, "duration": 0.0, "error": str(save_err)})

        return {"ok": True, "results": results}

    if cmd == "shutdown":
        return {"ok": True, "shutdown": True}

    return {"ok": False, "error": f"Unknown command: {cmd}"}


def main() -> None:
    if sys.platform == "win32":
        try:
            sys.stdin.reconfigure(encoding="utf-8")
            sys.stdout.reconfigure(encoding="utf-8")
        except Exception:
            pass

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            msg = json.loads(raw)
        except Exception as exc:
            _reply({"ok": False, "error": f"Invalid JSON: {exc}"})
            continue
        try:
            resp = _handle_command(msg)
        except Exception as exc:
            resp = {"ok": False, "error": str(exc), "traceback": traceback.format_exc(limit=5)}
        _reply(resp)
        if resp.get("shutdown"):
            break


if __name__ == "__main__":
    main()
