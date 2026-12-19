import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { Frame } from "./deck";
import type { DetailState } from "./DetailView";
import type { Ink } from "./InkLayer";

export interface AudienceFrame {
  frame: Frame;
  documentPath: string | null;
  fontSize: number;
  fontFamily: string;
  width: number;
  height: number;
  dark: boolean;
  detail: DetailState | null;
  light: boolean;
}

type Packet =
  | { type: "frame"; value: AudienceFrame }
  | { type: "ink"; value: Ink }
  | { type: "scroll"; value: number };

const eventName = "presentation-display";
const ready = "audience-ready";
const closed = "audience-closed";

export function useAudience(display: AudienceFrame) {
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const latest = useRef(display);
  latest.current = display;
  const peer = useRef<Window | null>(null);
  const active = useRef(false);
  const ink = useRef<Ink>({ paths: [] });
  const scroll = useRef(0);
  const cleanup = useRef<(() => void) | null>(null);
  const send = useCallback((packet: Packet) => {
    if (!active.current) return;
    if (isTauri()) {
      void emitTo("audience", eventName, packet).catch(() => setError("观众窗口同步失败，请重新打开。"));
    } else {
      peer.current?.postMessage(packet, location.origin);
    }
  }, []);

  const disconnect = useCallback(() => {
    const dispose = cleanup.current;
    cleanup.current = null;
    active.current = false;
    dispose?.();
    setConnected(false);
  }, []);

  const toggle = async () => {
    if (cleanup.current) {
      disconnect();
      return;
    }
    let disposed = false;
    const stops: (() => void)[] = [];
    setError("");
    setConnected(true);
    const onReady = () => {
      if (disposed) return;
      active.current = true;
      send({ type: "frame", value: latest.current });
      send({ type: "scroll", value: scroll.current });
      send({ type: "ink", value: ink.current });
    };
    const stop = () => {
      disposed = true;
      for (const dispose of stops) dispose();
    };
    cleanup.current = stop;
    try {
      if (isTauri()) {
        for (const [event, action] of [[ready, onReady], [closed, disconnect]] as const) {
          const unlisten = await listen(event, action, { target: "main" });
          if (disposed) { unlisten(); return; }
          stops.push(unlisten);
        }
        const opened = invoke("show_audience", { visible: true });
        stops.push(() => {
          void opened.then(() => invoke("show_audience", { visible: false })).catch(() => {});
        });
        await opened;
      } else {
        // The browser shell uses an origin- and window-bound handshake.
        const target = window.open("?opus-audience=1", "_blank", "popup,width=1000,height=680");
        if (!target) throw new Error("Popup blocked");
        peer.current = target;
        const handle = (event: MessageEvent) => {
          if (event.origin !== location.origin || event.source !== target) return;
          if (event.data === ready) onReady();
        };
        window.addEventListener("message", handle);
        const timer = window.setInterval(() => { if (target.closed) disconnect(); }, 500);
        stops.push(() => {
          window.clearInterval(timer);
          window.removeEventListener("message", handle);
          target.close();
          peer.current = null;
        });
      }
    } catch {
      if (disposed) return;
      disconnect();
      setError("无法打开观众窗口，请检查显示器或窗口权限。");
    }
  };

  useEffect(() => {
    window.addEventListener("pagehide", disconnect);
    return () => {
      window.removeEventListener("pagehide", disconnect);
      active.current = false;
      cleanup.current?.();
      cleanup.current = null;
    };
  }, [disconnect]);
  useEffect(() => {
    send({ type: "frame", value: display });
  }, [display, send]);

  return {
    connected, toggle, error, dismiss: () => setError(""),
    draw(value: Ink) {
      ink.current = value;
      send({ type: "ink", value });
    },
    scrollTo(value: number) {
      scroll.current = value;
      send({ type: "scroll", value });
    },
  };
}

export function subscribeToPresenter(update: (packet: Packet) => void) {
  if (isTauri()) {
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<Packet>(eventName, event => update(event.payload), { target: "audience" })
      .then(unlisten => {
        if (disposed) { unlisten(); return; }
        stop = unlisten;
        return invoke("audience_ready");
      }).catch(() => {});
    return () => { disposed = true; stop?.(); };
  }
  const owner = window.opener;
  const listenBrowser = (event: MessageEvent) => {
    if (owner && event.origin === location.origin && event.source === owner) update(event.data);
  };
  window.addEventListener("message", listenBrowser);
  owner?.postMessage(ready, location.origin);
  return () => window.removeEventListener("message", listenBrowser);
}
