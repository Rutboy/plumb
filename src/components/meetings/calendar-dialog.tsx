"use client";
import { CalendarSyncInfo } from "../calendar-sync-status";
import { subscriptionProblem } from "./use-calendar-import-job";
import { editorText, getLanguage } from "@/i18n";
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
import { useMeetingWrite } from "./use-meeting-write";
import { focusCalendarTrigger } from "./calendar-focus";
import { uuid } from "@/platform";
import type { LocalCalendar } from "@/model";
import styles from "./meetings.module.css";
export function CalendarDialog({
  existing,
  onClose,
  onConnections,
  onReplace,
}: {
  onConnections?: (trigger: HTMLElement | null) => void;
  onReplace?: (id: string, trigger: HTMLElement | null) => void;
  existing: LocalCalendar | null;
  onClose(): void;
}) {
  const journal = useJournalController();
  const current = journal.data.calendars.find((c) => c.id === existing?.id);
  const subscription = current?.subscription;
  const { write, refreshOnly, refreshError } = useMeetingWrite();
  const [trigger] = useState(() => document.activeElement as HTMLElement | null);
  const [calendarId] = useState(() => existing?.id ?? uuid());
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
      await write(
        remove && existing
          ? { kind: "deleteCalendar", id: existing.id }
          : { kind: "calendar", id: calendarId, name, color, description: description.trim(), spaceIds: selected },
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
        <DialogContent
          className={styles.colors}
          closeDisabled={busy}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            requestAnimationFrame(() => {
              if (document.activeElement?.closest('[data-slot="dialog-content"]')) return;
              const labels = ["Создать календарь", "Открыть навигацию", "Встречи"].map(editorText);
              focusCalendarTrigger(
                trigger,
                ...Array.from(document.querySelectorAll<HTMLButtonElement>("button[aria-label]")).filter((button) =>
                  labels.includes(button.ariaLabel ?? ""),
                ),
              );
            });
          }}
        >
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
              nameLocked={Boolean(existing?.dav)}
              name={name}
              onNameChange={setName}
              color={color}
              onColorChange={setColor}
              disabled={busy || refreshOnly}
            />
            <div className={styles.field}>
              <Label htmlFor="calendar-description">{editorText("Описание")}</Label>
              <Textarea
                id="calendar-description"
                maxLength={4000}
                value={description}
                disabled={busy || refreshOnly}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            {current?.dav && <CalendarSyncInfo status={current.dav} />}
            {existing?.dav && (
              <Button variant="ghost" type="button" disabled={busy} onClick={() => onConnections?.(trigger)}>
                {editorText("Настройки подключения")}
              </Button>
            )}
            {subscription && (
              <div className={styles.field}>
                <p className="ui-meta">
                  {editorText("Только чтение")} · {editorText("Последнее обновление")}{" "}
                  {new Date(subscription.lastSuccess * 1000).toLocaleString(getLanguage())}
                </p>
                {subscription.problem && (
                  <p role="status" className="ui-meta">
                    {subscriptionProblem(subscription.problem)}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy || refreshOnly}
                    onClick={() => onReplace?.(calendarId, trigger)}
                  >
                    {editorText("Изменить ссылку")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy || refreshOnly}
                    onClick={() => setConfirm(true)}
                  >
                    {editorText("Отключить подписку")}
                  </Button>
                </div>
              </div>
            )}
            {error && !confirm && <p role="alert">{refreshError ?? error}</p>}
            <DialogFooter>
              {existing && !existing.dav && !subscription && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy || refreshOnly}
                  onClick={() => setConfirm(true)}
                >
                  {editorText("Удалить календарь")}
                </Button>
              )}
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                {editorText("Отмена")}
              </Button>
              <Button type="submit" disabled={busy || !name.trim() || !selected.length}>
                {refreshOnly
                  ? editorText("Повторить")
                  : existing
                    ? editorText("Сохранить")
                    : editorText("Создать календарь")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={confirm}
        onOpenChange={(open) => {
          if (!busy) setConfirm(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {editorText(subscription ? "Отключить подписку?" : "Удалить календарь?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {subscription && editorText("Обновления подписки прекратятся.")}{" "}
              {editorText("Календарь будет удалён из всех выбранных пространств. Связанные заметки сохранятся.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <p role="alert">{refreshError ?? error}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{editorText("Отмена")}</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => void save(true)}>
              {refreshOnly ? editorText("Повторить") : editorText(subscription ? "Отключить подписку" : "Удалить")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
