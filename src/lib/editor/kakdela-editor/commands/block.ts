import { editorText } from "@/i18n";
import type { Ctx } from "@milkdown/kit/ctx";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import {
  addBlockTypeCommand,
  blockquoteSchema,
  bulletListSchema,
  codeBlockSchema,
  headingSchema,
  hrSchema,
  listItemSchema,
  orderedListSchema,
  paragraphSchema,
  selectTextNearPosCommand,
} from "@milkdown/kit/preset/commonmark";
import { createTable } from "@milkdown/kit/preset/gfm";
import {
  Fragment,
  type Node as ProseMirrorNode,
  type NodeType,
  type ResolvedPos,
  type Schema,
} from "@milkdown/kit/prose/model";
import { closeHistory } from "@milkdown/kit/prose/history";
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { $command } from "@milkdown/kit/utils";

import { calloutSchema } from "../callout";

export const blockTransformTypes = [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "blockquote",
  "callout",
  "bullet-list",
  "ordered-list",
  "task-list",
] as const;

// Deep imported headings are valid sources without adding them to the UI menu.
export type BlockTransformType = (typeof blockTransformTypes)[number] | "heading-4" | "heading-5" | "heading-6";

export const blockTransformLabels: Record<BlockTransformType, string> = {
  get paragraph() {
    return editorText("Обычный текст");
  },
  get "heading-1"() {
    return editorText("Заголовок 1");
  },
  get "heading-2"() {
    return editorText("Заголовок 2");
  },
  get "heading-3"() {
    return editorText("Заголовок 3");
  },
  get "heading-4"() {
    return editorText("Заголовок 4");
  },
  get "heading-5"() {
    return editorText("Заголовок 5");
  },
  get "heading-6"() {
    return editorText("Заголовок 6");
  },
  get blockquote() {
    return editorText("Цитата");
  },
  get callout() {
    return editorText("Врезка");
  },
  get "bullet-list"() {
    return editorText("Маркированный список");
  },
  get "ordered-list"() {
    return editorText("Нумерованный список");
  },
  get "task-list"() {
    return editorText("Список задач");
  },
};

export const blockInsertTypes = ["divider", "code", "table", "image", "audio", "file"] as const;
export type BlockInsertType = (typeof blockInsertTypes)[number];

export const blockInsertLabels: Record<BlockInsertType, string> = {
  get divider() {
    return editorText("Разделитель");
  },
  get code() {
    return editorText("Блок кода");
  },
  get table() {
    return editorText("Таблица");
  },
  get image() {
    return editorText("Изображение");
  },
  get audio() {
    return editorText("Аудио");
  },
  get file() {
    return editorText("Файл");
  },
};

export interface TransformPayload {
  type: BlockTransformType;
  clearCurrentText?: boolean;
  blockPosition?: number;
}

export interface InsertPayload {
  type: BlockInsertType;
  clearCurrentText?: boolean;
  blockPosition?: number;
}

export interface CurrentBlock {
  node: ProseMirrorNode;
  pos: number;
  type: BlockTransformType;
  /** Direct item indices [from, to) touched by an explicit multi-block range. */
  listRange?: { from: number; to: number };
}

interface TextPoint {
  blockIndex: number;
  offset: number;
}

interface TextBlockPosition {
  contentStart: number;
  size: number;
}

function schemaTypes(ctx: Ctx) {
  return {
    blockquote: blockquoteSchema.type(ctx),
    callout: calloutSchema.type(ctx),
    bulletList: bulletListSchema.type(ctx),
    heading: headingSchema.type(ctx),
    listItem: listItemSchema.type(ctx),
    orderedList: orderedListSchema.type(ctx),
    paragraph: paragraphSchema.type(ctx),
  };
}

function headingType(node: ProseMirrorNode, heading: NodeType): BlockTransformType | null {
  if (node.type !== heading) return null;
  const level = Number(node.attrs.level);
  if (level === 1) return "heading-1";
  if (level === 2) return "heading-2";
  if (level === 3) return "heading-3";
  if (level === 4) return "heading-4";
  if (level === 5) return "heading-5";
  if (level === 6) return "heading-6";
  return null;
}

function directListItems(node: ProseMirrorNode, listItem: NodeType) {
  const items: ProseMirrorNode[] = [];
  node.forEach((child) => {
    if (child.type === listItem) items.push(child);
  });
  return items;
}

export function getBlockTransformTypeForNode(ctx: Ctx, node: ProseMirrorNode): BlockTransformType | null {
  const types = schemaTypes(ctx);
  if (node.type === types.paragraph) return "paragraph";
  const heading = headingType(node, types.heading);
  if (heading) return heading;
  if (node.type === types.blockquote) return "blockquote";
  if (node.type === types.callout) return "callout";
  if (node.type === types.bulletList || node.type === types.orderedList) {
    const items = directListItems(node, types.listItem);
    if (items.length > 0 && items.every((item) => item.attrs.checked != null)) return "task-list";
    return node.type === types.orderedList ? "ordered-list" : "bullet-list";
  }
  return null;
}

