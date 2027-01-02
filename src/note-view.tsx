import { createPortal } from "react-dom";
import { useJournalController } from "./components/journal/shared/journal-controller";
import { editorText } from "./i18n";
import { AccessOffer } from "./components/ai/access-offer";
import { aiMessage, streamEditorAIOperation, transcribeEditorSpeech } from "./lib/client/editor-ai";
import { TaskActionDialog, type TaskDialogAction } from "./components/task-action-dialog";
import { checklist, reconcileChecklist, loadTask, mutateTask } from "./lib/client/tasks";
import type { EditorTaskBinding, EditorTaskTarget, EditorTaskAction } from "./lib/editor/kakdela-editor";
import type { TaskItem } from "./lib/task-contract";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { editorViewCtx, parserCtx } from "@milkdown/kit/core";
import { Check, CircleAlert, LoaderCircle, Lock } from "lucide-react";
import { toast } from "sonner";
import { recoveryWriter } from "./recovery";
import { NoteConflictDialog } from "./components/note-conflict-dialog";
import { noteProjections, Autosave, wikiBindingsEqual, type SaveStatus } from "./autosave";
import { dateFormat, Modal } from "./components";
import { localizedError, tFor } from "./i18n";
import { normalizePastedHtml } from "./components/clipboard-normalization";
import type { MarkdownEditorRuntime } from "./components/markdown-editor";
import { NoteContentEditor } from "./components/note-content-editor";
import { Button } from "./components/ui/button";
import { Skeleton } from "./components/ui/skeleton";
import {
  type AudioBlockSession,
  dropIntoAudioBlock,
  KakDelaEditor,
  type KakDelaEditorExperience,
  type KakDelaEditorImageOptions,
} from "./lib/editor/kakdela-editor";
import { conflictWikiMarkdown, resolveAuthoredWikiBindings, rewriteWikiTitle } from "./lib/connections-rename";
import { dateKeySchema, parseDateKey } from "./lib/date";
import { readAutoDateLinksPreference } from "./lib/editor/editor-preferences";
import { prepareMarkdownForMilkdown } from "./lib/editor/markdown-compat";
import {
  applyExternalMarkdown,
  clearStoredMarksAtTextblockEnd,
  configureReliableImageBlockSchema,
  configureReliableImageClipboardSchema,
  createReliableMarkdownListener,
  replaceMarkdownDiscardingLocalDraft,
  type MarkdownPersistenceController,
} from "./lib/editor/milkdown-reliability";
import {
  captureNativeDrop,
  finishNativeDrop,
  nativeDropTracking,
  trackNativeDrop,
} from "./lib/editor/native-file-drop";
import { createInternalNoteLinkSupport } from "./lib/editor/date-link-plugin";
import { createCaretVisibilityPlugin, createMobileFocusPlugin } from "./lib/editor/product-plugins";
import { mentionSuggestions } from "./lib/client/note-search";
import { availableWikiTarget, localWikiTargets, type WikiNoteTarget } from "./lib/editor/wiki-note-targets";
import type { NoteFileResponse } from "./lib/note-files/contract";
import { findWikiLinks, normalizeWikiLinkTarget } from "./lib/wiki-links";
import type { MediaTransfer } from "./lib/editor/kakdela-editor/media-transfer";
import { useNoteMedia, type NoteMediaStatus } from "./lib/editor/background-media";
import { safeSummaryInsertion, findSummaryAudioBlock } from "./lib/audio/summary-markdown";
import { aiPlatform } from "./platform";
import { AudioRecovery } from "./audio-recovery";
import { createLocalAudio } from "./local-audio";
import { attachmentHref, attachmentUrl, local, type NativeFileDrop } from "./platform";
import type { ChecklistEntry, Folder, Language, Note, Reference, Snapshot, Version, WikiBinding } from "./model";
import { captureNote, renderPdf } from "./lib/client/note-pdf";
import { NoteHeader, RegularNoteHeader } from "./note-header";
import { NoteActionsMenu } from "./note-actions-menu";
import { NoteConnectionsDialog, connectionExcerpt } from "./note-connections-dialog";
import { NoteHistoryDialog } from "./note-history-dialog";
import { NoteDeleteConfirmation } from "./note-delete-confirmation";
import "./note-view.css";

type Props = {
  note: Note;
  workspace: string;
  language: Language;
  notes: Note[];
  references: Reference[];
  folders: Folder[];
  draft?: boolean;
  paused?: boolean;
  audioEntry?: boolean;
  focusTask?: string | null;
  onTaskChanged?(): Promise<void>;
  focusTitle?: boolean;
  onTitleFocusConsumed?(): void;
  ensureNote?: () => Promise<string>;
  journalOverview?: ReactNode;
  onBack?: () => void;
  guard: RefObject<((purpose?: "navigation") => Promise<boolean>) | undefined>;
  dropFiles: RefObject<((drop: NativeFileDrop) => void) | undefined>;
  onSaved(note: Note, sources?: Note[]): void;
  onRecovered(note: Note, next: Snapshot): void;
  onOpen(id: string, ordinal?: number): void;
  referenceToFocus?: { ordinal: number };
  onOpenDay(day: string): void;
  onCreateWikiNote(title: string, folderId: string | null): Promise<string | undefined>;
  onSymbol(query: string): void;
  onInternalLink(href: string): void;
  onAction(action: "trash" | "restore" | "delete"): Promise<boolean>;
  onError(error: unknown): void;
};

