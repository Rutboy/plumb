import { editorViewCtx, EditorStatus } from "@milkdown/kit/core";
import type { Editor } from "@milkdown/kit/core";
import { browser } from "@milkdown/kit/prose";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import type { EditorView } from "@milkdown/kit/prose/view";
import { externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";

export type EditorTaskBinding = { id: string; ordinal: number; unbound?: true };
export type EditorTaskAction = "schedule" | "recurrence" | "cancel" | "reopen" | "complete";
export type EditorTaskTarget = EditorTaskBinding & { text: string; status: "OPEN" | "DONE" | "CANCELED" };
export type EditorTaskOptions = {
  sourceKind?: "JOURNAL" | "REGULAR";
  getBindings(): EditorTaskBinding[];
  hasAuthoritativeBindings?(): boolean;
  /** Change this after loading/save acknowledgement to hydrate authoritative IDs. */
  bindingsVersion?: unknown;
  focusTaskId?: string | null;
  /** Durable local move state; must never change the ProseMirror document. */
  getPendingMoveIds?(): ReadonlySet<string>;
  subscribePendingMoves?(listener: () => void): () => void;
  onBindingsChange?(bindings: EditorTaskBinding[]): void;
  /** A host may commit recurring completion and its successor in one transaction. */
  onBeforeComplete?(task: EditorTaskTarget): boolean;
  onAction?(action: EditorTaskAction, task: EditorTaskTarget): void;
};

export const taskIdentityKey = new PluginKey("kakDelaTaskIdentity");
export const taskIdentityMeta = "kakdela.task-identity";
const taskOptionsByView = new WeakMap<EditorView, EditorTaskOptions>();
export const pendingTaskMoveIds = (view: EditorView) => taskOptionsByView.get(view)?.getPendingMoveIds?.();
// WebView2 wraps the original clipboard fragment in Windows CF_HTML.
// Accept only that envelope. The payload must still match byte for byte.
function clipboardFragment(html: string) {
  return (
    /^<html>\s*<body>\s*<!--StartFragment-->([\s\S]*)<!--EndFragment-->\s*<\/body>\s*<\/html>$/i.exec(html)?.[1] ?? html
  );
}
type CutReceipt = { slice: Slice; ids: string[]; text: string; html: string };

export function tasksIn(doc: ProseMirrorNode) {
  const tasks: Array<{ node: ProseMirrorNode; pos: number; ordinal: number }> = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "list_item" && typeof node.attrs.checked === "boolean") {
      tasks.push({ node, pos, ordinal: tasks.length });
    }
  });
  return tasks;
}

export function editorTaskBindings(doc: ProseMirrorNode): EditorTaskBinding[] {
  return tasksIn(doc).map(({ node, ordinal }) => ({
    id: String(node.attrs.taskId ?? ""),
    ordinal,
    ...(node.attrs.taskUnbound ? { unbound: true as const } : {}),
  }));
}

export function editorTaskTarget(state: EditorState, position: number): EditorTaskTarget | null {
  const task = tasksIn(state.doc).find(({ pos }) => pos === position);
  if (!task) return null;
  return {
    id: String(task.node.attrs.taskId ?? ""),
    ordinal: task.ordinal,
    ...(task.node.attrs.taskUnbound ? { unbound: true as const } : {}),
    text: task.node.firstChild?.textContent ?? "",
    status: task.node.attrs.canceled ? "CANCELED" : task.node.attrs.checked ? "DONE" : "OPEN",
  };
}

function copyWithTaskIdentities(fragment: Fragment, newId: () => string | null): Fragment {
  const nodes: ProseMirrorNode[] = [];
  let changed = false;
  fragment.forEach((node) => {
    const copy = copyNodeWithTaskIdentities(node, newId);
    nodes.push(copy);
    changed ||= copy !== node;
  });
  return changed ? Fragment.fromArray(nodes) : fragment;
}

function copyNodeWithTaskIdentities(node: ProseMirrorNode, newId: () => string | null): ProseMirrorNode {
  const content = copyWithTaskIdentities(node.content, newId);
  if (node.type.name !== "list_item") return node.copy(content);
  const taskId = typeof node.attrs.checked === "boolean" ? newId() : null;
  return node.type.create({ ...node.attrs, taskId, taskUnbound: false }, content, node.marks);
}

/** Assign IDs before inserting so history can replay the same task identities. */
export function copyBlockTaskIdentities(node: ProseMirrorNode) {
  return copyNodeWithTaskIdentities(node, () => globalThis.crypto.randomUUID());
}

/** Strip private identity from clipboard copies, including in-app copied slices. */
export function resetPastedTaskIdentities(slice: Slice) {
  return new Slice(
    copyWithTaskIdentities(slice.content, () => null),
    slice.openStart,
    slice.openEnd,
  );
}