function positionBeforeDepth($pos: ResolvedPos, depth: number) {
  return depth === 0 ? 0 : $pos.before(depth);
}

function selectionInsideSelectedNode(state: EditorState) {
  const { selection } = state;
  if (!(selection instanceof NodeSelection) || !selection.node.isBlock) return selection.$from;
  const position = Math.min(selection.from + 1, state.doc.content.size);
  return state.doc.resolve(position);
}

function blockAtResolvedPosition($pos: ResolvedPos, ctx: Ctx): CurrentBlock | null {
  const types = schemaTypes(ctx);

  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.spec.tableRole || node.type.name === "table") return null;
  }

  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type !== types.bulletList && node.type !== types.orderedList) continue;

    return { node, pos: positionBeforeDepth($pos, depth), type: getBlockTransformTypeForNode(ctx, node)! };
  }

  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type === types.blockquote) {
      return { node, pos: positionBeforeDepth($pos, depth), type: "blockquote" };
    }
  }

  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type === types.paragraph) {
      return { node, pos: positionBeforeDepth($pos, depth), type: "paragraph" };
    }
    const type = headingType(node, types.heading);
    if (type) return { node, pos: positionBeforeDepth($pos, depth), type };
  }

  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type === types.callout) {
      return { node, pos: positionBeforeDepth($pos, depth), type: "callout" };
    }
  }

  return null;
}

function currentBlock(state: EditorState, ctx: Ctx): CurrentBlock | null {
  return blockAtResolvedPosition(selectionInsideSelectedNode(state), ctx);
}

export function getBlockTransformContextAtPosition(ctx: Ctx, state: EditorState, position: number) {
  if (position < 0 || position > state.doc.content.size) return null;
  const directNode = state.doc.nodeAt(position);
  if (directNode && (directNode.type === calloutSchema.type(ctx) || isListNode(directNode))) {
    return {
      node: directNode,
      pos: position,
      type: getBlockTransformTypeForNode(ctx, directNode)!,
    } satisfies CurrentBlock;
  }
  const inside = Math.min(Math.max(position + 1, 0), state.doc.content.size);
  return blockAtResolvedPosition(state.doc.resolve(inside), ctx);
}

export function getCurrentBlockTransformType(ctx: Ctx, blockPosition?: number) {
  const blocks = getBlockTransformTargets(ctx, ctx.get(editorViewCtx).state, blockPosition);
  const first = blocks?.[0];
  const type = first ? selectedBlockType(first) : null;
  return type && blocks?.every((block) => selectedBlockType(block) === type) ? type : null;
}

function selectedBlockType(block: CurrentBlock): BlockTransformType | null {
  if (block.listRange) {
    const items = block.node.content.content.slice(block.listRange.from, block.listRange.to);
    const task = items[0]?.attrs.checked != null;
    if (items.some((item) => (item.attrs.checked != null) !== task)) return null;
  }
  return block.type;
}

/** One resolver for command availability, desktop preview and both UI commands.
 * A multi-block TextSelection takes precedence over a hovered block anchor.
 * Single-block selections retain the existing explicit/current-block semantics.
 */
