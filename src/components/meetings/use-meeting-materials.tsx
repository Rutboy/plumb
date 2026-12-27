import { useEffect, useRef, useState } from "react";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { Button } from "@/components/ui/button";
import { editorText } from "@/i18n";
import { notePathForId } from "@/lib/app-view";
import { meetingNoteTitle } from "@/lib/meetings/time";
import type { EventRecord, Mutation } from "@/model";
import { local, uuid } from "@/platform";
import { useMeetingWrite } from "./use-meeting-write";

type MaterialChange = Extract<Mutation, { kind: "linkMeetingNote" | "unlinkMeetingNote" }>;

// Keep the exact destination and document UUID for a retry from either surface.
export function useMeetingMaterials(spaceId: string, onLinked?: () => void) {
  const journal = useJournalController();
  const { write, refreshOnly, refreshError } = useMeetingWrite();
  const [busyMeeting, setBusyMeeting] = useState<string | null>(null);
  const [failed, setFailed] = useState<MaterialChange | null>(null);
  const pending = useRef(false);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function commit(change: MaterialChange) {
    if (pending.current) return;
    pending.current = true;
    setBusyMeeting(change.id);
    const creates = change.kind === "linkMeetingNote" && change.title !== undefined;
    try {
      if (creates && (!(await journal.canLeave()) || !live.current)) return;
      if (spaceId === journal.activeSpace.id) await write(change);
      else await local.mutate(spaceId, change);
      if (!live.current) return;
      setFailed(null);
      if (creates) journal.router.push(notePathForId(change.noteId, spaceId));
      else onLinked?.();
    } catch {
      if (live.current) setFailed(change);
    } finally {
      pending.current = false;
      if (live.current) setBusyMeeting(null);
    }
  }

  function create(event: EventRecord, audio: boolean, zone?: string) {
    if (
      failed?.kind === "linkMeetingNote" &&
      failed.title !== undefined &&
      failed.id === event.id &&
      failed.audio === audio
    )
      return commit(failed);
    return commit({
      kind: "linkMeetingNote",
      id: event.id,
      noteId: uuid(),
      audio,
      title: meetingNoteTitle(
        event.title,
        new Date(event.start),
        event.timeZone ?? zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        event.allDay ? event.start : null,
      ),
    });
  }

  const error = failed && (
    <div role="alert" className="text-sm text-destructive">
      <p>{refreshError ?? editorText("Не удалось изменить связь. Попробуйте ещё раз.")}</p>
      <Button variant="ghost" disabled={busyMeeting !== null} onClick={() => void commit(failed)}>
        {refreshOnly ? editorText("Повторить") : editorText("Повторить сохранение")}
      </Button>
    </div>
  );
  return { create, commit, busyMeeting, refreshOnly, error, clearError: () => setFailed(null) };
}
