import { useEffect, useRef, useState } from 'react';
import { buildWsUrl } from './api';
import type { WsEvent } from './types';

export function useBackendWs(onEvent: (evt: WsEvent) => void) {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let pingTimer: number | undefined;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      try {
        ws = new WebSocket(buildWsUrl());
      } catch {
        timer = window.setTimeout(connect, 3000);
        return;
      }
      ws.onopen = () => {
        setConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send('ping');
          }
        }, 20000);
      };
      ws.onmessage = (msg) => {
        if (msg.data === 'pong') return;
        try {
          const parsed = JSON.parse(msg.data) as WsEvent;
          handlerRef.current(parsed);
        } catch {
          // ignore non-JSON frames
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (pingTimer) window.clearInterval(pingTimer);
        if (!disposed) {
          timer = window.setTimeout(connect, 2500);
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      if (pingTimer) window.clearInterval(pingTimer);
      ws?.close();
    };
  }, []);

  return connected;
}
