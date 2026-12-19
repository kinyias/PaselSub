"""Microsoft Edge TTS client (converted from module `po`)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys


def _rate_arg(speed: float | None) -> str:
    pct = int(((speed or 1) - 1) * 100)
    return f"{'+' if pct >= 0 else ''}{pct}%"


def edge_command(args: list[str]) -> tuple[str, list[str]]:
    py_bin = (os.environ.get("PASELSUB_PYTHON_BIN") or "").strip()
    if py_bin:
        return py_bin, ["-B", "-m", "edge_tts", *args]
    exe = shutil.which("edge-tts")
    if exe:
        return exe, args
    return sys.executable, ["-B", "-m", "edge_tts", *args]


class EdgeTTS:
    def synthesize(self, text: str, voice_id: str, speed: float, out_path: str) -> None:
        rate = _rate_arg(speed)
        cmd, args = edge_command(
            [
                f"--voice={voice_id}",
                f"--text={text}",
                f"--rate={rate}",
                f"--write-media={out_path}",
            ]
        )
        kwargs: dict = {"timeout": 120, "capture_output": True, "text": True}
        if hasattr(subprocess, "CREATE_NO_WINDOW"):
            kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
        proc = subprocess.run([cmd, *args], **kwargs)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr or f"edge-tts failed with exit code {proc.returncode}")
