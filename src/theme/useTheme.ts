import { useEffect, useLayoutEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { detectPathPlatform } from "../document/platform";
import { accentTokens, normalizeAccentColor } from "./accent";
import {
  fontFamilyStack,
  resolveTheme,
  type EditorPreferences,
  type ResolvedTheme,
  type ThemePreference,
} from "./preferences";

const query = (media: string): MediaQueryList | null =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(media)
    : null;

const systemDark = () => query("(prefers-color-scheme: dark)");

/**
 * Applies the chosen theme and editor preferences to the document root:
 * `data-theme` drives the token cascade and the editor preferences are
 * published as CSS custom properties. Preferences are applied as root
 * variables only — they are never written into Markdown documents.
 *
 * First-paint behavior: the persisted theme arrives asynchronously with the
 * session, so the first frame always uses the dark default (the document
 * background is consistent — nothing partially themed is painted). The DOM
 * mutation runs in `useLayoutEffect`, i.e. synchronously before the browser
 * paints the frame in which React learned the theme, so the dark→light
 * transition is a single full flip bounded by the session-read latency
 * rather than a progressive repaint.
 *
 * Reduced motion needs no JS: app.css disables nonessential transitions via
 * `@media (prefers-reduced-motion: reduce)`.
 *
 * Without `matchMedia` (older WebViews, jsdom) the hook degrades to dark,
 * matching the app default.
 */
export function useTheme(
  preference: ThemePreference,
  editorPreferences: EditorPreferences,
  accentColor?: string,
): ResolvedTheme {
  // Dark-by-default initial state matches the app default so the first paint
  // is consistent even before the media query is read.
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => systemDark()?.matches ?? true,
  );
  const resolved = resolveTheme(preference, systemPrefersDark);

  useEffect(() => {
    const media = systemDark();
    if (!media) return;
    const onChange = (event: MediaQueryListEvent) =>
      setSystemPrefersDark(event.matches);
    setSystemPrefersDark(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolved;

    // Inside the Tauri webview on macOS, keep the native window background
    // in sync with the resolved canvas color: WKWebView repaints lag behind
    // live window resizes, so a mismatched NSWindow background would flash
    // along the resized edge. Linux has no native chrome left to theme (the
    // window is undecorated and no menu bar is installed), so the command
    // exists on macOS only. `--canvas` is read after `data-theme` is applied
    // so it reflects the resolved theme; this is a no-op in the browser, the
    // dev demo, and jsdom tests. This lives in its own effect so unrelated
    // editor-preference changes never re-sync the native window.
    if (
      "__TAURI_INTERNALS__" in window &&
      detectPathPlatform() === "macos"
    ) {
      const canvas = getComputedStyle(document.documentElement)
        .getPropertyValue("--canvas")
        .trim();
      if (canvas) {
        void invoke("set_window_background", { color: canvas }).catch(() => {
          // Background sync must never affect theming.
        });
      }
    }
  }, [resolved]);

  useLayoutEffect(() => {
    const seed = normalizeAccentColor(accentColor);
    if (!seed) return;
    const style = document.documentElement.style;
    const tokens = accentTokens(seed, resolved);
    for (const [name, value] of Object.entries(tokens)) style.setProperty(name, value);
    return () => {
      for (const name of Object.keys(tokens)) style.removeProperty(name);
    };
  }, [resolved, accentColor]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty(
      "--editor-body-size",
      `${editorPreferences.bodySizePx}px`,
    );
    root.style.setProperty(
      "--editor-line-height",
      String(editorPreferences.lineHeight),
    );
    root.style.setProperty(
      "--editor-content-width",
      `${editorPreferences.contentWidthPx}px`,
    );
    if (editorPreferences.contentWidthPinned) {
      root.dataset.editorWidthMode = "fixed";
    } else {
      delete root.dataset.editorWidthMode;
    }
    root.style.setProperty(
      "--editor-body-font",
      fontFamilyStack(editorPreferences.fontFamily),
    );
  }, [editorPreferences]);

  return resolved;
}
