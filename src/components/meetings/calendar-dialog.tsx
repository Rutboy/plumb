"use client";
import { editorText } from "@/i18n";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { CalendarFields } from "./calendar-fields";
import { uuid } from "@/platform";
import type { LocalCalendar } from "@/model";
import styles from "./meetings.module.css";
export function CalendarDialog({ existing, onClose }: { existing: LocalCalendar | null; onClose(): void }) {
  const journal = useJournalController();
  const [selected, setSelected] = useState<string[]>(
    existing?.spaceIds ?? [journal.spaces.find((s) => s.isSystem)?.id ?? journal.activeSpace.id],
  );
  const [name, setName] = useState(existing?.name ?? "");
  const [description, setDescription] = useState(existing?.description ?? "");
  const [color, setColor] = useState(existing?.color ?? "blue");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
  async function save(remove = false) {
    if (busy || (!remove && !selected.length)) return;
    setBusy(true);
    setError("");
    try {
      await journal.mutate(
        remove && existing
          ? { kind: "deleteCalendar", id: existing.id }
          : { kind: "calendar", id: existing?.id ?? uuid(), name, color, description, spaceIds: selected },
      );
      onClose();
    } catch {
      setError(editorText("Не удалось сохранить изменения. Попробуйте ещё раз."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !busy) onClose();
        }}
      >
        <DialogContent className={styles.colors}>
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <DialogHeader>
              <DialogTitle>{existing ? editorText("Настройки календаря") : editorText("Новый календарь")}</DialogTitle>
              <DialogDescription>{journal.activeSpace.name}</DialogDescription>
            </DialogHeader>
            <CalendarFields
              spaces={journal.spaces}
              selectedSpaces={selected}
              onSpacesChange={setSelected}
              name={name}
              onNameChange={setName}
              color={color}
              onColorChange={setColor}
              disabled={busy}
            />
            <div className={styles.field}>
              <Label htmlFor="calendar-description">{editorText("Описание")}</Label>
              <Textarea
                id="calendar-description"
                maxLength={4000}
                value={description}
                disabled={busy}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            {error && !confirm && <p role="alert">{error}</p>}
            <DialogFooter>
              {existing && (
                <Button type="button" variant="destructive" disabled={busy} onClick={() => setConfirm(true)}>
                  {editorText("Удалить календарь")}
                </Button>
              )}
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                {editorText("Отмена")}
              </Button>
              <Button type="submit" disabled={busy || !name.trim() || !selected.length}>
                {existing ? editorText("Сохранить") : editorText("Создать календарь")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{editorText("Удалить календарь?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {editorText("Календарь будет удалён из всех выбранных пространств. Связанные заметки сохранятся.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p role="alert">{error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => void save(true)}>
              {editorText("Удалить")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
