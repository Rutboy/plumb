import { parseMarkdownTasks } from "./lib/tasks/markdown";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { noteProjections } from "./autosave";
import { renamedWikiTarget, rewriteWikiTitle, wikiRenameSource } from "./lib/connections-rename";
import { formatNoteFileMarkdown } from "./lib/note-files/markdown";
import type {
  Attachment,
  Bootstrap,
  HistoryPage,
  Language,
  Mutation,
  Snapshot,
  Version,
  WikiRenameSave,
} from "./model";

export const systemLanguage = (): Language => (navigator.language.toLowerCase().split("-")[0] === "ru" ? "ru" : "en");
export const uuid = () => crypto.randomUUID();

export type NativeFileDrop = { ticket: string; x: number; y: number };

// WebView2 keeps its HTML5 drop target. Forward only OS file objects to
// Rust, before editor plugins can also consume them as clipboard uploads.
export function installExplorerDrop(onError: () => void) {
  const { chrome } = window as Window & {
    chrome?: {
      webview?: { postMessageWithAdditionalObjects?: (point: string, files: FileList) => void };
    };
  };
  const webview = chrome?.webview;
  const listeners = new AbortController();
  if (webview?.postMessageWithAdditionalObjects) {
    const forward = (event: DragEvent) => {
      const transfer = event.dataTransfer;
      if (!event.isTrusted || !transfer?.types.includes("Files")) return;
      // The native ticket owns the complete file gesture. Letting controls
      // see only dragenter/dragover leaves stale hover states after a drop.
      event.preventDefault();
      event.stopPropagation();
      if (
        event.type !== "drop" ||
        !(event.target instanceof Element) ||
        !event.target.closest(".ProseMirror, [data-calendar-import]")
      )
        return;
      if (!transfer.files.length) return onError();
      try {
        webview.postMessageWithAdditionalObjects?.(
          JSON.stringify({ x: event.clientX * window.devicePixelRatio, y: event.clientY * window.devicePixelRatio }),
          transfer.files,
        );
      } catch {
        onError();
      }
    };
    for (const type of ["dragenter", "dragover", "drop"] as const) {
      document.addEventListener(type, forward, { capture: true, signal: listeners.signal });
    }
  }
  return () => listeners.abort();
}

type SaveNote = Extract<Mutation, { kind: "saveNote" }>;

/** Rebuild the ordinal patch after a concurrent source write, while retaining the caller's target revision. */
async function saveNote(workspace: string, change: SaveNote, previousTitle: string): Promise<number | WikiRenameSave> {
  if (change.title === previousTitle) return local.mutate<number>(workspace, change);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const snapshot = await invoke<Pick<Snapshot, "notes" | "folders"> & { wikiRenameToken: string }>("snapshot", {
      workspace,
      wikiRename: true,
    });
    const target = snapshot.notes.find(({ id }) => id === change.id);
    if (!target || target.day || target.area === "templates" || target.title === change.title)
      return local.mutate<number>(workspace, change);
    if (target.revision !== change.revision || !snapshot.wikiRenameToken) throw "conflict";
    const wikiTarget = renamedWikiTarget(snapshot, target, change.title);
    const markdown = rewriteWikiTitle(change.markdown, change.wikiBindings, change.id, wikiTarget);
    const rewritten = snapshot.notes.flatMap((note) => {
      if (note.id === change.id) return [];
      const source = wikiRenameSource(note, change.id, wikiTarget);
      return source ? [{ note, ...source }] : [];
    });
    try {
      const revision = await local.mutate<number>(workspace, {
        ...change,
        markdown,
        ...noteProjections(markdown),
        wikiRename: {
          token: snapshot.wikiRenameToken,
          sources: rewritten.map(({ note, edits, markdown }) => ({
            id: note.id,
            revision: note.revision,
            edits,
            links: noteProjections(markdown).links,
          })),
        },
      });
      const updatedAt = new Date().toISOString();
      const sources = rewritten.map(({ note, markdown }) => ({
        ...note,
        markdown,
        revision: note.revision + 1,
        updatedAt,
      }));
      return { revision, markdown, wikiTarget, sources };
    } catch (error) {
      if (error !== "conflict" || attempt === 2) throw error;
    }
  }
  throw "conflict";
}

