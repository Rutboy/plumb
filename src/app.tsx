import {
  type ComponentProps,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { X } from "lucide-react";
import { ChatSession } from "./components/chat/chat-session";
import { ChatPage } from "./components/chat/chat-page";
import { JournalNavigationProvider } from "./components/navigation/journal-navigation-state";
import { JournalControllerProvider, useLibraryController } from "./components/journal/shared/journal-controller";
import { DesktopJournal } from "./components/journal/desktop/desktop-journal-shell";
import {
  appViewFromPathname,
  dayPath,
  meetingsPath,
  notePathForId,
  notesRootPath,
  noteListReturnTarget,
  type AppView,
} from "./lib/app-view";
import { SpaceNameConflictError } from "./lib/space-errors";
import { parseSpaceId, type SpaceSummary } from "./lib/space";
import {
  NoteMediaStage,
  NoteMediaSlot,
  BackgroundMediaStatus,
  mediaSourcesActive,
} from "./lib/editor/background-media";
import { Toaster } from "./components/ui/sonner";
import { noteProjections } from "./autosave";
import {
  MeetingsSessionScope,
  MeetingsSessionProvider,
  useMeetingsSession,
} from "./components/meetings/meetings-session";
import { MeetingsPage } from "./components/meetings/meetings-page";
import { MeetingDialog, type MeetingDialogMode } from "./components/meeting-dialog";
import { eventsOnDay } from "./lib/meetings/materialize";

import { Button } from "./components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "./components/ui/dialog";
import { Textarea } from "./components/ui/textarea";
import { readRecovery, forgetRecovery, hasPendingRecovery } from "./recovery";
import { localizedError, setLanguage, tFor } from "./i18n";
import { JournalMeetings } from "./journal-meetings";

import { localDateToDateKey } from "./lib/date";
import { resolveInternalNoteLink } from "./lib/internal-note-links";

import { attachmentId, installExplorerDrop, local, systemLanguage, uuid, type NativeFileDrop } from "./platform";
import { SettingsDialog } from "./settings-dialog";
import { applyJournalTheme } from "./lib/client/journal-theme";
import { confirmAction } from "./confirm-action";
import { TasksPage } from "./components/tasks-page";
import { JournalLinkedTasks } from "./components/journal-linked-tasks";
import { TASKS_CHANGED } from "./lib/client/tasks";
import type { Bootstrap, EventRecord, Mutation, Note, Settings, Snapshot } from "./model";

const empty: Snapshot = { notes: [], folders: [], references: [], calendars: [], events: [] };
const journalMeetingPreference = (library: string) => `kakdela:meetings:${library}:collapsed`;
const NoteView = lazy(() => import("./note-view").then((module) => ({ default: module.NoteView })));
// Meeting sessions reset per workspace. Keep each persistent editor outside
// that keyed subtree while providing the originating day panel its own session.
function EditorSlot({ source, children }: ComponentProps<typeof NoteMediaSlot>) {
  const meetings = useMeetingsSession();
  return (
    <NoteMediaSlot source={source}>
      {(paused) => <MeetingsSessionScope value={meetings}>{children(paused)}</MeetingsSessionScope>}
    </NoteMediaSlot>
  );
}

export function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("light");
  const [failure, setFailure] = useState<unknown>();
  const [data, setData] = useState(empty);
  const [workspace, setWorkspace] = useState("");

  const [path, setPath] = useState("");
  const scope = useRef({ id: "", generation: 0 });
  const generation = scope.current.generation;
  const ownsWorkspace = () => scope.current.id === workspace && scope.current.generation === generation;
  const navigationEpoch = useRef(0);
  const [focusTitle, focusAfterCreate] = useState("");
  const [referenceToFocus, setReferenceToFocus] = useState<{ id: string; ordinal: number }>();
  const [editorGeneration, setEditorGeneration] = useState(0);
  const today = localDateToDateKey(new Date());

  const view: AppView = appViewFromPathname(path.split("?")[0]) ?? { kind: "day", date: today };
  const day = view.kind === "day" ? view.date : today;
  const activeId = view.kind === "regular-notes" ? view.noteId : undefined;
  const route = view.kind === "day" ? "journal" : view.kind === "regular-notes" ? "notes" : view.kind;
  const [dayDraftVersion, setDayDraftVersion] = useState(0);

  const [settingsOpen, setSettingsOpen] = useState<boolean | "ai" | "calendar" | "speech">(false);
  const [journalMeeting, setJournalMeeting] = useState<{
    calendarId: string;
    mode: MeetingDialogMode;
    event?: EventRecord;
  }>();
  const [journalMeetingsOpen, setJournalMeetingsOpen] = useState(true);
  const recurringIds = useMemo(() => {
    const repeating = new Set(data.series?.filter((s) => !s.untilDate).map((s) => s.id));
    return new Set([
      ...(data.slots?.flatMap((slot) => (slot.eventId && repeating.has(slot.seriesId) ? [slot.eventId] : [])) ?? []),
      ...data.events.filter((e) => e.icsSeries).map((e) => e.id),
    ]);
  }, [data.series, data.slots, data.events]);
  const [notice, setNotice] = useState("");

  const [recovery, setRecovery] = useState<ReturnType<typeof readRecovery>>();
  const [recoveryError, setRecoveryError] = useState(false);
  const libraryBusy = useRef(false);
  const guard = useRef<((purpose?: "navigation") => Promise<boolean>) | undefined>(undefined);
  const dropFiles = useRef<((drop: NativeFileDrop) => void) | undefined>(undefined);
  const dataEpoch = useRef(0);
  const saveEpoch = useRef(0);
  const actions = useRef<
    | {
        error(error: unknown): void;
        create(): void;
        follow(href: string): void;
        search(): void;
      }
    | undefined
  >(undefined);
  const language = bootstrap?.settings.language ?? systemLanguage();
  const t = tFor(language);
  const active =
    route === "journal"
      ? data.notes.find((note) => note.day === day && !note.deletedAt)
      : data.notes.find((note) => note.id === activeId);
  // A parked empty day can own a transfer before its first SQLite write.
  // Never reuse its identity for a different record on the same civil day.
  const dayDraftIds = useRef(new Map<string, string>());
  const dayKey = workspace + ":" + day;
  const dayDraft = useMemo<Note>(
    () => ({
      id: dayDraftIds.current.get(dayKey) ?? uuid(),
      folderId: null,
      day,
      title: "",
      markdown: "",
      revision: 0,
      updatedAt: "",
      deletedAt: null,
      area: "notes",
    }),
    [dayKey, day, dayDraftVersion],
  );
  useLayoutEffect(() => {
    if (!mediaSourcesActive()) dayDraftIds.current.clear();
    if (route === "journal" && workspace) {
      if (active) dayDraftIds.current.delete(dayKey);
      else dayDraftIds.current.set(dayKey, dayDraft.id);
    }
  }, [route, workspace, dayKey, dayDraft, active]);
  const ensureDayNote = useMemo(() => {
    let creating: Promise<string> | undefined;
    return () =>
      (creating ??= local
        .mutate<string>(workspace, {
          kind: "createNote",
          id: dayDraft.id,
          folderId: null,
          day: dayDraft.day,
        })
        .catch((error) => {
          creating = undefined;
          throw error;
        }));
  }, [workspace, dayDraft]);
  const activeNote = route === "journal" ? (active ?? dayDraft) : route === "notes" ? active : undefined;

  const report = useCallback((error: unknown) => setNotice(localizedError(error, tFor(language))), [language]);
  const spaces = useMemo<SpaceSummary[]>(
    () =>
      bootstrap?.workspaces.map((s) => ({
        ...s,
        id: parseSpaceId(s.id),
        role: "OWNER",
        isDefault: s.id === bootstrap.defaultWorkspaceId,
        isSystem: s.id === bootstrap.systemWorkspaceId,
      })) ?? [],
    [bootstrap?.workspaces, bootstrap?.defaultWorkspaceId, bootstrap?.systemWorkspaceId],
  );
  const activeSpace = spaces.find((s) => s.id === workspace);
  async function initialize(afterWorkspaceDeletion = false) {
    // When the underlying library is replaced, the previous editor must never
    // be revived, even if the new snapshot cannot be read.
    const generation = scope.current.generation + 1;
    scope.current = { id: "", generation };
    navigationEpoch.current++;
    dataEpoch.current++;
    dayDraftIds.current.clear();
    setBootstrap(undefined);
    setData(empty);
    setWorkspace("");
    setSettingsOpen(false);
    setFailure(undefined);
    try {
      const state = await local.bootstrap();
      let id = afterWorkspaceDeletion ? state.systemWorkspaceId : state.defaultWorkspaceId;
      let loaded: Snapshot | undefined;
      let pending: ReturnType<typeof readRecovery>;
      for (const space of state.workspaces) {
        pending = readRecovery(space.id);
        if (!pending) continue;
        const snapshot = await local.snapshot(space.id);
        if (scope.current.generation !== generation) return false;
        while (
          pending &&
          snapshot.notes.some(
            (note) =>
              (note.id === pending?.id || note.id === pending?.copyId) &&
              note.title === pending?.title &&
              note.markdown === pending?.markdown &&
              !note.deletedAt,
          )
        ) {
          forgetRecovery(space.id, pending.copyId);
          const next = readRecovery(space.id);
          if (next?.copyId === pending.copyId) break;
          pending = next;
        }
        if (pending) {
          id = space.id;
          loaded = snapshot;
          break;
        }
      }
      const snapshot = loaded ?? (await local.snapshot(id));
      navigationEpoch.current++;
      dataEpoch.current++;
      if (scope.current.generation !== generation) return false;
      scope.current = { id, generation };
      setRecoveryError(false);
      setRecovery(pending);
      let collapsed = false;
      try {
        collapsed = localStorage.getItem(journalMeetingPreference(state.systemWorkspaceId)) === "true";
      } catch {}
      setJournalMeetingsOpen(!collapsed);
      setPath(dayPath({ id }, localDateToDateKey(new Date())));
      setLanguage(state.settings.language);
      setBootstrap(state);
      setWorkspace(id);
      setData(snapshot);
      return true;
    } catch (error) {
      if (scope.current.generation === generation) setFailure(error);
      return false;
    }
  }

  useEffect(() => {
    void initialize();
  }, []);
  useEffect(() => setJournalMeeting(undefined), [workspace, route, day]);
  useLayoutEffect(() => {
    const preference = bootstrap?.settings.theme ?? "system";
    const query = matchMedia("(prefers-color-scheme: dark)");
    function sync() {
      const dark = preference === "dark" || (preference === "system" && query.matches);
      const theme = dark ? "dark" : "light";
      applyJournalTheme(theme);
      // Sonner's system mode leaves a media listener behind on each remount.
      // The app already owns this subscription across workspace switches.
      setResolvedTheme(theme);
    }
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, [bootstrap?.settings.theme]);

  useEffect(() => {
    let disposed = false;
    const unbind: Array<() => void> = [];
    function keep(unlisten: () => void) {
      if (disposed) unlisten();
      else unbind.push(unlisten);
    }
    void local
      .onClose(() => {
        if (libraryBusy.current) return;
        if (mediaSourcesActive()) return actions.current?.error("busy_media");
        void Promise.resolve(guard.current?.() ?? true)
          .then((ok) => {
            if (ok && !libraryBusy.current && !mediaSourcesActive()) return local.close(false);
          })
          .catch((error) => actions.current?.error(error));
      })
      .then((unlisten) => {
        keep(unlisten);
        if (!disposed) return local.close(true);
      })
      .catch(() => undefined);
    keep(installExplorerDrop(() => actions.current?.error("file")));
    void local
      .onDrop((drop) => dropFiles.current?.(drop))
      .then(keep)
      .catch(() => undefined);
    function keyboard(event: KeyboardEvent) {
      if (
        libraryBusy.current ||
        !scope.current.id ||
        event.defaultPrevented ||
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]')
      )
        return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        actions.current?.create();
      } else if (["f", "k"].includes(event.key.toLowerCase())) {
        if (
          event.key.toLowerCase() === "k" &&
          event.target instanceof Element &&
          event.target.closest("input, textarea, [contenteditable=true]")
        )
          return;
        event.preventDefault();
        actions.current?.search();
      }
    }
    function link(event: MouseEvent) {
      if (event.defaultPrevented) return;
      const href = event.target instanceof Element ? event.target.closest("a[href]")?.getAttribute("href") : undefined;
      if (!href) return;
      event.preventDefault();
      actions.current?.follow(href);
    }
    document.addEventListener("keydown", keyboard);
    document.addEventListener("click", link);
    document.addEventListener("auxclick", link);
    return () => {
      disposed = true;
      unbind.forEach((stop) => stop());
      document.removeEventListener("keydown", keyboard);
      document.removeEventListener("click", link);
      document.removeEventListener("auxclick", link);
    };
  }, []);

  function pendingMedia() {
    if (!mediaSourcesActive()) return false;
    report("busy_media");
    return true;
  }
  async function canLeave(purpose?: "navigation") {
    if (libraryBusy.current || recovery || (!purpose && pendingMedia())) return false;
    const saved = await (guard.current?.(purpose) ?? true);
    return saved && !libraryBusy.current && (purpose === "navigation" || !pendingMedia());
  }

  const mountedNote = useRef(active);
  mountedNote.current = active;
  const reload = useCallback(async () => {
    if (!ownsWorkspace()) return;
    const epoch = ++dataEpoch.current;
    const next = await local.snapshot(workspace);
    if (!ownsWorkspace() || epoch !== dataEpoch.current) return;
    const current = mountedNote.current;
    if (current && !next.notes.some((n) => n.id === current.id && !n.deletedAt) && !(await (guard.current?.() ?? true)))
      return;
    if (ownsWorkspace() && epoch === dataEpoch.current) setData(next);
  }, [workspace, generation]);
  useEffect(() => {
    function saved(event: Event) {
      // A parked note can commit while navigation is reading its destination.
      saveEpoch.current++;
      if ((event as CustomEvent).detail?.workspace === workspace) void reload().catch(report);
    }
    window.addEventListener("plumb-media-saved", saved);
    const listener = local.onCalendars(() => void reload().catch(() => report("database"))).catch(() => undefined);
    return () => {
      window.removeEventListener("plumb-media-saved", saved);
      void listener.then((stop) => stop?.());
    };
  }, [reload]);
  async function mutate(change: Mutation, onCommitted?: () => void) {
    if (!ownsWorkspace()) throw Error("conflict");
    await local.mutate(workspace, change);
    onCommitted?.();
    await reload();
  }
  async function navigate(href: string, ordinal?: number, explicit = false, journalId?: string) {
    const epoch = ++navigationEpoch.current;
    const next = appViewFromPathname(href.split("?")[0]);
    if (!next) return report("broken_link");
    const target = next.kind === "chat" ? new URLSearchParams(href.split("?")[1]).get("spaceId") : null;
    const id = next.spaceId ?? (target && bootstrap?.workspaces.some((w) => w.id === target) ? target : workspace);
    if (explicit && !bootstrap?.workspaces.some((w) => w.id === id)) return report("broken_link");
    if (!(await canLeave("navigation")) || epoch !== navigationEpoch.current) return;
    let current = data;
    if (id !== workspace || explicit) {
      // Read again if input committed while resolving a same-space link.
      let before: number;
      do {
        before = saveEpoch.current;
        try {
          current = await local.snapshot(id);
        } catch (error) {
          if (epoch === navigationEpoch.current) report(explicit && error === "missing" ? "broken_link" : error);
          return;
        }
        if (epoch !== navigationEpoch.current) return;
        if (!(await canLeave("navigation")) || epoch !== navigationEpoch.current) return;
      } while (before !== saveEpoch.current);
    }
    if (
      explicit &&
      next.kind === "regular-notes" &&
      !current.notes.some((n) => n.id === next.noteId && !n.day && !n.deletedAt)
    )
      return report("broken_link");
    if (journalId && next.kind === "day") {
      const currentDay = current.notes.find((note) => note.day === next.date && !note.deletedAt);
      if ((currentDay?.id ?? dayDraftIds.current.get(id + ":" + next.date)) !== journalId) return report("broken_link");
    }
    if (id !== workspace) {
      dataEpoch.current++;
      scope.current = { id, generation: generation + 1 };
      setData(current);
      setWorkspace(id);
    } else if (explicit) {
      dataEpoch.current++;
      setData(current);
    }
    setReferenceToFocus(
      ordinal === undefined
        ? undefined
        : {
            id:
              next.kind === "regular-notes"
                ? (next.noteId ?? "")
                : (current.notes.find((n) => n.day === (next.kind === "day" ? next.date : null) && !n.deletedAt)?.id ??
                  ""),
            ordinal,
          },
    );
    setPath(href);
  }
  const routeAction = useRef(navigate);
  routeAction.current = navigate;
  const router = useMemo(() => {
    const push = (href: string) => {
      void routeAction.current(href).catch(report);
    };
    return { push, replace: push };
  }, [report]);
  function openNote(id: string, ordinal?: number) {
    const n = data.notes.find((n) => n.id === id && !n.deletedAt);
    if (!n) return report("broken_link");
    void navigate(n.day ? dayPath({ id: workspace }, n.day) : notePathForId(id, workspace, path), ordinal).catch(
      report,
    );
  }
  function visitDay(date: string) {
    router.push(dayPath({ id: workspace }, date));
  }
  async function createWiki(title: string, folderId: string | null) {
    if (!(await canLeave())) return;
    const id = await local.mutate<string>(workspace, { kind: "createNote", id: uuid(), folderId, day: null, title });
    await reload();
    return id;
  }
  async function trash(note: Note) {
    if (!(await canLeave())) return false;
    await mutate({ kind: "trashNote", id: note.id });
    if (note.id === activeId) router.replace(notesRootPath({ id: workspace }));
    if (note.day === day) {
      dayDraftIds.current.delete(dayKey);
      setDayDraftVersion((v) => v + 1);
    }
    window.dispatchEvent(new CustomEvent("regular-note-folder-changed", { detail: { id: note.id } }));
    return true;
  }
  async function updateSpace(space: SpaceSummary) {
    try {
      await local.mutate(workspace, { kind: "workspace", id: space.id, name: space.name });
    } catch (e) {
      if (e === "space_name_conflict" || e === "conflict") throw new SpaceNameConflictError();
      throw e;
    }
    setBootstrap(await local.bootstrap());
  }
  async function deleteSpace(id: string) {
    if (!(await canLeave())) throw Error();
    await local.mutate(workspace, { kind: "deleteWorkspace", id });
    if (id === workspace) await initialize(true);
    else setBootstrap(await local.bootstrap());
  }
  function symbolSearch(query?: string) {
    window.dispatchEvent(
      new CustomEvent("open-note-search", {
        detail: query ? { query, spaceId: workspace } : undefined,
      }),
    );
  }
  function onSaved(note: Note, sources: Note[] = []) {
    if (!ownsWorkspace()) return;
    saveEpoch.current++;
    window.dispatchEvent(new CustomEvent("regular-note-outbox-state", { detail: { id: note.id, status: "saved" } }));
    setData((previous) => {
      const notes = [note];
      if (sources.length) {
        const currentRevisions = new Map(previous.notes.map(({ id, revision }) => [id, revision]));
        notes.push(...sources.filter(({ id, revision }) => (currentRevisions.get(id) ?? -1) < revision));
      }
      const changed = new Set(notes.map(({ id }) => id));
      return {
        ...previous,
        notes: [...notes, ...previous.notes.filter((item) => !changed.has(item.id))],
        references: [
          ...previous.references.filter((item) => !changed.has(item.noteId)),
          ...notes.flatMap(({ id, markdown }) => {
            const projections = noteProjections(markdown);
            return [
              ...projections.tags.map((value) => ({ noteId: id, kind: "tag" as const, value })),
              ...projections.links.map((value) => ({ noteId: id, kind: "wiki" as const, value })),
            ];
          }),
        ],
      };
    });
  }

  async function applySettings(patch: Partial<Settings>) {
    if (!bootstrap || !(await canLeave())) return;
    const settings = { ...bootstrap.settings, ...patch };
    try {
      await local.mutate(workspace, { kind: "settings", ...settings });
      setLanguage(settings.language);
      setBootstrap((current) => current && { ...current, settings });
    } catch (error) {
      report(error);
    }
  }

  async function saveDefaultWorkspace(id: string) {
    if (libraryBusy.current) throw new Error("busy");
    libraryBusy.current = true;
    try {
      await local.mutate(workspace, { kind: "defaultWorkspace", id });
      setBootstrap((current) => current && { ...current, defaultWorkspaceId: id });
    } finally {
      libraryBusy.current = false;
    }
  }

  function openCalendar(date = day) {
    router.push(meetingsPath({ id: workspace }, date));
  }
  async function createJournalMeeting() {
    try {
      const current = data.calendars.find((c) => !c.subscription && !c.dav);
      const calendarId = current?.id ?? uuid();
      if (!current) await mutate({ kind: "calendar", id: calendarId, name: t("Calendar") });
      setJournalMeeting({ calendarId, mode: "create" });
    } catch (error) {
      report(error);
    }
  }

  async function cleanupStorage(token: string) {
    if (libraryBusy.current || recovery || mediaSourcesActive()) throw "busy";
    libraryBusy.current = true;
    try {
      if (!(await (guard.current?.() ?? true)) || mediaSourcesActive() || hasPendingRecovery()) throw "busy";
      return await local.cleanupStorage(token);
    } finally {
      libraryBusy.current = false;
    }
  }

  async function libraryOperation(restore: boolean, preferenceDirty: boolean) {
    if (libraryBusy.current || recovery || pendingMedia()) return;
    libraryBusy.current = true;
    try {
      if (
        restore &&
        !(await confirmAction(
          t("Restore backup"),
          t("Restore"),
          t("Select the Plumb backup folder. Restoring will replace the current library.") +
            (preferenceDirty ? " " + t("Your default workspace selection will be lost.") : ""),
        ))
      )
        return;
      if (!(await (guard.current?.() ?? true)) || pendingMedia()) {
        if (!preferenceDirty) setSettingsOpen(false);
        setNotice(t("Could not save your changes"));
        return;
      }
      if (restore) {
        if ((await local.restore()) && (await initialize())) setNotice(t("Backup restored"));
      } else {
        const path = await local.backup();
        if (path) setNotice(t("Backup created") + " \u00b7 " + path);
      }
    } catch (error) {
      report(error);
    } finally {
      libraryBusy.current = false;
    }
  }

  async function finishRecovery(copyId: string) {
    forgetRecovery(workspace, copyId);
    if (bootstrap?.workspaces.some((space) => readRecovery(space.id))) await initialize();
    else setRecovery(undefined);
  }
  async function recoverCopy() {
    if (!recovery || libraryBusy.current) return;
    libraryBusy.current = true;
    try {
      const { copyId: id, title, markdown } = recovery;
      await local.recoverCopy(workspace, id, { title, markdown });
      const next = await local.snapshot(workspace);
      setData(next);
      setPath(notePathForId(id, workspace, path));
      await finishRecovery(id);
    } catch {
      setRecoveryError(true);
    } finally {
      libraryBusy.current = false;
    }
  }

  function renderNote(id: string, onDeleted?: () => void, focus = false, consumed?: () => void) {
    const current = data.notes.find((n) => n.id === id && !n.deletedAt) ?? (route === "journal" ? dayDraft : undefined);
    if (!current) return null;
    const back = noteListReturnTarget(new URLSearchParams(path.split("?")[1]).get("returnTo"), workspace);
    return (
      <EditorSlot
        source={{ workspace, workspaceName: activeSpace?.name, id: current.id, day: current.day, title: current.title }}
      >
        {(paused) => (
          <Suspense
            fallback={
              <div className="empty" role="status">
                {t("Loading Plumb…")}
              </div>
            }
          >
            <NoteView
              key={current.id + ":" + editorGeneration + ":" + language}
              paused={paused}
              note={current}
              draft={!active && route === "journal"}
              ensureNote={!active && route === "journal" ? ensureDayNote : undefined}
              language={language}
              workspace={workspace}
              notes={data.notes}
              folders={data.folders}
              references={data.references}
              referenceToFocus={referenceToFocus?.id === current.id ? referenceToFocus : undefined}
              guard={guard}
              dropFiles={dropFiles}
              onRecovered={(copy, next) => {
                if (paused || !ownsWorkspace()) {
                  window.dispatchEvent(new CustomEvent("plumb-media-saved", { detail: { workspace, id: copy.id } }));
                  return;
                }
                dataEpoch.current++;
                setData(next);
                setPath(notePathForId(copy.id, workspace));
              }}
              onOpen={openNote}
              onOpenDay={(date) => void visitDay(date)}
              onCreateWikiNote={createWiki}
              audioEntry={path.endsWith("?audio=1")}
              focusTask={new URLSearchParams(path.split("?")[1]).get("task")}
              onTaskChanged={async () => {
                const epoch = navigationEpoch.current;
                const next = await local.snapshot(workspace);
                if (
                  !ownsWorkspace() ||
                  epoch !== navigationEpoch.current ||
                  !(await canLeave()) ||
                  epoch !== navigationEpoch.current
                )
                  return;
                dataEpoch.current++;
                setData(next);
                setEditorGeneration((v) => v + 1);
              }}
              focusTitle={focus}
              onTitleFocusConsumed={consumed}
              onSymbol={symbolSearch}
              onInternalLink={followInternalLink}
              onAction={async (kind) => {
                if (kind !== "trash") return false;
                const ok = await trash(current);
                if (ok) onDeleted?.();
                return ok;
              }}
              onBack={
                route === "notes" && !onDeleted && back
                  ? () => router.push(back?.href ?? notesRootPath({ id: workspace }))
                  : undefined
              }
              journalOverview={
                !paused &&
                route === "journal" && (
                  <>
                    <JournalMeetings
                      key={day}
                      date={day}
                      events={eventsOnDay(data.events, day)}
                      recurringIds={recurringIds}
                      language={language}
                      open={journalMeetingsOpen}
                      onOpenChange={(open) => {
                        try {
                          if (bootstrap)
                            localStorage.setItem(journalMeetingPreference(bootstrap.systemWorkspaceId), String(!open));
                          setJournalMeetingsOpen(open);
                        } catch (error) {
                          report(error);
                        }
                      }}
                      onOpenCalendar={() => openCalendar(day)}
                      onCreate={() => void createJournalMeeting()}
                      onOpenNote={openNote}
                      onEdit={(event, mode) => setJournalMeeting({ calendarId: event.calendarId, event, mode })}
                    />
                    {activeSpace && <JournalLinkedTasks date={day} space={activeSpace} />}
                  </>
                )
              }
              onError={report}
              onSaved={onSaved}
            />
          </Suspense>
        )}
      </EditorSlot>
    );
  }
  useEffect(() => {
    const changed = (event: Event) => {
      const { spaceId } = (event as CustomEvent<{ spaceId: string; ids: string[] }>).detail;
      if (spaceId !== workspace) return;
      void reload().catch(report);
    };
    window.addEventListener(TASKS_CHANGED, changed);
    return () => window.removeEventListener(TASKS_CHANGED, changed);
  }, [workspace, reload, report]);
  const controller = useLibraryController({
    view,
    viewPath: path,
    spaces,
    activeSpace: activeSpace ?? { id: workspace as SpaceSummary["id"], role: "OWNER", isDefault: false, name: "" },
    data,
    language,
    router,
    canLeave,
    updateSpace,
    deleteSpace,
    trash,
    focusAfterCreate,
    renderNote,
    mutate,
    report,
    reload,
    openSettings: () => setSettingsOpen(true),
    openCalendarSettings: () => setSettingsOpen("calendar"),
    openAISettings: (section) => setSettingsOpen(section === "speech" ? "speech" : "ai"),
  });
  function followInternalLink(href: string) {
    const link = resolveInternalNoteLink(href, window.location.origin);
    if (!link) return report("broken_link");
    const id = link.workspace ?? workspace;
    const destination =
      link.kind === "journal"
        ? dayPath({ id }, link.date)
        : notePathForId(link.id, id, id === workspace ? path : undefined);
    void navigate(destination, undefined, true).catch(report);
  }
  actions.current = {
    error: report,
    create: () => void controller.createRegularNote(),
    search: () => symbolSearch(),
    follow(href) {
      const attachment = attachmentId(href);
      if (attachment) {
        void local.exportAttachment(attachment).catch(report);
        return;
      }
      if (resolveInternalNoteLink(href, window.location.origin) || /^\/(spaces|notes|day)\//.test(href))
        return followInternalLink(href);
      if (/^https?:\/\//i.test(href)) void local.openExternal(href).catch(report);
    },
  };

  if (!bootstrap || !workspace || !activeSpace)
    return (
      <div className="empty">
        <span aria-hidden="true" className="brand-mark" />
        <h1>{failure ? t("Could not open Plumb") : t("Loading Plumb…")}</h1>
        {Boolean(failure) && (
          <>
            <p role="alert">{localizedError(failure, t)}</p>
            <Button variant="ghost" onClick={() => void initialize()}>
              {t("Retry")}
            </Button>
          </>
        )}
      </div>
    );

  return (
    <JournalControllerProvider value={controller}>
      <JournalNavigationProvider>
        <ChatSession guard={guard}>
          <NoteMediaStage>
            <MeetingsSessionProvider>
              <div className="flex h-dvh flex-col">
                <BackgroundMediaStatus
                  language={language}
                  canNavigate={(source) =>
                    spaces.some((s) => s.id === source.workspace) &&
                    (source.workspace !== workspace ||
                      Boolean(source.day) ||
                      data.notes.some((n) => n.id === source.id && !n.deletedAt))
                  }
                  navigate={(source) =>
                    void navigate(
                      source.day
                        ? dayPath({ id: source.workspace }, source.day)
                        : notePathForId(source.id, source.workspace),
                      undefined,
                      true,
                      source.day ? source.id : undefined,
                    ).catch(report)
                  }
                />
                <DesktopJournal>
                  {activeNote &&
                    !activeNote.deletedAt &&
                    renderNote(activeNote.id, undefined, activeNote.id === focusTitle, () => focusAfterCreate(""))}
                  {view.kind === "chat" && <ChatPage key={view.conversationId ?? "home"} />}
                  {view.kind === "tasks" && <TasksPage key={workspace + ":" + view.filter} filter={view.filter} />}
                  {view.kind === "meetings" && <MeetingsPage />}
                </DesktopJournal>
              </div>
              {settingsOpen && (
                <SettingsDialog
                  initialSection={settingsOpen === true ? undefined : settingsOpen}
                  settings={bootstrap.settings}
                  defaultWorkspaceId={bootstrap.defaultWorkspaceId}
                  t={t}
                  onChange={(patch) => void applySettings(patch)}
                  onSaveDefaultWorkspace={saveDefaultWorkspace}
                  onClose={() => {
                    if (!libraryBusy.current) setSettingsOpen(false);
                  }}
                  onCleanup={cleanupStorage}
                  onRestore={(dirty) => libraryOperation(true, dirty)}
                  transfer={{
                    flush: canLeave,
                    refresh: async () => {
                      setBootstrap(await local.bootstrap());
                      await reload();
                    },
                  }}
                  onBackup={(dirty) => libraryOperation(false, dirty)}
                />
              )}
              {route === "journal" && journalMeeting && (
                <MeetingDialog
                  key={journalMeeting.event?.id ?? "create"}
                  calendarId={journalMeeting.calendarId}
                  date={day}
                  mode={journalMeeting.mode}
                  meeting={journalMeeting.event}
                  onClose={() => setJournalMeeting(undefined)}
                />
              )}
              {recovery && (
                <Dialog open>
                  <DialogContent showCloseButton={false}>
                    <DialogTitle>{t("Unsaved text")}</DialogTitle>
                    <DialogDescription>
                      {t("Plumb found an unconfirmed edit. Save the text as a separate note or discard it.")}
                    </DialogDescription>
                    <Textarea
                      rows={6}
                      readOnly
                      aria-label={t("Unsaved text")}
                      value={[recovery.title, recovery.markdown].join("\n")}
                    />
                    {recoveryError && <p role="alert">{t("Could not save your changes")}</p>}
                    <DialogFooter>
                      <Button
                        variant="outline"
                        onClick={async () => {
                          if (
                            libraryBusy.current ||
                            !(await confirmAction(
                              t("Discard unsaved text?"),
                              t("Discard"),
                              t("You cannot undo this action."),
                            ))
                          )
                            return;
                          if (libraryBusy.current || !ownsWorkspace()) return;
                          await finishRecovery(recovery.copyId);
                        }}
                      >
                        {t("Discard")}
                      </Button>
                      <Button onClick={() => void recoverCopy()}>{t("Save a copy")}</Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              )}
              {notice && (
                <div className="notice" role="status">
                  {notice}
                  <Button variant="ghost" size="icon-compact" aria-label={t("Close")} onClick={() => setNotice("")}>
                    <X aria-hidden="true" />
                  </Button>
                </div>
              )}
              <Toaster
                theme={resolvedTheme}
                position="bottom-right"
                containerAriaLabel={t("Notifications")}
                toastOptions={{ closeButtonAriaLabel: t("Close") }}
              />
            </MeetingsSessionProvider>
          </NoteMediaStage>
        </ChatSession>
      </JournalNavigationProvider>
    </JournalControllerProvider>
  );
}
