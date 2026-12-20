"use client";
import { editorText } from "@/i18n";
import { useNoteListSource } from "@/hooks/use-note-list-source";
import { notePathForId } from "@/lib/app-view";

import type { ExperienceMode } from "@/components/journal/shared/experience";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { RegularNotesList } from "@/components/regular-notes-list";
import { firstRegularNoteId } from "@/lib/regular-note-tree";
import { useRouter } from "@/navigation";
import { useEffect, useMemo } from "react";

export function RegularNotesPage({ experience }: { experience: ExperienceMode }) {
  const controller = useJournalController();
  const router = useRouter();
  const source = useNoteListSource();
  const regularNotes = useMemo(
    () => controller.regularNotes.filter((n) => (n.area ?? "NOTES") === "NOTES"),
    [controller.regularNotes],
  );
  const noteFolders = useMemo(
    () => controller.noteFolders.filter((n) => (n.area ?? "NOTES") === "NOTES"),
    [controller.noteFolders],
  );

  useEffect(() => {
    if (experience !== "desktop" || controller.regularNotesState !== "ready" || regularNotes.length === 0) return;
    const id = firstRegularNoteId(noteFolders, regularNotes);
    if (id) router.replace(notePathForId(id, controller.activeSpace.id, source));
  }, [noteFolders, regularNotes, controller.regularNotesState, controller.activeSpace.id, experience, router, source]);

  if (experience === "desktop" && controller.regularNotesState === "ready" && regularNotes.length > 0) {
    return <div className="content-state">{editorText("Открываем последнюю заметку…")}</div>;
  }

  return (
    <div className="regular-notes-page">
      {false}
      <RegularNotesList
        account={controller.account}
        spaces={controller.spaces}
        activeSpace={controller.activeSpace}
        notes={controller.regularNotes}
        folders={controller.noteFolders}
        onFolderExpandedChange={controller.setFolderExpanded}
        state={controller.regularNotesState}
        creating={controller.creatingRegularNote}
        createError={controller.regularNoteCreateError}
        operationError={controller.regularNoteOperationError}
        onCreate={controller.createRegularNote}
        onCreateFolder={controller.createNoteFolder}
        onCreateBoard={controller.createBoard}
        onRenameFolder={controller.renameNoteFolder}
        onMoveFolder={controller.moveNoteFolder}
        onMoveNote={controller.moveRegularNote}
        onDeleteFolder={controller.deleteNoteFolder}
        onRetry={controller.retryRegularNotes}
        presentation="page"
      />
    </div>
  );
}
