import { useEffect, useRef, useState, type RefObject } from "react";
import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { listenerCtx } from "@milkdown/kit/plugin/listener";
import { Code, History, MoreHorizontal, Paperclip, Trash2 } from "lucide-react";
import { Autosave, type SaveStatus } from "./autosave";
import { Control, dateFormat, Modal } from "./components";
import { tFor, type Translate } from "./i18n";
import { normalizePastedHtml } from "./components/clipboard-normalization";
import { KakDelaEditor } from "./lib/editor/kakdela-editor";
import { prepareMarkdownForMilkdown } from "./lib/editor/markdown-compat";
import type { NoteFileResponse } from "./lib/note-files/contract";
import { normalizeWikiLinkTarget } from "./lib/wiki-links";
import type { MediaTransfer } from "./lib/editor/kakdela-editor/media-transfer";
import { createLocalAudio } from "./local-audio";
import { attachmentHref, attachmentMarkdown, attachmentUrl, local } from "./platform";
import type { Attachment, Folder, Language, Note, Reference, Version } from "./model";

type Props = {
  note: Note;
  workspace: string;
  language: Language;
  notes: Note[];
  references: Reference[];
  folders: Folder[];
  guard: RefObject<(() => Promise<boolean>) | undefined>;
  addFiles: RefObject<((load: () => Promise<Attachment[]>) => void) | undefined>;
  onSaved(note: Note): void;
  onOpen(id: string): void;
  onTag(tag: string): void;
  onAction(action: "trash" | "restore" | "delete" | "copy" | "move"): void;
  onError(error: unknown): void;
};

