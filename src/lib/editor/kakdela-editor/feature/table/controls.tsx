import { editorText } from "@/i18n";
// Adapted from @milkdown/components 7.22.1 (MIT); see ../../LICENSE.crepe.
import type { Ctx } from "@milkdown/kit/ctx";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";

import { computePosition, detectOverflow, flip, offset, shift } from "@floating-ui/dom";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { findParent } from "@milkdown/kit/prose";
import {
  addColAfterCommand,
  addColBeforeCommand,
  addRowAfterCommand,
  addRowBeforeCommand,
  deleteSelectedCellsCommand,
  moveColCommand,
  moveRowCommand,
  selectColCommand,
  selectRowCommand,
  setAlignCommand,
} from "@milkdown/kit/preset/gfm";
import { CellSelection, findTable } from "@milkdown/kit/prose/tables";
import {
  useCallback,
  useEffect,
  useRef,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { EditorIcon } from "../../utils/icon";
import { createTapTracker } from "@/lib/ui/pointer-tap";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Ellipsis } from "lucide-react";
import type { TableBlockConfig } from "./config";

type ValueRef<T> = { value: T };
type CellIndex = [row: number, col: number];
type DragInfo = {
  startCoords: [x: number, y: number];
  startIndex: number;
  endIndex: number;
  type: "row" | "col";
};
type TableRefs = {
  dragPreviewRef: ValueRef<HTMLDivElement | undefined>;
  tableWrapperRef: ValueRef<HTMLDivElement | undefined>;
  contentWrapperRef: ValueRef<HTMLTableElement | undefined>;
  yLineHandleRef: ValueRef<HTMLDivElement | undefined>;
  xLineHandleRef: ValueRef<HTMLDivElement | undefined>;
  colHandleRef: ValueRef<HTMLDivElement | undefined>;
  rowHandleRef: ValueRef<HTMLDivElement | undefined>;
  hoverIndex: ValueRef<CellIndex>;
  lineHoverIndex: ValueRef<CellIndex>;
  dragInfo: ValueRef<DragInfo | undefined>;
};

function createRefs(): TableRefs {
  return {
    dragPreviewRef: { value: undefined },
    tableWrapperRef: { value: undefined },
    contentWrapperRef: { value: undefined },
    yLineHandleRef: { value: undefined },
    xLineHandleRef: { value: undefined },
    colHandleRef: { value: undefined },
    rowHandleRef: { value: undefined },
    hoverIndex: { value: [0, 0] },
    lineHoverIndex: { value: [-1, -1] },
    dragInfo: { value: undefined },
  };
}

function throttleEvent<EventType>(ownerWindow: Window, callback: (event: EventType) => void, delay: number) {
  let lastRun = 0;
  let timer: number | null = null;
  let pending: EventType | null = null;
  const run = () => {
    timer = null;
    lastRun = Date.now();
    const event = pending;
    pending = null;
    if (event) callback(event);
  };
  const handler = (event: EventType) => {
    pending = event;
    const remaining = delay - (Date.now() - lastRun);
    if (remaining <= 0) {
      if (timer !== null) ownerWindow.clearTimeout(timer);
      run();
    } else if (timer === null) {
      timer = ownerWindow.setTimeout(run, remaining);
    }
  };
  handler.cancel = () => {
    if (timer !== null) ownerWindow.clearTimeout(timer);
    timer = null;
    pending = null;
  };
  return handler;
}

function findNodeIndex(parent: ProseMirrorNode, child: ProseMirrorNode) {
  for (let index = 0; index < parent.childCount; index += 1) {
    if (parent.child(index) === child) return index;
  }
  return -1;
}

function findPointerIndex(event: PointerEvent, view: EditorView): CellIndex | undefined {
  try {
    const domCell = event.target instanceof Element ? event.target.closest("th, td") : null;
    const inside =
      domCell && view.dom.contains(domCell)
        ? view.posAtDOM(domCell, 0)
        : view.posAtCoords({ left: event.clientX, top: event.clientY })?.inside;
    if (inside == null || inside < 0) return;
    const position = view.state.doc.resolve(inside);
    const node = view.state.doc.nodeAt(inside);
    if (!node) return;
    const cellTypes = ["table_cell", "table_header"];
    const rowTypes = ["table_row", "table_header_row"];
    const cell = cellTypes.includes(node.type.name)
      ? node
      : findParent((candidate) => cellTypes.includes(candidate.type.name))(position)?.node;
    const row = findParent((candidate) => rowTypes.includes(candidate.type.name))(position)?.node;
    const table = findParent((candidate) => candidate.type.name === "table")(position)?.node;
    if (!cell || !row || !table) return;
    return [findNodeIndex(table, row), findNodeIndex(row, cell)];
  } catch {
    return;
  }
}

function relatedDOM(refs: TableRefs, [rowIndex, columnIndex]: CellIndex) {
  const content = refs.contentWrapperRef.value;
  const rows = content?.querySelectorAll("tr");
  const row = rows?.[rowIndex];
  const firstRow = rows?.[0];
  const headerCol = firstRow?.children[columnIndex];
  const col = row?.children[columnIndex];
  if (!content || !row || !headerCol || !col) return;
  return { row, col, headerCol };
}

