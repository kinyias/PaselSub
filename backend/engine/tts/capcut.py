"""CapCut TTS client (converted from module `uo`)."""

from __future__ import annotations

import hashlib
import json
import os
import random
import tempfile
import threading
import time
from typing import Any

import requests

from .voice_registry import ICL_RESOURCE_IDS, VN_HASH_SPEAKERS

_TOKEN_URL = "https://edit-api-sg.capcut.com/lv/v1/common/tts/token"
_MP_URL = "https://edit-api-sg.capcut.com/storyboard/v1/tts/multi_platform"
_WS_URL = "wss://sami-sg1.byteintlapi.com/internal/api/v1/ws"
_AUDITION_URL = "https://edit-api-sg.capcut.com/lv/v2/intelligence/tts/get_audition"
_SIGN_PREFIX = "9e2c"
_SIGN_SUFFIX = "11ac"
_APPVR = "5.8.0"
_PF = "7"
_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36"
)
_SESSION_TTL_MS = 19_800_000
_TIMEOUT_SEC = 60
_SESSION_FILE = os.path.join(tempfile.gettempdir(), "paselsub_capcut_session.json")
_session_lock = threading.Lock()


class _CookieJar:
    def __init__(self) -> None:
        self.cookies: dict[str, str] = {}

    def add_from_response(self, resp: requests.Response) -> None:
        for k, v in resp.cookies.items():
            self.cookies[k] = v

    def header_value(self) -> str:
        return "; ".join(f"{k}={v}" for k, v in self.cookies.items())


def _gen_device_id() -> str:
    prefix = str(int(time.time() * 1000))
    suffix = "".join(str(random.randint(0, 9)) for _ in range(12))
    return (prefix + suffix)[:19]


def _gen_tdid() -> str:
    prefix = str(int(time.time() * 1000))
    suffix = "".join(str(random.randint(0, 9)) for _ in range(8))
    return (prefix + suffix)[:17]


def _make_sign(path: str, tdid: str) -> tuple[str, str]:
    tail = path[-7:]
    dev_time = str(int(time.time()))
    raw = f"{_SIGN_PREFIX}|{tail}|{_PF}|{_APPVR}|{dev_time}|{tdid}|{_SIGN_SUFFIX}"
    return hashlib.md5(raw.encode("utf-8")).hexdigest().lower(), dev_time


