"""Desktop launcher for PaselSub (instant splash window + async FastAPI startup)."""

from __future__ import annotations

import base64
import json
import os
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
import webbrowser
from typing import Any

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
RESOURCE_DIR = getattr(sys, "_MEIPASS", ROOT_DIR)
_APP_DIR = os.path.dirname(sys.executable) if getattr(sys, "frozen", False) else ROOT_DIR
for _tools_sub in (os.path.join(_APP_DIR, "tools", "ffmpeg"), os.path.join(_APP_DIR, "tools")):
    if os.path.isdir(_tools_sub) and _tools_sub not in os.environ.get("PATH", ""):
        os.environ["PATH"] = _tools_sub + os.pathsep + os.environ.get("PATH", "")

BACKEND_DIR = os.path.join(RESOURCE_DIR, "backend")
if not os.path.isdir(BACKEND_DIR):
    BACKEND_DIR = os.path.join(ROOT_DIR, "backend")
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)


def _resource_path(*parts: str) -> str:
    candidate = os.path.join(RESOURCE_DIR, *parts)
    if os.path.exists(candidate):
        return candidate
    return os.path.join(ROOT_DIR, *parts)


def _write_startup_log(detail: str) -> None:
    try:
        log_path = os.path.join(_APP_DIR, "paselsub_startup.log")
        with open(log_path, "w", encoding="utf-8") as f:
            f.write(detail)
    except Exception:
        pass


def _find_free_port(preferred: int = 8000) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        if s.connect_ex(("127.0.0.1", preferred)) != 0:
            return preferred
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _load_splash_html() -> str:
    splash_path = _resource_path("splash.html")
    if not os.path.isfile(splash_path):
        return (
            "<!doctype html><html lang='vi'><head><meta charset='utf-8'/>"
            "<style>html,body{margin:0;height:100%;background:#070707;color:#e9e9e7;"
            "font-family:system-ui,sans-serif;display:flex;align-items:center;"
            "justify-content:center;}</style></head>"
            "<body><div>PASELSUB — Đang khởi động...</div></body></html>"
        )

    with open(splash_path, "r", encoding="utf-8") as f:
        html = f.read()

    logo_path = _resource_path("frontend", "public", "logo-192.png")
    if os.path.isfile(logo_path):
        try:
            with open(logo_path, "rb") as img_f:
                b64 = base64.b64encode(img_f.read()).decode("ascii")
            html = html.replace(
                'src="./frontend/public/logo-192.png"',
                f'src="data:image/png;base64,{b64}"',
            )
        except Exception:
            pass
    return html


def _check_health(url: str, timeout: float = 0.8) -> bool:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"{url}/health", timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