export function getBlockTransformTargets(ctx: Ctx, state: EditorState, blockPosition?: number): CurrentBlock[] | null {
  const { selection, doc } = state;
  if (selection instanceof TextSelection && !selection.empty) {
    const candidates = new Map<number, { node: ProseMirrorNode; pos: number }>();
    let textBlockCount = 0;
    doc.nodesBetween(selection.from, selection.to, (node, pos) => {
      if (!node.isBlock) return;
      if (node.type.spec.tableRole || node.type.name === "table") {
        candidates.set(pos, { node, pos });
        return false;
      }
      if (!node.isTextblock && !node.isLeaf) return;
      textBlockCount += 1;
      const block = blockAtResolvedPosition(doc.resolve(node.isLeaf ? pos : pos + 1), ctx);
      const candidate = block ?? { node, pos };
      candidates.set(candidate.pos, candidate);
      return false;
    });
    const ordered = [...candidates.values()].sort((a, b) => a.pos - b.pos);
    // An outer logical container subsumes all candidates inside it.
    const unique: typeof ordered = [];
    for (const block of ordered) {
      const previous = unique.at(-1);
      if (!previous || previous.pos + previous.node.nodeSize <= block.pos) unique.push(block);
    }
    if (unique.length > 1) {
      const depth = doc.resolve(unique[0]!.pos).sharedDepth(unique.at(-1)!.pos);
      const siblings = new Map<number, CurrentBlock>();
      for (const block of unique) {
        const $pos = doc.resolve(block.pos);
        // Crossing a container boundary includes that entire container, never
        // a disjoint set of its children and a sibling outside it.
        const pos = $pos.depth > depth ? $pos.before(depth + 1) : block.pos;
        const node = doc.nodeAt(pos)!;
        const type = getBlockTransformTypeForNode(ctx, node);
        if (!type) return null;
        siblings.set(pos, { pos, node, type });
      }
      const blocks = [...siblings.values()];
      if (
        blocks.some(
          (block, index) => index > 0 && blocks[index - 1]!.pos + blocks[index - 1]!.node.nodeSize !== block.pos,
        )
      )
        return null;
      // Retain explicitly selected nested levels as targets as well. Commands
      // replace only disjoint roots, but list conversion must visit each level.
      const nestedLists = ordered.filter((candidate) => isListNode(candidate.node) && !siblings.has(candidate.pos));
      return withSelectedListRanges(
        ctx,
        state,
        [
          ...blocks,
          ...nestedLists.map(({ node, pos }) => ({
            node,
            pos,
            type: getBlockTransformTypeForNode(ctx, node)!,
          })),
        ].sort((a, b) => a.pos - b.pos),
      );
    }
    if (textBlockCount > 1 && ordered.length > 0) {
      const blocks: CurrentBlock[] = [];
      for (const { node, pos } of ordered) {
        const type = getBlockTransformTypeForNode(ctx, node);
        if (!type) return null;
        blocks.push({ node, pos, type });
      }
      return withSelectedListRanges(ctx, state, blocks);
    }
  }
  const block =
    blockPosition === undefined
      ? currentBlock(state, ctx)
      : getBlockTransformContextAtPosition(ctx, state, blockPosition);
  return block ? [block] : null;
}

function withSelectedListRanges(ctx: Ctx, state: EditorState, blocks: CurrentBlock[]): CurrentBlock[] {
  return blocks.map((block) => {
    if (!isListNode(block.node)) return block;
    const indices: number[] = [];
    block.node.forEach((item, offset, index) => {
      const start = block.pos + 1 + offset;
      if (start < state.selection.to && start + item.nodeSize > state.selection.from) indices.push(index);
    });
    const from = indices[0] ?? 0;
    const to = (indices.at(-1) ?? block.node.childCount - 1) + 1;
    const selected = block.node.copy(Fragment.fromArray(block.node.content.content.slice(from, to)));
    return { ...block, listRange: { from, to }, type: getBlockTransformTypeForNode(ctx, selected)! };
  });
}

/** Preview the selected direct items for partial lists, not their untouched siblings. */
export function getBlockTransformPreviewRanges(blocks: CurrentBlock[]) {
  return blocks.flatMap((block) => {
    if (!hasPartialListRange(block)) return [{ from: block.pos, to: block.pos + block.node.nodeSize }];
    const ranges: { from: number; to: number }[] = [];
    block.node.forEach((item, offset, index) => {
      if (index >= block.listRange!.from && index < block.listRange!.to) {
        const from = block.pos + 1 + offset;
        ranges.push({ from, to: from + item.nodeSize });
      }
    });
    return ranges;
  });
}

function hasPartialListRange(block: CurrentBlock) {
  return Boolean(block.listRange && (block.listRange.from > 0 || block.listRange.to < block.node.childCount));
}

function isListNode(node: ProseMirrorNode) {
  return node.type.name === "bullet_list" || node.type.name === "ordered_list";
}

function disjointBlocks(blocks: CurrentBlock[]) {
  return blocks.filter(
    (block, index) =>
      !blocks
        .slice(0, index)
        .some((parent) => parent.pos <= block.pos && parent.pos + parent.node.nodeSize > block.pos),
  );
}

function isSimpleTextBlock(node: ProseMirrorNode, ctx: Ctx) {
  const types = schemaTypes(ctx);
  return node.type === types.paragraph || headingType(node, types.heading) !== null;
}

function quoteTextBlocks(node: ProseMirrorNode, ctx: Ctx) {
  const blocks: ProseMirrorNode[] = [];
  node.forEach((child) => {
    if (isSimpleTextBlock(child, ctx)) blocks.push(child);
  });
  return blocks.length === node.childCount ? blocks : null;
}

export function canTransformBlockNode(ctx: Ctx, node: ProseMirrorNode, target: BlockTransformType) {
  const source = getBlockTransformTypeForNode(ctx, node);
  if (!source) return false;
  if (target === "callout") return true;
  if (source === "callout") return target === "paragraph";
  if (target === "paragraph") return true;
  if (target === "bullet-list" || target === "ordered-list" || target === "task-list") {
    if (source === "blockquote") return quoteTextBlocks(node, ctx) !== null;
    return true;
  }
  if (source === "bullet-list" || source === "ordered-list" || source === "task-list") return true;
  if (source === "blockquote") return quoteTextBlocks(node, ctx)?.length === 1;
  return true;
}

