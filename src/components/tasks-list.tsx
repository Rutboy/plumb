import { getLanguage } from "@/i18n";
import { editorText } from "@/i18n";
import { useNoteListSource } from "@/hooks/use-note-list-source";
import { notePathForId } from "@/lib/app-view";

import { Link } from "@/navigation";
import { format } from "date-fns";
import { ru } from "date-fns/locale";
import { CalendarDays, Check, CircleX, ExternalLink, MoreHorizontal, Repeat2, RotateCcw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { TaskActionDialog, type TaskDialogAction } from "@/components/task-action-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { dayPath } from "@/lib/app-view";
import { dateKeyToLocalDate, type DateKey } from "@/lib/date";
import { mutateTask, taskErrorMessage } from "@/lib/client/tasks";
import type { TaskAction, TaskItem } from "@/lib/task-contract";
import { describeTaskRecurrence } from "@/lib/tasks/recurrence";
import type { SpaceSummary } from "@/lib/space";
import { cn } from "@/lib/utils";
import styles from "./tasks.module.css";

export function taskSourceHref(
  task: TaskItem,
  space: Pick<SpaceSummary, "id" | "isDefault">,
  returnTo?: string,
): string {
  const source =
    task.source.kind === "REGULAR"
      ? notePathForId(task.source.noteId ?? "", task.spaceId, returnTo)
      : dayPath(space, task.source.date ?? "");
  return `${source}${source.includes("?") ? "&" : "?"}task=${encodeURIComponent(task.id)}`;
}

function taskDateLabel(date: DateKey): string {
  return format(dateKeyToLocalDate(date), "d MMM yyyy", { locale: getLanguage() === "ru" ? ru : undefined });
}

function TaskRow({
  task,
  space,
  today,
  canEdit,
  onChanged,
  onApply = mutateTask,
}: {
  task: TaskItem;
  space: SpaceSummary;
  today: DateKey;
  canEdit: boolean;
  onChanged?(): void;
  onApply?: typeof mutateTask;
}) {
  const [dialog, setDialog] = useState<TaskDialogAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const request = useRef<{ action: string; id: string } | null>(null);
  const source = useNoteListSource();
  const href = taskSourceHref(task, space, source);
  const terminal = task.status === "DONE" || task.status === "CANCELED";
  const sourceLabel =
    task.source.kind === "REGULAR"
      ? task.source.title.trim() || editorText("Без названия")
      : task.source.date
        ? `${editorText("Журнал ·")} ${taskDateLabel(task.source.date)}`
        : editorText("Журнал");

  async function apply(action: TaskAction) {
    if (pending.current) return;
    const key = `${task.version}:${JSON.stringify(action)}`;
    if (request.current?.action !== key) request.current = { action: key, id: crypto.randomUUID() };
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await onApply(task, action, request.current.id);
      onChanged?.();
    } catch (cause) {
      setError(taskErrorMessage(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <li className={styles.row} data-task-id={task.id} data-task-status={task.status} data-task-sync={task.syncState}>
      <div className={styles.rowMain}>
        <div className={styles.checkboxTarget}>
          <Checkbox
            checked={task.status === "DONE"}
            disabled={!canEdit || busy || Boolean(task.syncState)}
            aria-label={`${terminal ? editorText("Вернуть") : editorText("Выполнить")} ${editorText("задачу:")} ${task.text || editorText("без текста")}`}
            onCheckedChange={() => void apply({ action: "status", status: terminal ? "OPEN" : "DONE" })}
          />
        </div>
        <div className={styles.rowContent}>
          <Link href={href} className={cn(styles.taskText, terminal && styles.terminalText)}>
            {task.text || editorText("Задача без текста")}
          </Link>
          <div className={styles.metadata}>
            <Link
              href={href}
              className={cn(
                styles.source,
                task.source.kind === "JOURNAL" &&
                  !terminal &&
                  task.effectiveDate &&
                  task.effectiveDate < today &&
                  styles.overdue,
              )}
            >
              {sourceLabel}
            </Link>
            {task.effectiveDate && task.source.kind === "REGULAR" && (
              <span className={cn(styles.date, !terminal && task.effectiveDate < today && styles.overdue)}>
                <CalendarDays size={16} aria-hidden="true" />
                {taskDateLabel(task.effectiveDate)}
                {!terminal && task.effectiveDate < today && (
                  <span className="sr-only">{editorText(", просрочена")}</span>
                )}
              </span>
            )}
            {task.recurrence && (
              <span className={styles.repeat}>
                <Repeat2 size={16} aria-hidden="true" />
                {getLanguage() === "ru"
                  ? describeTaskRecurrence(task.recurrence)
                  : task.recurrence.interval === 1
                    ? { DAY: "Daily", WEEKDAY: "Weekdays", WEEK: "Weekly", MONTH: "Monthly", YEAR: "Yearly" }[
                        task.recurrence.unit
                      ]
                    : "Every " + task.recurrence.interval + " " + task.recurrence.unit.toLowerCase() + "s"}
              </span>
            )}
            {task.status === "CANCELED" && <span>{editorText("Отменена")}</span>}
            {busy && <span role="status">{editorText("Сохранение…")}</span>}
            {task.syncState === "error" && (
              <span className="text-destructive">{editorText("Синхронизация приостановлена")}</span>
            )}
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={styles.menuButton}
              aria-label={`${editorText("Действия с задачей:")} ${task.text || editorText("без текста")}`}
              disabled={busy}
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60 max-w-[calc(100vw-24px)]" collisionPadding={12}>
            <DropdownMenuItem asChild>
              <Link href={href}>
                <ExternalLink aria-hidden="true" />
                {task.source.kind === "REGULAR" ? editorText("Открыть исходную заметку") : editorText("Открыть день")}
              </Link>
            </DropdownMenuItem>
            {canEdit && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={Boolean(task.syncState)}
                  onSelect={() => void apply({ action: "status", status: terminal ? "OPEN" : "DONE" })}
                >
                  {terminal ? <RotateCcw aria-hidden="true" /> : <Check aria-hidden="true" />}
                  {terminal ? editorText("Вернуть задачу") : editorText("Выполнить")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setDialog("schedule")}>
                  <CalendarDays aria-hidden="true" />
                  {task.source.kind === "JOURNAL" || task.plannedDate
                    ? editorText("Перенести")
                    : editorText("Запланировать")}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={terminal} onSelect={() => setDialog("recurrence")}>
                  <Repeat2 aria-hidden="true" />
                  {editorText("Повторять")}
                </DropdownMenuItem>
                {!terminal && (
                  <DropdownMenuItem onSelect={() => void apply({ action: "status", status: "CANCELED" })}>
                    <CircleX aria-hidden="true" />
                    {editorText("Отменить")}
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <TaskActionDialog
        task={task}
        open={Boolean(dialog)}
        initialAction={dialog ?? undefined}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        canEdit={canEdit}
        onChanged={() => onChanged?.()}
        onApply={onApply}
      />
    </li>
  );
}

export function TasksList({
  tasks,
  space,
  today,
  canEdit,
  onChanged,
  onApply,
}: {
  tasks: TaskItem[];
  space: SpaceSummary;
  today: DateKey;
  canEdit: boolean;
  onChanged?(): void;
  onApply?: typeof mutateTask;
}) {
  const ordered = useMemo(
    () =>
      [...tasks].sort((left, right) => {
        if (!left.effectiveDate && right.effectiveDate) return 1;
        if (left.effectiveDate && !right.effectiveDate) return -1;
        const dateOrder = (left.effectiveDate ?? "").localeCompare(right.effectiveDate ?? "");
        if (dateOrder) return dateOrder;
        const sourceOrder = left.source.title.localeCompare(right.source.title, "ru", {
          sensitivity: "base",
          numeric: true,
        });
        if (sourceOrder) return sourceOrder;
        return left.ordinal - right.ordinal || left.id.localeCompare(right.id);
      }),
    [tasks],
  );
  return (
    <ul className={styles.list}>
      {ordered.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          space={space}
          today={today}
          canEdit={canEdit}
          onChanged={onChanged}
          onApply={onApply}
        />
      ))}
    </ul>
  );
}
