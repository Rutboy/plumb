import { parseDateKey } from "./lib/date";
import { nextRecurrenceDate } from "./lib/tasks/recurrence";
import type { Mutation, Task } from "./model";

export type TaskDateFilter = "all" | "today" | "overdue" | "upcoming" | "undated";

export function tasksByDate(tasks: readonly Task[], filter: TaskDateFilter, today: string): Task[] {
  return tasks.filter((task) => {
    if (filter === "all") return true;
    if (filter === "today") return task.dueDay === today;
    if (filter === "undated") return task.dueDay === null;
    if (!task.dueDay || task.status === "done" || task.status === "canceled") return false;
    return filter === "overdue" ? task.dueDay < today : task.dueDay > today;
  });
}

export function taskMutation(task: Task, previous?: Task): Extract<Mutation, { kind: "task" }> {
  const { repeatAnchor, ...fields } = task;
  const change = { kind: "task", ...fields } as const;
  if (task.status !== "done" || previous?.status === "done" || !task.recurrence || !task.dueDay) return change;
  const lastRecurringDay = { daily: "9999-12-30", weekly: "9999-12-24", monthly: "9999-11-30" } as const;
  if (task.dueDay > lastRecurringDay[task.recurrence]) return change;
  const unit = { daily: "DAY", weekly: "WEEK", monthly: "MONTH" } as const;
  const sameRule = previous?.dueDay === task.dueDay && previous.recurrence === task.recurrence;
  const startDate = parseDateKey((sameRule && repeatAnchor) || task.dueDay);
  const due = parseDateKey(task.dueDay);
  const day = nextRecurrenceDate({ version: 1, interval: 1, unit: unit[task.recurrence], startDate }, due);
  return { ...change, next: { id: crypto.randomUUID(), day } };
}