function positionColumnHandle(refs: TableRefs, index: CellIndex, before?: (handle: HTMLDivElement) => void) {
  const handle = refs.colHandleRef.value;
  const dom = relatedDOM(refs, index);
  if (!handle || !dom) return;
  refs.hoverIndex.value = index;
  handle.dataset.show = "true";
  before?.(handle);
  void computePosition(dom.headerCol, handle, { placement: "top", middleware: [offset(8)] })
    .then(({ x, y }) =>
      Object.assign(handle.style, {
        left: `${x}px`,
        top: `${y}px`,
      }),
    )
    .catch(console.error);
}

function positionRowHandle(refs: TableRefs, index: CellIndex, before?: (handle: HTMLDivElement) => void) {
  const handle = refs.rowHandleRef.value;
  const dom = relatedDOM(refs, index);
  if (!handle || !dom) return;
  refs.hoverIndex.value = index;
  handle.dataset.show = "true";
  before?.(handle);
  void computePosition(dom.row, handle, { placement: "left", middleware: [offset(8)] })
    .then(({ x, y }) =>
      Object.assign(handle.style, {
        left: `${x}px`,
        top: `${y}px`,
      }),
    )
    .catch(console.error);
}

function recoverSelectedHandle(refs: TableRefs, view: EditorView, tableNode: ProseMirrorNode) {
  const { selection } = view.state;
  if (!(selection instanceof CellSelection)) return;
  const table = findTable(selection.$from);
  if (!table || table.node !== tableNode) return;
  if (selection.isColSelection()) {
    const column = selection.$head.index(selection.$head.depth - 1);
    positionColumnHandle(refs, [0, column], (handle) => {
      if (handle.querySelector<HTMLElement>(".button-group")?.dataset.show !== "true") showActions(handle);
    });
  } else if (selection.isRowSelection()) {
    const row = findParent((node) => node.type.name === "table_row" || node.type.name === "table_header_row")(
      selection.$head,
    );
    if (!row) return;
    const rowIndex = findNodeIndex(table.node, row.node);
    positionRowHandle(refs, [rowIndex, 0], (handle) => {
      const group = handle.querySelector<HTMLElement>(".button-group");
      if (group && rowIndex > 0 && group.dataset.show !== "true") showActions(handle);
    });
  }
}

function hideHandles(refs: TableRefs) {
  for (const ref of [refs.rowHandleRef, refs.colHandleRef, refs.yLineHandleRef, refs.xLineHandleRef]) {
    if (ref.value) {
      ref.value.dataset.show = "false";
      const group = ref.value.querySelector<HTMLElement>(".button-group");
      if (group) group.dataset.show = "false";
      resetInsertionActions(ref.value);
    }
  }
}

function resetInsertionActions(handle: HTMLDivElement | undefined) {
  handle?.querySelectorAll<HTMLButtonElement>(".table-insert-action").forEach((button) => {
    button.hidden = true;
  });
  const disclosure = handle?.querySelector<HTMLButtonElement>(".table-insertion-trigger");
  if (disclosure) disclosure.hidden = false;
}

function prepareSelectionActions(refs: TableRefs, activeHandle: HTMLDivElement | undefined) {
  for (const handle of [refs.rowHandleRef.value, refs.colHandleRef.value]) {
    resetInsertionActions(handle);
    if (handle !== activeHandle) {
      const group = handle?.querySelector<HTMLElement>(".button-group");
      if (group) group.dataset.show = "false";
    }
  }
}

function hideInsertion(refs: TableRefs) {
  refs.lineHoverIndex.value = [-1, -1];
  for (const handle of [refs.xLineHandleRef.value, refs.yLineHandleRef.value]) {
    if (handle) handle.dataset.show = "false";
  }
}

function showActions(handle: HTMLDivElement | undefined) {
  const group = handle?.querySelector<HTMLElement>(".button-group");
  if (!handle || !group) return;
  group.dataset.show = group.dataset.show === "true" ? "false" : "true";
  if (group.dataset.show !== "true") return;
  positionActions(handle, group);
}

function positionActions(handle: HTMLDivElement, group: HTMLElement) {
  const row = handle.dataset.role === "row-drag-handle";
  group.dataset.layout = row ? "vertical" : "horizontal";
  void computePosition(handle, group, {
    placement: row ? "left" : "top",
    middleware: [
      offset(8),
      row
        ? {
            name: "rowActionsLayout",
            async fn(state) {
              if (state.placement !== "left" || group.dataset.show !== "true") return {};
              // Use the actual clipping ancestors through Floating UI's public
              // middleware lifecycle. Viewport space alone can include the sidebar.
              if ((await detectOverflow(state, { padding: 8 })).left <= 0) return {};
              group.dataset.layout = "horizontal";
              return { reset: { placement: "right", rects: true } };
            },
          }
        : flip(),
      shift({ padding: 8, crossAxis: true }),
    ],
  })
    .then(({ x, y }) => {
      if (group.isConnected && group.dataset.show === "true")
        Object.assign(group.style, { left: `${x}px`, top: `${y}px` });
    })
    .catch(console.error);
}

