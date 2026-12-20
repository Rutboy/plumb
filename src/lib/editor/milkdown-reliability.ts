import { IMAGE_DATA_TYPE, imageBlockSchema } from "@/lib/editor/kakdela-editor/feature/image-block/schema";
import { EditorStatus, editorViewCtx, parserCtx, serializerCtx, type Editor } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { computeDocDiff } from "@milkdown/kit/plugin/diff";
import { imageSchema } from "@milkdown/kit/preset/commonmark";
import { Plugin, PluginKey, Selection, TextSelection } from "@milkdown/kit/prose/state";
import { $prose, replaceAll } from "@milkdown/kit/utils";
import { prepareMarkdownForMilkdown } from "@/lib/editor/markdown-compat";
import { automaticTrailingLineMeta, externalMarkdownPatchMeta } from "@/lib/editor/transaction-meta";
import { referenceDefinitionsAttribute } from "@/lib/editor/kakdela-editor/core/reference-definitions";
import {
  audioEntryMeta,
  connectionIdentityKey,
  editorTaskBindings,
  taskIdentityMeta,
} from "@/lib/editor/kakdela-editor";
import {
  IMAGE_DISPLAY_WIDTH_ATTRIBUTE,
  normalizeImageDisplayWidth,
  parseImageMarkdownMetadata,
  serializeImageMarkdownMetadata,
} from "@/lib/images/markdown-size";

export type MarkdownPersistenceController = {
  applyingExternal: boolean;
  dirtySinceEmit: boolean;
  expectedPropMarkdown: string;
  lastSerializedMarkdown: string;
  localRevision: number;
  pendingNestedControl: { position: number; value: string } | null;
  destructiveBarrier: boolean;
  suppressUntilLocalEdit: boolean;
};

type PersistenceCallbacks = {
  onChange(markdown: string): void;
  onDirty(): void;
  onSettled?(markdown: string): void;
};

export function createMarkdownPersistenceController(initialMarkdown: string): MarkdownPersistenceController {
  return {
    applyingExternal: false,
    dirtySinceEmit: false,
    expectedPropMarkdown: initialMarkdown,
    lastSerializedMarkdown: initialMarkdown,
    localRevision: 0,
    pendingNestedControl: null,
    destructiveBarrier: false,
    suppressUntilLocalEdit: false,
  };
}

/**
 * Acknowledge an official `markdownUpdated` callback and the local transaction
 * tracked by the reliability plugin.
 */
export function acceptMarkdownUpdate(
  controller: MarkdownPersistenceController,
  markdown: string,
  onChange: (markdown: string) => void,
  onSettled?: (markdown: string) => void,
): void {
  if (controller.destructiveBarrier) return;
  if (controller.suppressUntilLocalEdit) {
    if (!controller.pendingNestedControl) controller.dirtySinceEmit = false;
    return;
  }
  const wasDirty = controller.dirtySinceEmit;
  const nestedControlPending = controller.pendingNestedControl !== null;
  if (!nestedControlPending) controller.dirtySinceEmit = false;
  const next = markdown;
  if (next === controller.lastSerializedMarkdown) {
    if (wasDirty && !nestedControlPending) onSettled?.(next);
    return;
  }
  controller.lastSerializedMarkdown = next;
  controller.expectedPropMarkdown = next;
  onChange(next);
}

/**
 * Replace Milkdown 7.22.1's internal ratio-in-alt convention with explicit
 * document semantics. Authored alt remains its own node attribute, while a
 * user-selected display width round-trips through portable `alt|width`
 * Markdown. A nullable runtime alt still distinguishes a new empty picker
 * block (`null`) from authored `![]()` (`""`).
 */
