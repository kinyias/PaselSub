"""Manage the isolated VieNeu-TTS + PyTorch virtual environment and worker process."""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
from typing import Any, Dict, List, Optional

logger = logging.getLogger("vieneu_worker_manager")

_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
_MAX_LOG_LINES = 80

_state_lock = threading.Lock()
_worker_lock = threading.Lock()
_worker_proc: Optional[subprocess.Popen] = None

_state: Dict[str, Any] = {
    "status": "unknown",       # not_installed | installing | uninstalling | ready | error
    "installing": False,
    "uninstalling": False,
    "mode": None,              # cuda | cpu | system | None
    "error": None,
    "progressLog": [],
    "lastChecked": 0.0,
    "torchVersion": None,
    "vieneuVersion": None,
    "cudaAvailable": False,
}

_meta_cache: Dict[str, Any] = {}


def get_envs_root() -> str:
    if sys.platform == "win32":
        base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
        return os.path.join(base, "PaselSub", "envs")
    return os.path.join(os.path.expanduser("~/.local/share"), "PaselSub", "envs")


def get_venv_dir() -> str:
    return os.path.join(get_envs_root(), "vieneu")


def get_venv_python() -> str:
    venv = get_venv_dir()
    if sys.platform == "win32":
        return os.path.join(venv, "Scripts", "python.exe")
    return os.path.join(venv, "bin", "python")


def get_worker_script_path() -> str:
    if getattr(sys, "frozen", False):
        meipass = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
        candidate = os.path.join(meipass, "service", "vieneu_worker_script.py")
        if os.path.isfile(candidate):
            return candidate
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "vieneu_worker_script.py")


