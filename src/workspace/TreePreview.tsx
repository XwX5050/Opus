import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { DocumentPort, WorkspaceRoot } from "../document/DocumentPort";
import { normalizePathKey } from "../document/documentReducer";
import { isReferencePath } from "../document/referencePath";
import type { DocumentSnapshot } from "../document/types";
import { platformOf, relativeTo } from "./treeReducer";
import "./treePreview.css";

interface Props {
  host: RefObject<HTMLDivElement | null>;
  root: WorkspaceRoot;
  port: DocumentPort;
  visible: boolean;
  documents: () => readonly DocumentSnapshot[];
}

interface Preview {
  row: HTMLElement;
  workspace: string;
  title?: string;
  text: string;
  quote?: boolean;
}

function excerpt(text: string, name: string) {
  // Limit work before trimming or matching, even for a very large open buffer.
  const start = text.slice(0, 1200).replace(/[\uD800-\uDBFF]$/, "").trim();
  const heading = /^#{1,6}[ \t]+([^\r\n]+)/.exec(start);
  const title = heading?.[1].trim() || name.replace(/\.(md|markdown)$/i, "");
  const body = start.slice(heading?.[0].length ?? 0).trim();
  const quote = body.startsWith(">");
  return {
    title,
    quote,
    text: !start ? "空白笔记" : quote ? body.replace(/^> ?/gm, "") : body,
  };
}

export default function TreePreview({ host, root, port, visible, documents }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const currentDocuments = useEffectEvent(documents);
  useEffect(() => {
    const tree = host.current;
    if (!visible || !tree) return;
    const platform = platformOf(root.path);
    let hovered: HTMLElement | null = null;
    let stop: (() => void) | undefined;

    const dismiss = () => {
      stop?.();
      stop = undefined;
    };
    const leave = () => {
      dismiss();
      hovered = null;
    };
    const start = (row: HTMLElement, modified: boolean) => {
      const folder = row.hasAttribute("aria-expanded");
      if (stop || (!folder && !modified) || row.querySelector("input")) return;
      const path = row.dataset.entryPath!;
      const relative = relativeTo(root.path, path);
      if (!relative || (folder
        ? relative.split("/").some(part => !part || part.startsWith("."))
        : !isReferencePath(relative))) return;

      let cancelled = false;
      const current = () => !cancelled && tree.contains(row) && row.dataset.entryPath === path &&
        row.hasAttribute("aria-expanded") === folder &&
        !row.closest("[hidden], [inert], [aria-hidden=true]") && !row.querySelector("input");
      const load = async () => {
        if (!current()) return;
        if (folder) {
          const children = await port.listDirectory(root.path, relative);
          if (!current()) return;
          let files = 0;
          let folders = 0;
          for (const child of children) {
            if (child.isDirectory) folders++;
            else if (/\.(md|markdown)$/i.test(child.name)) files++;
          }
          setPreview({ row, workspace: root.path, text: files + " 个文件，" + folders + " 个文件夹" });
          return;
        }
        const key = normalizePathKey(path, platform);
        const buffer = () => currentDocuments().find(doc =>
          doc.path && doc.status !== "missing" && normalizePathKey(doc.path, platform) === key,
        )?.text;
        let text = buffer();
        if (text === undefined) {
          const saved = await port.readReference(root.path, relative, { preview: true });
          if (!current()) return;
          // The note may have opened and changed while the port was reading.
          text = buffer() ?? saved;
        }
        setPreview({ row, workspace: root.path, ...excerpt(text, relative.split("/").at(-1)!) });
      };

      if (!folder) row.dataset.previewActive = "true";
      const timer = window.setTimeout(() => {
        void load().catch(() => {
          // A deleted or inaccessible entry must not surface a native path.
          if (current()) dismiss();
        });
      }, folder ? 650 : 260);
      const observer = new MutationObserver(() => { if (!current()) leave(); });
      observer.observe(tree, {
        childList: true, subtree: true,
        attributeFilter: ["data-entry-path", "aria-expanded", "hidden", "inert", "aria-hidden"],
      });
      stop = () => {
        cancelled = true;
        observer.disconnect();
        window.clearTimeout(timer);
        delete row.dataset.previewActive;
        setPreview(null);
      };
    };

    const controller = new AbortController();
    const { signal } = controller;
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch" || event.buttons || !(event.target instanceof Element)) return;
      const row = event.target.closest<HTMLElement>(".file-tree-row[data-entry-path]");
      if (row !== hovered) leave();
      hovered = row;
      if (row) start(row, event.metaKey || event.ctrlKey);
    };
    tree.addEventListener("pointerover", over, { signal });
    tree.addEventListener("pointerout", event => {
      if (!(event.relatedTarget instanceof Node) || !hovered?.contains(event.relatedTarget)) leave();
    }, { signal });
    window.addEventListener("keydown", event => {
      if (!hovered || event.repeat) return;
      if (event.key === "Meta" || event.key === "Control") start(hovered, true);
      else leave();
    }, { signal, capture: true });
    window.addEventListener("keyup", event => {
      if ((event.key === "Meta" || event.key === "Control") && !event.ctrlKey && !event.metaKey &&
          !hovered?.hasAttribute("aria-expanded")) dismiss();
    }, { signal, capture: true });
    for (const event of ["pointerdown", "pointercancel", "scroll", "resize", "blur"]) {
      window.addEventListener(event, leave, { signal, capture: true });
    }
    document.addEventListener("visibilitychange", leave, { signal });
    return () => {
      controller.abort();
      leave();
    };
  }, [host, root.path, port, visible]);

  return visible && preview?.workspace === root.path && <TreeTooltip preview={preview} />;
}