export const local = {
  bootstrap: () => invoke<Bootstrap>("bootstrap", { language: systemLanguage() }),
  async snapshot(workspace: string): Promise<Snapshot> {
    const state = await invoke<Snapshot>("snapshot", { workspace });
    let changed = false;
    for (const note of state.notes) {
      if (note.checklist?.length || !/\[[ xX-]\]/u.test(note.markdown)) continue;
      const count = parseMarkdownTasks(note.markdown).length;
      if (!count) continue;
      await local.mutate(workspace, { kind: "indexChecklist", id: note.id, revision: note.revision, count });
      changed = true;
    }
    return changed ? invoke<Snapshot>("snapshot", { workspace }) : state;
  },
  async mutate<T = void>(workspace: string, mutation: Mutation) {
    const result = await invoke<T>("mutate", { workspace, mutation });
    // KakDela's search listens for confirmed content and location changes.
    // In Plumb the SQLite commit replaces the replica/outbox notification.
    switch (mutation.kind) {
      case "saveNote":
      case "checklistChange":
      case "mergeJournal":
        window.dispatchEvent(new Event("pending-notes-changed"));
        break;
      case "createNote":
      case "trashNote":
      case "restoreNote":
      case "moveNote":
      case "folder":
      case "moveFolder":
      case "deleteFolder":
      case "linkMeetingNote":
      case "kanban":
        if (mutation.kind !== "kanban" || mutation.action.kind === "createCard")
          window.dispatchEvent(new Event("pending-regular-notes-changed"));
        break;
    }
    return result;
  },
  saveNote,
  search: (workspace: string, query: string) => invoke<string[]>("search", { workspace, query }),
  historyPage: (workspace: string, id: string, before: number | null) =>
    invoke<HistoryPage>("history", { workspace, id, request: { kind: "page", before } }),
  historySnapshot: (workspace: string, id: string, revision: number) =>
    invoke<Version>("history", { workspace, id, request: { kind: "snapshot", revision } }),
  pickAttachments: (kind?: Attachment["kind"]) => invoke<Attachment[]>("pick_attachments", { kind }),
  importDrop: (ticket: string, audioOnly: boolean) => invoke<Attachment[]>("import_drop", { ticket, audioOnly }),
  readCalendar: (ticket?: string) => invoke<string | null>("read_calendar", { ticket }),
  attachment: (id: string) => invoke<Attachment>("attachment_src", { id }),
  exportAttachment: (id: string) => invoke<boolean>("save_attachment", { id }),
  exportNoteMarkdown: (workspace: string, id: string) => invoke<string>("save_note_markdown", { workspace, id }),
  backup: () => invoke<string | null>("create_backup"),
  restore: () => invoke<boolean>("restore_backup"),
  close: (armed: boolean) => invoke<void>("arm_close", { armed }),
  onClose: (callback: () => void) => listen("plumb-close-request", callback),
  onDrop: (callback: (drop: NativeFileDrop) => void) =>
    listen<NativeFileDrop>("plumb-file-drop", ({ payload }) => {
      callback({ ...payload, x: payload.x / window.devicePixelRatio, y: payload.y / window.devicePixelRatio });
    }),
  openExternal: (url: string) => invoke<void>("open_external", { url }),
  async putFile(file: File) {
    const name = new TextEncoder().encode(file.name);
    const bytes = new Uint8Array(4 + name.length + file.size);
    new DataView(bytes.buffer).setUint32(0, name.length, true);
    bytes.set(name, 4);
    bytes.set(new Uint8Array(await file.arrayBuffer()), 4 + name.length);
    return invoke<Attachment>("paste_attachment", bytes);
  },
};

const attachmentPattern = /^\/api\/(images|audio|note-files)\/([a-f0-9-]{36})(?:\/download)?$/i;
export const attachmentId = (href: string) => attachmentPattern.exec(href)?.[2];
export const attachmentHref = (attachment: Attachment) =>
  `/api/${{ image: "images", audio: "audio", file: "note-files" }[attachment.kind]}/${attachment.id}`;

export function attachmentMarkdown(attachment: Attachment): string {
  if (attachment.kind === "file") return formatNoteFileMarkdown(attachment.id, attachment.name);
  const label = attachment.name.replace(/[\\[\]]/g, "\\$&");
  return `${attachment.kind === "image" ? "!" : ""}[${label}](${attachmentHref(attachment)})`;
}

let mediaRoot: Promise<string> | undefined;
export async function attachmentUrl(href: string, kind: Attachment["kind"]): Promise<string> {
  const id = attachmentId(href);
  if (!id) return "";
  const [attachment, root] = await Promise.all([local.attachment(id), (mediaRoot ??= invoke<string>("media_root"))]);
  if (attachment.kind !== kind) return "";
  return convertFileSrc(`${root}/${attachment.filename}`);
}
