import { editorText } from "@/i18n";
import { z } from "zod";
import { noteFolderIdSchema } from "@/lib/note-folder";

export const smartFolderSchema = z.enum(["recent", "archive", "templates", "trash"]);
export type SmartFolder = z.infer<typeof smartFolderSchema>;
export type NoteArea = "NOTES" | "ARCHIVE" | "TEMPLATES";
export const SMART_FOLDERS = [
  {
    id: "recent",
    get title() {
      return editorText("Недавнее");
    },
    get empty() {
      return editorText("Недавних заметок пока нет.");
    },
  },
  {
    id: "archive",
    get title() {
      return editorText("Архив");
    },
    get empty() {
      return editorText("Архив пуст.");
    },
  },
  {
    id: "templates",
    get title() {
      return editorText("Шаблоны");
    },
    get empty() {
      return editorText("Шаблонов пока нет.");
    },
  },
  {
    id: "trash",
    get title() {
      return editorText("Корзина");
    },
    get empty() {
      return editorText("Корзина пуста.");
    },
  },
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
