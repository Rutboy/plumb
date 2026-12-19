import { editorText, getLanguage } from "@/i18n";
import type { Mark } from "@milkdown/kit/prose/model";
import { closeHistory, isHistoryTransaction, undo } from "@milkdown/kit/prose/history";
import {
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
} from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet, type EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { toast } from "sonner";

import { createTapTracker } from "@/lib/ui/pointer-tap";
import {
  extendBlockTarget,
  getBlockTarget,
  getBlockTargetAtHit,
  getBlockTargetAtIndex,
  getBlockTargetRanges,
  getBlockTargetRange,
  getWholeListTarget,
  type BlockTarget,
} from "../../commands/block-target";
import { duplicateBlock, getBlockDuplication } from "../../commands/duplicate-block";
import { BlockDuplicateStep } from "../../commands/block-duplicate-step";
import {
  canMoveBlockTarget,
  getBlockMove,
  lastMoveIndex,
  moveBlock,
  type BlockDestination,
  type MoveDirection,
} from "../../commands/move-block";
import { BlockMoveStep } from "../../commands/block-move-step";

export type BlockActionsPresentation = "desktop" | "compact";
type BlockActionId =
  "whole-list" | "select-neighbors" | "move-up" | "move-down" | "choose-destination" | "duplicate" | "remove-note-file";
type MoveBoundary = { position: number; index: number };
type BlockAction = { id: BlockActionId; target: BlockTarget; disabled?: boolean; reason?: string };
type SelectionSnapshot = { selection: Selection; marks: readonly Mark[] | null };
type BlockActionsSession = {
  menu?: {
    target: BlockTarget;
    presentation: BlockActionsPresentation;
    keyboard: boolean;
    restore?: SelectionSnapshot;
  };
  selected?: BlockTarget;
  picker?: { anchor: BlockTarget; candidate: BlockTarget; presentation: BlockActionsPresentation };
  moving?: { source: BlockTarget; candidate: MoveBoundary; presentation: BlockActionsPresentation };
};
type BlockActionsState = BlockActionsSession & { decorations: DecorationSet };
const key = new PluginKey<BlockActionsState | null>("KAKDELA_BLOCK_ACTIONS");
const blockFeedback = new WeakMap<EditorView, string | number>();

export const getBlockActions = (state: EditorState) => key.getState(state) ?? null;

function getInvokedTarget(state: EditorState, presentation: BlockActionsPresentation, handle?: number) {
  const { selected } = getBlockActions(state) ?? {};
  if (selected && (handle === undefined || (handle >= selected.from && handle < selected.to))) return selected;
  return getBlockTarget(state, presentation === "compact" ? { wholeTable: true } : { handle });
}

function show(view: EditorView, session: BlockActionsSession | null, snapshot?: SelectionSnapshot) {
  const tr = view.state.tr.setMeta(key, session).setMeta("addToHistory", false);
  if (snapshot) tr.setSelection(snapshot.selection).setStoredMarks(snapshot.marks);
  view.dispatch(tr);
}

export function openBlockActions(
  view: EditorView,
  presentation: BlockActionsPresentation,
  handle?: number,
  keyboard = false,
) {
  if (!view.editable || view.composing || key.getState(view.state) === undefined) return false;
  const { selected, picker, moving, menu: previousMenu } = getBlockActions(view.state) ?? {};
  const target = getInvokedTarget(view.state, presentation, handle);
  if (!target || picker || moving) return false;
  const node = target.$from.parent.child(target.startIndex);
  const { selection, storedMarks: marks, doc } = view.state;
  // The desktop grip explicitly chooses a node when starting at a caret,
  // retaining native cut/copy. A text range or cell selection stays native.
  const pickNode =
    presentation === "desktop" &&
    target.endIndex === target.startIndex + 1 &&
    ((selection instanceof TextSelection && selection.empty) ||
      (selection instanceof NodeSelection && selection.from !== target.from)) &&
    node.type.name !== "table" &&
    NodeSelection.isSelectable(node);
  const restore = previousMenu?.restore ?? (pickNode ? { selection, marks } : undefined);
  show(
    view,
    {
      selected: target === selected ? selected : undefined,
      menu: { target, presentation, keyboard, restore },
    },
    pickNode ? { selection: NodeSelection.create(doc, target.from), marks: null } : undefined,
  );
  return true;
}