export function configureReliableImageBlockSchema(ctx: Ctx): void {
  ctx.update(imageBlockSchema.key, (previous) => (schemaCtx) => {
    const schema = previous(schemaCtx);

    return {
      ...schema,
      attrs: {
        ...schema.attrs,
        alt: { default: null, validate: "string|null" },
        [IMAGE_DISPLAY_WIDTH_ATTRIBUTE]: { default: null, validate: "number|null" },
      },
      parseDOM: [
        {
          tag: `img[data-type="${IMAGE_DATA_TYPE}"]`,
          priority: 100,
          getAttrs(dom) {
            if (!(dom instanceof HTMLElement)) return false;
            return {
              src: dom.getAttribute("src") || "",
              caption: dom.getAttribute("caption") ?? dom.getAttribute("title") ?? "",
              // `ratio` remains an upstream NodeView compatibility field, but
              // it is no longer canonical document metadata.
              ratio: 1,
              alt: dom.getAttribute("alt"),
              [IMAGE_DISPLAY_WIDTH_ATTRIBUTE]: normalizeImageDisplayWidth(dom.getAttribute("data-display-width")),
            };
          },
        },
      ],
      toDOM(node) {
        return [
          "img",
          {
            "data-type": IMAGE_DATA_TYPE,
            src: node.attrs.src,
            caption: node.attrs.caption,
            // `title` is the standard HTML clipboard representation consumed
            // by Milkdown's ordinary inline image schema and external editors.
            title: node.attrs.caption,
            alt: node.attrs.alt,
            "data-display-width": normalizeImageDisplayWidth(node.attrs[IMAGE_DISPLAY_WIDTH_ATTRIBUTE]),
          },
        ];
      },
      parseMarkdown: {
        match: ({ type }) => type === "image-block",
        runner(state, node, type) {
          const src = typeof node.url === "string" ? node.url : "";
          const caption = typeof node.title === "string" ? node.title : "";
          const metadata = parseImageMarkdownMetadata(node.alt);

          state.addNode(type, {
            src,
            caption,
            ratio: 1,
            alt: metadata.alt,
            [IMAGE_DISPLAY_WIDTH_ATTRIBUTE]: metadata.displayWidth,
          });
        },
      },
      toMarkdown: {
        match: (node) => node.type.name === "image-block",
        runner(state, node) {
          const src = typeof node.attrs.src === "string" ? node.attrs.src : "";
          if (src.trim() === "" && node.attrs.alt === null) return;

          state.openNode("paragraph");
          state.addNode("image", undefined, undefined, {
            title: node.attrs.caption,
            url: src,
            alt: serializeImageMarkdownMetadata(node.attrs.alt, node.attrs[IMAGE_DISPLAY_WIDTH_ATTRIBUTE]),
          });
          state.closeNode();
        },
      },
    };
  });
}

/**
 * CommonMark's stock image DOM parser falls back from an absent/empty `title`
 * to `alt`. That changes `![alt](url)` into `![alt](url "alt")` after an HTML
 * clipboard round trip. Preserve the two Markdown fields independently.
 */
export function configureReliableImageClipboardSchema(ctx: Ctx): void {
  ctx.update(imageSchema.key, (previous) => (schemaCtx) => {
    const schema = previous(schemaCtx);

    return {
      ...schema,
      parseMarkdown: {
        ...schema.parseMarkdown,
        runner(state, node, type) {
          // mdast uses null for an omitted inline title; ProseMirror expects strings.
          state.addNode(type, {
            src: typeof node.url === "string" ? node.url : "",
            alt: typeof node.alt === "string" ? node.alt : "",
            title: typeof node.title === "string" ? node.title : "",
          });
        },
      },
      parseDOM: [
        {
          tag: "img[src]",
          getAttrs(dom) {
            if (!(dom instanceof HTMLElement)) return false;
            return {
              src: dom.getAttribute("src") || "",
              alt: dom.getAttribute("alt") ?? "",
              title: dom.getAttribute("title") ?? "",
            };
          },
        },
      ],
    };
  });
}

/**
 * Flush nested controls before contexts are removed. Owned captions normally
 * dispatch on input; this also protects an active native control during teardown.
 */
export function installReliableEditorLifecycle(editor: Editor): void {
  editor.onStatusChange((status) => {
    if (status !== EditorStatus.OnDestroy) return;
    flushActiveNestedEditorControl(editor);
  });
}

