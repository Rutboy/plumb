"use client";

import { useCallback, useEffect, useState } from "react";
import { loadTasks, TASKS_CHANGED } from "@/lib/client/tasks";
import { dateKeyToLocalDate, localDateToDateKey, nextDateKey, type DateKey } from "@/lib/date";
import type { TaskListResponse, TaskView } from "@/lib/task-contract";

export function useTasks(spaceId: string, view: TaskView, date?: DateKey, includeClosed = false) {
  const [today, setToday] = useState(() => localDateToDateKey(new Date()));
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: TaskListResponse; state: "ready" | "error" } | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const retry = useCallback(() => setRefresh((value) => value + 1), []);
  const key = `${spaceId}:${view}:${date ?? ""}:${today}:${includeClosed}`;

  useEffect(() => {
    let midnightTimer: ReturnType<typeof setTimeout>;
    const scheduleMidnight = () => {
      clearTimeout(midnightTimer);
      const now = new Date();
      const nextMidnight = dateKeyToLocalDate(nextDateKey(localDateToDateKey(now)));
      midnightTimer = setTimeout(changed, Math.max(1, nextMidnight.getTime() - now.getTime()));
    };
    const changed = () => {
      setToday(localDateToDateKey(new Date()));
      retry();
      scheduleMidnight();
    };
    const visible = () => {
      if (document.visibilityState === "visible") changed();
    };
    const taskChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ spaceId?: string }>).detail;
      if (!detail?.spaceId || detail.spaceId === spaceId) changed();
    };
    const noteChanged = (event: Event) => {
      // Canonical task changes have their own scoped signal. Generic note
      // invalidation still refreshes ordinary autosave/import/area changes.
      const detail = (event as CustomEvent<{ taskMutation?: boolean; taskId?: string }>).detail;
      if (!detail?.taskMutation && !detail?.taskId) changed();
    };
    const events = ["focus", "online"];
    const noteEvents = ["notes-changed", "regular-notes-changed", "regular-note-canonical-stale"];
    for (const event of events) window.addEventListener(event, changed);
    for (const event of noteEvents) window.addEventListener(event, noteChanged);
    window.addEventListener(TASKS_CHANGED, taskChanged);
    document.addEventListener("visibilitychange", visible);
    scheduleMidnight();
    return () => {
      clearTimeout(midnightTimer);
      for (const event of events) window.removeEventListener(event, changed);
      for (const event of noteEvents) window.removeEventListener(event, noteChanged);
      window.removeEventListener(TASKS_CHANGED, taskChanged);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [spaceId, retry]);

  useEffect(() => {
    const abort = new AbortController();
    void loadTasks({ spaceId, view, date, today, includeClosed, signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) setLoaded({ key, data, state: "ready" });
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setLoaded((previous) => ({
            key,
            data: previous?.key === key ? previous.data : { tasks: [], canEdit: false },
            state: "error",
          }));
      });
    return () => abort.abort();
  }, [spaceId, view, date, today, includeClosed, refresh, key]);

  async function loadMore() {
    if (pageLoading || loaded?.key !== key || !loaded.data.nextCursor) return;
    const pageBase = loaded;
    setPageLoading(true);
    try {
      const data = await loadTasks({ spaceId, view, date, today, includeClosed, cursor: loaded.data.nextCursor });
      setLoaded((previous) =>
        previous === pageBase
          ? {
              key,
              state: "ready",
              data: {
                ...data,
                tasks: [
                  ...previous.data.tasks,
                  ...data.tasks.filter(
                    (task) => !previous.data.tasks.some((previousTask) => previousTask.id === task.id),
                  ),
                ],
              },
            }
          : previous,
      );
    } catch {
      setLoaded((previous) => (previous === pageBase ? { ...previous, state: "error" } : previous));
    } finally {
      setPageLoading(false);
    }
  }

  return {
    today,
    retry,
    loadMore,
    pageLoading,
    state: loaded?.key === key ? loaded.state : ("loading" as const),
    // Keep the unfiltered rows in state so a failed optimistic move can return
    // without a network read. Apply the same date rules as the server view.
    tasks:
      loaded?.key === key
        ? loaded.data.tasks.filter(
            (task) =>
              task.syncState !== "pending" ||
              (date
                ? task.effectiveDate === date
                : view === "overdue"
                  ? task.effectiveDate !== null && task.effectiveDate < today
                  : view === "upcoming"
                    ? task.effectiveDate !== null && task.effectiveDate >= today
                    : true),
          )
        : [],
    canEdit: loaded?.key === key ? loaded.data.canEdit : false,
    nextCursor: loaded?.key === key ? loaded.data.nextCursor : undefined,
  };
}
