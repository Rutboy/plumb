import type { Node as ProseMirrorNode, Slice } from "@milkdown/kit/prose/model";
import { Plugin, TextSelection, type Transaction } from "@milkdown/kit/prose/state";
import {
  CellSelection,
  cellAround,
  findCellPos,
  inSameTable,
  selectedRect,
  tableEditingKey,
} from "@milkdown/kit/prose/tables";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";

const footnoteComparisonText = "\uFFFC";

function cellFromMouseEvent(view: EditorView, event: MouseEvent) {
  if (!(event.target instanceof Element)) return null;
  const domCell = event.target.closest("th, td");
  if (!(domCell instanceof HTMLElement) || !view.dom.contains(domCell)) return null;

  try {
    return findCellPos(view.state.doc, view.posAtDOM(domCell, 0)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve rectangular drags by actual DOM cells, including empty cells.
 * Only take over after crossing a cell boundary; ordinary text clicks and
 * in-cell drags reach the browser and ProseMirror without selection repair.
 */
export const tableCellSelectionPlugin = $prose(
  () =>
    new Plugin({
      view(view) {
        let removeDragListeners: (() => void) | null = null;

        const handleMouseDown = (event: MouseEvent) => {
          if (!view.editable || event.button !== 0 || event.ctrlKey || event.metaKey) return;

          const { state } = view;
          const $clickedCell = cellFromMouseEvent(view, event);
          if (!$clickedCell) return;

          if (event.shiftKey) {
            const $anchorCell =
              state.selection instanceof CellSelection
                ? state.selection.$anchorCell
                : cellAround(state.selection.$anchor);
            if ($anchorCell && $anchorCell.pos !== $clickedCell.pos && inSameTable($anchorCell, $clickedCell)) {
              view.dispatch(state.tr.setSelection(new CellSelection($anchorCell, $clickedCell)));
              view.focus();
              event.preventDefault();
              event.stopPropagation();
            }
            return;
          }

          removeDragListeners?.();
          const anchorCellPosition = $clickedCell.pos;
          // Collapse a previous rectangle at the pointer before a new drag starts.
          // Ordinary text clicks/selections belong entirely to browser/ProseMirror.
          if (state.selection instanceof CellSelection) {
            const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
            if (hit) view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(hit.pos))));
          }

          let dragging = false;
          const stop = () => {
            view.root.removeEventListener("mousemove", move, true);
            view.root.removeEventListener("mouseup", stop, true);
            view.root.removeEventListener("dragstart", stop, true);
            removeDragListeners = null;

            if (!dragging) return;
            view.dispatch(view.state.tr.setMeta(tableEditingKey, -1));
            // Let upstream mouseup listeners finish their own lifecycle as well.
            // Suppressing mouseup leaves ProseMirror in a drag state and breaks paste.
            view.focus();
          };
          const move = (moveEvent: Event) => {
            if (!(moveEvent instanceof MouseEvent) || !moveEvent.buttons) {
              stop();
              return;
            }

            const $headCell = cellFromMouseEvent(view, moveEvent);
            const $anchorCell = findCellPos(view.state.doc, anchorCellPosition);
            if (!$anchorCell || !$headCell || !inSameTable($anchorCell, $headCell)) return;
            if (!dragging && $headCell.pos === $anchorCell.pos) return;

            const selection = new CellSelection($anchorCell, $headCell);
            if (!view.state.selection.eq(selection)) {
              const transaction = view.state.tr.setSelection(selection);
              if (!dragging) transaction.setMeta(tableEditingKey, $anchorCell.pos);
              view.dispatch(transaction);
              view.focus();
            }
            dragging = true;
            moveEvent.preventDefault();
            moveEvent.stopPropagation();
          };

          removeDragListeners = () => stop();
          view.root.addEventListener("mousemove", move, true);
          view.root.addEventListener("mouseup", stop, true);
          view.root.addEventListener("dragstart", stop, true);
        };

        view.dom.addEventListener("mousedown", handleMouseDown, true);

        return {
          destroy() {
            removeDragListeners?.();
            view.dom.removeEventListener("mousedown", handleMouseDown, true);
          },
        };
      },
    }),
);

/**
 * Compatibility for the pinned Milkdown 7.22.1 TableBlock: its delayed
 * pointerleave timer is not cancelled when the pointer returns. This bridge
 * lives inside the owned table feature (never in application code) and can be
 * removed once the engine component fixes the timer lifecycle.
 */
