import { z } from "zod";
import { regularNoteIdSchema } from "@/lib/regular-note";

export class KanbanError extends Error {
  constructor(
    readonly code: string,
    readonly status: 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = "KanbanError";
  }
}
export const kanbanColumnIdSchema = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
export const kanbanColumnNameSchema = z
  .string()
  .transform((value) => value.trim().normalize("NFC"))
  .pipe(z.string().min(1).max(200));
export const folderViewModeSchema = z.enum(["LIST", "BOARD"]);
export const setFolderViewSchema = z.object({ viewMode: folderViewModeSchema }).strict();
export const createKanbanColumnSchema = z.object({ name: kanbanColumnNameSchema }).strict();
export const updateKanbanColumnSchema = z.union([
  z.object({ name: kanbanColumnNameSchema }).strict(),
  z.object({ beforeId: kanbanColumnIdSchema.nullable() }).strict(),
]);
export const moveKanbanCardSchema = z
  .object({
    columnId: kanbanColumnIdSchema.nullable(),
    beforeId: regularNoteIdSchema.nullable().optional(),
  })
  .strict();
export const createKanbanCardSchema = z
  .object({
    title: z.string().max(200),
    columnId: kanbanColumnIdSchema,
  })
  .strict();

export interface KanbanColumnSummary {
  id: string;
  name: string;
  position: number;
}

export interface KanbanCardTag {
  normalized: string;
  display: string;
}

export interface KanbanCardMention {
  // Text labels and explicitly selected members have separate identities.
  identity: string;
  display: string;
}

export interface KanbanCardSummary {
  id: string;
  spaceId: string;
  folderId: string;
  area: import("@/lib/smart-folders").NoteArea;
  title: string;
  preview: string;
  tags: KanbanCardTag[];
  mentions: KanbanCardMention[];
  kanbanColumnId: string | null;
  kanbanPosition: number | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface KanbanBoard {
  folderId: string;
  viewMode: "LIST" | "BOARD";
  initialized: boolean;
  columns: KanbanColumnSummary[];
  notes: KanbanCardSummary[];
}
