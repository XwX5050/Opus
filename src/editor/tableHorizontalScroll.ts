export interface TableHorizontalScrollController {
  readonly sync: () => void;
  readonly destroy: () => void;
}

export const attachTableHorizontalScroll = (
  scroll: HTMLElement,
  slider: HTMLInputElement,
  { dragContent = false } = {},
): TableHorizontalScrollController => {
  let destroyed = false;
  let maximum = 0;
  let thumb = 0;
  let stopDrag: (() => void) | undefined;

  const syncPosition = () => {
    const value = Math.min(maximum, Math.max(0, scroll.scrollLeft));
    slider.value = String(value);
    if (dragContent) {
      // scrollLeft may be fractional while scrollWidth is rounded.
      scroll.toggleAttribute("data-more-left", value > 0.5);
      scroll.toggleAttribute("data-more-right", maximum - value > 0.5);
    }
    if (scroll.scrollLeft !== value) scroll.scrollLeft = value;
  };

  const sync = () => {
    if (destroyed) return;
    const viewport = scroll.clientWidth;
    const content = scroll.scrollWidth;
    maximum = viewport ? Math.max(0, content - viewport) : 0;
    slider.max = String(maximum);
    slider.hidden = maximum === 0;
    if (slider.hidden) {
      stopDrag?.();
    } else {
      // The range spans the viewport. Keep a usable grip on very wide tables
      // and a little travel when only a few pixels are out of view.
      const visibleFraction = viewport / content;
      const minTravel = Math.min(8, viewport / 2);
      thumb = Math.min(viewport - minTravel, Math.max(48, viewport * visibleFraction));
      slider.style.setProperty("--table-thumb-width", `${thumb}px`);
    }
    syncPosition();
  };

  const onInput = () => {
    scroll.scrollLeft = Number(slider.value);
    syncPosition();
  };

  // WebKit can keep :focus-visible on a range after a mouse drag.
  const clearMouseFocus = () => slider.removeAttribute("data-mouse-focus");

  // Native range dragging centers the thumb under the mouse even when grabbed
  // near one end. Keep the grip offset and leave keyboard input to the range.
  const startDrag = (event: MouseEvent) => {
    if (slider.hidden || event.button !== 0 || event.ctrlKey) return;
    const pan = event.currentTarget === scroll;
    // Option/Alt-drag and double clicks still select text in a wide chat table.
    if (pan && (event.detail > 1 || event.altKey || event.shiftKey || event.metaKey)) return;
    event.preventDefault();
    stopDrag?.();
    let origin = scroll.scrollLeft;
    let scale = -1;
    if (!pan) {
      slider.setAttribute("data-mouse-focus", "");
      slider.focus({ preventScroll: true });
      if (destroyed || slider.hidden) return;
      const rect = slider.getBoundingClientRect();
      const width = thumb * rect.width / scroll.clientWidth;
      const travel = rect.width - width;
      if (travel <= 0 || !maximum) return;
      const x = event.clientX - rect.left;
      const left = origin / maximum * travel;
      scale = maximum / travel;
      if (x < left || x > left + width) {
        scroll.scrollLeft = (x - width / 2) * scale;
        syncPosition();
        origin = scroll.scrollLeft;
      }
      // A precision drag moves at most one content pixel per mouse pixel.
      if (event.shiftKey) scale = Math.min(1, scale);
    }
    const move = (next: MouseEvent) => {
      if (!(next.buttons & 1)) return end();
      scroll.scrollLeft = origin + (next.clientX - event.clientX) * scale;
    };
    const end = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("blur", end);
      stopDrag = undefined;
    };
    // Keep dragging across the pane edge without pointer capture on WebKitGTK.
    stopDrag = end;
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    window.addEventListener("blur", end);
  };

  slider.addEventListener("mousedown", startDrag);
  slider.addEventListener("keydown", clearMouseFocus);
  slider.addEventListener("blur", clearMouseFocus);
  if (dragContent) scroll.addEventListener("mousedown", startDrag);
  slider.addEventListener("input", onInput);
  scroll.addEventListener("scroll", syncPosition, { passive: true });
  const observer = typeof ResizeObserver === "function"
    ? new ResizeObserver(sync)
    : null;
  observer?.observe(scroll);
  if (scroll.firstElementChild) observer?.observe(scroll.firstElementChild);
  sync();

  return {
    sync,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      stopDrag?.();
      observer?.disconnect();
      slider.removeEventListener("mousedown", startDrag);
      slider.removeEventListener("keydown", clearMouseFocus);
      slider.removeEventListener("blur", clearMouseFocus);
      scroll.removeEventListener("mousedown", startDrag);
      slider.removeEventListener("input", onInput);
      scroll.removeEventListener("scroll", syncPosition);
    },
  };
};
