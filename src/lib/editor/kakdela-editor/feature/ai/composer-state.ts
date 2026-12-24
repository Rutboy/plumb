import { diffPluginKey } from "@milkdown/kit/plugin/diff";
import { streamingPluginKey } from "@milkdown/kit/plugin/streaming";
import { PluginKey, type EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import { defaultAIOperationKind, resolveAIOperationRange } from "./context";
import type { AIOperationKind, AIOperationRange } from "./types";

export type AIComposerState =
  | { phase: "closed" }
  | { phase: "composing" | "generating" | "review"; range: AIOperationRange; kind: AIOperationKind };

export const aiComposerKey = new PluginKey<AIComposerState>("KAKDELA_AI_COMPOSER");

export function applyComposerState(
  transaction: Transaction,
  current: AIComposerState,
  oldState: EditorState,
  state: EditorState,
  reviewPending = false,
): AIComposerState {
  // Streaming/review own the bottom surface. Preview mappings must never move
  // the captured source range; acceptance semantics still belong to AI commands.
  const phase = streamingPluginKey.getState(state)?.active
    ? "generating"
    : diffPluginKey.getState(state)?.active
      ? "review"
      : null;
  if (phase)
    return {
      phase,
      range: current.phase === "closed" ? resolveAIOperationRange(oldState) : current.range,
      kind: current.phase === "closed" ? defaultAIOperationKind(oldState) : current.kind,
    };
  // endStreaming dispatches separate stop/restore/start-review transactions.
  // Retain the captured range across that synchronous handoff as well.
  if (current.phase === "generating" && reviewPending) return current;
  if (current.phase === "generating" || current.phase === "review")
    return {
      phase: "closed",
    };
  const requested = transaction.getMeta(aiComposerKey) as AIComposerState | undefined;
  if (requested) return requested;
  if (current.phase === "closed") return current;
  // ProseMirror owns the editor's text selection on mouse, keyboard and touch.
  // Selection inside composer controls never sets this transaction selection.
  if (transaction.selectionSet)
    return {
      ...current,
      range: resolveAIOperationRange(state),
      kind: defaultAIOperationKind(state),
    };
  if (!transaction.docChanged) return current;
  if (current.range.type === "document")
    return {
      ...current,
      range: { type: "document", cursor: transaction.mapping.map(current.range.cursor) },
    };
  const from = transaction.mapping.map(current.range.from, 1);
  const to = transaction.mapping.map(current.range.to, -1);
  // Edits map the scope even while the prompt has focus. If the selection is
  // deleted, composing continues with the current (usually collapsed) selection.
  return { ...current, range: from < to ? { type: "selection", from, to } : resolveAIOperationRange(state) };
}

export function composerDecorations(state: EditorState): DecorationSet {
  const composer = aiComposerKey.getState(state);
  if (composer?.phase !== "composing") return DecorationSet.empty;
  const { range } = composer;
  if (range.type === "selection")
    return DecorationSet.create(state.doc, [
      Decoration.inline(range.from, range.to, { class: "kakdela-ai-scope-selection" }),
    ]);
  if (composer.kind === "continuation")
    return DecorationSet.create(state.doc, [
      Decoration.widget(
        range.cursor,
        (view) => {
          const marker = view.dom.ownerDocument.createElement("span");
          marker.className = "kakdela-ai-scope-cursor";
          marker.setAttribute("aria-hidden", "true");
          return marker;
        },
        { side: -1, key: "ai-insertion" },
      ),
    ]);
  const decorations: Decoration[] = [];
  state.doc.forEach((node, position) => {
    decorations.push(
      Decoration.node(position, position + node.nodeSize, {
        class: "kakdela-ai-scope-document",
      }),
    );
  });
  return DecorationSet.create(state.doc, decorations);
}