def detect_nvidia_gpu() -> Dict[str, Any]:
    if "gpu" in _meta_cache and time.time() - _meta_cache.get("gpu_ts", 0) < 60:
        return _meta_cache["gpu"]
    info = {"gpuPresent": False, "gpuName": None}
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            proc = subprocess.run(
                [smi, "--query-gpu=name", "--format=csv,noheader"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=5,
                creationflags=_CREATE_NO_WINDOW,
            )
            if proc.returncode == 0:
                lines = [ln.strip() for ln in (proc.stdout or "").splitlines() if ln.strip()]
                if lines:
                    info = {"gpuPresent": True, "gpuName": lines[0]}
        except Exception:
            pass
    _meta_cache["gpu"] = info
    _meta_cache["gpu_ts"] = time.time()
    return info


def _find_bundled_uv() -> Optional[str]:
    candidates: List[str] = []
    if getattr(sys, "frozen", False):
        exe_dir = os.path.dirname(sys.executable)
        candidates.append(os.path.join(exe_dir, "tools", "uv.exe"))
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            candidates.append(os.path.join(meipass, "tools", "uv.exe"))
    # Dev mode: PaselSub/tools/uv.exe
    service_dir = os.path.dirname(os.path.abspath(__file__))
    paselsub_dir = os.path.dirname(os.path.dirname(service_dir))
    candidates.append(os.path.join(paselsub_dir, "tools", "uv.exe"))

    for path in candidates:
        if os.path.isfile(path):
            return path
    return None


def _find_installer_tool() -> Dict[str, Optional[str]]:
    bundled_uv = _find_bundled_uv()
    if bundled_uv:
        return {"tool": "uv", "path": bundled_uv}

    uv = shutil.which("uv")
    if uv:
        return {"tool": "uv", "path": uv}

    if not getattr(sys, "frozen", False):
        return {"tool": "python", "path": sys.executable}

    for candidate in ("python", "python3", "py"):
        found = shutil.which(candidate)
        if not found:
            continue
        try:
            args = [found, "-3", "--version"] if candidate == "py" else [found, "--version"]
            proc = subprocess.run(
                args,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                timeout=4,
                creationflags=_CREATE_NO_WINDOW,
            )
            if proc.returncode == 0 and "Python 3." in ((proc.stdout or "") + (proc.stderr or "")):
                return {"tool": candidate, "path": found}
        except Exception:
            continue

    return {"tool": None, "path": None}


def _append_log(line: str) -> None:
    clean = line.strip()
    if not clean:
        return
    with _state_lock:
        logs: List[str] = list(_state.get("progressLog") or [])
        logs.append(clean)
        if len(logs) > _MAX_LOG_LINES:
            logs = logs[-_MAX_LOG_LINES:]
        _state["progressLog"] = logs


def _dir_size_bytes(path: str) -> int:
    if not os.path.isdir(path):
        return 0
    total = 0
    for root, _dirs, files in os.walk(path):
        for fn in files:
            try:
                total += os.path.getsize(os.path.join(root, fn))
            except OSError:
                pass
    return total


def _is_system_vieneu_available() -> bool:
    if getattr(sys, "frozen", False):
        return False
    try:
        import importlib.util

        return importlib.util.find_spec("vieneu") is not None
    except Exception:
        return False


def _meta_file() -> str:
    return os.path.join(get_venv_dir(), "paselsub_meta.json")


def _read_meta() -> Dict[str, Any]:
    path = _meta_file()
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except Exception:
            pass
    return {}


def _write_meta(data: Dict[str, Any]) -> None:
    path = _meta_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception as exc:
        logger.warning("[VieNeuManager] Failed writing meta: %s", exc)


def is_venv_installed() -> bool:
    py = get_venv_python()
    return os.path.isfile(py) and os.path.isfile(_meta_file())


def stop_worker() -> None:
    global _worker_proc
    with _worker_lock:
        proc = _worker_proc
        _worker_proc = None
        if proc is None:
            return
        try:
            if proc.poll() is None and proc.stdin:
                proc.stdin.write(json.dumps({"cmd": "shutdown"}) + "\n")
                proc.stdin.flush()
                proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def _ensure_worker_locked() -> subprocess.Popen:
    global _worker_proc
    if _worker_proc is not None and _worker_proc.poll() is None:
        return _worker_proc

    py = get_venv_python()
    if not os.path.isfile(py):
        raise RuntimeError(
            "Chưa cài đặt VieNeu-TTS & PyTorch. Vui lòng mở Cài đặt → Hiệu năng máy để bấm cài đặt."
        )
    script = get_worker_script_path()
    if not os.path.isfile(script):
        raise RuntimeError(f"Không tìm thấy worker script: {script}")

    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    _worker_proc = subprocess.Popen(
        [py, script],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        bufsize=1,
        env=env,
        creationflags=_CREATE_NO_WINDOW,
    )
    return _worker_proc


def send_worker_command(payload: Dict[str, Any], timeout: float = 300.0) -> Dict[str, Any]:
    with _worker_lock:
        proc = _ensure_worker_locked()
        if proc.stdin is None or proc.stdout is None:
            raise RuntimeError("Worker stdio pipe is unavailable.")
        try:
            proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
            proc.stdin.flush()
        except Exception as exc:
            stop_worker_err = f"Failed writing to VieNeu worker: {exc}"
            proc.kill()
            raise RuntimeError(stop_worker_err) from exc

        line = proc.stdout.readline()
        if not line:
            stderr_tail = ""
            try:
                if proc.stderr:
                    stderr_tail = (proc.stderr.read() or "").strip()[-500:]
            except Exception:
                pass
            proc.kill()
            raise RuntimeError(f"VieNeu worker exited unexpectedly. {stderr_tail}".strip())

        resp = json.loads(line)
        if not isinstance(resp, dict):
            raise RuntimeError("Invalid response from VieNeu worker.")
        return resp


def _run_streamed(cmd: List[str], env: Optional[Dict[str, str]] = None) -> int:
    _append_log("$ " + " ".join(cmd))
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        creationflags=_CREATE_NO_WINDOW,
    )
    assert proc.stdout is not None
    for line in proc.stdout:
        _append_log(line)
    proc.wait()
    return int(proc.returncode or 0)


