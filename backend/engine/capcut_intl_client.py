"""Self-contained CapCut International API client (editor-api-sg.capcutapi.com).

Supports both Speech-to-Text (`cc_audio_subtitle_asr`) and Text-to-Speech
(`sami_text_to_speech`) via the CapCut International common-task v3 endpoints.
"""

from __future__ import annotations

import base64
import binascii
import datetime as dt
import hashlib
import hmac
import json
import os
import random
import secrets
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

import requests

BASE_URL = "https://editor-api-sg.capcutapi.com"
VOD_REGION = "sdwdmwlll"
VOD_SERVICE = "vod"

TTS_SIGN_PUBLIC_KEY_PEM = """-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmTd34Lw4b7IuldSXh/zY
CMla+ITdGG5TeWz6ad+OySd4r+IrY45AoqrYUxhQ2dl+7z+i7r/5vEa8rr39BYfB
8AGMQLmZA8HmgpWBsqrn/V6daUALkKnkLb70Fn32CJigIuGXAYqxUdGuI340aC+0
v5Es3puJsHyzf01/AelE4Cdc6bZhQrASJLBh8R3BQToYClmDVSDUQk28o8sl/guA
Z4n303Vj+6Siv1HayPCdV6kpVVnMBAG4+umUbwGmn132N3fgpzLarFF3XyWmS1zh
D/J07iM/rP8GDO9IskHNHd2phrO0G6KzrcFAnTBHjVv+hCBEfzN/no3FNA9AuC36
mwIDAQAB
-----END PUBLIC KEY-----"""

_LANG_MAP = {
    "auto": "auto",
    "": "auto",
    "vi": "vi-VN",
    "vi-vn": "vi-VN",
    "zh": "zh-CN",
    "zh-cn": "zh-CN",
    "zh-tw": "zh-Hant-TW",
    "en": "en-US",
    "en-us": "en-US",
    "ja": "ja-JP",
    "ja-jp": "ja-JP",
    "ko": "ko-KR",
    "ko-kr": "ko-KR",
    "th": "th-TH",
    "th-th": "th-TH",
    "id": "id-ID",
    "id-id": "id-ID",
    "fr": "fr-FR",
    "fr-fr": "fr-FR",
    "de": "de-DE",
    "de-de": "de-DE",
    "es": "es-ES",
    "es-es": "es-ES",
    "pt": "pt-BR",
    "pt-br": "pt-BR",
}


def normalize_asr_language(source_lang: Optional[str]) -> str:
    raw = str(source_lang or "auto").strip()
    if not raw:
        return "auto"
    return _LANG_MAP.get(raw.lower(), raw)


def words_per_line_for_language(lang: str) -> int:
    low = str(lang or "").lower()
    if low.startswith(("zh", "ja", "ko")):
        return 16
    return 48


