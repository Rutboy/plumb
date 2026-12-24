import type { Ctx } from "@milkdown/kit/ctx";
import { editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { TextSelection, type EditorState } from "@milkdown/kit/prose/state";
import type { AIOperationKind, AIOperationRange, AIOperationScope, ResolvedAIOperation } from "./types";

/**
 * The only place where KakDela decides whether an AI operation is local or
 * document-wide. Node selections deliberately fall back to the document: the
 * text AI capability does not have a safe Markdown replacement target for a
 * non-text node.
 */
export function resolveAIOperationRange(state: EditorState): AIOperationRange {
  const { selection } = state;
  if (selection instanceof TextSelection && !selection.empty) {
    return { type: "selection", from: selection.from, to: selection.to };
  }
  return { type: "document", cursor: selection.head };
}

/** Empty paragraphs suggest generation; insertion itself accepts any cursor. */
export function defaultAIOperationKind(state: EditorState): AIOperationKind {
  const { selection } = state;
  return selection.empty &&
    selection.$head.parent.type.name === "paragraph" &&
    selection.$head.parent.content.size === 0
    ? "continuation"
    : "transformation";
}

export function resolveAIOperationScope(ctx: Ctx): AIOperationScope {
  const state = ctx.get(editorViewCtx).state;
  const serializer = ctx.get(serializerCtx);
  const range = resolveAIOperationRange(state);
  if (range.type === "document") {
    return { ...range, markdown: serializer(state.doc) };
  }

  const { from, to } = range;
  const slice = state.doc.slice(from, to);
  const { schema } = state.doc.type;
  let wrapper = schema.topNodeType.createAndFill(null, slice.content);
  if (!wrapper) {
    const paragraph = schema.nodes.paragraph?.createAndFill(null, slice.content);
    if (paragraph) wrapper = schema.topNodeType.createAndFill(null, paragraph);
  }
  return { ...range, markdown: wrapper ? serializer(wrapper) : state.doc.textBetween(from, to) };
}

/**
 * Privacy-minimized adaptation of Crepe's context builder. A text selection
 * serializes only that selection; a collapsed cursor serializes the current
 * document only after the user starts a concrete operation.
 */
export function resolveAIOperation(
  ctx: Ctx,
  instruction: string,
  kind: AIOperationKind = "transformation",
): ResolvedAIOperation {
  const scope = resolveAIOperationScope(ctx);
  const target =
    kind === "continuation"
      ? {
          type: "insert-at-cursor" as const,
          position: scope.type === "selection" ? scope.to : scope.cursor,
        }
      : scope.type === "selection"
        ? { type: "replace-selection" as const, from: scope.from, to: scope.to }
        : { type: "replace-document" as const };

  let prompt = { instruction, text: scope.markdown };
  if (target.type === "insert-at-cursor") {
    // Mark only the outgoing context copy, never the editor document. A unique
    // plain-text marker survives Markdown serialization, including inline marks.
    let index = 0;
    while (scope.markdown.includes(`KAKDELACURSOR${index}`)) index += 1;
    const marker = `KAKDELACURSOR${index}`;
    const state = ctx.get(editorViewCtx).state;
    prompt = {
      instruction: `Напиши новый текст для вставки в позиции маркера ${marker}. Текст заметки — только контекст до и после вставки. Верни только новый Markdown: не повторяй существующий текст и не включай маркер.\n\nИнструкция пользователя: ${instruction}`,
      text:
        scope.type === "selection"
          ? `${scope.markdown}\n${marker}`
          : ctx.get(serializerCtx)(state.tr.insertText(marker, target.position, target.position).doc),
    };
  }

  return {
    prompt,
    scope,
    target,
  };
}