def _install_thread(mode: str) -> None:
    try:
        installer = _find_installer_tool()
        tool = installer["tool"]
        tool_path = installer["path"]
        if not tool or not tool_path:
            raise RuntimeError(
                "Không tìm thấy `uv` hoặc `python` (3.10–3.12) trên máy để tạo môi trường riêng. "
                "Vui lòng cài uv hoặc Python 3.12 rồi thử lại."
            )

        stop_worker()
        venv_dir = get_venv_dir()
        os.makedirs(get_envs_root(), exist_ok=True)
        py_bin = get_venv_python()

        if tool == "uv":
            if not os.path.isfile(py_bin):
                _append_log("Đang tạo môi trường ảo bằng uv...")
                rc = _run_streamed([tool_path, "venv", "--python", "3.12", venv_dir])
                if rc != 0:
                    raise RuntimeError(f"uv venv thất bại (code {rc}).")
            pip_base = [tool_path, "pip", "install", "--python", py_bin]
        else:
            if not os.path.isfile(py_bin):
                _append_log("Đang tạo môi trường ảo bằng python -m venv...")
                venv_cmd = [tool_path, "-3", "-m", "venv", venv_dir] if tool == "py" else [tool_path, "-m", "venv", venv_dir]
                rc = _run_streamed(venv_cmd)
                if rc != 0:
                    raise RuntimeError(f"python -m venv thất bại (code {rc}).")
            pip_base = [py_bin, "-m", "pip", "install", "--upgrade"]

        if mode == "cuda":
            _append_log("Đang cài đặt PyTorch (CUDA 12.4)...")
            torch_cmd = pip_base + [
                "torch",
                "torchaudio",
                "--index-url",
                "https://download.pytorch.org/whl/cu124",
            ]
        else:
            _append_log("Đang cài đặt PyTorch (CPU)...")
            torch_cmd = pip_base + [
                "torch",
                "torchaudio",
                "--index-url",
                "https://download.pytorch.org/whl/cpu",
            ]

        rc = _run_streamed(torch_cmd)
        if rc != 0:
            raise RuntimeError(f"Cài đặt PyTorch ({mode}) thất bại (code {rc}).")

        _append_log("Đang cài đặt VieNeu-TTS...")
        rc = _run_streamed(pip_base + ["vieneu"])
        if rc != 0:
            raise RuntimeError(f"Cài đặt vieneu thất bại (code {rc}).")

        _append_log("Đang kiểm tra môi trường VieNeu-TTS...")
        probe = send_worker_command({"cmd": "probe"})
        meta = {
            "mode": mode,
            "installedAt": time.time(),
            "torchVersion": probe.get("torchVersion"),
            "vieneuVersion": probe.get("vieneuVersion"),
            "cudaAvailable": bool(probe.get("cudaAvailable")),
        }
        _write_meta(meta)
        stop_worker()

        with _state_lock:
            _state.update({
                "status": "ready",
                "installing": False,
                "uninstalling": False,
                "mode": mode,
                "error": None,
                "torchVersion": meta["torchVersion"],
                "vieneuVersion": meta["vieneuVersion"],
                "cudaAvailable": meta["cudaAvailable"],
                "lastChecked": time.time(),
            })
        _append_log("Hoàn tất cài đặt VieNeu-TTS & PyTorch.")
    except Exception as exc:
        logger.error("[VieNeuManager] Install failed: %s", exc, exc_info=True)
        _append_log(f"LỖI: {exc}")
        with _state_lock:
            _state.update({
                "status": "error",
                "installing": False,
                "uninstalling": False,
                "error": str(exc),
                "lastChecked": time.time(),
            })


