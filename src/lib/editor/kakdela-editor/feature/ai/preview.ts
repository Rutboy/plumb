import { Transform } from "@milkdown/kit/prose/transform";
import { occurrences } from "../../connections/plugin";
import { tasksIn } from "../list-item/tasks";
import type { Ctx } from "@milkdown/kit/ctx";
import { parserCtx, serializerCtx } from "@milkdown/kit/core";
import {
  applyStreamingAction,
  defaultInsertStrategy,
  streamingPluginKey,
  type StreamingState,
} from "@milkdown/kit/plugin/streaming";
import { Fragment, Slice, type Node } from "@milkdown/kit/prose/model";
import { Plugin, type EditorState } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

// Milkdown's default flush loop edits the live document before review. Reuse
// its commands and reducer but keep the streaming buffer out of every save,
// history mapping, task identity and wiki binding transaction.
export const preview = $prose(
  () =>
    new Plugin<StreamingState | null>({
      key: streamingPluginKey,
      state: {
        init: () => null,
        apply: (tr, value) => applyStreamingAction(value, tr.getMeta(streamingPluginKey)),
      },
      filterTransaction(tr, state) {
        if (!tr.docChanged) return true;
        return !streamingPluginKey.getState(state)?.active;
      },
    }),
);

export function protectedContent(ctx: Ctx, doc: Node) {
  const blocks: unknown[] = [];
  // Keep the entire task tree (including marks and atom payloads) except
  // for editable text. A task may never silently become empty.
  function taskShape(node: Node): unknown {
    if (node.isText) return { ...node.toJSON(), text: !!node.text?.trim() };
    if (node.isAtom) return node.toJSON();
    return { type: node.type.name, attrs: node.attrs, children: node.content.content.map(taskShape) };
  }
  doc.descendants((node, pos) => {
    if (node.type.name === "list_item" && typeof node.attrs.checked === "boolean") {
      const path = doc.resolve(pos);
      blocks.push([Array.from({ length: path.depth }, (_, i) => path.node(i + 1).type.name), taskShape(node)]);
      return false;
    }
    if (
      (node.isAtom && !node.isText && node.type.name !== "hardbreak") ||
      ["image-block", "audio", "note-file"].includes(node.type.name)
    ) {
      blocks.push(node.toJSON());
      return false;
    }
    for (const mark of node.marks) {
      if (mark.type.name === "link") blocks.push(mark.attrs.href);
      if (mark.type.name === "wiki_link" || mark.type.name === "member_mention") blocks.push(mark.toJSON());
    }
    return true;
  });
  const md = ctx.get(serializerCtx)(doc);
  return JSON.stringify([blocks, md.match(/\[\[[^\]\n]+\]\]|\/api\/(?:images|note-files|audio)\/[^\s)]+/g)]);
}

// Markdown intentionally has no task UUIDs or wiki target identities. Only
// restore them to the same ordered occurrences. Compare task structure afterwards
// so a model cannot silently reassign schedules or change completion state.
function restoreBindings(source: Node, next: Node) {
  const links = occurrences(source);
  const updated = occurrences(next);
  const tasks = tasksIn(source);
  const updatedTasks = tasksIn(next);
  if (links.length !== updated.length || tasks.length !== updatedTasks.length) throw new Error("PROTECTED");
  if (!safeTaskText(source, next)) throw new Error("PROTECTED");
  const tr = new Transform(next);
  updated.forEach((item, index) => {
    const original = links[index]!;
    if (item.kind !== original.kind || item.value !== original.value) throw new Error("PROTECTED");
    if (original.mark && !item.mark?.eq(original.mark)) tr.addMark(item.from, item.to, original.mark);
  });
  updatedTasks.forEach(({ node, pos }, index) => {
    const id = tasks[index]!.node.attrs.taskId;
    if (id !== node.attrs.taskId) tr.setNodeAttribute(pos, "taskId", id);
  });
  return source.copy(tr.doc.content);
}

// Build on a detached transaction. A selection can be inside an inline
// textblock, span blocks or point at an empty top-level paragraph.
export function candidate(ctx: Ctx, state: EditorState, stream: StreamingState) {
  const { buffer, insertPos, originalDoc } = stream;
  if (!state.doc.eq(originalDoc) || !buffer.trim()) throw new Error("STALE");
  const parsed = ctx.get(parserCtx)(buffer);
  if (!parsed) throw new Error("INVALID_RESPONSE");
  let next = parsed;
  if (insertPos != null) {
    const from = insertPos;
    const to = stream.insertEndPos ?? from;
    const strategy = defaultInsertStrategy(originalDoc.resolve(from));
    const tr = state.tr;
    if (strategy.type === "plain-text") {
      tr.insertText(strategy.preserveNewlines ? buffer : buffer.replace(/[\r\n]+/g, " "), from, to);
    } else {
      let content = parsed.content;
      const last = content.lastChild;
      if (content.childCount > 1 && last?.type.name === "paragraph" && !last.content.size)
        content = content.cut(0, content.size - last.nodeSize);
      if (
        strategy.type === "split-block" &&
        content.childCount === 1 &&
        content.firstChild?.type.name === "paragraph"
      ) {
        let inline = content.firstChild.content;
        const left = buffer.match(/^[ \t]+/)?.[0];
        const right = buffer.match(/[ \t]+$/)?.[0];
        if (left) inline = Fragment.from(state.schema.text(left)).append(inline);
        if (right) inline = inline.append(Fragment.from(state.schema.text(right)));
        tr.replaceWith(from, to, inline);
      } else {
        tr.replace(from, to, strategy.type === "block" ? new Slice(content, 0, 0) : Slice.maxOpen(content, false));
      }
    }
    next = tr.doc;
  }
  next = restoreBindings(originalDoc, next);
  next.check();
  if (protectedContent(ctx, originalDoc) !== protectedContent(ctx, next)) throw new Error("PROTECTED");
  return next;
}

// Markdown has no task keys. Allow a single task label edit per proposal.
// Exclude descendant tasks when comparing a parent label.
export function safeTaskText(before: Node, after: Node) {
  function labels(doc: Node) {
    return tasksIn(doc).map(({ node }) => {
      let value = "";
      node.descendants((child) => {
        if (child.type.name === "list_item" && typeof child.attrs.checked === "boolean") return false;
        if (child.isText) value += child.text;
        return true;
      });
      return value.trim();
    });
  }
  const previous = labels(before),
    next = labels(after);
  if (previous.length !== next.length) return false;
  const changes = next.filter((value, index) => value !== previous[index]);
  return !changes.length || (changes.length === 1 && !!changes[0] && !previous.includes(changes[0]));
}
