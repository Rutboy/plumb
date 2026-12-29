export type Language = "en" | "ru";
export type Theme = "system" | "light" | "dark";
export type Settings = { language: Language; theme: Theme };
export type Named = { id: string; name: string };
export type Bootstrap = {
  workspaces: Named[];
  settings: Settings;
  systemWorkspaceId: string;
  defaultWorkspaceId: string;
};
export type Folder = Named & {
  parentId: string | null;
  filter: string | null;
  area?: "notes" | "archive";
  expanded?: boolean;
  viewMode?: "LIST" | "BOARD";
};
export type Area = "notes" | "archive" | "templates";
export type WikiBinding = { kind: "WIKI"; ordinal: number; targetId: string };
export type Version = {
  revision: number;
  title: string;
  markdown: string;
  updatedAt: string;
  wikiBindings?: WikiBinding[];
};
export type HistoryPage = { revisions: Pick<Version, "revision" | "updatedAt">[]; nextCursor: number | null };
export type ChecklistEntry = {
  id: string;
  plannedDate: import("./lib/date").DateKey | null;
  recurrence: import("./lib/task-contract").TaskRecurrence | null;
  occurrenceDate: import("./lib/date").DateKey | null;
  seriesId: string | null;
  nextId: string | null;
};
export type ChecklistChange = {
  id: string;
  day: string | null;
  revision: number;
  epoch: number;
  create: boolean;
  markdown: string;
  tags: string[];
  links: string[];
  wikiBindings: WikiBinding[];
  checklist: ChecklistEntry[];
};
export type Note = Version & {
  audioEntryPending?: boolean;
  checklist?: ChecklistEntry[];
  taskEpoch?: number;
  id: string;
  folderId: string | null;
  day: string | null;
  deletedAt: string | null;
  area: Area;
};
export type Reference = { noteId: string; kind: "tag" | "wiki"; value: string };
export type WikiRenameEdit = { ordinal: number; from: number; to: number; expected: string; replacement: string };
export type WikiRenamePlan = {
  token: string;
  sources: { id: string; revision: number; edits: WikiRenameEdit[]; links: string[] }[];
};
export type WikiRenameSave = { revision: number; markdown: string; wikiTarget: string; sources: Note[] };
export type LocalCalendar = Named & {
  dav?:
    | (import("./lib/calendar/types").CalendarSyncStatus & { provider: string; generation: number; revision?: string })
    | null;
  subscription?: { lastSuccess: number; problem: string | null } | null;
  spaceIds?: string[];
  color?: string;
  description?: string;
};
export type MeetingSeries = {
  rule: import("./lib/task-contract").TaskRecurrence;
  title: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  allDay: boolean;
  endDayOffset: number;
  details?: import("./lib/calendar/event-details").EventDetails;
};
export type Occurrence = { seriesId: string; slot: string; revision: number; start: string; end: string };
export type EventRecord = {
  readOnly?: boolean;
  davWrite?: import("./lib/calendar/types").DavWrite | null;
  sourceTime?: import("./lib/calendar/types").CalendarEventDTO["sourceTime"] | null;
  icsSeries?: string | null;
  timeZone?: string | null;
  details?: import("./lib/calendar/event-details").EventDetails;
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
  icsStamp?: string;
  meetingFolder?: string | null;
  notes: Note[];
  folders: Folder[];
  references: Reference[];
  columns?: (Named & { folderId: string; position: number })[];
  positions?: { id: string; kanbanColumnId: string; kanbanPosition: number }[];
  calendars: LocalCalendar[];
  events: EventRecord[];
  series?: { id: string; calendarId: string; revision: number; untilDate: string | null; definition: MeetingSeries }[];
  slots?: { seriesId: string; slot: string; eventId: string | null }[];
  meetingNotes?: { eventId: string; noteId: string }[];
};
export type Attachment = { id: string; name: string; size: number; filename: string; kind: "image" | "audio" | "file" };
export type BoardAction =
  | { kind: "addColumn" | "renameColumn"; id: string; name: string }
  | { kind: "orderColumn"; id: string; beforeId: string | null }
  | { kind: "deleteColumn"; id: string }
  | { kind: "createCard"; id: string; columnId: string; title: string }
  | { kind: "moveCard"; id: string; columnId: string | null; beforeId: string | null };
