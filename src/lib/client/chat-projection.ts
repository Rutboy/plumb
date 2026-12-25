import { planTaskChange, taskItems } from "./tasks";
import { noteProjections } from "@/autosave";
import { findWikiLinks } from "@/lib/wiki-links";
import type { TaskAction } from "@/lib/task-contract";
import { local } from "@/platform";
import { expandMeetings } from "@/lib/meetings/materialize";
import { calendarWindowRange, calendarDayRange } from "@/lib/calendar/day-range";
import { parseDateKey, nextDateKey } from "@/lib/date";
export type Projection =
  | { kind: "done"; run: string }
  | { ticket: string; kind: "commit"; run: string }
  | { kind: "task"; ticket: string; spaceId: string; taskId: string; noteId: string; change: TaskAction }
  | { kind: "markdown"; ticket: string; before: string; markdown: string }
  | {
      kind: "calendar";
      ticket: string;
      data: Pick<import("@/model").Snapshot, "series" | "slots">[];
      zone: string;
      from: string;
      to: string;
    };
export async function project(request: Exclude<Projection, { kind: "done" | "commit" }>) {
  if (request.kind === "markdown") {
    const links = (s: string) => findWikiLinks(s).map((l) => l.raw);
    if (JSON.stringify(links(request.before)) !== JSON.stringify(links(request.markdown))) throw Error("conflict");
    return noteProjections(request.markdown);
  }
  if (request.kind === "task") {
    const { notes } = await local.snapshot(request.spaceId, false);
    const source = notes.find((n) => n.id === request.noteId);
    const task = source && taskItems(source, request.spaceId).find((t) => t.id === request.taskId);
    if (!task) throw Error("conflict");
    return planTaskChange(notes, task, request.change);
  }
  const from = parseDateKey(request.from),
    to = nextDateKey(parseDateKey(request.to));
  const interval = calendarWindowRange(from, to, request.zone);
  const batches = request.data.map((data) => expandMeetings(data, from, to, request.zone));
  const midnights = [];
  for (let date = from; date < to; date = nextDateKey(date))
    midnights.push({ date, utc: calendarDayRange(date, request.zone).timeMin });
  return { ...interval, midnights, batches };
}