export function NoteView(props: Props) {
  useEffect(() => {
    if (props.paused || !props.focusTitle) return;
    const frame = requestAnimationFrame(() => {
      const field = document.getElementById("regular-note-title-" + props.note.id);
      if (field) {
        field.focus({ preventScroll: true });
        props.onTitleFocusConsumed?.();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [props.paused, props.focusTitle, props.note.id, props.onTitleFocusConsumed]);

  const { note, language, workspace } = props;
  const t = tFor(language);
  const media = useNoteMedia();
  const latest = useRef(props);
  latest.current = props;
  const [title, setTitle] = useState(note.title);
  const [markdown, setMarkdown] = useState(note.markdown);
  const [storageStatus, setStorageStatus] = useState<SaveStatus>("saved");
  const audioDismissed = useRef(false);
  const [audioDismissFailed, setAudioDismissFailed] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [generation, setGeneration] = useState(0);
  const journal = useJournalController();
  function dismissAudioEntry() {
    if (media?.paused() || !latest.current.note.audioEntryPending || audioDismissed.current) return;
    audioDismissed.current = true;
    setAudioDismissFailed(false);
    void journal.mutate({ kind: "dismissAudioEntry", id: note.id }).catch(() => {
      audioDismissed.current = false;
      setAudioDismissFailed(true);
    });
  }
  const [aiSurface, setAISurface] = useState<HTMLElement | null>(null);
  const [aiError, setAIError] = useState<ReturnType<typeof aiMessage>>();
  const openAISettings = () => {
    setAIError(undefined);
    journal.openAISettings();
  };
  const [editorState, setEditorState] = useState<"loading" | "ready" | "error">("loading");
  const [historyId, setHistoryId] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [wikiChoices, setWikiChoices] = useState<{
    matches: WikiNoteTarget[];
    source?: { ordinal: number; target: string };
  }>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const actionTrigger = useRef<HTMLButtonElement>(null);
  const editor = useRef<KakDelaEditor | undefined>(undefined);
  const editorRuntime = useRef<MarkdownEditorRuntime | undefined>(undefined);
  const cancelRenamePatch = useRef<(() => void) | undefined>(undefined);
  const transfers = useRef(new Set<MediaTransfer>());
  const recordings = useRef(new Set<AudioBlockSession>());
  const audioImports = useRef(new Set<AudioBlockSession>());
  const importingDrop = useRef(false);
  const creatingWiki = useRef(false);
  const wikiBindings = useRef<WikiBinding[]>(note.wikiBindings ?? []);
  const availableTargets = useMemo(
    () => new Set(props.notes.filter(availableWikiTarget).map((n) => n.id)),
    [props.notes],
  );
  const availableTargetsRef = useRef(availableTargets);
  useEffect(() => {
    const previous = availableTargetsRef.current;
    availableTargetsRef.current = availableTargets;
    if (wikiBindings.current.some(({ targetId }) => previous.has(targetId) !== availableTargets.has(targetId))) {
      editor.current?.retireAI();
      editor.current?.connectionControl.refreshBindings();
    }
  }, [availableTargets]);
  const savedContent = useRef({ title: note.title, markdown: note.markdown, wikiBindings: note.wikiBindings });
  const restoringHistory = useRef<"preparing" | "applying" | undefined>(undefined);
  const [source] = useState(() => ({ id: note.id, ensureNote: props.ensureNote }));
  const savedId = useRef<string | undefined>(props.draft ? undefined : source.id);
  const taskSource = useRef(note);
  const detachedTasks = useRef(new Map<string, ChecklistEntry>());
  const taskBindings = useRef<EditorTaskBinding[]>(checklist(note).map((m, ordinal) => ({ id: m.id, ordinal })));
  const taskPending = useRef(false);
  const [taskBusy, setTaskBusy] = useState(false);
  const performAction: typeof mutateTask = async (task, action, requestId) => {
    if (taskPending.current) throw Error("conflict");
    editor.current?.retireAI();
    taskPending.current = true;
    setTaskBusy(true);
    try {
      if (!(await flush())) throw Error("conflict");
      const result = await mutateTask(task, action, requestId);
      if (editor.current) await latest.current.onTaskChanged?.();
      return result;
    } finally {
      taskPending.current = false;
      setTaskBusy(false);
    }
  };
  const [taskDialog, setTaskDialog] = useState<{ task: TaskItem; action: TaskDialogAction }>();
  async function onTaskAction(action: EditorTaskAction, target: EditorTaskTarget) {
    if ((action === "reopen" && target.status === "OPEN") || (action === "complete" && target.status !== "OPEN"))
      return;
    if (taskPending.current) return;
    try {
      if (!(await flush())) return;
      const { task } = await loadTask(target.id, undefined, { spaceId: workspace, noteId: savedId.current ?? note.id });
      if (action === "complete") {
        await performAction(task, { action: "status", status: "DONE" });
      } else setTaskDialog({ task, action });
    } catch (e) {
      latest.current.onError(e);
    }
  }
  const applyingSummary = useRef(false);
  const receipt = useRef<{ run: string; markdown: string } | null>(null);
  const [pendingDraft] = useState(() => recoveryWriter(workspace, note.id));
  const [conflict, setConflict] = useState(false);
  const mediaSaveConflict = useRef<"changed" | "stale" | undefined>(undefined);
  const failedMediaSaves = useRef(new Set<(status: NoteMediaStatus) => void>());
  const recoveringMedia = useRef(false);
  function finishMediaSaves(phase: "done" | "copy" | "history") {
    const pending = [...failedMediaSaves.current];
    failedMediaSaves.current.clear();
    pending.forEach((update) => update({ phase }));
  }
  function pauseForConflict(reason: NonNullable<typeof mediaSaveConflict.current>) {
    session.pauseForConflict();
    mediaSaveConflict.current = reason;
    setConflict(true);
  }
  const [session] = useState<Autosave>(
    () =>
      new Autosave(
        note.id,
        note,
        async (change, previousTitle, taskIds) => {
          if (!savedId.current) {
            const created = (await source.ensureNote?.()) ?? source.id;
            if (created !== source.id) {
              // A daily note may already exist under another identity.
              // The draft must never inherit that note's write authority.
              pauseForConflict("changed");
              throw Error("conflict");
            }
            savedId.current = source.id;
          }
          const metadata = reconcileChecklist(
            taskSource.current,
            change.markdown,
            restoringHistory.current === "applying" ? undefined : taskIds?.map((id, ordinal) => ({ id, ordinal })),
            detachedTasks.current,
          );
          const taskEpoch = taskSource.current.taskEpoch ?? 0;
          const pending = receipt.current;
          const summaryRun = pending?.markdown === change.markdown ? pending.run : undefined;
          const id = savedId.current;
          const result = await local
            .saveNote(
              workspace,
              { ...change, summaryRun, id: savedId.current, checklist: metadata, taskEpoch },
              previousTitle,
            )
            .catch(async (error: unknown) => {
              // CAS also guards rename sources and audio receipts. Only a
              // divergent target is a note conflict. Busy/transport failures
              // retain the normal retry path.
              if ((error === "conflict" || error === "missing") && restoringHistory.current !== "applying") {
                const stored = await local.readVersion(workspace, id);
                if (
                  !stored ||
                  stored.deletedAt ||
                  stored.revision !== change.revision ||
                  (stored.taskEpoch ?? 0) !== taskEpoch
                ) {
                  pauseForConflict(!stored || stored.deletedAt ? "changed" : "stale");
                }
              }
              throw error;
            });
          if (receipt.current === pending) receipt.current = null;
          const changed = JSON.stringify(metadata) !== JSON.stringify(taskSource.current.checklist ?? []);
          if (changed) {
            for (const item of checklist(taskSource.current)) detachedTasks.current.set(item.id, item);
            for (const item of metadata) detachedTasks.current.delete(item.id);
          }
          taskSource.current = {
            ...taskSource.current,
            markdown: typeof result === "number" ? change.markdown : result.markdown,
            checklist: metadata,
            taskEpoch: taskEpoch + Number(changed),
          };
          return result;
        },
        setStorageStatus,
        (draft, revision, rename, current) => {
          savedContent.current = { title: draft.title, markdown: draft.markdown, wikiBindings: draft.wikiBindings };
          if (rename && current && restoringHistory.current !== "applying") {
            applyRenamedMarkdown(current.markdown, rename.wikiTarget);
          }
          const saved = {
            ...latest.current.note,
            ...draft,
            audioEntryPending: latest.current.note.audioEntryPending && !audioDismissed.current,
            checklist: taskSource.current.checklist,
            taskEpoch: taskSource.current.taskEpoch,
            id: source.id,
            revision,
            updatedAt: new Date().toISOString(),
          };
          if (media?.paused()) notifyMediaSaved(saved.id);
          else latest.current.onSaved(saved, rename?.sources);
          if (
            !mediaSaveConflict.current &&
            !editorRuntime.current?.persistence.dirtySinceEmit &&
            (current ?? draft) === session.currentDraft
          )
            finishMediaSaves("done");
        },
        pendingDraft,
      ),
  );
  const readonly = Boolean(note.deletedAt);
  const initialMarkdown = useRef(markdown);
  const changeMarkdown = (value: string) => {
    if (initialMarkdown.current === value) return;
    const { notes, folders, note: currentNote } = latest.current;
    const bindings =
      currentNote.area === "templates"
        ? wikiBindings.current
        : resolveAuthoredWikiBindings(value, wikiBindings.current, { notes, folders });
    const hydrate = bindings !== wikiBindings.current;
    wikiBindings.current = bindings;
    initialMarkdown.current = value;
    setMarkdown(value);
    session.change(
      { markdown: value, wikiBindings: bindings },
      taskBindings.current.map((b) => b.id),
    );
    if (hydrate) {
      const current = editor.current;
      queueMicrotask(() => {
        if (editor.current === current && initialMarkdown.current === value)
          current?.connectionControl.refreshBindings();
      });
    }
  };

  function applyVersion(version: Note, expected?: typeof session.currentDraft) {
    const runtime = editorRuntime.current;
    if (
      runtime?.persistence.dirtySinceEmit ||
      runtime?.instance.editor.action((ctx) => ctx.get(editorViewCtx).composing)
    )
      return false;
    if (!session.acceptVersion(version, expected)) return false;
    cancelRenamePatch.current?.();
    runtime?.instance.retireAI();
    savedContent.current = { title: version.title, markdown: version.markdown, wikiBindings: version.wikiBindings };
    taskSource.current = version;
    taskBindings.current = checklist(version).map(({ id }, ordinal) => ({ id, ordinal }));
    wikiBindings.current = version.wikiBindings ?? [];
    setTitle(version.title);
    initialMarkdown.current = version.markdown;
    setMarkdown(version.markdown);
    if (!expected && runtime) {
      applyExternalMarkdown(runtime.instance.editor, runtime.persistence, version.markdown);
      runtime.instance.connectionControl.refreshBindings();
      runtime.instance.taskControl.refreshBindings({ getBindings: () => taskBindings.current });
    } else setGeneration((v) => v + 1);
    return true;
  }
  useEffect(() => {
    // Tree changes can checkpoint this open source. Input received
    // during the transaction stays queued against its original revision.
    if (!restoringHistory.current && note.id === (savedId.current ?? taskSource.current.id)) applyVersion(note);
  }, [note]);

  function notifyMediaSaved(id: string) {
    window.dispatchEvent(new CustomEvent("plumb-media-saved", { detail: { workspace, id } }));
  }

  async function resolveConflict(stored: Note | undefined, keepLocal: boolean, fromMediaStatus = false) {
    const draft = session.currentDraft;
    const localBindings = taskBindings.current;
    if (!stored) {
      if (!keepLocal) throw Error("missing");
      const id = pendingDraft(draft)!;
      await local.recoverCopy(workspace, id, draft);
      const next = await local.snapshot(workspace);
      const copy = next.notes.find((n) => n.id === id && !n.deletedAt);
      if (!copy || copy.title !== draft.title || copy.markdown !== draft.markdown || !applyVersion(copy, draft))
        throw Error("conflict");
      mediaSaveConflict.current = undefined;
      setConflict(false);
      finishMediaSaves("copy");
      if (fromMediaStatus || media?.paused()) notifyMediaSaved(copy.id);
      else latest.current.onRecovered(copy, next);
      return;
    }
    const { id, revision } = stored;
    const taskEpoch = stored.taskEpoch ?? 0;
    let selected: Note;
    let sources: Note[] | undefined;
    if (keepLocal) {
      // Prefer current scheduling for surviving identities, never a sibling
      // at the same ordinal. Preserve locally cut entries if restored.
      const fallback = new Map(detachedTasks.current);
      for (const entry of checklist(taskSource.current)) fallback.set(entry.id, entry);
      const snapshot = await local.wikiSnapshot(workspace);
      const occupied = new Set(
        snapshot.notes.filter((n) => n.id !== id).flatMap((n) => checklist(n).map((item) => item.id)),
      );
      const bindings = localBindings.map((b) => (occupied.has(b.id) ? { ...b, id: crypto.randomUUID() } : b));
      if (draft !== session.currentDraft || editorRuntime.current?.persistence.dirtySinceEmit) throw Error("conflict");
      const markdown = conflictWikiMarkdown(savedContent.current, draft, stored, snapshot);
      const metadata = reconcileChecklist(stored, markdown, bindings, fallback);
      const result = await local.saveNote(
        workspace,
        {
          kind: "saveNote",
          id,
          revision,
          taskEpoch,
          ...draft,
          markdown,
          expectedWikiToken: draft.wikiBindings?.length ? snapshot.wikiRenameToken : undefined,
          checklist: metadata,
          ...noteProjections(markdown),
        },
        stored.title,
      );
      selected = {
        ...stored,
        ...draft,
        revision: typeof result === "number" ? result : result.revision,
        markdown: typeof result === "number" ? markdown : result.markdown,
        checklist: metadata,
        taskEpoch: taskEpoch + Number(JSON.stringify(metadata) !== JSON.stringify(checklist(stored))),
        updatedAt: new Date().toISOString(),
      };
      if (typeof result !== "number") sources = result.sources;
    } else {
      const current = await local.keepSaved(workspace, stored, {
        kind: "keepSaved",
        id,
        revision,
        taskEpoch,
        ...draft,
        wikiBindings: draft.wikiBindings ?? [],
      });
      selected = { ...stored, revision: current };
    }
    if (!applyVersion(selected, draft)) throw Error("conflict");
    detachedTasks.current.clear();
    receipt.current = null;
    mediaSaveConflict.current = undefined;
    setConflict(false);
    finishMediaSaves(keepLocal ? "done" : "history");
    if (media?.paused()) notifyMediaSaved(selected.id);
    else latest.current.onSaved(selected, sources);
  }

  function applyRenamedMarkdown(markdown: string, wikiTarget: string) {
    cancelRenamePatch.current?.();
    const runtime = editorRuntime.current;
    if (!runtime) {
      initialMarkdown.current = markdown;
      setMarkdown(markdown);
      return;
    }
    const { instance, persistence } = runtime;
    if (markdown === initialMarkdown.current && !persistence.dirtySinceEmit) return;

    const view = instance.editor.action((ctx) => ctx.get(editorViewCtx));
    const localRevision = persistence.localRevision;
    const apply = () => {
      if (editorRuntime.current !== runtime) return;
      // Rebase the original wiki-target rewrite on input that arrived after the save started.
      const newerInput = persistence.dirtySinceEmit || localRevision !== persistence.localRevision;
      if (newerInput) runtime.flush(true);
      if (persistence.dirtySinceEmit) return;
      const next = newerInput
        ? rewriteWikiTitle(initialMarkdown.current, wikiBindings.current, savedId.current ?? note.id, wikiTarget)
        : markdown;
      instance.retireAI();
      applyExternalMarkdown(instance.editor, persistence, next);
      instance.connectionControl.refreshBindings();
      if (newerInput) changeMarkdown(next);
      else {
        initialMarkdown.current = next;
        setMarkdown(next);
      }
    };
    if (!view.composing) {
      apply();
      return;
    }
    // Let ProseMirror commit the IME turn before reading the draft again.
    let active = true;
    const complete = () =>
      queueMicrotask(() => {
        if (active) apply();
      });
    view.dom.addEventListener("compositionend", complete, { once: true });
    cancelRenamePatch.current = () => {
      active = false;
      view.dom.removeEventListener("compositionend", complete);
    };
  }

  function openWikiCandidate(id: string, source?: { ordinal: number; target: string }) {
    const current = latest.current;
    if (source && !readonly && !editor.current?.connectionControl.bindWikiTarget(source.ordinal, source.target, id)) {
      current.onError("conflict");
      return;
    }
    current.onOpen(id);
  }

  async function createWikiCandidate(
    destination: { title: string; folderId: string | null },
    source: { ordinal: number; target: string },
  ) {
    const currentEditor = editor.current;
    if (!currentEditor || creatingWiki.current) return;
    const currentDocument = currentEditor.editor.action((ctx) => ctx.get(editorViewCtx).state.doc);
    creatingWiki.current = true;
    try {
      const id = await latest.current.onCreateWikiNote(destination.title, destination.folderId);
      if (!id || editor.current !== currentEditor) return;
      if (currentEditor.editor.action((ctx) => ctx.get(editorViewCtx).state.doc) !== currentDocument) {
        latest.current.onError("conflict");
        return;
      }
      openWikiCandidate(id, source);
    } finally {
      creatingWiki.current = false;
    }
  }

  function mediaBlocks(purpose?: "navigation") {
    const park = Boolean(media && purpose === "navigation");
    if ([...recordings.current].some((audio) => !park || audio.getSnapshot().phase !== "importing")) return true;
    return (
      !park &&
      (Boolean(audioImports.current.size) ||
        importingDrop.current ||
        [...transfers.current].some(
          (transfer) =>
            transfer.transportPending ||
            transfer.state === "uploading" ||
            transfer.state === "idle" ||
            transfer.state === "ready",
        ))
    );
  }

  async function flush(purpose?: "navigation"): Promise<boolean> {
    if (mediaBlocks(purpose)) {
      latest.current.onError("busy_media");
      return false;
    }
    // Input can arrive while a previous IPC write is outstanding, before
    // Milkdown's next scheduled serialization. Recheck before leaving.
    const runtime = editorRuntime.current;
    if (runtime?.instance.editor.action((ctx) => ctx.get(editorViewCtx).composing)) return false;
    runtime?.flush(true);
    if (runtime?.persistence.dirtySinceEmit || !(await session.flush())) return false;
    if (runtime?.persistence.dirtySinceEmit || mediaBlocks(purpose)) return flush(purpose);
    return true;
  }

  async function saveMedia(update: (status: NoteMediaStatus) => void) {
    update({ phase: "saving" });
    // Transfer notifications may be dispatched while ProseMirror is applying
    // a transaction. Serialize only after its document has been installed.
    await Promise.resolve();
    const runtime = editorRuntime.current;
    if (!runtime) {
      update({ phase: "changed" });
      return;
    }
    const saved = await Promise.resolve()
      .then(() => {
        if (runtime.instance.editor.action((ctx) => ctx.get(editorViewCtx).composing)) return false;
        runtime.flush(true);
        return !runtime.persistence.dirtySinceEmit && session.flush();
      })
      .catch(() => false);
    if (saved) {
      failedMediaSaves.current.delete(update);
      update({ phase: "done" });
      finishMediaSaves("done");
    } else {
      failedMediaSaves.current.add(update);
      showMediaSaveFailure(update);
    }
  }

  function showMediaSaveFailure(update: (status: NoteMediaStatus) => void) {
    update({
      phase: "save-failed",
      retry: mediaSaveConflict.current ? undefined : () => void saveMedia(update),
      recover: mediaSaveConflict.current === "changed" ? () => void recoverMediaCopy() : undefined,
    });
  }

  async function recoverMediaCopy() {
    if (recoveringMedia.current || mediaSaveConflict.current !== "changed") return;
    recoveringMedia.current = true;
    for (const update of failedMediaSaves.current) update({ phase: "saving" });
    try {
      const runtime = editorRuntime.current;
      runtime?.flush(true);
      if (runtime?.persistence.dirtySinceEmit) throw Error("busy");
      await resolveConflict(undefined, true, true);
    } catch (error) {
      for (const update of failedMediaSaves.current) showMediaSaveFailure(update);
      latest.current.onError(error);
    } finally {
      recoveringMedia.current = false;
    }
  }

  useEffect(() => {
    if (props.paused) return;
    const drop = (value: NativeFileDrop) => void attachDrop(value);
    props.guard.current = flush;
    props.dropFiles.current = drop;
    return () => {
      if (props.guard.current === flush) props.guard.current = undefined;
      if (props.dropFiles.current === drop) props.dropFiles.current = undefined;
    };
  });

  function createEditor(
    root: HTMLElement,
    persistence: MarkdownPersistenceController,
    experience: KakDelaEditorExperience,
    { images, onImagePasteFallback }: { images: KakDelaEditorImageOptions; onImagePasteFallback(count: number): void },
  ) {
    setEditorState("loading");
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
    const noteLinks = createInternalNoteLinkSupport({
      referenceDate: note.day ? parseDateKey(note.day) : undefined,
      workspace,
      autoDateLinks: {
        get current() {
          return readAutoDateLinksPreference();
        },
      },
      navigate(href) {
        latest.current.onInternalLink(href);
      },
      async resolveRegularNoteTitle(id) {
        return (
          latest.current.notes.find((candidate) => candidate.id === id && !candidate.deletedAt)?.title.trim() || null
        );
      },
    });
    let pastedImageFallbacks = 0;
    const instance = new KakDelaEditor({
      root,
      initialValue: prepareMarkdownForMilkdown(initialMarkdown.current),
      tasks: {
        sourceKind: note.day ? "JOURNAL" : "REGULAR",
        getBindings: () => taskBindings.current,
        onBindingsChange: (bindings) => {
          if (editorRuntime.current?.persistence.applyingExternal) return;
          const previous = taskBindings.current;
          taskBindings.current = bindings;
          if (readonly || (previous.length === bindings.length && previous.every((b, i) => b.id === bindings[i]?.id)))
            return;
          // Identical siblings can swap while the Markdown bytes stay equal.
          const runtime = editorRuntime.current;
          queueMicrotask(() => {
            if (
              !runtime ||
              runtime !== editorRuntime.current ||
              taskBindings.current !== bindings ||
              restoringHistory.current ||
              runtime.persistence.applyingExternal
            )
              return;
            runtime.flush(true);
            if (!runtime.persistence.dirtySinceEmit)
              session.change(
                {},
                bindings.map((b) => b.id),
              );
          });
        },
        focusTaskId: props.focusTask,
        onBeforeComplete: (target) => {
          if (
            !(taskSource.current.checklist?.find((t) => t.id === target.id) ?? detachedTasks.current.get(target.id))
              ?.recurrence
          )
            return false;
          void onTaskAction("complete", target);
          return true;
        },
        onAction: (action, target) => void onTaskAction(action, target),
      },
      experience,
      placeholder: t(note.day ? "How are you today?" : "Note text…"),
      viewOnly: readonly,
      ai: readonly
        ? undefined
        : {
            transcribe: transcribeEditorSpeech,
            openSpeechSettings: () => journal.openAISettings("speech"),
            async *provider(context, signal, operation) {
              if (
                importingDrop.current ||
                recordings.current.size ||
                transfers.current.size ||
                persistence.pendingNestedControl ||
                restoringHistory.current ||
                taskPending.current
              )
                throw new Error("BUSY");
              yield* streamEditorAIOperation(context, signal, operation);
            },
            onError: (error) => setAIError(aiMessage(error)),
            onComposerChange(surface) {
              setAISurface(surface);
              if (!surface) setAIError(undefined);
            },
          },
      configure(ctx) {
        configureReliableImageClipboardSchema(ctx);
        configureReliableImageBlockSchema(ctx);
      },
      transformPastedHTML(html) {
        pastedImageFallbacks = 0;
        return normalizePastedHtml(html, (count) => {
          pastedImageFallbacks = count;
        });
      },
      handlePaste(view, event) {
        if (pastedImageFallbacks && event.clipboardData?.getData("text/html")) {
          onImagePasteFallback(pastedImageFallbacks);
        }
        pastedImageFallbacks = 0;
        return noteLinks.handlePaste(view, event);
      },
      mediaBackground: {
        track(transfer) {
          dispose.add(transfer);
          transfers.current.add(transfer);
          let update: ReturnType<NonNullable<typeof media>["begin"]> | undefined;
          transfer.subscribe(() => {
            const label = transfer.files.length === 1 ? transfer.files[0]?.name : undefined;
            const replacement = Boolean(transfer.placement.src);
            if (transfer.state === "uploading")
              update ??= media?.begin({
                phase: "importing",
                inline: transfer.placement.kind === "file",
                label,
                cancel: transfer.cancel,
              });
            if (transfer.transportPending || ["idle", "uploading", "ready"].includes(transfer.state)) {
              transfers.current.add(transfer);
              update?.({
                phase: "importing",
                label,
                cancel: transfer.state === "cancelled" ? undefined : transfer.cancel,
              });
              return;
            }
            transfers.current.delete(transfer);
            if (transfer.state === "done") {
              dispose.delete(transfer);
              if (update && transfer.applied) void saveMedia(update);
              else update?.({ phase: "changed", label });
            } else if (transfer.state === "failed") {
              update?.({
                phase: "failed",
                label,
                replacement,
                retry: transfer.canRetry ? () => transfer.retry() : undefined,
                discard: transfer.cancel,
              });
            } else {
              dispose.delete(transfer);
              update?.({ phase: transfer.targetChanged ? "changed" : "cancelled", label });
            }
          });
        },
        detached(_, items) {
          items.forEach((item) => item.cancel());
        },
      },
      images: {
        ...images,
        proxyDomURL: (url) => attachmentUrl(url, "image").catch(() => ""),
      },
      audio: {
        jobs:
          readonly || note.area === "templates"
            ? undefined
            : {
                noteId: () => savedId.current ?? note.id,
                settings: openAISettings,
                speechSettings: aiPlatform.speechSettings,
                openSpeechSettings: () => journal.openAISettings("speech"),
                async checkConnection() {
                  const settings = await aiPlatform.settings();
                  if (!settings.hasKey) throw Error("PROVIDER_KEY_REQUIRED");
                },
                async run(command) {
                  if (command.action === "start" || command.action === "resume") {
                    if (!(await flush()) || editor.current !== instance) throw Error("STORAGE");
                    const { asset, occurrence } = command.target;
                    if (
                      occurrence &&
                      !findSummaryAudioBlock(initialMarkdown.current, asset, occurrence, { allowNested: true })
                    )
                      throw Error("CHANGED");
                    command.target.note = savedId.current ?? note.id;
                  }
                  return aiPlatform.audioJob(command);
                },
                async apply(target, job, manual) {
                  const runtime = editorRuntime.current;
                  const idle = () =>
                    runtime &&
                    runtime === editorRuntime.current &&
                    editor.current === instance &&
                    !media?.paused() &&
                    !instance.aiBusy() &&
                    !instance.editor.action((ctx) => ctx.get(editorViewCtx).composing) &&
                    !persistence.pendingNestedControl &&
                    !restoringHistory.current &&
                    !taskPending.current &&
                    !importingDrop.current &&
                    !recordings.current.size &&
                    !transfers.current.size;
                  if (!runtime || !idle() || applyingSummary.current) return "busy";
                  if (!job.result || !target.occurrence || (!manual && job.error)) return "recover";
                  applyingSummary.current = true;
                  try {
                    if (!(await flush())) return "recover";
                    if (!idle()) return "busy";
                    const { asset, occurrence } = target;
                    const source = initialMarkdown.current;
                    const next = safeSummaryInsertion(source, asset, occurrence, job.result);
                    if (!next || !instance.editor.action((ctx) => ctx.get(parserCtx)(prepareMarkdownForMilkdown(next))))
                      return "recover";
                    const revision = persistence.localRevision;
                    const claimed = await aiPlatform.audioJob({
                      target,
                      summary: true,
                      action: "claim",
                      run: job.run,
                      proposed: next,
                    });
                    if (
                      !claimed.summary ||
                      claimed.summary.result !== job.result ||
                      !idle() ||
                      initialMarkdown.current !== source ||
                      persistence.dirtySinceEmit ||
                      persistence.localRevision !== revision
                    )
                      return "recover";
                    applyExternalMarkdown(instance.editor, persistence, next);
                    receipt.current = { run: claimed.summary.run, markdown: next };
                    changeMarkdown(next);
                    return (await session.flush()) ? "saved" : "recover";
                  } catch {
                    return "recover";
                  } finally {
                    applyingSummary.current = false;
                  }
                },
              },
        canCreate: () => !readonly,
        onEntitlementRequired() {},
        createSession(src, persist) {
          let cancelled = false;
          let retired = false;
          let applied: boolean | undefined;
          let cancelActive: (() => void) | undefined;
          const native = createLocalAudio(
            src,
            (href, label) => (applied = label === undefined ? persist(href) : persist(href, label)),
            language,
            (busy) => {
              if (busy) recordings.current.add(audioSession);
              else recordings.current.delete(audioSession);
            },
          );
          async function trackAudio(action: () => Promise<void>) {
            if (audioImports.current.has(audioSession)) return;
            const before = native.getSnapshot();
            audioImports.current.add(audioSession);
            applied = undefined;
            cancelled = false;
            const update = media?.begin({ phase: "importing", inline: true });
            cancelActive = () => {
              if (native.getSnapshot().phase !== "importing") return;
              cancelled = true;
              native.cancelImport();
              update?.({ phase: "importing" });
            };
            const stop = native.subscribe(() => {
              if (native.getSnapshot().phase === "importing") update?.({ phase: "importing", cancel: cancelActive });
            });
            try {
              await action();
              const after = native.getSnapshot();
              if (retired || applied === false) update?.({ phase: "changed" });
              else if (update && applied && !cancelled) await saveMedia(update);
              else if (after.error && after !== before && !cancelled)
                update?.({ phase: "failed", replacement: Boolean(before.src) });
              else update?.({ phase: "cancelled" });
            } catch {
              update?.({ phase: "failed", replacement: Boolean(before.src) });
            } finally {
              stop();
              cancelActive = undefined;
              audioImports.current.delete(audioSession);
            }
          }
          const audioSession: AudioBlockSession = {
            ...native,
            pick: () => trackAudio(native.pick),
            drop: (ticket) => trackAudio(() => native.drop(ticket)),
            cancelImport: () => (cancelActive ? cancelActive() : native.cancelImport()),
            destroy() {
              retired = true;
              native.destroy();
            },
          };
          return audioSession;
        },
      },
      noteFiles: {
        captureUpload: () => async (file, signal) => {
          signal.throwIfAborted();
          const item = await local.putFile(file).catch((error: unknown) => {
            signal.throwIfAborted();
            // Tauri rejects with a serialized error code. FileCard uses
            // Error instances to expose the failure and its retry action.
            throw new Error(localizedError(error, t), { cause: error });
          });
          const response = { assetId: item.id, name: item.name, byteSize: item.size };
          fileMetadata.set(item.id, response);
          signal.throwIfAborted();
          return JSON.stringify(response);
        },
        canUpload: () => !readonly,
        confirmSave: () => {
          editorRuntime.current?.flush(true);
          return session.flush();
        },
        cachedMetadata: async () => fileMetadata,
        metadata: fetchFileMetadata,
      },
      connections: {
        // Keep private bindings through edits and block moves without presenting
        // opaque aliases or trashed targets as working links.
        getBindings: () => wikiBindings.current,
        isWikiTargetAvailable: (id) => availableTargetsRef.current.has(id),
        onBindingsChange(bindings) {
          const runtime = editorRuntime.current;
          if (runtime?.persistence.applyingExternal) return;
          const next = bindings.flatMap(({ kind, ordinal, targetId }): WikiBinding[] =>
            kind === "WIKI" ? [{ kind, ordinal, targetId }] : [],
          );
          if (wikiBindingsEqual(wikiBindings.current, next)) return;
          wikiBindings.current = next;
          if (readonly) return;
          // Bindings are ordinal metadata. Flush the owning Markdown before the
          // same local queue can commit an explicit binding-only change.
          queueMicrotask(() => {
            if (!runtime || runtime !== editorRuntime.current || wikiBindings.current !== next) return;
            runtime.flush(true);
            session.change({ wikiBindings: wikiBindings.current });
          });
        },
        async search(kind, query) {
          const key = normalizeWikiLinkTarget(query);
          if (kind === "tag")
            return [...new Set(latest.current.references.filter((ref) => ref.kind === "tag").map((ref) => ref.value))]
              .filter((tag) => tag.includes(key))
              .slice(0, 12)
              .map((tag) => ({ value: tag, label: "#" + tag }));
          if (kind === "mention") return mentionSuggestions(latest.current.notes, query);
          return localWikiTargets(latest.current.notes, latest.current.folders).search(query);
        },
        onActivate({ kind, target, targetId, ordinal }) {
          const current = latest.current;
          if (kind !== "wiki") return current.onSymbol((kind === "tag" ? "#" : "@") + target.replace(/^[#@]/, ""));
          if (kind === "wiki") {
            const date = dateKeySchema.safeParse(target);
            if (date.success) {
              current.onOpenDay(date.data);
              return;
            }
            const wiki = localWikiTargets(current.notes, current.folders);
            const matches = wiki.matches(target, targetId);
            const source = { ordinal, target };
            if (matches.length > 1) setWikiChoices({ matches, source });
            else if (matches[0]) openWikiCandidate(matches[0].id, source);
            else {
              const destination = !targetId && !readonly ? wiki.destination(target, current.note.folderId) : undefined;
              if (destination) void createWikiCandidate(destination, source);
              else current.onError("broken_link");
            }
          }
        },
      },
      extensions: [
        nativeDropTracking,
        clearStoredMarksAtTextblockEnd,
        noteLinks.extension,
        ...(experience === "mobile" ? [createMobileFocusPlugin(), createCaretVisibilityPlugin()] : []),
        createReliableMarkdownListener(persistence, () => ({
          onChange(next) {
            if (!active) return;
            changeMarkdown(next);
            if (!persistence.dirtySinceEmit) setEditorDirty(false);
          },
          onDirty() {
            if (active) {
              setEditorDirty(true);
              dismissAudioEntry();
            }
          },
          onSettled() {
            if (active) setEditorDirty(false);
          },
        })),
      ],
    });
    return {
      instance,
      dispose() {
        active = false;
        instance.abortAI();
        dispose.forEach((item) => {
          item.cancel();
          transfers.current.delete(item);
        });
      },
    };
  }

  useEffect(() => {
    const current = editor.current;
    if (!current) return;
    if (props.paused) current.retireAI();
    // The AI layer is hosted on document.body, outside the parked editor.
    // Update its presentation after reattaching or removing the editor.
    current.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.dispatch(view.state.tr.setMeta("addToHistory", false));
    });
  }, [props.paused]);

  useEffect(() => {
    const current = editor.current;
    if (
      current &&
      editorState === "ready" &&
      !readonly &&
      !props.paused &&
      (props.audioEntry || (note.audioEntryPending && !audioDismissed.current))
    ) {
      queueMicrotask(() => {
        if (editor.current === current && !media?.paused())
          current.markdownCommands.ensureAudioEntry?.({ additional: props.audioEntry });
      });
      return;
    }
    if (current && editorState === "ready" && !props.paused && props.focusTask) {
      const id = props.focusTask;
      queueMicrotask(() => {
        if (editor.current === current && !media?.paused()) current.taskControl.focusTask(id);
      });
      return;
    }
    const ordinal = props.referenceToFocus?.ordinal;
    if (!current || ordinal === undefined || editorState !== "ready" || props.paused) return;
    queueMicrotask(() => {
      if (editor.current === current && !media?.paused()) current.connectionControl.focusReference(ordinal);
    });
  }, [
    editorState,
    props.referenceToFocus,
    props.focusTask,
    props.audioEntry,
    note.audioEntryPending,
    readonly,
    props.paused,
  ]);

  const wikiTargets = useMemo(
    () => (connectionsOpen ? localWikiTargets(props.notes, props.folders) : null),
    [connectionsOpen, props.notes, props.folders],
  );
  const wikiSources = useMemo(
    () =>
      connectionsOpen ? new Set(props.references.filter((ref) => ref.kind === "wiki").map((ref) => ref.noteId)) : null,
    [connectionsOpen, props.references],
  );
  const backlinks =
    wikiTargets && wikiSources
      ? props.notes.flatMap((candidate) => {
          if (candidate.deletedAt || candidate.area === "templates" || candidate.id === note.id) return [];
          const bound = new Map(candidate.wikiBindings?.map(({ ordinal, targetId }) => [ordinal, targetId]));
          if (![...bound.values()].includes(note.id) && !wikiSources.has(candidate.id)) return [];
          const references = findWikiLinks(candidate.markdown).flatMap((link) => {
            if (note.day) return link.date === note.day ? [connectionExcerpt(candidate.markdown, link)] : [];
            const matches = wikiTargets.matches(link.target, bound.get(link.ordinal));
            return matches.length === 1 && matches[0]?.id === note.id
              ? [connectionExcerpt(candidate.markdown, link)]
              : [];
          });
          return references.length
            ? [{ id: candidate.id, title: candidate.title || candidate.day || t("Untitled"), references }]
            : [];
        })
      : [];
  async function attachDrop(drop: NativeFileDrop) {
    const current = editor.current;
    if (!current || readonly || media?.paused()) return;
    const view = current.editor.action((ctx) => ctx.get(editorViewCtx));
    const targets = captureNativeDrop(view, drop);
    if (!targets) return;
    if (importingDrop.current) {
      props.onError("busy_media");
      return;
    }
    if (targets.audioOnly) {
      dropIntoAudioBlock(view, targets.position, drop.ticket, (target) => {
        const busy = recordings.current;
        if (busy.size && !(busy.size === 1 && busy.has(target) && target.getSnapshot().phase === "upload-error")) {
          latest.current.onError("busy_media");
          return false;
        }
        current.retireAI();
        return true;
      });
      return;
    }
    current.retireAI();
    importingDrop.current = true;
    const update = media?.begin({ phase: "importing", inline: Boolean(targets.widget) });
    try {
      trackNativeDrop(view, targets);
      const attachments = await local.importDrop(drop.ticket, false);
      if (!attachments.length || editor.current !== current || view.isDestroyed || !view.editable) {
        update?.({ phase: "changed" });
        return;
      }
      const before = view.state.doc;
      current.editor.action((ctx) => finishNativeDrop(view, attachments, ctx.get(parserCtx)));
      if (update && !before.eq(view.state.doc)) await saveMedia(update);
      else update?.({ phase: "changed" });
    } catch (error) {
      if (update) update({ phase: "failed" });
      else props.onError(error);
    } finally {
      if (!view.isDestroyed) trackNativeDrop(view, null);
      importingDrop.current = false;
    }
  }
  async function showHistory() {
    if (!(await flush())) return;
    if (props.draft && !savedId.current) return;
    setHistoryId(savedId.current ?? note.id);
  }
  async function restoreVersion(version: Version) {
    if (readonly || restoringHistory.current) return false;
    restoringHistory.current = "preparing";
    try {
      if (!(await flush())) return false;
      const current = editorRuntime.current;
      if (current?.instance.editor.action((ctx) => ctx.get(editorViewCtx).composing)) return false;

      // Restoring a title can also produce a wiki rename receipt. Keep the
      // previous editor intact until the archived Markdown and bindings commit together.
      current?.instance.retireAI();
      restoringHistory.current = "applying";
      session.change({ title: version.title, markdown: version.markdown, wikiBindings: version.wikiBindings ?? [] });
      if (!(await session.flush())) {
        session.change({ title, markdown: initialMarkdown.current, wikiBindings: wikiBindings.current });
        return false;
      }

      const saved = savedContent.current;
      session.restoredChecklist(taskSource.current);
      taskBindings.current = checklist(taskSource.current).map(({ id }, ordinal) => ({ id, ordinal }));
      wikiBindings.current = saved.wikiBindings ?? [];
      setTitle(saved.title);
      initialMarkdown.current = saved.markdown;
      setMarkdown(saved.markdown);
      const runtime = editorRuntime.current;
      if (
        runtime &&
        replaceMarkdownDiscardingLocalDraft(runtime.instance.editor, runtime.persistence, saved.markdown)
      ) {
        runtime.instance.connectionControl.refreshBindings();
        runtime.instance.taskControl.refreshBindings({ getBindings: () => taskBindings.current });
      } else {
        setGeneration((value) => value + 1);
      }
      return true;
    } finally {
      restoringHistory.current = undefined;
    }
  }
  async function exportMarkdown(pdf = false) {
    setExporting(true);
    setExportError(false);
    try {
      const heading = note.day ?? (title || t("Untitled"));
      const instance = editor.current;
      if (pdf && !instance) throw new Error();
      const snapshot =
        pdf && instance
          ? captureNote(
              { capture: () => instance.capturePresentation() },
              heading,
              language === "ru" ? "Аудиозапись" : "Audio recording",
            )
          : undefined;
      if (!(await flush())) throw new Error();
      const filename = snapshot
        ? await local.savePdf(heading, await renderPdf(snapshot))
        : await local.exportNoteMarkdown(workspace, savedId.current ?? note.id);
      toast.success(t("Saved {filename} to Downloads").replace("{filename}", () => filename));
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  const location = props.folders.find((folder) => folder.id === note.folderId)?.name ?? t("Notes");
  const outgoing = wikiTargets
    ? findWikiLinks(markdown).map(({ ordinal, alias, target, date }) => {
        const label = alias ?? target;
        if (date) return { ordinal, label, follow: () => props.onOpenDay(date) };
        const binding = wikiBindings.current.find((entry) => entry.ordinal === ordinal);
        const matches = wikiTargets.matches(target, binding?.targetId);
        if (!matches.length) return { ordinal, label };
        return {
          ordinal,
          label,
          follow: () => {
            if (matches.length > 1) setWikiChoices({ matches, source: { ordinal, target } });
            else if (matches[0]) openWikiCandidate(matches[0].id, { ordinal, target });
          },
        };
      })
    : [];
  const restoreActionFocus = () => actionTrigger.current?.focus({ preventScroll: true });
  function changeTitle(value: string) {
    setTitle(value);
    session.change({ title: value });
  }
  const status = editorDirty ? "saving" : storageStatus;
  const saveLabel = t(status === "saving" ? "Saving…" : "Saved");
  const headerActions = (
    <div className="content-header-actions">
      <span className="storage-status-slot">
        {readonly ? (
          <span className="save-state" role="status" aria-label={t("Read only")} title={t("Read only")}>
            <Lock size={16} aria-hidden />
          </span>
        ) : status === "error" ? (
          <Button
            variant="ghost"
            size="icon"
            className="save-state save-error"
            aria-label={t("Retry save")}
            title={t("Could not save your changes")}
            onClick={() => void flush()}
          >
            <CircleAlert aria-hidden />
          </Button>
        ) : (
          <span
            className={status === "saving" ? "status save-state save-saving" : "status save-state save-saved"}
            role="status"
            title={saveLabel}
          >
            <span className="sr-only">{saveLabel}</span>
            {status === "saving" ? (
              <LoaderCircle className="save-icon-spinning" size={16} aria-hidden />
            ) : (
              !props.draft && <Check size={16} aria-hidden />
            )}
          </span>
        )}
      </span>
      <NoteActionsMenu
        currentId={note.id}
        notes={props.notes}
        language={language}
        readOnly={readonly}
        draft={Boolean(props.draft)}
        ready={editorState === "ready"}
        exporting={exporting}
        trigger={actionTrigger}
        commands={() => editor.current?.markdownCommands}
        applyMarkdown={(value, mode) =>
          editor.current?.markdownCommands.applyMarkdown(prepareMarkdownForMilkdown(value), mode) ?? false
        }
        exportMarkdown={() => void exportMarkdown()}
        exportPdf={() => void exportMarkdown(true)}
        openHistory={() => void showHistory()}
        openConnections={() => setConnectionsOpen(true)}
        openDelete={() => setConfirmDelete(true)}
        restore={() => void props.onAction("restore").catch(props.onError)}
        removePermanently={() => void props.onAction("delete").catch(props.onError)}
        t={t}
      />
    </div>
  );

  return (
    <>
      {!props.paused &&
        aiSurface &&
        aiError &&
        createPortal(
          aiError.code ? (
            <AccessOffer code={aiError.code} onOpenSettings={openAISettings} onDismiss={() => setAIError(undefined)} />
          ) : (
            <div className="kakdela-editor-ai-error" role="alert">
              <span>{aiError.message}</span>
              {aiError.settings && (
                <Button variant="link" onClick={openAISettings}>
                  {editorText("Открыть настройки ИИ")}
                </Button>
              )}
              <Button variant="ghost" onClick={() => setAIError(undefined)}>
                {editorText("Закрыть")}
              </Button>
            </div>
          ),
          aiSurface,
        )}
      <article className="document day-editor" inert={taskBusy}>
        {note.day ? (
          <NoteHeader kind="journal">
            <div className="note-header-heading">
              <h1>{dateFormat(language, note.day, { day: "numeric", month: "long" })}</h1>
              <p className="content-subtitle">{dateFormat(language, note.day, { weekday: "long" })}</p>
            </div>
            {headerActions}
          </NoteHeader>
        ) : (
          <RegularNoteHeader
            id={note.id}
            title={title}
            readOnly={readonly}
            backLabel={location}
            onBack={props.onBack}
            onChange={changeTitle}
            t={t}
          >
            {headerActions}
          </RegularNoteHeader>
        )}
        {!props.paused && conflict && (
          <NoteConflictDialog<Note | undefined>
            t={t}
            readOnly={readonly}
            prepareLocal={async () => {
              const runtime = editorRuntime.current;
              runtime?.flush(true);
              if (runtime?.persistence.dirtySinceEmit) throw Error("busy");
            }}
            local={() => ({
              ...session.currentDraft,
              token: JSON.stringify([taskBindings.current, session.currentDraft.wikiBindings]),
            })}
            loadRemote={async () => {
              const candidate = await local.readVersion(workspace, source.id);
              const stored = candidate?.deletedAt ? undefined : candidate;
              return {
                source: stored,
                unavailable: !stored,
                title: stored?.title,
                markdown: stored?.markdown ?? "",
                token: JSON.stringify([
                  stored?.revision,
                  stored?.taskEpoch,
                  stored?.wikiBindings,
                  stored?.folderId,
                  stored?.area,
                ]),
              };
            }}
            onChooseLocal={(stored) => resolveConflict(stored, true)}
            onChooseRemote={(stored) => resolveConflict(stored, false)}
          />
        )}
        {!props.paused && !readonly && !props.draft && <AudioRecovery note={note.id} markdown={markdown} />}
        {exportError && (
          <p className="regular-note-save-error" role="alert">
            {t("Could not export note")}
          </p>
        )}
        {note.day && (
          <>
            {props.journalOverview}
            {note.title.length > 0 && (
              <textarea
                className="regular-note-title-input"
                aria-label={t("Title")}
                rows={1}
                value={title}
                readOnly={readonly}
                onChange={(event) => changeTitle(event.currentTarget.value.replace(/[\r\n\u2028\u2029]/g, " "))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault();
                }}
              />
            )}
          </>
        )}
        {audioDismissFailed && !readonly && (
          <div role="alert" className="text-sm text-muted-foreground">
            {t("Could not save your changes")}{" "}
            <Button variant="ghost" onClick={dismissAudioEntry}>
              {t("Retry")}
            </Button>
          </div>
        )}
        <div className="plumb-note-editor-host" data-editor-state={editorState}>
          {editorState === "loading" && (
            <div className="editor-loading" role="status" aria-label={t("Loading note…")}>
              <Skeleton aria-hidden />
              <Skeleton aria-hidden />
              <Skeleton aria-hidden />
            </div>
          )}
          {editorState === "error" && (
            <div className="plumb-note-editor-error">
              <p className="plumb-note-error" role="alert">
                {t("Could not load note editor")}
              </p>
              <Button variant="ghost" className="mt-2" onClick={() => setGeneration((value) => value + 1)}>
                {t("Retry")}
              </Button>
            </div>
          )}
          <NoteContentEditor
            key={generation + ":" + readonly}
            initialValue={initialMarkdown.current}
            readOnly={readonly}
            language={language}
            label={t("Notes")}
            create={createEditor}
            uploadImage={async (file, signal) => {
              const attachment = await local.putFile(file);
              if (attachment.kind !== "image") throw new Error(t("Invalid value"));
              signal?.throwIfAborted();
              return attachmentHref(attachment);
            }}
            onChange={(value) => {
              changeMarkdown(value);
              if (!editorRuntime.current?.persistence.dirtySinceEmit) setEditorDirty(false);
            }}
            onSettled={() => setEditorDirty(false)}
            onReady={(runtime) => {
              editor.current = runtime.instance;
              editorRuntime.current = runtime;
              setEditorState("ready");
            }}
            onError={() => setEditorState("error")}
            onDestroy={() => {
              cancelRenamePatch.current?.();
              editor.current = undefined;
              editorRuntime.current = undefined;
            }}
          />
        </div>
      </article>
      {!props.paused && confirmDelete && !readonly && !props.draft && (
        <NoteDeleteConfirmation
          title={note.day ? dateFormat(language, note.day, { day: "numeric", month: "long" }) : title || t("Untitled")}
          t={t}
          confirm={() => props.onAction("trash")}
          close={() => setConfirmDelete(false)}
          restoreFocus={() => actionTrigger.current?.focus({ preventScroll: true })}
        />
      )}
      {!props.paused && connectionsOpen && (
        <NoteConnectionsDialog
          backlinks={backlinks}
          outgoing={outgoing}
          onOpen={props.onOpen}
          onClose={() => setConnectionsOpen(false)}
          restoreFocus={restoreActionFocus}
          t={t}
        />
      )}
      {!props.paused && wikiChoices && (
        <Modal
          title={t("Choose linked note")}
          t={t}
          close={() => {
            setWikiChoices(undefined);
            requestAnimationFrame(() => editor.current?.markdownCommands.focus());
          }}
        >
          <div className="plumb-note-connections">
            {wikiChoices.matches.map(({ id, title, path }) => (
              <Button
                key={id}
                variant="ghost"
                className="h-auto w-full justify-start text-left"
                onClick={() => {
                  setWikiChoices(undefined);
                  openWikiCandidate(id, wikiChoices.source);
                }}
              >
                <span>
                  <span className="block">{title}</span>
                  <span className="muted block">{path.join(" / ") || t("Notes")}</span>
                </span>
              </Button>
            ))}
          </div>
        </Modal>
      )}
      {!props.paused && historyId && (
        <NoteHistoryDialog
          key={historyId}
          t={t}
          language={language}
          workspace={workspace}
          noteId={historyId}
          current={{ title: note.day ? null : title, markdown }}
          journal={Boolean(note.day)}
          readonly={readonly}
          close={() => {
            setHistoryId(undefined);
            requestAnimationFrame(restoreActionFocus);
          }}
          restore={restoreVersion}
        />
      )}
      {!props.paused && taskDialog && (
        <TaskActionDialog
          open
          task={taskDialog.task}
          initialAction={taskDialog.action}
          onOpenChange={(open) => {
            if (!open) setTaskDialog(undefined);
          }}
          restoreEditorFocus={(id) => editor.current?.taskControl.focusTask(id)}
          onApply={performAction}
        />
      )}
    </>
  );
}
