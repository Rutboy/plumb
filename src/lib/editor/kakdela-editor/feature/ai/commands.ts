import { aiComposerKey } from "./composer-state";
import { candidate } from "./preview";
import { closeHistory } from "@milkdown/kit/prose/history";
/** Adapted from Milkdown Crepe 7.22.1 AI commands (MIT). */
import type { Ctx } from "@milkdown/kit/ctx";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import type { Node } from "@milkdown/kit/prose/model";
import type { EditorView } from "@milkdown/kit/prose/view";
import { TextSelection } from "@milkdown/kit/prose/state";
import {
  acceptAllDiffsCmd,
  startDiffReviewFromDocCmd,
  clearDiffReviewCmd,
  diffPluginKey,
} from "@milkdown/kit/plugin/diff";
import { pushChunkCmd, startStreamingCmd, streamingPluginKey } from "@milkdown/kit/plugin/streaming";
import { $command, $ctx } from "@milkdown/kit/utils";
import { resolveAIOperation } from "./context";
import type {
  AIFeatureConfig,
  AIOperationKind,
  AIPromptContext,
  EditorAIProvider,
  ResolvedAIOperation,
  RunAIOptions,
} from "./types";

interface AIConfigValue {
  provider?: EditorAIProvider;
  onError(error: unknown): void;
  showFloatingTrigger: boolean;
  transcribe?: AIFeatureConfig["transcribe"];
  openSpeechSettings?: AIFeatureConfig["openSpeechSettings"];
  onComposerChange?: AIFeatureConfig["onComposerChange"];
}

const activeAIAbortControllers = new WeakMap<EditorView, AbortController>();

export function abortAIRequestForContext(view: EditorView): boolean {
  const abortController = activeAIAbortControllers.get(view);
  if (!abortController) return false;
  activeAIAbortControllers.delete(view);
  abortController.abort();
  return true;
}

export const aiConfigCtx = $ctx<AIConfigValue, "kakDelaAIConfig">(
  {
    provider: undefined,
    onError: () => undefined,
    showFloatingTrigger: false,
  },
  "kakDelaAIConfig",
);

export const aiSessionCtx = $ctx(
  {
    abortController: null as AbortController | null,
    label: "",
    lastInstruction: "",
    failed: false,
    lastLabel: undefined as string | undefined,
    lastKind: "transformation" as AIOperationKind,
    lastFrom: -1,
    lastTo: -1,
    diffOwnedByAI: false,
    sourceDoc: null as Node | null,
    resultDoc: null as Node | null,
  },
  "kakDelaAISession",
);

function clearActiveSession(ctx: Ctx): void {
  activeAIAbortControllers.delete(ctx.get(editorViewCtx));
  const session = ctx.get(aiSessionCtx.key);
  ctx.set(aiSessionCtx.key, { ...session, abortController: null, label: "" });
}

function emitError(ctx: Ctx, error: unknown): void {
  try {
    ctx.get(aiConfigCtx.key).onError(error);
  } catch {
    // A host error renderer must never leave streaming active or expose data.
  }
}

function stopPreview(ctx: Ctx) {
  const view = ctx.get(editorViewCtx);
  view.dispatch(view.state.tr.setMeta(streamingPluginKey, { type: "abort" }).setMeta("addToHistory", false));
}

async function runProvider(
  ctx: Ctx,
  provider: EditorAIProvider,
  prompt: AIPromptContext,
  abortController: AbortController,
  operation: { kind: AIOperationKind; scope: "selection" | "document" },
): Promise<void> {
  const view = ctx.get(editorViewCtx);
  try {
    const commands = ctx.get(commandsCtx);
    let received = false;
    for await (const chunk of provider(prompt, abortController.signal, operation)) {
      if (abortController.signal.aborted) return;
      if (!chunk) continue;
      received = true;
      commands.call(pushChunkCmd.key, chunk);
    }
    if (abortController.signal.aborted) return;
    if (!received) throw new Error("ИИ вернул пустой ответ. Попробуйте ещё раз.");
    const session = ctx.get(aiSessionCtx.key);
    const streamingState = streamingPluginKey.getState(ctx.get(editorViewCtx).state);
    if (
      session.abortController !== abortController ||
      !session.sourceDoc ||
      !streamingState?.active ||
      !streamingState.originalDoc.eq(session.sourceDoc)
    ) {
      stopPreview(ctx);
      return;
    }
    const result = candidate(ctx, ctx.get(editorViewCtx).state, streamingState);
    ctx.set(aiSessionCtx.key, { ...session, diffOwnedByAI: true, resultDoc: null });
    stopPreview(ctx);
    const ended = commands.call(startDiffReviewFromDocCmd.key, result);
    const diffState = diffPluginKey.getState(ctx.get(editorViewCtx).state);
    if (ended && diffState?.active) {
      const current = ctx.get(aiSessionCtx.key);
      ctx.set(aiSessionCtx.key, { ...current, resultDoc: diffState.newDoc });
    } else {
      const current = ctx.get(aiSessionCtx.key);
      ctx.set(aiSessionCtx.key, { ...current, diffOwnedByAI: false, resultDoc: null });
      view.dispatch(view.state.tr.setMeta(aiComposerKey, { phase: "closed" }));
    }
  } catch (error) {
    if (abortController.signal.aborted) return;
    try {
      ctx.update(aiSessionCtx.key, (session) => ({ ...session, failed: true }));
      stopPreview(ctx);
      const view = ctx.get(editorViewCtx);
      const session = ctx.get(aiSessionCtx.key);
      if (
        session.abortController === abortController &&
        session.sourceDoc?.eq(view.state.doc) &&
        session.lastFrom >= 0 &&
        session.lastTo <= view.state.doc.content.size
      ) {
        view.dispatch(
          view.state.tr
            .setSelection(TextSelection.create(view.state.doc, session.lastFrom, session.lastTo))
            .setMeta("addToHistory", false),
        );
      }
    } catch {
      // The editor was destroyed between the provider failure and cleanup.
      abortController.abort();
    }
    if (!abortController.signal.aborted) {
      const session = ctx.get(aiSessionCtx.key);
      if (session.sourceDoc?.eq(view.state.doc)) {
        const range =
          session.lastFrom === session.lastTo
            ? { type: "document", cursor: session.lastFrom }
            : { type: "selection", from: session.lastFrom, to: session.lastTo };
        view.dispatch(view.state.tr.setMeta(aiComposerKey, { phase: "composing", range, kind: session.lastKind }));
      }
      emitError(ctx, error);
    }
  } finally {
    if (activeAIAbortControllers.get(view) === abortController) {
      activeAIAbortControllers.delete(view);
      try {
        if (ctx.get(aiSessionCtx.key).abortController === abortController) clearActiveSession(ctx);
      } catch {
        // The editor may have been destroyed while the provider was closing
        // its aborted stream. Its context no longer owns visible AI state.
      }
    }
  }
}

