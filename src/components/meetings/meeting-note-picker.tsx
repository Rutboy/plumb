"use client";

import { editorText } from "@/i18n";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import type { Snapshot } from "@/model";
import { folderDisplayPaths } from "@/lib/regular-note-tree";
type NoteChoice = { id: string; title: string; folder?: string };

export function MeetingNotePicker({
  snapshot,
  linkedNoteIds,
  locked,
  onSelect,
  onBack,
}: {
  snapshot: Snapshot;
  linkedNoteIds: readonly string[];
  locked: boolean;
  onSelect(id: string): void;
  onBack(): void;
}) {
  const paths = folderDisplayPaths(snapshot.folders);
  const data = snapshot.notes
    .filter((n) => !n.deletedAt && !n.day && n.area === "notes")
    .map((n) => ({
      id: n.id,
      title: n.title || editorText("Без названия"),
      folder: n.folderId ? paths.get(n.folderId) : undefined,
    }));
  const choices = useMemo(() => {
    const linked = new Set(linkedNoteIds);
    return data?.filter((note) => !linked.has(note.id)) ?? [];
  }, [data, linkedNoteIds]);
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">{editorText("Привязать заметку")}</h3>
        <Button variant="ghost" disabled={locked} onClick={onBack}>
          {editorText("Назад")}
        </Button>
      </div>
      {
        <Combobox<NoteChoice>
          inline
          open
          autoHighlight
          items={choices}
          value={null}
          disabled={locked}
          itemToStringLabel={(note) => note.title}
          itemToStringValue={(note) => note.id}
          onValueChange={(note) => {
            if (note) onSelect(note.id);
          }}
        >
          <ComboboxInput
            autoFocus
            aria-label={editorText("Найти заметку")}
            placeholder={editorText("Найти заметку…")}
            showTrigger={false}
            disabled={locked}
          />
          <ComboboxEmpty className="flex empty:p-0">{editorText("Заметки не найдены.")}</ComboboxEmpty>
          <ComboboxList className="max-h-48">
            {(note) => (
              <ComboboxItem key={note.id} value={note}>
                <span className="grid min-w-0 break-words">
                  <span>{note.title}</span>
                  {note.folder && <span className="text-xs text-muted-foreground">{note.folder}</span>}
                </span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </Combobox>
      }
    </div>
  );
}