export function closeBlockActions(view: EditorView, clearSelection = false) {
  const current = getBlockActions(view.state);
  if (current)
    show(view, !clearSelection && current.selected ? { selected: current.selected } : null, current.menu?.restore);
}

function findMoveBoundary(view: EditorView, target: BlockTarget, index: number, step: 1 | -1): MoveBoundary | null {
  if (!canMoveBlockTarget(view, target)) return null;
  const limit = lastMoveIndex(target);
  while (index >= 0 && index <= limit) {
    if (index >= target.startIndex && index <= target.endIndex) {
      index = step < 0 ? target.startIndex - 1 : target.endIndex + 1;
      continue;
    }
    const position = target.$from.posAtIndex(index);
    if (getBlockMove(view.state, target, position, view)) return { position, index };
    index += step;
  }
  return null;
}

function firstMoveBoundary(view: EditorView, target: BlockTarget) {
  return (
    findMoveBoundary(view, target, target.endIndex + 1, 1) ?? findMoveBoundary(view, target, target.startIndex - 1, -1)
  );
}

function getAvailableItems(view: EditorView, target: BlockTarget): BlockAction[] {
  const up = Boolean(getBlockMove(view.state, target, "up", view));
  const down = Boolean(getBlockMove(view.state, target, "down", view));
  const items: BlockAction[] = [
    { id: "move-up", target, disabled: !up },
    { id: "move-down", target, disabled: !down },
    { id: "choose-destination", target, disabled: !(up || down || firstMoveBoundary(view, target)) },
  ];
  const list = getWholeListTarget(target);
  if (list) items.push({ id: "whole-list", target: list });
  if (target.$from.depth === 0 && target.endIndex - target.startIndex === 1 && target.$from.parent.childCount > 1)
    items.push({ id: "select-neighbors", target });
  const duplication = getBlockDuplication(view, target);
  if (duplication)
    items.push({ id: "duplicate", target, disabled: Boolean(duplication.disabled), reason: duplication.disabled });
  const node = target.$from.nodeAfter;
  if (target.endIndex === target.startIndex + 1 && node?.type.name === "note-file" && node.attrs.src) {
    items.push({ id: "remove-note-file", target });
  }
  return items;
}

export function getBlockActionsPopupRole(state: EditorState, presentation: BlockActionsPresentation, handle?: number) {
  const { menu } = getBlockActions(state) ?? {};
  const target = menu?.presentation === presentation ? menu.target : getInvokedTarget(state, presentation, handle);
  if (!target) return undefined;
  return "menu";
}

export function getBlockActionItems(view: EditorView) {
  const menu = getBlockActions(view.state)?.menu;
  if (!view.editable || view.composing || !menu || menu.target.$from.doc !== view.state.doc) return [];
  return getAvailableItems(view, menu.target);
}

function showBlockFeedback(view: EditorView, message: string, reverted: string, notify: typeof toast.success = toast) {
  if (!view.hasFocus()) view.focus();
  const document = view.state.doc;
  const notification = notify(message, {
    id: blockFeedback.get(view),
    action: {
      label: editorText("Отменить"),
      onClick: () => {
        if (view.isDestroyed || !view.editable || view.composing || view.state.doc !== document) return;
        if (undo(view.state, view.dispatch)) {
          if (!view.hasFocus()) view.focus();
          toast(reverted);
        }
      },
    },
  });
  blockFeedback.set(view, notification);
}

export function commitBlockMove(view: EditorView, target: BlockTarget, destination: BlockDestination) {
  const current = getBlockActions(view.state);
  const restore = current?.menu?.restore;
  const moved = moveBlock(
    view.state,
    target,
    destination,
    (tr, selected) => {
      // The grip's temporary Copy/Cut selection is UI state. History should
      // bookmark the actual selection the user had before opening the menu.
      if (restore) show(view, current, restore);
      view.dispatch(tr.setMeta(key, { selected } satisfies BlockActionsSession));
    },
    view,
    restore?.selection,
    restore?.marks,
  );
  if (!moved) return false;
  showBlockFeedback(
    view,
    target.endIndex - target.startIndex > 1
      ? editorText("Блоки перемещены")
      : target.$from.nodeAfter?.type.name === "table"
        ? editorText("Таблица перемещена")
        : editorText("Блок перемещён"),
    editorText("Перемещение отменено"),
  );
  return true;
}