export const runAICmd = $command("KakDelaRunAI", (ctx) => (options?: RunAIOptions) => (state, dispatch) => {
  const instruction = options?.instruction.trim();
  if (!instruction) return false;
  const config = ctx.get(aiConfigCtx.key);
  if (!ctx.get(editorViewCtx).editable) return false;
  if (!config.provider) return false;
  if (ctx.get(aiSessionCtx.key).abortController) return false;
  if (streamingPluginKey.getState(state)?.active || diffPluginKey.getState(state)?.active) return false;
  if (!dispatch) return true;

  const kind = options?.kind ?? "transformation";
  const label = options?.label;
  let operation: ResolvedAIOperation;
  try {
    operation = resolveAIOperation(ctx, instruction, kind);
  } catch (error) {
    emitError(ctx, error);
    return false;
  }

  const abortController = new AbortController();
  activeAIAbortControllers.set(ctx.get(editorViewCtx), abortController);
  ctx.set(aiSessionCtx.key, {
    abortController,
    label: label ?? "",
    lastInstruction: instruction,
    failed: false,
    lastLabel: label,
    lastKind: kind,
    lastFrom: operation.scope.type === "selection" ? operation.scope.from : operation.scope.cursor,
    lastTo: operation.scope.type === "selection" ? operation.scope.to : operation.scope.cursor,
    diffOwnedByAI: false,
    sourceDoc: state.doc,
    resultDoc: null,
  });
  const commands = ctx.get(commandsCtx);
  const started =
    operation.target.type === "replace-document"
      ? commands.call(startStreamingCmd.key)
      : operation.target.type === "replace-selection"
        ? commands.call(startStreamingCmd.key, { insertAt: "selection" })
        : commands.call(startStreamingCmd.key, { insertAt: operation.target.position });
  if (!started) {
    clearActiveSession(ctx);
    return false;
  }
  void runProvider(ctx, config.provider, operation.prompt, abortController, { kind, scope: operation.scope.type });
  return true;
});

/** Applies an AI-owned diff only while the reviewed source snapshot is current. */
export const acceptAIResultCmd = $command("KakDelaAcceptAIResult", (ctx) => () => (state, dispatch) => {
  const session = ctx.get(aiSessionCtx.key);
  const diffState = diffPluginKey.getState(state);
  if (!diffState?.active || !session.diffOwnedByAI || !session.sourceDoc || !session.resultDoc) return false;
  if (!state.doc.eq(session.sourceDoc) || !diffState.newDoc.eq(session.resultDoc)) {
    if (dispatch) {
      ctx.get(commandsCtx).call(clearDiffReviewCmd.key);
      emitError(ctx, new Error("Текст заметки изменился. Запусти ИИ ещё раз."));
    }
    return false;
  }
  if (!dispatch) return true;
  dispatch(closeHistory(state.tr));
  return ctx.get(commandsCtx).call(acceptAllDiffsCmd.key);
});

export const abortAICmd = $command("KakDelaAbortAI", (ctx) => () => (state, dispatch) => {
  const session = ctx.get(aiSessionCtx.key);
  if (!dispatch) return Boolean(session.abortController);
  if (!session.abortController) return false;
  if (!abortAIRequestForContext(ctx.get(editorViewCtx))) session.abortController.abort();
  clearActiveSession(ctx);
  if (streamingPluginKey.getState(state)?.active) {
    stopPreview(ctx);
  }
  return true;
});

export function retireAI(ctx: Ctx) {
  const view = ctx.get(editorViewCtx);
  if (streamingPluginKey.getState(view.state)?.active) ctx.get(commandsCtx).call(abortAICmd.key);
  if (diffPluginKey.getState(view.state)?.active) ctx.get(commandsCtx).call(clearDiffReviewCmd.key);
  if (aiComposerKey.getState(view.state)?.phase === "composing")
    view.dispatch(view.state.tr.setMeta(aiComposerKey, { phase: "closed" }));
}

export function configureAI(config: AIFeatureConfig) {
  return (ctx: Ctx) => {
    ctx.update(aiConfigCtx.key, (current) => ({
      ...current,
      provider: config.provider,
      onError: config.onError ?? current.onError,
      onComposerChange: config.onComposerChange,
      transcribe: config.transcribe,
      openSpeechSettings: config.openSpeechSettings,
      showFloatingTrigger: config.showFloatingTrigger ?? current.showFloatingTrigger,
    }));
  };
}