/**
 * Commit nested Milkdown NodeView controls while their DOM is still mounted. React
 * removes host nodes before Milkdown's passive destroy cleanup, so callers
 * also invoke this from a layout-effect cleanup on actual component unmount.
 */
export function flushActiveNestedEditorControl(editor: Editor, preserveFocus = false): void {
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const activeElement = view.dom.ownerDocument.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== view.dom && view.dom.contains(activeElement)) {
      if (preserveFocus && activeElement.matches(".milkdown-image-block input.caption-input")) {
        const block = activeElement.closest(".milkdown-image-block");
        if (!block) return;
        const position = view.posAtDOM(block, 0);
        const image = view.state.doc.nodeAt(position);
        const value = (activeElement as HTMLInputElement).value;
        // A legacy title may differ from alt. Opening/teardown alone must not
        // rewrite it; an uncommitted field value updates both attributes.
        const description = image?.attrs.alt || image?.attrs.caption || "";
        if (image?.type.name === "image-block" && description !== value) {
          view.dispatch(
            view.state.tr.setNodeAttribute(position, "alt", value).setNodeAttribute(position, "caption", value),
          );
        }
        return;
      }
      view.focus();
    }
  });
}

/**
 * The official listener plugin debounces `markdownUpdated` and cancels that
 * callback on destroy. This public ProseMirror plugin marks the draft dirty
 * synchronously and serializes the pending document during teardown.
 */