export function NoteView(props: Props) {
  const { note, language, workspace } = props;
  const t = tFor(language);
  const latest = useRef(props);
  latest.current = props;
  const [title, setTitle] = useState(note.title);
  const [markdown, setMarkdown] = useState(note.markdown);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [source, setSource] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [versions, setVersions] = useState<Version[]>();
  const [version, setVersion] = useState<Version>();
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<KakDelaEditor | undefined>(undefined);
  const transfers = useRef(new Set<MediaTransfer>());
  const recordings = useRef(new Set<symbol>());
  const fileDialog = useRef(false);
  const [session] = useState(() => new Autosave(note.id, note,
    change => local.mutate<number>(workspace, change), setStatus,
    (draft, revision) => latest.current.onSaved({ ...latest.current.note, ...draft, revision, updatedAt: new Date().toISOString() })));
  const readonly = Boolean(note.deletedAt);
  const changeMarkdown = (value: string) => {
    setMarkdown(value);
    session.change({ markdown: value });
  };
  const initialMarkdown = useRef(markdown);
  initialMarkdown.current = markdown;

  async function flush() {
    if (fileDialog.current || recordings.current.size || [...transfers.current].some(transfer => transfer.state === "uploading" || transfer.state === "idle")) {
      latest.current.onError("busy_media");
      return false;
    }
    return session.flush();
  }

  function appendAttachments(items: Attachment[]) {
    if (!items.length || readonly) return;
    const block = items.map(attachmentMarkdown).join("\n\n");
    if (!source && editor.current) {
      editor.current.editor.action(ctx => {
        const view = ctx.get(editorViewCtx);
        const content = ctx.get(parserCtx)(block);
        if (content) view.dispatch(view.state.tr.insert(view.state.doc.content.size, content.content));
      });
    } else {
      changeMarkdown([initialMarkdown.current.trimEnd(), block].filter(Boolean).join("\n\n") + "\n");
      setGeneration(value => value + 1);
    }
  }

  useEffect(() => {
    props.guard.current = flush;
    props.addFiles.current = load => { void attach(load); };
    return () => {
      props.guard.current = undefined;
      props.addFiles.current = undefined;
    };
  });

  useEffect(() => {
    const container = host.current;
    if (!container || source) return;
    const root = document.createElement("div");
    root.className = "milkdown";
    container.append(root);
    let active = true;
    const dispose = new Set<MediaTransfer>();
    const fileMetadata = new Map<string, NoteFileResponse>();
    const fetchFileMetadata = async () => {
      const ids = [...initialMarkdown.current.matchAll(/\/api\/note-files\/([\da-f-]{36})/gi)].map(match => match[1]);
      await Promise.all([...new Set(ids)].filter(id => !fileMetadata.has(id)).map(async id => {
        try {
          const item = await local.attachment(id);
          fileMetadata.set(id, { assetId: id, byteSize: item.size, name: item.name });
        } catch { /* Missing references remain visible as an unavailable file. */ }
      }));
      return fileMetadata;
    };
    const instance = new KakDelaEditor({
      root,
      initialValue: prepareMarkdownForMilkdown(initialMarkdown.current),
      placeholder: t(note.day ? "How are you today?" : "Start writing…"),
      viewOnly: readonly,
      transformPastedHTML: normalizePastedHtml,
      mediaBackground: {
        track(transfer) {
          dispose.add(transfer);
          transfers.current.add(transfer);
          transfer.subscribe(() => {
            if (["done", "cancelled", "failed"].includes(transfer.state)) transfers.current.delete(transfer);
            else transfers.current.add(transfer);
          });
        },
        detached(_, items) { items.forEach(item => item.cancel()); },
      },
      images: {
        enabled: true,
        async upload(file, signal) {
          signal?.throwIfAborted();
          const attachment = await local.putFile(file);
          if (attachment.kind !== "image") throw new Error(t("Invalid value"));
          signal?.throwIfAborted();
          return attachmentHref(attachment);
        },
        proxyDomURL: url => attachmentUrl(url, "image").catch(() => ""),
      },
      audio: {
        canCreate: () => !readonly,
        onEntitlementRequired() {},
        createSession(src, persist) {
          const id = Symbol();
          return createLocalAudio(src, persist, language, busy => {
            if (busy) recordings.current.add(id);
            else recordings.current.delete(id);
          });
        },
      },
      noteFiles: {
        captureUpload: () => async (file, signal) => {
          signal.throwIfAborted();
          const item = await local.putFile(file);
          const response = { assetId: item.id, name: item.name, byteSize: item.size };
          fileMetadata.set(item.id, response);
          signal.throwIfAborted();
          return JSON.stringify(response);
        },
        canUpload: () => !readonly,
        confirmSave: () => session.flush(),
        cachedMetadata: async () => fileMetadata,
        metadata: fetchFileMetadata,
      },
      connections: {
        async search(kind, query) {
          const key = normalizeWikiLinkTarget(query);
          if (kind === "tag") return [...new Set(latest.current.references.filter(ref => ref.kind === "tag").map(ref => ref.value))]
            .filter(tag => tag.includes(key)).slice(0, 12).map(tag => ({ value: tag, label: "#" + tag }));
          if (kind === "mention") return [];
          return latest.current.notes.filter(candidate => !candidate.deletedAt && candidate.title && normalizeWikiLinkTarget(candidate.title).includes(key))
            .slice(0, 12).map(candidate => ({ value: candidate.title, label: candidate.title, id: candidate.id }));
        },
        onActivate({ kind, target }) {
          if (kind === "tag") latest.current.onTag(target);
          if (kind === "wiki") {
            const key = normalizeWikiLinkTarget(target);
            const candidate = latest.current.notes.find(candidate => !candidate.deletedAt && (normalizeWikiLinkTarget(candidate.title) === key || candidate.day === key));
            if (candidate) latest.current.onOpen(candidate.id);
            else latest.current.onError("broken_link");
          }
        },
      },
      configure(ctx) {
        ctx.get(listenerCtx).markdownUpdated((_, next, previous) => {
          if (active && next !== previous) changeMarkdown(next);
        });
      },
    });
    const ready = instance.create().then(() => {
      if (!active) return;
      instance.setReadonly(readonly);
      instance.editor.action(ctx => {
        const dom = ctx.get(editorViewCtx).dom;
        dom.setAttribute("role", "textbox");
        dom.setAttribute("aria-label", t("Notes"));
        dom.setAttribute("aria-multiline", "true");
      });
      editor.current = instance;
    }).catch(error => { if (active) latest.current.onError(error); });
    return () => {
      active = false;
      editor.current = undefined;
      root.remove();
      dispose.forEach(item => { item.cancel(); transfers.current.delete(item); });
      void ready.then(() => instance.destroy());
    };
  }, [source, generation, readonly]);

  const backlinks = props.references.filter(ref => ref.kind === "wiki" && note.title && ref.value === normalizeWikiLinkTarget(note.title) && ref.noteId !== note.id)
    .map(ref => props.notes.find(candidate => candidate.id === ref.noteId)).filter((candidate): candidate is Note => Boolean(candidate));
  const tags = props.references.filter(ref => ref.kind === "tag" && ref.noteId === note.id);
  async function attach(load: () => Promise<Attachment[]>) {
    if (fileDialog.current) { props.onError("busy_media"); return; }
    fileDialog.current = true;
    try { appendAttachments(await load()); }
    catch (error) { props.onError(error); }
    finally { fileDialog.current = false; }
  }
  async function showHistory() {
    if (!await flush()) return;
    try { setVersions(await local.history(workspace, note.id)); }
    catch (error) { props.onError(error); }
  }
  async function restoreVersion() {
    if (!version) return;
    setTitle(version.title);
    setMarkdown(version.markdown);
    session.change({ title: version.title, markdown: version.markdown });
    setGeneration(value => value + 1);
    setVersions(undefined);
    setVersion(undefined);
    await session.flush();
  }

  return <>
    <header className="topbar">
      <strong>{note.day ? dateFormat(language, note.day, { dateStyle: "long" }) : props.folders.find(folder => folder.id === note.folderId)?.name ?? t("Notes")}</strong>
      <div className="spacer" />
      {status === "error" ? <Control tone="danger" label={t("Retry save")} title={t("Could not save your changes")} onClick={() => void flush()} />
        : <span className="status" role="status">{t(status === "saving" ? "Saving…" : "Saved")}</span>}
      {!readonly && <Control icon={Paperclip} compact label={t("Attach files")} onClick={() => void attach(() => local.pickAttachments())} />}
      <Control icon={Code} compact label={t(source ? "Rich text" : "Markdown")} aria-pressed={source} onClick={() => void flush().then(ok => { if (ok) setSource(value => !value); })} />
      <Control icon={History} compact label={t("Version history")} onClick={() => void showHistory()} />
      <details className="menu">
        <summary className="control icon" title={t("Note actions")} aria-label={t("Note actions")}><MoreHorizontal size={17} /></summary>
        <div className="menu-content" onClick={event => event.currentTarget.closest("details")?.removeAttribute("open")}>
          {readonly ? <>
            <Control label={t("Restore")} onClick={() => props.onAction("restore")} />
            <Control label={t("Delete permanently")} tone="danger" onClick={() => props.onAction("delete")} />
          </> : <>
            {!note.day && <Control label={t("Move note")} onClick={() => props.onAction("move")} />}
            {note.area === "templates" && <Control label={t("New note from template")} onClick={() => props.onAction("copy")} />}
            <Control icon={Trash2} label={t("Move to trash")} onClick={() => props.onAction("trash")} />
          </>}
        </div>
      </details>
    </header>
    <article className="document">
      <input className="note-title" aria-label={t("Title")} placeholder={note.day ? dateFormat(language, note.day) : t("Untitled")}
        value={title} readOnly={readonly} onChange={event => { setTitle(event.target.value); session.change({ title: event.target.value }); }} />
      {source
        ? <textarea className="field source" aria-label={t("Markdown")} value={markdown} readOnly={readonly} onChange={event => changeMarkdown(event.target.value)} />
        : <div className="kakdela-editor" ref={host} />}
      {(tags.length > 0 || backlinks.length > 0) && <div className="note-meta">
        {tags.map(tag => <Control key={tag.value} label={"#" + tag.value} onClick={() => props.onTag(tag.value)} />)}
        {backlinks.length > 0 && <span className="muted">{t("Backlinks")}</span>}
        {backlinks.map(item => <Control key={item.id} label={item.title || item.day || t("Untitled")} onClick={() => props.onOpen(item.id)} />)}
      </div>}
    </article>
    {versions && <HistoryDialog t={t} language={language} versions={versions} version={version} select={setVersion}
      readonly={readonly} close={() => { setVersions(undefined); setVersion(undefined); }} restore={() => void restoreVersion()} />}
  </>;
}

function HistoryDialog({ t, language, versions, version, select, readonly, close, restore }: {
  t: Translate; language: Language; versions: Version[]; version?: Version; select(item: Version): void;
  readonly: boolean; close(): void; restore(): void;
}) {
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  return <Modal title={t("Version history")} t={t} close={close}>
    {versions.length === 0 && <p className="muted">{t("No earlier versions")}</p>}
    <div className="history-list">{versions.map(item => <Control key={item.revision} aria-pressed={item === version}
      label={date.format(new Date(item.updatedAt)) + " · " + (item.title || t("Untitled"))} onClick={() => select(item)} />)}</div>
    {version && <><pre className="version-preview">{version.markdown}</pre>
      {!readonly && <Control tone="primary" label={t("Restore this version")} onClick={restore} />}</>}
  </Modal>;
}
