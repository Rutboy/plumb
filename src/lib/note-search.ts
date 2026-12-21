import type { DateKey } from "@/lib/date";
import { findHashtags, hashtagMatchesQuery, parseExactHashtagQuery } from "@/lib/hashtags";
import { findMentions, parseExactMentionQuery } from "@/lib/mentions";
import { projectMarkdownForSearch } from "@/lib/markdown-search-text";
import type { RegularNoteId } from "@/lib/regular-note";
import type { SpaceId } from "@/lib/space";

export const NOTE_SEARCH_MAX_QUERY_LENGTH = 200;
export const NOTE_SEARCH_PAGE_SIZE = 50;

export interface NoteSearchResult {
  spaceId: SpaceId;
  spaceName: string;
  date: DateKey;
  snippet: string;
  matchStart: number;
  matchLength: number;
}

export interface RegularNoteSearchResult {
  spaceId: SpaceId;
  spaceName: string;
  id: RegularNoteId;
  title: string;
  snippet: string;
  matchStart: number;
  matchLength: number;
  folderPath?: string[];
}

export interface MentionSuggestion {
  mention: string;
  normalized: string;
  kind: "mention" | "member";
  memberId?: string;
  context?: string;
}

export interface SymbolSuggestion {
  kind: "tag" | "mention" | "member";
  label: string;
  value: string;
  id?: string;
  context?: string;
}

export interface HashtagSuggestion {
  tag: string;
  normalized: string;
}

function normalizeForMatch(value: string): string {
  return value.toLocaleLowerCase("ru-RU");
}

export function noteContainsQuery(markdown: string, query: string): boolean {
  const trimmed = query.trim();
  const hashtag = parseExactHashtagQuery(trimmed);
  if (hashtag) return findHashtags(markdown).some((occurrence) => hashtagMatchesQuery(occurrence.normalized, hashtag));
  const mention = parseExactMentionQuery(trimmed);
  if (mention) return findMentions(markdown).some((occurrence) => occurrence.normalized === mention);
  return (
    trimmed.length > 0 &&
    normalizeForMatch(projectMarkdownForSearch(markdown).text).includes(normalizeForMatch(trimmed))
  );
}

function stripRawHtml(value: string, decodedCharacters: Uint8Array, sourceOffset: number): string {
  let readable = "";
  for (let index = 0; index < value.length; ) {
    if (value[index] !== "<" || decodedCharacters[sourceOffset + index]) {
      readable += value[index];
      index += 1;
      continue;
    }
    const close = value.indexOf(">", index + 1);
    if (close < 0 || decodedCharacters[sourceOffset + close]) {
      readable += value[index];
      index += 1;
      continue;
    }
    readable += " ";
    index = close + 1;
  }
  return readable;
}

function readableFragment(value: string, decodedCharacters: Uint8Array, sourceOffset: number): string {
  return stripRawHtml(value, decodedCharacters, sourceOffset)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)(#{1,6}|>|[-+*]|\d+\.)\s+/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function createMarkdownSearchContext(
  markdown: string,
  query: string,
  radius = 72,
  space: { id: SpaceId; name: string } = { id: "00000000-0000-4000-8000-000000000000" as SpaceId, name: "" },
): Omit<NoteSearchResult, "date"> | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const hashtag = parseExactHashtagQuery(trimmed);
  const mention = parseExactMentionQuery(trimmed);
  const occurrence = hashtag
    ? findHashtags(markdown).find((candidate) => hashtagMatchesQuery(candidate.normalized, hashtag))
    : mention
      ? findMentions(markdown).find((candidate) => candidate.normalized === mention)
      : undefined;
  if ((hashtag || mention) && !occurrence) return null;
  // Without escapes or entities the searchable text equals the source. Avoid
  // building a character offset map for every non-matching document.
  if (
    !hashtag &&
    !mention &&
    !/[&\\]/u.test(markdown) &&
    !normalizeForMatch(markdown).includes(normalizeForMatch(trimmed))
  )
    return null;
  const projection = projectMarkdownForSearch(markdown);
  const source = projection.text;
  const index =
    hashtag || mention
      ? occurrence
        ? projection.sourceOffsets[occurrence.from]!
        : -1
      : normalizeForMatch(source).indexOf(normalizeForMatch(trimmed));
  if (index < 0) return null;
  const from = Math.max(0, index - radius);
  const sourceMatchLength = occurrence
    ? projection.sourceOffsets[occurrence.to]! - projection.sourceOffsets[occurrence.from]!
    : trimmed.length;
  const to = Math.min(source.length, index + sourceMatchLength + radius);
  const before = readableFragment(source.slice(from, index), projection.decodedCharacters, from);
  const match = occurrence
    ? `${hashtag ? "#" : "@"}${occurrence.value}`
    : source.slice(index, index + sourceMatchLength);
  const afterFrom = index + sourceMatchLength;
  const after = readableFragment(source.slice(afterFrom, to), projection.decodedCharacters, afterFrom);
  const leading = from > 0 ? "…" : "";
  const prefix = `${leading}${before}${before ? " " : ""}`;
  const suffix = `${after ? ` ${after}` : ""}${to < source.length ? "…" : ""}`;
  return {
    spaceId: space.id,
    spaceName: space.name,
    snippet: `${prefix}${match}${suffix}`,
    matchStart: prefix.length,
    matchLength: match.length,
  };
}