export function createReliableMarkdownListener(
  controller: MarkdownPersistenceController,
  callbacks: () => PersistenceCallbacks,
) {
  type PersistenceRevisionState = { revision: number; automaticTrailingLines: number };
  const persistentRevisionKey = new PluginKey<PersistenceRevisionState>("kakdela-markdown-persistence");

  return $prose(
    (ctx) =>
      new Plugin({
        key: persistentRevisionKey,
        state: {
          init: () => ({ revision: 0, automaticTrailingLines: 0 }),
          apply(transaction, value) {
            if (!transaction.docChanged) return value;
            if (transaction.getMeta(automaticTrailingLineMeta)) {
              return { ...value, automaticTrailingLines: value.automaticTrailingLines + 1 };
            }
            if (transaction.getMeta(taskIdentityMeta) || transaction.getMeta(audioEntryMeta)) return value;
            // Resolving stored Wiki/member identities changes transient mark
            // attributes, never canonical Markdown or the user's local revision.
            if (transaction.getMeta(connectionIdentityKey) === "hydrate") return value;
            const pendingNestedControl = controller.pendingNestedControl;
            if (pendingNestedControl) {
              const mapped = transaction.mapping.mapResult(pendingNestedControl.position, 1);
              const mappedImage = mapped.deleted ? null : transaction.doc.nodeAt(mapped.pos);
              const captionCommitted = transaction.steps.some((step, index) => {
                const json = step.toJSON() as {
                  stepType?: string;
                  pos?: number;
                  attr?: string;
                  value?: unknown;
                };
                if (
                  json.stepType !== "attr" ||
                  json.attr !== "caption" ||
                  json.value !== pendingNestedControl.value ||
                  typeof json.pos !== "number"
                )
                  return false;
                const positionBeforeStep = transaction.mapping
                  .slice(0, index)
                  .mapResult(pendingNestedControl.position, 1);
                return !positionBeforeStep.deleted && positionBeforeStep.pos === json.pos;
              });

              if (
                !mappedImage ||
                mappedImage.type.name !== "image-block" ||
                !mappedImage.attrs.src ||
                (captionCommitted && mappedImage.attrs.caption === pendingNestedControl.value)
              )
                controller.pendingNestedControl = null;
              else {
                controller.pendingNestedControl = {
                  position: mapped.pos,
                  value: pendingNestedControl.value,
                };
              }
            }
            if (transaction.getMeta(externalMarkdownPatchMeta)) {
              return value;
            }
            return { ...value, revision: value.revision + 1 };
          },
        },
        view(initialView) {
          // Capture after EditorViewReady but before teardown: Milkdown removes
          // context slices before ProseMirror destroys plugin views.
          const serialize = ctx.get(serializerCtx);
          // Parsing can canonicalize source spelling even before the first user
          // edit. Treat the mounted document as the emitted baseline so opening
          // a note alone never schedules an autosave.
          controller.lastSerializedMarkdown = serialize(initialView.state.doc);
          let latestView = initialView;
          let emitTimer: ReturnType<typeof setTimeout> | null = null;
          const emit = () => {
            const serialized = serialize(latestView.state.doc);
            const currentCallbacks = callbacks();
            acceptMarkdownUpdate(controller, serialized, currentCallbacks.onChange, currentCallbacks.onSettled);
          };
          const scheduleEmit = () => {
            if (emitTimer) return;
            // Bound local persistence even during uninterrupted typing. Cloud
            // debounce belongs to the outbox; teardown still emits synchronously.
            emitTimer = setTimeout(() => {
              emitTimer = null;
              emit();
            }, 220);
          };
          const markDirty = (schedule = true) => {
            if (controller.destructiveBarrier) {
              controller.dirtySinceEmit = true;
              controller.localRevision += 1;
              callbacks().onDirty();
              return;
            }
            controller.suppressUntilLocalEdit = false;
            controller.dirtySinceEmit = true;
            controller.localRevision += 1;
            callbacks().onDirty();
            if (schedule) scheduleEmit();
          };
          const onNestedInput = (event: Event) => {
            // Guard the native caption input before its NodeView handler dispatches.
            // Other image fields dispatch their own attrs and must not create a
            // caption-only pending barrier that their transactions cannot clear.
            const target = event.target;
            const ownerWindow = latestView.dom.ownerDocument.defaultView ?? window;
            if (
              !(target instanceof ownerWindow.HTMLInputElement) ||
              target.type !== "text" ||
              !target.matches(".caption-input")
            )
              return;
            if (!latestView.dom.contains(target)) return;
            try {
              const nodeView = target.closest(".milkdown-image-block");
              if (!nodeView) return;
              const position = latestView.posAtDOM(nodeView, 0);
              const image = latestView.state.doc.nodeAt(position);
              if (image?.type.name !== "image-block" || !image.attrs.src) return;
              controller.pendingNestedControl = { position, value: target.value };
            } catch {
              return;
            }
            // Let the caption transaction schedule canonical serialization.
            markDirty(false);
          };
          initialView.dom.addEventListener("input", onNestedInput, true);

          return {
            update(view, previousState) {
              latestView = view;
              if (controller.applyingExternal) return;
              const current = persistentRevisionKey.getState(view.state);
              const previous = persistentRevisionKey.getState(previousState);
              if (current?.revision !== previous?.revision) {
                markDirty();
              } else if (
                !controller.dirtySinceEmit &&
                current?.automaticTrailingLines !== previous?.automaticTrailingLines
              ) {
                // Keep the landing line visible without treating its settled
                // serialization as a user edit on this clean document.
                controller.lastSerializedMarkdown = serialize(view.state.doc);
              }
            },
            destroy() {
              if (emitTimer) clearTimeout(emitTimer);
              latestView.dom.removeEventListener("input", onNestedInput, true);
              // The lifecycle hook above has already flushed any active nested
              // control while Milkdown's contexts were still available.
              emit();
            },
          };
        },
      }),
  );
}

/**
 * Clear inherited inline marks when ArrowRight is used at a formatted edge.
 * Compatibility for milkdown#2413; remove after an upstream release fixes it.
 */
