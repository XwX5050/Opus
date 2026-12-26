import { useLayoutEffect, useRef, type RefObject } from "react";
import { MAX_LIST_MOTION_TARGETS } from "../motion/motionConfig";
import type { VisibleTreeRow } from "./treeReducer";

type Rows = readonly VisibleTreeRow[];

/** Only a user toggle starts motion. A listing can arrive several renders
 * after the toggle, or in several batches when opening the entire tree. */
export function useTreeMotion(
  rows: Rows,
  elements: RefObject<Map<string, HTMLLIElement>>,
  visible: boolean,
  loading: boolean,
) {
  const previous = useRef<Rows | null>(null);
  const playing = useRef(new Set<Animation>());

  function stop() {
    previous.current = null;
    for (const animation of playing.current) animation.cancel();
    playing.current.clear();
  }

  useLayoutEffect(() => stop, [visible]);
  useLayoutEffect(() => {
    const before = previous.current;
    if (!before || !visible) return;
    previous.current = loading ? rows : null;
    if (rows.length === before.length || !rows.length) return;
    const first = elements.current.get(rows[0].entry.path);
    const list = first?.parentElement;
    if (!list || !first.offsetHeight) return;
    const height = first.offsetHeight;
    const start = Math.floor(list.scrollTop / height);
    const end = start + MAX_LIST_MOTION_TARGETS;
    const play = (element: HTMLElement, frames: Keyframe[]) => {
      if (playing.current.size >= MAX_LIST_MOTION_TARGETS) return;
      const animation = element.animate(frames, { duration: 190, easing: "cubic-bezier(.22,.65,.26,1)" });
      playing.current.add(animation);
      animation.onfinish = animation.oncancel = () => playing.current.delete(animation);
    };

    // The flat tree keeps one tab stop. Children leave the DOM immediately
    // on collapse, so shrink their former space on the surviving parent.
    const old = before.slice(start, end);
    if (rows.length < before.length) {
      let removed = 0;
      for (const { entry } of old.reverse()) {
        const element = elements.current.get(entry.path);
        if (!element) {
          removed++;
        } else if (removed > 0) {
          play(element, [{ marginBottom: removed * height + "px" }, { marginBottom: "0px" }]);
          removed = 0;
        }
      }
    } else {
      const present = new Set(old.map(row => row.entry.path));
      for (const { entry, depth } of rows.slice(start, end)) {
        if (depth === 1 || present.has(entry.path)) continue;
        const element = elements.current.get(entry.path);
        if (!element) continue;
        // Growing only the first few rows of a long branch briefly exposes
        // unrelated rows from below the viewport. Keep its layout stable.
        if (rows.length > end) {
          play(element, [{ opacity: 0 }, { opacity: 1 }]);
        } else {
          play(element, [
            { height: "0px", opacity: 0, overflow: "hidden" },
            { opacity: 0, offset: .4 },
            { height: height + "px", opacity: 1, overflow: "hidden" },
          ]);
        }
      }
    }
  }, [rows, visible, loading, elements]);

  return () => {
    stop();
    if (visible && typeof Element.prototype.animate === "function" &&
        !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      previous.current = rows;
    }
  };
}
