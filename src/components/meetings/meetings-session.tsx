"use client";
import { editorText } from "@/i18n";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@/navigation";
import { useJournalController } from "@/components/journal/shared/journal-controller";

import { meetingsPath } from "@/lib/app-view";
import { localDateToDateKey, type DateKey } from "@/lib/date";
import type { EventRecord, LocalCalendar } from "@/model";
import { timeZoneSchema } from "@/lib/calendar/validation";
import { Button } from "@/components/ui/button";
import { local } from "@/platform";
import { expandMeetings, eventsInPeriod, projectFloating } from "@/lib/meetings/materialize";
import { parseDateKey, nextDateKey } from "@/lib/date";
export type MeetingSeed = {
  start: { date: DateKey; time: string };
  end?: { date: DateKey; time: string };
  allDay: boolean;
  anchor?: { getBoundingClientRect(): DOMRect; contextElement?: Element };
};
const Context = createContext<ReturnType<typeof useSession> | null>(null);
export const calendarViews = [
  {
    id: "dayGridMonth",
    get name() {
      return editorText("Месяц");
    },
  },
  {
    id: "timeGridWeek",
    get name() {
      return editorText("Неделя");
    },
  },
  {
    id: "timeGridDay",
    get name() {
      return editorText("День");
    },
  },
  {
    id: "listWeek",
    get name() {
      return editorText("Расписание");
    },
  },
] as const;
export type MeetingCalendarView = (typeof calendarViews)[number]["id"];
function readPreference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function storePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* In-memory preferences remain usable. */
  }
}
function useSession() {
  const journal = useJournalController(),
    router = useRouter();

  const active = journal.view.kind === "meetings";
  const date =
    journal.view.kind === "meetings" || journal.view.kind === "day"
      ? journal.view.date
      : localDateToDateKey(new Date());
  const preferenceKey = `kakdela:meetings:${journal.account.accountId}`;
  const [view, setViewState] = useState<MeetingCalendarView>(() => {
    const stored = readPreference(`${preferenceKey}:view`);
    return calendarViews.find((v) => v.id === stored)?.id ?? (window.innerWidth <= 1000 ? "listWeek" : "timeGridWeek");
  });
  const [timeZone, setZone] = useState(
    () =>
      timeZoneSchema.safeParse(readPreference(`${preferenceKey}:zone`)).data ??
      Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const calendars = useMemo(
    () => journal.data.calendars.map((c) => ({ ...c, title: c.name, color: c.color ?? "blue" })),
    [journal.data.calendars],
  );
  const events = useMemo(
    () =>
      journal.data.events.map((e) => ({
        ...projectFloating(e, timeZone),
        color: calendars.find((c) => c.id === e.calendarId)?.color ?? "blue",
      })),
    [calendars, journal.data.events, timeZone],
  );
  const journalDay = journal.view.kind === "day" ? journal.view.date : null;
  const start = journalDay ?? (active ? period?.from : undefined);
  const end = journalDay ? nextDateKey(journalDay) : active ? period?.to : undefined;
  const rangeEvents = useMemo(
    () => (active && period ? eventsInPeriod(events, period, timeZone) : []),
    [active, events, period, timeZone],
  );
  const [rangeState, setRangeState] = useState<"ready" | "pending" | "error" | "stale">("ready");
  const covered = useRef("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    async function prepare() {
      const zone = journalDay ? Intl.DateTimeFormat().resolvedOptions().timeZone : timeZone;
      const signature = JSON.stringify([journal.data.icsStamp, start, end, zone]);
      if (start && end && journal.data.icsStamp && covered.current !== signature) {
        setRangeState("pending");
        let after: string | undefined;
        let changed = false;
        for (;;) {
          const result = await local.expandCalendar(journal.activeSpace.id, start, end, zone, after);
          if (!current) return;
          changed ||= result.changed;
          if (result.stamp !== journal.data.icsStamp) {
            await journal.reload();
            return;
          }
          if (result.complete) break;
          if (!result.changed && !result.after) throw Error("Incomplete calendar");
          after = result.after ?? after;
        }
        // An interrupted earlier request can have committed its final page
        // without delivering the new snapshot. Read back even on a no-op.
        await journal.reload();
        covered.current = signature;
        if (changed || !current) return;
      }
      if (start && end && journal.data.series?.length) {
        const occurrences = expandMeetings(
          journal.data,
          parseDateKey(start),
          parseDateKey(end),
          journalDay ? Intl.DateTimeFormat().resolvedOptions().timeZone : timeZone,
          "batch",
        );
        if (occurrences.length) {
          setRangeState("pending");
          await journal.mutate({ kind: "materializeMeetings", occurrences });
          return;
        }
      }
      if (start && end && calendars.some((c) => c.dav)) {
        setRangeState("pending");
        const fresh = await local.calendarCoverage(journal.activeSpace.id, start, end);
        if (current) setRangeState(fresh ? "ready" : "stale");
      } else if (current) setRangeState("ready");
    }
    void prepare().catch(() => {
      if (current) setRangeState("error");
    });
    return () => {
      current = false;
    };
  }, [start, end, timeZone, journal.data, journalDay, attempt]);
  const hiddenKey = `${preferenceKey}:${journal.activeSpace.id}:hidden`;
  const [hidden, setHidden] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(readPreference(hiddenKey) ?? "[]");
      return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  });
  const visibility = useRef(hidden);
  const [query, setQuery] = useState("");
  const [selectedId, selectId] = useState<string | null>(null);
  useEffect(() => {
    if (active && journal.viewPath) {
      const id = new URLSearchParams(journal.viewPath.split("?")[1]).get("meeting");
      if (id) selectId(id);
    }
  }, [active, journal.viewPath]);
  const [seed, setSeed] = useState<MeetingSeed | null>(null);
  const [calendarDialog, setCalendarDialog] = useState<LocalCalendar | "new" | null>(null);
  useEffect(() => {
    if (!active) {
      setSeed(null);
      selectId(null);
      setCalendarDialog(null);
      setQuery("");
    }
  }, [active]);
  useEffect(() => {
    if (selectedId && !journal.data.events.some((e) => e.id === selectedId)) selectId(null);
  }, [selectedId, journal.data.events]);
  useEffect(() => {
    if (
      calendarDialog &&
      calendarDialog !== "new" &&
      calendarDialog.dav &&
      !calendars.some((c) => c.id === calendarDialog.id)
    )
      setCalendarDialog(null);
  }, [calendarDialog, calendars]);
  const eventTrigger = useRef<HTMLElement | null>(null);
  const [connections, setConnections] = useState<{ trigger: HTMLElement | null } | null>(null);
  const [importOpen, setImportOpen] = useState<{
    subscription: boolean;
    target?: string;
    trigger: HTMLElement | null;
  } | null>(null);
  const setDate = (next: DateKey, force = false) => {
    if (force || next !== date || !active) router.replace(meetingsPath(journal.activeSpace, next));
  };
  const setView = (value: MeetingCalendarView) => {
    setViewState(value);
    storePreference(`${preferenceKey}:view`, value);
  };
  const setTimeZone = (value: string) => {
    const parsed = timeZoneSchema.safeParse(value);
    if (parsed.success) {
      setZone(parsed.data);
      storePreference(`${preferenceKey}:zone`, parsed.data);
    }
  };
  const toggle = (id: string, visible: boolean) => {
    // Persist before navigation can discard the pending React update.
    const old = visibility.current;
    const next = visible ? old.filter((value) => value !== id) : [...new Set([...old, id])];
    visibility.current = next;
    storePreference(hiddenKey, JSON.stringify(next));
    setHidden(next);
  };
  const openEvent = (event: EventRecord, trigger?: HTMLElement) => {
    eventTrigger.current = trigger ?? (document.activeElement as HTMLElement);
    selectId(event.id);
  };

  return {
    active,
    date,
    setDate,
    view,
    setView,
    timeZone,
    setTimeZone,
    setPeriod,
    period,
    rangeEvents,
    rangeState,
    retryRange: () => retry((n) => n + 1),
    events,
    calendars,
    hidden,
    toggle,
    query,
    setQuery,
    selectedId,
    selectId,
    eventTrigger,
    openEvent,
    seed,
    setSeed,
    calendarDialog,
    setCalendarDialog,
    workspace: journal.activeSpace.id,
    connections,
    setConnections,
    importOpen,
    setImportOpen,
  };
}
export function MeetingsSessionProvider({ children }: { children: ReactNode }) {
  const journal = useJournalController();
  return <Session key={`${journal.account.accountId}:${journal.activeSpace.id}`}>{children}</Session>;
}
function Session({ children }: { children: ReactNode }) {
  const session = useSession();
  return <Context.Provider value={session}>{children}</Context.Provider>;
}
export const MeetingsSessionScope = Context.Provider;
export function useMeetingsSession() {
  const value = useContext(Context);
  if (!value) throw new Error("MeetingsSessionProvider is required");
  return value;
}

export function MeetingRangeStatus() {
  const { rangeState, retryRange } = useMeetingsSession();
  if (rangeState === "ready") return null;
  if (rangeState === "stale")
    return (
      <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
        {editorText("Данные внешних календарей за этот период могут быть неполными.")}
      </p>
    );
  if (rangeState === "pending")
    return (
      <p role="status" className="px-3 py-2 text-sm text-muted-foreground">
        {editorText("Загружаем встречи…")}
      </p>
    );
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 px-3 text-sm">
      {editorText("Не удалось загрузить повторяющиеся встречи.")}
      <Button variant="ghost" onClick={retryRange}>
        {editorText("Повторить")}
      </Button>
    </div>
  );
}