export const clearStoredMarksAtTextblockEnd = $prose(
  () =>
    new Plugin({
      props: {
        handleKeyDown(view, event) {
          if (event.key !== "ArrowRight" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey)
            return false;
          const { selection, storedMarks } = view.state;
          if (!selection.empty) {
            if (
              !(selection instanceof TextSelection) ||
              !selection.$to.parent.isTextblock ||
              selection.$to.parentOffset !== selection.$to.parent.content.size
            )
              return false;
            view.dispatch(
              view.state.tr.setSelection(TextSelection.create(view.state.doc, selection.to)).setStoredMarks([]),
            );
            return true;
          }
          if (!selection.$from.parent.isTextblock) return false;
          if (selection.$from.parentOffset !== selection.$from.parent.content.size) return false;
          // When another block follows, native ArrowRight navigation must win.
          // Only consume the key at the final document edge where the browser has
          // nowhere to move and Milkdown would otherwise keep the active mark.
          if (Selection.findFrom(view.state.doc.resolve(Math.min(selection.to + 1, view.state.doc.content.size)), 1))
            return false;
          const activeMarks = storedMarks ?? selection.$from.marks();
          if (activeMarks.length === 0) return false;
          view.dispatch(view.state.tr.setStoredMarks([]));
          return true;
        },
      },
    }),
);

function patchEditorDocument(editor: Editor, controller: MarkdownPersistenceController, markdown: string): boolean {
  return editor.action((ctx) => {
    let parsed = ctx.get(parserCtx)(prepareMarkdownForMilkdown(markdown));
    if (!parsed) return false;

    const view = ctx.get(editorViewCtx);
    const serialize = ctx.get(serializerCtx);
    controller.expectedPropMarkdown = markdown;
    controller.lastSerializedMarkdown = serialize(parsed);
    const { doc, selection } = view.state;
    if (
      view.hasFocus() &&
      selection instanceof TextSelection &&
      selection.empty &&
      selection.$head.depth === 1 &&
      selection.$head.parent.type.name === "paragraph" &&
      selection.$head.parent.content.size === 0
    ) {
      // Markdown cannot round-trip empty paragraphs at EOF. A clean server
      // echo must not delete the live insertion line between Enter and typing.
      // Only preserve that tail when the entire preceding document serializes
      // identically; real remote content changes still use the normal patch.
      let tailStart = doc.content.size;
      for (let index = doc.childCount - 1; index > 0; index--) {
        const node = doc.child(index);
        if (node.type.name !== "paragraph" || node.content.size !== 0) break;
        tailStart -= node.nodeSize;
      }
      if (
        tailStart < doc.content.size &&
        selection.$head.before(1) >= tailStart &&
        serialize(doc.copy(doc.content.cut(0, tailStart))) === controller.lastSerializedMarkdown
      ) {
        parsed = parsed.copy(parsed.content.append(doc.content.cut(tailStart)));
        controller.lastSerializedMarkdown = serialize(parsed);
      }
    }
    // A server echo confirms presentation without replacing the document.
    // Runtime identity hydration remains its own public editor transaction.
    if (
      view.state.doc.childCount === parsed.childCount &&
      serialize(view.state.doc) === controller.lastSerializedMarkdown &&
      JSON.stringify(editorTaskBindings(view.state.doc)) === JSON.stringify(editorTaskBindings(parsed))
    )
      return true;
    if (view.state.doc.eq(parsed)) {
      view.dispatch(view.state.tr.setMeta("addToHistory", false).setMeta(externalMarkdownPatchMeta, true));
      return true;
    }

    let transaction = view.state.tr;
    try {
      // milkdown#2396 exposes this public diff helper specifically so runtime
      // Markdown refreshes can preserve the current selection and editor view.
      const changes = computeDocDiff(transaction.doc, parsed, {
        ignoreAttrs: { heading: ["id"] },
      });
      for (let index = changes.length - 1; index >= 0; index -= 1) {
        const change = changes[index];
        transaction = transaction.replace(change.fromA, change.toA, parsed.slice(change.fromB, change.toB));
      }
    } catch {
      // The public diff helper deliberately rejects a few structurally
      // ambiguous ranges. A full document transaction is a safe fallback and
      // still maps/clamps the existing selection through ProseMirror.
      transaction = transaction.replaceWith(0, transaction.doc.content.size, parsed.content);
    }
    transaction.setDocAttribute(referenceDefinitionsAttribute, parsed.attrs[referenceDefinitionsAttribute]);
    transaction.setMeta("addToHistory", false);
    transaction.setMeta(externalMarkdownPatchMeta, true);

    controller.applyingExternal = true;
    try {
      view.dispatch(transaction);
    } finally {
      controller.applyingExternal = false;
    }
    return true;
  });
}

