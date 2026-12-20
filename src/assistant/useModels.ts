import { useLayoutEffect, useRef, useState } from "react";
import type { DocumentPort } from "../document/DocumentPort";
import type { AssistantPreferences, ModelCatalog, ModelChoice, ModelOption, Provider } from "./types";

function choiceFor(model: ModelOption, saved?: ModelChoice): ModelChoice {
  const wanted = saved?.model === model.id ? saved.effort : undefined;
  const effort = model.efforts.find(e => e.id === wanted)?.id ??
    model.efforts.find(e => e.id === model.defaultEffort)?.id;
  return { model: model.id, ...(effort && { effort }) };
}

interface Lookup {
  provider: Provider;
  pending?: string;
  failed?: "list" | "switch";
}

// The model cache belongs to this window. Only explicit choices persist.
// A settings change never makes an old response authoritative for a new CLI.
export function useModels(
  port: DocumentPort, enabled: boolean, preferences: AssistantPreferences, onChoice: (choice: ModelChoice) => void,
) {
  const { provider, selections } = preferences;
  const saved = selections?.[provider];
  const cache = useRef(new Map<Provider, ModelCatalog>());
  const inflight = useRef<AbortController | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [fast, setFast] = useState(false);
  const state = lookup?.provider === provider ? lookup : null;
  const catalog = cache.current.get(provider);
  const options = catalog?.models ?? [];
  const actual = options.find(m => m.id === saved?.model && !m.dynamic) ??
    options.find(m => m.id === catalog?.currentModel) ?? options[0];
  const choice = actual ? choiceFor(actual, saved) : saved;
  const loading = state?.pending !== undefined;
  const supportsFast = provider === "codex" && actual?.supportsFast === true;

  // Speed is an explicit, potentially higher-usage choice for this model.
  // Never restore it from disk or carry it over to another model or agent.
  useLayoutEffect(() => {
    setFast(false);
  }, [provider, actual?.id, supportsFast]);

  const load = async (target?: string, commit = false) => {
    inflight.current?.abort();
    const abort = new AbortController();
    inflight.current = abort;
    setLookup({ provider, pending: target ?? "" });
    try {
      // StrictMode and immediate panel dismissal both clean up before
      // this microtask. Do not start a process for a discarded mount.
      await Promise.resolve();
      if (abort.signal.aborted) return;
      let result: ModelCatalog;
      try {
        result = await port.listAssistantModels({ provider, model: target, signal: abort.signal });
      } catch (error) {
        // A saved ACP choice may disappear when the account changes.
        if (abort.signal.aborted || commit || !target || error !== "selection") throw error;
        result = await port.listAssistantModels({ provider, signal: abort.signal });
      }
      if (abort.signal.aborted) return;
      if (!result.models.length) throw new Error("Empty model list");
      const current = result.models.find(m => m.id === target) ??
        result.models.find(m => m.id === result.currentModel) ?? result.models[0];
      if (commit && (current.id !== target || current.dynamic)) throw new Error("Model unavailable");
      cache.current.set(provider, result);
      setLookup({ provider });
      if (commit) onChoice(choiceFor(current));
    } catch {
      if (!abort.signal.aborted) setLookup({ provider, failed: commit ? "switch" : "list" });
    } finally {
      if (inflight.current === abort) inflight.current = null;
    }
  };

  useLayoutEffect(() => {
    if (!enabled) return;
    if (!cache.current.has(provider)) void load(saved?.model);
    else setLookup({ provider });
    return () => {
      inflight.current?.abort();
      inflight.current = null;
    };
  }, [port, enabled, provider]);

  const label = (loading && options.find(m => m.id === state?.pending)?.name) ||
    actual?.name || (loading ? "读取模型…" : saved?.model.split("/").at(-1) || "默认模型");
  return {
    label, options, choice, loading, failed: state?.failed,
    model: actual,
    fast: supportsFast ? fast : undefined,
    toggleFast() {
      if (supportsFast && !loading) setFast(on => !on);
    },
    selectModel(model: ModelOption) {
      if (choice?.model === model.id) return;
      if (model.dynamic) void load(model.id, true);
      else {
        setLookup({ provider });
        onChoice(choiceFor(model));
      }
    },
    selectEffort(effort: string) {
      if (actual) onChoice(effort ? choiceFor(actual, { model: actual.id, effort }) : { model: actual.id });
    },
    refresh() { void load(saved?.model); },
  };
}

export type ModelControls = ReturnType<typeof useModels>;
