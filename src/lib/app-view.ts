import { smartFolderSchema, type SmartFolder } from "@/lib/smart-folders";
import type { JournalView } from "@/lib/journal-view";
import { dayJournalView, journalViewFromPathname, monthJournalView, weekJournalView } from "@/lib/journal-view";
import { regularNoteIdSchema } from "@/lib/regular-note";
import { noteFolderIdSchema } from "@/lib/note-folder";
import { spaceIdSchema, type SpaceId } from "@/lib/space";
import { dateKeyToLocalDate, dateKeySchema, type DateKey } from "@/lib/date";
import { getISOWeek, getISOWeekYear } from "date-fns";
import { taskViewSchema, type TaskView } from "@/lib/task-contract";

export type RegularNotesView = {
  kind: "regular-notes";
  noteId?: string;
  folderId?: string;
  smartFolder?: SmartFolder;
};

/** The complete route-derived application view. Canonical routes always carry Space. */
export type TasksView = { kind: "tasks"; filter: TaskView };
export type ChatView = { kind: "chat"; conversationId?: string };
export type MeetingsView = { kind: "meetings"; date: DateKey };
export type AppView = (JournalView | RegularNotesView | TasksView | ChatView | MeetingsView) & { spaceId?: SpaceId };
type RouteSpace = { id: string; isDefault?: boolean };

function tasksViewFromPathname(pathname: string): TasksView | null {
  const match = pathname.match(/^\/tasks(?:\/([^/]+))?\/?$/);
  if (!match) return null;
  if (match[1] === "all") return null;
  const filter = taskViewSchema.safeParse(match[1] ?? "all");
  return filter.success ? { kind: "tasks", filter: filter.data } : null;
}

function regularNotesViewFromPathname(pathname: string): RegularNotesView | null {
  const smart = pathname.match(/^\/smart\/([^/]+)\/?$/);
  if (smart) {
    const parsed = smartFolderSchema.safeParse(smart[1]);
    return parsed.success ? { kind: "regular-notes", smartFolder: parsed.data } : null;
  }
  if (/^\/notes\/?$/.test(pathname)) return { kind: "regular-notes" };
  const folderMatch = pathname.match(/^\/notes\/folders\/([^/]+)\/?$/);
  if (folderMatch) {
    try {
      const parsed = noteFolderIdSchema.safeParse(decodeURIComponent(folderMatch[1]!));
      return parsed.success ? { kind: "regular-notes", folderId: parsed.data } : null;
    } catch {
      return null;
    }
  }
  const match = pathname.match(/^\/notes\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    const parsed = regularNoteIdSchema.safeParse(decodeURIComponent(match[1]!));
    return parsed.success ? { kind: "regular-notes", noteId: parsed.data } : null;
  } catch {
    return null;
  }
}

function explicitSpaceView(pathname: string): AppView | null {
  const match = pathname.match(/^\/spaces\/([^/]+)(\/.*)$/);
  if (!match) return null;
  const parsedSpaceId = spaceIdSchema.safeParse(match[1]);
  if (!parsedSpaceId.success) return null;
  const spaceId = parsedSpaceId.data as SpaceId;
  const nestedPath = match[2]!;
  const meetings = nestedPath.match(/^\/meetings\/(\d{4}-\d{2}-\d{2})\/?$/);
  const meetingDate = dateKeySchema.safeParse(meetings?.[1]);
  if (meetingDate.success) return { kind: "meetings", date: meetingDate.data as DateKey, spaceId };
  const tasks = tasksViewFromPathname(nestedPath);
  if (tasks) return { ...tasks, spaceId };
  const journal = journalViewFromPathname(nestedPath);
  if (journal) return { ...journal, spaceId };
  const notes = regularNotesViewFromPathname(nestedPath);
  if (notes) return { ...notes, spaceId };
  return null;
}

export function appViewFromPathname(pathname: string): AppView | null {
  const chat = pathname.match(/^\/chat(?:\/([0-9a-f-]{36}))?\/?$/i);
  if (chat && (!chat[1] || regularNoteIdSchema.safeParse(chat[1]).success))
    return { kind: "chat", ...(chat[1] ? { conversationId: chat[1] } : {}) };
  return (
    explicitSpaceView(pathname) ??
    journalViewFromPathname(pathname) ??
    tasksViewFromPathname(pathname) ??
    regularNotesViewFromPathname(pathname)
  );
}

export function spaceRoutePrefix(space: RouteSpace): string {
  return `/spaces/${encodeURIComponent(space.id)}`;
}

export function dayPath(space: RouteSpace, date: string): string {
  return `${spaceRoutePrefix(space)}/day/${date}`;
}
export function meetingsPath(space: RouteSpace, date: string): string {
  return `${spaceRoutePrefix(space)}/meetings/${date}`;
}

export function notesRootPath(space: RouteSpace): string {
  return `${spaceRoutePrefix(space)}/notes`;
}

export function tasksPath(space: RouteSpace, filter: TaskView = "all"): string {
  return `${spaceRoutePrefix(space)}/tasks${filter === "all" ? "" : `/${filter}`}`;
}

