import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Archive, BookOpen, CalendarDays, ChevronLeft, ChevronRight, ClipboardList, FileText, Folder as FolderIcon,
  FolderPlus, Hash, History, ListFilter, MoreHorizontal, PanelLeft, Plus, Search, Settings as SettingsIcon, Trash2, X,
} from "lucide-react";
import { Toaster } from "sonner";
import { noteProjections } from "./autosave";
import { Calendar } from "./calendar";
import { Control, dateFormat, Modal } from "./components";
import { localizedError, setLanguage, tFor, type Message } from "./i18n";
import { addCalendarDaysToDateKey, localDateToDateKey, parseDateKey } from "./lib/date";
import { hashtagMatchesQuery } from "./lib/hashtags";
import { resolveInternalNoteLink } from "./lib/internal-note-links";
import { attachmentId, attachmentMarkdown, local, systemLanguage, uuid } from "./platform";
import { JournalTasks, TaskBoard } from "./task-board";
import type { Area, Attachment, Bootstrap, Folder, Mutation, Named, Note, Settings, Snapshot } from "./model";

type Route = "journal" | "notes" | "tasks" | "calendar" | "settings";
type Selection = "recent" | "notes" | "archive" | "templates" | "trash" | "search" | string;
export type NameForm = { title: Message; initial?: string; submit(name: string): Promise<void> };
const empty: Snapshot = { notes: [], folders: [], references: [], boards: [], tasks: [], calendars: [], events: [] };
const NoteView = lazy(() => import("./note-view").then(module => ({ default: module.NoteView })));
const routes = [
  ["journal", "Journal", BookOpen], ["notes", "Notes", FileText], ["tasks", "Tasks", ClipboardList],
  ["calendar", "Calendar", CalendarDays], ["settings", "Settings", SettingsIcon],
] as const;
const quickFolders = [
  ["notes", "Notes", FileText], ["recent", "Recent", History], ["archive", "Archive", Archive],
  ["templates", "Templates", ClipboardList], ["trash", "Trash", Trash2],
] as const;

