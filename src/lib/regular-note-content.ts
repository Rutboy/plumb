import { z } from "zod";
import { projectMarkdownForSearch } from "@/lib/markdown-search-text";

export const REGULAR_NOTE_TITLE_MAX_LENGTH = 200;
export const REGULAR_NOTE_PREVIEW_MAX_LENGTH = 120;

export const regularNoteTitleSchema = z.string().max(REGULAR_NOTE_TITLE_MAX_LENGTH);

export function createRegularNotePreview(markdown: string, maxLength = REGULAR_NOTE_PREVIEW_MAX_LENGTH): string {
  const plain = projectMarkdownForSearch(markdown)
    .text.replace(/<[^>]*>/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)(#{1,6}|>|[-+*]|\d+\.)\s+/g, "$1")
    .replace(/[`*_~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}
