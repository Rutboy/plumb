"use client";

import { editorText } from "@/i18n";
import { TasksList } from "@/components/tasks-list";
import { useTasks } from "@/components/use-tasks";
import { Button } from "@/components/ui/button";
import type { DateKey } from "@/lib/date";
import type { SpaceSummary } from "@/lib/space";
import styles from "./tasks.module.css";

export function JournalLinkedTasks({
  date,
  space,
  readOnly = false,
}: {
  date: DateKey;
  space: SpaceSummary;
  readOnly?: boolean;
}) {
  const listing = useTasks(space.id, "notes", date);
  if (!listing.tasks.length && listing.state !== "error") return null;
  return (
    <section className={styles.linked} aria-label={editorText("Задачи из заметок на этот день")}>
      <h2>{editorText("Из заметок")}</h2>
      {listing.state === "error" && (
        <div role="alert" className={styles.state}>
          <p>{editorText("Не удалось загрузить запланированные задачи.")}</p>
          <Button variant="link" onClick={listing.retry}>
            {editorText("Повторить")}
          </Button>
        </div>
      )}
      <TasksList
        tasks={listing.tasks}
        space={space}
        today={listing.today}
        canEdit={!readOnly && listing.canEdit && space.role !== "VIEWER"}
      />
      {listing.nextCursor && (
        <Button variant="ghost" disabled={listing.pageLoading} onClick={() => void listing.loadMore()}>
          {editorText("Показать ещё")}
        </Button>
      )}
    </section>
  );
}