def start_install(mode: str = "auto") -> Dict[str, Any]:
    with _state_lock:
        if _state.get("installing") or _state.get("uninstalling"):
            return get_status()
        gpu = detect_nvidia_gpu()
        resolved_mode = mode if mode in ("cuda", "cpu") else ("cuda" if gpu["gpuPresent"] else "cpu")
        _state.update({
            "status": "installing",
            "installing": True,
            "uninstalling": False,
            "mode": resolved_mode,
            "error": None,
            "progressLog": [f"Bắt đầu cài đặt VieNeu-TTS & PyTorch ({resolved_mode.upper()})..."],
        })

    t = threading.Thread(target=_install_thread, args=(resolved_mode,), daemon=True)
    t.start()
    return get_status()


def _uninstall_thread() -> None:
    try:
        stop_worker()
        venv_dir = get_venv_dir()
        if os.path.isdir(venv_dir):
            _append_log(f"Đang xóa môi trường: {venv_dir}")
            shutil.rmtree(venv_dir, ignore_errors=False)
        with _state_lock:
            _state.update({
                "status": "not_installed",
                "installing": False,
                "uninstalling": False,
                "mode": None,
                "error": None,
                "torchVersion": None,
                "vieneuVersion": None,
                "cudaAvailable": False,
                "lastChecked": time.time(),
            })
        _append_log("Đã gỡ cài đặt VieNeu-TTS & PyTorch.")
    except Exception as exc:
        _append_log(f"LỖI gỡ cài đặt: {exc}")
        with _state_lock:
            _state.update({
                "status": "error",
                "installing": False,
                "uninstalling": False,
                "error": str(exc),
            })


def start_uninstall() -> Dict[str, Any]:
    with _state_lock:
        if _state.get("installing") or _state.get("uninstalling"):
            return get_status()
        _state.update({
            "status": "uninstalling",
            "installing": False,
            "uninstalling": True,
            "error": None,
            "progressLog": ["Đang gỡ cài đặt VieNeu-TTS & PyTorch..."],
        })
    t = threading.Thread(target=_uninstall_thread, daemon=True)
    t.start()
    return get_status()


def get_status() -> Dict[str, Any]:
    gpu = detect_nvidia_gpu()
    installer = _find_installer_tool()
    venv_dir = get_venv_dir()
    venv_py = get_venv_python()
    venv_ok = is_venv_installed()
    system_ok = _is_system_vieneu_available()

    with _state_lock:
        installing = bool(_state.get("installing"))
        uninstalling = bool(_state.get("uninstalling"))
        logs = list(_state.get("progressLog") or [])
        err = _state.get("error")
        status = _state.get("status")
        mode = _state.get("mode")
        torch_ver = _state.get("torchVersion")
        vieneu_ver = _state.get("vieneuVersion")
        cuda_avail = bool(_state.get("cudaAvailable"))

    if not installing and not uninstalling:
        if venv_ok:
            meta = _read_meta()
            status = "ready"
            mode = meta.get("mode") or mode or "cpu"
            torch_ver = meta.get("torchVersion") or torch_ver
            vieneu_ver = meta.get("vieneuVersion") or vieneu_ver
            cuda_avail = bool(meta.get("cudaAvailable"))
        elif system_ok:
            status = "ready"
            mode = "system"
        elif status != "error":
            status = "not_installed"
            mode = None

    return {
        "installed": bool(venv_ok or system_ok),
        "venvInstalled": venv_ok,
        "systemInstalled": system_ok,
        "installing": installing,
        "uninstalling": uninstalling,
        "status": status,
        "mode": mode,
        "venvPath": venv_dir,
        "pythonPath": venv_py,
        "sizeBytes": _dir_size_bytes(venv_dir) if venv_ok else 0,
        "torchVersion": torch_ver,
        "vieneuVersion": vieneu_ver,
        "cudaAvailable": cuda_avail,
        "gpuPresent": gpu["gpuPresent"],
        "gpuName": gpu["gpuName"],
        "installerTool": installer["tool"],
        "error": err,
        "progressLog": logs,
    }