function commitBlockDuplication(view: EditorView, target: BlockTarget) {
  const current = getBlockActions(view.state);
  const restore = current?.menu?.restore;
  const duplicated = duplicateBlock(view, target, (tr, selected) => {
    // Bookmark the source for Undo, including when its table grip was
    // opened from a different caret without changing native selection.
    const inSource = (selection: Selection) =>
      selection.from >= target.from && selection.from < target.to && selection.to <= target.to;
    if (restore && inSource(restore.selection)) {
      show(view, current, restore);
    } else if (!inSource(view.state.selection)) {
      const node = target.$from.nodeAfter;
      const source =
        node?.isAtom && NodeSelection.isSelectable(node)
          ? NodeSelection.create(view.state.doc, target.from)
          : Selection.findFrom(target.$from, 1, true);
      if (source && inSource(source)) show(view, current, { selection: source, marks: null });
    }
    view.dispatch(tr.setMeta(key, { selected } satisfies BlockActionsSession));
    // Milkdown can synchronously assign derived heading anchors. Reattach
    // the frame to the same copy after that size-preserving normalization.
    if (view.state.doc !== tr.before && !getBlockActions(view.state)?.selected) {
      const updated = getBlockTargetRange(view.state.doc, selected.from, 1);
      if (updated?.to === selected.to) show(view, { selected: updated });
    }
  });
  if (!duplicated) return false;
  showBlockFeedback(view, editorText("Блок продублирован"), editorText("Дублирование отменено"), toast.success);
  return true;
}

export function moveSelectedBlocks(view: EditorView, direction: MoveDirection) {
  const session = getBlockActions(view.state);
  if (session?.moving || session?.picker) return false;
  const target = session?.menu?.target ?? session?.selected ?? getBlockTarget(view.state);
  return target ? commitBlockMove(view, target, direction) : false;
}

export function getMoveBoundaryAtCoords(view: EditorView, target: BlockTarget, x: number, y: number) {
  if (target.$from.doc !== view.state.doc) return null;
  const hit = view.posAtCoords({ left: x, top: y });
  const sibling = hit && (getBlockTargetAtHit(target, hit.inside) ?? getBlockTargetAtHit(target, hit.pos));
  if (!sibling || (sibling.startIndex >= target.startIndex && sibling.startIndex < target.endIndex)) return null;
  const element = view.nodeDOM(sibling.from);
  if (!(element instanceof HTMLElement)) return null;
  const rect = element.getBoundingClientRect();
  const before = y < rect.top + rect.height / 2;
  return {
    element,
    rect,
    before,
    position: before ? sibling.from : sibling.to,
    index: before ? sibling.startIndex : sibling.endIndex,
  };
}

export function runBlockAction(view: EditorView, id: BlockActionId) {
  const action = getBlockActionItems(view).find((item) => item.id === id);
  if (!action || action.disabled) return false;
  const { target } = action;
  if (id === "move-up" || id === "move-down") {
    return commitBlockMove(view, target, id === "move-up" ? "up" : "down");
  }
  if (id === "duplicate") return commitBlockDuplication(view, target);
  if (id === "remove-note-file") {
    const current = getBlockActions(view.state);
    if (current?.menu?.restore) show(view, current, current.menu.restore);
    const tr = closeHistory(view.state.tr.delete(target.from, target.to));
    if (!tr.docChanged) return false;
    view.dispatch(tr.setMeta(key, null).scrollIntoView());
    view.dispatch(closeHistory(view.state.tr).setMeta("addToHistory", false));
    showBlockFeedback(view, editorText("Файл удалён из заметки"), editorText("Удаление отменено"));
    return true;
  }
  if (id === "choose-destination") {
    const candidate = firstMoveBoundary(view, target);
    if (!candidate) return false;
    const current = getBlockActions(view.state)!;
    const menu = current.menu!;
    const feedback = blockFeedback.get(view);
    if (feedback !== undefined) toast.dismiss(feedback);
    show(
      view,
      { selected: current.selected, moving: { source: target, candidate, presentation: menu.presentation } },
      menu.restore,
    );
    return true;
  }
  if (id === "whole-list") {
    const menu = getBlockActions(view.state)!.menu!;
    const native = view.state.selection;
    const container = target.$from.parent.child(target.startIndex);
    const selectContainer =
      menu.presentation === "desktop" &&
      native instanceof NodeSelection &&
      native.from === menu.target.from &&
      NodeSelection.isSelectable(container);
    const restore =
      menu.restore ?? (selectContainer ? { selection: native, marks: view.state.storedMarks } : undefined);
    show(
      view,
      { selected: target, menu: { ...menu, target, restore } },
      selectContainer ? { selection: NodeSelection.create(view.state.doc, target.from), marks: null } : undefined,
    );
  } else {
    const candidate =
      getBlockTargetAtIndex(target, target.endIndex) ?? getBlockTargetAtIndex(target, target.startIndex - 1);
    if (!candidate) return false;
    const menu = getBlockActions(view.state)!.menu!;
    show(view, { picker: { anchor: target, candidate, presentation: menu.presentation } }, menu.restore);
  }
  return true;
}