function clearPreview(preview: HTMLDivElement) {
  const root = preview.querySelector("tbody");
  while (root?.firstChild) root.removeChild(root.firstChild);
  preview.dataset.show = "false";
}

function renderPreview(axis: "x" | "y", preview: HTMLDivElement, content: HTMLTableElement, index: number) {
  const previewRoot = preview.querySelector("tbody");
  const contentRoot = content.querySelector("tbody");
  if (!previewRoot || !contentRoot) return;
  const { width: tableWidth, height: tableHeight } = contentRoot.getBoundingClientRect();
  if (axis === "y") {
    const row = content.querySelectorAll("tr")[index];
    if (!row) return;
    previewRoot.append(row.cloneNode(true));
    Object.assign(preview.style, {
      width: `${tableWidth}px`,
      height: `${row.getBoundingClientRect().height}px`,
    });
  } else {
    let width: number | undefined;
    content.querySelectorAll("tr").forEach((row) => {
      const column = row.children[index];
      if (!column) return;
      width ??= column.getBoundingClientRect().width;
      const cloneRow = column.parentElement!.cloneNode(false);
      cloneRow.appendChild(column.cloneNode(true));
      previewRoot.appendChild(cloneRow);
    });
    Object.assign(preview.style, {
      width: `${width ?? 0}px`,
      height: `${tableHeight}px`,
    });
  }
  preview.dataset.show = "true";
}

function prepareDrag(refs: TableRefs) {
  const preview = refs.dragPreviewRef.value;
  const content = refs.contentWrapperRef.value;
  const contentRoot = content?.querySelector("tbody");
  const xHandle = refs.xLineHandleRef.value;
  const yHandle = refs.yLineHandleRef.value;
  const colHandle = refs.colHandleRef.value;
  const rowHandle = refs.rowHandleRef.value;
  if (!preview || !content || !contentRoot || !xHandle || !yHandle || !colHandle || !rowHandle) return;
  return { preview, content, contentRoot, xHandle, yHandle, colHandle, rowHandle };
}

function dragStart(axis: "x" | "y", refs: TableRefs, ctx: Ctx, event: DragEvent, ownerWindow: Window) {
  if (!ctx.get(editorViewCtx).editable) return;
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  const prepared = prepareDrag(refs);
  if (!prepared) return;
  ownerWindow.requestAnimationFrame(() => {
    const [rowIndex, columnIndex] = refs.hoverIndex.value;
    refs.dragInfo.value = {
      startCoords: [event.clientX, event.clientY],
      startIndex: axis === "y" ? rowIndex : columnIndex,
      endIndex: axis === "y" ? rowIndex : columnIndex,
      type: axis === "y" ? "row" : "col",
    };
    prepared.xHandle.dataset.displayType = axis === "y" ? "indicator" : "none";
    prepared.yHandle.dataset.displayType = axis === "x" ? "indicator" : "none";
    if (axis === "y") {
      prepared.colHandle.dataset.show = "false";
      prepared.rowHandle.querySelector<HTMLElement>(".button-group")!.dataset.show = "false";
    } else {
      prepared.rowHandle.dataset.show = "false";
      prepared.colHandle.querySelector<HTMLElement>(".button-group")!.dataset.show = "false";
    }
    clearPreview(prepared.preview);
    renderPreview(axis, prepared.preview, prepared.content, axis === "y" ? rowIndex : columnIndex);
    prepared.preview.dataset.direction = axis === "y" ? "vertical" : "horizontal";
  });
}

function findDragOverElement(elements: Element[], pointer: number, axis: "x" | "y"): [Element, number] | undefined {
  const start = axis === "x" ? "left" : "top";
  const end = axis === "x" ? "right" : "bottom";
  const index = elements.findIndex((element, elementIndex) => {
    const rect = element.getBoundingClientRect();
    return (
      (rect[start] <= pointer && pointer <= rect[end]) ||
      (elementIndex === elements.length - 1 && pointer > rect[end]) ||
      (elementIndex === 0 && pointer < rect[start])
    );
  });
  const element = elements[index];
  return element ? [element, index] : undefined;
}

type TableControlsProps = {
  view: EditorView;
  ctx: Ctx;
  getPos: () => number | undefined;
  config: TableBlockConfig;
  contentDOM: HTMLTableSectionElement;
  initialNode: ProseMirrorNode;
};

