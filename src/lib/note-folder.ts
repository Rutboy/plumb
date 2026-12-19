import { z } from "zod";

export type NoteFolderId = string & { readonly __noteFolderId: unique symbol };

export const NOTE_FOLDER_NAME_MAX_LENGTH = 200;

export const noteFolderIdSchema = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase() as NoteFolderId);

export const noteFolderNameSchema = z
  .string()
  .transform((value) => value.trim().normalize("NFC"))
  .pipe(
    z
      .string()
      .min(1, "Название папки не может быть пустым")
      .max(NOTE_FOLDER_NAME_MAX_LENGTH, `Название папки не может быть длиннее ${NOTE_FOLDER_NAME_MAX_LENGTH} символов`)
      .refine((value) => value !== "." && value !== "..", "Недопустимое название папки")
      .refine((value) => !/[\\/]/u.test(value), "Название папки не может содержать / или \\")
      .refine((value) => !/[\u0000-\u001f\u007f-\u009f]/u.test(value), "Название папки содержит недопустимые символы"),
  );

export function noteFolderNameKey(name: string): string {
  return noteFolderNameSchema.parse(name).toLocaleLowerCase("ru-RU").normalize("NFC");
}

export function compareNoteNames(left: string, right: string): number {
  return left.localeCompare(right, "ru-RU", { numeric: true, sensitivity: "base" });
}

export interface NoteFolderSummary {
  id: NoteFolderId;
  spaceId?: import("@/lib/space").SpaceId;
  parentId: NoteFolderId | null;
  area?: import("@/lib/smart-folders").NoteArea;
  name: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export function noteFolderPaths(
  folders: readonly Pick<NoteFolderSummary, "id" | "parentId" | "name">[],
): Map<NoteFolderId, string[]> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const memo = new Map<NoteFolderId, string[]>();
  const visiting = new Set<NoteFolderId>();

  const resolve = (id: NoteFolderId): string[] => {
    const cached = memo.get(id);
    if (cached) return cached;
    const folder = byId.get(id);
    if (!folder) return [];
    if (visiting.has(id)) throw new Error("NOTE_FOLDER_CYCLE");
    visiting.add(id);
    const path = folder.parentId ? [...resolve(folder.parentId), folder.name] : [folder.name];
    visiting.delete(id);
    memo.set(id, path);
    return path;
  };

  for (const folder of folders) resolve(folder.id);
  return memo;
}
