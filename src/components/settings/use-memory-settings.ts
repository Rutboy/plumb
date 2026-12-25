import { useCallback, useEffect, useRef, useState } from "react";
import { chatRequest } from "@/platform";
import type { MemoryCommand, MemorySummary } from "@/lib/client/ai-chat";

type Configuration = Extract<MemoryCommand, { action: "toggle" | "clear" }>;
type State = "loading" | "idle" | "pending" | "success" | "error" | "unknown";

// Navigation must check the same operation before accepting a new one.
let outstanding: Configuration | null = null;
export function useMemorySettings() {
  const [summary, setSummary] = useState<MemorySummary | null>(null);
  const [state, setState] = useState<State>("loading");
  const [action, setAction] = useState<Configuration["action"] | null>(null);
  const revision = useRef(0),
    busy = useRef(false);
  const request = useCallback(async (mutation?: Configuration) => {
    if (busy.current || (mutation && outstanding)) return;
    if (mutation) {
      busy.current = true;
      outstanding = mutation;
      setState("pending");
    }
    const input = outstanding;
    const seq = ++revision.current;
    setAction(input?.action ?? null);
    try {
      const result = await chatRequest({
        kind: "memory",
        input: mutation ?? (input ? { action: "check", id: input.id } : { action: "read" }),
      });
      if (seq !== revision.current) return;
      if (!result.summary) throw new Error("Missing summary");
      setSummary(result.summary);
      const status = result.receipt?.status;
      if (input && status !== "SUCCEEDED" && status !== "FAILED") {
        setState("unknown");
        return;
      }
      if (outstanding === input) outstanding = null;
      if (input) window.dispatchEvent(new Event("memory-change"));
      setState(status === "SUCCEEDED" ? "success" : status === "FAILED" ? "error" : "idle");
    } catch {
      if (seq === revision.current) setState(input ? "unknown" : "error");
    } finally {
      if (mutation) busy.current = false;
    }
  }, []);
  const refresh = useCallback(() => request(), [request]);
  useEffect(() => {
    void refresh();
    const recheck = () => void refresh();
    window.addEventListener("focus", recheck);
    window.addEventListener("chat-commit", recheck);
    return () => {
      revision.current++;
      window.removeEventListener("focus", recheck);
      window.removeEventListener("chat-commit", recheck);
    };
  }, [refresh]);
  return {
    summary,
    state,
    action,
    pending: state === "pending",
    refresh,
    check: refresh,
    clear: async () => {
      if (summary) await request({ action: "clear", id: crypto.randomUUID(), stamp: summary.stamp });
    },
    toggle: async (enabled: boolean) => {
      if (summary) await request({ action: "toggle", id: crypto.randomUUID(), stamp: summary.stamp, enabled });
    },
  };
}
export type MemorySettingsController = ReturnType<typeof useMemorySettings>;
