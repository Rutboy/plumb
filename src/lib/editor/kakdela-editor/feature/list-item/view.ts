import { editorText } from "@/i18n";
// Adapted from @milkdown/components 7.22.1 (MIT); see ../../LICENSE.crepe.
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import type { EditorView, NodeViewConstructor } from "@milkdown/kit/prose/view";

import { listItemSchema } from "@milkdown/kit/preset/commonmark";
import { TextSelection } from "@milkdown/kit/prose/state";
import { $view } from "@milkdown/kit/utils";
import DOMPurify from "dompurify";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { listItemBlockConfig } from "./config";
import { editorTaskTarget, type EditorTaskAction } from "./tasks";
import { TaskItemMenu } from "./task-menu";

// All list items mounted for the same document and caret need one selection
// repair. Replaying a transaction per row repeatedly updates the entire view.
const selectionFrames = new WeakMap<
  EditorView,
  {
    doc: ProseMirrorNode;
    selection: TextSelection;
    frame: number;
    items: number;
  }
>();

function scheduleSelection(view: EditorView) {
  const { doc, selection } = view.state;
  if (!(selection instanceof TextSelection)) return;
  const pending = selectionFrames.get(view);
  if (pending?.doc === doc && pending.selection.eq(selection)) {
    pending.items++;
    return pending.frame;
  }
  const owner = view.dom.ownerDocument.defaultView ?? window;
  if (pending) owner.cancelAnimationFrame(pending.frame);
  const frame = owner.requestAnimationFrame(() => {
    if (selectionFrames.get(view)?.frame !== frame) return;
    selectionFrames.delete(view);
    if (view.isDestroyed || view.composing) return;
    const { state } = view;
    // Input rules can mount the view between typed characters. Never rewind
    // a caret that advanced while the next frame was pending.
    if (state.doc !== doc || !state.selection.eq(selection)) return;
    const { anchor, head } = selection;
    if (anchor > doc.content.size || head > doc.content.size) return;
    view.dispatch(state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))));
  });
  selectionFrames.set(view, { doc, selection, frame, items: 1 });
  return frame;
}

function releaseSelection(view: EditorView, frame: number | undefined) {
  const pending = selectionFrames.get(view);
  if (!pending || pending.frame !== frame || --pending.items) return;
  selectionFrames.delete(view);
  (view.dom.ownerDocument.defaultView ?? window).cancelAnimationFrame(frame);
}

