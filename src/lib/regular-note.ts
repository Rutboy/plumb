import { z } from "zod";

export type RegularNoteId = string & { readonly __regularNoteId: unique symbol };

export const regularNoteIdSchema = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase() as RegularNoteId);

export function parseRegularNoteId(value: string): RegularNoteId {
  return regularNoteIdSchema.parse(value);
}

export function regularNoteKey(id: RegularNoteId): string {
  const safeId = regularNoteIdSchema.parse(id);
  return `notes/by-id/${safeId}.md`;
}
