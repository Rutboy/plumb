import type { Note } from "@/model";
import { parseMarkdownTasks, type MarkdownTask } from "./markdown";

type Summary = Pick<MarkdownTask, "text" | "status">;
const summaries = new WeakMap<Note, { markdown: string; tasks: Summary[] }>();

// Only the read model is shared. Writes still parse exact ranges and reconcile identities.
export function taskSummary(note: Note, previous?: Note) {
  const cached = summaries.get(previous ?? note);
  if (cached?.markdown === note.markdown) {
    if (previous) summaries.set(note, cached);
    return cached.tasks;
  }
  const tasks = parseMarkdownTasks(note.markdown).map(({ text, status }) => ({ text, status }));
  summaries.set(note, { markdown: note.markdown, tasks });
  return tasks;
}
