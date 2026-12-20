"use client";

import { editorText } from "@/i18n";
import { Link } from "@/navigation";
import { useState, type ReactNode } from "react";
import { TasksList } from "@/components/tasks-list";
import { useTasks } from "@/components/use-tasks";
import { useJournalController } from "@/components/journal/shared/journal-controller";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { tasksPath } from "@/lib/app-view";
import { TASK_VIEWS, type TaskItem, type TaskView } from "@/lib/task-contract";
import type { SpaceSummary } from "@/lib/space";
import type { DateKey } from "@/lib/date";
import type { mutateTask } from "@/lib/client/tasks";
import styles from "./tasks.module.css";

export function TasksPage({ filter }: { filter: TaskView }) {
  const { activeSpace } = useJournalController();
  const [includeClosed, setIncludeClosed] = useState(false);
  const listing = useTasks(activeSpace.id, filter, undefined, includeClosed);
  return (
    <TasksPageView
      filter={filter}
      activeSpace={activeSpace}
      includeClosed={includeClosed}
      setIncludeClosed={setIncludeClosed}
      listing={listing}
    />
  );
}

// The same presentation can be driven without persistence in development previews.
export function TasksPageView({
  filter,
  activeSpace,
  includeClosed,
  setIncludeClosed,
  listing,
  syncStatus,
  onViewChange,
  onApply,
  filterButton: FilterButton = Button,
}: {
  filter: TaskView;
  activeSpace: SpaceSummary;
  includeClosed: boolean;
  setIncludeClosed(value: boolean): void;
  listing: {
    tasks: TaskItem[];
    state: "loading" | "ready" | "error";
    today: DateKey;
    canEdit: boolean;
    nextCursor?: string | null;
    pageLoading: boolean;
    retry(): void;
    loadMore(): void | Promise<void>;
  };
  syncStatus?: ReactNode;
  onViewChange?(view: TaskView): void;
  onApply?: typeof mutateTask;
  filterButton?: typeof Button;
}) {
  const selected = TASK_VIEWS.find((view) => view.id === filter)!;
  return (
    <section className={`regular-notes-page ${styles.page}`} aria-label={`${editorText("Задачи ·")} ${selected.title}`}>
      <header className={`regular-notes-page-header ${styles.header}`}>
        <div>
          <h1>{editorText("Задачи")}</h1>
          <p>{activeSpace.name}</p>
        </div>
      </header>
      <nav className={styles.filters} aria-label={editorText("Фильтры задач")}>
        {TASK_VIEWS.map((view) =>
          onViewChange ? (
            <FilterButton
              key={view.id}
              variant={view.id === filter ? "secondary" : "ghost"}
              aria-current={view.id === filter ? "page" : undefined}
              onClick={() => onViewChange(view.id)}
            >
              {view.title}
            </FilterButton>
          ) : (
            <Button key={view.id} asChild variant={view.id === filter ? "secondary" : "ghost"}>
              <Link href={tasksPath(activeSpace, view.id)} aria-current={view.id === filter ? "page" : undefined}>
                {view.title}
              </Link>
            </Button>
          ),
        )}
      </nav>
      <div className={styles.closedFilter}>
        <Checkbox
          id="tasks-include-closed"
          aria-label={editorText("Показать завершённые и отменённые")}
          checked={includeClosed}
          onCheckedChange={(checked) => setIncludeClosed(checked === true)}
        />
        <Label htmlFor="tasks-include-closed">
          {editorText("Показать завершённые")}
          <span className="sr-only"> {editorText("и отменённые")}</span>
        </Label>
      </div>
      {activeSpace.role === "VIEWER" && <p className={styles.hint}>{editorText("Только просмотр")}</p>}
      {syncStatus}
      {listing.state === "loading" && (
        <p className={styles.state} role="status">
          {editorText("Загружаем задачи…")}
        </p>
      )}
      {listing.state === "error" && (
        <div role="alert" className={styles.state}>
          <p>{editorText("Не удалось загрузить задачи. Проверьте соединение и попробуйте ещё раз.")}</p>
          <Button variant="link" onClick={listing.retry}>
            {editorText("Повторить")}
          </Button>
        </div>
      )}
      {listing.state === "ready" && !listing.tasks.length && (
        <p className={styles.state}>
          {includeClosed ? editorText("В этом представлении задач пока нет.") : selected.empty}
        </p>
      )}
      {listing.tasks.length > 0 && (
        <TasksList
          tasks={listing.tasks}
          space={activeSpace}
          today={listing.today}
          canEdit={listing.canEdit && activeSpace.role !== "VIEWER"}
          onApply={onApply}
        />
      )}
      {listing.nextCursor && (
        <Button variant="ghost" disabled={listing.pageLoading} className="mt-4" onClick={() => void listing.loadMore()}>
          {listing.pageLoading ? editorText("Загружаем…") : editorText("Показать ещё")}
        </Button>
      )}
    </section>
  );
}