export function completeBlockRange(view: EditorView, end: BlockTarget) {
  const picker = getBlockActions(view.state)?.picker;
  if (
    !view.editable ||
    view.composing ||
    !picker ||
    end.from === picker.anchor.from ||
    end.$from.doc !== view.state.doc
  )
    return false;
  const selected = extendBlockTarget(picker.anchor, end);
  if (!selected) return false;
  show(view, { selected });
  return true;
}

export function blockTargetLabel(target: BlockTarget): string {
  const count = target.endIndex - target.startIndex;
  if (count > 1) {
    const ending = count % 100 >= 11 && count % 100 <= 14 ? 0 : count % 10;
    const language = getLanguage();
    const name =
      language === "en"
        ? editorText("блоков")
        : ending === 1
          ? editorText("блок")
          : ending >= 2 && ending <= 4
            ? editorText("блока")
            : editorText("блоков");
    return `${new Intl.NumberFormat(language).format(count)} ${name}`;
  }
  const node = target.$from.parent.child(target.startIndex);
  switch (node.type.name) {
    case "paragraph":
      return editorText("Абзац");
    case "heading":
      return editorText("Заголовок");
    case "table":
      return editorText("Таблица");
    case "blockquote":
      return editorText("Цитата");
    case "callout":
      return editorText("Врезка");
    case "list_item":
      return node.attrs.checked != null ? editorText("Пункт задачи") : editorText("Пункт списка");
    case "bullet_list":
      return node.firstChild?.attrs.checked != null ? editorText("Список задач") : editorText("Маркированный список");
    case "ordered_list":
      return editorText("Нумерованный список");
    case "code_block":
      return editorText("Блок кода");
    case "hr":
      return editorText("Разделитель");
    case "image-block":
      return editorText("Изображение");
    case "audio-block":
      return editorText("Аудио");
    case "note-file":
      return editorText("Файл");
    case "footnote_definition":
      return editorText("Сноска");
    default:
      return editorText("Блок");
  }
}

