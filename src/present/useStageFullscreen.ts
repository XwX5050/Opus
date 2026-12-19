import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";

const native = () => "__TAURI_INTERNALS__" in window;

async function current(): Promise<boolean> {
  return native() ? getCurrentWindow().isFullscreen() : !!document.fullscreenElement;
}

async function set(enabled: boolean) {
  if (native()) await getCurrentWindow().setFullscreen(enabled);
  else if (enabled) await document.documentElement.requestFullscreen?.();
  else if (document.fullscreenElement) await document.exitFullscreen?.();
}

/** Restore the original window state, including an already-fullscreen
 * editor. The overlay also works in WebViews without fullscreen support. */
export function useStageFullscreen() {
  const [fullscreen, setFullscreen] = useState(false);
  const pending = useRef(Promise.resolve());
  const alive = useRef(false);
  useEffect(() => {
    let disposed = false;
    alive.current = true;
    let before: boolean | undefined;
    const refresh = () => {
      void current().then(value => { if (!disposed) setFullscreen(value); }).catch(() => {});
    };
    pending.current = pending.current.then(async () => {
      if (disposed) return;
      before = await current();
      if (disposed) return;
      if (!before) await set(true);
      refresh();
    }).catch(() => {});
    document.addEventListener("fullscreenchange", refresh);
    window.addEventListener("resize", refresh);
    return () => {
      disposed = true;
      alive.current = false;
      document.removeEventListener("fullscreenchange", refresh);
      window.removeEventListener("resize", refresh);
      pending.current = pending.current.then(async () => {
        if (before !== undefined && await current() !== before) await set(before);
      }).catch(() => {});
    };
  }, []);

  const toggleFullscreen = () => {
    pending.current = pending.current.then(async () => {
      if (!alive.current) return;
      const prev = await current();
      await set(!prev);
      if (alive.current) setFullscreen(!prev);
    }).catch(() => {});
  };
  return { fullscreen, toggleFullscreen };
}
