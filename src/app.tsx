import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns3,
  Copy,
  FileText,
  Folder as FolderIcon,
  FolderPlus,
  Hash,
  Layers2,
  ListFilter,
  ListTodo,
  MoreHorizontal,
  PanelLeft,
  Plus,
  Search,
  Settings as SettingsIcon,
  Trash2,
  X,
} from "lucide-react";
import { Toaster } from "sonner";
import { noteProjections } from "./autosave";
import { Calendar } from "./calendar";
import { eventsOnDay, newAllDayEvent } from "./calendar-data";
import { CalendarInput } from "./calendar-form";
import { Control, dateFormat, Modal } from "./components";
import { localizedError, setLanguage, tFor, type Message } from "./i18n";
import { JournalMeetings } from "./journal-meetings";
import { JournalCalendar, SidebarSection } from "./journal-navigation";
import { localDateToDateKey, parseDateKey } from "./lib/date";
import { hashtagMatchesQuery } from "./lib/hashtags";
import { resolveInternalNoteLink } from "./lib/internal-note-links";
import { NoteListActions } from "./note-list-actions";
import { attachmentId, local, systemLanguage, uuid, type NativeFileDrop } from "./platform";
import { SettingsDialog } from "./settings-dialog";
import { JournalTasks, TaskBoard } from "./task-board";
import type { Area, Bootstrap, EventRecord, Folder, Mutation, Named, Note, Settings, Snapshot } from "./model";

type Route = "journal" | "notes" | "tasks" | "calendar";
type Selection = string;
export type NameForm = { title: Message; initial?: string; submit(name: string): Promise<void> };
const empty: Snapshot = { notes: [], folders: [], references: [], boards: [], tasks: [], calendars: [], events: [] };
const NoteView = lazy(() => import("./note-view").then((module) => ({ default: module.NoteView })));
const quickFolders = [
  ["recent", "Recent", Clock],
  ["archive", "Archive", Archive],
  ["templates", "Templates", Copy],
  ["trash", "Trash", Trash2],
] as const;