function decorate(doc: EditorState["doc"], session: BlockActionsSession) {
  const target = session.menu?.target ?? session.selected ?? session.picker?.anchor ?? session.moving?.source;
  if (!target) return DecorationSet.empty;
  // Keep the browser's own text highlight when a native multi-block range
  // invokes the menu. Explicit ranges instead decorate the full siblings.
  const showScope = !session.menu || session.selected || target.endIndex - target.startIndex === 1;
  const decorations = showScope
    ? getBlockTargetRanges(target).map(({ from, to }) =>
        Decoration.node(from, to, { class: "kakdela-block-actions-scope" }),
      )
    : [];
  const candidate = session.picker?.candidate;
  if (candidate) {
    decorations.push(
      Decoration.node(candidate.from, candidate.to, {
        class: "kakdela-block-actions-candidate",
      }),
    );
    decorations.push(
      Decoration.widget(
        candidate.to,
        (view) => {
          const button = view.dom.ownerDocument.createElement("button");
          button.type = "button";
          button.className = "editor-block-range-end";
          button.textContent = editorText("Выбрать до этого блока");
          button.addEventListener("mousedown", (event) => event.preventDefault());
          button.addEventListener("click", () => {
            if (completeBlockRange(view, candidate) && !view.hasFocus()) view.focus();
          });
          return button;
        },
        { side: -1, stopEvent: () => true },
      ),
    );
  }
  const moving = session.moving;
  if (moving) {
    decorations.push(
      Decoration.widget(
        moving.candidate.position,
        (view) => {
          const owner = view.dom.ownerDocument;
          const line = owner.createElement("div");
          line.className = "editor-block-move-destination";
          line.setAttribute("data-block-actions-control", "");
          const button = owner.createElement("button");
          button.type = "button";
          button.className = "editor-block-move-insert";
          // Lucide ArrowDownToLine, mounted with the ProseMirror widget.
          const svg = owner.createElementNS("http://www.w3.org/2000/svg", "svg");
          svg.setAttribute("viewBox", "0 0 24 24");
          svg.setAttribute("aria-hidden", "true");
          const path = owner.createElementNS(svg.namespaceURI, "path");
          path.setAttribute("d", "M12 2v14m-5-5 5 5 5-5M5 22h14");
          svg.append(path);
          button.append(svg, editorText("Вставить сюда"));
          button.addEventListener("mousedown", (event) => event.preventDefault());
          button.addEventListener("click", () => commitBlockMove(view, moving.source, moving.candidate.position));
          line.append(button);
          return line;
        },
        { side: -1, stopEvent: () => true },
      ),
    );
  }
  return DecorationSet.create(doc, decorations);
}

