"use client";

import { editorText } from "@/i18n";
import { useEffect, useRef, useState } from "react";
import { CalendarDays, Repeat2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { JournalDatePicker } from "@/components/journal-date-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { dateKeyToLocalDate, localDateToDateKey, nextDateKey, nextMondayDateKey, type DateKey } from "@/lib/date";
import { loadTask, mutateTask, taskErrorMessage } from "@/lib/client/tasks";
import type { TaskAction, TaskItem, TaskRecurrence } from "@/lib/task-contract";

export type TaskDialogAction = "schedule" | "recurrence" | "cancel" | "reopen";

type RepeatChoice = "none" | "daily" | "weekly" | "weekdays" | "monthly" | "yearly" | "custom";
function repeatChoice(rule: TaskRecurrence | null): RepeatChoice {
  if (!rule) return "none";
  if (rule.interval !== 1) return "custom";
  return ({ DAY: "daily", WEEK: "weekly", WEEKDAY: "weekdays", MONTH: "monthly", YEAR: "yearly" } as const)[rule.unit];
}

function TaskActionForm({
  task,
  canEdit,
  initialAction,
  onChanged,
  onAccepted,
  onClose,
  onApply = mutateTask,
}: {
  task: TaskItem;
  canEdit: boolean;
  initialAction?: TaskDialogAction;
  onAccepted(task: TaskItem | null): void;
  onChanged?(task: TaskItem | null): void | Promise<void>;
  onClose(): void;
  onApply?: typeof mutateTask;
}) {
  const [mode, setMode] = useState<TaskDialogAction>(initialAction ?? "schedule");
  const [date, setDate] = useState<DateKey | null>(task.effectiveDate);
  const [month, setMonth] = useState(() => dateKeyToLocalDate(task.effectiveDate ?? localDateToDateKey(new Date())));
  const [repeat, setRepeat] = useState<RepeatChoice>(repeatChoice(task.recurrence));
  const [unit, setUnit] = useState<"DAY" | "WEEK" | "MONTH">(
    task.recurrence?.unit === "WEEK" || task.recurrence?.unit === "MONTH" ? task.recurrence.unit : "DAY",
  );
  const [interval, setInterval] = useState(String(task.recurrence?.interval ?? 1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const request = useRef<{ action: string; id: string } | null>(null);
  const today = localDateToDateKey(new Date());
  const title =
    mode === "recurrence"
      ? editorText("Повторять задачу")
      : mode === "cancel"
        ? editorText("Отменить задачу")
        : mode === "reopen"
          ? editorText("Вернуть задачу")
          : task.source.kind === "JOURNAL"
            ? editorText("Перенести задачу")
            : editorText("Запланировать задачу");
  const validInterval = /^\d+$/.test(interval) && Number(interval) >= 1 && Number(interval) <= 365;
  const planningAllowed = task.source.kind === "JOURNAL" || !task.source.area || task.source.area === "NOTES";

  async function apply(action: TaskAction) {
    if (pending.current || !canEdit) return;
    const key = JSON.stringify(action);
    if (request.current?.action !== key) request.current = { action: key, id: crypto.randomUUID() };
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await onApply(task, action, request.current.id);
      onAccepted(result);
      onClose();
      // The Store transaction committed. Other views refresh independently.
      void Promise.resolve()
        .then(() => onChanged?.(result))
        .catch(() => undefined);
    } catch (cause) {
      setError(taskErrorMessage(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function saveRecurrence() {
    if (repeat === "none") {
      void apply({ action: "recurrence", recurrence: null });
      return;
    }
    const units = { daily: "DAY", weekly: "WEEK", weekdays: "WEEKDAY", monthly: "MONTH", yearly: "YEAR" } as const;
    const recurrence: TaskRecurrence = {
      version: 1,
      unit: repeat === "custom" ? unit : units[repeat],
      interval: repeat === "custom" ? Number(interval) : 1,
      startDate: task.recurrence?.startDate ?? task.effectiveDate ?? today,
    };
    void apply({ action: "recurrence", recurrence });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription className="break-words">{task.text || editorText("Задача без текста")}</DialogDescription>
      </DialogHeader>
      {(mode === "schedule" || mode === "recurrence") && (
        <div className="flex flex-wrap gap-1" aria-label={editorText("Настройки задачи")}>
          <Button
            variant={mode === "schedule" ? "secondary" : "ghost"}
            disabled={busy}
            onClick={() => {
              setMode("schedule");
              setError(null);
            }}
          >
            <CalendarDays aria-hidden="true" />
            {editorText("Дата")}
          </Button>
          <Button
            variant={mode === "recurrence" ? "secondary" : "ghost"}
            disabled={busy}
            onClick={() => {
              setMode("recurrence");
              setError(null);
            }}
          >
            <Repeat2 aria-hidden="true" />
            {editorText("Повторение")}
          </Button>
        </div>
      )}
      {mode === "schedule" && (
        <>
          <p className="text-sm text-muted-foreground">
            {!planningAllowed
              ? editorText("Задачи архива и шаблонов не участвуют в планировании. Верните заметку в обычные заметки.")
              : task.source.kind === "JOURNAL"
                ? editorText("Задача вместе с вложенным содержимым переместится в запись выбранного дня.")
                : editorText("Задача останется в исходной заметке и появится в журнале выбранного дня.")}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button
              variant="outline"
              disabled={busy || !canEdit}
              onClick={() => {
                setDate(today);
                setMonth(dateKeyToLocalDate(today));
              }}
            >
              {editorText("Сегодня")}
            </Button>
            <Button
              variant="outline"
              disabled={busy || !canEdit}
              onClick={() => {
                setDate(nextDateKey(today));
                setMonth(dateKeyToLocalDate(nextDateKey(today)));
              }}
            >
              {editorText("Завтра")}
            </Button>
            <Button
              variant="outline"
              disabled={busy || !canEdit}
              onClick={() => {
                const monday = nextMondayDateKey(localDateToDateKey(new Date()));
                setDate(monday);
                setMonth(dateKeyToLocalDate(monday));
              }}
            >
              {editorText("На понедельник")}
            </Button>
            {task.source.kind === "REGULAR" && (
              <Button variant="ghost" disabled={busy || !canEdit} onClick={() => setDate(null)}>
                {editorText("Без даты")}
              </Button>
            )}
          </div>
          <JournalDatePicker
            mode="single"
            month={month}
            onMonthChange={setMonth}
            selected={date ? dateKeyToLocalDate(date) : undefined}
            onSelect={(selected) => setDate(selected ? localDateToDateKey(selected) : null)}
            disabled={!canEdit || busy}
          />
        </>
      )}
      {mode === "recurrence" && (
        <div className="min-w-0 flex flex-col gap-4">
          <div className="min-w-0 flex flex-col gap-2">
            <Label htmlFor="task-repeat">{editorText("Повторение")}</Label>
            <Select
              value={repeat}
              disabled={busy || !canEdit}
              onValueChange={(value) => setRepeat(value as RepeatChoice)}
            >
              <SelectTrigger id="task-repeat" className="w-full">
                <SelectValue className="min-w-0" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{editorText("Не повторять")}</SelectItem>
                <SelectItem value="daily">{editorText("Каждый день")}</SelectItem>
                <SelectItem value="weekly">{editorText("Каждую неделю")}</SelectItem>
                <SelectItem value="weekdays">{editorText("По будням")}</SelectItem>
                <SelectItem value="monthly">{editorText("Каждый месяц")}</SelectItem>
                <SelectItem value="yearly">{editorText("Каждый год")}</SelectItem>
                <SelectItem value="custom">{editorText("Свой интервал")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {repeat === "custom" && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="w-20 max-w-full shrink-0">
                <Label htmlFor="task-repeat-interval">{editorText("Каждые")}</Label>
                <Input
                  id="task-repeat-interval"
                  className="mt-2"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={365}
                  value={interval}
                  disabled={busy || !canEdit}
                  aria-invalid={!validInterval}
                  onChange={(event) => setInterval(event.target.value)}
                />
              </div>
              <Select value={unit} disabled={busy || !canEdit} onValueChange={(value) => setUnit(value as typeof unit)}>
                <SelectTrigger className="w-32 max-w-full shrink-0" aria-label={editorText("Единица повторения")}>
                  <SelectValue className="min-w-0" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="DAY">{editorText("дней")}</SelectItem>
                  <SelectItem value="WEEK">{editorText("недель")}</SelectItem>
                  <SelectItem value="MONTH">{editorText("месяцев")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <p className="text-sm text-muted-foreground">
            {editorText(
              "После выполнения или отмены появится следующее повторение. История выполненных задач сохранится в заметках.",
            )}
          </p>
        </div>
      )}
      {mode === "cancel" && (
        <p className="text-sm text-muted-foreground">
          {editorText("Чекбокс в исходной заметке станет отменённым. Задачу можно будет вернуть.")}
        </p>
      )}
      {mode === "reopen" && (
        <p className="text-sm text-muted-foreground">
          {editorText("Чекбокс в исходной заметке снова станет открытым.")}
        </p>
      )}
      {!canEdit && (
        <p className="text-sm text-muted-foreground">{editorText("В этом пространстве доступен только просмотр.")}</p>
      )}
      {mode === "recurrence" && !planningAllowed && (
        <p className="text-sm text-muted-foreground">
          {editorText("Задачи архива и шаблонов не участвуют в планировании. Верните заметку в обычные заметки.")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {editorText("Закрыть")}
        </Button>
        <Button
          disabled={
            busy ||
            !canEdit ||
            ((mode === "schedule" || mode === "recurrence") && !planningAllowed) ||
            (mode === "schedule" && task.source.kind === "JOURNAL" && !date) ||
            (mode === "recurrence" && repeat === "custom" && !validInterval)
          }
          onClick={() => {
            if (mode === "schedule") void apply({ action: "schedule", plannedDate: date });
            else if (mode === "recurrence") saveRecurrence();
            else void apply({ action: "status", status: mode === "cancel" ? "CANCELED" : "OPEN" });
          }}
        >
          {busy
            ? editorText("Сохранение…")
            : mode === "schedule"
              ? task.source.kind === "JOURNAL"
                ? editorText("Перенести")
                : editorText("Запланировать")
              : mode === "recurrence"
                ? editorText("Применить")
                : mode === "cancel"
                  ? editorText("Отменить задачу")
                  : editorText("Вернуть задачу")}
        </Button>
      </DialogFooter>
    </>
  );
}

export function TaskActionDialog({
  task,
  taskId,
  open,
  onOpenChange,
  initialAction,
  canEdit = true,
  onChanged,
  restoreEditorFocus,
  onApply,
}: {
  task?: TaskItem;
  taskId?: string;
  open: boolean;
  onOpenChange(open: boolean): void;
  initialAction?: TaskDialogAction;
  canEdit?: boolean;
  onChanged?(task: TaskItem | null): void | Promise<void>;
  restoreEditorFocus?(taskId: string): void;
  onApply?: typeof mutateTask;
}) {
  const accepted = useRef<TaskItem | null>(null);
  useEffect(() => {
    if (open) accepted.current = null;
  }, [open]);
  const [loaded, setLoaded] = useState<{ id: string; task: TaskItem; canEdit: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || task || !taskId) return;
    const abort = new AbortController();
    void loadTask(taskId, abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) {
          setLoaded({ id: taskId, ...result });
          setFailed(false);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      });
    return () => abort.abort();
  }, [open, task, taskId, retry]);
  const current = task ?? (loaded && loaded.id === taskId ? loaded.task : undefined);
  const changeOpen = (next: boolean) => {
    if (!next) {
      setLoaded(null);
      setFailed(false);
    }
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        className="max-h-[calc(100dvh-32px)] grid-cols-[minmax(0,1fr)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          const moved = accepted.current;
          if (
            restoreEditorFocus &&
            moved?.syncState === "pending" &&
            moved.source.kind === "JOURNAL" &&
            moved.effectiveDate !== moved.source.date
          ) {
            // The originating menu is becoming inert. Restore a surviving control
            // through the editor's public API instead of leaving focus on the body.
            event.preventDefault();
            restoreEditorFocus(moved.id);
          }
        }}
      >
        {current ? (
          <TaskActionForm
            key={`${current.id}:${current.version}:${initialAction}`}
            task={current}
            canEdit={canEdit && (task ? true : loaded?.canEdit === true)}
            initialAction={initialAction}
            onChanged={onChanged}
            onAccepted={(result) => {
              accepted.current = result;
            }}
            onClose={() => changeOpen(false)}
            onApply={onApply}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{editorText("Задача")}</DialogTitle>
              <DialogDescription>
                {failed
                  ? editorText("Не удалось открыть задачу. Проверьте соединение и попробуйте ещё раз.")
                  : editorText("Загружаем задачу…")}
              </DialogDescription>
            </DialogHeader>
            {failed && (
              <Button
                variant="outline"
                onClick={() => {
                  setFailed(false);
                  setRetry((value) => value + 1);
                }}
              >
                {editorText("Повторить")}
              </Button>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
