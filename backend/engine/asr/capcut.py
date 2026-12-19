"""CapCut ASR client — ByteDance (converted from module `On`)."""

from __future__ import annotations

import hashlib
import hmac
import json
import random
import time
import urllib.parse
import uuid
import zlib
from datetime import datetime, timezone
from typing import Any, Callable

import requests

_API_BASE = "https://lv-pc-api-sinfonlinec.ulikecam.com"
_CRONET_UA = "Cronet/TTNetVersion:01594da2 2023-03-14 QuicVersion:46688bb4 2022-11-28"
_UPLOAD_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/81.0.4044.138 Safari/537.36 Thea/1.0.1"
)
_APPVR = "6.0.0"
_PF = "4"
_SIGN_PREFIX = "9e2c"
_SIGN_SUFFIX = "11ac"
_REGION = "cn"
_SERVICE = "vod"
_SPACE_NAME = "lv-mac-recognition"
_COOLDOWN_MS = 120_000

_global_cooldown_until_ms = 0.0
_global_fail_count = 0


def _crc32_hex(data: bytes) -> str:
    return f"{zlib.crc32(data) & 0xFFFFFFFF:08x}"


def _generate_sign(tdid: str, path: str) -> tuple[str, str]:
    dev_time = str(int(time.time()))
    tail = path[-7:] if len(path) >= 7 else path
    raw = f"{_SIGN_PREFIX}|{tail}|{_PF}|{_APPVR}|{dev_time}|{tdid}|{_SIGN_SUFFIX}"
    sig = hashlib.md5(raw.encode("utf-8")).hexdigest().lower()
    return sig, dev_time


def _make_headers(tdid: str, path: str) -> dict[str, str]:
    sig, dev_time = _generate_sign(tdid, path)
    return {
        "User-Agent": _CRONET_UA,
        "appvr": _APPVR,
        "pf": _PF,
        "sign": sig,
        "sign-ver": "1",
        "tdid": tdid,
        "device-time": dev_time,
        "Content-Type": "application/json",
    }


