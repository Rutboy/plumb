import { editorText } from "@/i18n";
import { createSlice } from "@milkdown/kit/ctx";
import { serializerCtx, remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import { $prose } from "@milkdown/kit/utils";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { Fragment, Slice, type Node } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { closeHistory, isHistoryTransaction } from "@milkdown/kit/prose/history";
import { readonlyPresentationKey } from "./core/readonly";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
type MediaUploadState = "uploading";
import { editorTaskBindings } from "./feature/list-item/tasks";
import { editorConnectionBindings } from "./connections/plugin";
import { mapMediaPlacement } from "./media-placement";
import { noteFileAttrs } from "./feature/note-file/schema";

export type MediaPlacement = {
  id: string;
  kind: "images" | "image" | "audio" | "file";
  from: number;
  to: number;
  src?: string;
  occurrenceId?: string;
  localCommit?: boolean;
  order?: number;
};
export type MediaTransferSnapshot = {
  document: unknown;
  markdown: string;
  placements: MediaPlacement[];
  title?: string;
  options?: Record<string, string | number | boolean | null>;
  tasks: Array<{ id: string; ordinal: number }>;
  connectionBindings: Array<{ kind: "WIKI" | "MEMBER"; ordinal: number; targetId: string }>;
};
export interface EditorMediaHost {
  available?(): boolean;
  capture?(): EditorMediaHost | undefined;
  track?(transfer: MediaTransfer): void;
  detached?(snapshot: MediaTransferSnapshot, transfers: MediaTransfer[]): void;
}
export const mediaHostCtx = createSlice<EditorMediaHost | undefined>(undefined, "media-background-host");
export const mediaTransportCtx = createSlice<
  | {
      upload(file: File, signal?: AbortSignal): Promise<string | null>;
      capture?(): ((file: File, signal?: AbortSignal) => Promise<string | null>) | undefined;
      start?(): void;
    }
  | undefined
>(undefined, "media-background-transport");
type Bound = {
  view?: EditorView;
  serialize?: (doc: import("@milkdown/kit/prose/model").Node) => string;
  provider: EditorMediaHost;
  host?: EditorMediaHost;
  transfers: Map<string, MediaTransfer>;
};
const bindings = new WeakMap<EditorView, Bound>();
const detachedViews = new WeakSet<EditorView>();
const key = new PluginKey("media-transfers");
let order = 0;
type Action = { add?: MediaTransfer; remove?: string };
export type MediaTransport = (
  file: File,
  signal: AbortSignal,
  onState?: (phase: MediaUploadState) => void,
) => Promise<string | null>;

function ownsMediaAnchor(placement: MediaPlacement, node: Node | null): node is Node {
  return (
    node !== null &&
    node.attrs.src === placement.src &&
    (placement.kind !== "file" ||
      (node.type.name === "note-file" && node.attrs.uploadAnchor === placement.occurrenceId))
  );
}

/** Async transport owns this record, never the source view/React callbacks. */
export class MediaTransfer {
  readonly id = crypto.randomUUID();
  readonly controller = new AbortController();
  readonly listeners = new Set<() => void>();
  readonly detachListeners = new Set<() => void>();
  placement: MediaPlacement;
  state: "idle" | "uploading" | "ready" | "failed" | "cancelled" | "done" = "idle";
  results: string[] = [];
  failure?: unknown;
  transportPending = false;
  targetChanged = false;
  uploadPhase?: MediaUploadState;
  revision = 0;
  files: File[] = [];
  private transport?: MediaTransport;
  private uploaded: (string | undefined)[] = [];
  private localDone?: (value: string[]) => void;
  detached = false;
  applied = false;
  constructor(
    private bound: Bound,
    placement: Omit<MediaPlacement, "id">,
  ) {
    this.placement = { ...placement, id: this.id, order: ++order };
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish() {
    this.revision++;
    this.listeners.forEach((listener) => listener());
  }
  start(files: File[], transport: MediaTransport): Promise<string[]> {
    this.files = files;
    this.transport = transport;
    this.uploaded = [];
    return this.upload();
  }
  private upload(): Promise<string[]> {
    const transport = this.transport!;
    this.state = "uploading";
    this.transportPending = true;
    this.uploadPhase = undefined;
    this.publish();
    const local = new Promise<string[]>((resolve) => {
      this.localDone = resolve;
    });
    const reportPhase = (phase: MediaUploadState) => {
      this.uploadPhase = phase;
      this.publish();
    };
    void Promise.allSettled(
      this.files.map(
        async (file, index) =>
          this.uploaded[index] ??
          transport(file, this.controller.signal, this.placement.kind === "file" ? reportPhase : undefined),
      ),
    ).then((outcomes) => {
      this.transportPending = false;
      if (this.state === "cancelled") {
        this.publish();
        return;
      }
      this.uploaded = outcomes.map((outcome) =>
        outcome.status === "fulfilled" ? outcome.value || undefined : undefined,
      );
      this.results = this.uploaded.filter((result): result is string => result !== undefined);
      const failed = outcomes.some(
        (outcome) =>
          outcome.status === "rejected" &&
          !(outcome.reason instanceof DOMException && outcome.reason.name === "AbortError"),
      );
      this.failure = outcomes.find((outcome) => outcome.status === "rejected")?.reason;
      this.state = failed ? "failed" : "ready";
      if (
        !this.detached &&
        !this.placement.localCommit &&
        this.bound.view &&
        !this.bound.view.isDestroyed &&
        this.state === "ready"
      ) {
        try {
          this.apply();
        } catch (error) {
          this.failure = error;
          this.state = "failed";
        }
      }
      this.localDone?.(this.results);
      this.localDone = undefined;
      this.publish();
    });
    return local;
  }
  retry() {
    if (this.canRetry) {
      this.placement.localCommit = false;
      void this.upload();
    }
  }
  get canRetry() {
    return this.state === "failed" && Boolean(this.transport && this.files.length);
  }
  detach() {
    this.detached = true;
    this.localDone?.([]);
    this.localDone = undefined;
    this.detachListeners.forEach((listener) => listener());
    this.detachListeners.clear();
  }
  cancel = () => {
    this.state = "cancelled";
    this.controller.abort();
    this.releaseFiles();
    this.localDone?.([]);
    this.localDone = undefined;
    this.publish();
  };
  invalidate() {
    this.targetChanged = true;
    this.cancel();
  }
  releaseFiles() {
    this.files = [];
  }
  release() {
    this.releaseFiles();
    this.listeners.clear();
    this.detachListeners.clear();
    this.transport = undefined;
  }
  finish() {
    this.state = "done";
    this.publish();
    this.release();
  }
  private apply() {
    const view = this.bound.view,
      p = this.placement;
    if (!view || !view.editable || !this.bound.transfers.has(this.id)) return;
    if (this.results.length) {
      let tr = closeHistory(view.state.tr);
      if (p.kind === "images") {
        const nodes = this.results.map((src) => view.state.schema.nodes["image-block"].create({ src }));
        tr = tr.replaceRange(p.from, p.to, new Slice(Fragment.fromArray(nodes), 0, 0));
      } else {
        const node = tr.doc.nodeAt(p.from);
        if (!ownsMediaAnchor(p, node)) {
          this.invalidate();
          return;
        }
        const attrs =
          p.kind === "file"
            ? noteFileAttrs(this.results[0])
            : {
                src: this.results[0],
                ...(p.kind === "audio" ? { occurrenceId: node.attrs.occurrenceId || p.occurrenceId } : { ratio: 1 }),
              };
        tr = tr.setNodeMarkup(p.from, undefined, { ...node.attrs, ...attrs });
      }
      view.dispatch(
        tr
          .setMeta(key, { remove: this.id })
          .setMeta("media-transfer-completed", { id: this.id, order: p.order, from: p.from }),
      );
    } else view.dispatch(view.state.tr.setMeta(key, { remove: this.id }).setMeta("addToHistory", false));
    if (this.bound.transfers.has(this.id)) {
      // Another active editor feature may reject the transaction. Preserve the
      // original bytes and retry capability until the document accepts it.
      this.failure = new Error(editorText("Не удалось загрузить файл"));
      this.state = "failed";
      return;
    }
    this.applied = this.results.length > 0;
    this.state = "done";
    this.publish();
    this.release();
  }
}

export function beginMediaTransfer(view: EditorView, placement: Omit<MediaPlacement, "id">): MediaTransfer | undefined {
  const bound = bindings.get(view);
  if (!bound || !view.editable) return undefined;
  if (!bound.transfers.size) bound.host = bound.provider.capture ? bound.provider.capture() : bound.provider;
  if (!bound.host?.detached) return undefined;
  for (const existing of bound.transfers.values())
    if (
      placement.kind !== "images" &&
      existing.placement.from === placement.from &&
      existing.placement.kind === placement.kind
    )
      existing.cancel();
  const transfer = new MediaTransfer(bound, placement);
  view.dispatch(view.state.tr.setMeta(key, { add: transfer }).setMeta("addToHistory", false));
  try {
    bound.host.track?.(transfer);
  } catch (error) {
    transfer.cancel();
    view.dispatch(view.state.tr.setMeta(key, { remove: transfer.id }).setMeta("addToHistory", false));
    throw error;
  }
  return transfer;
}
export const canContinueMedia = (view: EditorView) => {
  const bound = bindings.get(view);
  return (
    Boolean(bound?.host || (bound?.provider.available ? bound.provider.available() : bound?.provider)) ||
    detachedViews.has(view)
  );
};
export function getNoteFileTransfer(view: EditorView, anchor: string) {
  if (!anchor) return undefined;
  const transfers = key.getState(view.state) as Map<string, MediaTransfer> | undefined;
  return (
    transfers &&
    [...transfers.values()].find(
      (transfer) => transfer.placement.kind === "file" && transfer.placement.occurrenceId === anchor,
    )
  );
}

export function hasMediaTransferInRange({ state }: EditorView, from: number, to: number) {
  const transfers = key.getState(state) as Map<string, MediaTransfer> | undefined;
  return (
    transfers &&
    Array.from(transfers.values()).some(
      ({ placement, state }) =>
        state !== "cancelled" && state !== "done" && placement.from <= to && placement.to >= from,
    )
  );
}

export const mediaTransferPlugin = $prose(
  (ctx) =>
    new Plugin({
      key,
      state: {
        init: () => new Map<string, MediaTransfer>(),
        apply(tr, previous: Map<string, MediaTransfer>) {
          const next = new Map(previous),
            action = tr.getMeta(key) as Action | undefined;
          const cancelAll =
            tr.getMeta(readonlyPresentationKey) === true ||
            tr.getMeta(externalMarkdownPatchMeta) ||
            isHistoryTransaction(tr);
          for (const [id, transfer] of next) {
            if (action?.remove === id) {
              next.delete(id);
              continue;
            }
            const p = transfer.placement;
            const completed = tr.getMeta("media-transfer-completed") as { order: number; from: number } | undefined;
            const mapped = mapMediaPlacement(p, tr, completed ? tr.steps.map(() => completed.order) : undefined);
            const whole =
              !completed &&
              tr.steps.some((_, i) => {
                let replaced = false;
                tr.mapping.maps[i].forEach((start, end) => {
                  if (start === 0 && end >= tr.docs[i].content.size && end > 0) replaced = true;
                });
                return replaced;
              });
            const node = mapped ? tr.doc.nodeAt(mapped.from) : null;
            if (transfer.state === "ready" && p.localCommit && node?.attrs.src === transfer.results[0]) {
              transfer.applied = true;
              transfer.finish();
              next.delete(id);
              continue;
            }
            if (
              transfer.state === "cancelled" ||
              cancelAll ||
              whole ||
              !mapped ||
              (p.kind !== "images" && p.from < p.to && mapped.from === mapped.to) ||
              (p.kind !== "images" && !ownsMediaAnchor(p, node))
            ) {
              if (transfer.state !== "cancelled") transfer.invalidate();
              next.delete(id);
              continue;
            }
            transfer.placement = mapped;
          }
          if (action?.add) next.set(action.add.id, action.add);
          return next;
        },
      },
      view(view) {
        const configured = ctx.get(mediaHostCtx);
        if (!configured) return {};
        const bound: Bound = bindings.get(view) ?? {
          view,
          serialize: ctx.get(serializerCtx),
          provider: configured,
          transfers: key.getState(view.state) as Map<string, MediaTransfer>,
        };
        bindings.set(view, bound);
        return {
          update(current) {
            bound.transfers = key.getState(current.state) as Map<string, MediaTransfer>;
          },
          destroy() {
            bound.transfers.forEach((transfer) => {
              if (transfer.state === "idle") transfer.cancel();
            });
            const transfers = [...bound.transfers.values()].filter(
              (transfer) => !["cancelled", "idle", "done"].includes(transfer.state),
            );
            if (transfers.length) {
              const snapshot: MediaTransferSnapshot = {
                document: view.state.doc.toJSON(),
                markdown: bound.serialize!(view.state.doc),
                placements: transfers.map((transfer) => ({ ...transfer.placement })),
                options: Object.fromEntries(
                  Object.entries(ctx.get(remarkStringifyOptionsCtx)).filter(
                    ([, value]) => value === null || ["string", "number", "boolean"].includes(typeof value),
                  ),
                ) as MediaTransferSnapshot["options"],
                tasks: editorTaskBindings(view.state.doc)
                  .filter((task) => !task.unbound && task.id)
                  .map(({ id, ordinal }) => ({ id, ordinal })),
                connectionBindings: editorConnectionBindings(view.state),
              };
              queueMicrotask(() => {
                if (!view.isDestroyed) return;
                transfers.forEach((transfer) => transfer.detach());
                detachedViews.add(view);
                bound.host!.detached!(snapshot, transfers);
                bound.view = undefined;
                bound.serialize = undefined;
                bound.transfers = new Map();
                bindings.delete(view);
              });
            } else
              queueMicrotask(() => {
                if (view.isDestroyed) {
                  bound.view = undefined;
                  bound.serialize = undefined;
                  bindings.delete(view);
                }
              });
          },
        };
      },
    }),
);
