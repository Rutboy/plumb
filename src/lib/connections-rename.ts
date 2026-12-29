import { dateKeySchema } from "./date";
import { localWikiTargets } from "./editor/wiki-note-targets";
import { findWikiLinks, formatWikiLink, normalizeWikiLinkTarget } from "./wiki-links";
import { descendantFolderIds } from "./regular-note-tree";
import type { Mutation, Note, Snapshot, WikiBinding, WikiRenameEdit } from "@/model";

/** Ported from KakDela lib/connections-rename.ts. Only UUID-bound occurrences are changed. */
export function replaceBoundWikiTargets(markdown: string, ordinals: ReadonlySet<number>, target: string): string {
  let result = markdown;
  for (const link of findWikiLinks(markdown)
    .filter((link) => ordinals.has(link.ordinal) && !link.date)
    .reverse()) {
    result = result.slice(0, link.from) + formatWikiLink(target, link.alias, link.inTable) + result.slice(link.to);
  }
  return result;
}

function boundOrdinals(
  markdown: string,
  bindings: readonly WikiBinding[] | undefined,
  targetId: string,
  target: string,
) {
  const links = findWikiLinks(markdown);
  return new Set(
    bindings
      ?.filter(
        (binding) =>
          binding.kind === "WIKI" &&
          binding.targetId === targetId &&
          links.some((link) => link.ordinal === binding.ordinal && link.target !== target),
      )
      .map((binding) => binding.ordinal),
  );
}

export function rewriteWikiTitle(
  markdown: string,
  bindings: readonly WikiBinding[] | undefined,
  targetId: string,
  target: string,
) {
  if (!bindings?.some((binding) => binding.targetId === targetId)) return markdown;
  return replaceBoundWikiTargets(markdown, boundOrdinals(markdown, bindings, targetId, target), target);
}

/** KakDela preserves a hinted UUID and otherwise binds only an exact, unique candidate. */
export function resolveAuthoredWikiBindings(
  markdown: string,
  bindings: WikiBinding[],
  snapshot: Pick<Snapshot, "notes" | "folders">,
): WikiBinding[] {
  const links = findWikiLinks(markdown);
  if (!links.length) return bindings;
  const existing = new Set(bindings.map(({ ordinal }) => ordinal));
  const targets = localWikiTargets(snapshot.notes, snapshot.folders, { includeArchived: true });
  const additions: WikiBinding[] = [];
  for (const link of links) {
    if (link.date || existing.has(link.ordinal)) continue;
    const matches = targets.matches(link.target);
    if (matches.length === 1) additions.push({ kind: "WIKI", ordinal: link.ordinal, targetId: matches[0]!.id });
  }
  return additions.length ? [...bindings, ...additions].sort((a, b) => a.ordinal - b.ordinal) : bindings;
}

/** KakDela wikiCandidates chooses a portable path for a duplicate or date title. */
export function renamedWikiTarget(snapshot: Pick<Snapshot, "notes" | "folders">, note: Note, newTitle: string) {
  const title = newTitle.trim() || "Без названия";
  const path = localWikiTargets(snapshot.notes, snapshot.folders).folderPath(note.folderId);
  const normalized = normalizeWikiLinkTarget(newTitle);
  const duplicate = snapshot.notes.some(
    (candidate) =>
      candidate.id !== note.id &&
      !candidate.day &&
      !candidate.deletedAt &&
      candidate.area !== "templates" &&
      normalizeWikiLinkTarget(candidate.title) === normalized,
  );
  if (dateKeySchema.safeParse(title).success) return path.length ? [...path, title].join("/") : `${title}.md`;
  return duplicate && path.length ? [...path, title].join("/") : title;
}

export function wikiRenameSource(note: Note, targetId: string, target: string) {
  return rewriteSource(note, new Map([[targetId, target]]));
}

// Compute all edits against the same source bytes, even if several targets
// (or a self-link) moved. Each source gets just one revision and checkpoint.
function rewriteSource(note: Note, targets: ReadonlyMap<string, string>) {
  if (note.deletedAt || note.area === "templates" || !note.wikiBindings?.length) return;
  const replacements = new Map<number, string>();
  for (const { ordinal, targetId } of note.wikiBindings) {
    const target = targets.get(targetId);
    if (target) replacements.set(ordinal, target);
  }
  if (!replacements.size) return;
  const { markdown } = note;
  const encoder = new TextEncoder();
  let utf16 = 0;
  let bytes = 0;
  let next = "";
  const edits: WikiRenameEdit[] = [];
  const original = findWikiLinks(markdown);
  for (const link of original) {
    const target = replacements.get(link.ordinal);
    if (!target || link.date || target === link.target) continue;
    const prefix = markdown.slice(utf16, link.from);
    const from = bytes + encoder.encode(prefix).length;
    const to = from + encoder.encode(link.raw).length;
    const replacement = formatWikiLink(target, link.alias, link.inTable);
    edits.push({ ordinal: link.ordinal, from, to, expected: link.raw, replacement });
    next += prefix + replacement;
    utf16 = link.to;
    bytes = to;
  }
  if (!edits.length) return;
  next += markdown.slice(utf16);
  const links = findWikiLinks(next);
  if (
    links.length !== original.length ||
    links.some((l, i) => l.alias !== original[i].alias || l.target !== (replacements.get(i) ?? original[i].target))
  )
    throw Error("invalid");
  return { markdown: next, edits };
}

export type TreeEdit = Extract<Mutation, { kind: "folder" | "moveFolder" | "moveNote" }>;
export function wikiTreeSources({ notes, folders }: Pick<Snapshot, "notes" | "folders">, change: TreeEdit) {
  const moved = new Set<string>();
  if (change.kind === "moveNote") {
    notes = notes.map((note) => {
      if (note.id !== change.id || note.folderId === change.folderId || change.area === "templates") return note;
      moved.add(note.id);
      return { ...note, folderId: change.folderId };
    });
  } else {
    const root = folders.find((f) => f.id === change.id);
    if (!root || (change.kind === "folder" ? root.name === change.name.trim() : root.parentId === change.parentId))
      return [];
    const descendants = descendantFolderIds(folders, change.id);
    for (const n of notes) if (n.folderId && descendants.has(n.folderId)) moved.add(n.id);
    folders = folders.map((f) =>
      f.id !== root.id
        ? f
        : change.kind === "folder"
          ? { ...f, name: change.name.trim() }
          : { ...f, parentId: change.parentId },
    );
  }
  const targets = new Map(
    localWikiTargets(notes, folders, { includeArchived: true })
      .candidates.filter((n) => moved.has(n.id))
      .map((n) => [n.id, n.value]),
  );
  return notes.flatMap((note) => {
    const rewrite = rewriteSource(note, targets);
    return rewrite ? [{ id: note.id, revision: note.revision, ...rewrite }] : [];
  });
}
