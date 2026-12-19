"""BCut ASR client — Bilibili (converted from module `ga`)."""

from __future__ import annotations

import json
import os
import random
import re
import time
from typing import Any, Callable

import requests

_BASE_URL = "https://member.bilibili.com/x/bcut/rubick-interface"
_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
)
_COOLDOWN_MS = 120_000
_cooldown_until_ms = 0.0
_cooldown_reason = ""
_consecutive_fails = 0
_FAIL_THRESHOLD = 2


def bcut_on_cooldown() -> tuple[bool, int]:
    rem_sec = int(-(-((_cooldown_until_ms - time.time() * 1000) / 1000) // 1))  # math.ceil
    return (rem_sec > 0, max(0, rem_sec))


class BCutASR:
    def __init__(self, file_path: str | None = None) -> None:
        self.file_path = file_path

    def safe_name(self, file_path: str | None) -> str:
        if not file_path:
            return "audio.wav"
        root, ext = os.path.splitext(file_path)
        ext = ext or ".wav"
        base = re.sub(r"[^a-zA-Z0-9._-]", "_", os.path.basename(root))
        max_base = max(1, 50 - len(ext))
        return base[:max_base] + ext

    def create_resource(self, file_path: str) -> dict[str, Any]:
        size = os.path.getsize(file_path)
        name = self.safe_name(file_path)
        ext = os.path.splitext(file_path)[1].lstrip(".").lower()
        fmt = ext if ext in ("flac", "aac", "m4a", "mp3", "wav") else "wav"
        resp = requests.post(
            f"{_BASE_URL}/resource/create",
            data={
                "type": "2",
                "name": name,
                "size": str(size),
                "resource_file_type": fmt,
                "model_id": "7",
            },
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": _USER_AGENT,
            },
            timeout=30,
        )
        data = resp.json()
        if data.get("code") != 0:
            raise RuntimeError(f"BCut createResource failed: {data.get('message') or json.dumps(data)}")
        return data["data"]

    def upload_chunks(self, file_path: str, upload_urls: list[str], per_size: int) -> list[str]:
        with open(file_path, "rb") as f:
            buf = f.read()
        etags: list[str] = []
        for i, url in enumerate(upload_urls):
            chunk = buf[i * per_size : min((i + 1) * per_size, len(buf))]
            resp = requests.put(
                url,
                data=chunk,
                headers={
                    "Content-Type": "application/octet-stream",
                    "Content-Length": str(len(chunk)),
                    "User-Agent": _USER_AGENT,
                },
                timeout=120,
            )
            etag = resp.headers.get("etag") or resp.headers.get("ETag") or ""
            etags.append(etag)
        return etags

    def complete_upload(
        self,
        resource_id: str,
        in_boss_key: str,
        upload_id: str,
        etags: list[str],
    ) -> str:
        resp = requests.post(
            f"{_BASE_URL}/resource/create/complete",
            data={
                "in_boss_key": in_boss_key,
                "resource_id": resource_id,
                "etags": ",".join(etags),
                "upload_id": upload_id,
                "model_id": "7",
            },
            headers={
                "Content-Type": "application/x-www-form-urlencoded",
                "User-Agent": _USER_AGENT,
            },
            timeout=30,
        )
        data = resp.json()
        if data.get("code") != 0:
            raise RuntimeError(f"BCut complete failed: {data.get('message') or json.dumps(data)}")
        return data["data"]["download_url"]

    def submit_task(self, resource_url: str) -> str:
        resp = requests.post(
            f"{_BASE_URL}/task",
            json={"resource": resource_url, "model_id": "7"},
            headers={
                "Content-Type": "application/json",
                "User-Agent": _USER_AGENT,
            },
            timeout=30,
        )
        data = resp.json()
        if data.get("code") != 0:
            raise RuntimeError(f"BCut submit failed: {data.get('message') or json.dumps(data)}")
        return data["data"]["task_id"]

    def query(self, task_id: str) -> dict[str, Any]:
        resp = requests.get(
            f"{_BASE_URL}/task/result",
            params={"model_id": 7, "task_id": task_id},
            headers={"User-Agent": _USER_AGENT},
            timeout=30,
        )
        data = resp.json()
        if data.get("code") != 0:
            raise RuntimeError(f"BCut query failed: {data.get('message') or json.dumps(data)}")
        return data

    def parse_result(self, raw: Any) -> list[dict[str, Any]]:
        obj = raw
        if isinstance(obj, str):
            try:
                obj = json.loads(obj)
            except Exception:
                return []
        inner = obj.get("data", obj) if isinstance(obj, dict) else {}
        parsed: dict[str, Any] = {}
        if inner.get("result"):
            res = inner["result"]
            if isinstance(res, str):
                try:
                    parsed = json.loads(res)
                except Exception:
                    return []
            elif isinstance(res, dict):
                parsed = res
        elif "utterances" in inner:
            parsed = inner
        else:
            return []

        out: list[dict[str, Any]] = []
        for ut in parsed.get("utterances") or []:
            text = str(ut.get("transcript") or ut.get("text") or "").strip()
            st = ut["start_time"] if "start_time" in ut else ut.get("start")
            et = ut["end_time"] if "end_time" in ut else ut.get("end")
            if text and st is not None and et is not None and float(et) > float(st):
                out.append(
                    {
                        "startTime": float(st) / 1000.0,
                        "endTime": float(et) / 1000.0,
                        "text": text,
                    }
                )
        return out

    def poll_result(
        self,
        task_id: str,
        max_wait_ms: float = 180_000,
        on_status: Callable[[str], None] | None = None,
    ) -> list[dict[str, Any]]:
        t0 = time.time() * 1000
        last_log = 0.0
        done_states = {4, "4", "COMPLETE"}
        err_states = {3, "3", "ERROR"}
        while time.time() * 1000 - t0 < max_wait_ms:
            data = self.query(task_id)
            inner = data.get("data", data)
            state = inner.get("state")
            if state in done_states:
                segs = self.parse_result(data)
                if segs:
                    if on_status:
                        on_status(f"[Hàng Ỉm] Hoàn thành — {len(segs)} đoạn.")
                    return segs
                if on_status:
                    on_status("[Hàng Ỉm] Không nhận dạng được giọng nói.")
                return []
            if state in err_states:
                remark = inner.get("remark") or inner.get("message") or str(state)
                raise RuntimeError(f"Hàng Ỉm ASR job failed: {remark}")
            now = time.time() * 1000
            if on_status and now - last_log > 8000:
                remark = inner.get("remark") or ""
                extra = f", remark={remark}" if remark else ""
                on_status(f"[Hàng Ỉm] Đang xử lý... (state={state}{extra})")
                last_log = now
            time.sleep((0.7 + random.random() * 0.6) * 1.5)
        raise TimeoutError("Hàng Ỉm ASR timeout — không nhận được kết quả.")

    def transcribe(
        self,
        file_path: str | None = None,
        on_status: Callable[[str], None] | None = None,
        max_wait_ms: float = 180_000,
    ) -> list[dict[str, Any]]:
        global _cooldown_until_ms, _cooldown_reason, _consecutive_fails
        target = file_path or self.file_path
        if not target:
            raise ValueError("No audio file path provided")
        on_cd, rem = bcut_on_cooldown()
        if on_cd:
            raise RuntimeError(f"Hàng Ỉm đang tạm nghỉ {rem}s: {_cooldown_reason}")
        try:
            if on_status:
                on_status("[Hàng Ỉm] Đang đăng ký upload...")
            res = self.create_resource(target)
            upload_urls = res.get("upload_urls") or []
            if not upload_urls:
                raise RuntimeError("BCut resource create returned no upload URLs")
            size_mb = os.path.getsize(target) / 1_048_576
            if on_status:
                on_status(f"[Hàng Ỉm] Đang upload audio ({size_mb:.1f} MB, {len(upload_urls)} phần)...")
            etags = self.upload_chunks(target, upload_urls, int(res.get("per_size") or 5_242_880))
            if on_status:
                on_status("[Hàng Ỉm] Đang xác nhận upload...")
            dl_url = self.complete_upload(
                res["resource_id"],
                res["in_boss_key"],
                res["upload_id"],
                etags,
            )
            if on_status:
                on_status("[Hàng Ỉm] Đang gửi yêu cầu nhận dạng giọng nói...")
            task_id = self.submit_task(dl_url)
            if on_status:
                on_status("[Hàng Ỉm] Đang chờ kết quả...")
            segs = self.poll_result(task_id, max_wait_ms, on_status)
            _consecutive_fails = 0
            return segs
        except Exception as err:
            _consecutive_fails += 1
            _cooldown_until_ms = time.time() * 1000 + _COOLDOWN_MS
            if _consecutive_fails >= _FAIL_THRESHOLD:
                _cooldown_reason = f"timeout {_consecutive_fails} lần liên tiếp"
            else:
                _cooldown_reason = str(err) or "unknown error"
            raise
