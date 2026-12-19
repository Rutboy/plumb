import { z } from "zod";
import { noteFolderIdSchema } from "@/lib/note-folder";

export const smartFolderSchema = z.enum(["recent", "archive", "templates", "trash"]);
export type SmartFolder = z.infer<typeof smartFolderSchema>;
export type NoteArea = "NOTES" | "ARCHIVE" | "TEMPLATES";
export const SMART_FOLDERS = [
  { id: "recent", title: "Недавнее", empty: "Недавних заметок пока нет." },
  { id: "archive", title: "Архив", empty: "Архив пуст." },
  { id: "templates", title: "Шаблоны", empty: "Шаблонов пока нет." },
  { id: "trash", title: "Корзина", empty: "Корзина пуста." },
] as const;
export const noteDestinationSchema = z.union([noteFolderIdSchema, z.enum(["archive", "templates"])]).nullable();
export type NoteDestination = z.infer<typeof noteDestinationSchema>;

export class SmartFolderError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 409,
  ) {
    super(message);
  }
}
