"""Sliding window rate limiter & HTTP retry helper (converted from module `qn`).

Ezmax-specific limiter singletons/constants are excluded per user request.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable


class SlidingWindowRateLimiter:
    def __init__(self, limit: int, window_ms: int) -> None:
        self.limit = limit
        self.window_sec = window_ms / 1000.0
        self.stamps: list[float] = []
        self._lock = threading.Lock()

    def acquire(self) -> None:
        while True:
            with self._lock:
                now = time.monotonic()
                while self.stamps and now - self.stamps[0] >= self.window_sec:
                    self.stamps.pop(0)
                if len(self.stamps) < self.limit:
                    self.stamps.append(now)
                    return
                wait_sec = self.stamps[0] + self.window_sec - now
            time.sleep(max(wait_sec, 0.025))


class _RateLimitedClient:
    def __init__(
        self,
        http_client: Any,
        limiter: SlidingWindowRateLimiter,
        max_retries: int = 10,
        retry_delay_ms: int = 10_000,
        on_retry: Callable[[int, int], None] | None = None,
        sleep_fn: Callable[[float], None] | None = None,
    ) -> None:
        self._http = http_client
        self._limiter = limiter
        self._max_retries = max_retries
        self._retry_delay_sec = retry_delay_ms / 1000.0
        self._on_retry = on_retry
        self._sleep = sleep_fn or time.sleep

    def post(self, *args: Any, **kwargs: Any) -> Any:
        attempt = 0
        while True:
            self._limiter.acquire()
            try:
                return self._http.post(*args, **kwargs)
            except Exception as err:
                status = getattr(getattr(err, "response", None), "status_code", None)
                if status is None:
                    status = getattr(getattr(err, "response", None), "status", None)
                if status != 429 or attempt >= self._max_retries:
                    raise
                attempt += 1
                if self._on_retry:
                    self._on_retry(attempt, self._max_retries)
                self._sleep(self._retry_delay_sec)


def rate_limited_http(
    http_client: Any,
    limiter: SlidingWindowRateLimiter,
    opts: dict[str, Any] | None = None,
) -> _RateLimitedClient:
    options = opts or {}
    return _RateLimitedClient(
        http_client,
        limiter,
        max_retries=options.get("maxRetries", 10),
        retry_delay_ms=options.get("retryDelayMs", 10_000),
        on_retry=options.get("onRetry"),
        sleep_fn=options.get("sleepFn"),
    )
