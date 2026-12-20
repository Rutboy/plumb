import type { Ctx } from "@milkdown/kit/ctx";
import { hardbreakFilterNodes } from "@milkdown/kit/preset/commonmark";
import { tableCellSchema, tableHeaderSchema, tableKeymap } from "@milkdown/kit/preset/gfm";
import { Plugin, TextSelection, type Command } from "@milkdown/kit/prose/state";
import { Slice } from "@milkdown/kit/prose/model";
import { cellAround } from "@milkdown/kit/prose/tables";
import { $prose, $remark, $useKeymap } from "@milkdown/kit/utils";
import { remarkTableBreaks } from "./remark-table-breaks";

export const tableBreaksPlugin = $remark("kakDelaTableBreaks", () => remarkTableBreaks);

// Tables' upstream triple-click selects a structural cell. A text gesture must
// instead select its content, before copy/cut serialize selection.content().
// Explicit CellSelection (grips, ranges, commands) retains upstream semantics.
export const tableTextSelection = $prose(
  () =>
    new Plugin({
      props: {
        transformCopied(slice, view) {
          const selection = view.state.selection;
          if (!(selection instanceof TextSelection)) return slice;
          const from = cellAround(selection.$from);
          const to = cellAround(selection.$to);
          if (!from || from.pos !== to?.pos) return slice;
          // Selection.content() includes open table ancestors even for TextSelection.
          // PM stores these in data-pm-slice and reconstructs them on paste. Remove
          // only that open context, retaining the selected inline nodes and marks.
          let { content, openStart, openEnd } = slice;
          while (openStart > 0 && openEnd > 0 && content.childCount === 1 && content.firstChild?.type.spec.tableRole) {
            content = content.firstChild.content;
            openStart -= 1;
            openEnd -= 1;
          }
          return new Slice(content, openStart, openEnd);
        },
        handleTripleClick(view, pos) {
          const cell = cellAround(view.state.doc.resolve(pos));
          if (!cell?.nodeAfter) return false;
          view.dispatch(
            view.state.tr.setSelection(
              TextSelection.between(
                view.state.doc.resolve(cell.pos + 1),
                view.state.doc.resolve(cell.pos + cell.nodeAfter.nodeSize - 1),
              ),
            ),
          );
          return true;
        },
      },
    }),
);

function moveToTableLineBoundary(direction: "start" | "end"): Command {
  return (state, dispatch, view) => {
    const { selection } = state;
    if (view && !view.editable) return false;
    if (!(selection instanceof TextSelection) || !selection.empty) return false;
    if (!cellAround(selection.$from)) return false;

    const paragraph = selection.$from.parent;
    const currentOffset = selection.$from.parentOffset;
    let targetOffset = direction === "start" ? 0 : paragraph.content.size;
    paragraph.forEach((child, offset) => {
      if (child.type.name !== "hardbreak") return;
      if (direction === "start" && offset < currentOffset) targetOffset = offset + child.nodeSize;
      if (direction === "end" && offset >= currentOffset && targetOffset === paragraph.content.size) {
        targetOffset = offset;
      }
    });

    const target = selection.$from.start() + targetOffset;
    if (target === selection.from) return true;
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, target)).scrollIntoView());
    return true;
  };
}

export function configureTableMarkdown(ctx: Ctx) {
  ctx.update(hardbreakFilterNodes.key, (nodes) => nodes.filter((name) => name !== "table"));
  ctx.update(tableKeymap.key, (keymap) => ({
    ...keymap,
    ExitTable: { ...keymap.ExitTable, shortcuts: ["Mod-Enter"] },
  }));
  for (const schema of [tableCellSchema, tableHeaderSchema]) {
    ctx.update(schema.key, (previous) => (ctx) => {
      const spec = previous(ctx);
      return {
        ...spec,
        // A DOM edit after br must not trim the following authored spaces.
        parseDOM: spec.parseDOM?.map((rule) => ({ ...rule, preserveWhitespace: true })),
        toMarkdown: {
          ...spec.toMarkdown,
          runner(state, node) {
            state.openNode("tableCell");
            // GFM cells contain inline content, not multiple paragraphs. Literal
            // source newlines would split rows; the portable br spelling doesn't.
            node.firstChild?.forEach((child) => {
              if (child.type.name === "hardbreak") state.addNode("html", undefined, "<br>");
              else state.next(child);
            });
            state.closeNode();
          },
        },
      };
    });
  }
}

export const tableTextKeymap = $useKeymap("kakDelaTableText", {
  HomeInCell: {
    shortcuts: ["Home"],
    priority: 110,
    command: () => moveToTableLineBoundary("start"),
  },
  EndInCell: {
    shortcuts: ["End"],
    priority: 110,
    command: () => moveToTableLineBoundary("end"),
  },
  BreakInCell: {
    shortcuts: ["Enter", "Shift-Enter"],
    priority: 110,
    command: () => (state, dispatch, view) => {
      const { selection } = state;
      if (view && !view.editable) return false;
      if (!(selection instanceof TextSelection)) return false;
      const from = cellAround(selection.$from);
      const to = cellAround(selection.$to);
      if (!from || from.pos !== to?.pos) return false;
      dispatch?.(
        state.tr
          .replaceSelectionWith(state.schema.nodes.hardbreak!.create(), false)
          .setMeta("hardbreak", true)
          .scrollIntoView(),
      );
      return true;
    },
  },
});
