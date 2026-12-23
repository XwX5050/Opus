import { useLayoutEffect, useRef } from "react";
import { prefersReducedMotion } from "../motion/motionRuntime";

// The textarea and inline skill editor both size themselves to their contents.
// Animate their viewport only on a fold, not on individual edits.
export function useComposerMotion(compact: boolean) {
  const entry = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  const motion = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const viewport = entry.current!;
    // A second focus change can reverse a fold before it has settled.
    const start = motion.current?.playState === "running"
      ? viewport.getBoundingClientRect().height : height.current;
    motion.current?.cancel();
    height.current = viewport.getBoundingClientRect().height;
    if (!start || start === height.current || !viewport.animate || prefersReducedMotion()) return;
    motion.current = viewport.animate(
      [{ height: start + "px" }, { height: height.current + "px" }],
      { duration: 200, easing: "cubic-bezier(.25, 0, .2, 1)" },
    );
  }, [compact]);

  useLayoutEffect(() => {
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(([size]) => {
      if (motion.current?.playState !== "running") height.current = size.contentRect.height;
    }) : null;
    resize?.observe(entry.current!);
    return () => {
      resize?.disconnect();
      motion.current?.cancel();
    };
  }, []);

  return entry;
}
