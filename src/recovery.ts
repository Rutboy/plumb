import type { Note } from "./model";

type Text = Pick<Note, "title" | "markdown">;
type Pending = Text & { id: string; copyId: string };
const prefix = "plumb:pending:";
const key = (workspace: string) => prefix + workspace;

function keys() {
  const result: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (name?.startsWith(prefix)) result.push(name);
  }
  return result;
}

// Even unknown or malformed drafts must veto irreversible cleanup.
export function hasPendingRecovery() {
  try {
    return keys().length > 0 || localStorage.getItem("plumb.pendingImport") !== null;
  } catch {
    return true;
  }
}

// Preserve the pre-0.20 single-slot format alongside independent editors.
function* drafts(workspace: string): Generator<[string, Pending]> {
  try {
    const base = key(workspace);
    for (const name of keys()) {
      if (name !== base && !name.startsWith(base + ":")) continue;
      try {
        const value = JSON.parse(localStorage.getItem(name) ?? "null");
        if (["id", "copyId", "title", "markdown"].every((field) => typeof value?.[field] === "string"))
          yield [name, value];
      } catch {}
    }
  } catch {}
}

export function readRecovery(workspace: string): Pending | undefined {
  for (const [, draft] of drafts(workspace)) return draft;
}

export function forgetRecovery(workspace: string, copyId: string) {
  try {
    for (const [name, value] of drafts(workspace)) {
      if (value.copyId === copyId) localStorage.removeItem(name);
    }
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
      localStorage.setItem(key(workspace) + ":" + id, JSON.stringify(pending));
    } catch {
      // Quota/profile errors must never prevent a SQLite save.
    }
    return pending.copyId;
  };
}