export function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap>();
  const [failure, setFailure] = useState<unknown>();
  const [data, setData] = useState(empty);
  const [workspace, setWorkspace] = useState("");
  const [route, setRoute] = useState<Route>("notes");
  const [selection, setSelection] = useState<Selection>("notes");
  const [activeId, setActiveId] = useState("");
  const [editorGeneration, setEditorGeneration] = useState(0);
  const [day, setDay] = useState(localDateToDateKey(new Date()));
  const [sidebar, setSidebar] = useState(true);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<string[] | null>(null);
  const [notice, setNotice] = useState("");
  const [nameForm, setNameForm] = useState<NameForm>();
  const [folderForm, setFolderForm] = useState<Folder>();
  const [moveForm, setMoveForm] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const guard = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const addFiles = useRef<((load: () => Promise<Attachment[]>) => void) | undefined>(undefined);
  const incomingDrop = useRef(false);
  const dataEpoch = useRef(0);
  const actions = useRef<{
    drop(ticket: string): void; error(error: unknown): void; create(): void; follow(href: string): void;
  } | undefined>(undefined);
  const language = bootstrap?.settings.language ?? systemLanguage();
  const t = tFor(language);
  const active = data.notes.find(note => note.id === activeId);
  const selectedFolder = data.folders.find(folder => folder.id === selection);
  const activeNote = route === "journal" || route === "notes" ? active : undefined;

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
    } catch (error) { setFailure(error); }
  }

  useEffect(() => { void initialize(); }, []);
  useEffect(() => {
    const preference = bootstrap?.settings.theme ?? "system";
    const query = matchMedia("(prefers-color-scheme: dark)");
    function sync() { document.documentElement.classList.toggle("dark", preference === "dark" || preference === "system" && query.matches); }
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, [bootstrap?.settings.theme]);

  const filter = selection === "search" ? query : selectedFolder?.filter ?? "";
  useEffect(() => {
    let active = true;
    setMatches(null);
    if (!filter.trim() || filter.trim().startsWith("#") || !workspace) return;
    const timeout = setTimeout(() => {
      void local.search(workspace, filter.trim()).then(ids => { if (active) setMatches(ids); }, report);
    }, 140);
    return () => { active = false; clearTimeout(timeout); };
  }, [workspace, filter, active?.revision]);

  useEffect(() => {
    let disposed = false;
    const unbind: Array<() => void> = [];
    function keep(unlisten: () => void) { if (disposed) unlisten(); else unbind.push(unlisten); }
    void local.onClose(() => {
      if (incomingDrop.current) { actions.current?.error("busy_media"); return; }
      void Promise.resolve(guard.current?.() ?? true).then(ok => { if (ok) return local.close(false); }).catch(error => actions.current?.error(error));
    }).then(unlisten => { keep(unlisten); if (!disposed) return local.close(true); }).catch(() => undefined);
    void local.onDrop(ticket => actions.current?.drop(ticket)).then(keep).catch(() => undefined);
    function keyboard(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector("dialog[open]")) return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        actions.current?.create();
      } else if (["f", "k"].includes(event.key.toLowerCase())) {
        event.preventDefault();
        setSidebar(true);
        requestAnimationFrame(() => searchInput.current?.focus());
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
      unbind.forEach(stop => stop());
      document.removeEventListener("keydown", keyboard);
      document.removeEventListener("click", link);
      document.removeEventListener("auxclick", link);
    };
  }, []);

  async function canLeave() {
    if (incomingDrop.current) { report("busy_media"); return false; }
    return guard.current?.() ?? true;
  }

  async function changeView(next: Route, callback?: () => void) {
    if (!await canLeave()) return;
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
    if (!await canLeave()) return;
    setActiveId("");
    setSelection("notes");
    setQuery("");
    setRoute("notes");
    setWorkspace(id);
    await reload(id);
  }

  function selectBucket(bucket: Selection) {
    void changeView("notes", () => { setSelection(bucket); setActiveId(""); });
  }

  function openNote(id: string, journal = false) {
    void changeView(journal ? "journal" : "notes", () => setActiveId(id));
  }

  async function createNote(options: { journal?: string; files?: Attachment[]; template?: Note } = {}) {
    if (!workspace || !await canLeave()) return;
    const area: Area = !options.journal && !options.template && selection === "archive" ? "archive"
      : !options.journal && !options.template && selection === "templates" ? "templates" : "notes";
    const folderId = !options.journal && area === "notes" && selectedFolder?.filter === null ? selectedFolder.id : null;
    try {
      const id = await local.mutate<string>(workspace, { kind: "createNote", id: uuid(), folderId, day: options.journal ?? null, area });
      if (options.files || options.template) {
        const markdown = options.template?.markdown ?? options.files!.map(attachmentMarkdown).join("\n\n");
        await local.mutate(workspace, {
          kind: "saveNote", id, revision: 0, markdown, title: options.template?.title ?? "", ...noteProjections(markdown),
        });
      }
      await reload();
      setRoute(options.journal ? "journal" : "notes");
      if (options.template) setSelection("notes");
      setActiveId(id);
    } catch (error) { report(error); }
  }

  actions.current = {
    drop(ticket) {
      if (addFiles.current && !active?.deletedAt) addFiles.current(() => local.importDrop(ticket));
      else if (!incomingDrop.current) {
        incomingDrop.current = true;
        void local.importDrop(ticket).then(files => {
          incomingDrop.current = false;
          if (files.length) return createNote({ files });
        }, error => { incomingDrop.current = false; report(error); });
      } else report("busy_media");
    },
    error: report,
    create: () => void createNote(),
    follow(href) {
      const attachment = attachmentId(href);
      if (attachment) { void local.exportAttachment(attachment).catch(report); return; }
      const link = resolveInternalNoteLink(href, window.location.origin);
      if (link?.kind === "journal") { void visitDay(link.date); return; }
      if (link?.kind === "note") {
        if (data.notes.some(note => note.id === link.id && !note.deletedAt)) openNote(link.id);
        else report("broken_link");
        return;
      }
      if (/^https?:\/\//i.test(href)) void local.openExternal(href).catch(report);
    },
  };

  function onSaved(note: Note) {
    setData(previous => {
      const projections = noteProjections(note.markdown);
      return {
        ...previous,
        notes: previous.notes.map(item => item.id === note.id ? note : item),
        references: [
          ...previous.references.filter(item => item.noteId !== note.id),
          ...projections.tags.map(value => ({ noteId: note.id, kind: "tag" as const, value })),
          ...projections.links.map(value => ({ noteId: note.id, kind: "wiki" as const, value })),
        ],
      };
    });
  }

  async function visitDay(value: string) {
    if (!await canLeave()) return;
    const next = parseDateKey(value);
    setDay(next);
    setRoute("journal");
    const existing = data.notes.find(note => note.day === next && !note.deletedAt);
    setActiveId(existing?.id ?? "");
  }

  async function applySettings(patch: Partial<Settings>) {
    if (!bootstrap || !await (guard.current?.() ?? true)) return;
    const settings = { ...bootstrap.settings, ...patch };
    try {
      await local.mutate(workspace, { kind: "settings", ...settings });
      setLanguage(settings.language);
      setBootstrap({ ...bootstrap, settings });
    } catch (error) { report(error); }
  }

  function showWorkspaceForm(existing?: Named) {
    setNameForm({
      title: existing ? "Rename workspace" : "New workspace",
      initial: existing?.name,
      async submit(name) {
        if (!await (guard.current?.() ?? true)) return;
        const id = existing?.id ?? uuid();
        await local.mutate(workspace, { kind: "workspace", id, name });
        setBootstrap(await local.bootstrap());
        if (!existing) await changeWorkspace(id);
      },
    });
  }

  async function noteAction(kind: "trash" | "restore" | "delete" | "copy" | "move") {
    if (!active || !await (guard.current?.() ?? true)) return;
    if (kind === "move") { setMoveForm(true); return; }
    if (kind === "copy") { await createNote({ template: active }); return; }
    if (kind === "delete" && !window.confirm(t("Delete this note and its versions?"))) return;
    try {
      await mutate({ kind: { trash: "trashNote", restore: "restoreNote", delete: "deleteNote" }[kind] as "trashNote" | "restoreNote" | "deleteNote", id: active.id });
      setActiveId("");
    } catch (error) { report(error); }
  }

  function tagSearch(tag: string) {
    const value = "#" + tag.replace(/^#/, "");
    void changeView("notes", () => { setQuery(value); setSelection("search"); setActiveId(""); setSidebar(true); });
  }

  async function restore() {
    if (!window.confirm(t("Select the Plumb backup folder. Restoring will replace the current library."))) return;
    if (!await (guard.current?.() ?? true)) return;
    try {
      if (await local.restore()) {
        setActiveId("");
        setEditorGeneration(version => version + 1);
        await initialize();
        setNotice(t("Backup restored"));
      }
    } catch (error) { report(error); }
  }

  const tags = [...new Set(data.references.filter(ref => ref.kind === "tag").map(ref => ref.value))].sort((a, b) => a.localeCompare(b, language));
  const alive = data.notes.filter(note => !note.deletedAt);
  let visible = selection === "trash" ? data.notes.filter(note => note.deletedAt) : filter
    ? filter.trim().startsWith("#")
      ? alive.filter(note => data.references.some(ref => ref.noteId === note.id && ref.kind === "tag" && hashtagMatchesQuery(ref.value, filter.trim().slice(1))))
      : (matches ?? []).map(id => alive.find(note => note.id === id)).filter((note): note is Note => Boolean(note))
    : selection === "recent" ? alive.filter(note => note.area === "notes")
      : selectedFolder ? alive.filter(note => note.folderId === selectedFolder.id)
        : alive.filter(note => note.area === selection && !note.day && !note.folderId);
  if (route === "journal") visible = alive.filter(note => note.day).sort((a, b) => b.day!.localeCompare(a.day!));
  const noteLabel = (note: Note) => note.title.trim() || (note.day ? dateFormat(language, note.day, { dateStyle: "medium" }) : t("Untitled"));

  function renderFolders(parent: string | null, level = 0) {
    return data.folders.filter(folder => folder.parentId === parent).map(folder => <div key={folder.id}>
      <div className="nav-row" style={{ paddingInlineStart: Math.min(42, level * 10) }}>
        <Control icon={folder.filter === null ? FolderIcon : ListFilter} aria-current={selection === folder.id} onClick={() => selectBucket(folder.id)}><span className="truncate">{folder.name}</span></Control>
        <Control className="tree-actions" compact icon={MoreHorizontal} label={t("Edit folder")} onClick={() => setFolderForm(folder)} />
      </div>
      {renderFolders(folder.id, level + 1)}
    </div>);
  }

  if (!bootstrap || !workspace) return <div className="empty">
    <img alt="" className="brand-mark" src="/plumb.png" />
    <h1>{failure ? t("Could not open Plumb") : t("Loading Plumb…")}</h1>
    {Boolean(failure) && <><p role="alert">{localizedError(failure, t)}</p><Control label={t("Retry")} onClick={() => void initialize()} /></>}
  </div>;

  return <div className={"shell" + (sidebar ? "" : " no-sidebar")}>
    <nav className="rail" aria-label="Plumb">
      <img alt="Plumb" className="brand-mark" src="/plumb.png" />
      {routes.map(([id, label, icon]) => <Control key={id} className={id === "settings" ? "rail-settings" : ""} icon={icon} compact label={t(label)} aria-current={route === id}
        onClick={() => id === "journal" ? void visitDay(day) : void changeView(id, () => {
          if (id === "notes" && active?.day) setActiveId("");
        })} />)}
      <Control compact icon={PanelLeft} label={t("Toggle sidebar")} aria-pressed={sidebar} onClick={() => setSidebar(value => !value)} />
    </nav>
    {sidebar && <aside className="sidebar">
      <div className="sidebar-head">
        <select aria-label={t("Workspace")} value={workspace} onChange={event => void changeWorkspace(event.target.value).catch(report)}>
          {bootstrap.workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <details className="menu">
          <summary className="control icon" aria-label={t("Workspaces")} title={t("Workspaces")}><MoreHorizontal size={17} /></summary>
          <div className="menu-content" onClick={event => event.currentTarget.closest("details")?.removeAttribute("open")}>
            <Control label={t("New workspace")} onClick={() => showWorkspaceForm()} />
            <Control label={t("Rename workspace")} onClick={() => showWorkspaceForm(bootstrap.workspaces.find(item => item.id === workspace))} />
          </div>
        </details>
      </div>
      <div className="sidebar-actions">
        <input ref={searchInput} className="field" placeholder={t("Search notes")} aria-label={t("Search notes")} value={query} onChange={event => {
          const value = event.target.value;
          setQuery(value);
          selectBucket(value ? "search" : "notes");
        }} />
        <Control compact icon={Plus} tone="primary" label={t("New note")} onClick={() => void createNote()} />
      </div>
      <div className="sidebar-scroll">
        {route === "journal" && <div className="toolbar">
          <Control icon={ChevronLeft} compact label={t("Previous day")} onClick={() => void visitDay(addCalendarDaysToDateKey(day, -1))} />
          <input type="date" className="field" aria-label={t("Choose date")} value={day} onChange={event => { if (event.target.value) void visitDay(event.target.value); }} />
          <Control icon={ChevronRight} compact label={t("Next day")} onClick={() => void visitDay(addCalendarDaysToDateKey(day, 1))} />
          <Control label={t("Today")} onClick={() => void visitDay(localDateToDateKey(new Date()))} />
        </div>}
        {route === "journal" && <JournalTasks day={day} tasks={data.tasks} language={language} mutate={mutate} report={report} />}
        {quickFolders.map(([id, label, icon]) => <div className="nav-row" key={id}>
          <Control icon={icon} label={t(label)} aria-current={route === "notes" && selection === id} onClick={() => selectBucket(id)} />
        </div>)}
        <div className="sidebar-label">{t("Folders")}
          <div>
            <Control compact icon={FolderPlus} label={t("New folder")} onClick={() => setFolderForm({ id: uuid(), name: "", filter: null, parentId: selectedFolder?.filter === null ? selectedFolder.id : null })} />
            <Control compact icon={ListFilter} label={t("New smart folder")} onClick={() => setFolderForm({ id: uuid(), name: "", filter: "", parentId: null })} />
          </div>
        </div>
        {renderFolders(null)}
        {(route === "notes" || route === "journal") && <>
          <div className="sidebar-label">{route === "journal" ? t("Journal") : selection === "search" ? t("Search") : selectedFolder?.name ?? t(quickFolders.find(([id]) => id === selection)?.[1] ?? "Notes")}</div>
          {visible.map(note => <div className="nav-row" key={note.id}>
            <Control icon={note.day ? BookOpen : FileText} aria-current={note.id === activeId} onClick={() => {
              if (!note.deletedAt && note.day && route === "journal") void visitDay(note.day);
              else openNote(note.id, route === "journal");
            }}><span className="truncate">{noteLabel(note)}</span></Control>
          </div>)}
          {!visible.length && <div className="aside-empty muted">{t(filter ? "No matches" : "No notes here")}</div>}
        </>}
        {tags.length > 0 && <><div className="sidebar-label">{t("Tags")}</div>
          {tags.map(tag => <div className="nav-row" key={tag}><Control icon={Hash} onClick={() => tagSearch(tag)}><span className="truncate">{tag}</span></Control></div>)}</>}
      </div>
    </aside>}
    <main className="main">
      {activeNote && <Suspense fallback={<div className="empty" role="status">{t("Loading Plumb…")}</div>}><NoteView key={activeNote.id + ":" + editorGeneration + ":" + language} note={activeNote} language={language} workspace={workspace} notes={data.notes}
        folders={data.folders} references={data.references} guard={guard} addFiles={addFiles} onOpen={openNote} onTag={tagSearch} onAction={kind => void noteAction(kind)}
        onError={report} onSaved={onSaved} /></Suspense>}
      {!activeNote && (route === "notes" || route === "journal") && <div className="empty">
        {route === "journal" ? <BookOpen size={27} /> : selection === "search" ? <Search size={27} /> : <FileText size={27} />}
        <h1>{route === "journal" ? dateFormat(language, day, { dateStyle: "full" }) : t(selection === "trash" ? "Trash" : "No document selected")}</h1>
        {selection !== "trash" || route === "journal" ? <Control icon={Plus} tone="primary" label={t("New note")} onClick={() => void createNote({ journal: route === "journal" ? day : undefined })} /> : null}
      </div>}
      {route === "tasks" && <TaskBoard key={workspace} data={data} language={language} mutate={mutate} nameForm={setNameForm} report={report} openNote={openNote}
        updateChecklist={(note, markdown) => mutate({ kind: "saveNote", id: note.id, title: note.title, revision: note.revision, markdown, ...noteProjections(markdown) })} />}
      {route === "calendar" && <Calendar key={workspace} data={data} language={language} mutate={mutate} nameForm={setNameForm} report={report} notify={setNotice} openNote={openNote} />}
      {route === "settings" && <section className="page">
        <h1>{t("Settings")}</h1>
        <div className="settings-grid">
          <label className="settings-line">{t("Language")}<select className="field" aria-label={t("Language")} value={language} onChange={event => void applySettings({ language: event.target.value as Settings["language"] })}>
            <option value="en">English</option><option value="ru">Русский</option>
          </select></label>
          <label className="settings-line">{t("Theme")}<select className="field" aria-label={t("Theme")} value={bootstrap.settings.theme} onChange={event => void applySettings({ theme: event.target.value as Settings["theme"] })}>
            {(["system", "light", "dark"] as const).map((theme, index) => <option key={theme} value={theme}>{t((["System", "Light", "Dark"] as const)[index])}</option>)}
          </select></label>
          <h2>{t("Backups")}</h2>
          <div className="toolbar">
            <Control tone="outline" label={t("Create backup")} onClick={() => void local.backup().then(path => { if (path) setNotice(t("Backup created") + " · " + path); }).catch(report)} />
            <Control tone="outline" label={t("Restore backup")} onClick={() => void restore()} />
          </div>
        </div>
      </section>}
    </main>
    {nameForm && <Modal title={t(nameForm.title)} t={t} close={() => setNameForm(undefined)}>
      <form onSubmit={event => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get("name")).trim();
        if (value) void nameForm.submit(value).then(() => setNameForm(undefined)).catch(report);
      }}>
        <label>{t("Name")}<input autoFocus required className="field" name="name" defaultValue={nameForm.initial} /></label>
        <footer><Control label={t("Cancel")} onClick={() => setNameForm(undefined)} /><Control tone="primary" type="submit" label={t("Save")} /></footer>
      </form>
    </Modal>}
    {folderForm && <Modal title={t(folderForm.name ? "Edit folder" : folderForm.filter === null ? "New folder" : "New smart folder")} t={t} close={() => setFolderForm(undefined)}>
      <form onSubmit={event => {
        event.preventDefault();
        if (!folderForm.name.trim() || folderForm.filter !== null && !folderForm.filter.trim()) return;
        void mutate({ kind: "folder", ...folderForm }).then(() => setFolderForm(undefined)).catch(report);
      }}>
        <label>{t("Name")}<input autoFocus required className="field" value={folderForm.name} onChange={event => setFolderForm({ ...folderForm, name: event.target.value })} /></label>
        {folderForm.filter !== null && <label>{t("Search filter")}
          <input className="field" required placeholder={t("Filter by text or #tag")} value={folderForm.filter} onChange={event => setFolderForm({ ...folderForm, filter: event.target.value })} />
        </label>}
        <label>{t("Parent folder")}<select className="field" value={folderForm.parentId ?? ""} onChange={event => setFolderForm({ ...folderForm, parentId: event.target.value || null })}>
          <option value="">{t("Root folder")}</option>
          {data.folders.filter(folder => folder.id !== folderForm.id && folder.filter === null).map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select></label>
        <footer>
          {data.folders.some(folder => folder.id === folderForm.id) && <Control tone="danger" label={t("Delete folder")} onClick={() => void mutate({ kind: "deleteFolder", id: folderForm.id }).then(() => { setFolderForm(undefined); if (selection === folderForm.id) setSelection("notes"); }).catch(report)} />}
          <Control tone="primary" type="submit" label={t("Save")} />
        </footer>
      </form>
    </Modal>}
    {moveForm && active && <Modal title={t("Move note")} t={t} close={() => setMoveForm(false)}>
      <form onSubmit={event => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget).get("destination"));
        const area = value === "archive" || value === "templates" ? value : "notes";
        const folderId = data.folders.some(folder => folder.id === value) ? value : null;
        void mutate({ kind: "moveNote", id: active.id, folderId, area }).then(() => { setMoveForm(false); setSelection(folderId ?? area); }).catch(report);
      }}>
        <label>{t("Folders")}<select name="destination" className="field" defaultValue={active.folderId ?? active.area}>
          <option value="notes">{t("Root folder")}</option><option value="archive">{t("Archive")}</option><option value="templates">{t("Templates")}</option>
          {data.folders.filter(folder => folder.filter === null).map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </select></label>
        <footer><Control tone="primary" type="submit" label={t("Move note")} /></footer>
      </form>
    </Modal>}
    {notice && <div className="notice" role="status">{notice}<Control compact icon={X} label={t("Close")} onClick={() => setNotice("")} /></div>}
    <Toaster theme={bootstrap.settings.theme} position="bottom-right" containerAriaLabel={t("Notifications")}
      toastOptions={{ closeButtonAriaLabel: t("Close") }} />
  </div>;
}