export function todayPath(space: RouteSpace): string {
  return `${spaceRoutePrefix(space)}/today`;
}

/** The caller supplies today's device calendar date; routing never uses server time. */
export function todayViewFromPathname(pathname: string, today: string): AppView | null {
  const view = dayJournalView(today);
  if (!view) return null;
  if (/^\/today\/?$/.test(pathname)) return view;
  const match = pathname.match(/^\/spaces\/([^/]+)\/today\/?$/);
  const space = spaceIdSchema.safeParse(match?.[1]);
  return space.success ? { ...view, spaceId: space.data as SpaceId } : null;
}

export function folderPath(space: RouteSpace, folderId: string): string {
  return `${notesRootPath(space)}/folders/${encodeURIComponent(folderId)}`;
}

export function regularNotePath(space: { id: string }, noteId: string): string {
  return `/spaces/${encodeURIComponent(space.id)}/notes/${encodeURIComponent(noteId)}`;
}

/** Legacy entity link only when its Space has not yet been resolved. */
export function notePathForId(noteId: string, spaceId?: string, returnTo?: string | null): string {
  const path = spaceId ? regularNotePath({ id: spaceId }, noteId) : `/notes/${encodeURIComponent(noteId)}`;
  const target = spaceId ? noteListReturnTarget(returnTo, spaceId) : null;
  return target ? `${path}?returnTo=${encodeURIComponent(target.href)}` : path;
}

/** Only list routes in the note's Space can be a navigation source. */
export function noteListReturnTarget(returnTo: string | null | undefined, spaceId: string) {
  if (!returnTo?.startsWith("/") || returnTo.startsWith("//") || /[\\\u0000-\u0020]/.test(returnTo)) return null;
  try {
    const url = new URL(returnTo, "https://local.invalid");
    const view = appViewFromPathname(url.pathname);
    if (!view || (view.spaceId && view.spaceId !== spaceId)) return null;
    let path: string;
    if (view.kind === "tasks") path = tasksPath({ id: spaceId }, view.filter);
    else if (view.kind === "regular-notes" && !view.noteId) {
      path = view.folderId
        ? folderPath({ id: spaceId }, view.folderId)
        : view.smartFolder
          ? `${spaceRoutePrefix({ id: spaceId })}/smart/${view.smartFolder}`
          : notesRootPath({ id: spaceId });
    } else return null;
    return { href: `${path}${url.search}${url.hash}`, view };
  } catch {
    return null;
  }
}

export function regularNoteReturnNavigation(
  returnTo: string | null | undefined,
  spaceId: string | undefined,
  folders: readonly { id: string; spaceId?: string; viewMode?: "LIST" | "BOARD" }[],
) {
  const fallback = { href: spaceId ? notesRootPath({ id: spaceId }) : "/notes", label: "К списку" };
  const target = spaceId ? noteListReturnTarget(returnTo, spaceId) : null;
  if (!target) return fallback;
  if (target.view.kind === "regular-notes" && target.view.folderId) {
    const folderId = target.view.folderId;
    const folder = folders.find((folder) => folder.id === folderId && (!folder.spaceId || folder.spaceId === spaceId));
    if (!folder) return fallback;
    return { href: target.href, label: folder.viewMode === "BOARD" ? "К доске" : "К списку" };
  }
  return { href: target.href, label: "К списку" };
}

export function pathForSpaceView(view: AppView, space: RouteSpace): string {
  if (view.kind === "chat")
    return `/chat${view.conversationId ? `/${view.conversationId}` : ""}?spaceId=${encodeURIComponent(space.id)}`;
  if (view.kind === "meetings") return meetingsPath(space, view.date);
  const prefix = spaceRoutePrefix(space);
  if (view.kind === "day") return `${prefix}/day/${view.date}`;
  if (view.kind === "week") {
    const date = dateKeyToLocalDate(view.from);
    return `${prefix}/week/${getISOWeekYear(date)}/${getISOWeek(date)}`;
  }
  if (view.kind === "month") return `${prefix}/month/${view.from.slice(0, 7)}`;
  if (view.kind === "tasks") return tasksPath(space, view.filter);
  return `${prefix}/notes`;
}

export function explicitDayView(spaceId: string, date: string): AppView | null {
  const space = spaceIdSchema.safeParse(spaceId);
  const view = dayJournalView(date);
  return space.success && view ? { ...view, spaceId: space.data as SpaceId } : null;
}

export function explicitWeekView(spaceId: string, isoYear: string, week: string): AppView | null {
  const space = spaceIdSchema.safeParse(spaceId);
  const view = weekJournalView(isoYear, week);
  return space.success && view ? { ...view, spaceId: space.data as SpaceId } : null;
}

export function explicitMonthView(spaceId: string, month: string): AppView | null {
  const space = spaceIdSchema.safeParse(spaceId);
  const view = monthJournalView(month);
  return space.success && view ? { ...view, spaceId: space.data as SpaceId } : null;
}