function captureTextPoint(roots: CurrentBlock[], absolutePosition: number): TextPoint | null {
  const positions: TextBlockPosition[] = [];
  roots.forEach((root) => collectTextBlockPositions(root.node, root.pos, positions));
  const index = positions.findIndex(
    ({ contentStart, size }) => absolutePosition >= contentStart && absolutePosition <= contentStart + size,
  );
  if (index < 0) return null;
  const block = positions[index]!;
  return {
    blockIndex: index,
    offset: Math.max(0, Math.min(absolutePosition - block.contentStart, block.size)),
  };
}

function collectTextBlockPositions(node: ProseMirrorNode, positionBeforeNode: number, positions: TextBlockPosition[]) {
  if (node.isTextblock) {
    positions.push({ contentStart: positionBeforeNode + 1, size: node.content.size });
    return;
  }
  node.forEach((child, offset) => {
    collectTextBlockPositions(child, positionBeforeNode + 1 + offset, positions);
  });
}

function restoreTextSelection(
  transaction: Transaction,
  insertionPosition: number,
  insertedNodes: ProseMirrorNode[],
  anchor: TextPoint | null,
  head: TextPoint | null,
) {
  const positions: TextBlockPosition[] = [];
  let position = insertionPosition;
  for (const node of insertedNodes) {
    collectTextBlockPositions(node, position, positions);
    position += node.nodeSize;
  }

  const positionFor = (point: TextPoint | null) => {
    if (!point || positions.length === 0) return null;
    const block = positions[Math.min(point.blockIndex, positions.length - 1)]!;
    return block.contentStart + Math.min(point.offset, block.size);
  };

  const anchorPosition = positionFor(anchor);
  const headPosition = positionFor(head);
  if (anchorPosition !== null && headPosition !== null) {
    transaction.setSelection(TextSelection.create(transaction.doc, anchorPosition, headPosition));
    return;
  }

  const near = Math.min(insertionPosition + 1, transaction.doc.content.size);
  transaction.setSelection(Selection.near(transaction.doc.resolve(near), 1));
}

function replacementTransaction(state: EditorState, block: CurrentBlock | CurrentBlock[], nodes: ProseMirrorNode[]) {
  const blocks = Array.isArray(block) ? block : [block];
  const from = blocks[0]!.pos;
  const last = blocks.at(-1)!;
  const to = last.pos + last.node.nodeSize;
  const $from = state.doc.resolve(from);
  const $to = state.doc.resolve(to);
  const content = Fragment.fromArray(nodes);
  if (!$from.sameParent($to) || !$from.parent.canReplace($from.index(), $to.index(), content)) return null;
  const anchor = captureTextPoint(blocks, state.selection.anchor);
  const head = captureTextPoint(blocks, state.selection.head);
  const transaction = state.tr.replaceWith(from, to, content);
  restoreTextSelection(transaction, from, nodes, anchor, head);
  return transaction;
}

function targetTextNodeType(ctx: Ctx, target: BlockTransformType) {
  const types = schemaTypes(ctx);
  if (target === "paragraph") return { nodeType: types.paragraph, attrs: null };
  if (target.startsWith("heading-")) {
    return { nodeType: types.heading, attrs: { level: Number(target.slice(-1)) } };
  }
  return null;
}

function paragraphWithContent(ctx: Ctx, node: ProseMirrorNode, clear: boolean) {
  return schemaTypes(ctx).paragraph.create(null, clear ? Fragment.empty : node.content);
}

function listItemAttrs(target: BlockTransformType, index: number, existing?: ProseMirrorNode, orderedStart = 1) {
  const ordered = target === "ordered-list";
  return {
    ...(existing?.attrs ?? {}),
    label: ordered ? `${orderedStart + index}.` : "•",
    listType: ordered ? "ordered" : "bullet",
    checked:
      target === "task-list" ? (typeof existing?.attrs.checked === "boolean" ? existing.attrs.checked : false) : null,
  };
}

function createList(ctx: Ctx, target: BlockTransformType, blocks: ProseMirrorNode[], clear: boolean) {
  const types = schemaTypes(ctx);
  const listType = target === "ordered-list" ? types.orderedList : types.bulletList;
  const items = blocks.map((block, index) =>
    types.listItem.create(listItemAttrs(target, index), paragraphWithContent(ctx, block, clear)),
  );
  const attrs = target === "ordered-list" ? { order: 1, spread: false } : { spread: false };
  return listType.create(attrs, items);
}