export const listItemBlockView = $view(
  listItemSchema.node,
  (ctx): NodeViewConstructor =>
    (initialNode, view, getPos) => {
      const dom = view.dom.ownerDocument.createElement("div");
      dom.className = "milkdown-list-item-block";
      const item = view.dom.ownerDocument.createElement("li");
      item.className = "list-item";
      const labelWrapper = view.dom.ownerDocument.createElement("div");
      labelWrapper.className = "label-wrapper";
      labelWrapper.setAttribute("contenteditable", "false");
      const label = view.dom.ownerDocument.createElement("span");
      label.className = "milkdown-icon label";
      const children = view.dom.ownerDocument.createElement("div");
      children.className = "children";
      const contentDOM = view.dom.ownerDocument.createElement("div");
      contentDOM.dataset.contentDom = "true";
      contentDOM.className = "content-dom";
      children.append(contentDOM);
      labelWrapper.append(label);
      item.append(labelWrapper, children);
      dom.append(item);
      const menuHost = view.dom.ownerDocument.createElement("div");
      menuHost.className = "kakdela-task-menu-host";
      menuHost.setAttribute("contenteditable", "false");
      let menuRoot: Root | null = null;
      const activeReasons = new Set<string>();
      let highlightObserver: ResizeObserver | null = null;
      const measureHighlight = () => {
        const first = contentDOM.firstElementChild;
        if (!first || !activeReasons.size) return;
        const row = item.getBoundingClientRect();
        const text = first.getBoundingClientRect();
        item.style.setProperty("--task-row-height", `${Math.max(text.bottom - row.top, menuHost.offsetHeight)}px`);
      };
      const setMenuActive = (active: boolean, reason: string) => {
        if (active) activeReasons.add(reason);
        else activeReasons.delete(reason);
        item.toggleAttribute("data-task-menu-active", activeReasons.size > 0);
        highlightObserver?.disconnect();
        if (activeReasons.size) {
          measureHighlight();
          if (typeof ResizeObserver !== "undefined") {
            highlightObserver ??= new ResizeObserver(measureHighlight);
            highlightObserver.observe(item);
            if (contentDOM.firstElementChild) highlightObserver.observe(contentDOM.firstElementChild);
          }
        }
      };

      const config = ctx.get(listItemBlockConfig.key);
      let node: ProseMirrorNode = initialNode;
      let moveFrame = 0;
      let moving = false;
      let initialized = false;
      const updateMove = () => {
        const pending =
          typeof node.attrs.checked === "boolean" &&
          config.tasks?.getPendingMoveIds?.().has(String(node.attrs.taskId)) === true;
        dom.dataset.taskId = String(node.attrs.taskId ?? "");
        if (initialized && moving === pending) return;
        const animate = initialized && dom.isConnected;
        initialized = true;
        moving = pending;
        if (moveFrame) cancelAnimationFrame(moveFrame);
        dom.inert = pending;
        if (pending) {
          dom.setAttribute("aria-hidden", "true");
          if (animate) {
            dom.style.height = `${dom.getBoundingClientRect().height}px`;
            // Commit the starting size once; CSS owns the short collapse.
            dom.getBoundingClientRect();
          }
          moveFrame = requestAnimationFrame(() => {
            moveFrame = 0;
            // NodeViews can mount with an already queued move after an offline
            // reload. Dispatching in their constructor reenters EditorView
            // before docView exists. Wait until the DOM/view are installed.
            if (view.isDestroyed || !dom.isConnected) return;
            const pos = getPos();
            const { selection, doc } = view.state;
            // Preserve selections outside the disappearing subtree.
            if (pos != null && selection.from >= pos && selection.to <= pos + node.nodeSize) {
              const next = pos + node.nodeSize;
              const target = next < doc.content.size ? next : Math.max(0, pos - 1);
              view.dispatch(
                view.state.tr
                  .setSelection(TextSelection.near(doc.resolve(target), next < doc.content.size ? 1 : -1))
                  .setMeta("addToHistory", false),
              );
            }
            dom.dataset.taskMove = "pending";
            dom.style.height = "0px";
          });
          if (!animate) {
            dom.dataset.taskMove = "pending";
            dom.style.height = "0px";
          }
        } else {
          dom.removeAttribute("aria-hidden");
          delete dom.dataset.taskMove;
          dom.style.removeProperty("height");
        }
      };
      const bindAttrs = (nextNode: ProseMirrorNode) => {
        node = nextNode;
        const checked = nextNode.attrs.checked as boolean | null | undefined;
        const canceled = Boolean(nextNode.attrs.canceled);
        const listType = String(nextNode.attrs.listType ?? "");
        label.className = [
          "milkdown-icon",
          "label",
          checked == null
            ? listType === "bullet"
              ? "bullet"
              : "ordered"
            : canceled
              ? "canceled"
              : checked
                ? "checked"
                : "unchecked",
          !view.editable && "readonly",
        ]
          .filter(Boolean)
          .join(" ");
        label.innerHTML = DOMPurify.sanitize(
          config
            .renderLabel({
              label: String(nextNode.attrs.label ?? ""),
              listType,
              checked,
              canceled,
              readonly: !view.editable,
            })
            .trim(),
        );
        if (checked != null) {
          labelWrapper.setAttribute("role", "checkbox");
          labelWrapper.setAttribute("aria-disabled", String(!view.editable));
          labelWrapper.setAttribute(
            "aria-description",
            nextNode.firstChild?.textContent || editorText("Задача без текста"),
          );
          labelWrapper.setAttribute("aria-checked", String(checked));
          labelWrapper.setAttribute(
            "aria-label",
            canceled
              ? editorText("Отменено. Открыть задачу")
              : checked
                ? editorText("Завершённая задача")
                : editorText("Выполнить задачу"),
          );
          labelWrapper.tabIndex = view.editable ? 0 : -1;
        } else {
          labelWrapper.removeAttribute("role");
          labelWrapper.removeAttribute("aria-disabled");
          labelWrapper.removeAttribute("aria-description");
          labelWrapper.removeAttribute("aria-checked");
          labelWrapper.removeAttribute("aria-label");
          labelWrapper.removeAttribute("tabindex");
        }
        if (checked != null && view.editable && config.tasks?.onAction) {
          if (!menuHost.isConnected) item.append(menuHost);
          menuRoot ??= createRoot(menuHost);
          const position = getPos();
          const task = position == null ? null : editorTaskTarget(view.state, position);
          if (task)
            menuRoot.render(
              createElement(TaskItemMenu, {
                task,
                sourceKind: config.tasks?.sourceKind,
                onActiveChange: setMenuActive,
                onAction(action: EditorTaskAction) {
                  const currentPosition = getPos();
                  const current = currentPosition == null ? null : editorTaskTarget(view.state, currentPosition);
                  if (current && view.editable) config.tasks?.onAction?.(action, current);
                },
              }),
            );
        } else {
          menuRoot?.unmount();
          menuRoot = null;
          menuHost.remove();
          activeReasons.clear();
          item.removeAttribute("data-task-menu-active");
          highlightObserver?.disconnect();
        }
      };
      bindAttrs(initialNode);
      updateMove();
      const unsubscribeMoves = config.tasks?.subscribePendingMoves?.(updateMove);

      const onLabelPointerDown = (event: PointerEvent) => {
        event.stopPropagation();
        event.preventDefault();
        const checked = node.attrs.checked as boolean | null | undefined;
        if (!view.editable || checked == null) return;
        const position = getPos();
        if (position == null) return;
        if (!view.hasFocus()) view.focus();
        const task = editorTaskTarget(view.state, position);
        if (task?.status === "OPEN" && config.tasks?.onBeforeComplete?.(task)) return;
        view.dispatch(
          view.state.tr
            .setNodeAttribute(position, "checked", node.attrs.canceled ? false : !checked)
            .setNodeAttribute(position, "canceled", false),
        );
        const updated = editorTaskTarget(view.state, position);
        if (updated) config.tasks?.onAction?.(updated.status === "DONE" ? "complete" : "reopen", updated);
      };
      labelWrapper.addEventListener("pointerdown", onLabelPointerDown);
      const onLabelKeyDown = (event: KeyboardEvent) => {
        if (event.key !== " " && event.key !== "Enter") return;
        onLabelPointerDown(event as unknown as PointerEvent);
      };
      labelWrapper.addEventListener("keydown", onLabelKeyDown);

      const selectionFrame = scheduleSelection(view);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type !== initialNode.type) return false;
          if (
            updatedNode.sameMarkup(node) &&
            updatedNode.content.eq(node.content) &&
            view.editable === !label.classList.contains("readonly")
          )
            return true;
          bindAttrs(updatedNode);
          updateMove();
          return true;
        },
        ignoreMutation(mutation) {
          if ((mutation.type as unknown) === "selection") return false;
          if (contentDOM === mutation.target && mutation.type === "attributes") return true;
          return !contentDOM.contains(mutation.target);
        },
        stopEvent(event) {
          return menuHost.contains(event.target as Node);
        },
        selectNode() {
          dom.classList.add("selected");
          item.classList.add("ProseMirror-selectednode");
        },
        deselectNode() {
          dom.classList.remove("selected");
          item.classList.remove("ProseMirror-selectednode");
        },
        destroy() {
          unsubscribeMoves?.();
          if (moveFrame) cancelAnimationFrame(moveFrame);
          highlightObserver?.disconnect();
          releaseSelection(view, selectionFrame);
          labelWrapper.removeEventListener("pointerdown", onLabelPointerDown);
          labelWrapper.removeEventListener("keydown", onLabelKeyDown);
          menuRoot?.unmount();
          dom.remove();
        },
      };
    },
);