export const blockActions = $prose(() => {
  return new Plugin<BlockActionsState | null>({
    key,
    state: {
      init: () => null,
      apply(transaction, previous, oldState) {
        let session = transaction.getMeta(key) as BlockActionsSession | null | undefined;
        if (transaction.docChanged && isHistoryTransaction(transaction)) {
          const index = transaction.steps.findIndex(
            (step) => step instanceof BlockMoveStep || (step instanceof BlockDuplicateStep && step.from === step.to),
          );
          const step = transaction.steps[index];
          if (step instanceof BlockMoveStep || step instanceof BlockDuplicateStep) {
            const from = transaction.mapping
              .slice(index + 1)
              .map(step instanceof BlockMoveStep ? step.movedFrom : step.from, 1);
            const selected = getBlockTargetRange(transaction.doc, from, step.slice.content.childCount);
            if (selected) session = { selected };
          }
        }
        if (transaction.docChanged && session === undefined) {
          // A trailing paragraph can be appended to a structural operation.
          const appended = transaction.getMeta("appendedTransaction") as typeof transaction | undefined;
          const selected = previous?.selected;
          const keepsScope =
            appended?.getMeta(key)?.selected || appended?.steps.some((step) => step instanceof BlockMoveStep);
          if (
            keepsScope &&
            selected &&
            transaction.doc.content.size >= selected.to &&
            oldState.doc.slice(selected.from, selected.to).eq(transaction.doc.slice(selected.from, selected.to))
          ) {
            const next = { selected: { ...selected, $from: transaction.doc.resolve(selected.from) } };
            return { ...next, decorations: decorate(transaction.doc, next) };
          }
          return null;
        }
        if (session === undefined) return transaction.selection.eq(oldState.selection) ? previous : null;
        return session && { ...session, decorations: decorate(transaction.doc, session) };
      },
    },
    view(view) {
      const ownerDocument = view.dom.ownerDocument;
      const tap = createTapTracker();
      let listening = false;
      let scrollFrame = 0;
      let pickerPointer: number | null = null;
      let suppressClick = false;
      const ownsControl = (target: Element) => {
        const control = target.closest("[data-block-actions-control]");
        const root = view.dom.parentElement;
        return (
          control &&
          (root?.contains(control) ||
            (control.id &&
              control.id ===
                root
                  ?.querySelector('[data-block-actions-control][aria-expanded="true"]')
                  ?.getAttribute("aria-controls")))
        );
      };
      const pointerDown = (event: PointerEvent) => {
        suppressClick = false;
        const current = getBlockActions(view.state);
        const target = event.target;
        if (!current) {
          syncListening();
          return;
        }
        if (!(target instanceof Element) || ownsControl(target)) return;
        if ((current.picker || current.moving) && view.dom.contains(target)) {
          if (
            !view.editable ||
            view.composing ||
            event.button !== 0 ||
            event.isPrimary === false ||
            target.closest(".editor-block-range-end")
          )
            return;
          pickerPointer = event.pointerId;
          suppressClick = true;
          tap.start(event);
          // Intercept before the task/media/table NodeViews handle pointerdown.
          // Native touch panning continues and cancels this pointer sequence.
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        closeBlockActions(view, true);
      };
      const pointerUp = (event: PointerEvent) => {
        if (pickerPointer !== event.pointerId) return;
        pickerPointer = null;
        event.stopPropagation();
        const { picker, moving } = getBlockActions(view.state) ?? {};
        if (!tap.finish(event)) return;
        if (moving) {
          updateMoveBoundary(event.clientX, event.clientY);
          if (!view.hasFocus()) view.focus();
          return;
        }
        if (!picker) return;
        const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const end = hit && getBlockTargetAtHit(picker.anchor, hit.inside >= 0 ? hit.inside : hit.pos);
        if (end && completeBlockRange(view, end) && !view.hasFocus()) view.focus();
      };
      const updateMoveBoundary = (x: number, y: number) => {
        const { moving, selected } = getBlockActions(view.state) ?? {};
        if (!moving) return;
        const hit = getMoveBoundaryAtCoords(view, moving.source, x, y);
        if (
          hit &&
          hit.position !== moving.candidate.position &&
          getBlockMove(view.state, moving.source, hit.position, view)
        ) {
          show(view, { selected, moving: { ...moving, candidate: { position: hit.position, index: hit.index } } });
        }
      };
      const scroll = (event: Event) => {
        const win = ownerDocument.defaultView;
        if (
          !win ||
          scrollFrame ||
          !getBlockActions(view.state)?.moving ||
          (event.target !== ownerDocument && !(event.target instanceof Element && event.target.contains(view.dom)))
        )
          return;
        scrollFrame = win.requestAnimationFrame(() => {
          scrollFrame = 0;
          const rect = view.dom.getBoundingClientRect();
          const container = event.target instanceof Element ? event.target.getBoundingClientRect() : rect;
          const topBar = view.dom.parentElement?.querySelector(".milkdown-top-bar")?.getBoundingClientRect();
          const top = Math.max(0, rect.top, container.top, topBar?.bottom ?? 0, win.visualViewport?.offsetTop ?? 0);
          const bottom = Math.min(
            rect.bottom,
            container.bottom,
            win.innerHeight,
            (win.visualViewport?.height ?? win.innerHeight) + (win.visualViewport?.offsetTop ?? 0),
          );
          if (bottom > top) updateMoveBoundary(rect.left + Math.min(rect.width / 2, 20), (top + bottom) / 2);
        });
      };
      const pointerMove = (event: PointerEvent) => tap.move(event);
      const pointerCancel = (event: PointerEvent) => {
        if (pickerPointer !== event.pointerId) return;
        pickerPointer = null;
        tap.cancel();
      };
      const click = (event: MouseEvent) => {
        if (!suppressClick || !event.detail || !(event.target instanceof Node) || !view.dom.contains(event.target))
          return;
        suppressClick = false;
        event.preventDefault();
        event.stopPropagation();
        syncListening();
      };
      const escape = (event: KeyboardEvent) => {
        if (
          event.key !== "Escape" ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.isComposing ||
          view.composing ||
          !view.editable ||
          view.dom.dataset.dragging === "true" ||
          !getBlockActions(view.state)
        )
          return;
        const target = event.target;
        if (!(target instanceof Element) || (!view.dom.contains(target) && !ownsControl(target))) return;
        // Consume this Escape before table controls use it to reveal their
        // keyboard handles. The next Escape follows the normal editor policy.
        event.preventDefault();
        event.stopPropagation();
        closeBlockActions(view, !getBlockActions(view.state)?.moving);
        if (!view.hasFocus()) view.focus();
      };
      const addListeners = () => {
        ownerDocument.addEventListener("pointerdown", pointerDown, true);
        ownerDocument.addEventListener("pointermove", pointerMove, { capture: true, passive: true });
        ownerDocument.addEventListener("pointerup", pointerUp, true);
        ownerDocument.addEventListener("pointercancel", pointerCancel, true);
        ownerDocument.addEventListener("click", click, true);
        ownerDocument.addEventListener("keydown", escape, true);
        ownerDocument.addEventListener("scroll", scroll, { capture: true, passive: true });
      };
      const removeListeners = () => {
        ownerDocument.removeEventListener("pointerdown", pointerDown, true);
        ownerDocument.removeEventListener("pointermove", pointerMove, true);
        ownerDocument.removeEventListener("pointerup", pointerUp, true);
        ownerDocument.removeEventListener("pointercancel", pointerCancel, true);
        ownerDocument.removeEventListener("click", click, true);
        ownerDocument.removeEventListener("keydown", escape, true);
        ownerDocument.removeEventListener("scroll", scroll, true);
        ownerDocument.defaultView?.cancelAnimationFrame(scrollFrame);
        scrollFrame = 0;
      };
      const syncListening = () => {
        const next = Boolean(getBlockActions(view.state) || suppressClick);
        if (listening === next) return;
        listening = next;
        if (listening) addListeners();
        else removeListeners();
      };
      return {
        update(view) {
          const current = getBlockActions(view.state);
          syncListening();
          if (!view.editable && current)
            queueMicrotask(() => {
              if (!view.isDestroyed && !view.editable) closeBlockActions(view, true);
            });
        },
        destroy: removeListeners,
      };
    },
    props: {
      decorations: (state) => getBlockActions(state)?.decorations,
      handleDOMEvents: {
        keydown(view, event) {
          const current = getBlockActions(view.state);
          if (!current || !view.editable || view.composing || event.isComposing) return false;
          const mod = event.ctrlKey || event.metaKey;
          const { picker, moving, selected } = current;
          if (moving && !mod && !event.altKey && !event.shiftKey) {
            if (event.key === "Enter") {
              event.preventDefault();
              commitBlockMove(view, moving.source, moving.candidate.position);
              return true;
            }
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (step) {
              event.preventDefault();
              const candidate = findMoveBoundary(view, moving.source, moving.candidate.index + step, step);
              if (candidate) {
                show(view, { selected, moving: { ...moving, candidate } });
                view.dom.querySelector(".editor-block-move-destination")?.scrollIntoView?.({ block: "nearest" });
              }
              return true;
            }
          }
          if (selected && !current.menu && !mod && !event.altKey && !event.shiftKey && event.key === "Enter") {
            const selection = view.state.selection;
            const caret =
              selection instanceof TextSelection
                ? Selection.near(selection.$head)
                : (Selection.findFrom(view.state.doc.resolve(selected.from), 1, true) ??
                  Selection.findFrom(view.state.doc.resolve(selected.to), -1, true));
            closeBlockActions(view, true);
            if (caret) show(view, null, { selection: caret, marks: view.state.storedMarks });
            event.preventDefault();
            return true;
          }
          if (picker && !mod && !event.altKey && !event.shiftKey) {
            if (event.key === "Enter") {
              event.preventDefault();
              return completeBlockRange(view, picker.candidate);
            }
            const delta = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (delta) {
              event.preventDefault();
              const next = picker.candidate.startIndex + delta;
              const candidate = getBlockTargetAtIndex(
                picker.anchor,
                next === picker.anchor.startIndex ? next + delta : next,
              );
              if (candidate) {
                show(view, { picker: { ...picker, candidate } });
                const element = view.nodeDOM(candidate.from);
                if (element instanceof HTMLElement) element.scrollIntoView?.({ block: "nearest" });
              }
              return true;
            }
          }
          if (!current.menu?.restore || ["Shift", "Control", "Meta", "Alt"].includes(event.key)) return false;
          if (mod && (/^[cx]$/i.test(event.key) || (event.shiftKey && /^Arrow(Up|Down)$/.test(event.key)))) {
            return false;
          }
          // Typing after opening the grip continues at the original text
          // selection. Native Copy/Cut and the existing move shortcut can
          // still use the explicitly selected node.
          closeBlockActions(view, true);
          return false;
        },
      },
    },
  });
});
