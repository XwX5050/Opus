import { useEffect, useMemo, useState } from "react";
import { prepareEditions, type Editions, type PresentationSource } from "./presentationSource";

const WORKER_THRESHOLD = 128 * 1024;

/** Keep document-wide planning off the UI thread for longer notes. A
 * replacement or exit also cancels the old document's parse. */
export function useEditions({ markdown, translation, selection }: PresentationSource) {
  const job = useMemo(() => {
    const source = { markdown, translation, selection };
    return typeof Worker !== "undefined" &&
      markdown.length + (translation?.length ?? 0) >= WORKER_THRESHOLD
      ? { source, editions: null } : { source, editions: prepareEditions(source) };
  }, [markdown, translation, selection]);
  const [result, setResult] = useState<{ source: PresentationSource; editions: Editions }>();
  useEffect(() => {
    if (job.editions) return;
    const { source } = job;
    let worker: Worker | undefined;
    let disposed = false;
    const finish = (editions: Editions) => {
      worker?.terminate();
      if (!disposed) setResult({ source, editions });
    };
    try {
      worker = new Worker(new URL("./deck.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<Editions>) => finish(data);
      worker.onerror = () => {
        if (!disposed) finish(prepareEditions(source));
      };
      worker.postMessage(source);
    } catch {
      finish(prepareEditions(source));
    }
    return () => {
      disposed = true;
      worker?.terminate();
    };
  }, [job]);
  return job.editions ?? (result?.source === job.source ? result.editions : null);
}
