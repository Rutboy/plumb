import { expect, it } from "vitest";
import type { Task } from "../src/model";
import { taskMutation, tasksByDate } from "../src/task-dates";

const task: Task = {
  id: "task",
  boardId: "board",
  title: "Test",
  status: "todo",
  recurrence: "monthly",
  dueDay: "2026-02-28",
  repeatAnchor: "2026-01-31",
};

it("keeps the authored monthly recurrence anchor across short months", () => {
  const completed = taskMutation({ ...task, status: "done" }, task);
  expect(completed.next?.day).toBe("2026-03-31");
  expect(completed).not.toHaveProperty("repeatAnchor");
  expect(taskMutation({ ...task, status: "done", dueDay: "2026-02-15" }, task).next?.day).toBe("2026-03-15");
  expect(taskMutation({ ...task, status: "done", dueDay: "9999-12-01" }, task).next).toBeUndefined();
});

it("lists due tasks by civil date and keeps completed cards out of overdue reminders", () => {
  const open = task;
  const done = { ...task, status: "done" as const };
  const today = { ...task, dueDay: "2026-03-01" };
  const future = { ...task, dueDay: "2026-03-02" };
  const undated = { ...task, dueDay: null };
  const tasks = [open, done, today, future, undated];
  expect(tasksByDate(tasks, "overdue", "2026-03-01")).toEqual([open]);
  expect(tasksByDate(tasks, "today", "2026-03-01")).toEqual([today]);
  expect(tasksByDate(tasks, "upcoming", "2026-03-01")).toEqual([future]);
  expect(tasksByDate(tasks, "undated", "2026-03-01")).toEqual([undated]);
});
