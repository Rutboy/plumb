import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { ArrowLeft, Check, Code, History, LoaderCircle, MoreHorizontal, Paperclip, Trash2 } from "lucide-react";
import { Autosave, type SaveStatus } from "./autosave";
import { Control, dateFormat, Modal } from "./components";
import { tFor, type Translate } from "./i18n";
import { normalizePastedHtml } from "./components/clipboard-normalization";
import { KakDelaEditor } from "./lib/editor/kakdela-editor";
import { prepareMarkdownForMilkdown } from "./lib/editor/markdown-compat";
import { observeMarkdown } from "./lib/editor/markdown-observer";
import type { NoteFileResponse } from "./lib/note-files/contract";
import { normalizeWikiLinkTarget } from "./lib/wiki-links";
import type { MediaTransfer } from "./lib/editor/kakdela-editor/media-transfer";
import { createLocalAudio } from "./local-audio";
import { attachmentHref, attachmentMarkdown, attachmentUrl, local } from "./platform";
import type { Attachment, Folder, Language, Note, Reference, Version } from "./model";
import "./note-view.css";

type Props = {
  note: Note;
  workspace: string;
  language: Language;
  notes: Note[];
  references: Reference[];
  folders: Folder[];
  draft?: boolean;
  ensureNote?: () => Promise<string>;
  journalOverview?: ReactNode;
  onBack?: () => void;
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
  const savedId = useRef<string | undefined>(undefined);
  const [session] = useState(
    () =>
      new Autosave(
        note.id,
        note,
        async (change) => {
          savedId.current ??= (await latest.current.ensureNote?.()) ?? latest.current.note.id;
          return local.mutate<number>(workspace, { ...change, id: savedId.current });
        },
        setStatus,
        (draft, revision) =>
          latest.current.onSaved({
            ...latest.current.note,
            ...draft,
            id: savedId.current ?? latest.current.note.id,
            revision,
            updatedAt: new Date().toISOString(),
          }),
      ),
  );
  const readonly = Boolean(note.deletedAt);
  const changeMarkdown = (value: string) => {
    setMarkdown(value);
    session.change({ markdown: value });
  };
  const initialMarkdown = useRef(markdown);
  initialMarkdown.current = markdown;

  async function flush() {
    if (
      fileDialog.current ||
      recordings.current.size ||
      [...transfers.current].some((transfer) => transfer.state === "uploading" || transfer.state === "idle")
    ) {
      latest.current.onError("busy_media");
      return false;
    }
    return session.flush();
  }

  function appendAttachments(items: Attachment[]) {
    if (!items.length || readonly) return;
    const block = items.map(attachmentMarkdown).join("\n\n");
    if (!source && editor.current) {
      editor.current.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const content = ctx.get(parserCtx)(block);
        if (content) view.dispatch(view.state.tr.insert(view.state.doc.content.size, content.content));
      });
    } else {
      changeMarkdown([initialMarkdown.current.trimEnd(), block].filter(Boolean).join("\n\n") + "\n");
      setGeneration((value) => value + 1);
    }
  }

  useEffect(() => {
    props.guard.current = flush;
    props.addFiles.current = (load) => {
      void attach(load);
    };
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
      const ids = [...initialMarkdown.current.matchAll(/\/api\/note-files\/([\da-f-]{36})/gi)].map((match) => match[1]);
      await Promise.all(
        [...new Set(ids)]
          .filter((id) => !fileMetadata.has(id))
          .map(async (id) => {
            try {
              const item = await local.attachment(id);
              fileMetadata.set(id, { assetId: id, byteSize: item.size, name: item.name });
            } catch {
              /* Missing references remain visible as an unavailable file. */
            }
          }),
      );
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
        detached(_, items) {
          items.forEach((item) => item.cancel());
        },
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
        proxyDomURL: (url) => attachmentUrl(url, "image").catch(() => ""),
      },
      audio: {
        canCreate: () => !readonly,
        onEntitlementRequired() {},
        createSession(src, persist) {
          const id = Symbol();
          return createLocalAudio(src, persist, language, (busy) => {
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
          if (kind === "tag")
            return [...new Set(latest.current.references.filter((ref) => ref.kind === "tag").map((ref) => ref.value))]
              .filter((tag) => tag.includes(key))
              .slice(0, 12)
              .map((tag) => ({ value: tag, label: "#" + tag }));
          if (kind === "mention") return [];
          return latest.current.notes
            .filter(
              (candidate) =>
                !candidate.deletedAt && candidate.title && normalizeWikiLinkTarget(candidate.title).includes(key),
            )
            .slice(0, 12)
            .map((candidate) => ({ value: candidate.title, label: candidate.title, id: candidate.id }));
        },
        onActivate({ kind, target }) {
          if (kind === "tag") latest.current.onTag(target);
          if (kind === "wiki") {
            const key = normalizeWikiLinkTarget(target);
            const candidate = latest.current.notes.find(
              (candidate) =>
                !candidate.deletedAt && (normalizeWikiLinkTarget(candidate.title) === key || candidate.day === key),
            );
            if (candidate) latest.current.onOpen(candidate.id);
            else latest.current.onError("broken_link");
          }
        },
      },
      extensions: [
        observeMarkdown((next) => {
          if (active) changeMarkdown(next);
        }),
      ],
    });
    const ready = instance
      .create()
      .then(() => {
        if (!active) return;
        instance.setReadonly(readonly);
        instance.editor.action((ctx) => {
          const dom = ctx.get(editorViewCtx).dom;
          dom.setAttribute("role", "textbox");
          dom.setAttribute("aria-label", t("Notes"));
          dom.setAttribute("aria-multiline", "true");
        });
        editor.current = instance;
      })
      .catch((error) => {
        if (active) latest.current.onError(error);
      });
    return () => {
      active = false;
      editor.current = undefined;
      root.remove();
      dispose.forEach((item) => {
        item.cancel();
        transfers.current.delete(item);
      });
      void ready.then(() => instance.destroy());
    };
  }, [source, generation, readonly]);

  const backlinks = props.references
    .filter(
      (ref) =>
        ref.kind === "wiki" &&
        note.title &&
        ref.value === normalizeWikiLinkTarget(note.title) &&
        ref.noteId !== note.id,
    )
    .map((ref) => props.notes.find((candidate) => candidate.id === ref.noteId))
    .filter((candidate): candidate is Note => Boolean(candidate));
  const tags = props.references.filter((ref) => ref.kind === "tag" && ref.noteId === note.id);
  async function attach(load: () => Promise<Attachment[]>) {
    if (fileDialog.current) {
      props.onError("busy_media");
      return;
    }
    fileDialog.current = true;
    try {
      appendAttachments(await load());
    } catch (error) {
      props.onError(error);
    } finally {
      fileDialog.current = false;
    }
  }
  async function showHistory() {
    if (!(await flush())) return;
    if (props.draft && !savedId.current) return;
    try {
      setVersions(await local.history(workspace, savedId.current ?? note.id));
    } catch (error) {
      props.onError(error);
    }
  }
  async function restoreVersion() {
    if (!version) return;
    setTitle(version.title);
    setMarkdown(version.markdown);
    session.change({ title: version.title, markdown: version.markdown });
    setGeneration((value) => value + 1);
    setVersions(undefined);
    setVersion(undefined);
    await session.flush();
  }

  const location = props.folders.find((folder) => folder.id === note.folderId)?.name ?? t("Notes");
  const saveLabel = t(status === "saving" ? "Saving…" : "Saved");
  const titleField = (!note.day || note.title.length > 0) && (
    <textarea
      className="plumb-note-title"
      aria-label={t("Title")}
      placeholder={t("Untitled")}
      value={title}
      readOnly={readonly}
      rows={1}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
      }}
      onChange={(event) => {
        const field = event.currentTarget;
        const value = field.value.replace(/[\r\n\u2028\u2029]/g, " ");
        if (value !== field.value) {
          const { selectionStart, selectionEnd } = field;
          field.value = value;
          field.setSelectionRange(selectionStart, selectionEnd);
        }
        setTitle(value);
        session.change({ title: value });
      }}
    />
  );
  const headerActions = (
    <div className="plumb-note-actions">
      {status === "error" ? (
        <Control
          tone="danger"
          label={t("Retry save")}
          title={t("Could not save your changes")}
          onClick={() => void flush()}
        />
      ) : (
        <span className="status plumb-note-save" role="status" title={saveLabel}>
          <span className="sr-only">{saveLabel}</span>
          {status === "saving" ? (
            <LoaderCircle className="plumb-note-spinner" size={16} aria-hidden />
          ) : (
            !props.draft && <Check size={16} aria-hidden />
          )}
        </span>
      )}
      <details className="menu">
        <summary className="control icon" title={t("Note actions")} aria-label={t("Note actions")}>
          <MoreHorizontal size={17} />
        </summary>
        <div
          className="menu-content"
          onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
        >
          {!readonly && (
            <Control
              icon={Paperclip}
              label={t("Attach files")}
              onClick={() => void attach(() => local.pickAttachments())}
            />
          )}
          <Control
            icon={Code}
            label={t(source ? "Rich text" : "Markdown")}
            onClick={() =>
              void flush().then((ok) => {
                if (ok) setSource((value) => !value);
              })
            }
          />
          {!props.draft && <Control icon={History} label={t("Version history")} onClick={() => void showHistory()} />}
          {readonly ? (
            <>
              <Control label={t("Restore")} onClick={() => props.onAction("restore")} />
              <Control label={t("Delete permanently")} tone="danger" onClick={() => props.onAction("delete")} />
            </>
          ) : (
            !props.draft && (
              <>
                {!note.day && <Control label={t("Move note")} onClick={() => props.onAction("move")} />}
                {note.area === "templates" && (
                  <Control label={t("New note from template")} onClick={() => props.onAction("copy")} />
                )}
                <Control icon={Trash2} label={t("Move to trash")} onClick={() => props.onAction("trash")} />
              </>
            )
          )}
        </div>
      </details>
    </div>
  );

  return (
    <>
      <article className="document plumb-note-document">
        {note.day ? (
          <header className="plumb-note-header plumb-note-header-journal">
            <div>
              <h1>{dateFormat(language, note.day, { day: "numeric", month: "long" })}</h1>
              <p>{dateFormat(language, note.day, { weekday: "long" })}</p>
            </div>
            {headerActions}
          </header>
        ) : (
          <header className="plumb-note-header plumb-note-header-regular">
            {props.onBack ? (
              <Control icon={ArrowLeft} label={location} onClick={props.onBack} className="plumb-note-back" />
            ) : (
              <span className="plumb-note-back">{location}</span>
            )}
            {headerActions}
            {titleField}
          </header>
        )}
        {note.day && (
          <>
            {props.journalOverview}
            {titleField}
          </>
        )}
        {source ? (
          <textarea
            className="field source"
            aria-label={t("Markdown")}
            value={markdown}
            readOnly={readonly}
            onChange={(event) => changeMarkdown(event.target.value)}
          />
        ) : (
          <div className="kakdela-editor" ref={host} />
        )}
        {(tags.length > 0 || backlinks.length > 0) && (
          <div className="note-meta">
            {tags.map((tag) => (
              <Control key={tag.value} label={"#" + tag.value} onClick={() => props.onTag(tag.value)} />
            ))}
            {backlinks.length > 0 && <span className="muted">{t("Backlinks")}</span>}
            {backlinks.map((item) => (
              <Control
                key={item.id}
                label={item.title || item.day || t("Untitled")}
                onClick={() => props.onOpen(item.id)}
              />
            ))}
          </div>
        )}
      </article>
      {versions && (
        <HistoryDialog
          t={t}
          language={language}
          versions={versions}
          version={version}
          select={setVersion}
          readonly={readonly}
          close={() => {
            setVersions(undefined);
            setVersion(undefined);
          }}
          restore={() => void restoreVersion()}
        />
      )}
    </>
  );
}

function HistoryDialog({
  t,
  language,
  versions,
  version,
  select,
  readonly,
  close,
  restore,
}: {
  t: Translate;
  language: Language;
  versions: Version[];
  version?: Version;
  select(item: Version): void;
  readonly: boolean;
  close(): void;
  restore(): void;
}) {
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  return (
    <Modal title={t("Version history")} t={t} close={close}>
      {versions.length === 0 && <p className="muted">{t("No earlier versions")}</p>}
      <div className="history-list">
        {versions.map((item) => (
          <Control
            key={item.revision}
            aria-pressed={item === version}
            label={date.format(new Date(item.updatedAt)) + " · " + (item.title || t("Untitled"))}
            onClick={() => select(item)}
          />
        ))}
      </div>
      {version && (
        <>
          <pre className="version-preview">{version.markdown}</pre>
          {!readonly && <Control tone="primary" label={t("Restore this version")} onClick={restore} />}
        </>
      )}
    </Modal>
  );
}