class _BackendController:
    """Manages async backend import, uvicorn server startup, health check, and shutdown."""

    def __init__(self, host: str, port: int) -> None:
        self._host = host
        self._port = port
        self._url = f"http://{host}:{port}"
        self._lock = threading.Lock()
        self._starting = False
        self._closed = False
        self._window: Any = None
        self._splash_ready = threading.Event()
        self._server: Any = None
        self._server_thread: threading.Thread | None = None
        self._server_error: str | None = None

    def attach_window(self, window: Any) -> None:
        self._window = window

    def mark_splash_ready(self) -> None:
        self._splash_ready.set()

    def mark_closed(self) -> None:
        self._closed = True
        server = self._server
        if server is not None:
            try:
                server.should_exit = True
            except Exception:
                pass

    def _eval_splash(self, call_js: str) -> None:
        if self._closed or self._window is None:
            return
        try:
            self._window.evaluate_js(
                f"if (window.__PASELSUB_SPLASH__) {{ {call_js}; }}"
            )
        except Exception:
            pass

    def _set_progress(self, pct: float, label: str, hint: str | None = None) -> None:
        if hint is None:
            self._eval_splash(
                f"window.__PASELSUB_SPLASH__.setProgress({int(round(pct))}, {json.dumps(label)})"
            )
        else:
            self._eval_splash(
                f"window.__PASELSUB_SPLASH__.setProgress({int(round(pct))}, {json.dumps(label)}, {json.dumps(hint)})"
            )

    def _set_error(self, title: str, detail: str = "") -> None:
        self._eval_splash(
            f"window.__PASELSUB_SPLASH__.setError({json.dumps(title)}, {json.dumps(detail)})"
        )

    def _start_progress_ticker(
        self,
        start_pct: float,
        cap_pct: float,
        label: str,
        stop_event: threading.Event,
    ) -> threading.Thread:
        def _tick() -> None:
            pct = float(start_pct)
            while not stop_event.wait(0.35):
                if self._closed:
                    return
                remaining = cap_pct - pct
                if remaining <= 0.6:
                    return
                pct += max(0.5, remaining * 0.16)
                self._set_progress(pct, label)

        t = threading.Thread(target=_tick, daemon=True)
        t.start()
        return t

    def _launch_uvicorn(self, uvicorn_mod: Any, fastapi_app: Any) -> None:
        self._server_error = None
        config = uvicorn_mod.Config(
            fastapi_app,
            host=self._host,
            port=self._port,
            log_level="warning",
            log_config=None,
        )
        server = uvicorn_mod.Server(config)
        self._server = server

        def _serve() -> None:
            try:
                server.run()
            except Exception:
                err = traceback.format_exc()
                self._server_error = err
                _write_startup_log(err)

        t = threading.Thread(target=_serve, daemon=True)
        self._server_thread = t
        t.start()

    def start_async(self) -> None:
        with self._lock:
            if self._starting or self._closed:
                return
            self._starting = True

        threading.Thread(target=self._bootstrap, daemon=True).start()

    def _bootstrap(self) -> None:
        try:
            # Wait briefly for the splash DOM to finish initial paint.
            self._splash_ready.wait(timeout=1.2)
            if self._closed:
                return

            # If a previous server thread is still running cleanly, just check health.
            if self._server_thread is not None and self._server_thread.is_alive():
                if _check_health(self._url):
                    self._finish_navigation()
                    return

            self._set_progress(10, "Đang chuẩn bị môi trường làm việc...", "")

            # Phase 1: Import uvicorn
            stop_u = threading.Event()
            self._set_progress(18, "Đang nạp runtime máy chủ (Uvicorn)...")
            self._start_progress_ticker(18, 32, "Đang nạp runtime máy chủ (Uvicorn)...", stop_u)
            try:
                import uvicorn
            finally:
                stop_u.set()
            if self._closed:
                return

            # Phase 2: Import FastAPI app and routers
            stop_m = threading.Event()
            self._set_progress(35, "Đang khởi tạo FastAPI & các mô-đun AI...")
            self._start_progress_ticker(35, 68, "Đang khởi tạo FastAPI & các mô-đun AI...", stop_m)
            try:
                from main import app as fastapi_app
            finally:
                stop_m.set()
            if self._closed:
                return

            # Phase 3: Pick free port if the initial one became busy while importing
            if _check_health(self._url, timeout=0.25):
                # Rebind to a fresh free port so we don't accidentally attach to a stale instance
                self._port = _find_free_port(self._port + 1)
                self._url = f"http://{self._host}:{self._port}"

            self._set_progress(72, f"Đang khởi động máy chủ nội bộ ({self._host}:{self._port})...")
            self._launch_uvicorn(uvicorn, fastapi_app)

            # Phase 4: Wait until /health returns HTTP 200
            self._set_progress(80, "Đang kiểm tra kết nối máy chủ...")
            deadline = time.monotonic() + 45.0
            poll_count = 0
            while time.monotonic() < deadline:
                if self._closed:
                    return
                if self._server_error:
                    self._set_error(
                        "Không thể khởi động máy chủ backend",
                        self._server_error,
                    )
                    return
                if self._server_thread is not None and not self._server_thread.is_alive():
                    self._set_error(
                        "Máy chủ backend đã dừng đột ngột",
                        self._server_error or "Không rõ nguyên nhân. Vui lòng thử lại.",
                    )
                    return
                if _check_health(self._url, timeout=0.5):
                    self._finish_navigation()
                    return
                poll_count += 1
                pct = min(89, 80 + poll_count * 0.45)
                self._set_progress(pct, "Đang kiểm tra kết nối máy chủ...")
                time.sleep(0.1)

            self._set_error(
                "Quá thời gian chờ máy chủ backend khởi động",
                f"Không nhận được phản hồi từ {self._url}/health sau 45 giây.",
            )
        except Exception:
            err = traceback.format_exc()
            _write_startup_log(err)
            self._set_error(
                "Không thể khởi động ứng dụng",
                err,
            )
        finally:
            with self._lock:
                self._starting = False

    def _finish_navigation(self) -> None:
        if self._closed or self._window is None:
            return
        self._set_progress(90, "Đang tải giao diện studio...", "")
        time.sleep(0.08)
        self._window.load_url(f"{self._url}/?splash=1")


class _SplashJsApi:
    """Minimal JS bridge exposed only on the splash screen for retry support."""

    def __init__(self, controller: _BackendController) -> None:
        self._controller = controller

    def retry_startup(self) -> dict[str, bool]:
        self._controller.start_async()
        return {"started": True}


def _run_browser_fallback(host: str, port: int) -> None:
    url = f"http://{host}:{port}"
    print("pywebview chưa cài đặt — khởi động máy chủ và mở trình duyệt...")
    print("[1/3] Đang nạp FastAPI & các mô-đun...")
    import uvicorn
    from main import app as fastapi_app

    print(f"[2/3] Đang khởi động máy chủ tại {url} ...")
    config = uvicorn.Config(fastapi_app, host=host, port=port, log_level="warning", log_config=None)
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()

    print("[3/3] Đang chờ máy chủ sẵn sàng...")
    deadline = time.monotonic() + 45.0
    while time.monotonic() < deadline and t.is_alive():
        if _check_health(url, timeout=0.5):
            print(f"Sẵn sàng — mở trình duyệt tại: {url}")
            webbrowser.open(url)
            break
        time.sleep(0.1)

    try:
        while t.is_alive():
            time.sleep(1)
    except KeyboardInterrupt:
        server.should_exit = True


def main() -> None:
    host = "127.0.0.1"
    port = _find_free_port(8000)

    try:
        import webview
    except ImportError:
        _run_browser_fallback(host, port)
        return

    controller = _BackendController(host, port)
    js_api = _SplashJsApi(controller)
    splash_html = _load_splash_html()

    window = webview.create_window(
        "PaselSub — Studio Phụ Đề & Lồng Tiếng",
        html=splash_html,
        js_api=js_api,
        width=1440,
        height=900,
        min_size=(1100, 700),
        background_color="#070707",
    )
    controller.attach_window(window)

    if window is not None:
        window.events.loaded += controller.mark_splash_ready
        window.events.closing += controller.mark_closed

    icon_path = _resource_path("frontend", "public", "favicon.ico")
    if not os.path.isfile(icon_path):
        icon_path = None

    webview.start(func=controller.start_async, icon=icon_path)


if __name__ == "__main__":
    main()
