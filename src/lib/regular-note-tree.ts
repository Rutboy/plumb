import { editorText } from "@/i18n";
import { compareNoteNames } from "@/lib/note-folder";

export interface RegularNoteTreeFolder {
  id: string;
  parentId: string | null;
  name: string;
}

export interface RegularNoteTreeNote {
  id: string;
  folderId: string | null;
  title: string;
}

export function sortedFolderChildren<T extends RegularNoteTreeFolder>(
  folders: readonly T[],
  parentId: string | null,
): T[] {
  return folders
    .filter((folder) => folder.parentId === parentId)
    .sort((left, right) => compareNoteNames(left.name, right.name) || left.id.localeCompare(right.id));
}

export function sortedNoteChildren<T extends RegularNoteTreeNote>(notes: readonly T[], folderId: string | null): T[] {
  return notes
    .filter((note) => note.folderId === folderId)
    .sort(
      (left, right) =>
        compareNoteNames(
          left.title.trim() || editorText("Без названия"),
          right.title.trim() || editorText("Без названия"),
        ) || left.id.localeCompare(right.id),
    );
}

export function descendantFolderIds(folders: readonly RegularNoteTreeFolder[], rootId: string): Set<string> {
  const result = new Set<string>();
  const pending = [rootId];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (result.has(id)) continue;
    result.add(id);
    for (const folder of folders) {
      if (folder.parentId === id) pending.push(folder.id);
    }
  }
  return result;
}

export function firstRegularNoteId(
  folders: readonly RegularNoteTreeFolder[],
  notes: readonly RegularNoteTreeNote[],
): string | null {
  const visited = new Set<string>();
  const visit = (parentId: string | null): string | null => {
    for (const folder of sortedFolderChildren(folders, parentId)) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      const nested = visit(folder.id);
      if (nested) return nested;
    }
    return sortedNoteChildren(notes, parentId)[0]?.id ?? null;
  };
  return visit(null) ?? sortedNoteChildren(notes, null)[0]?.id ?? null;
}

export function folderDisplayPaths(folders: readonly RegularNoteTreeFolder[]): Map<string, string> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const paths = new Map<string, string>();
  const visiting = new Set<string>();
  const resolve = (id: string): string => {
    const cached = paths.get(id);
    if (cached) return cached;
    const folder = byId.get(id);
    if (!folder) return "";
    if (visiting.has(id)) return folder.name;
    visiting.add(id);
    const parent = folder.parentId ? resolve(folder.parentId) : "";
    visiting.delete(id);
    const value = parent ? `${parent} / ${folder.name}` : folder.name;
    paths.set(id, value);
    return value;
  };
  for (const folder of folders) resolve(folder.id);
  return paths;
}
