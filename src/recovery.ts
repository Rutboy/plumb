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
  let copyId: string | undefined;
  return (draft?: Text) => {
    try {
      if (!draft) {
        if (copyId) forgetRecovery(workspace, copyId);
        copyId = undefined;
        return;
      }
      copyId ??= crypto.randomUUID();
      localStorage.setItem(
        key(workspace),
        JSON.stringify({ id, copyId, title: draft.title, markdown: draft.markdown }),
      );
    } catch {
      // Quota/profile errors must never prevent a SQLite save.
    }
  };
}
