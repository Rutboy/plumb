import { extractUniqueHashtags, parseHashtagCatalogQuery } from "@/lib/hashtags";
import {
  createRegularNoteSearchResult,
  createMarkdownSearchContext,
  createOccurrenceSearchContext,
  NOTE_SEARCH_PAGE_SIZE,
  type HashtagSuggestion,
  type MentionSuggestion,
  type NoteSearchResult,
} from "@/lib/note-search";
import { local } from "@/platform";
import { folderDisplayPaths } from "@/lib/regular-note-tree";
import { findMentions, normalizeMention, parseExactMentionQuery, parseMentionCatalogQuery } from "@/lib/mentions";
type ConnectionBinding = { kind: string; targetId: string; ordinal: number };
type PendingRegularNoteChange = {
  id: string;
  spaceId: string;
  operation: "PUT" | "DELETE";
  markdown: string;
  title: string;
  connectionBindings?: ConnectionBinding[];
};
import type { DateKey } from "@/lib/date";
import type { RegularNoteId } from "@/lib/regular-note";
import type { SpaceId } from "@/lib/space";

export interface RegularNoteSearchResult {
  spaceId?: string;
  spaceName?: string;
  id: string;
  title: string;
  snippet: string;
  matchStart: number;
  matchLength: number;
  folderPath?: string[];
}

function draftSearchContext(
  markdown: string,
  query: string,
  space: { id: SpaceId; name: string },
  bindings?: ConnectionBinding[],
  memberId?: string,
): Omit<NoteSearchResult, "date"> | null {
  const mention = parseExactMentionQuery(query);
  if (!mention && !memberId) return createMarkdownSearchContext(markdown, query, 72, space);
  const members = new Map(
    (bindings ?? [])
      .filter((binding) => binding.kind === "MEMBER")
      .map((binding) => [binding.ordinal, binding.targetId]),
  );
  const occurrence = findMentions(markdown).find((item) =>
    memberId ? members.get(item.ordinal) === memberId : item.normalized === mention && !members.has(item.ordinal),
  );
  return occurrence
    ? createOccurrenceSearchContext(markdown, { ...occurrence, label: `@${occurrence.value}` }, 72, space)
    : null;
}

function draftSearchResult(
  date: DateKey,
  markdown: string,
  query: string,
  space: { id: SpaceId; name: string },
  bindings?: ConnectionBinding[],
  memberId?: string,
): NoteSearchResult | null {
  const context = draftSearchContext(markdown, query, space, bindings, memberId);
  return context ? { ...context, date } : null;
}

function regularDraftSearchResult(
  change: PendingRegularNoteChange,
  query: string,
  previous: RegularNoteSearchResult | undefined,
  spaceNames: ReadonlyMap<string, string>,
  memberId?: string,
): RegularNoteSearchResult | null {
  if (change.operation === "DELETE") return null;
  const spaceId = change.spaceId ?? previous?.spaceId;
  const space = {
    id: (spaceId ?? "00000000-0000-4000-8000-000000000000") as SpaceId,
    name: previous?.spaceName ?? (spaceId ? (spaceNames.get(spaceId) ?? "") : ""),
  };
  const symbols = parseExactMentionQuery(query) !== null || memberId;
  const result = symbols
    ? draftSearchContext(change.markdown, query, space, change.connectionBindings, memberId)
    : createRegularNoteSearchResult(change.id as RegularNoteId, change.title, change.markdown, query, 72, space);
  if (!result) return null;
  return {
    id: change.id,
    spaceId,
    spaceName: space.name,
    title: change.title,
    snippet: result.snippet,
    matchStart: result.matchStart,
    matchLength: result.matchLength,
    folderPath: previous?.folderPath,
  };
}

export function mergeHashtagCatalog(
  remote: HashtagSuggestion[],
  pending: Array<{ operation: "PUT" | "DELETE"; markdown?: string }>,
  prefix: string,
): HashtagSuggestion[] {
  const tags = new Map(remote.map((tag) => [tag.normalized, tag]));
  for (const change of pending) {
    if (change.operation !== "PUT") continue;
    for (const tag of extractUniqueHashtags(change.markdown ?? "")) {
      if (tag.normalized.startsWith(prefix))
        tags.set(tag.normalized, { tag: `#${tag.display}`, normalized: tag.normalized });
    }
  }
  return [...tags.values()]
    .sort((left, right) => left.normalized.localeCompare(right.normalized, "ru-RU"))
    .slice(0, NOTE_SEARCH_PAGE_SIZE);
}

export function mergeMentionCatalog(
  remote: MentionSuggestion[],
  pending: Array<{ operation: "PUT" | "DELETE"; markdown?: string; connectionBindings?: ConnectionBinding[] }>,
  prefix: string,
  limit = NOTE_SEARCH_PAGE_SIZE,
): MentionSuggestion[] {
  const key = (item: MentionSuggestion) => (item.memberId ? `member:${item.memberId}` : `mention:${item.normalized}`);
  const mentions = new Map(remote.map((item) => [key(item), item]));
  for (const change of pending) {
    if (change.operation !== "PUT") continue;
    const bindings = new Map(
      (change.connectionBindings ?? [])
        .filter((binding) => binding.kind === "MEMBER")
        .map((binding) => [binding.ordinal, binding.targetId]),
    );
    for (const occurrence of findMentions(change.markdown ?? "")) {
      if (!occurrence.normalized.startsWith(prefix)) continue;
      const memberId = bindings.get(occurrence.ordinal);
      const item: MentionSuggestion = {
        mention: `@${occurrence.value}`,
        normalized: occurrence.normalized,
        kind: memberId ? "member" : "mention",
        ...(memberId ? { memberId } : {}),
      };
      mentions.set(key(item), item);
    }
  }
  return [...mentions.values()]
    .sort((left, right) => left.normalized.localeCompare(right.normalized, "ru-RU"))
    .slice(0, limit);
}

