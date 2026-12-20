import { editorText } from "@/i18n";
import { z } from "zod";
import { hashtagMatchesQuery, normalizeHashtag, parseExactHashtagQuery } from "@/lib/hashtags";
import { normalizeMention, parseExactMentionQuery } from "@/lib/mentions";

const tagSchema = z
  .string()
  .transform(normalizeHashtag)
  .refine((tag) => parseExactHashtagQuery(`#${tag}`) === tag, editorText("Некорректный тег"));
const mentionSchema = z
  .string()
  .transform((identity) => (identity.startsWith("text:") ? `text:${normalizeMention(identity.slice(5))}` : identity))
  .refine(
    (identity) =>
      identity.startsWith("text:")
        ? parseExactMentionQuery(`@${identity.slice(5)}`) === identity.slice(5)
        : /^member:[^\s:]{1,128}$/.test(identity),
    editorText("Некорректное упоминание"),
  );

/** Personal folder presentation settings; independent of any view or note content. */
export const folderFiltersSchema = z
  .object({
    tags: z.array(tagSchema).transform((tags) => [...new Set(tags)]),
    mentions: z.array(mentionSchema).transform((mentions) => [...new Set(mentions)]),
  })
  .strict();
export type FolderFilters = z.infer<typeof folderFiltersSchema>;
export const FOLDER_FILTERS_ACCOUNT_HEADER = "X-Folder-Filters-Account";
export const EMPTY_FOLDER_FILTERS: FolderFilters = { tags: [], mentions: [] };
export interface FolderFilterableNote {
  tags?: Array<{ normalized: string; display: string }>;
  mentions?: Array<{ identity: string; display: string }>;
}
export interface FolderFilterOption {
  value: string;
  label: string;
}
export interface FolderFilterOptions {
  tags: FolderFilterOption[];
  mentions: FolderFilterOption[];
}

export function folderFiltersCount(filters: FolderFilters): number {
  return filters.tags.length + filters.mentions.length;
}
export function matchesFolderFilters(note: FolderFilterableNote, filters: FolderFilters): boolean {
  return (
    (!filters.tags.length ||
      filters.tags.some((selected) => note.tags?.some((tag) => hashtagMatchesQuery(tag.normalized, selected)))) &&
    (!filters.mentions.length ||
      filters.mentions.some((selected) => note.mentions?.some((mention) => mention.identity === selected)))
  );
}
export function toggleFolderFilter(filters: FolderFilters, group: keyof FolderFilters, value: string): FolderFilters {
  return {
    ...filters,
    [group]: filters[group].includes(value)
      ? filters[group].filter((item) => item !== value)
      : [...filters[group], value],
  };
}
export function folderFilterOptions(notes: readonly FolderFilterableNote[]): FolderFilterOptions {
  const tags = new Map<string, string>();
  const mentions = new Map<string, string>();
  for (const note of notes) {
    for (const tag of note.tags ?? []) if (!tags.has(tag.normalized)) tags.set(tag.normalized, `#${tag.display}`);
    for (const mention of note.mentions ?? [])
      if (!mentions.has(mention.identity)) mentions.set(mention.identity, `@${mention.display}`);
  }
  const options = (values: Map<string, string>) =>
    [...values]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label, "ru-RU") || left.value.localeCompare(right.value));
  return { tags: options(tags), mentions: options(mentions) };
}
export function folderFilterLabel(group: keyof FolderFilters, value: string, options: FolderFilterOptions): string {
  return (
    options[group].find((option) => option.value === value)?.label ??
    (group === "tags" ? `#${value}` : value.startsWith("text:") ? `@${value.slice(5)}` : editorText("@Участник"))
  );
}

/** Place after the last visible item but before a hidden tail, using real IDs. */
export function filteredInsertionBeforeId(
  fullIds: readonly string[],
  visibleIds: readonly string[],
  beforeId: string | null,
  movingId: string,
): string | null {
  if (beforeId !== null) return beforeId;
  const visible = visibleIds.filter((id) => id !== movingId);
  if (!visible.length) return null;
  const full = fullIds.filter((id) => id !== movingId);
  return full[full.indexOf(visible[visible.length - 1]!) + 1] ?? null;
}
