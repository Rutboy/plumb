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
import { eventsOnDay } from "./calendar-data";
import { Control, dateFormat, Modal } from "./components";
import { localizedError, setLanguage, tFor, type Message } from "./i18n";
import { JournalCalendar, SidebarSection } from "./journal-navigation";
import { localDateToDateKey, parseDateKey } from "./lib/date";
import { hashtagMatchesQuery } from "./lib/hashtags";
import { resolveInternalNoteLink } from "./lib/internal-note-links";
import { attachmentId, attachmentMarkdown, local, systemLanguage, uuid } from "./platform";
import { SettingsDialog } from "./settings-dialog";
import { JournalTasks, TaskBoard } from "./task-board";
import type { Area, Attachment, Bootstrap, Folder, Mutation, Named, Note, Settings, Snapshot } from "./model";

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
  const [calendarJump, setCalendarJump] = useState<{ day: string; create: boolean }>();
  const [notice, setNotice] = useState("");
  const [nameForm, setNameForm] = useState<NameForm>();
  const [folderForm, setFolderForm] = useState<Folder>();
  const [moveForm, setMoveForm] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const lastNotesRoute = useRef<"journal" | "notes">("journal");
  const guard = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const addFiles = useRef<((load: () => Promise<Attachment[]>) => void) | undefined>(undefined);
  const incomingDrop = useRef(false);
  const dataEpoch = useRef(0);
  const actions = useRef<
    | {
        drop(ticket: string): void;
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
        if (incomingDrop.current) {
          actions.current?.error("busy_media");
          return;
        }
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
      .onDrop((ticket) => actions.current?.drop(ticket))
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
    if (incomingDrop.current) {
      report("busy_media");
      return false;
    }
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

  function openNote(id: string) {
    const note = data.notes.find((item) => item.id === id);
    if (note?.day && !note.deletedAt) {
      void visitDay(note.day);
      return;
    }
    void changeView("notes", () => {
      setActiveId(id);
      if (searchOpen) {
        setSearchOpen(false);
        setQuery("");
      }
    });
  }

  async function createNote(options: { journal?: string; files?: Attachment[]; template?: Note } = {}) {
    if (!workspace || !(await canLeave())) return;
    const useSelection = route === "notes" && !options.journal && !options.template;
    const area: Area =
      useSelection && selection === "archive"
        ? "archive"
        : useSelection && selection === "templates"
          ? "templates"
          : "notes";
    const folderId = useSelection && area === "notes" && selectedFolder?.filter === null ? selectedFolder.id : null;
    try {
      const id = await local.mutate<string>(workspace, {
        kind: "createNote",
        id: uuid(),
        folderId,
        day: options.journal ?? null,
        area,
      });
      if (options.files || options.template) {
        const markdown = options.template?.markdown ?? options.files!.map(attachmentMarkdown).join("\n\n");
        await local.mutate(workspace, {
          kind: "saveNote",
          id,
          revision: 0,
          markdown,
          title: options.template?.title ?? "",
          ...noteProjections(markdown),
        });
      }
      await reload();
      setRoute(options.journal ? "journal" : "notes");
      if (options.journal) setDay(parseDateKey(options.journal));
      if (options.template) setSelection("notes");
      setActiveId(id);
    } catch (error) {
      report(error);
    }
  }

  actions.current = {
    drop(ticket) {
      if (addFiles.current && !active?.deletedAt) addFiles.current(() => local.importDrop(ticket));
      else if (!incomingDrop.current) {
        incomingDrop.current = true;
        void local.importDrop(ticket).then(
          (files) => {
            incomingDrop.current = false;
            if (files.length) return createNote({ files });
          },
          (error) => {
            incomingDrop.current = false;
            report(error);
          },
        );
      } else report("busy_media");
    },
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

  function onSaved(note: Note) {
    setData((previous) => {
      const projections = noteProjections(note.markdown);
      return {
        ...previous,
        notes: [note, ...previous.notes.filter((item) => item.id !== note.id)],
        references: [
          ...previous.references.filter((item) => item.noteId !== note.id),
          ...projections.tags.map((value) => ({ noteId: note.id, kind: "tag" as const, value })),
          ...projections.links.map((value) => ({ noteId: note.id, kind: "wiki" as const, value })),
        ],
      };
    });
  }

  async function visitDay(value: string) {
    if (!(await canLeave())) return;
    const next = parseDateKey(value);
    setDay(next);
    setMonth(parseDateKey(next.slice(0, 7) + "-01"));
    setSearchOpen(false);
    setQuery("");
    setRoute("journal");
    const existing = data.notes.find((note) => note.day === next && !note.deletedAt);
    setActiveId(existing?.id ?? "");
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

  async function noteAction(kind: "trash" | "restore" | "delete" | "copy" | "move") {
    if (!active || !(await (guard.current?.() ?? true))) return;
    if (kind === "move") {
      setMoveForm(true);
      return;
    }
    if (kind === "copy") {
      await createNote({ template: active });
      return;
    }
    if (kind === "delete" && !window.confirm(t("Delete this note and its versions?"))) return;
    try {
      await mutate({
        kind: { trash: "trashNote", restore: "restoreNote", delete: "deleteNote" }[kind] as
          | "trashNote"
          | "restoreNote"
          | "deleteNote",
        id: active.id,
      });
      setActiveId("");
      if (active.day) setDayDraftVersion((version) => version + 1);
    } catch (error) {
      report(error);
    }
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

  function openCalendar(value?: string, create = false) {
    void changeView("calendar", () => setCalendarJump(value ? { day: value, create } : undefined));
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
  const time = new Intl.DateTimeFormat(language, { timeStyle: "short" });

  function renderNote(note: Note) {
    return (
      <div className="nav-row sidebar-note-row" key={note.id}>
        <Control
          icon={note.day ? BookOpen : FileText}
          aria-current={note.id === activeNote?.id}
          onClick={() => openNote(note.id)}
        >
          <span className="truncate">{noteLabel(note)}</span>
        </Control>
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
                <SidebarSection
                  title={t("Smart folders")}
                  actions={
                    <Control
                      icon={ListFilter}
                      compact
                      label={t("New smart folder")}
                      onClick={() => setFolderForm({ id: uuid(), name: "", filter: "", parentId: null })}
                    />
                  }
                >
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
      <main className="main">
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
              guard={guard}
              addFiles={addFiles}
              onOpen={openNote}
              onTag={tagSearch}
              onAction={(kind) => void noteAction(kind)}
              onBack={
                route === "notes"
                  ? () => selectBucket(activeNote.folderId ?? (activeNote.deletedAt ? "trash" : activeNote.area))
                  : undefined
              }
              journalOverview={
                route === "journal" && (
                  <details open className="journal-meetings">
                    <summary>
                      {t("Meetings")} · {new Intl.NumberFormat(language).format(meetings.length)}{" "}
                      <ChevronDown size={16} aria-hidden />
                    </summary>
                    {meetings.length ? (
                      <ul>
                        {meetings.map((event) => (
                          <li key={event.id}>
                            <span className="muted">
                              {event.allDay
                                ? t("All day")
                                : `${time.format(new Date(event.start))}–${time.format(new Date(event.end))}`}
                            </span>
                            <button
                              type="button"
                              onClick={() => (event.noteId ? openNote(event.noteId) : openCalendar(day))}
                            >
                              {event.title}
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>{t("No meetings today")}</p>
                    )}
                    <div className="journal-meetings-actions">
                      <Control label={t("Open calendar")} onClick={() => openCalendar(day)} />
                      <Control icon={Plus} label={t("Create meeting")} onClick={() => openCalendar(day, true)} />
                    </div>
                  </details>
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
                ...noteProjections(markdown),
              })
            }
          />
        )}
        {route === "calendar" && (
          <Calendar
            key={workspace + ":" + (calendarJump?.day ?? "") + ":" + Boolean(calendarJump?.create)}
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
            initialDay={calendarJump?.day}
            startEvent={calendarJump?.create}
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
        <Modal
          title={t(folderForm.name ? "Edit folder" : folderForm.filter === null ? "New folder" : "New smart folder")}
          t={t}
          close={() => setFolderForm(undefined)}
        >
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
      {moveForm && active && (
        <Modal title={t("Move note")} t={t} close={() => setMoveForm(false)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get("destination"));
              const area = value === "archive" || value === "templates" ? value : "notes";
              const folderId = data.folders.some((folder) => folder.id === value) ? value : null;
              void mutate({ kind: "moveNote", id: active.id, folderId, area })
                .then(() => {
                  setMoveForm(false);
                  setSelection(folderId ?? area);
                })
                .catch(report);
            }}
          >
            <label>
              {t("Folders")}
              <select name="destination" className="field" defaultValue={active.folderId ?? active.area}>
                <option value="notes">{t("Root folder")}</option>
                <option value="archive">{t("Archive")}</option>
                <option value="templates">{t("Templates")}</option>
                {data.folders
                  .filter((folder) => folder.filter === null)
                  .map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
              </select>
            </label>
            <footer>
              <Control tone="primary" type="submit" label={t("Move note")} />
            </footer>
          </form>
        </Modal>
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