export function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const [failure, setFailure] = useState<unknown>();
  const [data, setData] = useState(empty);
  const [workspace, setWorkspace] = useState("");
  const [route, setRoute] = useState<Route>("journal");
  const [selection, setSelection] = useState<Selection>("notes");
  const [activeId, setActiveId] = useState("");
  const [referenceToFocus, setReferenceToFocus] = useState<{ id: string; ordinal: number }>();
  const [editorGeneration, setEditorGeneration] = useState(0);
  const today = localDateToDateKey(new Date());
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(parseDateKey(today.slice(0, 7) + "-01"));
  const [dayDraftVersion, setDayDraftVersion] = useState(0);
  const [sidebar, setSidebar] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [initialBoardId, setInitialBoardId] = useState<string>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<string[] | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [calendarJump, setCalendarJump] = useState<string>();
  const [journalMeeting, setJournalMeeting] = useState<EventRecord>();
  const [journalMeetingsOpen, setJournalMeetingsOpen] = useState(true);
  const [notice, setNotice] = useState("");
  const [nameForm, setNameForm] = useState<NameForm>();
  const [folderForm, setFolderForm] = useState<Folder>();
  const searchInput = useRef<HTMLInputElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const lastNotesRoute = useRef<"journal" | "notes">("journal");
  const guard = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const dropFiles = useRef<((drop: NativeFileDrop) => void) | undefined>(undefined);
  const dataEpoch = useRef(0);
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
  const notesRoute = route === "journal" || route === "notes";
  const active =
    route === "journal"
      ? data.notes.find((note) => note.day === day && !note.deletedAt)
      : data.notes.find((note) => note.id === activeId);
  const selectedFolder = data.folders.find((folder) => folder.id === selection);
  const dayDraft = useMemo<Note>(
    () => ({
      id: uuid(),
      folderId: null,
      day,
      title: "",
      markdown: "",
      revision: 0,
      updatedAt: "",
      deletedAt: null,
      area: "notes",
    }),
    [workspace, day, dayDraftVersion],
  );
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

  function report(error: unknown) {
    setNotice(localizedError(error, t));
  }

  async function initialize() {
    setFailure(undefined);
    try {
      const state = await local.bootstrap();
      const id = state.workspaces[0].id;
      const snapshot = await local.snapshot(id);
      setLanguage(state.settings.language);
      setBootstrap(state);
      setWorkspace(id);
      setData(snapshot);
    } catch (error) {
      setFailure(error);
    }
  }

  useEffect(() => {
    void initialize();
  }, []);
  useEffect(() => {
    if (route === "journal" || route === "notes") lastNotesRoute.current = route;
  }, [route]);

  useEffect(() => setJournalMeeting(undefined), [workspace, route, day]);
  useEffect(() => {
    if (searchOpen && notesRoute && sidebar) searchInput.current?.focus();
  }, [searchOpen, notesRoute, sidebar]);
  useEffect(() => {
    const preference = bootstrap?.settings.theme ?? "system";
    const query = matchMedia("(prefers-color-scheme: dark)");
    function sync() {
      document.documentElement.classList.toggle(
        "dark",
        preference === "dark" || (preference === "system" && query.matches),
      );
    }
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, [bootstrap?.settings.theme]);

  const filter = searchOpen ? query : (selectedFolder?.filter ?? "");
  useEffect(() => {
    let active = true;
    setMatches(null);
    if (!filter.trim() || filter.trim().startsWith("#") || !workspace) return;
    const timeout = setTimeout(() => {
      void local.search(workspace, filter.trim()).then((ids) => {
        if (active) setMatches(ids);
      }, report);
    }, 140);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [workspace, filter, active?.revision]);

  useEffect(() => {
    let disposed = false;
    const unbind: Array<() => void> = [];
    function keep(unlisten: () => void) {
      if (disposed) unlisten();
      else unbind.push(unlisten);
    }
    void local
      .onClose(() => {
        void Promise.resolve(guard.current?.() ?? true)
          .then((ok) => {
            if (ok) return local.close(false);
          })
          .catch((error) => actions.current?.error(error));
      })
      .then((unlisten) => {
        keep(unlisten);
        if (!disposed) return local.close(true);
      })
      .catch(() => undefined);
    void local
      .onDrop((drop) => dropFiles.current?.(drop))
      .then(keep)
      .catch(() => undefined);
    function keyboard(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector("dialog[open]")) return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        actions.current?.create();
      } else if (["f", "k"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        actions.current?.search();
      }
    }
    function link(event: MouseEvent) {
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

  async function canLeave() {
    return guard.current?.() ?? true;
  }

  async function changeView(next: Route, callback?: () => void) {
    if (!(await canLeave())) return;
    setRoute(next);
    callback?.();
  }

  async function reload(target = workspace) {
    const epoch = ++dataEpoch.current;
    const next = await local.snapshot(target);
    if (epoch === dataEpoch.current) setData(next);
  }

  async function mutate(change: Mutation) {
    await local.mutate(workspace, change);
    await reload();
  }

  async function changeWorkspace(id: string) {
    if (!(await canLeave())) return;
    setActiveId("");
    setSelection("notes");
    setQuery("");
    setExpandedFolders(new Set());
    if (notesRoute) setRoute("journal");
    setWorkspace(id);
    await reload(id);
  }

  function selectBucket(bucket: Selection) {
    void changeView("notes", () => {
      setSelection(bucket);
      setActiveId("");
      setSearchOpen(false);
      setQuery("");
    });
  }

  function openNote(id: string, ordinal?: number) {
    const note = data.notes.find((item) => item.id === id);
    if (note?.day && !note.deletedAt) {
      void visitDay(note.day, ordinal);
      return;
    }
    void changeView("notes", () => {
      setActiveId(id);
      setReferenceToFocus(ordinal === undefined ? undefined : { id, ordinal });
      if (searchOpen) {
        setSearchOpen(false);
        setQuery("");
      }
    });
  }

  async function createNote(options: { journal?: string; wiki?: { title: string; folderId: string | null } } = {}) {
    if (!workspace || !(await canLeave())) return;
    const useSelection = route === "notes" && !options.journal && !options.wiki;
    const area: Area =
      useSelection && selection === "archive"
        ? "archive"
        : useSelection && selection === "templates"
          ? "templates"
          : "notes";
    const folderId = options.wiki
      ? options.wiki.folderId
      : useSelection && area === "notes" && selectedFolder?.filter === null
        ? selectedFolder.id
        : null;
    try {
      const id = await local.mutate<string>(workspace, {
        kind: "createNote",
        id: uuid(),
        folderId,
        day: options.journal ?? null,
        area,
        ...(options.wiki ? { title: options.wiki.title } : {}),
      });
      await reload();
      if (options.wiki) {
        setSelection(folderId ?? "notes");
        return id;
      }
      setRoute(options.journal ? "journal" : "notes");
      if (options.journal) setDay(parseDateKey(options.journal));
      setActiveId(id);
    } catch (error) {
      report(error);
    }
  }

  actions.current = {
    error: report,
    create: () => void createNote(),
    search() {
      if (notesRoute) {
        setSidebar(true);
        setSearchOpen(true);
        searchInput.current?.focus();
      } else
        void changeView(lastNotesRoute.current, () => {
          setSidebar(true);
          setSearchOpen(true);
        });
    },
    follow(href) {
      const attachment = attachmentId(href);
      if (attachment) {
        void local.exportAttachment(attachment).catch(report);
        return;
      }
      const link = resolveInternalNoteLink(href, window.location.origin);
      if (link?.workspace && link.workspace !== workspace) {
        report("broken_link");
        return;
      }
      if (link?.kind === "journal") {
        void visitDay(link.date);
        return;
      }
      if (link?.kind === "note") {
        if (data.notes.some((note) => note.id === link.id && !note.deletedAt)) openNote(link.id);
        else report("broken_link");
        return;
      }
      if (/^https?:\/\//i.test(href)) void local.openExternal(href).catch(report);
    },
  };

  function onSaved(note: Note, sources: Note[] = []) {
    setData((previous) => {
      const currentRevisions = new Map(previous.notes.map(({ id, revision }) => [id, revision]));
      const notes = [note, ...sources.filter(({ id, revision }) => (currentRevisions.get(id) ?? -1) < revision)];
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

  async function visitDay(value: string, ordinal?: number) {
    if (!(await canLeave())) return;
    const next = parseDateKey(value);
    setDay(next);
    setMonth(parseDateKey(next.slice(0, 7) + "-01"));
    setSearchOpen(false);
    setQuery("");
    setRoute("journal");
    const existing = data.notes.find((note) => note.day === next && !note.deletedAt);
    setActiveId(existing?.id ?? "");
    setReferenceToFocus(existing && ordinal !== undefined ? { id: existing.id, ordinal } : undefined);
  }

  async function applySettings(patch: Partial<Settings>) {
    if (!bootstrap || !(await (guard.current?.() ?? true))) return;
    const settings = { ...bootstrap.settings, ...patch };
    try {
      await local.mutate(workspace, { kind: "settings", ...settings });
      setLanguage(settings.language);
      setBootstrap({ ...bootstrap, settings });
    } catch (error) {
      report(error);
    }
  }

  function showWorkspaceForm(existing?: Named) {
    setNameForm({
      title: existing ? "Rename workspace" : "New workspace",
      initial: existing?.name,
      async submit(name) {
        if (!(await (guard.current?.() ?? true))) return;
        const id = existing?.id ?? uuid();
        await local.mutate(workspace, { kind: "workspace", id, name });
        setBootstrap(await local.bootstrap());
        if (!existing) await changeWorkspace(id);
      },
    });
  }

  async function moveNote(note: Note, destination: string) {
    if (note.id === activeNote?.id && !(await canLeave())) return false;
    const area = destination === "archive" || destination === "templates" ? destination : "notes";
    const folderId = destination === area ? null : destination;
    await mutate({ kind: "moveNote", id: note.id, folderId, area });
    if (folderId) setExpandedFolders((previous) => new Set(previous).add(folderId));
    return true;
  }

  async function applyNoteAction(kind: "trash" | "restore" | "delete", note: Note) {
    const isActive = note.id === activeNote?.id;
    if (isActive && !(await canLeave())) return false;
    if (kind === "delete" && !window.confirm(t("Delete this note and its versions?"))) return false;
    const mutations = { trash: "trashNote", restore: "restoreNote", delete: "deleteNote" } as const;
    await mutate({ kind: mutations[kind], id: note.id });
    if (isActive) {
      setActiveId("");
      if (note.day) setDayDraftVersion((version) => version + 1);
    }
    return true;
  }

  function tagSearch(tag: string) {
    const value = "#" + tag.replace(/^#/, "");
    setQuery(value);
    setSearchOpen(true);
    setSidebar(true);
  }

  function closeSearch() {
    setSearchOpen(false);
    setQuery("");
    requestAnimationFrame(() => searchTrigger.current?.focus());
  }

  function openCalendar(value?: string) {
    void changeView("calendar", () => setCalendarJump(value));
  }

  async function createJournalMeeting() {
    try {
      const current = data.calendars[0];
      const calendarId = current?.id ?? uuid();
      if (!current) await mutate({ kind: "calendar", id: calendarId, name: t("Calendar") });
      setJournalMeeting(newAllDayEvent(uuid(), calendarId, day));
    } catch (error) {
      report(error);
    }
  }

  function createBoard() {
    setNameForm({
      title: "New board",
      async submit(name) {
        if (!(await canLeave())) return;
        const id = uuid();
        await mutate({ kind: "board", id, name });
        setInitialBoardId(id);
        setRoute("tasks");
      },
    });
  }

  async function restore() {
    if (!window.confirm(t("Select the Plumb backup folder. Restoring will replace the current library."))) return;
    if (!(await (guard.current?.() ?? true))) return;
    try {
      if (await local.restore()) {
        setActiveId("");
        setEditorGeneration((version) => version + 1);
        await initialize();
        setNotice(t("Backup restored"));
      }
    } catch (error) {
      report(error);
    }
  }

  const tags = [...new Set(data.references.filter((ref) => ref.kind === "tag").map((ref) => ref.value))].sort((a, b) =>
    a.localeCompare(b, language),
  );
  const alive = data.notes.filter((note) => !note.deletedAt);
  const visible =
    selection === "trash" && !searchOpen
      ? data.notes.filter((note) => note.deletedAt)
      : filter
        ? filter.trim().startsWith("#")
          ? alive.filter((note) =>
              data.references.some(
                (ref) =>
                  ref.noteId === note.id &&
                  ref.kind === "tag" &&
                  hashtagMatchesQuery(ref.value, filter.trim().slice(1)),
              ),
            )
          : (matches ?? [])
              .map((id) => alive.find((note) => note.id === id))
              .filter((note): note is Note => Boolean(note))
        : selection === "recent"
          ? alive.filter((note) => note.area === "notes")
          : selectedFolder
            ? alive.filter((note) => note.folderId === selectedFolder.id)
            : alive.filter((note) => note.area === selection && !note.day && !note.folderId);
  const noteLabel = (note: Note) =>
    note.title.trim() || (note.day ? dateFormat(language, note.day, { dateStyle: "medium" }) : t("Untitled"));
  const workspaceName = bootstrap?.workspaces.find((item) => item.id === workspace)?.name;
  const showNotesSidebar = notesRoute && sidebar;
  const meetings = route === "journal" ? eventsOnDay(data.events, day) : [];

  function renderNote(note: Note) {
    const title = noteLabel(note);
    return (
      <div className="nav-row sidebar-note-row" key={note.id}>
        <Control
          icon={note.day ? BookOpen : FileText}
          aria-current={note.id === activeNote?.id}
          onClick={() => openNote(note.id)}
        >
          <span className="truncate">{title}</span>
        </Control>
        {!note.day && !note.deletedAt && (
          <NoteListActions
            note={note}
            title={title}
            folders={data.folders}
            t={t}
            onMove={(destination) => moveNote(note, destination)}
            onDelete={() => applyNoteAction("trash", note)}
          />
        )}
      </div>
    );
  }

  function renderFolders(parent: string | null, level = 0) {
    return data.folders
      .filter((folder) => folder.parentId === parent)
      .map((folder) => {
        const expandable = folder.filter === null;
        const expanded = expandable && expandedFolders.has(folder.id);
        function toggle() {
          setExpandedFolders((previous) => {
            const next = new Set(previous);
            if (next.has(folder.id)) next.delete(folder.id);
            else next.add(folder.id);
            return next;
          });
        }
        return (
          <div className="sidebar-folder" key={folder.id}>
            <div className="nav-row" style={{ paddingInlineStart: Math.min(48, level * 12) }}>
              {expandable && (
                <Control
                  className="folder-toggle"
                  icon={expanded ? ChevronDown : ChevronRight}
                  compact
                  label={folder.name}
                  aria-expanded={expanded}
                  onClick={toggle}
                />
              )}
              <Control
                icon={expandable ? FolderIcon : ListFilter}
                aria-current={route === "notes" && selection === folder.id}
                onClick={() => {
                  if (expandable && !expanded) toggle();
                  selectBucket(folder.id);
                }}
              >
                <span className="truncate">{folder.name}</span>
              </Control>
              <Control
                className="tree-actions"
                compact
                icon={MoreHorizontal}
                label={t("Edit folder")}
                onClick={() => setFolderForm(folder)}
              />
            </div>
            {expanded && (
              <>
                {renderFolders(folder.id, level + 1)}
                <div style={{ paddingInlineStart: Math.min(48, (level + 1) * 12) }}>
                  {alive.filter((note) => note.folderId === folder.id && note.area === "notes").map(renderNote)}
                </div>
              </>
            )}
          </div>
        );
      });
  }

  if (!bootstrap || !workspace)
    return (
      <div className="empty">
        <img alt="" className="brand-mark" src="/plumb.png" />
        <h1>{failure ? t("Could not open Plumb") : t("Loading Plumb…")}</h1>
        {Boolean(failure) && (
          <>
            <p role="alert">{localizedError(failure, t)}</p>
            <Control label={t("Retry")} onClick={() => void initialize()} />
          </>
        )}
      </div>
    );

  const workspacePicker = (
    <details className="menu workspace-picker">
      <summary className="control icon" aria-label={t("Workspace") + " · " + workspaceName} title={t("Workspaces")}>
        <Layers2 size={16} aria-hidden />
      </summary>
      <div
        className="menu-content"
        onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
      >
        {bootstrap.workspaces.map((item) => (
          <Control
            key={item.id}
            label={item.name}
            aria-current={item.id === workspace}
            onClick={() => {
              if (item.id !== workspace) void changeWorkspace(item.id).catch(report);
            }}
          />
        ))}
        <div className="workspace-menu-line" />
        <Control icon={Plus} label={t("New workspace")} onClick={() => showWorkspaceForm()} />
        <Control
          label={t("Rename workspace")}
          onClick={() => showWorkspaceForm(bootstrap.workspaces.find((item) => item.id === workspace))}
        />
      </div>
    </details>
  );

  return (
    <div className={"shell" + (showNotesSidebar ? "" : " no-sidebar")}>
      <nav className="rail" aria-label={t("Main navigation")}>
        <div className="rail-group">
          <Control
            icon={FileText}
            compact
            label={t("Notes")}
            aria-current={notesRoute}
            onClick={() => {
              if (notesRoute) setSidebar((value) => !value);
              else void changeView(lastNotesRoute.current, () => setSidebar(true));
            }}
          />
          <Control
            icon={CalendarDays}
            compact
            label={t("Meetings")}
            aria-current={route === "calendar"}
            onClick={() => {
              if (route === "calendar") setSidebar((value) => !value);
              else openCalendar();
            }}
          />
          <Control
            icon={ListTodo}
            compact
            label={t("Tasks")}
            aria-current={route === "tasks"}
            onClick={() => void changeView("tasks", () => setInitialBoardId(undefined))}
          />
        </div>
        <Control
          icon={SettingsIcon}
          compact
          label={t("Settings")}
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          onClick={() => setSettingsOpen(true)}
        />
      </nav>
      {showNotesSidebar && (
        <aside className="sidebar notes-context" aria-label={t("Notes")}>
          <header className="sidebar-head">
            {searchOpen ? (
              <div className="sidebar-search">
                <input
                  ref={searchInput}
                  type="search"
                  className="field"
                  placeholder={t("Search notes")}
                  aria-label={t("Search notes")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      closeSearch();
                    }
                  }}
                />
                <Control icon={X} compact label={t("Close search")} onClick={closeSearch} />
              </div>
            ) : (
              <>
                <h2>{t("Notes")}</h2>
                <div className="sidebar-head-actions">
                  {workspacePicker}
                  <button
                    type="button"
                    className="control icon"
                    ref={searchTrigger}
                    aria-label={t("Open search")}
                    title={t("Open search")}
                    onClick={() => setSearchOpen(true)}
                  >
                    <Search size={16} aria-hidden />
                  </button>
                  <Control icon={PanelLeft} compact label={t("Toggle sidebar")} onClick={() => setSidebar(false)} />
                </div>
              </>
            )}
          </header>
          <div className="sidebar-scroll">
            {searchOpen && query.trim() ? (
              <div className="sidebar-search-results">
                {visible.map(renderNote)}
                {!visible.length && <p className="aside-empty muted">{t("No matches")}</p>}
              </div>
            ) : (
              <>
                <SidebarSection title={t("Journal")}>
                  <JournalCalendar
                    month={month}
                    selected={route === "journal" ? day : undefined}
                    today={today}
                    notes={data.notes}
                    language={language}
                    onMonthChange={setMonth}
                    onDay={(value) => void visitDay(value)}
                    onToday={() => void visitDay(today)}
                  />
                  {route === "journal" && (
                    <JournalTasks day={day} tasks={data.tasks} language={language} mutate={mutate} report={report} />
                  )}
                </SidebarSection>
                <SidebarSection title={t("Smart folders")}>
                  {quickFolders.map(([id, label, icon]) => (
                    <div className="nav-row sidebar-smart-row" key={id}>
                      <Control
                        icon={icon}
                        label={t(label)}
                        aria-current={route === "notes" && selection === id}
                        onClick={() => selectBucket(id)}
                      />
                    </div>
                  ))}
                </SidebarSection>
                <SidebarSection title={t("Notes")}>
                  <div className="sidebar-create-actions">
                    <Control icon={Plus} tone="primary" label={t("New note")} onClick={() => void createNote()} />
                    <Control
                      icon={FolderPlus}
                      compact
                      label={t("New folder")}
                      onClick={() =>
                        setFolderForm({
                          id: uuid(),
                          name: "",
                          filter: null,
                          parentId: selectedFolder?.filter === null ? selectedFolder.id : null,
                        })
                      }
                    />
                    <Control icon={Columns3} compact label={t("New board")} onClick={createBoard} />
                  </div>
                  {renderFolders(null)}
                  {alive.filter((note) => !note.day && !note.folderId && note.area === "notes").map(renderNote)}
                </SidebarSection>
                {tags.length > 0 && (
                  <SidebarSection title={t("Tags")}>
                    {tags.map((tag) => (
                      <div className="nav-row" key={tag}>
                        <Control icon={Hash} onClick={() => tagSearch(tag)}>
                          <span className="truncate">{tag}</span>
                        </Control>
                      </div>
                    ))}
                  </SidebarSection>
                )}
              </>
            )}
          </div>
        </aside>
      )}
      <main className="main" data-editor-scroll-container>
        {activeNote && (
          <Suspense
            fallback={
              <div className="empty" role="status">
                {t("Loading Plumb…")}
              </div>
            }
          >
            <NoteView
              key={
                (route === "journal" ? workspace + ":" + dayDraft.id : activeNote.id) +
                ":" +
                editorGeneration +
                ":" +
                language
              }
              note={activeNote}
              draft={!active && route === "journal"}
              ensureNote={!active && route === "journal" ? ensureDayNote : undefined}
              language={language}
              workspace={workspace}
              notes={data.notes}
              folders={data.folders}
              references={data.references}
              referenceToFocus={referenceToFocus?.id === activeNote.id ? referenceToFocus : undefined}
              guard={guard}
              dropFiles={dropFiles}
              onOpen={openNote}
              onOpenDay={(date) => void visitDay(date)}
              onCreateWikiNote={(title, folderId) => createNote({ wiki: { title, folderId } })}
              onTag={tagSearch}
              onAction={(kind) => (active ? applyNoteAction(kind, active) : Promise.resolve(false))}
              onBack={
                route === "notes"
                  ? () => selectBucket(activeNote.folderId ?? (activeNote.deletedAt ? "trash" : activeNote.area))
                  : undefined
              }
              journalOverview={
                route === "journal" && (
                  <JournalMeetings
                    date={day}
                    events={meetings}
                    language={language}
                    open={journalMeetingsOpen}
                    onOpenChange={setJournalMeetingsOpen}
                    onOpenCalendar={() => openCalendar(day)}
                    onCreate={() => void createJournalMeeting()}
                    onOpenNote={openNote}
                    onEdit={setJournalMeeting}
                  />
                )
              }
              onError={report}
              onSaved={onSaved}
            />
          </Suspense>
        )}
        {!activeNote && route === "notes" && (
          <section className="notes-collection">
            <header>
              <h1>{selectedFolder?.name ?? t(quickFolders.find(([id]) => id === selection)?.[1] ?? "Notes")}</h1>
              {selection !== "trash" && (
                <Control icon={Plus} tone="primary" label={t("New note")} onClick={() => void createNote()} />
              )}
            </header>
            {visible.length ? (
              visible.map(renderNote)
            ) : (
              <p className="muted">{t(filter ? "No matches" : "No notes here")}</p>
            )}
          </section>
        )}
        {route === "tasks" && (
          <TaskBoard
            key={workspace + ":" + (initialBoardId ?? "")}
            data={data}
            spaceName={workspaceName}
            initialBoardId={initialBoardId}
            language={language}
            mutate={mutate}
            nameForm={setNameForm}
            report={report}
            openNote={openNote}
            updateChecklist={(note, markdown) =>
              mutate({
                kind: "saveNote",
                id: note.id,
                title: note.title,
                revision: note.revision,
                markdown,
                wikiBindings: note.wikiBindings,
                ...noteProjections(markdown),
              })
            }
          />
        )}
        {route === "calendar" && (
          <Calendar
            key={workspace + ":" + (calendarJump ?? "")}
            data={data}
            language={language}
            mutate={mutate}
            nameForm={setNameForm}
            report={report}
            notify={setNotice}
            openNote={openNote}
            sidebar={sidebar}
            toggleSidebar={() => setSidebar((value) => !value)}
            openJournalDay={(value) => void visitDay(value)}
            workspacePicker={workspacePicker}
            initialDay={calendarJump}
          />
        )}
      </main>
      {settingsOpen && (
        <SettingsDialog
          settings={bootstrap.settings}
          t={t}
          onChange={(patch) => void applySettings(patch)}
          onClose={() => setSettingsOpen(false)}
          onRestore={() => void restore()}
          onBackup={() =>
            void local
              .backup()
              .then((path) => {
                if (path) setNotice(t("Backup created") + " · " + path);
              })
              .catch(report)
          }
        />
      )}
      {nameForm && (
        <Modal title={t(nameForm.title)} t={t} close={() => setNameForm(undefined)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get("name")).trim();
              if (value)
                void nameForm
                  .submit(value)
                  .then(() => setNameForm(undefined))
                  .catch(report);
            }}
          >
            <label>
              {t("Name")}
              <input autoFocus required className="field" name="name" defaultValue={nameForm.initial} />
            </label>
            <footer>
              <Control label={t("Cancel")} onClick={() => setNameForm(undefined)} />
              <Control tone="primary" type="submit" label={t("Save")} />
            </footer>
          </form>
        </Modal>
      )}
      {folderForm && (
        <Modal title={t(folderForm.name ? "Edit folder" : "New folder")} t={t} close={() => setFolderForm(undefined)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!folderForm.name.trim() || (folderForm.filter !== null && !folderForm.filter.trim())) return;
              void mutate({ kind: "folder", ...folderForm })
                .then(() => setFolderForm(undefined))
                .catch(report);
            }}
          >
            <label>
              {t("Name")}
              <input
                autoFocus
                required
                className="field"
                value={folderForm.name}
                onChange={(event) => setFolderForm({ ...folderForm, name: event.target.value })}
              />
            </label>
            {folderForm.filter !== null && (
              <label>
                {t("Search filter")}
                <input
                  className="field"
                  required
                  placeholder={t("Filter by text or #tag")}
                  value={folderForm.filter}
                  onChange={(event) => setFolderForm({ ...folderForm, filter: event.target.value })}
                />
              </label>
            )}
            <label>
              {t("Parent folder")}
              <select
                className="field"
                value={folderForm.parentId ?? ""}
                onChange={(event) => setFolderForm({ ...folderForm, parentId: event.target.value || null })}
              >
                <option value="">{t("Root folder")}</option>
                {data.folders
                  .filter((folder) => folder.id !== folderForm.id && folder.filter === null)
                  .map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
              </select>
            </label>
            <footer>
              {data.folders.some((folder) => folder.id === folderForm.id) && (
                <Control
                  tone="danger"
                  label={t("Delete folder")}
                  onClick={() =>
                    void mutate({ kind: "deleteFolder", id: folderForm.id })
                      .then(() => {
                        setFolderForm(undefined);
                        if (selection === folderForm.id) setSelection("notes");
                      })
                      .catch(report)
                  }
                />
              )}
              <Control tone="primary" type="submit" label={t("Save")} />
            </footer>
          </form>
        </Modal>
      )}
      {route === "journal" && journalMeeting && (
        <CalendarInput
          key={journalMeeting.id}
          event={journalMeeting}
          existing={data.events.some((event) => event.id === journalMeeting.id)}
          language={language}
          data={data}
          close={() => setJournalMeeting(undefined)}
          mutate={mutate}
          report={report}
          openNote={(id) => {
            setJournalMeeting(undefined);
            openNote(id);
          }}
        />
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
          <Control compact icon={X} label={t("Close")} onClick={() => setNotice("")} />
        </div>
      )}
      <Toaster
        theme={bootstrap.settings.theme}
        position="bottom-right"
        containerAriaLabel={t("Notifications")}
        toastOptions={{ closeButtonAriaLabel: t("Close") }}
      />
    </div>
  );
}