export function TableControls({ view, ctx, getPos, config, contentDOM, initialNode }: TableControlsProps) {
  const refsContainer = useRef<TableRefs>(createRefs());
  const ownerWindow = view.dom.ownerDocument.defaultView ?? window;
  const leaveTimer = useRef<number | null>(null);
  const tap = useRef(createTapTracker());
  const lastPointerType = useRef("mouse");
  const keyboardControls = useRef(false);
  const pointerMoveHandler = useRef<ReturnType<typeof throttleEvent<PointerEvent>> | null>(null);

  const cancelLeave = useCallback(() => {
    if (leaveTimer.current !== null) ownerWindow.clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  }, [ownerWindow]);

  const onPointerMove = useCallback(
    (event: PointerEvent) => {
      const refs = refsContainer.current;
      cancelLeave();
      if (!view.editable || event.buttons || refs.dragInfo.value) return;
      const active = view.dom.ownerDocument.activeElement;
      if (keyboardControls.current && active?.closest(".cell-handle") && view.dom.contains(active)) return;
      // Moving into the revealed button/guide keeps its target and position.
      if (event.target instanceof Element && event.target.closest(".line-handle, .cell-handle")) return;
      const index = findPointerIndex(event, view);
      const dom = index && relatedDOM(refs, index);
      const content = refs.contentWrapperRef.value;
      const rowHandle = refs.rowHandleRef.value;
      const colHandle = refs.colHandleRef.value;
      const xHandle = refs.xLineHandleRef.value;
      const yHandle = refs.yLineHandleRef.value;
      if (!index || !dom || !content || !rowHandle || !colHandle || !xHandle || !yHandle) {
        hideInsertion(refs);
        return;
      }
      const contentBounds = content.getBoundingClientRect();
      // Keep the same insertion boundary while traversing its corridor to the +.
      // In particular, a row boundary must not turn into a column at its corner.
      if (
        xHandle.dataset.show === "true" &&
        Math.abs(event.clientY - xHandle.getBoundingClientRect().top) < 8 &&
        event.clientX >= contentBounds.left - 8 &&
        event.clientX <= contentBounds.right + 8
      )
        return;
      if (
        yHandle.dataset.show === "true" &&
        Math.abs(event.clientX - yHandle.getBoundingClientRect().left) < 8 &&
        event.clientY >= contentBounds.top - 8 &&
        event.clientY <= contentBounds.bottom + 8
      )
        return;
      rowHandle.querySelector<HTMLElement>(".button-group")!.dataset.show = "false";
      colHandle.querySelector<HTMLElement>(".button-group")!.dataset.show = "false";
      const bounds = dom.col.getBoundingClientRect();
      const left = Math.abs(event.clientX - bounds.left) < 8;
      const right = Math.abs(bounds.right - event.clientX) < 8;
      const top = Math.abs(event.clientY - bounds.top) < 8;
      const bottom = Math.abs(bounds.bottom - event.clientY) < 8;
      const verticalBoundary = left || right;
      if (verticalBoundary || top || bottom) {
        xHandle.dataset.displayType = "tool";
        yHandle.dataset.displayType = "tool";
        const wrapper = refs.tableWrapperRef.value!;
        const wrapperBounds = wrapper.getBoundingClientRect();
        // Crossing a cell edge toward its grip keeps that grip reachable.
        // Corners have one unambiguous insertion axis, never two overlapping tools.
        if (verticalBoundary) {
          positionRowHandle(refs, index);
          colHandle.dataset.show = "false";
          refs.lineHoverIndex.value[1] = left ? index[1] : index[1] + 1;
          yHandle.dataset.show = "true";
          Object.assign(yHandle.style, {
            height: `${contentBounds.height}px`,
            left: `${(left ? bounds.left : bounds.right) - wrapperBounds.left + wrapper.scrollLeft}px`,
            top: `${contentBounds.top - wrapperBounds.top + wrapper.scrollTop}px`,
          });
        } else {
          positionColumnHandle(refs, index);
          rowHandle.dataset.show = "false";
          yHandle.dataset.show = "false";
        }
        if (!verticalBoundary && ((index[0] !== 0 && top) || bottom)) {
          refs.lineHoverIndex.value[0] = top ? index[0] : index[0] + 1;
          xHandle.dataset.show = "true";
          Object.assign(xHandle.style, {
            width: `${contentBounds.width}px`,
            top: `${(top ? bounds.top : bounds.bottom) - wrapperBounds.top + wrapper.scrollTop}px`,
            left: `${contentBounds.left - wrapperBounds.left + wrapper.scrollLeft}px`,
          });
        } else {
          xHandle.dataset.show = "false";
        }
        return;
      }
      refs.lineHoverIndex.value = [-1, -1];
      xHandle.dataset.show = "false";
      yHandle.dataset.show = "false";
      positionRowHandle(refs, index);
      positionColumnHandle(refs, index);
    },
    [cancelLeave, view],
  );

  const onDragOver = useCallback((event: DragEvent) => {
    const refs = refsContainer.current;
    const prepared = prepareDrag(refs);
    const info = refs.dragInfo.value;
    const dom = relatedDOM(refs, refs.hoverIndex.value);
    if (!prepared || !info || !dom || prepared.preview.dataset.show === "false") return;
    const offsetParent = prepared.contentRoot.offsetParent as HTMLElement | null;
    if (!offsetParent) return;
    const rootBounds = prepared.contentRoot.getBoundingClientRect();
    if (info.type === "col") {
      const width = dom.col.getBoundingClientRect().width;
      const leftGap = offsetParent.offsetLeft - rootBounds.left;
      const rawLeft = event.clientX + leftGap - width / 2;
      prepared.preview.style.left = `${Math.max(
        rootBounds.left + leftGap - 20,
        Math.min(rawLeft, rootBounds.left + rootBounds.width + leftGap - width + 20),
      )}px`;
      prepared.preview.style.top = `${offsetParent.offsetTop}px`;
      const result = findDragOverElement(
        Array.from(prepared.contentRoot.querySelector("tr")?.children ?? []),
        event.clientX,
        "x",
      );
      if (!result) return;
      const [column, index] = result;
      info.endIndex = index;
      const direction = info.startCoords[0] < event.clientX ? "right" : "left";
      void computePosition(column, prepared.yHandle, {
        placement: direction === "left" ? "left" : "right",
        middleware: [offset(direction === "left" ? -prepared.yHandle.getBoundingClientRect().width : 0)],
      })
        .then(({ x }) => {
          prepared.yHandle.dataset.show = "true";
          Object.assign(prepared.yHandle.style, {
            height: `${prepared.content.getBoundingClientRect().height}px`,
            left: `${x}px`,
            top: `${offsetParent.offsetTop}px`,
          });
        })
        .catch(console.error);
    } else {
      const height = dom.row.getBoundingClientRect().height;
      const topGap = offsetParent.offsetTop - rootBounds.top;
      const rawTop = event.clientY + topGap - height / 2;
      prepared.preview.style.top = `${Math.max(
        rootBounds.top + topGap - 20,
        Math.min(rawTop, rootBounds.top + rootBounds.height + topGap - height + 20),
      )}px`;
      prepared.preview.style.left = `${offsetParent.offsetLeft}px`;
      const result = findDragOverElement(Array.from(prepared.contentRoot.querySelectorAll("tr")), event.clientY, "y");
      if (!result) return;
      const [row, index] = result;
      info.endIndex = index;
      const direction = info.startCoords[1] < event.clientY ? "down" : "up";
      void computePosition(row, prepared.xHandle, {
        placement: direction === "up" ? "top" : "bottom",
        middleware: [offset(direction === "up" ? -prepared.xHandle.getBoundingClientRect().height : 0)],
      })
        .then(({ y }) => {
          prepared.xHandle.dataset.show = "true";
          Object.assign(prepared.xHandle.style, {
            width: `${prepared.content.getBoundingClientRect().width}px`,
            top: `${y}px`,
          });
        })
        .catch(console.error);
    }
  }, []);

  useEffect(() => {
    const refs = refsContainer.current;
    const revealKeyboardControls = (event: Event) => {
      if (
        !view.editable ||
        !(event instanceof ownerWindow.KeyboardEvent) ||
        event.key !== "Escape" ||
        event.target !== view.dom ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return;
      const { $head } = view.state.selection;
      const table = findTable($head);
      if (!table || table.pos !== getPos()) return;
      const row = $head.index(table.depth);
      const col = $head.index(table.depth + 1);
      const dom = relatedDOM(refs, [row, col]);
      if (!dom) return;
      cancelLeave();
      keyboardControls.current = true;
      hideInsertion(refs);
      positionColumnHandle(refs, [row, col]);
      positionRowHandle(refs, [row, col]);
      if (
        event instanceof ownerWindow.KeyboardEvent &&
        event.type === "keydown" &&
        event.key === "Escape" &&
        view.hasFocus()
      ) {
        event.preventDefault();
        event.stopPropagation();
        for (const handle of [refs.colHandleRef.value, refs.rowHandleRef.value]) {
          const group = handle?.querySelector<HTMLElement>(".button-group");
          if (group) group.dataset.show = "false";
        }
        refs.colHandleRef.value
          ?.querySelector<HTMLButtonElement>(".cell-handle-trigger")
          ?.focus({ preventScroll: true });
      }
    };
    view.dom.addEventListener("keydown", revealKeyboardControls, true);
    const hideOutsideTable = (event: Event) => {
      if (!(event.target instanceof Node) || !refs.tableWrapperRef.value?.parentElement?.contains(event.target))
        hideHandles(refs);
    };
    const hideOnBlur = (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node) || !view.dom.contains(event.relatedTarget)) hideHandles(refs);
    };
    view.dom.addEventListener("pointerdown", hideOutsideTable, true);
    view.dom.addEventListener("focusout", hideOnBlur);
    const pointerMove = throttleEvent(ownerWindow, onPointerMove, 20);
    const dragOver = throttleEvent(ownerWindow, onDragOver, 20);
    pointerMoveHandler.current = pointerMove;
    const frame = ownerWindow.requestAnimationFrame(() => {
      if (view.editable) recoverSelectedHandle(refs, view, initialNode);
    });
    const onDragEnd = () => {
      const preview = refs.dragPreviewRef.value;
      if (preview) clearPreview(preview);
      const dragged = refs.dragInfo.value !== undefined;
      refs.dragInfo.value = undefined;
      if (dragged)
        ownerWindow.requestAnimationFrame(() => {
          if (!view.hasFocus()) view.focus();
        });
    };
    const onDrop = () => {
      const preview = refs.dragPreviewRef.value;
      const info = refs.dragInfo.value;
      if (!preview || !info || preview.dataset.show === "false") return;
      hideHandles(refs);
      if (info.startIndex !== info.endIndex) {
        const commands = ctx.get(commandsCtx);
        const payload = {
          from: info.startIndex,
          to: info.endIndex,
          pos: (getPos() ?? 0) + 1,
        };
        if (info.type === "col") {
          commands.call(selectColCommand.key, { pos: payload.pos, index: info.startIndex });
          commands.call(moveColCommand.key, payload);
          positionColumnHandle(refs, [0, info.endIndex]);
        } else {
          commands.call(selectRowCommand.key, { pos: payload.pos, index: info.startIndex });
          commands.call(moveRowCommand.key, payload);
          positionRowHandle(refs, [info.endIndex, 0]);
        }
        ownerWindow.requestAnimationFrame(() => ctx.get(editorViewCtx).focus());
      }
      clearPreview(preview);
    };
    ownerWindow.addEventListener("dragover", dragOver);
    ownerWindow.addEventListener("dragend", onDragEnd);
    ownerWindow.addEventListener("drop", onDrop);
    return () => {
      view.dom.removeEventListener("keydown", revealKeyboardControls, true);
      view.dom.removeEventListener("pointerdown", hideOutsideTable, true);
      view.dom.removeEventListener("focusout", hideOnBlur);
      ownerWindow.cancelAnimationFrame(frame);
      ownerWindow.removeEventListener("dragover", dragOver);
      ownerWindow.removeEventListener("dragend", onDragEnd);
      ownerWindow.removeEventListener("drop", onDrop);
      pointerMove.cancel();
      dragOver.cancel();
      pointerMoveHandler.current = null;
      cancelLeave();
    };
  }, [cancelLeave, ctx, getPos, initialNode, onDragOver, onPointerMove, ownerWindow, view]);

  const addRow = (insertionIndex = refsContainer.current.lineHoverIndex.value[0]) => {
    const refs = refsContainer.current;
    const xHandle = refs.xLineHandleRef.value;
    const rowIndex = insertionIndex;
    if (!xHandle || rowIndex < 0 || !view.editable) return;
    const rows = Array.from(refs.contentWrapperRef.value?.querySelectorAll("tr") ?? []);
    const commands = ctx.get(commandsCtx);
    const pos = (getPos() ?? 0) + 1;
    if (rows.length === rowIndex) {
      commands.call(selectRowCommand.key, { pos, index: rowIndex - 1 });
      commands.call(addRowAfterCommand.key);
    } else {
      commands.call(selectRowCommand.key, { pos, index: rowIndex });
      commands.call(addRowBeforeCommand.key);
    }
    commands.call(selectRowCommand.key, { pos, index: rowIndex });
    hideHandles(refs);
    ownerWindow.requestAnimationFrame(() => view.focus());
  };
  const addColumn = (insertionIndex = refsContainer.current.lineHoverIndex.value[1]) => {
    const refs = refsContainer.current;
    const columnIndex = insertionIndex;
    if (columnIndex < 0 || !view.editable) return;
    const columns = Array.from(refs.contentWrapperRef.value?.querySelector("tr")?.children ?? []);
    const commands = ctx.get(commandsCtx);
    const pos = (getPos() ?? 0) + 1;
    if (columns.length === columnIndex) {
      commands.call(selectColCommand.key, { pos, index: columnIndex - 1 });
      commands.call(addColAfterCommand.key);
    } else {
      commands.call(selectColCommand.key, { pos, index: columnIndex });
      commands.call(addColBeforeCommand.key);
    }
    commands.call(selectColCommand.key, { pos, index: columnIndex });
    hideHandles(refs);
    ownerWindow.requestAnimationFrame(() => view.focus());
  };
  const selectColumn = () => {
    if (!view.editable) return;
    const refs = refsContainer.current;
    hideInsertion(refs);
    prepareSelectionActions(refs, refs.colHandleRef.value);
    const column = refs.hoverIndex.value[1];
    ctx.get(commandsCtx).call(selectColCommand.key, {
      pos: (getPos() ?? 0) + 1,
      index: column,
    });
    showActions(refs.colHandleRef.value);
  };
  const selectRow = () => {
    if (!view.editable) return;
    const refs = refsContainer.current;
    hideInsertion(refs);
    prepareSelectionActions(refs, refs.rowHandleRef.value);
    const row = refs.hoverIndex.value[0];
    ctx.get(commandsCtx).call(selectRowCommand.key, {
      pos: (getPos() ?? 0) + 1,
      index: row,
    });
    const remove = refs.rowHandleRef.value?.querySelector<HTMLButtonElement>("[data-delete-row]");
    if (remove) remove.hidden = row === 0;
    showActions(refs.rowHandleRef.value);
  };
  const revealInsertionActions = (axis: "row" | "col") => {
    if (!view.editable) return;
    const refs = refsContainer.current;
    const handle = axis === "row" ? refs.rowHandleRef.value : refs.colHandleRef.value;
    const group = handle?.querySelector<HTMLElement>(".button-group");
    if (!handle || !group) return;
    group.querySelectorAll<HTMLButtonElement>(".table-insert-action").forEach((button) => {
      button.hidden =
        axis === "row" &&
        refs.hoverIndex.value[0] === 0 &&
        button.getAttribute("aria-label") === editorText("Добавить строку выше");
    });
    // Move focus before hiding the activating button. Hiding a focused native
    // Space target can blur the editor and close the action group.
    group.querySelector<HTMLButtonElement>(".table-insert-action:not([hidden])")?.focus({ preventScroll: true });
    const disclosure = group.querySelector<HTMLButtonElement>(".table-insertion-trigger");
    if (disclosure) disclosure.hidden = true;
    // Re-measure the expanded action group without changing the document.
    positionActions(handle, group);
  };
  const deleteSelected = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!view.editable) return;
    event.preventDefault();
    event.stopPropagation();
    ctx.get(commandsCtx).call(deleteSelectedCellsCommand.key);
    ownerWindow.requestAnimationFrame(() => view.focus());
  };
  const align = (direction: "left" | "center" | "right") => (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!view.editable) return;
    event.preventDefault();
    event.stopPropagation();
    ctx.get(commandsCtx).call(setAlignCommand.key, direction);
    ownerWindow.requestAnimationFrame(() => view.focus());
  };

  return (
    <div
      onPointerEnter={cancelLeave}
      onPointerDownCapture={(event) => {
        lastPointerType.current = event.pointerType;
        keyboardControls.current = false;
        pointerMoveHandler.current?.cancel();
        cancelLeave();
        if ((event.target as Element).closest("th, td")) {
          hideInsertion(refsContainer.current);
          for (const handle of [refsContainer.current.rowHandleRef.value, refsContainer.current.colHandleRef.value]) {
            const group = handle?.querySelector<HTMLElement>(".button-group");
            if (group) group.dataset.show = "false";
          }
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !(event.target as Element).closest("button")) return;
        event.preventDefault();
        event.stopPropagation();
        hideHandles(refsContainer.current);
        view.focus();
      }}
      onMouseDown={(event) => {
        // Actions retain cell selection; mouse grips keep native drag startup.
        const button = (event.target as Element).closest("button");
        if (button && (!button.classList.contains("cell-handle-trigger") || lastPointerType.current !== "mouse"))
          event.preventDefault();
      }}
      onDragStart={(event) => event.preventDefault()}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.pointerType !== "mouse") tap.current.start(event.nativeEvent);
      }}
      onPointerMove={(event) => {
        if (event.pointerType !== "mouse") tap.current.move(event.nativeEvent);
        else pointerMoveHandler.current?.(event.nativeEvent);
      }}
      onPointerUp={(event) => {
        if (event.pointerType !== "mouse" && tap.current.finish(event.nativeEvent) && view.editable) {
          const index = findPointerIndex(event.nativeEvent, view);
          if (!index) return;
          // A completed touch selects the editing context, never an insertion
          // boundary. Structural actions require an explicit grip activation.
          hideInsertion(refsContainer.current);
          for (const handle of [refsContainer.current.rowHandleRef.value, refsContainer.current.colHandleRef.value]) {
            const group = handle?.querySelector<HTMLElement>(".button-group");
            if (group) group.dataset.show = "false";
          }
          positionRowHandle(refsContainer.current, index);
          positionColumnHandle(refsContainer.current, index);
        }
      }}
      onPointerCancel={() => tap.current.cancel()}
      onTouchCancel={() => tap.current.cancel()}
      onScrollCapture={() => {
        if (!view.dom.ownerDocument.activeElement?.closest(".cell-handle")) hideHandles(refsContainer.current);
      }}
      onPointerLeave={(event) => {
        cancelLeave();
        if (event.pointerType !== "mouse") return;
        if (
          keyboardControls.current &&
          refsContainer.current.tableWrapperRef.value?.parentElement?.contains(view.dom.ownerDocument.activeElement) &&
          view.dom.ownerDocument.activeElement?.closest("button")
        )
          return;
        leaveTimer.current = ownerWindow.setTimeout(() => hideHandles(refsContainer.current), 200);
      }}
    >
      <div
        data-show="false"
        contentEditable={false}
        draggable
        data-role="col-drag-handle"
        className="handle cell-handle"
        onDragStart={(event: ReactDragEvent<HTMLDivElement>) =>
          dragStart("x", refsContainer.current, ctx, event.nativeEvent, ownerWindow)
        }
        onClick={(event) => {
          if (!(event.target as Element).closest("button")) selectColumn();
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => event.stopPropagation()}
        ref={(element) => {
          refsContainer.current.colHandleRef.value = element ?? undefined;
        }}
      >
        <button
          type="button"
          className="cell-handle-trigger"
          aria-label={editorText("Выбрать столбец")}
          aria-keyshortcuts="Escape"
          onClick={(event) => {
            selectColumn();
            if (event.detail === 0)
              refsContainer.current.colHandleRef.value
                ?.querySelector<HTMLButtonElement>(".button-group button")
                ?.focus({ preventScroll: true });
            else view.focus();
          }}
        >
          <EditorIcon icon={config.renderButton("col_drag_handle")} />
        </button>
        <div data-show="false" className="button-group" onPointerMove={(event) => event.stopPropagation()}>
          <button type="button" aria-label={editorText("Выровнять по левому краю")} onClick={align("left")}>
            <EditorIcon icon={config.renderButton("align_col_left")} />
          </button>
          <button type="button" aria-label={editorText("Выровнять по центру")} onClick={align("center")}>
            <EditorIcon icon={config.renderButton("align_col_center")} />
          </button>
          <button type="button" aria-label={editorText("Выровнять по правому краю")} onClick={align("right")}>
            <EditorIcon icon={config.renderButton("align_col_right")} />
          </button>
          <button type="button" aria-label={editorText("Удалить столбец")} onClick={deleteSelected}>
            <EditorIcon icon={config.renderButton("delete_col")} />
          </button>
          <button
            type="button"
            className="table-insertion-trigger"
            aria-label={editorText("Вставка столбцов")}
            title={editorText("Вставка столбцов")}
            onClick={() => revealInsertionActions("col")}
          >
            <Ellipsis aria-hidden="true" />
          </button>
          <button
            hidden
            type="button"
            className="table-insert-action"
            aria-label={editorText("Добавить столбец слева")}
            title={editorText("Добавить столбец слева")}
            onClick={() => addColumn(refsContainer.current.hoverIndex.value[1])}
          >
            <EditorIcon icon={config.renderButton("add_col")} />
            <ArrowLeft className="insert-direction" aria-hidden="true" />
          </button>
          <button
            hidden
            type="button"
            className="table-insert-action"
            aria-label={editorText("Добавить столбец справа")}
            title={editorText("Добавить столбец справа")}
            onClick={() => addColumn(refsContainer.current.hoverIndex.value[1] + 1)}
          >
            <EditorIcon icon={config.renderButton("add_col")} />
            <ArrowRight className="insert-direction" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        data-show="false"
        contentEditable={false}
        draggable
        data-role="row-drag-handle"
        className="handle cell-handle"
        onDragStart={(event: ReactDragEvent<HTMLDivElement>) =>
          dragStart("y", refsContainer.current, ctx, event.nativeEvent, ownerWindow)
        }
        onClick={(event) => {
          if (!(event.target as Element).closest("button")) selectRow();
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => event.stopPropagation()}
        ref={(element) => {
          refsContainer.current.rowHandleRef.value = element ?? undefined;
        }}
      >
        <button
          type="button"
          className="cell-handle-trigger"
          aria-label={editorText("Выбрать строку")}
          onClick={(event) => {
            selectRow();
            if (event.detail === 0)
              refsContainer.current.rowHandleRef.value
                ?.querySelector<HTMLButtonElement>(".button-group[data-show='true'] button:not([hidden])")
                ?.focus({ preventScroll: true });
            else view.focus();
          }}
        >
          <EditorIcon icon={config.renderButton("row_drag_handle")} />
        </button>
        <div data-show="false" className="button-group" onPointerMove={(event) => event.stopPropagation()}>
          <button type="button" data-delete-row aria-label={editorText("Удалить строку")} onClick={deleteSelected}>
            <EditorIcon icon={config.renderButton("delete_row")} />
          </button>
          <button
            type="button"
            className="table-insertion-trigger"
            aria-label={editorText("Вставка строк")}
            title={editorText("Вставка строк")}
            onClick={() => revealInsertionActions("row")}
          >
            <Ellipsis aria-hidden="true" />
          </button>
          <button
            hidden
            type="button"
            className="table-insert-action"
            aria-label={editorText("Добавить строку выше")}
            title={editorText("Добавить строку выше")}
            onClick={() => addRow(refsContainer.current.hoverIndex.value[0])}
          >
            <EditorIcon icon={config.renderButton("add_row")} />
            <ArrowUp className="insert-direction" aria-hidden="true" />
          </button>
          <button
            hidden
            type="button"
            className="table-insert-action"
            aria-label={editorText("Добавить строку ниже")}
            title={editorText("Добавить строку ниже")}
            onClick={() => addRow(refsContainer.current.hoverIndex.value[0] + 1)}
          >
            <EditorIcon icon={config.renderButton("add_row")} />
            <ArrowDown className="insert-direction" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div
        className="table-wrapper"
        ref={(element) => {
          refsContainer.current.tableWrapperRef.value = element ?? undefined;
        }}
      >
        <div
          data-show="false"
          className="drag-preview"
          data-direction="vertical"
          ref={(element) => {
            refsContainer.current.dragPreviewRef.value = element ?? undefined;
          }}
        >
          <table>
            <tbody />
          </table>
        </div>
        <div
          data-show="false"
          contentEditable={false}
          data-display-type="tool"
          data-role="x-line-drag-handle"
          className="handle line-handle"
          onPointerMove={(event) => event.stopPropagation()}
          ref={(element) => {
            refsContainer.current.xLineHandleRef.value = element ?? undefined;
          }}
        >
          <button
            type="button"
            aria-label={editorText("Добавить строку")}
            onClick={() => addRow()}
            className="add-button"
          >
            <EditorIcon icon={config.renderButton("add_row")} />
          </button>
        </div>
        <div
          data-show="false"
          contentEditable={false}
          data-display-type="tool"
          data-role="y-line-drag-handle"
          className="handle line-handle"
          onPointerMove={(event) => event.stopPropagation()}
          ref={(element) => {
            refsContainer.current.yLineHandleRef.value = element ?? undefined;
          }}
        >
          <button
            type="button"
            aria-label={editorText("Добавить столбец")}
            onClick={() => addColumn()}
            className="add-button"
          >
            <EditorIcon icon={config.renderButton("add_col")} />
          </button>
        </div>
        <table
          ref={(element) => {
            refsContainer.current.contentWrapperRef.value = element ?? undefined;
            if (element && contentDOM.parentElement !== element) element.append(contentDOM);
          }}
          className="children"
        />
      </div>
    </div>
  );
}