function unwrapList(ctx: Ctx, list: ProseMirrorNode) {
  const types = schemaTypes(ctx);
  const blocks: ProseMirrorNode[] = [];
  list.forEach((item) => {
    if (item.type !== types.listItem) return;
    item.forEach((child, _offset, index) => {
      blocks.push(index === 0 && child.isTextblock ? types.paragraph.create(null, child.content) : child);
    });
  });
  return blocks;
}

function unwrapQuote(ctx: Ctx, quote: ProseMirrorNode) {
  const types = schemaTypes(ctx);
  const blocks: ProseMirrorNode[] = [];
  quote.forEach((child) => {
    blocks.push(child.isTextblock ? types.paragraph.create(null, child.content) : child);
  });
  return blocks;
}

function unwrapCallout(callout: ProseMirrorNode) {
  const blocks: ProseMirrorNode[] = [];
  callout.forEach((child) => blocks.push(child));
  return blocks;
}

function changeListType(transaction: Transaction, ctx: Ctx, block: CurrentBlock, target: BlockTransformType) {
  const types = schemaTypes(ctx);
  const targetList = target === "ordered-list" ? types.orderedList : types.bulletList;
  const listAttrs =
    target === "ordered-list"
      ? {
          order: block.node.type === types.orderedList ? Number(block.node.attrs.order) || 1 : 1,
          spread: Boolean(block.node.attrs.spread),
        }
      : { spread: Boolean(block.node.attrs.spread) };
  const orderedStart = target === "ordered-list" ? Number(listAttrs.order) || 1 : 1;

  transaction.setNodeMarkup(block.pos, targetList, listAttrs);
  const list = transaction.doc.nodeAt(block.pos);
  list?.forEach((item, offset, index) => {
    if (item.type !== types.listItem) return;
    transaction.setNodeMarkup(
      block.pos + 1 + offset,
      types.listItem,
      listItemAttrs(target, index, item, orderedStart),
      item.marks,
    );
  });
  return transaction;
}

function transformPartialLists(state: EditorState, ctx: Ctx, blocks: CurrentBlock[], target: BlockTransformType) {
  const types = schemaTypes(ctx);
  const targets = new Map(blocks.filter((block) => isListNode(block.node)).map((block) => [block.node, block]));
  type Segment = { node: ProseMirrorNode; selected: boolean };
  const visit = (node: ProseMirrorNode): Segment[] => {
    if (node.isLeaf) return [{ node, selected: false }];
    const content = node.content.content.flatMap((child) => visit(child).map((segment) => segment.node));
    const block = targets.get(node);
    if (!block) return [{ node: node.copy(Fragment.fromArray(content)), selected: false }];
    const { from, to } = block.listRange ?? { from: 0, to: node.childCount };
    const segments: Segment[] = [];
    const originalPart = (start: number, end: number) => {
      if (start === end) return;
      const order = (Number(node.attrs.order) || 1) + start;
      const attrs = node.type === types.orderedList ? { ...node.attrs, order } : node.attrs;
      segments.push({ node: node.type.create(attrs, content.slice(start, end), node.marks), selected: false });
    };
    originalPart(0, from);
    const selected = content.slice(from, to);
    if (target === "paragraph") {
      unwrapList(ctx, node.copy(Fragment.fromArray(selected))).forEach((child) =>
        segments.push({ node: child, selected: true }),
      );
    } else {
      const listType = target === "ordered-list" ? types.orderedList : types.bulletList;
      const order = node.type === types.orderedList ? (Number(node.attrs.order) || 1) + from : 1;
      const items = selected.map((item, index) =>
        types.listItem.create(listItemAttrs(target, index, item, order), item.content, item.marks),
      );
      segments.push({
        node: listType.create({ ...node.attrs, ...(target === "ordered-list" ? { order } : {}) }, items, node.marks),
        selected: true,
      });
    }
    originalPart(to, content.length);
    return segments;
  };

  const roots = disjointBlocks(blocks);
  const segments: Segment[] = [];
  for (const block of roots) {
    if (isListNode(block.node)) segments.push(...visit(block.node));
    else {
      const texts =
        block.type === "blockquote"
          ? quoteTextBlocks(block.node, ctx)
          : isSimpleTextBlock(block.node, ctx)
            ? [block.node]
            : null;
      if (!texts) return null;
      segments.push({ node: createList(ctx, target, texts, false), selected: true });
    }
  }
  // Adjacent selected blocks still form one list. Prefix/suffix fragments keep
  // their original type, numbering and checked states and act as boundaries.
  const merged: Segment[] = [];
  for (const segment of segments) {
    const previous = merged.at(-1);
    if (
      segment.selected &&
      previous?.selected &&
      isListNode(segment.node) &&
      previous.node.type === segment.node.type
    ) {
      const order = Number(previous.node.attrs.order) || 1;
      const items = [...previous.node.content.content, ...segment.node.content.content].map((item, index) =>
        types.listItem.create(listItemAttrs(target, index, item, order), item.content, item.marks),
      );
      previous.node = previous.node.copy(Fragment.fromArray(items));
    } else merged.push(segment);
  }
  return replacementTransaction(
    state,
    roots,
    merged.map((segment) => segment.node),
  );
}