export function isInternalTaskDropMove(
  view: Pick<EditorView, "dragging" | "someProp">,
  event: Pick<DragEvent, "altKey" | "ctrlKey">,
  mac = browser.mac,
): boolean {
  if (!view.dragging) return false;
  let copy: boolean | undefined;
  view.someProp("dragCopies", (test) => {
    copy = copy || test(event as DragEvent);
  });
  return copy !== undefined ? !copy : !(mac ? event.altKey : event.ctrlKey);
}

export function createTaskIdentityPlugin(options?: EditorTaskOptions) {
  return $prose(() => {
    let internalDropMove = false;
    let cutReceipt: CutReceipt | null = null;
    let pendingCutPaste: CutReceipt | null = null;
    let originalDragSlice: Slice | null = null;
    const clearCutReceipt = () => {
      cutReceipt = null;
      pendingCutPaste = null;
    };
    return new Plugin({
      key: taskIdentityKey,
      props: {
        // ProseMirror includes ancestor attrs in data-pm-slice context. Sanitize
        // that context as well as the schema's ordinary HTML representation.
        transformCopied: resetPastedTaskIdentities,
        // ProseMirror runs transformPasted for internal drop slices as well.
        // Record its public dragCopies decision before that transformation.
        handleDOMEvents: {
          dragstart(view) {
            originalDragSlice = view.state.selection.content();
            return false;
          },
          dragend() {
            originalDragSlice = null;
            return false;
          },
          drop(view, event) {
            internalDropMove = isInternalTaskDropMove(view, event as DragEvent);
            queueMicrotask(() => {
              internalDropMove = false;
              originalDragSlice = null;
            });
            return false;
          },
          copy() {
            clearCutReceipt();
            return false;
          },
          cut(view) {
            clearCutReceipt();
            if (!view.editable || view.state.selection.empty) return false;
            const { from, to } = view.state.selection;
            const selected = tasksIn(view.state.doc).filter(
              ({ pos, node }) => pos >= from && pos + node.nodeSize <= to,
            );
            if (!selected.length) return false;
            const slice = view.state.selection.content();
            const serialized = view.serializeForClipboard(slice);
            // Identity stays only in this editor's transient receipt. Clipboard
            // text and HTML still use the ordinary portable serializers.
            cutReceipt = {
              slice,
              ids: selected.map(({ node }) => String(node.attrs.taskId)),
              text: serialized.text,
              html: serialized.dom.innerHTML,
            };
            return false;
          },
          paste(view, event) {
            const data = (event as ClipboardEvent).clipboardData;
            const receipt = cutReceipt;
            if (!view.editable || !data || !receipt) return false;
            const activeIds = new Set(tasksIn(view.state.doc).map(({ node }) => node.attrs.taskId));
            const matches =
              data.getData("text/plain").replace(/\r\n?/g, "\n") === receipt.text.replace(/\r\n?/g, "\n") &&
              clipboardFragment(data.getData("text/html")) === receipt.html;
            if (!matches || receipt.ids.some((id) => activeIds.has(id))) {
              clearCutReceipt();
              return false;
            }
            pendingCutPaste = receipt;
            queueMicrotask(() => {
              if (pendingCutPaste === receipt) pendingCutPaste = null;
            });
            return false;
          },
        },
        transformPasted(slice, view) {
          if (internalDropMove && view.dragging) return originalDragSlice ?? slice;
          if (pendingCutPaste) {
            const original = pendingCutPaste.slice;
            clearCutReceipt();
            return original;
          }
          return resetPastedTaskIdentities(slice);
        },
      },
      appendTransaction(transactions, oldState, newState) {
        if (
          transactions.some(
            (transaction) =>
              transaction.getMeta(externalMarkdownPatchMeta) || transaction.getMeta(taskIdentityMeta) === "hydrate",
          )
        ) {
          clearCutReceipt();
          originalDragSlice = null;
        }
        if (!transactions.some((transaction) => transaction.docChanged)) return null;
        const tasks = tasksIn(newState.doc);
        const tasksByPosition = new Map(tasks.map((task) => [task.pos, task]));
        const preferred = new Map<string, number>();
        // If a duplicated node carries an ID, retain it on the mapped original.
        for (const { node, pos } of tasksIn(oldState.doc)) {
          const id = node.attrs.taskId;
          if (typeof id !== "string" || !id) continue;
          let mapped = pos;
          for (const transaction of transactions) mapped = transaction.mapping.map(mapped, 1);
          const match = tasksByPosition.get(mapped);
          if (match?.node.attrs.taskId === id) preferred.set(id, mapped);
        }
        const seen = new Set<string>();
        const tr = newState.tr;
        for (const { node, pos } of tasks) {
          let id = typeof node.attrs.taskId === "string" ? node.attrs.taskId : "";
          if (!id || seen.has(id) || (preferred.has(id) && preferred.get(id) !== pos)) {
            id = globalThis.crypto.randomUUID();
            tr.setNodeAttribute(pos, "taskId", id);
            tr.setNodeAttribute(pos, "taskUnbound", false);
          }
          seen.add(id);
        }
        newState.doc.descendants((node, pos) => {
          if (
            node.type.name === "list_item" &&
            node.attrs.checked == null &&
            (node.attrs.taskId || node.attrs.canceled)
          ) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, taskId: null, taskUnbound: false, canceled: false });
          }
        });
        if (!tr.docChanged) return null;
        return tr.setMeta(taskIdentityKey, true).setMeta(taskIdentityMeta, true).setMeta("addToHistory", false);
      },
      view(view) {
        if (options) taskOptionsByView.set(view, options);
        const ownerDocument = view.dom.ownerDocument;
        const outsideClipboard = (event: Event) => {
          // Native cut removes its target node before this document listener.
          // The original event path still proves which editor owned the cut.
          if (!event.composedPath().includes(view.dom) && !view.dom.contains(event.target as Node)) clearCutReceipt();
        };
        for (const event of ["copy", "cut", "paste"]) ownerDocument.addEventListener(event, outsideClipboard);
        let last = "";
        const emit = () => {
          const bindings = editorTaskBindings(view.state.doc);
          const value = JSON.stringify(bindings);
          if (last === value) return;
          last = value;
          options?.onBindingsChange?.(bindings);
        };
        const tr = view.state.tr;
        for (const { node, pos, ordinal } of tasksIn(view.state.doc)) {
          if (node.attrs.taskId) continue;
          tr.setNodeAttribute(
            pos,
            "taskId",
            options?.getBindings().find((binding) => binding.ordinal === ordinal)?.id || globalThis.crypto.randomUUID(),
          );
        }
        // Initial attribute hydration is outside history and cannot serialize IDs.
        if (tr.docChanged)
          queueMicrotask(() => {
            if (!view.isDestroyed)
              view.dispatch(
                tr.setMeta("addToHistory", false).setMeta(taskIdentityKey, true).setMeta(taskIdentityMeta, true),
              );
          });
        else emit();
        return {
          update(view, previous) {
            if (view.state.doc !== previous.doc) emit();
          },
          destroy() {
            taskOptionsByView.delete(view);
            clearCutReceipt();
            originalDragSlice = null;
            for (const event of ["copy", "cut", "paste"]) ownerDocument.removeEventListener(event, outsideClipboard);
          },
        };
      },
    });
  });
}

