import { useState } from "react";
import { Control, Modal } from "./components";
import { tFor } from "./i18n";
import { dateKeySchema, localDateToDateKey, nextDateKey } from "./lib/date";
import type { EventRecord, Language, Mutation, Snapshot } from "./model";

function localInput(instant: string) {
  const date = new Date(instant);
  const pad = (value: number) => String(value).padStart(2, "0");
  return localDateToDateKey(date) + "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

export function CalendarInput({
  event,
  existing,
  language,
  data,
  close,
  mutate,
  report,
  openNote,
}: {
  event: EventRecord;
  existing: boolean;
  language: Language;
  data: Snapshot;
  close(): void;
  mutate(change: Mutation): Promise<void>;
  report(error: unknown): void;
  openNote(id: string): void;
}) {
  const t = tFor(language);
  const [draft, setDraft] = useState({
    ...event,
    start: event.allDay ? event.start : localInput(event.start),
    end: event.allDay ? event.end : localInput(event.end),
  });
  const [error, setError] = useState("");
  return (
    <Modal title={t(existing ? "Edit event" : "New event")} t={t} close={close}>
      <form
        onSubmit={(submit) => {
          submit.preventDefault();
          if (!draft.title.trim()) {
            setError(t("Event title is required"));
            return;
          }
          const start = dateKeySchema.safeParse(draft.start.slice(0, 10));
          const end = dateKeySchema.safeParse(draft.end.slice(0, 10));
          const startTime = new Date(draft.start);
          const endTime = new Date(draft.end);
          if (
            !start.success ||
            !end.success ||
            (!draft.allDay && [startTime, endTime].some((value) => Number.isNaN(value.getTime())))
          ) {
            setError(t("Invalid value"));
            return;
          }
          const from = draft.allDay ? start.data : startTime.toISOString();
          const to = draft.allDay ? end.data : endTime.toISOString();
          if (to < from || (draft.allDay && to === from)) {
            setError(t("End must follow start"));
            return;
          }
          void mutate({ kind: "event", event: { ...draft, start: from, end: to } })
            .then(close)
            .catch(report);
        }}
      >
        <label>
          {t("Title")}
          <input
            autoFocus
            required
            className="field"
            value={draft.title}
            onChange={(change) => setDraft({ ...draft, title: change.target.value })}
          />
        </label>
        <label>
          {t("Calendar")}
          <select
            className="field"
            value={draft.calendarId}
            onChange={(change) => setDraft({ ...draft, calendarId: change.target.value })}
          >
            {data.calendars.map((calendar) => (
              <option key={calendar.id} value={calendar.id}>
                {calendar.name}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-check">
          <input
            type="checkbox"
            checked={draft.allDay}
            onChange={(change) => {
              const allDay = change.target.checked;
              const start = dateKeySchema.safeParse(draft.start.slice(0, 10));
              if (!start.success) {
                setDraft({ ...draft, allDay, start: "", end: "" });
                return;
              }
              setDraft({
                ...draft,
                allDay,
                start: allDay ? start.data : start.data + "T09:00",
                end: allDay ? nextDateKey(start.data) : start.data + "T10:00",
              });
            }}
          />
          {t("All day")}
        </label>
        <label>
          {t("Start")}
          <input
            required
            className="field"
            type={draft.allDay ? "date" : "datetime-local"}
            value={draft.start}
            onChange={(change) => setDraft({ ...draft, start: change.target.value })}
          />
        </label>
        <label>
          {t("End")}
          <input
            required
            className="field"
            type={draft.allDay ? "date" : "datetime-local"}
            value={draft.end}
            onChange={(change) => setDraft({ ...draft, end: change.target.value })}
          />
        </label>
        <label>
          {t("Location")}
          <input
            className="field"
            value={draft.location}
            onChange={(change) => setDraft({ ...draft, location: change.target.value })}
          />
        </label>
        <label>
          {t("Description")}
          <textarea
            className="field"
            rows={3}
            value={draft.description}
            onChange={(change) => setDraft({ ...draft, description: change.target.value })}
          />
        </label>
        <label>
          {t("Linked note")}
          <select
            className="field"
            value={draft.noteId ?? ""}
            onChange={(change) => setDraft({ ...draft, noteId: change.target.value || null })}
          >
            <option value="">{t("None")}</option>
            {data.notes
              .filter((note) => !note.deletedAt || note.id === draft.noteId)
              .map((note) => (
                <option key={note.id} value={note.id}>
                  {note.title || note.day || t("Untitled")}
                </option>
              ))}
          </select>
        </label>
        {draft.noteId && <Control label={t("Open note")} onClick={() => openNote(draft.noteId!)} />}
        {error && <span role="alert">{error}</span>}
        <footer>
          {existing && (
            <Control
              tone="danger"
              label={t("Delete")}
              onClick={() => {
                if (window.confirm(t("Delete event?")))
                  void mutate({ kind: "deleteEvent", id: event.id }).then(close).catch(report);
              }}
            />
          )}
          <Control tone="primary" type="submit" label={t("Save")} />
        </footer>
      </form>
    </Modal>
  );
}