function transformMultipleBlocks(state: EditorState, ctx: Ctx, blocks: CurrentBlock[], payload: TransformPayload) {
  // Slash replacement clears one prepared block; it must not erase a range.
  if (payload.clearCurrentText) return null;
  const target = blocks.every((block) => selectedBlockType(block) === payload.type) ? "paragraph" : payload.type;
  if (["bullet-list", "ordered-list", "task-list"].includes(payload.type) && blocks.some(hasPartialListRange)) {
    return transformPartialLists(state, ctx, blocks, target);
  }
  const selectedBlocks = blocks;
  blocks = disjointBlocks(blocks);
  const types = schemaTypes(ctx);
  if (target === "callout") {
    const content = blocks.flatMap((block) => (block.type === "callout" ? unwrapCallout(block.node) : [block.node]));
    return replacementTransaction(state, blocks, [types.callout.create({ calloutType: "note" }, content)]);
  }
  if (target === "bullet-list" || target === "ordered-list" || target === "task-list") {
    // Markup-only conversion preserves positions, marks and selection even for
    // overlapping parent/child list targets, and stays one history operation.
    if (blocks.length === 1 && selectedBlocks.every((block) => isListNode(block.node))) {
      const transaction = state.tr;
      selectedBlocks.forEach((block) => changeListType(transaction, ctx, block, target));
      return transaction;
    }
    const selectedLists = new Set(selectedBlocks.filter((block) => isListNode(block.node)).map((block) => block.node));
    const convertSelectedLists = (node: ProseMirrorNode): ProseMirrorNode => {
      if (node.isLeaf) return node;
      const content = Fragment.fromArray(node.content.content.map(convertSelectedLists));
      if (!selectedLists.has(node)) return node.copy(content);
      const listType = target === "ordered-list" ? types.orderedList : types.bulletList;
      const order = node.type === types.orderedList ? Number(node.attrs.order) || 1 : 1;
      return listType.create(
        { ...node.attrs, ...(target === "ordered-list" ? { order } : {}) },
        content.content.map((item, index) =>
          types.listItem.create(listItemAttrs(target, index, item, order), item.content, item.marks),
        ),
        node.marks,
      );
    };
    const items: ProseMirrorNode[] = [];
    const order = blocks[0]!.node.type === types.orderedList ? Number(blocks[0]!.node.attrs.order) || 1 : 1;
    for (const block of blocks) {
      if (block.node.type === types.bulletList || block.node.type === types.orderedList) {
        block.node.forEach((item) =>
          items.push(
            types.listItem.create(
              listItemAttrs(target, items.length, item, order),
              convertSelectedLists(item).content,
              item.marks,
            ),
          ),
        );
      } else {
        const texts =
          block.type === "blockquote"
            ? quoteTextBlocks(block.node, ctx)
            : isSimpleTextBlock(block.node, ctx)
              ? [block.node]
              : null;
        if (!texts) return null;
        texts.forEach((node) =>
          items.push(
            types.listItem.create(
              listItemAttrs(target, items.length, undefined, order),
              paragraphWithContent(ctx, node, false),
            ),
          ),
        );
      }
    }
    const listType = target === "ordered-list" ? types.orderedList : types.bulletList;
    const attrs = {
      ...(target === "ordered-list" ? { order } : {}),
      spread: blocks.some((block) => block.node.attrs.spread),
    };
    return replacementTransaction(state, blocks, [listType.create(attrs, items)]);
  }
  const texts: ProseMirrorNode[] = [];
  for (const block of blocks) {
    if (block.type === "callout" && target !== "paragraph") return null;
    const children =
      block.type === "callout"
        ? unwrapCallout(block.node)
        : block.type === "blockquote"
          ? unwrapQuote(ctx, block.node)
          : block.node.type === types.bulletList || block.node.type === types.orderedList
            ? unwrapList(ctx, block.node)
            : [block.node];
    // Never leave a nested structural block unchanged as a silent partial
    // heading/paragraph conversion. The whole unsupported range is a no-op.
    if (!children.every((node) => isSimpleTextBlock(node, ctx))) return null;
    texts.push(...children);
  }
  if (target === "blockquote") {
    return replacementTransaction(state, blocks, [
      types.blockquote.create(
        null,
        texts.map((node) => paragraphWithContent(ctx, node, false)),
      ),
    ]);
  }
  const textTarget = targetTextNodeType(ctx, target);
  if (!textTarget) return null;
  const nodes = texts.map((node) => textTarget.nodeType.create(textTarget.attrs, node.content, node.marks));
  if (Fragment.fromArray(blocks.map((block) => block.node)).eq(Fragment.fromArray(nodes))) return null;
  return replacementTransaction(state, blocks, nodes);
}

