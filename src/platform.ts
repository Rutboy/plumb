import { importRecords } from "./lib/transfer";
import { safeImageDimensions, validDimensions } from "./lib/transfer-image";
import { taskSummary } from "./lib/tasks/summary";
import type { AIChange, AISettingsDTO, SpeechChange, SpeechFileCommand, SpeechSettings } from "./lib/ai/types";
import { beginCommit, endCommit } from "./lib/client/chat-fence";
import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { noteProjections, wikiBindingsEqual } from "./autosave";
import {
  renamedWikiTarget,
  rewriteWikiTitle,
  wikiRenameSource,
  wikiTreeSources,
  type TreeEdit,
} from "./lib/connections-rename";
import { formatNoteFileMarkdown } from "./lib/note-files/markdown";
import type {
  CalendarJob,
  CalendarRequest,
  ImportCounts,
  Attachment,
  Bootstrap,
  HistoryPage,
  Language,
  Mutation,
  Note,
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
      if (event.type === "drop" || !(event.target instanceof Element && event.target.closest("[data-chat-files]")))
        event.stopPropagation();
      if (
        event.type !== "drop" ||
        !(event.target instanceof Element) ||
        !event.target.closest(".ProseMirror, [data-calendar-import], [data-note-import], [data-chat-files]")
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

function withReceiptTimeout<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject("receipt_timeout"), 15000);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

async function commitNote(workspace: string, change: SaveNote): Promise<number> {
  try {
    return await withReceiptTimeout(local.mutate<number>(workspace, change));
  } catch (error) {
    if (error === "conflict" || error === "invalid" || error === "missing") throw error;
    // A transport failure can follow COMMIT. Read without triggering repairs.
    const state = await withReceiptTimeout(uncachedSnapshot<Snapshot>(workspace)).catch(() => undefined);
    const note = state?.notes.find((n) => n.id === change.id && !n.deletedAt);
    const canonical = (data: unknown) =>
      JSON.stringify(data, (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
          : value,
      );
    if (
      !note ||
      // An identity-only reorder advances task_epoch without changing text.
      (note.revision !== change.revision + 1 &&
        !(
          change.checklist &&
          change.taskEpoch !== undefined &&
          note.revision === change.revision &&
          note.taskEpoch === change.taskEpoch + 1
        )) ||
      note.title !== change.title ||
      note.markdown !== change.markdown ||
      !wikiBindingsEqual(note.wikiBindings, change.wikiBindings) ||
      (change.checklist && canonical(note.checklist) !== canonical(change.checklist)) ||
      (change.taskEpoch !== undefined && note.taskEpoch !== change.taskEpoch && note.taskEpoch !== change.taskEpoch + 1)
    )
      throw error;
    window.dispatchEvent(new Event("pending-notes-changed"));
    return note.revision;
  }
}

function wikiSnapshot(workspace: string) {
  return withReceiptTimeout(
    uncachedSnapshot<Pick<Snapshot, "notes" | "folders"> & { wikiRenameToken: string }>(workspace, true),
  );
}

/** Rebuild the ordinal patch after a concurrent source write, while retaining the caller's target revision. */
async function saveNote(workspace: string, change: SaveNote, previousTitle: string): Promise<number | WikiRenameSave> {
  if (change.title === previousTitle) return commitNote(workspace, change);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const snapshot = await wikiSnapshot(workspace);
    if (change.expectedWikiToken !== undefined && change.expectedWikiToken !== snapshot.wikiRenameToken)
      throw "conflict";
    const target = snapshot.notes.find(({ id }) => id === change.id);
    if (!target || target.day || target.area === "templates" || target.title === change.title)
      return commitNote(workspace, change);
    if (target.revision !== change.revision || !snapshot.wikiRenameToken) throw "conflict";
    const wikiTarget = renamedWikiTarget(snapshot, target, change.title);
    const markdown = rewriteWikiTitle(change.markdown, change.wikiBindings, change.id, wikiTarget);
    const rewritten = snapshot.notes.flatMap((note) => {
      if (note.id === change.id) return [];
      const source = wikiRenameSource(note, change.id, wikiTarget);
      return source ? [{ note, ...source }] : [];
    });
    try {
      const revision = await commitNote(workspace, {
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

async function commitTree<T>(workspace: string, mutation: TreeEdit) {
  for (let attempt = 0; ; attempt++) {
    const snapshot = await wikiSnapshot(workspace);
    const sources = wikiTreeSources(snapshot, mutation).map(({ id, revision, markdown, edits }) => ({
      id,
      revision,
      edits,
      links: noteProjections(markdown).links,
    }));
    try {
      return await invoke<T>("mutate", {
        workspace,
        mutation: { ...mutation, wikiRename: { token: snapshot.wikiRenameToken, sources } },
      });
    } catch (error) {
      if (error !== "conflict" || attempt >= 2) throw error;
    }
  }
}

let checkedReferences = new Set<string>();
type VersionedSnapshot = Snapshot & { snapshotToken: string; bodyLengths?: number[] };

type TextSnapshot = Pick<VersionedSnapshot, "snapshotToken" | "bodyLengths" | "notes">;

async function uncachedSnapshot<T extends Pick<Snapshot, "notes">>(workspace: string, wikiRename = false): Promise<T> {
  const checked = checkedReferences;
  for (let attempt = 0; ; attempt++) {
    const state = await invoke<T & TextSnapshot>(
      "snapshot",
      wikiRename ? { workspace, wikiRename: true } : { workspace, known: "" },
    );
    if (!state || checked !== checkedReferences) throw Error("conflict");
    try {
      if (state.bodyLengths) await hydrateSnapshot(workspace, state);
      if (checked !== checkedReferences) throw Error("conflict");
      return state;
    } catch (error) {
      if (error !== "conflict" || checked !== checkedReferences || attempt >= 2) throw error;
    }
  }
}

async function hydrateSnapshot(workspace: string, state: TextSnapshot) {
  const lengths = state.bodyLengths;
  if (!lengths) return;
  if (lengths.length !== state.notes.length) throw new Error("snapshot size");
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let index = 0,
    offset = 0;
  while (index < lengths.length) {
    const ranges: [string, number, number][] = [];
    let remaining = 1024 * 1024;
    const start = index;
    while (index < lengths.length && ranges.length < 1024 && remaining > 0) {
      const size = Math.min(lengths[index] - offset, remaining);
      if (!offset) state.notes[index].markdown = "";
      if (size) ranges.push([state.notes[index].id, offset, size]);
      remaining -= size;
      offset += size;
      if (offset === lengths[index]) {
        index++;
        offset = 0;
      }
    }
    if (!ranges.length) continue;
    const bytes = new Uint8Array(
      await invoke<ArrayBuffer>("snapshot_text", { workspace, token: state.snapshotToken, ranges }),
    );
    if (bytes.length !== 1024 * 1024 - remaining) throw new Error("snapshot text");
    let at = 0,
      n = start;
    for (const [, from, size] of ranges) {
      while (!lengths[n]) n++;
      state.notes[n].markdown += decoder.decode(bytes.subarray(at, at + size), { stream: from + size < lengths[n] });
      at += size;
      n++;
    }
  }
  delete state.bodyLengths;
}

// Keep at most the foreground workspace and its last switch destination.
const recent = new Map<string, VersionedSnapshot>();
const reading = new Map<string, Promise<Snapshot>>();
let writeGeneration = 0;
let restoring: Promise<boolean> | undefined;

async function repairReferences(workspace: string, state: Snapshot) {
  const library = checkedReferences;
  const repaired = new Set<string>();
  const replacements: Snapshot["references"] = [];
  const indexed = new Map<string, Set<string>>();
  for (const { noteId, kind, value } of state.references) {
    const current = indexed.get(noteId) ?? new Set<string>();
    current.add(kind + ":" + value);
    indexed.set(noteId, current);
  }
  for (const note of state.notes) {
    if (note.deletedAt) continue;
    const entries = indexed.get(note.id);
    if (!entries && !note.markdown.includes("#") && !note.markdown.includes("[[")) continue;
    const { tags, links } = noteProjections(note.markdown);
    if (
      (entries?.size ?? 0) === tags.length + links.length &&
      tags.every((tag) => entries?.has("tag:" + tag)) &&
      links.every((link) => entries?.has("wiki:" + link))
    )
      continue;
    await local.mutate(workspace, { kind: "repairReferences", id: note.id, revision: note.revision, tags, links });
    if (library !== checkedReferences) throw Error("conflict");
    repaired.add(note.id);
    for (const value of tags) replacements.push({ noteId: note.id, kind: "tag", value });
    for (const value of links) replacements.push({ noteId: note.id, kind: "wiki", value });
  }
  if (repaired.size) state.references = state.references.filter((r) => !repaired.has(r.noteId)).concat(replacements);
  return repaired.size;
}

async function readSnapshot(workspace: string, retain: boolean, attempt = 0): Promise<Snapshot> {
  const checked = checkedReferences;
  const generation = writeGeneration;
  const previous = recent.get(workspace);
  // Rust checks both this connection's writes and changes from other connections.
  const state = await invoke<VersionedSnapshot | null>("snapshot", { workspace, known: previous?.snapshotToken ?? "" });
  if (checked !== checkedReferences) throw Error("conflict");
  // An asynchronous IPC reply can arrive after a newer commit. That commit
  // retired this pending promise, so a fresh request cannot await itself.
  if (generation !== writeGeneration) return local.snapshot(workspace, retain);
  if (state === null) {
    if (!previous) throw Error("missing");
    if (retain) remember(workspace, previous);
    return previous;
  }
  if (state.bodyLengths) {
    try {
      await hydrateSnapshot(workspace, state);
    } catch (error) {
      if (checked !== checkedReferences) throw Error("conflict");
      if (generation !== writeGeneration) return local.snapshot(workspace, retain);
      // A background database write can invalidate the native token before
      // any frontend notification. Avoid rejoining our own pending promise.
      if (error === "conflict" && attempt < 2) return readSnapshot(workspace, retain, attempt + 1);
      throw error;
    }
    if (checked !== checkedReferences) throw Error("conflict");
    if (generation !== writeGeneration) return local.snapshot(workspace, retain);
  }
  if (!checked.has(workspace)) {
    const repairs = await repairReferences(workspace, state);
    if (checked !== checkedReferences) throw Error("conflict");
    if (generation + repairs !== writeGeneration) return local.snapshot(workspace, retain);
    checked.add(workspace);
  }
  const before = previous && new Map(previous.notes.map((note) => [note.id, note]));
  let changed = false;
  for (const note of state.notes) {
    if (!/\[[\t xX-]\]/u.test(note.markdown)) continue;
    const count = taskSummary(note, before?.get(note.id)).length;
    if (count <= (note.checklist?.length ?? 0)) continue;
    await local.mutate(workspace, { kind: "indexChecklist", id: note.id, revision: note.revision, count });
    if (checked !== checkedReferences) throw Error("conflict");
    changed = true;
  }
  // indexChecklist invalidates the pending read. Re-enter through the same
  // generation checks, including when another write races the read-back.
  if (changed) return local.snapshot(workspace, retain);
  if (retain && state.snapshotToken) remember(workspace, state);
  return state;
}

function remember(workspace: string, state: VersionedSnapshot) {
  recent.delete(workspace);
  recent.set(workspace, state);
  if (recent.size > 2) recent.delete(recent.keys().next().value!);
}

// Each line is a separate record. A UTF-8 character, JSON escape or record
// may cross any number of IPC chunks. Never join a selection into one string.
async function readTransfer(session: string, length: number, accept: (row: unknown) => void) {
  let offset = 0,
    pending = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  while (offset < length) {
    const data = await invoke<ArrayBuffer>("read_transfer", { session, offset });
    if (!data.byteLength || data.byteLength > length - offset) throw new Error("transfer size");
    offset += data.byteLength;
    const lines = decoder.decode(data, { stream: offset < length }).split("\n");
    lines[0] = pending + lines[0];
    pending = lines.pop()!;
    for (const line of lines) accept(JSON.parse(line));
  }
  if (pending) throw new Error("incomplete record");
}

async function writeTransfer(session: string, parts: Iterable<string>) {
  let offset = 0,
    buffer = "";
  async function send(end: number) {
    if (end < buffer.length && /[\ud800-\udbff]/.test(buffer[end - 1])) end--;
    offset = await invoke<number>("write_transfer", { session, offset, chunk: buffer.slice(0, end) });
    buffer = buffer.slice(end);
  }
  for (const part of parts) {
    buffer += part;
    while (buffer.length > 256 * 1024) await send(256 * 1024);
  }
  if (buffer) await send(buffer.length);
}

// Raw bodies have their own cursors. Keep only a read-ahead chunk and a
// bounded write buffer while the catalogue stays available for link resolution.
function transferBodies(session: string, operation?: string, projected = false, limit = Infinity) {
  let bytes = new Uint8Array(0),
    start = 0,
    buffer = "",
    sent = 0,
    total = 0;
  const encoder = new TextEncoder();
  async function flush() {
    if (!buffer) return;
    sent = await invoke<number>("write_transfer", { session, body: true, offset: sent, chunk: buffer });
    if (sent !== total) throw new Error("incomplete text write");
    buffer = "";
  }
  return {
    flush,
    limit,
    async read({ offset, length }: import("./lib/transfer").BodyRange) {
      if (length > limit) throw "too_large";
      const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      const parts: string[] = [];
      while (length) {
        if (offset < start || offset >= start + bytes.length) {
          start = offset;
          bytes = new Uint8Array(
            await invoke<ArrayBuffer>("read_transfer", { session, offset, body: true, operation, projected }),
          );
          if (!bytes.length) throw new Error("missing text");
        }
        const at = offset - start;
        const n = Math.min(length, bytes.length - at);
        parts.push(decoder.decode(bytes.subarray(at, at + n), { stream: n < length }));
        offset += n;
        length -= n;
      }
      return parts.join("");
    },
    async write(text: string) {
      const offset = total;
      for (let pos = 0; pos < text.length; ) {
        let end = Math.min(text.length, pos + 128 * 1024);
        if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1])) end--;
        const segment = text.slice(pos, end);
        buffer += segment;
        total += encoder.encode(segment).length;
        if (total - offset > limit) throw "too_large";
        if (buffer.length >= 128 * 1024) await flush();
        pos = end;
      }
      return { offset, length: total - offset };
    },
  };
}

export const MAX_RECORDING_CHUNK_BYTES = 8 * 1024 * 1024;
export type RecordingExtension = "webm" | "m4a" | "ogg";

export type StorageReport = {
  totalBytes: number | null;
  freeBytes: number | null;
  categories: Record<"database" | "media" | "chat" | "other" | "backups", number | null>;
  workspaces: { id: string; name: string; bytes: number | null }[];
  sharedBytes: number | null;
  unassignedBytes: number | null;
  partial: boolean;
  cleanup: {
    totalCount: number | null;
    totalBytes: number | null;
    token: string | null;
    bytes: number | null;
    fileCount: number;
    blocked: string | null;
  };
};
export type CleanupResult = { removedBytes: number; removedFiles: number; skippedFiles: number; failedFiles: number };

export const local = {
  storageReport: () => invoke<StorageReport>("storage_report"),
  cleanupStorage: (token: string) => invoke<CleanupResult | null>("cleanup_storage", { token }),
  transferBodies,
  beginTransfer: (session: string) => invoke<number>("begin_transfer", { session }),
  endTransfer: (session: string, accept?: string) => invoke<void>("end_transfer", { session, accept }),
  transferProgress: (session: string) => invoke<number>("transfer_progress", { session }),
  async validTransferImage(operation: string, id: string, size: number, cancelled: () => boolean) {
    const read = (offset: number, length: number) => {
      if (cancelled()) throw new Error("cancel");
      return invoke<ArrayBuffer>("transfer_image", { operation, id, offset, length });
    };
    let limited = false;
    if (
      !(await safeImageDimensions(size, read, () => {
        limited = true;
      }))
    )
      return limited ? "limited" : false;
    // Large originals have already passed size, container and SHA checks.
    // Leave pixel decoding to the editor on demand, using managed media.
    if (size > 32 * 1024 * 1024) return "onDemand";
    const parts: Blob[] = [];
    for (let offset = 0; offset < size; ) {
      const bytes = await read(offset, Math.min(1024 * 1024, size - offset));
      if (!bytes.byteLength || bytes.byteLength > size - offset) throw new Error("image size");
      parts.push(new Blob([bytes]));
      offset += bytes.byteLength;
    }
    const blob = new Blob(parts);
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      const timeout = setTimeout(() => image.removeAttribute("src"), 30_000);
      try {
        await image.decode();
      } finally {
        clearTimeout(timeout);
      }
      return validDimensions(image.naturalWidth, image.naturalHeight);
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(url);
    }
  },
  async prepareNotes(session: string, folder: boolean, ticket?: string) {
    const length = await invoke<number | null>("prepare_notes", { session, folder, ticket });
    if (length === null) return null;
    let selection: import("./lib/transfer").Selection | undefined;
    await readTransfer(session, length, (row) => {
      if (!selection) selection = { ...(row as Omit<import("./lib/transfer").Selection, "entries">), entries: [] };
      else selection.entries.push(row as import("./lib/transfer").Entry);
    });
    if (!selection) throw new Error("empty selection");
    return selection as import("./lib/transfer").Selection;
  },
  discardNotes: (operation: string) => invoke<void>("discard_notes", { operation }),
  importResult: (operation: string) => invoke<number | null>("import_result", { operation }),
  async commitNotes(
    session: string,
    payload: Awaited<ReturnType<typeof import("./lib/transfer").planImport>>["payload"],
  ) {
    await writeTransfer(session, importRecords(payload));
    return withReceiptTimeout(invoke<number>("commit_notes", { session })).finally(() => {
      writeGeneration++;
      reading.clear();
    });
  },
  async transferSnapshot(session: string, spaces: string[], days?: string[]) {
    const length = await invoke<number>("transfer_snapshot", { session, spaces, days });
    const library: import("./lib/transfer").Library = { spaces: [], assets: [] };
    type TransferSpace = (typeof library.spaces)[number];
    await readTransfer(session, length, (row) => {
      const item = row as TransferSpace | (typeof library.assets)[number] | TransferSpace["notes"][number];
      if ("folders" in item) library.spaces.push({ ...item, notes: [] });
      else if ("filename" in item) library.assets.push(item);
      else library.spaces.at(-1)!.notes.push(item);
    });
    return library;
  },
  async exportNotes(session: string, pkg: Awaited<ReturnType<typeof import("./lib/transfer").exportPackage>>) {
    function* records() {
      yield JSON.stringify([pkg.assets.length, pkg.documents.length]) + "\n";
      for (const asset of pkg.assets) yield JSON.stringify(asset) + "\n";
      for (const [i, [path]] of pkg.documents.entries()) yield JSON.stringify([path, pkg.ranges[i]]) + "\n";
    }
    await writeTransfer(session, records());
    return invoke<string>("export_notes", { session });
  },
  savePdf: (title: string, bytes: string) => invoke<string>("save_pdf", { title, bytes }),
  bootstrap: () => invoke<Bootstrap>("bootstrap", { language: systemLanguage() }),
  snapshot(workspace: string, retain = true): Promise<Snapshot> {
    if (restoring) return restoring.then(() => local.snapshot(workspace, retain));
    const pending = reading.get(workspace);
    if (pending) return pending;
    const request = readSnapshot(workspace, retain).finally(() => {
      if (reading.get(workspace) === request) reading.delete(workspace);
    });
    reading.set(workspace, request);
    return request;
  },
  async mutate<T = void>(workspace: string, mutation: Mutation) {
    // Moves and shared calendars can invalidate several workspaces at once.
    reading.clear();
    const { summaryRun, ...save } = mutation.kind === "saveNote" ? mutation : { summaryRun: undefined };
    const result = await (mutation.kind === "folder" ||
    ((mutation.kind === "moveNote" || mutation.kind === "moveFolder") &&
      (!mutation.destination || mutation.destination === workspace))
      ? commitTree<T>(workspace, mutation)
      : invoke<T>("mutate", summaryRun ? { workspace, mutation: save, summary: summaryRun } : { workspace, mutation })
    ).finally(() => {
      writeGeneration++;
      reading.clear();
    });
    // KakDela's search listens for confirmed content and location changes.
    // In Plumb the SQLite commit replaces the replica/outbox notification.
    switch (mutation.kind) {
      case "saveNote":
      case "keepSaved":
      case "checklistChange":
      case "mergeJournal":
        window.dispatchEvent(new Event("pending-notes-changed"));
        break;
      case "recoverDraft":
      case "saveChatNote":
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
  wikiSnapshot,
  async recoverCopy(workspace: string, id: string, { title, markdown }: Pick<Note, "title" | "markdown">) {
    return withReceiptTimeout(
      local.mutate(workspace, { kind: "recoverDraft", id, title, markdown, ...noteProjections(markdown) }),
    );
  },
  async keepSaved(workspace: string, stored: Note, change: Extract<Mutation, { kind: "keepSaved" }>): Promise<number> {
    try {
      return await withReceiptTimeout(local.mutate<number>(workspace, change));
    } catch (error) {
      if (error === "conflict" || error === "invalid" || error === "missing") throw error;
      const note = await local.readVersion(workspace, stored.id);
      if (
        !note ||
        note.revision !== stored.revision + 2 ||
        note.taskEpoch !== stored.taskEpoch ||
        note.markdown !== stored.markdown ||
        note.title !== stored.title ||
        !wikiBindingsEqual(note.wikiBindings, stored.wikiBindings)
      )
        throw error;
      const rejected = await withReceiptTimeout(local.historySnapshot(workspace, stored.id, stored.revision + 1));
      if (
        rejected.title !== change.title ||
        rejected.markdown !== change.markdown ||
        !wikiBindingsEqual(rejected.wikiBindings, change.wikiBindings)
      )
        throw error;
      return note.revision;
    }
  },
  // Bypass snapshot reuse and repair writes while comparing two versions.
  async readVersion(workspace: string, id: string) {
    const snapshot = await withReceiptTimeout(uncachedSnapshot<Snapshot>(workspace));
    return snapshot.notes.find((n) => n.id === id && !n.deletedAt);
  },
  search: (workspace: string, query: string) => invoke<string[]>("search", { workspace, query }),
  historyPage: (workspace: string, id: string, before: number | null) =>
    invoke<HistoryPage>("history", { workspace, id, request: { kind: "page", before } }),
  historySnapshot: (workspace: string, id: string, revision: number) =>
    invoke<Version>("history", { workspace, id, request: { kind: "snapshot", revision } }),
  beginRecording: (extension: RecordingExtension) => invoke<string>("begin_recording", { extension }),
  async appendRecording(id: string, sequence: number, chunk: Blob) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw "invalid";
    if (!Number.isInteger(sequence) || sequence < 0 || sequence > 0xffffffff) throw "invalid";
    if (!chunk.size) throw "audio_invalid";
    if (chunk.size > MAX_RECORDING_CHUNK_BYTES) throw "too_large";
    const bytes = new Uint8Array(40 + chunk.size);
    bytes.set(new TextEncoder().encode(id));
    new DataView(bytes.buffer).setUint32(36, sequence, true);
    bytes.set(new Uint8Array(await chunk.arrayBuffer()), 40);
    await invoke<void>("append_recording", bytes);
  },
  saveRecording: (id: string) => invoke<Attachment>("save_recording", { id }),
  downloadRecording: (id: string) => invoke<boolean>("download_recording", { id }),
  discardRecording: (id: string) => invoke<void>("discard_recording", { id }),
  pickAttachments: (kind: "audio", operation: string) => invoke<Attachment[]>("pick_attachments", { kind, operation }),
  importDrop: (
    ...[ticket, audioOnly, operation]:
      | [ticket: string, audioOnly: false]
      | [ticket: string, audioOnly: true, operation: string]
  ) => invoke<Attachment[]>("import_drop", { ticket, audioOnly, operation }),
  cancelAudioImport: (operation: string) => invoke<void>("cancel_audio_import", { operation }),
  calendarAccounts: (workspace: string, request: import("./lib/calendar/types").CalendarAccountRequest) =>
    invoke<import("./lib/calendar/types").CalendarSettingsDTO | { problem: string }>("calendar_accounts", {
      workspace,
      request,
    }),
  calendarWrite: (workspace: string, intent: import("./lib/calendar/types").DavIntent) =>
    invoke<import("./lib/calendar/types").DavResult>("calendar_accounts", {
      workspace,
      request: { kind: "write", intent },
    }).finally(() => {
      writeGeneration++;
      reading.clear();
    }),
  calendarReceipt: (workspace: string, intent: import("./lib/calendar/types").DavIntent) =>
    invoke<import("./lib/calendar/types").DavResult>("calendar_accounts", {
      workspace,
      request: { kind: "receipt", intent },
    }),
  calendarCoverage: (workspace: string, from: string, to: string) =>
    invoke<boolean>("calendar_accounts", { workspace, request: { kind: "range", from, to } }),
  readCalendar: (workspace: string, id: string, zone: string, ticket?: string) =>
    invoke<CalendarJob | null>("read_calendar", { workspace, id, zone, ticket }),
  calendarJob: (workspace: string, request: CalendarRequest) =>
    invoke<CalendarJob | null>("calendar_import", { workspace, request }).finally(() => {
      if (request.kind === "publish") {
        writeGeneration++;
        reading.clear();
      }
    }),
  checkCalendar: (workspace: string, id: string, target: string) =>
    invoke<ImportCounts>("calendar_import", { workspace, request: { kind: "check", id, target } }),
  expandCalendar: (workspace: string, from: string, to: string, zone: string, after?: string) =>
    invoke<{ complete: boolean; changed: boolean; stamp: string; after?: string }>("calendar_import", {
      workspace,
      request: { kind: "range", from, to, zone, after },
    }).finally(() => {
      writeGeneration++;
      reading.clear();
    }),
  attachment: (id: string) => invoke<Attachment>("attachment_src", { id }),
  exportAttachment: (id: string) => invoke<boolean>("save_attachment", { id }),
  exportNoteMarkdown: (workspace: string, id: string) => invoke<string>("save_note_markdown", { workspace, id }),
  backup: () => invoke<string | null>("create_backup"),
  async restore() {
    if (restoring) return restoring;
    // A replacement may reuse both note IDs and revisions. Retire old
    // projection repairs before handing control to the native restore dialog.
    reading.clear();
    recent.clear();
    checkedReferences = new Set();
    restoring = invoke<boolean>("restore_backup").finally(() => {
      restoring = undefined;
    });
    return restoring;
  },
  close: (armed: boolean) => invoke<void>("arm_close", { armed }),
  onCalendars: (callback: () => void) =>
    listen("plumb-calendars", () => {
      writeGeneration++;
      reading.clear();
      callback();
    }),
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
  if (
    kind === "image" &&
    !(await safeImageDimensions(attachment.size, (offset, length) =>
      invoke<ArrayBuffer>("transfer_image", { id, offset, length }),
    ))
  )
    return "";
  return convertFileSrc(`${root}/${attachment.filename}`);
}

export async function saveChatNote(workspace: string, mutation: Extract<Mutation, { kind: "saveChatNote" }>) {
  try {
    await withReceiptTimeout(local.mutate(workspace, mutation));
  } catch (error) {
    if (error === "invalid" || error === "conflict") throw error;
    const state = await withReceiptTimeout(uncachedSnapshot<Snapshot>(workspace));
    const saved = state.notes.find((n) => n.id === mutation.id && !n.deletedAt);
    if (
      !saved ||
      saved.title !== mutation.title ||
      saved.markdown !== mutation.markdown ||
      saved.folderId !== mutation.folderId
    )
      throw error;
  }
}

export function chatRequest<C extends import("./lib/client/ai-chat").ChatCommand>(command: C) {
  const events = command.kind === "send" ? new Channel<import("./lib/client/chat-projection").Projection>() : undefined;
  if (events)
    events.onmessage = async (request) => {
      if (request.kind === "done") {
        if (request.run && command.kind === "send" && request.run === command.run) {
          writeGeneration++;
          reading.clear();
          window.dispatchEvent(new CustomEvent("chat-commit", { detail: request.run }));
          endCommit(request.run);
        }
        return;
      }
      const value =
        request.kind === "commit"
          ? beginCommit(request.run)
          : await import("./lib/client/chat-projection").then((m) => m.project(request)).catch(() => null);
      await invoke("chat", { command: { kind: "projection", ticket: request.ticket, value } }).catch(() => {});
    };
  const result = invoke<import("./lib/client/ai-chat").ChatResult<C>>("chat", { command, events });
  if (command.kind === "action")
    return result.finally(() => {
      writeGeneration++;
      reading.clear();
    });
  return command.kind === "memory" || command.kind === "send" || command.kind === "prepare" || command.kind === "lookup"
    ? withReceiptTimeout(result)
    : result;
}
export const aiPlatform = {
  audioJob: (command: import("./lib/editor/kakdela-editor").AudioCommand) =>
    invoke<import("./lib/editor/kakdela-editor").AudioJobs>("audio_job", { command }),
  audioRecovery: (note: string) =>
    invoke<{ asset: string; occurrence: string; status: string }[]>("audio_recovery", { note }),
  speech: (id: string, bytes: Uint8Array, expected?: Pick<SpeechSettings, "provider" | "language">) =>
    invoke<string>("ai_speech", bytes, {
      headers: {
        "x-operation": id,
        ...(expected?.provider && { "x-speech-provider": expected.provider }),
        ...(expected?.provider === "TINYASR" && { "x-speech-language": expected.language }),
      },
    }),
  speechSettings: () => invoke<SpeechSettings>("speech_settings"),
  speechConfigure: (change: SpeechChange) => invoke<SpeechSettings>("speech_configure", { change }),
  speechModel: (action: "install" | "cancel" | "remove") => invoke<SpeechSettings>("speech_model", { action }),
  speechFile: (command: SpeechFileCommand) =>
    invoke<import("./lib/editor/kakdela-editor").AudioJob | null>("speech_file", { command }),
  prepare: () => invoke<string>("ai_prepare"),
  settings: () => invoke<AISettingsDTO>("ai_settings"),
  configure: (change: AIChange) => invoke<AISettingsDTO>("ai_configure", { change }),
  editorText(operation: { id: string; instruction: string; text: string }, onDelta: (value: string | null) => void) {
    const events = new Channel<string | null>();
    events.onmessage = onDelta;
    return invoke<void>("ai_editor_text", { operation, events });
  },
  cancel: (id: string) => invoke<void>("ai_cancel", { id }),
};