export type EventMove = {
  kind: "moveEvent";
  id: string;
  previousStart: string;
  previousEnd: string;
  timeZone: string;
  start: string;
  end: string;
  allDay: boolean;
};
export type Mutation =
  | {
      kind: "keepSaved";
      id: string;
      revision: number;
      taskEpoch: number;
      title: string;
      markdown: string;
      wikiBindings: WikiBinding[];
    }
  | { kind: "recoverDraft"; id: string; title: string; markdown: string; tags: string[]; links: string[] }
  | { kind: "repairReferences"; id: string; revision: number; tags: string[]; links: string[] }
  | { kind: "indexChecklist"; id: string; revision: number; count: number }
  | { kind: "meetingFolder"; id: string | null }
  | EventMove
  | { kind: "createSeries"; event: EventRecord; seriesId: string; definition: MeetingSeries }
  | { kind: "materializeMeetings"; occurrences: Occurrence[] }
  | { kind: "setRecurrence"; id: string; definition: MeetingSeries | null }
  | { kind: "deleteSeries"; id: string }
  | { kind: "unlinkMeetingNote"; id: string; noteId: string }
  | { kind: "checklistChange"; changes: ChecklistChange[] }
  | { kind: "kanban"; folderId: string; action: BoardAction }
  | { kind: "folderExpanded"; id: string; expanded: boolean }
  | { kind: "folderView"; id: string; viewMode: "LIST" | "BOARD" }
  | { kind: "moveFolder"; id: string; parentId: string | null; area?: Area; destination?: string }
  | { kind: "deleteFolder"; id: string; recursive?: boolean }
  | { kind: "deleteWorkspace"; id: string }
  | { kind: "defaultWorkspace"; id: string }
  | {
      kind: "mergeJournal";
      epoch: number;
      sourceEpoch: number;
      checklist: ChecklistEntry[];
      id: string;
      target: string;
      revision: number;
      mode: "replace" | "append";
      tags: string[];
      links: string[];
      wikiBindings: WikiBinding[];
    }
  | ({ kind: "workspace" } & Named)
  | ({ kind: "calendar" } & LocalCalendar)
  | { kind: "linkMeetingNote"; id: string; noteId: string; title?: string; audio?: boolean }
  | { kind: "dismissAudioEntry"; id: string }
  | ({ kind: "settings" } & Settings)
  | ({ kind: "folder"; board?: boolean } & Pick<Folder, "id" | "parentId" | "name" | "filter">)
  | {
      kind: "saveChatNote";
      id: string;
      answer: string;
      folderId: string | null;
      title: string;
      markdown: string;
      tags: string[];
      links: string[];
    }
  | { kind: "createNote"; id: string; folderId: string | null; day: string | null; area?: Area; title?: string }
  | {
      kind: "saveNote";
      summaryRun?: string;
      taskEpoch?: number;
      checklist?: ChecklistEntry[];
      id: string;
      revision: number;
      title: string;
      markdown: string;
      tags: string[];
      links: string[];
      wikiBindings?: WikiBinding[];
      expectedWikiToken?: string;
      wikiRename?: WikiRenamePlan;
    }
  | { kind: "moveNote"; destination?: string; id: string; folderId: string | null; area?: Area }
  | { kind: "event"; event: EventRecord }
  | {
      kind: "trashNote" | "restoreNote" | "deleteNote" | "deleteCalendar" | "deleteEvent";
      id: string;
    };

export type ImportDestination =
  { kind: "new"; name: string; color: string; spaceIds: string[] } | { kind: "existing"; id: string };
export type ImportCounts = { added: number; duplicates: number; conflicts: number };
export type CalendarJob = {
  subscription?: boolean;
  target?: string | null;
  problem?: string | null;
  id: string;
  filename: string;
  state: "parsing" | "ready" | "queued" | "completed" | "failed" | "cancelled";
  summary: Pick<
    import("./lib/calendar/ics/parser").CalendarDocument,
    "name" | "eventCount" | "seriesCount" | "invalidCount" | "warnings" | "range"
  > | null;
  destination: ImportDestination | null;
  result: (ImportCounts & { invalidCount: number; calendarId: string }) | null;
};
export type CalendarRequest =
  | { kind: "subscribe"; id: string; url: string; zone: string; target?: string }
  | { kind: "status"; id?: string }
  | { kind: "prepare" | "cancel" | "publish" | "dismiss"; id: string }
  | { kind: "stage"; id: string; body: string; filename: string; zone: string }
  | { kind: "confirm"; id: string; destination: ImportDestination };