function TreeTooltip({ preview }: { preview: Preview }) {
  const { row, title, text, quote } = preview;
  const tip = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const element = tip.current!;
    const rect = row.getBoundingClientRect();
    const gap = 8;
    const { innerWidth, innerHeight } = window;
    const body = element.querySelector("div");
    if (body?.offsetHeight) {
      // Keep whole lines on the roomier side of the row, even in a short window.
      const style = getComputedStyle(element);
      const room = Math.max(rect.top, innerHeight - rect.bottom) - gap * 2;
      const limit = Math.min(room, parseFloat(style.maxHeight));
      const free = limit - body.offsetTop - parseFloat(style.paddingBottom) - 2;
      const lines = Math.floor(free / parseFloat(getComputedStyle(body).lineHeight));
      if (lines < 1) body.style.display = "none";
      else if (lines < 9) body.style.webkitLineClamp = String(lines);
    }
    const { offsetWidth: width, offsetHeight: height } = element;
    let left = rect.left;
    let top = rect.bottom + gap;
    if (!title && rect.right + width + 2 * gap <= innerWidth) {
      left = rect.right + gap;
      top = rect.top + (rect.height - height) / 2;
      element.dataset.side = "right";
    } else if (top + height > innerHeight - gap && rect.top > innerHeight - rect.bottom) {
      top = rect.top - height - gap;
    }
    element.style.left = Math.max(gap, Math.min(left, innerWidth - width - gap)) + "px";
    element.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + "px";
    const previous = row.getAttribute("aria-describedby");
    row.setAttribute("aria-describedby", previous ? previous + " " + id : id);
    return () => {
      if (previous) row.setAttribute("aria-describedby", previous);
      else row.removeAttribute("aria-describedby");
    };
  }, [id, row, title]);

  return createPortal(
    <div ref={tip} id={id} role="tooltip" className={title ? "tree-note-preview" : "tree-folder-tip"}>
      {title ? <>
        <strong>{title}</strong>
        {text && <div data-quote={quote}>{text}</div>}
      </> : text}
    </div>,
    row.closest(".app-background") ?? document.body,
  );
}
