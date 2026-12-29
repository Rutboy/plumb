import type { Note } from "./model";

type Text = Pick<Note, "title" | "markdown">;
type Pending = Text & { id: string; copyId: string };
const key = (workspace: string) => "plumb:pending:" + workspace;

// A best-effort text buffer for the open editor. Never use it as a save
// receipt or apply it to a note, even when the revision appears to match.
export function readRecovery(workspace: string): Pending | undefined {
  try {
    const raw = localStorage.getItem(key(workspace));
    if (!raw) return;
    const value = JSON.parse(raw);
    if (["id", "copyId", "title", "markdown"].every((field) => typeof value?.[field] === "string")) return value;
  } catch {}
}

export function forgetRecovery(workspace: string, copyId: string) {
  try {
    if (readRecovery(workspace)?.copyId === copyId) localStorage.removeItem(key(workspace));
  } catch {}
}

export function recoveryWriter(workspace: string, id: string) {
  let pending: Pending | undefined;
  return (draft?: Text) => {
    if (!draft) {
      if (pending) forgetRecovery(workspace, pending.copyId);
      pending = undefined;
      return;
    }
    // A copy may have committed even when the acknowledgement was lost.
    // Retry an identical payload with the same UUID, never reuse it for edits.
    if (!pending || pending.title !== draft.title || pending.markdown !== draft.markdown)
      pending = { id, copyId: crypto.randomUUID(), title: draft.title, markdown: draft.markdown };
    try {
      localStorage.setItem(key(workspace), JSON.stringify(pending));
    } catch {
      // Quota/profile errors must never prevent a SQLite save.
    }
    return pending.copyId;
  };
}
