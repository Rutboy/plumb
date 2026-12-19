export type Language = "en" | "ru";
export type Theme = "system" | "light" | "dark";
export type Settings = { language: Language; theme: Theme };
export type Named = { id: string; name: string };
export type Bootstrap = { workspaces: Named[]; settings: Settings };
export type Folder = Named & { parentId: string | null; filter: string | null };
export type Area = "notes" | "archive" | "templates";
export type Version = { revision: number; title: string; markdown: string; updatedAt: string };
export type Note = Version & {
  id: string;
  folderId: string | null;
  day: string | null;
  deletedAt: string | null;
  area: Area;
};
export type Reference = { noteId: string; kind: "tag" | "wiki"; value: string };
export type TaskStatus = "todo" | "doing" | "done" | "canceled";
export type Recurrence = "daily" | "weekly" | "monthly";
export type Task = {
  id: string;
  boardId: string;
  title: string;
  status: TaskStatus;
  dueDay: string | null;
  recurrence: Recurrence | null;
  repeatAnchor: string | null;
};
export type EventRecord = {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  description: string;
  noteId: string | null;
  importKey: string | null;
};
export type Snapshot = {
  notes: Note[];
  folders: Folder[];
  references: Reference[];
  boards: Named[];
  tasks: Task[];
  calendars: Named[];
  events: EventRecord[];
};
export type Attachment = { id: string; name: string; size: number; filename: string; kind: "image" | "audio" | "file" };
export type Mutation =
  | ({ kind: "workspace" | "board" | "calendar" } & Named)
  | ({ kind: "settings" } & Settings)
  | ({ kind: "folder" } & Folder)
  | { kind: "createNote"; id: string; folderId: string | null; day: string | null; area?: Area }
  | { kind: "saveNote"; id: string; revision: number; title: string; markdown: string; tags: string[]; links: string[] }
  | { kind: "moveNote"; id: string; folderId: string | null; area?: Area }
  | ({ kind: "task"; next?: { id: string; day: string } } & Omit<Task, "repeatAnchor">)
  | { kind: "event"; event: EventRecord }
  | { kind: "importEvents"; events: EventRecord[] }
  | {
      kind:
        | "deleteFolder"
        | "trashNote"
        | "restoreNote"
        | "deleteNote"
        | "deleteBoard"
        | "deleteTask"
        | "deleteCalendar"
        | "deleteEvent";
      id: string;
    };