function transformTransaction(state: EditorState, ctx: Ctx, payload: TransformPayload) {
  // + supplies its prepared paragraph explicitly, including after a nested
  // list. Resolving it as a transform handle would select the ancestor list.
  const paragraph =
    payload.clearCurrentText && payload.blockPosition !== undefined
      ? explicitParagraph(state, ctx, payload.blockPosition)
      : null;
  const blocks =
    payload.clearCurrentText && payload.blockPosition !== undefined
      ? paragraph
        ? [paragraph]
        : null
      : getBlockTransformTargets(ctx, state, payload.blockPosition);
  if (!blocks) return null;
  if (blocks.length > 1 || blocks.some((block) => hasPartialListRange(block) || selectedBlockType(block) === null)) {
    return transformMultipleBlocks(state, ctx, blocks, payload);
  }
  const block = blocks[0];
  if (!block || !canTransformBlockNode(ctx, block.node, payload.type)) return null;
  const clear = Boolean(payload.clearCurrentText);
  const target = !clear && block.type === payload.type ? "paragraph" : payload.type;
  const sourceIsList = block.type === "bullet-list" || block.type === "ordered-list" || block.type === "task-list";
  const targetIsList = target === "bullet-list" || target === "ordered-list" || target === "task-list";

  if (target === "callout") {
    const content = clear ? schemaTypes(ctx).paragraph.create() : block.node;
    const callout = schemaTypes(ctx).callout.create({ calloutType: "note" }, content);
    return replacementTransaction(state, block, [callout]);
  }

  if (sourceIsList && targetIsList) return changeListType(state.tr, ctx, block, target);

  if (targetIsList) {
    const sourceBlocks = block.type === "blockquote" ? quoteTextBlocks(block.node, ctx) : [block.node];
    if (!sourceBlocks) return null;
    const list = createList(ctx, target, sourceBlocks, clear);
    return replacementTransaction(state, block, [list]);
  }

  if (target === "paragraph") {
    if (block.type === "callout") {
      return replacementTransaction(state, block, unwrapCallout(block.node));
    }
    if (sourceIsList) return replacementTransaction(state, block, unwrapList(ctx, block.node));
    if (block.type === "blockquote") return replacementTransaction(state, block, unwrapQuote(ctx, block.node));
  }

  if (sourceIsList && target === "blockquote") {
    const unwrapped = unwrapList(ctx, block.node);
    const quote = schemaTypes(ctx).blockquote.create(null, Fragment.fromArray(unwrapped));
    return replacementTransaction(state, block, [quote]);
  }

  if (sourceIsList && target.startsWith("heading-")) {
    const textTarget = targetTextNodeType(ctx, target);
    if (!textTarget) return null;
    const unwrapped = unwrapList(ctx, block.node).map((node) =>
      isSimpleTextBlock(node, ctx)
        ? textTarget.nodeType.create(textTarget.attrs, clear ? Fragment.empty : node.content, node.marks)
        : node,
    );
    return replacementTransaction(state, block, unwrapped);
  }

  const sourceTextBlock = block.type === "blockquote" ? (quoteTextBlocks(block.node, ctx)?.[0] ?? null) : block.node;
  if (!sourceTextBlock) return null;

  if (target === "blockquote") {
    const paragraph = paragraphWithContent(ctx, sourceTextBlock, clear);
    return replacementTransaction(state, block, [schemaTypes(ctx).blockquote.create(null, paragraph)]);
  }

  const textTarget = targetTextNodeType(ctx, target);
  if (!textTarget) return null;
  const content = clear ? Fragment.empty : sourceTextBlock.content;
  const node = textTarget.nodeType.create(textTarget.attrs, content, sourceTextBlock.marks);
  if (!clear && block.type === target && block.node.eq(node)) return null;
  return replacementTransaction(state, block, [node]);
}

export function canRunBlockTransform(ctx: Ctx, state: EditorState, type: BlockTransformType, blockPosition?: number) {
  return Boolean(transformTransaction(state, ctx, { type, blockPosition })?.docChanged);
}

export const transformCurrentBlockCommand = $command<TransformPayload, "TransformCurrentBlock">(
  "TransformCurrentBlock",
  (ctx) => (payload) => (state, dispatch, view) => {
    if (!payload) return false;
    const transaction = transformTransaction(state, ctx, payload);
    if (!transaction?.docChanged) return false;
    dispatch?.(
      (payload.clearCurrentText && payload.blockPosition !== undefined
        ? transaction
        : closeHistory(transaction)
      ).scrollIntoView(),
    );
    if (dispatch) view?.focus();
    return true;
  },
);