/**
 * Apply a clean server refresh without remounting the editor. During IME
 * composition the patch waits for `compositionend`, and the returned cleanup
 * prevents an obsolete refresh from winning later.
 */
export function applyExternalMarkdown(
  editor: Editor,
  controller: MarkdownPersistenceController,
  markdown: string,
): () => void {
  let disposed = false;
  const expectedLocalRevision = controller.localRevision;
  if (controller.dirtySinceEmit) return () => undefined;
  let composingDom: HTMLElement | null = null;
  let compositionEnd: (() => void) | null = null;
  let composing = false;

  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    composing = view.composing;
    if (!composing) return;

    composingDom = view.dom;
    compositionEnd = () => {
      composingDom = null;
      compositionEnd = null;
      // ProseMirror flushes composition DOM changes in a microtask. Queue our
      // decision behind that public event turn so a committed IME transaction
      // advances localRevision before we consider applying the remote value.
      queueMicrotask(() => {
        if (!disposed && controller.localRevision === expectedLocalRevision) {
          patchEditorDocument(editor, controller, markdown);
        }
      });
    };
    view.dom.addEventListener("compositionend", compositionEnd, { once: true });
  });
  if (!composing) patchEditorDocument(editor, controller, markdown);

  return () => {
    disposed = true;
    if (composingDom && compositionEnd) composingDom.removeEventListener("compositionend", compositionEnd);
  };
}

/**
 * Intentionally replace a local draft after an explicit destructive choice
 * (server conflict resolution or deletion). This is deliberately separate
 * from the clean-refresh path above: stale debounced listener callbacks and
 * teardown serialization are ignored until the next real local transaction.
 */
export function replaceMarkdownDiscardingLocalDraft(
  editor: Editor,
  controller: MarkdownPersistenceController,
  markdown: string,
): boolean {
  // Commit/clear any debounced public NodeView control while all Milkdown
  // contexts are alive; the transaction is intentionally discarded below.
  editor.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const activeElement = view.dom.ownerDocument.activeElement;
    if (activeElement instanceof HTMLElement && activeElement !== view.dom && view.dom.contains(activeElement))
      view.focus();
  });
  return editor.action((ctx) => {
    const prepared = prepareMarkdownForMilkdown(markdown);
    const parsed = ctx.get(parserCtx)(prepared);
    if (!parsed) return false;

    controller.dirtySinceEmit = false;
    controller.pendingNestedControl = null;
    controller.destructiveBarrier = false;
    controller.suppressUntilLocalEdit = true;
    controller.expectedPropMarkdown = markdown;
    controller.applyingExternal = true;
    try {
      // Milkdown's documented `flush` path recreates EditorState with the
      // configured schema and plugins. That deliberately drops both history
      // stacks so Undo/Redo cannot resurrect the discarded local document.
      replaceAll(prepared, true)(ctx);
    } finally {
      controller.applyingExternal = false;
    }
    controller.lastSerializedMarkdown = ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc);
    return true;
  });
}

export function suppressPendingMarkdown(controller: MarkdownPersistenceController, markdown: string): void {
  controller.dirtySinceEmit = false;
  controller.pendingNestedControl = null;
  controller.destructiveBarrier = false;
  controller.suppressUntilLocalEdit = true;
  controller.expectedPropMarkdown = markdown;
  controller.lastSerializedMarkdown = markdown;
}

export function beginDestructiveMarkdownBarrier(controller: MarkdownPersistenceController): void {
  controller.destructiveBarrier = true;
  controller.suppressUntilLocalEdit = true;
}

export function cancelDestructiveMarkdownBarrier(controller: MarkdownPersistenceController): void {
  controller.destructiveBarrier = false;
  controller.suppressUntilLocalEdit = false;
  controller.dirtySinceEmit = true;
}