def _compact_json(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def _make_device(tdid: Optional[str] = None) -> Dict[str, str]:
    dev_id = str(tdid).strip() if tdid and str(tdid).strip().isdigit() else str(random.randint(10**19, 10**20 - 1))
    return {
        "aid": "359289",
        "app_name": "CapCut",
        "appvr": "8.7.0",
        "version_name": "8.7.0",
        "version_code": "8.7.0",
        "channel": "capcutpc_google",
        "device_platform": "mac",
        "device_type": "MacBookPro17,4",
        "device_brand": "MacBookPro17,4",
        "os_version": "15.7.4",
        "device_id": dev_id,
        "iid": dev_id,
        "region": "VN",
        "loc": "VN",
        "lan": "vi-VN",
        "pf": "3",
        "tdid": dev_id,
    }


def _make_sign_header(url: str, appvr: str, device_time: str, tdid: str) -> str:
    path = url.split("?", 1)[0]
    sign_str = f"9e2c|{path[-7:]}|3|{appvr}|{device_time}|{tdid}|11ac"
    return hashlib.md5(sign_str.encode("utf-8")).hexdigest()


def _make_trace_id() -> str:
    seed = uuid.uuid4().hex[:32]
    return f"00-{seed}-{seed[:16]}-01"


def _escape_xml(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def _der_len(data: bytes, pos: int) -> Tuple[int, int]:
    first = data[pos]
    pos += 1
    if first < 0x80:
        return first, pos
    nbytes = first & 0x7F
    return int.from_bytes(data[pos : pos + nbytes], "big"), pos + nbytes


def _der_value(data: bytes, pos: int, tag: int) -> Tuple[bytes, int]:
    if data[pos] != tag:
        raise ValueError(f"Bad DER tag: expected 0x{tag:02x}, got 0x{data[pos]:02x}")
    length, pos = _der_len(data, pos + 1)
    return data[pos : pos + length], pos + length


def _der_int(data: bytes, pos: int) -> Tuple[int, int]:
    raw, pos = _der_value(data, pos, 0x02)
    return int.from_bytes(raw.lstrip(b"\x00"), "big"), pos


def _rsa_encrypt_pkcs1v15(message: str, pem: str = TTS_SIGN_PUBLIC_KEY_PEM) -> str:
    b64 = "".join(line for line in pem.splitlines() if not line.startswith("-----"))
    der = base64.b64decode(b64)
    outer, pos = _der_value(der, 0, 0x30)
    _, pos = _der_value(outer, 0, 0x30)
    bit_string, pos = _der_value(outer, pos, 0x03)
    rsa_seq, pos = _der_value(bit_string[1:], 0, 0x30)
    modulus, pos = _der_int(rsa_seq, 0)
    exponent, _ = _der_int(rsa_seq, pos)
    key_len = (modulus.bit_length() + 7) // 8
    msg = message.encode("utf-8")
    ps_len = key_len - len(msg) - 3
    ps = bytearray()
    while len(ps) < ps_len:
        ps.extend(b for b in secrets.token_bytes(ps_len - len(ps)) if b != 0)
    encoded = b"\x00\x02" + bytes(ps[:ps_len]) + b"\x00" + msg
    encrypted = pow(int.from_bytes(encoded, "big"), exponent, modulus).to_bytes(key_len, "big")
    return base64.b64encode(encrypted).decode("ascii")


def _make_tts_payload_sign(ssml: str, extra_info: str, device_id: str, app_id: str) -> str:
    ssml_md5 = hashlib.md5(ssml.encode("utf-8")).hexdigest()
    sign_input = f"appid:{app_id}&did:{device_id}&creditDisable:false&ssml:{ssml_md5}&extraInfo:{extra_info}"
    return _rsa_encrypt_pkcs1v15(sign_input)


def _sha256_hex(data: bytes | str) -> str:
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def _hmac_sha256(key: bytes | str, msg: bytes | str) -> bytes:
    if isinstance(key, str):
        key = key.encode("utf-8")
    if isinstance(msg, str):
        msg = msg.encode("utf-8")
    return hmac.new(key, msg, hashlib.sha256).digest()


def _aws4_authorization(
    method: str,
    url: str,
    body: bytes,
    access_key_id: str,
    secret_access_key: str,
    session_token: str,
    amz_date: str,
) -> str:
    date_stamp = amz_date[:8]
    scope = f"{date_stamp}/{VOD_REGION}/{VOD_SERVICE}/aws4_request"
    signed_headers = "x-amz-date;x-amz-security-token"
    canonical_headers = f"x-amz-date:{amz_date}\nx-amz-security-token:{session_token}\n"
    pairs = parse_qsl(urlsplit(url).query, keep_blank_values=True)
    canon_q = "&".join(quote(str(k), safe="-_.~") + "=" + quote(str(v), safe="-_.~") for k, v in sorted(pairs))
    canonical_request = "\n".join(
        [method, urlsplit(url).path, canon_q, canonical_headers, signed_headers, _sha256_hex(body)]
    )
    string_to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, _sha256_hex(canonical_request)])
    k_date = _hmac_sha256("AWS4" + secret_access_key, date_stamp)
    k_region = _hmac_sha256(k_date, VOD_REGION)
    k_service = _hmac_sha256(k_region, VOD_SERVICE)
    k_signing = _hmac_sha256(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"AWS4-HMAC-SHA256 Credential={access_key_id}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"


def _utc_now_for_vod() -> Tuple[str, str]:
    now = dt.datetime.now(dt.timezone.utc)
    return now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%a, %d %b %Y %H:%M:%S GMT")


def _common_query(device: Dict[str, str], babi_param: Any = None, include_region: bool = True) -> Dict[str, str]:
    q = {
        "app_name": device["app_name"],
        "device_type": device["device_type"],
        "os_version": device["os_version"],
        "channel": device["channel"],
        "version_name": device["version_name"],
        "device_brand": device["device_brand"],
        "device_id": device["device_id"],
        "iid": device["iid"],
        "version_code": device["version_code"],
        "device_platform": device["device_platform"],
        "aid": device["aid"],
    }
    if include_region:
        q["region"] = device["region"]
    if babi_param is not None:
        q["babi_param"] = _compact_json(babi_param)
    return q


def _base_headers(device: Dict[str, str], body_text: str, appid: bool = False) -> Dict[str, str]:
    now = str(int(time.time()))
    headers = {
        "content-type": "application/json",
        "appvr": device["appvr"],
        "ch": device["channel"],
        "device-time": now,
        "lan": device["lan"],
        "loc": device["loc"],
        "pf": device["pf"],
        "sign-ver": "1",
        "tdid": device["tdid"],
        "x-ss-stub": hashlib.md5(body_text.encode("utf-8")).hexdigest(),
        "x-ss-dp": device["aid"],
        "x-khronos": now,
        "x-tt-trace-id": _make_trace_id(),
        "user-agent": "Cronet/TTNetVersion:1d7cc3b1 2025-07-16 QuicVersion:52c2b40d 2025-04-03",
        "accept-encoding": "gzip, deflate",
        "store-country-code": device["loc"].lower(),
        "store-country-code-src": "did",
        "is-dispatch-us-ttp": "0",
        "is-app-region-us-ttp": "0",
    }
    if appid:
        headers["app-sdk-version"] = device["appvr"]
        headers["appid"] = device["aid"]
    return headers


def _checked_json(resp: requests.Response, label: str) -> Dict[str, Any]:
    try:
        data = resp.json()
    except Exception as exc:
        raise RuntimeError(f"{label} returned non-JSON HTTP {resp.status_code}: {resp.text[:300]}") from exc
    if resp.status_code >= 400:
        raise RuntimeError(f"{label} HTTP {resp.status_code}: {data}")
    return data


def _task_succeeded(status: Any) -> bool:
    return str(status or "").lower() in {"success", "succeed", "succeeded", "completed", "done"}


class CapCutIntlClient:
    """CapCut International HTTP client for STT & TTS."""

    def __init__(self, tdid: Optional[str] = None, timeout: float = 60.0) -> None:
        self.device = _make_device(tdid)
        self.session = requests.Session()
        self.timeout = timeout

    def _post_task_json(self, path: str, body: Dict[str, Any], babi: Any = None, include_region: bool = True, appid: bool = False, label: str = "capcut_intl") -> Dict[str, Any]:
        body_text = _compact_json(body)
        query = _common_query(self.device, babi, include_region=include_region)
        url = BASE_URL + path + "?" + urlencode(query)
        headers = _base_headers(self.device, body_text, appid=appid)
        headers["sign"] = _make_sign_header(url, self.device["appvr"], headers["device-time"], self.device["tdid"])
        resp = self.session.post(url, headers=headers, data=body_text.encode("utf-8"), timeout=self.timeout)
        data = _checked_json(resp, label)
        ret = str(data.get("ret", "0"))
        if ret not in ("0", ""):
            msg = data.get("errmsg") or data.get("message") or data.get("msg") or json.dumps(data, ensure_ascii=False)[:300]
            raise RuntimeError(f"CapCut Intl {label} error (ret={ret}): {msg}")
        return data

    def _vod_signed_headers(self, method: str, url: str, body: bytes, creds: Dict[str, Any]) -> Dict[str, str]:
        amz_date, http_date = _utc_now_for_vod()
        return {
            "Authorization": _aws4_authorization(
                method, url, body,
                creds["access_key_id"], creds["secret_access_key"], creds["session_token"], amz_date,
            ),
            "Date": http_date,
            "User-Agent": f"BDFileUpload({int(time.time() * 1000)})",
            "X-Amz-Date": amz_date,
            "X-Amz-Expires": "31536000",
            "X-Amz-Security-Token": creds["session_token"],
            "accept-encoding": "identity",
            "store-country-code": self.device["loc"].lower(),
            "store-country-code-src": "did",
            "is-dispatch-us-ttp": "0",
            "is-app-region-us-ttp": "0",
            "tdid": self.device["tdid"],
            "pf": self.device["pf"],
        }

    def _upload_binary_headers(self, auth: str, crc32: str) -> Dict[str, str]:
        headers = {
            "Authorization": auth,
            "Date": _utc_now_for_vod()[1],
            "User-Agent": f"BDFileUpload({int(time.time() * 1000)})",
            "accept-encoding": "identity",
            "store-country-code": self.device["loc"].lower(),
            "store-country-code-src": "did",
            "is-dispatch-us-ttp": "0",
            "is-app-region-us-ttp": "0",
            "tdid": self.device["tdid"],
            "pf": self.device["pf"],
        }
        if crc32:
            headers["X-Upload-Content-CRC32"] = crc32
        return headers

    def upload_audio(self, file_path: str) -> Dict[str, Any]:
        with open(file_path, "rb") as fp:
            data = fp.read()
        local_md5 = hashlib.md5(data).hexdigest()
        part_crc32 = f"{binascii.crc32(data) & 0xFFFFFFFF:08x}"

        # 1. upload_sign
        sign_data = self._post_task_json(
            "/lv/v1/upload_sign",
            {"biz": "cc_pc_text_recognize", "key_version": "v5"},
            babi=None,
            include_region=False,
            appid=True,
            label="upload_sign",
        )
        creds = sign_data.get("data") or {}
        for key in ("domain", "access_key_id", "secret_access_key", "session_token", "space_name"):
            if not creds.get(key):
                raise RuntimeError(f"upload_sign missing '{key}': {sign_data}")

        # 2. ApplyUploadInner
        apply_url = f"https://{creds['domain']}/top/v1?" + urlencode(
            {
                "Action": "ApplyUploadInner",
                "SpaceName": creds["space_name"],
                "UseQuic": "false",
                "Version": "2020-11-19",
                "device_platform": "win",
            }
        )
        apply_resp = self.session.get(apply_url, headers=self._vod_signed_headers("GET", apply_url, b"", creds), timeout=60)
        apply_data = _checked_json(apply_resp, "ApplyUploadInner")
        node = apply_data["Result"]["InnerUploadAddress"]["UploadNodes"][0]
        store = node["StoreInfos"][0]
        upload_host = node["UploadHost"]
        store_uri = store["StoreUri"]
        upload_id = store["UploadID"]
        upload_auth = store["Auth"]
        vid = node.get("Vid") or (node.get("Vids") or [None])[0]

        # 3. Transfer binary
        transfer_url = f"https://{upload_host}/upload/v1/{store_uri}?" + urlencode(
            {"uploadid": upload_id, "part_number": "0", "phase": "transfer"}
        )
        transfer_resp = self.session.post(
            transfer_url, headers=self._upload_binary_headers(upload_auth, part_crc32), data=data, timeout=300
        )
        _checked_json(transfer_resp, "upload transfer")

        # 4. Finish upload
        finish_url = f"https://{upload_host}/upload/v1/{store_uri}?" + urlencode(
            {"uploadmode": "part", "phase": "finish", "uploadid": upload_id}
        )
        finish_resp = self.session.post(
            finish_url, headers=self._upload_binary_headers(upload_auth, ""), data=f"0:{part_crc32}".encode("utf-8"), timeout=60
        )
        _checked_json(finish_resp, "upload finish")

        # 5. CommitUploadInner
        commit_url = f"https://{creds['domain']}/top/v1?" + urlencode(
            {
                "Action": "CommitUploadInner",
                "SpaceName": creds["space_name"],
                "Version": "2020-11-19",
                "device_platform": "win",
            }
        )
        commit_body = _compact_json(
            {"Functions": [{"Input": {"SnapshotTime": 0.0}, "Name": "Snapshot"}], "SessionKey": node["SessionKey"]}
        )
        commit_resp = self.session.post(
            commit_url,
            headers=self._vod_signed_headers("POST", commit_url, commit_body.encode("utf-8"), creds),
            data=commit_body.encode("utf-8"),
            timeout=120,
        )
        commit_data = _checked_json(commit_resp, "CommitUploadInner")
        result = commit_data["Result"]["Results"][0]
        meta = result.get("VideoMeta") or {}
        duration_ms = int(float(meta.get("Duration") or 0) * 1000) if meta.get("Duration") is not None else 0
        return {
            "vid": result.get("Vid") or vid,
            "md5": meta.get("Md5") or local_md5,
            "duration_ms": duration_ms or 10000,
        }

    def transcribe(
        self,
        audio_path: str,
        source_lang: Optional[str] = "auto",
        on_status: Optional[Callable[[str], None]] = None,
        timeout: float = 180.0,
    ) -> List[Dict[str, Any]]:
        lang = normalize_asr_language(source_lang)
        if on_status:
            on_status(f"[CapCut Intl ASR] Uploading audio ({os.path.basename(audio_path)})...")
        up = self.upload_audio(audio_path)

        babi = {
            "feature_entrance": "editor",
            "feature_entrance_detail": "editor-elements-captions-subtitle_recognition",
            "feature_key": "subtitle_recognition",
            "scenario": "video_editor",
        }
        duration_ms = int(up["duration_ms"] or 10000)
        cap_json = {
            "adjust_endtime": 200,
            "audio": up["vid"],
            "audio_type": "vid",
            "caption_type": 0,
            "client_request_id": str(uuid.uuid4()),
            "duration": duration_ms,
            "enable_cache": True,
            "enter_from": "asr",
            "language": lang,
            "max_lines": 1,
            "md5": up["md5"],
            "pack_options": {"need_attribute": True},
            "songs_info": [{"end_time": max(0.0, float(duration_ms) - 10.334), "id": "", "start_time": 0}],
            "translation_language": "vi-VN",
            "use_translation": False,
            "words_per_line": words_per_line_for_language(lang),
        }
        body = {
            "bind_id": str(uuid.uuid4()).upper(),
            "can_queue": True,
            "enter_from": "asr",
            "tasks": [
                {
                    "context": str(uuid.uuid4()),
                    "payload": _compact_json({"cap_json": cap_json}),
                    "req_key": "cc_audio_subtitle_asr",
                    "task_version": "v3",
                }
            ],
        }
        if on_status:
            on_status(f"[CapCut Intl ASR] Submitting ASR task (lang={lang})...")
        create_res = self._post_task_json("/lv/v1/common_task/new", body, babi=babi, include_region=True, appid=False, label="create_stt_task")
        tasks = (create_res.get("data") or {}).get("tasks") or []
        if not tasks:
            raise RuntimeError(f"CapCut Intl STT returned no task: {create_res}")
        task_id = tasks[0]["id"]
        token = tasks[0]["token"]
        bind_id = tasks[0].get("bind_id") or (create_res.get("data") or {}).get("bind_id") or ""

        if on_status:
            on_status("[CapCut Intl ASR] Waiting for result...")
        time.sleep(7.0)
        deadline = time.time() + timeout
        rate_limit_hits = 0
        last_status = ""
        while time.time() < deadline:
            q_body = {
                "tasks": [
                    {
                        "bind_id": bind_id,
                        "id": task_id,
                        "req_key": "cc_audio_subtitle_asr",
                        "task_version": "v3",
                        "token": token,
                    }
                ]
            }
            try:
                q_res = self._post_task_json("/lv/v1/common_task/query", q_body, babi=None, include_region=False, appid=False, label="query_stt_task")
                rate_limit_hits = 0
            except RuntimeError as exc:
                msg = str(exc).lower()
                if "ret=3100" in msg or "rate limit" in msg:
                    rate_limit_hits += 1
                    wait_s = min(15.0, 7.0 + rate_limit_hits * 2.0)
                    if on_status:
                        on_status(f"[CapCut Intl ASR] Rate limited (ret=3100), retrying in {wait_s:.1f}s...")
                    time.sleep(wait_s)
                    continue
                raise
            q_tasks = (q_res.get("data") or {}).get("tasks") or []
            if q_tasks:
                status = q_tasks[0].get("status")
                status_str = str(status or "").strip()
                if status_str and status_str != last_status and not _task_succeeded(status):
                    last_status = status_str
                    if on_status:
                        on_status(f"[CapCut Intl ASR] Task status: {status_str}")
                if _task_succeeded(status):
                    raw_payload = q_tasks[0].get("payload", "{}")
                    payload = json.loads(raw_payload) if isinstance(raw_payload, str) else (raw_payload or {})
                    utterances = payload.get("utterances") or []
                    out: List[Dict[str, Any]] = []
                    for u in utterances:
                        txt = str(u.get("text") or "").strip()
                        if not txt:
                            continue
                        st_ms = float(u.get("start_time") or 0.0)
                        et_ms = float(u.get("end_time") or 0.0)
                        out.append(
                            {
                                "startTime": round(st_ms / 1000.0, 3),
                                "endTime": round(max(st_ms, et_ms) / 1000.0, 3),
                                "text": txt,
                            }
                        )
                    return out
                if str(status or "").lower() in ("failed", "expired", "canceled", "cancelled"):
                    raise RuntimeError(f"CapCut Intl STT task {status}: {q_res}")
            time.sleep(7.0)

        raise RuntimeError(f"CapCut Intl STT timed out after {int(timeout)}s")

    def synthesize_tts(
        self,
        text: str,
        voice_type: str,
        resource_id: str,
        out_path: str,
        timeout: float = 60.0,
    ) -> str:
        babi = {
            "feature_entrance": "editor",
            "feature_entrance_detail": "editor-feature-text_to_speech",
            "feature_key": "text_to_speech",
            "scenario": "video_editor",
        }
        ssml = (
            '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">\n'
            f'    <voice name="{_escape_xml(voice_type)}" mock_tone_info="" platform="sami" '
            f'resource_id="{_escape_xml(resource_id)}" emotion="" emotion_scale="0" style="" role="" '
            f'moyin_emotion="" is_clone_tone="false" need_subtitle_timestamp="false">\n'
            f'        <prosody rate="1.0">{_escape_xml(text)}</prosody>\n'
            f'    </voice>\n'
            '</speak>'
        )
        extra_info = _compact_json({"benefit_info": {}})
        payload = {
            "audio_format": "mp3",
            "babi_param": _compact_json(babi),
            "credit_disable": False,
            "extra_info": extra_info,
            "need_merge_voice": False,
            "need_subtitle_timestamp": False,
            "scene": "text_to_speech",
            "ssml": ssml,
            "sign": _make_tts_payload_sign(ssml, extra_info, self.device["device_id"], self.device["aid"]),
        }
        body = {
            "bind_id": str(uuid.uuid4()),
            "can_queue": True,
            "enter_from": "text_to_speech",
            "tasks": [
                {
                    "context": str(uuid.uuid4()),
                    "payload": _compact_json(payload),
                    "req_key": "sami_text_to_speech",
                    "task_version": "v3",
                }
            ],
        }
        create_res = self._post_task_json("/lv/v1/common_task/new", body, babi=babi, include_region=True, appid=True, label="create_tts_task")
        tasks = (create_res.get("data") or {}).get("tasks") or []
        if not tasks:
            raise RuntimeError(f"CapCut Intl TTS returned no task: {create_res}")
        task_id = tasks[0]["id"]
        token = tasks[0]["token"]
        bind_id = tasks[0].get("bind_id") or (create_res.get("data") or {}).get("bind_id") or ""

        time.sleep(3.0)
        deadline = time.time() + timeout
        rate_limit_hits = 0
        while time.time() < deadline:
            q_body = {
                "tasks": [
                    {
                        "bind_id": bind_id,
                        "id": task_id,
                        "req_key": "sami_text_to_speech",
                        "task_version": "v3",
                        "token": token,
                    }
                ]
            }
            try:
                q_res = self._post_task_json("/lv/v1/common_task/query", q_body, babi=None, include_region=False, appid=True, label="query_tts_task")
                rate_limit_hits = 0
            except RuntimeError as exc:
                msg = str(exc).lower()
                if "ret=3100" in msg or "rate limit" in msg:
                    rate_limit_hits += 1
                    time.sleep(min(12.0, 4.0 + rate_limit_hits * 2.0))
                    continue
                raise
            q_tasks = (q_res.get("data") or {}).get("tasks") or []
            if q_tasks:
                status = q_tasks[0].get("status")
                if _task_succeeded(status):
                    raw_payload = q_tasks[0].get("payload", "{}")
                    parsed = json.loads(raw_payload) if isinstance(raw_payload, str) else (raw_payload or {})
                    artifacts = parsed.get("audio_subtitles") or []
                    if not artifacts or not isinstance(artifacts[0], dict):
                        raise RuntimeError("CapCut Intl TTS returned no audio artifacts")
                    art = artifacts[0]
                    audio_url = next(
                        (art.get(k) for k in ("speech_url", "audio_url", "url") if isinstance(art.get(k), str) and art.get(k)),
                        None,
                    )
                    if not audio_url:
                        raise RuntimeError("CapCut Intl TTS artifact missing download URL")
                    audio_resp = self.session.get(audio_url, timeout=self.timeout, allow_redirects=True)
                    if audio_resp.status_code >= 400:
                        raise RuntimeError(f"CapCut Intl TTS download HTTP {audio_resp.status_code}")
                    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
                    Path(out_path).write_bytes(audio_resp.content)
                    if not os.path.getsize(out_path):
                        raise RuntimeError("CapCut Intl TTS downloaded empty file")
                    return out_path
                if str(status or "").lower() in ("failed", "expired", "canceled", "cancelled"):
                    raise RuntimeError(f"CapCut Intl TTS task {status}: {q_res}")
            time.sleep(3.5)

        raise RuntimeError(f"CapCut Intl TTS timed out after {int(timeout)}s")