// The host supplies only the foreground workspace. Reuse the search catalogue
// and cache its projection while an immutable workspace snapshot is current.
const catalogues = new WeakMap<readonly object[], MentionSuggestion[]>();
export function mentionSuggestions(notes: readonly { markdown: string; deletedAt: string | null }[], query: string) {
  let catalog = catalogues.get(notes);
  if (!catalog) {
    catalog = mergeMentionCatalog(
      [],
      notes.filter((n) => !n.deletedAt).map(({ markdown }) => ({ operation: "PUT", markdown })),
      "",
      Infinity,
    );
    catalogues.set(notes, catalog);
  }
  const prefix = normalizeMention(query.trim().replace(/^@/, ""));
  return catalog
    .filter((item) => item.normalized.startsWith(prefix))
    .slice(0, NOTE_SEARCH_PAGE_SIZE)
    .map(({ mention }) => ({ value: mention, label: mention }));
}

export async function loadNoteSearch(
  _scope: string,
  query: string,
  signal: AbortSignal,
  spaceId?: string,
  _defaultSpaceId?: string,
  spaces: ReadonlyArray<{ id: string; name: string }> = [],
  memberId?: string,
) {
  const rows = await Promise.all(
    spaces
      .filter((s) => !spaceId || s.id === spaceId)
      .map(async (s) => {
        const data = await local.snapshot(s.id, false);
        signal.throwIfAborted();
        const paths = folderDisplayPaths(data.folders);
        return data.notes
          .filter((n) => !n.deletedAt)
          .map((n) => ({
            ...n,
            spaceId: s.id,
            folderPath: n.folderId ? paths.get(n.folderId)?.split(" / ") : undefined,
          }));
      }),
  );
  const journal = rows.flat().flatMap((n) => (n.day ? [{ ...n, date: n.day as DateKey }] : []));
  const regular = rows.flat().filter((n) => !n.day);
  const spaceNames = new Map(spaces.map((space) => [space.id, space.name]));
  const matchesSpace = (id: string) => !spaceId || id === spaceId;
  const normalizedQuery = query.trim().toLocaleLowerCase("ru-RU");
  const journalResults = journal
    .filter((note) => matchesSpace(note.spaceId))
    .flatMap((note) => {
      const space = { id: note.spaceId as SpaceId, name: spaceNames.get(note.spaceId) ?? "" };
      const match = draftSearchResult(note.date, note.markdown, query, space, undefined, memberId);
      if (match) return [match];
      const dateIndex = note.date.toLocaleLowerCase("ru-RU").indexOf(normalizedQuery);
      return dateIndex < 0
        ? []
        : [
            {
              spaceId: space.id,
              spaceName: space.name,
              date: note.date,
              snippet: note.date,
              matchStart: dateIndex,
              matchLength: query.trim().length,
            },
          ];
    });
  const regularResults = regular
    .filter((note) => matchesSpace(note.spaceId))
    .flatMap((note) => {
      const match = regularDraftSearchResult({ ...note, operation: "PUT" }, query, undefined, spaceNames, memberId);
      return match ? [{ ...match, folderPath: note.folderPath }] : [];
    });
  const prefix = parseHashtagCatalogQuery(query);
  const tags =
    prefix === null
      ? []
      : mergeHashtagCatalog(
          [],
          [
            ...journal
              .filter((note) => matchesSpace(note.spaceId))
              .map((note) => ({ operation: "PUT" as const, markdown: note.markdown })),
            ...regular
              .filter((note) => matchesSpace(note.spaceId))
              .map((note) => ({ operation: "PUT" as const, markdown: note.markdown })),
          ],
          prefix,
        );
  return {
    kind:
      parseMentionCatalogQuery(query) !== null || memberId
        ? ("mentions" as const)
        : prefix === null
          ? ("notes" as const)
          : ("hashtags" as const),
    results: journalResults.slice(0, NOTE_SEARCH_PAGE_SIZE),
    regularNotes: regularResults.slice(0, NOTE_SEARCH_PAGE_SIZE),
    nextOffset:
      Math.max(journalResults.length, regularResults.length) > NOTE_SEARCH_PAGE_SIZE ? NOTE_SEARCH_PAGE_SIZE : null,
    tags,
    nextTagOffset: null,
    mentions: query.trim().startsWith("@")
      ? mergeMentionCatalog(
          [],
          [
            ...journal
              .filter((note) => matchesSpace(note.spaceId))
              .map((note) => ({ operation: "PUT" as const, markdown: note.markdown, connectionBindings: undefined })),
            ...regular
              .filter((note) => matchesSpace(note.spaceId))
              .map((note) => ({ operation: "PUT" as const, markdown: note.markdown, connectionBindings: undefined })),
          ],
          parseMentionCatalogQuery(query) ?? "",
        )
      : [],
    nextMentionOffset: null,
  };
}
