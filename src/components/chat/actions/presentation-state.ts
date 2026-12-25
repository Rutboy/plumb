import type { Proposal } from "./types";

// Known non-execution differs from a lost confirmation of a possible write.
export function hasActionPanel(p: Proposal): boolean {
  return ["preparing", "ready", "applying", "applied", "unknown", "network-error"].includes(p.state);
}

// UI availability only; the server authorizes every inverse operation.
export function canUndo(p: Proposal): boolean {
  return p.state === "applied" && p.approval === "auto" && (!p.undoState || p.undoState === "failed");
}
