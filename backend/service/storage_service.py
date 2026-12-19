"""Client service for storage.to REST API (single <=50MB & multipart >50MB)."""

from __future__ import annotations

import mimetypes
import os
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Union

import requests

STORAGE_TO_API_BASE = "https://storage.to/api"


def get_token_storage_path() -> Path:
    config_dir = Path.home() / ".config" / "storageto"
    try:
        config_dir.mkdir(parents=True, exist_ok=True)
        return config_dir / "token"
    except Exception:
        fallback_dir = Path(__file__).resolve().parent / ".storage_to"
        fallback_dir.mkdir(parents=True, exist_ok=True)
        return fallback_dir / "visitor_token"


def get_or_create_visitor_token() -> str:
    env_token = os.getenv("STORAGE_TO_VISITOR_TOKEN", "").strip()
    if env_token:
        return env_token
    token_file = get_token_storage_path()
    if token_file.exists():
        try:
            token = token_file.read_text(encoding="utf-8").strip()
            if token:
                return token
        except Exception:
            pass
    new_token = uuid.uuid4().hex
    try:
        token_file.write_text(new_token, encoding="utf-8")
    except Exception:
        pass
    return new_token


def guess_content_type(file_path: Union[str, Path]) -> str:
    path = Path(file_path)
    ext = path.suffix.lower()
    custom_types = {
        ".mp4": "video/mp4",
        ".mkv": "video/x-matroska",
        ".ts": "video/mp2t",
        ".mov": "video/quicktime",
        ".srt": "text/plain",
        ".ass": "text/plain",
        ".vtt": "text/vtt",
        ".json": "application/json",
        ".txt": "text/plain",
    }
    if ext in custom_types:
        return custom_types[ext]
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or "application/octet-stream"


def _build_auth_headers(
    visitor_token: str,
    api_token: Optional[str] = None,
    owner_token: Optional[str] = None,
) -> Dict[str, str]:
    headers = {"Content-Type": "application/json", "X-Visitor-Token": visitor_token}
    if api_token:
        headers["Authorization"] = f"Bearer {api_token}"
        if owner_token:
            headers["X-Owner-Token"] = owner_token
    elif owner_token:
        headers["Authorization"] = f"Owner {owner_token}"
    return headers


