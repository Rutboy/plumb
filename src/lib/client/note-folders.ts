import type { Folder } from "@/model";
import type { NoteArea } from "@/lib/smart-folders";
export type ClientNoteFolder = Omit<Folder, "area"> & { area: NoteArea; spaceId: string };
export function folderSummary(folder: Folder, spaceId: string): ClientNoteFolder {
  return { ...folder, spaceId, area: folder.area === "archive" ? "ARCHIVE" : "NOTES" };
}