export const tableControlPointerCompatibilityPlugin = $prose(
  () =>
    new Plugin({
      view(view) {
        const ownerDocument = view.dom.ownerDocument;
        const ownerWindow = ownerDocument.defaultView;
        let recoveryTimer: number | null = null;

        const clearRecovery = () => {
          if (recoveryTimer === null || !ownerWindow) return;
          ownerWindow.clearTimeout(recoveryTimer);
          recoveryTimer = null;
        };
        const cancelRecoveryOutsideCell = (event: PointerEvent) => {
          if (!event.isTrusted) return;
          if (event.target instanceof Element) {
            const cell = event.target.closest("th, td");
            if (cell instanceof HTMLElement && view.dom.contains(cell)) return;
          }
          clearRecovery();
        };
        const scheduleRecovery = (event: PointerEvent) => {
          if (!ownerWindow || !event.isTrusted) return;
          clearRecovery();
          if (event.buttons !== 0 || !(event.target instanceof Element)) return;

          const cell = event.target.closest("th, td");
          if (!(cell instanceof HTMLElement) || !view.dom.contains(cell)) return;
          const pointer = {
            clientX: event.clientX,
            clientY: event.clientY,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            isPrimary: event.isPrimary,
          };

          recoveryTimer = ownerWindow.setTimeout(() => {
            recoveryTimer = null;
            const currentCell = ownerDocument.elementFromPoint(pointer.clientX, pointer.clientY)?.closest("th, td");
            if (currentCell !== cell || !view.dom.contains(cell)) return;

            cell.dispatchEvent(
              new ownerWindow.PointerEvent("pointermove", {
                bubbles: true,
                ...pointer,
              }),
            );
          }, 240);
        };

        view.dom.addEventListener("pointermove", scheduleRecovery, true);
        view.dom.addEventListener("pointerdown", cancelRecoveryOutsideCell, true);
        view.dom.addEventListener("pointerleave", clearRecovery);

        return {
          destroy() {
            clearRecovery();
            view.dom.removeEventListener("pointermove", scheduleRecovery, true);
            view.dom.removeEventListener("pointerdown", cancelRecoveryOutsideCell, true);
            view.dom.removeEventListener("pointerleave", clearRecovery);
          },
        };
      },
    }),
);

function getPastedTableRows(slice: Slice) {
  const rows: ProseMirrorNode[][] = [];
  const visit = (node: ProseMirrorNode) => {
    if (node.type.spec.tableRole === "row") {
      const cells: ProseMirrorNode[] = [];
      node.forEach((cell) => {
        if (cell.type.spec.tableRole === "cell" || cell.type.spec.tableRole === "header_cell") cells.push(cell);
      });
      if (cells.length > 0) rows.push(cells);
      return;
    }
    node.forEach(visit);
  };

  slice.content.forEach(visit);
  return rows;
}

function getClipboardTableMatrix(view: EditorView, event: ClipboardEvent) {
  const html = event.clipboardData?.getData("text/html");
  if (!html) return null;

  const template = view.dom.ownerDocument.createElement("template");
  template.innerHTML = html;
  // Compare atom presence independently of labels remapped on insertion.
  template.content.querySelectorAll('sup[data-type="footnote_reference"]').forEach((reference) => {
    reference.replaceWith(template.ownerDocument.createTextNode(footnoteComparisonText));
  });
  const matrix = Array.from(template.content.querySelectorAll("tr")).map((row) =>
    Array.from(row.querySelectorAll("th, td")).map((cell) => cell.textContent ?? ""),
  );
  template.remove();
  return matrix.length > 0 ? matrix : null;
}

function matchClipboardRows(sourceRows: ProseMirrorNode[][], matrix: string[][] | null) {
  if (!matrix || matrix.length === sourceRows.length) return sourceRows;

  const matchedRows: ProseMirrorNode[][] = [];
  let sourceIndex = 0;
  for (const clipboardRow of matrix) {
    let matchIndex = -1;
    for (let index = sourceIndex; index < sourceRows.length; index += 1) {
      const sourceRow = sourceRows[index]!;
      if (
        sourceRow.length === clipboardRow.length &&
        sourceRow.every(
          (cell, column) =>
            cell.textBetween(0, cell.content.size, "", (leaf) =>
              leaf.type.name === "footnote_reference"
                ? footnoteComparisonText
                : (leaf.type.spec.leafText?.(leaf) ?? ""),
            ) === clipboardRow[column],
        )
      ) {
        matchIndex = index;
        break;
      }
    }
    if (matchIndex < 0) return sourceRows;
    matchedRows.push(sourceRows[matchIndex]!);
    sourceIndex = matchIndex + 1;
  }
  return matchedRows;
}

/** Handle rectangular paste before domain-specific plain-text paste handlers. */
export function pasteCellSelection(view: EditorView, event: ClipboardEvent, slice: Slice) {
  const transaction = cellSelectionPasteTransaction(view, event, slice);
  if (!transaction) return false;
  view.dispatch(transaction);
  return true;
}

export function cellSelectionPasteTransaction(
  view: EditorView,
  event: ClipboardEvent,
  slice: Slice,
  transaction: Transaction = view.state.tr,
) {
  if (!view.editable || !(view.state.selection instanceof CellSelection)) return null;

  const sourceRows = matchClipboardRows(getPastedTableRows(slice), getClipboardTableMatrix(view, event));
  if (sourceRows.length === 0) return null;

  const rect = selectedRect(view.state);
  for (let row = rect.bottom - 1; row >= rect.top; row -= 1) {
    const sourceRow = sourceRows[(row - rect.top) % sourceRows.length]!;
    for (let col = rect.right - 1; col >= rect.left; col -= 1) {
      const sourceCell = sourceRow[(col - rect.left) % sourceRow.length]!;
      const relativePosition = rect.map.positionAt(row, col, rect.table);
      const targetCell = rect.table.nodeAt(relativePosition);
      if (!targetCell) continue;

      const position = rect.tableStart + relativePosition;
      transaction.replaceWith(position + 1, position + targetCell.nodeSize - 1, sourceCell.content);
    }
  }

  return transaction;
}
