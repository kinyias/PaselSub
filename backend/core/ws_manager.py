"""WebSocket connection manager for real-time logs and progress events."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import TYPE_CHECKING, Any, Dict, List, Optional

if TYPE_CHECKING:
    from fastapi import WebSocket
else:
    WebSocket = Any

logger = logging.getLogger("ws_manager")


class ConnectionManager:
    """Manages WebSocket connections and broadcasts logs/progress events to clients."""

    def __init__(self) -> None:
        self.active_connections: List[WebSocket] = []
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self.local_listeners: List[Any] = []

    def add_listener(self, callback: Any) -> None:
        if callback not in self.local_listeners:
            self.local_listeners.append(callback)

    def remove_listener(self, callback: Any) -> None:
        if callback in self.local_listeners:
            self.local_listeners.remove(callback)

    def _notify_local_listeners(self, data: dict) -> None:
        for cb in list(self.local_listeners):
            try:
                cb(data)
            except Exception:
                pass

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def _get_loop(self) -> Optional[asyncio.AbstractEventLoop]:
        if self._loop and self._loop.is_running():
            return self._loop
        try:
            loop = asyncio.get_running_loop()
            self._loop = loop
            return loop
        except RuntimeError:
            return self._loop

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)
        try:
            self._loop = asyncio.get_running_loop()
        except RuntimeError:
            pass
        logger.info("WebSocket connected. Total connections: %d", len(self.active_connections))

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)
            logger.info("WebSocket disconnected. Remaining connections: %d", len(self.active_connections))

    async def send_personal_message(self, message: str, websocket: WebSocket) -> None:
        try:
            await websocket.send_text(message)
        except Exception as exc:
            logger.error("Error sending websocket message: %s", exc)

    async def broadcast_json(self, data: dict) -> None:
        self._notify_local_listeners(data)
        if not self.active_connections:
            return

        message = json.dumps(data, ensure_ascii=False)
        disconnected = []
        for connection in self.active_connections:
            try:
                await connection.send_text(message)
            except Exception as exc:
                logger.warning("Failed to send to client, scheduling disconnect: %s", exc)
                disconnected.append(connection)

        for conn in disconnected:
            self.disconnect(conn)

    def broadcast_json_sync(self, data: dict) -> None:
        self._notify_local_listeners(data)
        if not self.active_connections:
            return
        loop = self._get_loop()
        if loop and loop.is_running():
            try:
                current = asyncio.get_running_loop()
                if current is loop:
                    loop.create_task(self.broadcast_json(data))
                    return
            except RuntimeError:
                pass
            asyncio.run_coroutine_threadsafe(self.broadcast_json(data), loop)

    async def broadcast_log(self, op_id: str, message: str) -> None:
        await self.broadcast_json({"type": "log", "opId": op_id, "message": message})

    def broadcast_log_sync(self, op_id: str, message: str) -> None:
        self.broadcast_json_sync({"type": "log", "opId": op_id, "message": message})

    async def broadcast_stage(self, op_id: str, stage: str, op: str = "export") -> None:
        await self.broadcast_json({"type": "progress", "op": op, "opId": op_id, "stage": stage})

    def broadcast_stage_sync(self, op_id: str, stage: str, op: str = "export") -> None:
        self.broadcast_json_sync({"type": "progress", "op": op, "opId": op_id, "stage": stage})

    async def broadcast_progress(
        self,
        op_id: str,
        pct: float,
        out_time: float = 0.0,
        fps: str = "",
        speed: str = "",
        encoder: str = "",
        stage: str = "",
    ) -> None:
        rounded_pct = round(pct, 2)
        rounded_out_time = round(out_time, 3)

        payload_export = {
            "type": "export_progress",
            "op": "export",
            "opId": op_id,
            "stage": str(stage or ""),
            "pct": rounded_pct,
            "percent": rounded_pct,
            "progress": rounded_pct,
            "outTime": rounded_out_time,
            "fps": str(fps or ""),
            "speed": str(speed or ""),
            "encoder": str(encoder or ""),
        }
        await self.broadcast_json(payload_export)

        payload_prog = dict(payload_export)
        payload_prog["type"] = "progress"
        await self.broadcast_json(payload_prog)

    def broadcast_progress_sync(
        self,
        op_id: str,
        pct: float,
        out_time: float = 0.0,
        fps: str = "",
        speed: str = "",
        encoder: str = "",
        stage: str = "",
    ) -> None:
        rounded_pct = round(pct, 2)
        rounded_out_time = round(out_time, 3)

        payload_export = {
            "type": "export_progress",
            "op": "export",
            "opId": op_id,
            "stage": str(stage or ""),
            "pct": rounded_pct,
            "percent": rounded_pct,
            "progress": rounded_pct,
            "outTime": rounded_out_time,
            "fps": str(fps or ""),
            "speed": str(speed or ""),
            "encoder": str(encoder or ""),
        }
        self.broadcast_json_sync(payload_export)

        payload_prog = dict(payload_export)
        payload_prog["type"] = "progress"
        self.broadcast_json_sync(payload_prog)

    async def broadcast_op_progress(
        self,
        op: str,
        op_id: str,
        pct: Optional[float] = None,
        done: Optional[int] = None,
        total: Optional[int] = None,
        stage: Optional[str] = None,
        message: Optional[str] = None,
        ids: Optional[List[Any]] = None,
        results: Optional[List[Any]] = None,
        **extra: Any,
    ) -> None:
        payload: Dict[str, Any] = {"type": "progress", "op": op, "opId": op_id}
        if pct is not None:
            payload["pct"] = round(float(pct), 2)
            payload["percent"] = round(float(pct), 2)
        if done is not None:
            payload["done"] = int(done)
        if total is not None:
            payload["total"] = int(total)
        if stage is not None:
            payload["stage"] = str(stage)
        if message is not None:
            payload["message"] = str(message)
        if ids is not None:
            payload["ids"] = ids
        if results is not None:
            payload["results"] = results
        payload.update(extra)
        await self.broadcast_json(payload)

    def broadcast_op_progress_sync(
        self,
        op: str,
        op_id: str,
        pct: Optional[float] = None,
        done: Optional[int] = None,
        total: Optional[int] = None,
        stage: Optional[str] = None,
        message: Optional[str] = None,
        ids: Optional[List[Any]] = None,
        results: Optional[List[Any]] = None,
        **extra: Any,
    ) -> None:
        payload: Dict[str, Any] = {"type": "progress", "op": op, "opId": op_id}
        if pct is not None:
            payload["pct"] = round(float(pct), 2)
            payload["percent"] = round(float(pct), 2)
        if done is not None:
            payload["done"] = int(done)
        if total is not None:
            payload["total"] = int(total)
        if stage is not None:
            payload["stage"] = str(stage)
        if message is not None:
            payload["message"] = str(message)
        if ids is not None:
            payload["ids"] = ids
        if results is not None:
            payload["results"] = results
        payload.update(extra)
        self.broadcast_json_sync(payload)

    async def broadcast_error(self, op_id: str, message: str) -> None:
        await self.broadcast_json({"type": "error", "opId": op_id, "message": message})

    def broadcast_error_sync(self, op_id: str, message: str) -> None:
        self.broadcast_json_sync({"type": "error", "opId": op_id, "message": message})

    async def broadcast_finished(self, op_id: str, output_file_path: str = "") -> None:
        await self.broadcast_json(
            {"type": "export_finished", "opId": op_id, "outputFilePath": output_file_path}
        )

    def broadcast_finished_sync(self, op_id: str, output_file_path: str = "") -> None:
        self.broadcast_json_sync(
            {"type": "export_finished", "opId": op_id, "outputFilePath": output_file_path}
        )


ws_manager = ConnectionManager()
