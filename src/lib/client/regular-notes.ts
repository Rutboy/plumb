export interface RegularNoteSummary {
  id: string;
  spaceId?: string;
  folderId: string | null;
  area?: import("@/lib/smart-folders").NoteArea;
  title: string;
  preview: string;
  updatedAt: string;
  baseline?: string;
}

import { local, uuid } from "@/platform";
import type { Note } from "@/model";
import { createRegularNotePreview } from "@/lib/regular-note-content";
export { regularNoteDisplayTitle } from "@/lib/regular-note-display";
export function summary(note: Note, spaceId: string): RegularNoteSummary {
  let preview: string | undefined;
  return {
    id: note.id,
    title: note.title,
    spaceId,
    area: note.area.toUpperCase() as RegularNoteSummary["area"],
    folderId: note.folderId,
    get preview() {
      return (preview ??= createRegularNotePreview(note.markdown));
    },
    updatedAt: note.updatedAt,
  };
}
export async function createRegularNoteWithTitle(title: string, folderId: string, spaceId: string) {
  const id = await local.mutate<string>(spaceId, {
    kind: "createNote",
    id: uuid(),
    day: null,
    folderId,
    title: title.trim() || undefined,
  });
  return summary((await local.snapshot(spaceId)).notes.find((n) => n.id === id)!, spaceId);
}