export function runBlockTransform(
  ctx: Ctx,
  type: BlockTransformType,
  clearCurrentText = false,
  blockPosition?: number,
) {
  const result = ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, {
    type,
    clearCurrentText,
    blockPosition,
  });
  ctx.get(editorViewCtx).focus();
  return result;
}

function explicitParagraph(state: EditorState, ctx: Ctx, position: number): CurrentBlock | null {
  const node = state.doc.nodeAt(position);
  return node?.type === paragraphSchema.type(ctx) ? { node, pos: position, type: "paragraph" } : null;
}

function selectedParagraph(state: EditorState, ctx: Ctx, allowContent: boolean, blockPosition?: number) {
  const block = blockPosition === undefined ? currentBlock(state, ctx) : explicitParagraph(state, ctx, blockPosition);
  if (!block || block.type !== "paragraph" || (!allowContent && block.node.content.size !== 0)) return null;
  return block;
}

export function canInsertBlock(ctx: Ctx, type: BlockInsertType, schema?: Schema) {
  const activeSchema = schema ?? ctx.get(editorViewCtx)?.state?.schema;
  if (type === "image") return Boolean(activeSchema?.nodes["image-block"]);
  if (type === "audio") return Boolean(activeSchema?.nodes["audio-block"]);
  if (type === "file") return Boolean(activeSchema?.nodes["note-file"]);
  if (type === "table") return Boolean(activeSchema?.nodes.table);
  return true;
}

function createInsertNode(ctx: Ctx, type: BlockInsertType, schema: Schema): ProseMirrorNode | null {
  if (type === "divider") return hrSchema.type(ctx).create();
  if (type === "code") return codeBlockSchema.type(ctx).createAndFill() ?? null;
  if (type === "table") return createTable(ctx, 3, 3);
  if (type === "image") return schema.nodes["image-block"]?.createAndFill() ?? null;
  if (type === "audio") return schema.nodes["audio-block"]?.createAndFill() ?? null;
  if (type === "file") return schema.nodes["note-file"]?.createAndFill() ?? null;
  return null;
}

export const insertBlockAtEmptyParagraphCommand = $command<InsertPayload, "InsertBlockAtEmptyParagraph">(
  "InsertBlockAtEmptyParagraph",
  (ctx) => (payload) => (state, dispatch, view) => {
    if (!payload || !canInsertBlock(ctx, payload.type, state.schema)) return false;
    const { type } = payload;
    const block = selectedParagraph(state, ctx, Boolean(payload.clearCurrentText), payload.blockPosition);
    if (!block) return false;

    const node = createInsertNode(ctx, type, state.schema);
    if (!node) return false;

    const transaction = state.tr.replaceWith(block.pos, block.pos + block.node.nodeSize, node);
    if (type === "table") {
      transaction.setSelection(TextSelection.near(transaction.doc.resolve(block.pos + 1), 1));
    } else if (node.isTextblock) {
      transaction.setSelection(TextSelection.near(transaction.doc.resolve(block.pos + 1), 1));
    } else if (NodeSelection.isSelectable(node)) {
      transaction.setSelection(NodeSelection.create(transaction.doc, block.pos));
    } else {
      transaction.setSelection(Selection.near(transaction.doc.resolve(block.pos + 1), 1));
    }
    dispatch?.(
      (payload.clearCurrentText && payload.blockPosition !== undefined
        ? transaction
        : closeHistory(transaction)
      ).scrollIntoView(),
    );
    if (dispatch) view?.focus();
    return true;
  },
);

export function runBlockInsert(ctx: Ctx, type: BlockInsertType, clearCurrentText = false, blockPosition?: number) {
  const result = ctx.get(commandsCtx).call(insertBlockAtEmptyParagraphCommand.key, {
    type,
    clearCurrentText,
    blockPosition,
  });
  ctx.get(editorViewCtx).focus();
  return result;
}

/**
 * Insert a structural block at the current caret without discarding surrounding
 * text. Mobile controls use this path because they can be invoked from a filled
 * paragraph, list or quote; slash and desktop plus retain their replace-empty
 * semantics through `runBlockInsert`.
 */
export function runBlockInsertAtSelection(ctx: Ctx, type: BlockInsertType) {
  const view = ctx.get(editorViewCtx);
  if (!canInsertBlock(ctx, type, view.state.schema)) return false;
  const node = createInsertNode(ctx, type, view.state.schema);
  if (!node) return false;

  const insertionPosition = view.state.selection.from;
  const commands = ctx.get(commandsCtx);
  const result = commands.call(addBlockTypeCommand.key, { nodeType: node });
  if (result && type === "table") {
    commands.call(selectTextNearPosCommand.key, { pos: insertionPosition });
  }
  view.focus();
  return result;
}