def _hmac_sha256(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _aws4_sign(secret_key: str, query_string: str, headers: dict[str, str]) -> str:
    amz_date = headers["x-amz-date"]
    date_stamp = amz_date.split("T")[0]
    canonical_headers = "".join(f"{k}:{v}\n" for k, v in headers.items())
    signed_headers = ";".join(headers.keys())
    payload_hash = hashlib.sha256(b"").hexdigest()
    canonical_req = "\n".join(["GET", "/", query_string, canonical_headers, signed_headers, payload_hash])
    cred_scope = f"{date_stamp}/{_REGION}/{_SERVICE}/aws4_request"
    string_to_sign = "\n".join(
        ["AWS4-HMAC-SHA256", amz_date, cred_scope, hashlib.sha256(canonical_req.encode("utf-8")).hexdigest()]
    )
    k_date = _hmac_sha256(f"AWS4{secret_key}".encode("utf-8"), date_stamp)
    k_region = _hmac_sha256(k_date, _REGION)
    k_service = _hmac_sha256(k_region, _SERVICE)
    k_signing = _hmac_sha256(k_service, "aws4_request")
    return hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()


class CapCutASR:
    def __init__(self, tdid: str | None = None) -> None:
        self.tdid = tdid or uuid.uuid4().hex[:16]
        self._last_used_ms = 0.0

    def is_cooled_down(self) -> bool:
        return (time.time() * 1000 - self._last_used_ms) >= _COOLDOWN_MS

    def mark_used(self) -> None:
        self._last_used_ms = time.time() * 1000

    def generate_sign(self, path: str) -> dict[str, str]:
        sig, dev_time = _generate_sign(self.tdid, path)
        return {"sign": sig, "deviceTime": dev_time}

    def _headers(self, path: str) -> dict[str, str]:
        return _make_headers(self.tdid, path)

    def _upload_sign(self) -> dict[str, str]:
        path = "/lv/v1/upload_sign"
        resp = requests.post(
            f"{_API_BASE}{path}",
            json={"biz": "pc-recognition"},
            headers=self._headers(path),
            timeout=30,
        )
        d = resp.json()["data"]
        return {
            "accessKey": d["access_key_id"],
            "secretKey": d["secret_access_key"],
            "sessionToken": d["session_token"],
        }

    def _apply_upload(self, auth: dict[str, str], file_size: int) -> dict[str, str]:
        amz_date = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        qs = "&".join(
            [
                "Action=ApplyUploadInner",
                f"FileSize={file_size}",
                "FileType=object",
                "IsInner=1",
                f"SpaceName={_SPACE_NAME}",
                "Version=2020-11-19",
                "s=5y0udbjapi",
            ]
        )
        hdrs = {
            "x-amz-date": amz_date,
            "x-amz-security-token": auth["sessionToken"],
        }
        sig = _aws4_sign(auth["secretKey"], qs, hdrs)
        date_stamp = amz_date[:8]
        hdrs["authorization"] = " ".join(
            [
                f"AWS4-HMAC-SHA256 Credential={auth['accessKey']}/{date_stamp}/{_REGION}/{_SERVICE}/aws4_request,",
                "SignedHeaders=x-amz-date;x-amz-security-token,",
                f"Signature={sig}",
            ]
        )
        resp = requests.get(f"https://vod.bytedanceapi.com/?{qs}", headers=hdrs, timeout=30)
        ua = resp.json()["Result"]["UploadAddress"]
        store = ua["StoreInfos"][0]
        return {
            "storeUri": store["StoreUri"],
            "auth": store["Auth"],
            "uploadId": store["UploadID"],
            "uploadHost": ua["UploadHosts"][0],
        }

    def _upload_file(self, info: dict[str, str], buf: bytes, crc: str) -> None:
        url = f"https://{info['uploadHost']}/{info['storeUri']}?partNumber=1&uploadID={info['uploadId']}"
        resp = requests.put(
            url,
            data=buf,
            headers={
                "User-Agent": _UPLOAD_UA,
                "Authorization": info["auth"],
                "Content-CRC32": crc,
            },
            timeout=120,
        )
        data = resp.json()
        if data.get("success") != 0:
            raise RuntimeError(f"CapCut upload failed: {json.dumps(data)}")

    def _upload_check(self, info: dict[str, str], crc: str) -> None:
        url = f"https://{info['uploadHost']}/{info['storeUri']}?uploadID={info['uploadId']}"
        requests.post(
            url,
            data=f"1:{crc}",
            headers={
                "User-Agent": _UPLOAD_UA,
                "Authorization": info["auth"],
                "Content-CRC32": crc,
            },
            timeout=30,
        )

    def _upload_commit(self, info: dict[str, str], session_token: str, buf: bytes, crc: str) -> None:
        url = (
            f"https://{info['uploadHost']}/{info['storeUri']}?uploadID={info['uploadId']}"
            f"&partNumber=1&x-amz-security-token={urllib.parse.quote(session_token, safe='')}"
        )
        try:
            requests.put(
                url,
                data=buf,
                headers={
                    "User-Agent": _UPLOAD_UA,
                    "Authorization": info["auth"],
                    "Content-CRC32": crc,
                },
                timeout=120,
            )
        except Exception:
            pass

    def _submit(self, store_uri: str) -> str:
        path = "/lv/v1/audio_subtitle/submit"
        body = {
            "adjust_endtime": 200,
            "audio": store_uri,
            "caption_type": 2,
            "client_request_id": str(uuid.uuid4()),
            "max_lines": 1,
            "songs_info": [],
            "words_per_line": 16,
        }
        resp = requests.post(f"{_API_BASE}{path}", json=body, headers=self._headers(path), timeout=30)
        data = resp.json()
        code = data.get("code") or 0
        ret = str(data.get("ret") or "0")
        if code != 0 or ret not in ("0", ""):
            msg = data.get("errmsg") or data.get("message") or data.get("msg") or json.dumps(data)
            raise RuntimeError(f"CapCut submit error (code={code}, ret={ret}): {msg}")
        return data["data"]["id"]

    def _query(self, task_id: str) -> dict[str, Any]:
        path = "/lv/v1/audio_subtitle/query"
        resp = requests.post(
            f"{_API_BASE}{path}",
            json={"id": task_id, "pack_options": {"need_attribute": True}},
            headers=self._headers(path),
            timeout=30,
        )
        data = resp.json()
        code = data.get("code") or 0
        ret = str(data.get("ret") or "0")
        if code != 0 or ret not in ("0", ""):
            msg = data.get("errmsg") or data.get("message") or data.get("msg") or json.dumps(data)
            raise RuntimeError(f"CapCut query error (code={code}, ret={ret}): {msg}")
        return data

    def _parse_utterances(self, payload: dict[str, Any]) -> list[dict[str, Any]]:
        inner = payload.get("data", payload)
        out: list[dict[str, Any]] = []
        for u in inner.get("utterances") or []:
            text = (u.get("text") or "").strip()
            if text and u.get("end_time", 0) > u.get("start_time", 0):
                out.append(
                    {
                        "startTime": u["start_time"] / 1000.0,
                        "endTime": u["end_time"] / 1000.0,
                        "text": text,
                    }
                )
        return out

    def transcribe(
        self,
        file_path: str,
        poll_interval_ms: float = 1500,
        max_wait_ms: float = 180_000,
        on_status: Callable[[str], None] | None = None,
    ) -> list[dict[str, Any]]:
        with open(file_path, "rb") as f:
            buf = f.read()
        size = len(buf)
        crc = _crc32_hex(buf)
        if on_status:
            on_status("[CapCut ASR] Getting upload credentials...")
        auth = self._upload_sign()
        if on_status:
            on_status("[CapCut ASR] Registering upload...")
        info = self._apply_upload(auth, size)
        if on_status:
            on_status(f"[CapCut ASR] Uploading audio ({size / 1_048_576:.1f} MB)...")
        self._upload_file(info, buf, crc)
        self._upload_check(info, crc)
        self._upload_commit(info, auth["sessionToken"], buf, crc)
        if on_status:
            on_status("[CapCut ASR] Submitting ASR job...")
        task_id = self._submit(info["storeUri"])
        if on_status:
            on_status("[CapCut ASR] Waiting for result...")
        deadline = time.time() * 1000 + max_wait_ms
        while time.time() * 1000 < deadline:
            res = self._query(task_id)
            inner = res.get("data", res)
            if "utterances" in inner and inner["utterances"] is not None:
                segs = self._parse_utterances(inner)
                if segs:
                    if on_status:
                        on_status(f"[CapCut ASR] Done — {len(segs)} segments.")
                    return segs
                empty_reason = ((inner.get("attribute") or {}).get("extra") or {}).get("empty_reason")
                if empty_reason:
                    if on_status:
                        on_status("[CapCut ASR] No speech detected.")
                    return []
            else:
                status = str(inner.get("status") or "").lower()
                if status in ("failed", "error", "fail"):
                    raise RuntimeError(f"CapCut ASR job failed: {inner.get('message') or inner.get('msg') or status}")
                if status in ("completed", "success", "done", "finish", "finished"):
                    segs = self._parse_utterances(inner)
                    if segs:
                        return segs
            time.sleep((poll_interval_ms / 1000.0) * (0.7 + random.random() * 0.6))
        raise TimeoutError("CapCut ASR timeout — no result received")

    def get_upload_auth(self) -> dict[str, str]:
        return self._upload_sign()

    def submit_task(self, store_uri: str) -> str:
        return self._submit(store_uri)

    def poll_result(self, task_id: str, max_wait_ms: float = 180_000) -> list[dict[str, Any]]:
        deadline = time.time() * 1000 + max_wait_ms
        while time.time() * 1000 < deadline:
            res = self._query(task_id)
            inner = res.get("data", res)
            segs = self._parse_utterances(inner)
            if segs:
                return segs
            if str(inner.get("status") or "").lower() in ("failed", "error", "fail"):
                raise RuntimeError("CapCut ASR task failed on server")
            time.sleep(2.0)
        raise TimeoutError("CapCut ASR timeout")

    def utterances_to_segments(self, utterances: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [
            {
                "startTime": u["start_time"] / 1000.0,
                "endTime": u["end_time"] / 1000.0,
                "text": u["text"],
            }
            for u in utterances
        ]


def is_on_cooldown() -> bool:
    return time.time() * 1000 < _global_cooldown_until_ms


def set_cooldown(_reason: Any = None) -> None:
    global _global_cooldown_until_ms, _global_fail_count
    _global_cooldown_until_ms = time.time() * 1000 + _COOLDOWN_MS
    _global_fail_count += 1


def reset_cooldown() -> None:
    global _global_fail_count
    _global_fail_count = 0
