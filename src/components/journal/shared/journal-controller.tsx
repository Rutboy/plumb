import { descendantFolderIds } from "@/lib/regular-note-tree";
import { editorText } from "@/i18n";
import { checklist } from "@/lib/client/tasks";
import { useFolderExpansion } from "@/lib/client/use-folder-expansion";
import {
  useLayoutEffect,
  createContext,
  useContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { local, uuid } from "@/platform";
import { localizedError, tFor } from "@/i18n";
import { noteProjections } from "@/autosave";
import { findWikiLinks } from "@/lib/wiki-links";
import type { Note, Snapshot, Mutation, Language } from "@/model";
import { parseSpaceId, type SpaceSummary } from "@/lib/space";
import { noteFolderNameSchema } from "@/lib/note-folder";
import { dateKeyToLocalDate, localDateToDateKey, parseDateKey } from "@/lib/date";
import { type AppView, dayPath, notePathForId, pathForSpaceView, notesRootPath } from "@/lib/app-view";
import { summary } from "@/lib/client/regular-notes";
import { folderSummary } from "@/lib/client/note-folders";

type Host = {
  view: AppView;
  viewPath: string;
  activeSpace: SpaceSummary;
  spaces: SpaceSummary[];
  language: Language;
  data: Snapshot;
  router: { push(path: string): void; replace(path: string): void };
  openSettings(): void;
  openCalendarSettings(): void;
  openAISettings(section?: "speech"): void;
  canLeave(purpose?: "navigation"): Promise<boolean>;
  report(e: unknown): void;
  reload(): Promise<void>;
  mutate(mutation: Mutation, onCommitted?: () => void): Promise<void>;
  updateSpace(space: SpaceSummary): Promise<void>;
  deleteSpace(id: string): Promise<void>;
  renderNote(id: string, onDeleted: () => void, focusTitle: boolean, onFocus: () => void): ReactNode;
  trash(note: Note): Promise<boolean>;
  focusAfterCreate(id: string): void;
};

function destination(id: string | null): { folderId: string | null; area?: "archive" | "templates" } {
  if (id === "archive" || id === "templates") return { folderId: null, area: id };
  return { folderId: id };
}

export function useLibraryController(host: Host) {
  const { data, view, activeSpace, spaces, router, canLeave, mutate } = host;
  const workspace = activeSpace.id;
  const account = useMemo(
    () => ({
      accountId: spaces[0]?.id ?? workspace,
      systemSpaceId: spaces[0]?.id ?? workspace,
      defaultSpaceId: spaces[0]?.id ?? workspace,
      spaces,
    }),
    [spaces, workspace],
  );
  const regularNotes = useMemo(
    () => data.notes.filter((n) => !n.deletedAt && !n.day).map((n) => summary(n, workspace)),
    [data.notes, workspace],
  );
  const notes = useMemo(
    () =>
      data.notes.flatMap((n) => (n.day && !n.deletedAt ? [{ date: parseDateKey(n.day), content: n.markdown }] : [])),
    [data.notes],
  );
  const saveExpansion = useCallback(
    (id: string, expanded: boolean) => local.mutate(workspace, { kind: "folderExpanded", id, expanded }),
    [workspace],
  );
  const {
    folders: noteFolders,
    beginLoad,
    setFolders,
    setExpanded: setFolderExpanded,
    error: regularNoteOperationError,
  } = useFolderExpansion(workspace, saveExpansion);
  useLayoutEffect(() => {
    beginLoad()(data.folders.map((f) => folderSummary(f, workspace)));
  }, [beginLoad, workspace, data.folders]);
  const journalAnchor =
    view.kind === "regular-notes" || view.kind === "tasks" || view.kind === "chat"
      ? null
      : view.kind === "day" || view.kind === "meetings"
        ? view.date
        : view.from;
  const anchor = journalAnchor ?? localDateToDateKey(new Date());
  const [monthState, setMonthState] = useState(() => ({ anchor, value: dateKeyToLocalDate(anchor) }));
  let month = monthState.value;
  if (journalAnchor && monthState.anchor !== anchor) {
    const anchorMonth = dateKeyToLocalDate(anchor);
    month =
      month.getFullYear() === anchorMonth.getFullYear() && month.getMonth() === anchorMonth.getMonth()
        ? month
        : anchorMonth;
    setMonthState({ anchor, value: month });
  }

  const changeMonth = useCallback((value: Date) => {
    setMonthState((current) => ({ ...current, value }));
  }, []);
  const [creatingRegularNote, setCreatingRegularNote] = useState(false);
  const [regularNoteCreateError, setRegularNoteCreateError] = useState<string | null>(null);
  const retryRegularNotes = useCallback(() => {
    void host.reload().catch(host.report);
  }, [host.reload, host.report]);
  const creating = useRef(false);
  async function createRegularNote(folderId: string | null = null) {
    if (creating.current) return false;
    creating.current = true;
    setCreatingRegularNote(true);
    setRegularNoteCreateError(null);
    try {
      if (!(await canLeave("navigation"))) return false;
      const id = uuid();
      const target = destination(folderId);
      await mutate({ kind: "createNote", id, day: null, folderId: target.folderId, area: target.area });
      host.focusAfterCreate(id);
      router.push(notePathForId(id, workspace, host.viewPath));
      return true;
    } catch (error) {
      setRegularNoteCreateError(localizedError(error, tFor(host.language)));
      return false;
    } finally {
      creating.current = false;
      setCreatingRegularNote(false);
    }
  }
  async function writeFolder(id: string, label: string, parentId: string | null, board = false) {
    const parsed = noteFolderNameSchema.safeParse(label);
    if (!parsed.success)
      throw Error(host.language === "ru" ? parsed.error.issues[0].message : "Enter a valid folder name.");
    const name = parsed.data;
    const folder = data.folders.find((f) => f.id === id);
    if (folder && !(await canLeave())) throw Error(editorText("Не удалось сохранить заметку."));
    const filter = folder?.filter ?? null;
    try {
      await mutate({ kind: "folder", id, name, parentId, filter, board });
    } catch (e) {
      if (e === "conflict") throw Object.assign(new Error(), { code: "NOTE_FOLDER_NAME_CONFLICT" });
      throw e;
    }
    return folderSummary(
      { ...folder, id, name, parentId, filter, viewMode: board ? "BOARD" : folder?.viewMode },
      workspace,
    );
  }
  async function moveNoteFolder(id: string, parentId: string | null, destinationSpaceId?: string) {
    const folder = data.folders.find((f) => f.id === id);
    if (!folder || !(await canLeave())) throw Error(editorText("Не удалось переместить папку."));
    const target = destination(parentId);
    await mutate({
      kind: "moveFolder",
      id,
      parentId: target.folderId,
      area: target.area,
      destination: destinationSpaceId,
    });
    if (destinationSpaceId && destinationSpaceId !== workspace && view.kind === "regular-notes") {
      const moved = descendantFolderIds(data.folders, id);
      if (
        (view.folderId && moved.has(view.folderId)) ||
        (view.noteId && moved.has(data.notes.find((n) => n.id === view.noteId)?.folderId ?? ""))
      )
        router.replace(notesRootPath(activeSpace));
    }
    return folderSummary({ ...folder, parentId: target.folderId }, destinationSpaceId ?? workspace);
  }
  async function moveRegularNote(id: string, folderId: string | null, destinationSpaceId?: string) {
    if (!(await canLeave())) throw Error(editorText("Не удалось сохранить заметку."));
    const target = destination(folderId);
    await mutate({
      kind: "moveNote",
      id,
      folderId: target.folderId,
      area: target.area,
      destination: destinationSpaceId,
    });
    window.dispatchEvent(new CustomEvent("regular-note-folder-changed", { detail: { id, folderId: target.folderId } }));
    if (destinationSpaceId && destinationSpaceId !== workspace && view.kind === "regular-notes" && view.noteId === id)
      router.replace(notesRootPath(activeSpace));
  }
  async function deleteNoteFolder(id: string, recursive: boolean) {
    if (!(await canLeave())) throw Error(editorText("Не удалось сохранить заметку."));
    const removed = descendantFolderIds(data.folders, id);
    await mutate({ kind: "deleteFolder", id, recursive });
    if (
      view.kind === "regular-notes" &&
      ((view.folderId && removed.has(view.folderId)) ||
        (view.noteId && removed.has(data.notes.find((n) => n.id === view.noteId)?.folderId ?? "")))
    )
      router.replace(notesRootPath(activeSpace));
  }
  function setFolderViewMode(id: string, viewMode: "LIST" | "BOARD") {
    setFolders((folders) => folders.map((f) => (f.id === id ? { ...f, viewMode } : f)));
  }
  async function restoreItem(id: string, mode: "restore" | "replace" | "append" | "delete") {
    const item = data.notes.find((n) => n.id === id && n.deletedAt);
    if (!item) throw Error(editorText("Заметка не найдена."));
    const existing = item.day && data.notes.find((n) => n.day === item.day && !n.deletedAt);
    if (mode === "delete") await mutate({ kind: "deleteNote", id });
    else if (!existing) await mutate({ kind: "restoreNote", id });
    else if (mode === "restore") return false;
    else {
      const prefix = mode === "append" ? existing.markdown + "\n\n" : "";
      const offset = findWikiLinks(prefix).length;
      const wikiBindings = [
        ...(mode === "append" ? (existing.wikiBindings ?? []) : []),
        ...(item.wikiBindings ?? []).map((b) => ({ ...b, ordinal: b.ordinal + offset })),
      ];
      await mutate({
        kind: "mergeJournal",
        id,
        target: existing.id,
        revision: existing.revision,
        epoch: existing.taskEpoch ?? 0,
        sourceEpoch: item.taskEpoch ?? 0,
        checklist: [...(mode === "append" ? checklist(existing) : []), ...checklist(item)],
        mode,
        wikiBindings,
        ...noteProjections(prefix + item.markdown),
      });
    }
    return true;
  }

  return {
    ...host,
    account,
    notes,
    regularNotes,
    noteFolders,
    month,
    changeMonth,
    notesState: "ready" as const,
    regularNotesState: "ready" as "ready" | "loading" | "error",
    retryNotes: retryRegularNotes,
    retryRegularNotes,
    creatingRegularNote,
    regularNoteCreateError,
    regularNoteOperationError,
    createRegularNote,
    restoreItem,
    createNoteFolder: (name: string, parent: string | null) => writeFolder(uuid(), name, parent),
    createBoard: (name: string, parent: string | null) => writeFolder(uuid(), name, parent, true),
    renameNoteFolder: (id: string, name: string) =>
      writeFolder(id, name, data.folders.find((f) => f.id === id)?.parentId ?? null),
    moveNoteFolder,
    moveRegularNote,
    deleteNoteFolder,
    setFolderExpanded,
    setFolderViewMode,
    selectSpace: (space: SpaceSummary) => router.push(pathForSpaceView(view, space)),
    async createSpace(name: string) {
      const created: SpaceSummary = { id: parseSpaceId(uuid()), name, role: "OWNER", isDefault: false };
      await host.updateSpace(created);
      router.push(dayPath(created, localDateToDateKey(new Date())));
      return created;
    },
  };
}

const Context = createContext<ReturnType<typeof useLibraryController> | null>(null);
export const JournalControllerProvider = Context.Provider;
export function useJournalController() {
  const value = useContext(Context);
  if (!value) throw Error("JournalControllerProvider is required");
  return value;
}
