"""Optional desktop launcher for PaselSub (FastAPI + PyWebView)."""

from __future__ import annotations

import os
import socket
import sys
import threading
import time
import webbrowser

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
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


def _start_server(host: str, port: int) -> None:
    import uvicorn
    from main import app

    uvicorn.run(app, host=host, port=port, log_level="warning")


def main() -> None:
    host = "127.0.0.1"
    port = _find_free_port(8000)
    url = f"http://{host}:{port}"

    t = threading.Thread(target=_start_server, args=(host, port), daemon=True)
    t.start()
    time.sleep(0.9)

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
