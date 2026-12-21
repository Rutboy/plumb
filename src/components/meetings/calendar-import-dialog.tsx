import { editorText } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { FileUp, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { CalendarFields } from "./calendar-fields";
import { local, uuid } from "@/platform";
import { tFor } from "@/i18n";
import type { EventRecord } from "@/model";
import styles from "./meetings.module.css";
function FileSource({
  onFile,
  onPick,
  error,
  retry,
}: {
  onFile(file: File): void;
  onPick(): void;
  error: string;
  retry?: () => void;
}) {
  const [dragActive, setDragActive] = useState(false);
  return (
    <div className={styles.form}>
      <div
        aria-label={editorText("Область загрузки календаря")}
        className={`grid min-h-28 place-items-center rounded-xl border border-dashed p-4 text-center transition-colors ${dragActive ? "border-primary bg-primary/5" : "border-border bg-muted/30"}`}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          const file = event.dataTransfer.files[0];
          if (file) onFile(file);
        }}
      >
        <div className="grid justify-items-center gap-2 text-muted-foreground">
          <FileUp aria-hidden="true" className="size-5" />
          <span>{editorText("Перетащите файл сюда")}</span>
          <span className="ui-meta">{editorText(".ics, до 32 МБ")}</span>
        </div>
      </div>
      {error && (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      )}
      <Button type="button" variant="outline" onClick={onPick}>
        <Upload aria-hidden="true" />
        {retry ? editorText("Выбрать другой файл") : editorText("Выбрать файл")}
      </Button>
      {retry && (
        <Button type="button" onClick={retry}>
          {editorText("Повторить")}
        </Button>
      )}
    </div>
  );
}

export function CalendarImportDialog({ onClose }: { onClose(): void }) {
  const journal = useJournalController();
  const [selected, setSelected] = useState<string[]>([
    journal.spaces.find((s) => s.isSystem)?.id ?? journal.activeSpace.id,
  ]);
  const [target, setTarget] = useState("new"),
    [name, setName] = useState("iCalendar"),
    [color, setColor] = useState("blue");
  const [preview, setPreview] = useState<EventRecord[] | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const active = useRef(false);
  const writable = journal.data.calendars.map((c) => ({ ...c, title: c.name }));
  async function choose(file?: File, ticket?: string) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      if (file && (!file.name.toLowerCase().endsWith(".ics") || file.size > 32 * 1024 * 1024)) throw Error();
      const text = file ? await file.text() : await local.readCalendar(ticket);
      if (text === null) return;
      const { parseCalendar } = await import("@/calendar-data");
      const events = parseCalendar(text, "", tFor(journal.language)("Untitled"));
      setName(file?.name.replace(/\.ics$/i, "") || "iCalendar");
      setPreview(events);
    } catch {
      setError(editorText("Не удалось подготовить календарь"));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (preview) return;
    const listen = local.onDrop((drop) => {
      if (document.elementFromPoint(drop.x, drop.y)?.closest("[data-calendar-import]"))
        void choose(undefined, drop.ticket);
    });
    return () => {
      void listen.then((stop) => stop());
    };
  }, [preview]);
  const existing = new Map(
    journal.data.events.filter((e) => e.calendarId === target && e.importKey).map((e) => [e.importKey, e]),
  );
  const duplicates = preview?.filter((e) => existing.has(e.importKey)).length ?? 0;
  async function confirm() {
    if (!preview || active.current) return;
    active.current = true;
    setBusy(true);
    setError("");
    const id = target === "new" ? uuid() : target;
    const events = preview.filter((e) => !existing.has(e.importKey)).map((e) => ({ ...e, calendarId: id }));
    try {
      await journal.mutate(
        target === "new"
          ? { kind: "importCalendar", id, name, color, events, spaceIds: selected }
          : { kind: "importEvents", events },
      );
      onClose();
    } catch {
      setError(editorText("Не удалось импортировать события"));
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        data-calendar-import=""
        aria-describedby={undefined}
        closeDisabled={busy}
        className={styles.colors + " " + styles.importDialog}
      >
        <DialogHeader>
          <DialogTitle>{editorText("Импорт календаря")}</DialogTitle>
        </DialogHeader>
        {!preview ? (
          <FileSource onFile={(file) => void choose(file)} onPick={() => void choose()} error={error} />
        ) : (
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            <p>
              {editorText("События ·")} {preview.length}
            </p>
            <div className={styles.field}>
              <Label htmlFor="calendar-import-target">{editorText("Куда импортировать")}</Label>
              <Select
                value={target}
                onValueChange={(value) => {
                  setTarget(value);
                  setError("");
                }}
              >
                <SelectTrigger id="calendar-import-target" className="w-full">
                  <SelectValue placeholder={editorText("Выберите календарь")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">{editorText("Новый календарь")}</SelectItem>
                  {writable.map((calendar) => (
                    <SelectItem key={calendar.id} value={calendar.id}>
                      {calendar.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {target === "new" && (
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
            )}
            {duplicates > 0 && (
              <p role="status">
                {editorText("Дубликаты ·")} {duplicates}
                {editorText(". Существующие события сохранятся.")}
              </p>
            )}
            {error && <p role="alert">{error}</p>}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                {editorText("Отмена")}
              </Button>
              <Button
                type="submit"
                disabled={busy || (target === "new" ? !name.trim() || !selected.length : duplicates === preview.length)}
              >
                {preview.length ? editorText("Импортировать события") : editorText("Создать календарь")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