def _load_session() -> dict[str, Any] | None:
    try:
        with open(_SESSION_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if data and data.get("token") and data.get("ts") and (time.time() * 1000 - data["ts"]) < _SESSION_TTL_MS:
            return data
    except Exception:
        pass
    return None


def _save_session(session: dict[str, Any]) -> None:
    try:
        with open(_SESSION_FILE, "w", encoding="utf-8") as f:
            json.dump(session, f)
    except Exception:
        pass


def _clear_session() -> None:
    try:
        os.unlink(_SESSION_FILE)
    except OSError:
        pass


def _get_session(http: Any = requests) -> dict[str, Any]:
    with _session_lock:
        cached = _load_session()
        if cached:
            return cached
        jar = _CookieJar()
        tdid = _gen_tdid()
        did = _gen_device_id()
        r0 = http.get("https://www.capcut.com", headers={"User-Agent": _UA}, timeout=_TIMEOUT_SEC)
        if hasattr(r0, "cookies"):
            jar.add_from_response(r0)
        sig, dev_time = _make_sign("/lv/v1/common/tts/token", tdid)
        hdrs = {
            "Appvr": _APPVR,
            "Device-Time": dev_time,
            "Pf": _PF,
            "Sign": sig,
            "Sign-Ver": "1",
            "Origin": "https://www.capcut.com",
            "Referer": "https://www.capcut.com/",
            "User-Agent": _UA,
            "Content-Type": "application/json",
            "did": did,
            "tdid": tdid,
            "Cookie": jar.header_value(),
        }
        r1 = http.post(_TOKEN_URL, json={}, headers=hdrs, timeout=_TIMEOUT_SEC)
        if hasattr(r1, "cookies"):
            jar.add_from_response(r1)
        data = r1.json()
        if data.get("ret") not in (0, "0"):
            raise RuntimeError(f"CapCut token error: {data.get('errmsg') or json.dumps(data)}")
        session = {
            "token": data["data"]["token"],
            "appkey": data["data"]["app_key"],
            "tdid": tdid,
            "deviceId": did,
            "cookie": jar.header_value(),
            "ts": time.time() * 1000,
        }
        _save_session(session)
        return session


class CapcutTTS:
    def synthesize(
        self,
        text: str,
        voice_id: str,
        speed: float,
        out_path: str,
        http: Any = None,
    ) -> None:
        if not text or not text.strip():
            raise ValueError("text is required for TTS")
        client = http or requests
        lowered = text.lower()
        mode = "icl"
        speaker = voice_id
        if voice_id.startswith("icl:"):
            mode, speaker = "icl", voice_id[4:]
        elif voice_id.startswith("bv:"):
            mode, speaker = "bv", voice_id[3:]
        elif voice_id.startswith("vn:"):
            mode, speaker = "vn", voice_id[3:]

        try:
            if mode == "bv":
                self._generate_ws(lowered, speaker, speed, out_path, client)
            elif mode == "vn":
                self._generate_audition(lowered, speaker, speed, out_path, client)
            else:
                self._generate_mp(lowered, speaker, speed, out_path, client)
        except Exception:
            _clear_session()
            raise

    def _headers(self, path: str, session: dict[str, Any]) -> dict[str, str]:
        sig, dev_time = _make_sign(path, session["tdid"])
        return {
            "Appvr": _APPVR,
            "Device-Time": dev_time,
            "Pf": _PF,
            "Sign": sig,
            "Sign-Ver": "1",
            "Origin": "https://www.capcut.com",
            "Referer": "https://www.capcut.com/",
            "User-Agent": _UA,
            "Content-Type": "application/json",
            "did": session["deviceId"],
            "tdid": session["tdid"],
            "Cookie": session["cookie"],
        }

    def _generate_mp(self, text: str, speaker: str, speed: float, out_path: str, http: Any) -> None:
        session = _get_session(http)
        res_id = ICL_RESOURCE_IDS.get(speaker, "")
        payload = {
            "texts": [text],
            "tts_conf": {
                "speaker": speaker,
                "rate": speed,
                "volume": 100,
                "name": speaker,
                "platform": "sami",
                "effect_id": res_id,
                "resource_id": res_id,
                "is_clone": False,
            },
            "need_url": True,
            "token": session["token"],
            "appkey": session["appkey"],
        }
        resp = http.post(_MP_URL, json=payload, headers=self._headers("/storyboard/v1/tts/multi_platform", session), timeout=_TIMEOUT_SEC)
        if resp.status_code != 200:
            raise RuntimeError(f"CapCut TTS HTTP {resp.status_code}")
        data = resp.json()
        ret = str(data.get("ret", -1))
        if ret != "0":
            raise RuntimeError(f"CapCut TTS error {ret}: {data.get('errmsg') or json.dumps(data)}")
        materials = (data.get("data") or {}).get("tts_materials") or []
        if not materials:
            raise RuntimeError("CapCut TTS: no audio materials returned")
        meta = materials[0].get("meta_data") or {}
        if meta.get("status") == "failed" and meta.get("err_code") == 40402004:
            raise RuntimeError(f"CapCut VIP required! Voice '{speaker}' requires a paid CapCut account.")
        url = meta.get("url") or ""
        if not url:
            raise RuntimeError(f"CapCut TTS: no audio URL (status={meta.get('status')}, errCode={meta.get('err_code')})")
        audio = http.get(url, timeout=_TIMEOUT_SEC)
        if audio.status_code != 200:
            raise RuntimeError(f"CapCut audio download HTTP {audio.status_code}")
        with open(out_path, "wb") as f:
            f.write(audio.content)
        if os.path.getsize(out_path) < 100:
            raise RuntimeError("CapCut TTS: audio file too small")

    def _generate_audition(self, text: str, speaker: str, _speed: float, out_path: str, http: Any) -> None:
        session = _get_session(http)
        hash_id = VN_HASH_SPEAKERS.get(speaker)
        if not hash_id:
            raise ValueError(f"CapCut VN: unknown voice '{speaker}'")
        payload = {
            "platform": 2,
            "speaker": hash_id,
            "text": text,
            "audio_config": {"speech_rate": 0, "pitch_rate": 0},
            "lan": "vi",
        }
        resp = http.post(_AUDITION_URL, json=payload, headers=self._headers("/lv/v2/intelligence/tts/get_audition", session), timeout=_TIMEOUT_SEC)
        if resp.status_code != 200:
            raise RuntimeError(f"CapCut VN HTTP {resp.status_code}")
        data = resp.json()
        ret = str(data.get("ret", -1))
        if ret != "0":
            raise RuntimeError(f"CapCut VN error {ret}: {data.get('errmsg') or json.dumps(data)}")
        url = (data.get("data") or {}).get("url") or ""
        if not url:
            raise RuntimeError("CapCut VN: no audio URL in response")
        audio = http.get(url, timeout=_TIMEOUT_SEC)
        if audio.status_code != 200:
            raise RuntimeError(f"CapCut VN audio download HTTP {audio.status_code}")
        with open(out_path, "wb") as f:
            f.write(audio.content)
        if os.path.getsize(out_path) < 100:
            raise RuntimeError("CapCut VN: audio file too small")

    def _generate_ws(self, text: str, speaker: str, speed: float, out_path: str, http: Any) -> None:
        from websockets.sync.client import connect

        session = _get_session(http)
        inner = json.dumps(
            {
                "text": text,
                "speaker": speaker,
                "pitch": 10,
                "speed": round(speed * 10),
                "volume": 10,
                "rate": 24000,
                "appid": "348188",
            }
        )
        start_msg = json.dumps(
            {
                "token": session["token"],
                "appkey": session["appkey"],
                "namespace": "TTS",
                "event": "StartTask",
                "payload": inner,
            }
        )
        chunks: list[bytes] = []
        deadline = time.monotonic() + _TIMEOUT_SEC
        with connect(_WS_URL, open_timeout=_TIMEOUT_SEC, close_timeout=5) as ws:
            ws.send(start_msg)
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("CapCut WS: timeout after 60 seconds")
                try:
                    msg = ws.recv(timeout=remaining)
                except Exception as err:
                    raise RuntimeError("CapCut WS: connection closed before task finished") from err
                if isinstance(msg, bytes):
                    try:
                        parsed = json.loads(msg.decode("utf-8"))
                    except Exception:
                        chunks.append(msg)
                        continue
                else:
                    try:
                        parsed = json.loads(msg)
                    except Exception:
                        continue
                ev = parsed.get("event")
                if ev == "TaskFinished":
                    if not chunks:
                        raise RuntimeError("CapCut WS: no audio received")
                    with open(out_path, "wb") as f:
                        f.write(b"".join(chunks))
                    return
                if ev == "TaskFailed":
                    raise RuntimeError(f"CapCut WS task failed: {parsed.get('status_text') or json.dumps(parsed)}")
