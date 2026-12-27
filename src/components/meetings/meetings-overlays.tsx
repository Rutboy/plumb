import { useIsMobile } from "@/hooks/use-mobile";
import { CalendarImportDialog } from "./calendar-import-dialog";
import { editorText } from "@/i18n";
import { useCallback, useMemo, useState, type CSSProperties } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MeetingDialog, type MeetingDraftRange } from "@/components/meeting-dialog";
import { useMeetingsSession } from "./meetings-session";
import { CalendarDialog } from "./calendar-dialog";
import { EventDetail } from "./event-detail";
import type { MeetingAnchor } from "./meeting-overlay";
import { calendarColor } from "./calendar-colors";
import styles from "./meetings.module.css";

type CreatePresentation = {
  onCloseCreate(): void;
  returnCreateFocus(): void;
  onDraftRange(range: MeetingDraftRange | null, color: string): void;
};

export function MeetingsOverlays({
  onCloseCreate,
  returnCreateFocus,
  onDraftRange,
  eventAnchor,
  returnEventFocus,
}: CreatePresentation & { eventAnchor: MeetingAnchor | null; returnEventFocus(): void }) {
  const s = useMeetingsSession();
  const { setCalendarDialog } = s;
  const closeCalendar = useCallback(() => setCalendarDialog(null), [setCalendarDialog]);
  return (
    <>
      {s.importOpen && <CalendarImportDialog {...s.importOpen} onClose={() => s.setImportOpen(null)} />}
      {s.calendarDialog && (
        <CalendarDialog
          key={s.calendarDialog === "new" ? "new" : s.calendarDialog.id}
          existing={s.calendarDialog === "new" ? null : s.calendarDialog}
          onReplace={(target, trigger) => {
            closeCalendar();
            s.setImportOpen({ subscription: true, target, trigger });
          }}
          onClose={closeCalendar}
        />
      )}
      {s.seed && (
        <CreateMeeting
          onCloseCreate={onCloseCreate}
          returnCreateFocus={returnCreateFocus}
          onDraftRange={onDraftRange}
        />
      )}
      {s.selectedId && (
        <EventDetail
          key={s.selectedId}
          id={s.selectedId}
          anchor={eventAnchor}
          onClose={() => s.selectId(null)}
          returnFocus={returnEventFocus}
        />
      )}
    </>
  );
}
function CreateMeeting({ onCloseCreate, returnCreateFocus, onDraftRange }: CreatePresentation) {
  const s = useMeetingsSession();

  const writable = s.calendars.filter((c) => !c.subscription);
  const [calendarId, setCalendarId] = useState(writable[0]?.id ?? "");
  const anchor = useIsMobile() ? null : (s.seed?.anchor ?? null);
  const presentation = useMemo(() => ({ anchor, returnFocus: returnCreateFocus }), [anchor, returnCreateFocus]);
  const calendar = writable.find((c) => c.id === calendarId);
  const { color } = calendar ?? {};
  const preview = useCallback(
    (range: MeetingDraftRange | null) => onDraftRange(range, color ? calendarColor(color) : "var(--brand)"),
    [color, onDraftRange],
  );
  return (
    <MeetingDialog
      date={s.date}
      mode="create"
      timeZone={s.timeZone}
      allDayEnabled
      detailsEnabled
      initialAllDay={s.seed?.allDay}
      initialStart={s.seed?.start}
      initialEnd={s.seed?.end}
      presentation={presentation}
      onDraftRange={preview}
      calendarId={calendarId}
      canSubmit={Boolean(calendar)}
      onClose={onCloseCreate}
      fields={(pending) => (
        <div className="grid gap-2">
          <Label htmlFor="meeting-calendar">{editorText("Календарь")}</Label>
          <Select value={calendar?.id ?? ""} disabled={pending} onValueChange={setCalendarId}>
            <SelectTrigger id="meeting-calendar" className="w-full">
              <SelectValue placeholder={editorText("Выберите календарь")} />
            </SelectTrigger>
            <SelectContent className={styles.colors}>
              {writable.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  <span
                    className={styles.dot}
                    style={{ "--meeting-calendar-color": calendarColor(c.color) } as CSSProperties}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 truncate">{c.title}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!writable.length && (
            <p role="alert" className="text-sm text-destructive">
              {editorText("Нет календаря с правом создания встреч.")}
            </p>
          )}
        </div>
      )}
    />
  );
}
