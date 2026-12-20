"""Optional desktop launcher for PaselSub (FastAPI + PyWebView)."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import threading
import time
import webbrowser

# Suppress console window flashes for ffmpeg/ffprobe/etc. in --windowed builds
if sys.platform == "win32":
    _orig_popen_init = subprocess.Popen.__init__
    _CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

    def _no_window_popen_init(self, *args, **kwargs):
        flags = kwargs.get("creationflags", 0) or 0
        if flags == 0:
            kwargs["creationflags"] = _CREATE_NO_WINDOW
        return _orig_popen_init(self, *args, **kwargs)

    subprocess.Popen.__init__ = _no_window_popen_init  # type: ignore[method-assign]

ROOT_DIR = (
    getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    if getattr(sys, "frozen", False)
    else os.path.dirname(os.path.abspath(__file__))
)
_APP_DIR = os.path.dirname(sys.executable) if getattr(sys, "frozen", False) else ROOT_DIR
for _tools_sub in (os.path.join(_APP_DIR, "tools", "ffmpeg"), os.path.join(_APP_DIR, "tools")):
    if os.path.isdir(_tools_sub) and _tools_sub not in os.environ.get("PATH", ""):
        os.environ["PATH"] = _tools_sub + os.pathsep + os.environ.get("PATH", "")
BACKEND_DIR = os.path.join(ROOT_DIR, "backend")
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)


def _find_free_port(preferred: int = 8000) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_for_server(host: str, port: int, timeout: float = 15.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.2):
                return True
        except OSError:
            time.sleep(0.1)
    return False


def _start_server(host: str, port: int) -> None:
    try:
        import uvicorn
        from main import app

        uvicorn.run(app, host=host, port=port, log_level="warning", log_config=None)
    except Exception:
        import traceback

        log_dir = os.path.dirname(sys.executable) if getattr(sys, "frozen", False) else ROOT_DIR
        log_path = os.path.join(log_dir, "paselsub_startup.log")
        with open(log_path, "w", encoding="utf-8") as f:
            traceback.print_exc(file=f)


def main() -> None:
    host = "127.0.0.1"
    port = _find_free_port(8000)
    url = f"http://{host}:{port}"

    t = threading.Thread(target=_start_server, args=(host, port), daemon=True)
    t.start()
    _wait_for_server(host, port)

    try:
        import webview

        webview.create_window(
            "PaselSub — Studio Phụ Đề & Lồng Tiếng",
            url=url,
            width=1440,
            height=900,
            min_size=(1100, 700),
            background_color="#000000",
        )
        icon_path = os.path.join(ROOT_DIR, "frontend", "public", "favicon.ico")
        if not os.path.isfile(icon_path):
            icon_path = None

        webview.start(icon=icon_path)
    except ImportError:
        print(f"pywebview chưa cài đặt — mở trình duyệt tại: {url}")
        webbrowser.open(url)
        try:
            while t.is_alive():
                time.sleep(1)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
