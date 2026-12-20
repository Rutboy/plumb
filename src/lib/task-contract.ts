import { editorText } from "@/i18n";
import { z } from "zod";
import { dateKeySchema, type DateKey } from "@/lib/date";
import { spaceIdSchema } from "@/lib/space";
import { taskRecurrenceSchema, type TaskRecurrence } from "@/lib/tasks/recurrence";
export { taskRecurrenceSchema, type TaskRecurrence } from "@/lib/tasks/recurrence";

export const taskIdSchema = z.uuid().transform((value) => value.toLowerCase());
export const taskMetadataReadModeSchema = z.literal("queue").optional();
export const taskViewSchema = z.enum(["all", "overdue", "upcoming", "notes"]);
export type TaskView = z.infer<typeof taskViewSchema>;

export const taskStatusSchema = z.enum(["OPEN", "DONE", "CANCELED", "SCHEDULED"]);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

export interface TaskItem {
  id: string;
  spaceId: string;
  text: string;
  status: TaskStatus;
  source: {
    kind: "JOURNAL" | "REGULAR";
    date: DateKey | null;
    noteId: string | null;
    title: string;
    area?: "NOTES" | "ARCHIVE" | "TEMPLATES";
  };
  plannedDate: DateKey | null;
  effectiveDate: DateKey | null;
  recurrence: TaskRecurrence | null;
  occurrenceDate: DateKey | null;
  ordinal: number;
  version: string;
  /** Local presentation only; never a server acknowledgement or Markdown. */
  syncState?: "pending" | "error";
  syncError?: string;
}

export const taskListQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  view: taskViewSchema.default("all"),
  today: dateKeySchema,
  date: dateKeySchema.optional(),
  noteId: taskIdSchema.optional(),
  journalDate: dateKeySchema.optional(),
  includeClosed: z.literal("1").optional(),
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
});

const mutationBase = {
  version: z.string().min(1).max(200),
  requestId: taskIdSchema,
  occurrenceDate: dateKeySchema.nullish(),
};
export const taskMutationSchema = z.discriminatedUnion("action", [
  z.object({ ...mutationBase, action: z.literal("status"), status: z.enum(["OPEN", "DONE", "CANCELED"]) }).strict(),
  z.object({ ...mutationBase, action: z.literal("schedule"), plannedDate: dateKeySchema.nullable() }).strict(),
  z.object({ ...mutationBase, action: z.literal("recurrence"), recurrence: taskRecurrenceSchema.nullable() }).strict(),
]);
export type TaskMutation = z.infer<typeof taskMutationSchema>;
export type TaskAction =
  | { action: "status"; status: "OPEN" | "DONE" | "CANCELED" }
  | { action: "schedule"; plannedDate: DateKey | null }
  | { action: "recurrence"; recurrence: TaskRecurrence | null };

export interface TaskListResponse {
  tasks: TaskItem[];
  canEdit: boolean;
  nextCursor?: string | null;
}

/** Exact metadata transitions caused by a committed Journal move, not a grant
 * to overwrite an independently edited task. Persisted with the receipt. */
export const taskVersionTransitionSchema = z.object({
  id: taskIdSchema,
  beforeVersion: z.string(),
  version: z.string(),
  noteKey: dateKeySchema,
  ordinal: z.number().int().min(0),
});
export type TaskVersionTransition = z.infer<typeof taskVersionTransitionSchema>;

export const TASK_VIEWS: { id: TaskView; title: string; empty: string }[] = [
  {
    id: "all",
    get title() {
      return editorText("Все");
    },
    get empty() {
      return editorText("Открытых задач пока нет. Добавьте чекбокс в журнал или заметку.");
    },
  },
  {
    id: "overdue",
    get title() {
      return editorText("Просроченные");
    },
    get empty() {
      return editorText("Просроченных задач нет.");
    },
  },
  {
    id: "upcoming",
    get title() {
      return editorText("Предстоящие");
    },
    get empty() {
      return editorText("На сегодня и следующие дни задач пока нет.");
    },
  },
  {
    id: "notes",
    get title() {
      return editorText("Из заметок");
    },
    get empty() {
      return editorText("В обычных заметках пока нет открытых задач.");
    },
  },
];
