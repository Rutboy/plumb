import { dateKeySchema } from "./date";
import { localWikiTargets } from "./editor/wiki-note-targets";
import { findWikiLinks, formatWikiLink, normalizeWikiLinkTarget } from "./wiki-links";
import type { Note, Snapshot, WikiBinding, WikiRenameEdit } from "@/model";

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
  const title = newTitle || "Без названия";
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
  if (
    note.deletedAt ||
    note.area === "templates" ||
    !note.wikiBindings?.some((binding) => binding.targetId === targetId)
  )
    return;
  const { markdown } = note;
  const ordinals = boundOrdinals(markdown, note.wikiBindings, targetId, target);
  const next = replaceBoundWikiTargets(markdown, ordinals, target);
  if (next === markdown) return;

  const encoder = new TextEncoder();
  let utf16 = 0;
  let bytes = 0;
  const edits: WikiRenameEdit[] = [];
  for (const link of findWikiLinks(markdown)) {
    if (!ordinals.has(link.ordinal) || link.date) continue;
    const from = bytes + encoder.encode(markdown.slice(utf16, link.from)).length;
    const to = from + encoder.encode(link.raw).length;
    edits.push({
      ordinal: link.ordinal,
      from,
      to,
      expected: link.raw,
      replacement: formatWikiLink(target, link.alias, link.inTable),
    });
    utf16 = link.to;
    bytes = to;
  }
  return { markdown: next, edits };
}