def upload_file_to_storage_to(
    file_path: Union[str, Path],
    api_token: Optional[str] = None,
    on_progress: Optional[Callable[[float, str], None]] = None,
    timeout: int = 60,
) -> Dict[str, Any]:
    path = Path(file_path).resolve()
    if not path.exists() or not path.is_file():
        raise FileNotFoundError(f"Tệp không tồn tại: {path}")

    file_size = path.stat().st_size
    if file_size == 0:
        raise ValueError(f"Tệp rỗng (0 bytes): {path}")

    filename = path.name
    content_type = guess_content_type(path)
    visitor_token = get_or_create_visitor_token()
    api_token = api_token or os.getenv("STORAGE_TO_API_TOKEN")

    def _notify(pct: float, msg: str) -> None:
        if on_progress:
            try:
                on_progress(min(100.0, max(0.0, pct)), msg)
            except Exception:
                pass

    _notify(2.0, "Đang khởi tạo upload lên storage.to...")
    init_resp = requests.post(
        f"{STORAGE_TO_API_BASE}/upload/init",
        headers=_build_auth_headers(visitor_token, api_token=api_token),
        json={"filename": filename, "content_type": content_type, "size": file_size},
        timeout=timeout,
    )
    if init_resp.status_code not in (200, 201):
        raise RuntimeError(f"storage.to /upload/init thất bại: HTTP {init_resp.status_code}: {init_resp.text[:300]}")
    init_res = init_resp.json()

    upload_type = init_res.get("type", "single")
    r2_key = init_res.get("r2_key")
    if not r2_key:
        raise RuntimeError(f"Phản hồi từ storage.to thiếu r2_key: {init_res}")

    def _confirm(owner_tok: str | None = None) -> Dict[str, Any]:
        conf_resp = requests.post(
            f"{STORAGE_TO_API_BASE}/upload/confirm",
            headers=_build_auth_headers(visitor_token, api_token=api_token, owner_token=owner_tok),
            json={"filename": filename, "size": file_size, "content_type": content_type, "r2_key": r2_key},
            timeout=timeout,
        )
        if conf_resp.status_code not in (200, 201):
            raise RuntimeError(f"storage.to /upload/confirm thất bại: HTTP {conf_resp.status_code}: {conf_resp.text[:300]}")
        return conf_resp.json()

    if upload_type == "single":
        upload_url = init_res.get("upload_url")
        if not upload_url:
            raise RuntimeError(f"Phản hồi storage.to thiếu upload_url: {init_res}")
        _notify(10.0, "Đang tải dữ liệu trực tiếp lên máy chủ lưu trữ...")
        with open(path, "rb") as f:
            put_resp = requests.put(
                upload_url, data=f, headers={"Content-Type": content_type}, timeout=max(timeout, 300)
            )
        if put_resp.status_code not in (200, 201, 204):
            raise RuntimeError(f"PUT file lên R2 thất bại: HTTP {put_resp.status_code}")
        _notify(90.0, "Đang xác nhận hoàn tất tải lên...")
        conf_res = _confirm()
        file_info = conf_res.get("file") or {}
        _notify(100.0, "Tải lên storage.to thành công!")
        return {
            "success": True,
            "url": file_info.get("url") or f"https://storage.to/{file_info.get('id', '')}",
            "id": file_info.get("id"),
            "filename": file_info.get("filename", filename),
            "size": file_info.get("size", file_size),
            "human_size": file_info.get("human_size", ""),
            "expires_at": file_info.get("expires_at", ""),
            "owner_token": conf_res.get("owner_token") or init_res.get("owner_token"),
        }

    upload_id = init_res.get("upload_id")
    part_size = int(init_res.get("part_size") or 33_554_432)
    total_parts = int(init_res.get("total_parts") or ((file_size + part_size - 1) // part_size))
    initial_urls = init_res.get("initial_urls") or {}
    owner_token = init_res.get("owner_token", "")
    uploaded_parts: List[Dict[str, Any]] = []

    try:
        with open(path, "rb") as f:
            for part_num in range(1, total_parts + 1):
                _notify(10.0 + ((part_num - 1) / total_parts) * 75.0, f"Đang tải lên phần {part_num}/{total_parts}...")
                part_url = initial_urls.get(str(part_num))
                if not part_url:
                    p_resp = requests.post(
                        f"{STORAGE_TO_API_BASE}/upload/parts",
                        headers=_build_auth_headers(visitor_token, api_token=api_token, owner_token=owner_token),
                        json={"upload_id": upload_id, "part_numbers": [part_num]},
                        timeout=timeout,
                    )
                    if p_resp.status_code not in (200, 201):
                        raise RuntimeError(f"Lấy part URL #{part_num} thất bại: {p_resp.text[:200]}")
                    for item in p_resp.json().get("part_urls") or []:
                        if item.get("partNumber") == part_num:
                            part_url = item.get("url")
                            break
                    if not part_url:
                        raise RuntimeError(f"Không nhận được URL cho part #{part_num}")

                chunk_bytes = f.read(part_size)
                if not chunk_bytes:
                    break
                etag = None
                for attempt in range(1, 4):
                    try:
                        put_chunk = requests.put(
                            part_url,
                            data=chunk_bytes,
                            headers={"Content-Type": "application/octet-stream"},
                            timeout=max(timeout, 300),
                        )
                        if put_chunk.status_code in (200, 201, 204):
                            raw_etag = put_chunk.headers.get("ETag") or put_chunk.headers.get("etag")
                            etag = raw_etag.strip() if raw_etag else None
                            break
                    except Exception:
                        if attempt >= 3:
                            raise
                        time.sleep(1.5)
                uploaded_parts.append({"partNumber": part_num, "etag": etag or f'"{uuid.uuid4().hex}"'})

        _notify(88.0, "Đang hoàn tất tải lên đa phần...")
        comp_resp = requests.post(
            f"{STORAGE_TO_API_BASE}/upload/complete-multipart",
            headers=_build_auth_headers(visitor_token, api_token=api_token, owner_token=owner_token),
            json={"upload_id": upload_id, "parts": uploaded_parts},
            timeout=timeout,
        )
        if comp_resp.status_code not in (200, 201):
            raise RuntimeError(f"Complete multipart thất bại: {comp_resp.text[:300]}")
        _notify(93.0, "Đang xác nhận hoàn tất tải lên...")
        conf_res = _confirm(owner_tok=owner_token)
        file_info = conf_res.get("file") or {}
        _notify(100.0, "Tải lên storage.to thành công!")
        return {
            "success": True,
            "url": file_info.get("url") or f"https://storage.to/{file_info.get('id', '')}",
            "id": file_info.get("id"),
            "filename": file_info.get("filename", filename),
            "size": file_info.get("size", file_size),
            "human_size": file_info.get("human_size", ""),
            "expires_at": file_info.get("expires_at", ""),
            "owner_token": conf_res.get("owner_token") or owner_token,
        }
    except Exception as exc:
        try:
            requests.post(
                f"{STORAGE_TO_API_BASE}/upload/abort",
                headers=_build_auth_headers(visitor_token, api_token=api_token, owner_token=owner_token),
                json={"upload_id": upload_id},
                timeout=10,
            )
        except Exception:
            pass
        raise RuntimeError(f"Lỗi khi tải lên storage.to (Multipart): {exc}") from exc