export function createSearchResult(
  date: DateKey,
  markdown: string,
  query: string,
  radius = 72,
  space: { id: SpaceId; name: string } = { id: "00000000-0000-4000-8000-000000000000" as SpaceId, name: "" },
): NoteSearchResult | null {
  const context = createMarkdownSearchContext(markdown, query, radius, space);
  return context ? { ...context, date } : null;
}

export function createRegularNoteSearchResult(
  id: RegularNoteId,
  title: string,
  markdown: string,
  query: string,
  radius = 72,
  space: { id: SpaceId; name: string } = { id: "00000000-0000-4000-8000-000000000000" as SpaceId, name: "" },
): RegularNoteSearchResult | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const hashtag = parseExactHashtagQuery(trimmed);
  const mention = parseExactMentionQuery(trimmed);
  const titleMatch = hashtag
    ? findHashtags(title).find((candidate) => hashtagMatchesQuery(candidate.normalized, hashtag))
    : mention
      ? findMentions(title).find((candidate) => candidate.normalized === mention)
      : undefined;
  const titleIndex =
    hashtag || mention ? (titleMatch?.from ?? -1) : normalizeForMatch(title).indexOf(normalizeForMatch(trimmed));
  if (titleIndex >= 0) {
    const matchLength = titleMatch ? titleMatch.to - titleMatch.from : trimmed.length;
    const from = Math.max(0, titleIndex - radius);
    const to = Math.min(title.length, titleIndex + matchLength + radius);
    const before = title.slice(from, titleIndex).replace(/\s+/g, " ").trimStart();
    const match = title.slice(titleIndex, titleIndex + matchLength);
    const after = title
      .slice(titleIndex + matchLength, to)
      .replace(/\s+/g, " ")
      .trimEnd();
    const prefix = `${from > 0 ? "…" : ""}${before}`;
    const suffix = `${after}${to < title.length ? "…" : ""}`;
    return {
      spaceId: space.id,
      spaceName: space.name,
      id,
      title,
      snippet: `${prefix}${match}${suffix}`,
      matchStart: prefix.length,
      matchLength: match.length,
    };
  }
  const markdownResult = createMarkdownSearchContext(markdown, query, radius, space);
  return markdownResult
    ? {
        spaceId: space.id,
        spaceName: space.name,
        id,
        title,
        snippet: markdownResult.snippet,
        matchStart: markdownResult.matchStart,
        matchLength: markdownResult.matchLength,
      }
    : null;
}

/** Context from the current derived Markdown, with an exact identity-selected occurrence. */
export function createOccurrenceSearchContext(
  markdown: string,
  occurrence: { from: number; to: number; label?: string },
  radius = 72,
  space: { id: SpaceId; name: string },
): Omit<NoteSearchResult, "date"> {
  const projection = projectMarkdownForSearch(markdown);
  const index = projection.sourceOffsets[occurrence.from] ?? 0;
  const end = projection.sourceOffsets[occurrence.to] ?? index;
  const from = Math.max(0, index - radius);
  const to = Math.min(projection.text.length, end + radius);
  const before = readableFragment(projection.text.slice(from, index), projection.decodedCharacters, from);
  const match = occurrence.label ?? projection.text.slice(index, end);
  const after = readableFragment(projection.text.slice(end, to), projection.decodedCharacters, end);
  const prefix = `${from > 0 ? "…" : ""}${before}${before ? " " : ""}`;
  const suffix = `${after ? ` ${after}` : ""}${to < projection.text.length ? "…" : ""}`;
  return {
    spaceId: space.id,
    spaceName: space.name,
    snippet: `${prefix}${match}${suffix}`,
    matchStart: prefix.length,
    matchLength: match.length,
  };
}

export function createOccurrenceSearchResult(
  date: DateKey,
  markdown: string,
  occurrence: { from: number; to: number; label?: string },
  radius: number,
  space: { id: SpaceId; name: string },
): NoteSearchResult {
  return { ...createOccurrenceSearchContext(markdown, occurrence, radius, space), date };
}