export function refreshTaskBindings(editor: Editor, options?: EditorTaskOptions) {
  if (!options || editor.status !== EditorStatus.Created) return;
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const bindings = options.getBindings();
    const tr = view.state.tr;
    for (const { node, pos, ordinal } of tasksIn(view.state.doc)) {
      const id = bindings.find((binding) => binding.ordinal === ordinal)?.id;
      const binding = bindings.find((binding) => binding.ordinal === ordinal);
      if (id && (id !== node.attrs.taskId || Boolean(binding?.unbound) !== Boolean(node.attrs.taskUnbound))) {
        tr.setNodeAttribute(pos, "taskId", id).setNodeAttribute(pos, "taskUnbound", Boolean(binding?.unbound));
      }
    }
    if (tr.docChanged)
      view.dispatch(
        tr.setMeta("addToHistory", false).setMeta(taskIdentityKey, true).setMeta(taskIdentityMeta, "hydrate"),
      );
  });
}

export function focusEditorTask(editor: Editor, id: string): boolean {
  if (editor.status !== EditorStatus.Created) return false;
  return editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const task = tasksIn(view.state.doc).find(({ node }) => node.attrs.taskId === id);
    if (!task) return false;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(task.pos + 2))).scrollIntoView(),
    );
    view.focus();
    return true;
  });
}

/** Restore keyboard access after a menu's task becomes inert, without opening
 * the mobile keyboard or scrolling the editor back to its old text selection. */
export function focusTaskMenuAfterMove(editor: Editor, id: string): boolean {
  if (editor.status !== EditorStatus.Created) return false;
  return editor.action((ctx) => {
    const root = ctx.get(editorViewCtx).dom;
    const moved = [...root.querySelectorAll<HTMLElement>(".milkdown-list-item-block")].find(
      (element) => element.dataset.taskId === id,
    );
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".kakdela-task-menu-button")].filter(
      (button) => !button.closest("[inert]") && !moved?.contains(button),
    );
    const next =
      buttons.find((button) => moved && moved.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING) ??
      buttons.at(-1);
    if (!next) return false;
    next.focus({ preventScroll: true });
    return true;
  });
}
