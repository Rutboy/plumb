import { editorText } from "@/i18n";

import type { Ctx } from "@milkdown/kit/ctx";
import { streamingPluginKey } from "@milkdown/kit/plugin/streaming";
import { commandsCtx } from "@milkdown/kit/core";
import { protectedContent, safeTaskText } from "./preview";
import { clearDiffReviewCmd, diffPluginKey } from "@milkdown/kit/plugin/diff";
import { Plugin, TextSelection, type PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $ctx, $prose } from "@milkdown/kit/utils";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { Sparkles } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { aiComposerSurfaceClassName } from "@/components/ai/composer";
import { getEditorViewportSnapshot, subscribeEditorViewport } from "@/components/editor-visual-viewport";
import { setEditorBottomOverlay } from "../../utils/bottom-overlay";
import {
  acceptAIResultCmd,
  abortAICmd,
  abortAIRequestForContext,
  aiConfigCtx,
  aiSessionCtx,
  runAICmd,
} from "./commands";
import { ComposerPanel } from "./composer-panel";
import { aiComposerKey, applyComposerState, composerDecorations, type AIComposerState } from "./composer-state";
import { defaultAIOperationKind, resolveAIOperationRange } from "./context";
import { DiffActionsView } from "./diff-actions";
import type { AIFeatureConfig, AIOperationKind } from "./types";

export interface AIComposerAPI {
  show(): void;
  focus(): void;
  hide(): void;
}

export const aiComposerAPI = $ctx<AIComposerAPI, "kakDelaAIComposerAPI">(
  {
    show() {},
    focus() {},
    hide() {},
  },
  "kakDelaAIComposerAPI",
);
export const getAIComposerAPI = (ctx: Ctx) => ctx.get(aiComposerAPI.key);

class AIComposerProvider implements PluginView {
  readonly #window: Window;
  readonly #layer: HTMLElement;
  readonly #surface: HTMLElement;
  readonly #composer: HTMLElement;
  readonly #root: Root;
  readonly #trigger: HTMLButtonElement;
  readonly #triggerRoot: Root;
  readonly #loading: HTMLElement;
  readonly #preview: HTMLElement;
  readonly #loadingLabel: HTMLElement;
  readonly #cancel: HTMLButtonElement;
  readonly #diff: DiffActionsView;
  readonly #space: HTMLElement;
  readonly #scrollport: HTMLElement;
  readonly #initialScrollPadding: string;
  readonly #unsubscribeViewport: () => void;
  readonly #resizeObserver: ResizeObserver;
  readonly #placementObserver: MutationObserver;
  readonly #onComposerChange: AIFeatureConfig["onComposerChange"];
  readonly #scopeId = `kakdela-ai-scope-${Math.random().toString(36).slice(2, 9)}`;
  #frame: number | null = null;
  #renderSignature = "";
  #hostComposing = false;
  #destroyed = false;
  #scrollInset = 240;
  #revealScope = false;
  #triggerLift = 0;

  constructor(
    readonly ctx: Ctx,
    readonly view: EditorView,
  ) {
    this.#onComposerChange = ctx.get(aiConfigCtx.key).onComposerChange;
    const doc = view.dom.ownerDocument;
    this.#window = doc.defaultView ?? window;
    this.#layer = doc.createElement("div");
    // Portal out of the transformed mobile visual-viewport frame. All layout
    // still belongs to this editor and uses its measured content rectangle.
    this.#layer.className = "kakdela-editor kakdela-ai-layer ym-hide-content";
    this.#surface = doc.createElement("section");
    this.#surface.className = `kakdela-ai-surface ${aiComposerSurfaceClassName}`;
    this.#surface.setAttribute("aria-label", editorText("ИИ для заметки"));
    this.#composer = doc.createElement("div");
    this.#root = createRoot(this.#composer);
    this.#trigger = doc.createElement("button");
    this.#trigger.type = "button";
    this.#trigger.className = buttonVariants({
      variant: "ghost",
      size: "icon",
      className: "kakdela-ai-floating-trigger",
    });
    this.#trigger.dataset.slot = "button";
    this.#trigger.dataset.variant = "ghost";
    this.#trigger.dataset.size = "icon";
    this.#trigger.setAttribute("aria-label", editorText("Открыть ИИ"));
    this.#trigger.title = editorText("Открыть ИИ");
    this.#triggerRoot = createRoot(this.#trigger);
    this.#triggerRoot.render(<Sparkles className="size-5" aria-hidden="true" />);
    this.#trigger.addEventListener("pointerdown", (event) => event.preventDefault());
    this.#trigger.addEventListener("click", this.show);
    this.#loading = doc.createElement("div");
    this.#loading.className = "kakdela-ai-loading";
    this.#loadingLabel = doc.createElement("span");
    this.#loadingLabel.role = "status";
    this.#loadingLabel.setAttribute("aria-live", "polite");
    this.#cancel = doc.createElement("button");
    this.#cancel.type = "button";
    this.#cancel.className = buttonVariants({ variant: "secondary" });
    this.#cancel.dataset.slot = "button";
    this.#cancel.dataset.variant = "secondary";
    this.#cancel.dataset.size = "default";
    this.#cancel.textContent = editorText("Отменить");
    this.#cancel.addEventListener("click", () => ctx.get(commandsCtx).call(abortAICmd.key));
    this.#preview = doc.createElement("div");
    this.#preview.className = "kakdela-ai-preview";
    this.#loading.append(this.#loadingLabel, this.#preview, this.#cancel);
    this.#diff = new DiffActionsView(ctx, view);
    this.#surface.append(this.#composer, this.#loading, this.#diff.dom);
    this.#layer.append(this.#trigger, this.#surface);
    doc.body.append(this.#layer);

    this.#space = doc.createElement("div");
    this.#space.className = "kakdela-ai-scroll-space";
    this.#space.setAttribute("aria-hidden", "true");
    this.#space.hidden = ctx.get(aiConfigCtx.key).showFloatingTrigger;
    view.dom.parentElement?.append(this.#space);
    this.#scrollport = view.dom.closest<HTMLElement>("[data-editor-scroll-container]") ?? doc.documentElement;
    this.#initialScrollPadding = this.#scrollport.style.scrollPaddingBottom;
    this.#resizeObserver = new ResizeObserver(this.#schedulePosition);
    this.#resizeObserver.observe(view.dom);
    this.#resizeObserver.observe(this.#surface);
    this.#placementObserver = new MutationObserver(this.#schedulePosition);
    if (ctx.get(aiConfigCtx.key).showFloatingTrigger) {
      // Recording controls can change without resizing the editor's scroll area.
      this.#placementObserver.observe(view.dom, { subtree: true, attributeFilter: ["data-phase"] });
      // Radix restores body pointer events on close, which changes hit testing
      // without necessarily moving or resizing the editor.
      this.#placementObserver.observe(doc.body, { attributeFilter: ["style"] });
    }
    this.#unsubscribeViewport = subscribeEditorViewport(this.#window, this.#schedulePosition);
    this.#window.addEventListener("scroll", this.#schedulePosition, true);
    doc.addEventListener("keydown", this.#keyDown, true);
    ctx.set(aiComposerAPI.key, { show: this.show, hide: this.hide, focus: this.focus });
    this.update(view);
  }

  #state = (): AIComposerState => aiComposerKey.getState(this.view.state) ?? { phase: "closed" };
  #setState = (state: AIComposerState) => {
    this.view.dispatch(this.view.state.tr.setMeta(aiComposerKey, state).setMeta("addToHistory", false));
  };

  show = () => {
    if (!this.view.editable || !this.view.dom.isConnected) return;
    const current = this.#state();
    if (current.phase === "generating" || current.phase === "review") return;
    // Capture the editor selection before focus moves into the prompt.
    if (current.phase !== "composing") {
      this.#setState({
        phase: "composing",
        range: resolveAIOperationRange(this.view.state),
        kind: defaultAIOperationKind(this.view.state),
      });
    }
    this.focus();
  };

  focus = () => {
    this.#composer.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true });
  };

  hide = () => {
    const current = this.#state();
    if (current.phase !== "composing") return;
    this.#setState({ phase: "closed" });
    this.view.focus();
  };

  #confirm = (instruction: string, label: string | undefined, kind: AIOperationKind) => {
    const current = this.#state();
    if (current.phase !== "composing") return;
    const { range } = current;
    // Reuse the existing privacy-minimized command/transport. Restore the
    // displayed, transaction-mapped target before its centralized resolver runs.
    const from = range.type === "selection" ? range.from : range.cursor;
    const to = range.type === "selection" ? range.to : range.cursor;
    this.view.dispatch(this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, from, to)));
    this.#setState({ ...current, kind });
    this.ctx.get(commandsCtx).call(runAICmd.key, { instruction, label, kind });
  };

  #changeKind = (kind: AIOperationKind) => {
    const current = this.#state();
    if (current.phase !== "composing" || current.range.type === "selection") return;
    this.#setState({ ...current, kind });
    this.focus();
  };

  #ownsSubmenu = (element: Element | null) => Boolean(element?.closest(`[data-ai-scope-id="${this.#scopeId}"]`));
  #isEditorTarget = (target: EventTarget | null) => target instanceof Node && this.view.dom.contains(target);
  #keyDown = (event: KeyboardEvent) => {
    if (!this.view.dom.isConnected) return;
    const target = event.target as HTMLElement;
    if (!this.view.dom.contains(target) && !this.#layer.contains(target) && !this.#ownsSubmenu(target)) return;
    const current = this.#state();
    if (event.key === "Escape" && current.phase !== "closed") {
      if (current.phase === "composing" && target.closest('[data-speech-phase]:not([data-speech-phase="idle"])'))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (current.phase === "composing") this.hide();
      else if (current.phase === "generating") this.ctx.get(commandsCtx).call(abortAICmd.key);
      else this.ctx.get(commandsCtx).call(clearDiffReviewCmd.key);
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && current.phase === "review") {
      event.preventDefault();
      this.ctx.get(commandsCtx).call(acceptAIResultCmd.key);
    }
  };

  #schedulePosition = () => {
    if (this.#frame !== null || this.#destroyed) return;
    this.#frame = this.#window.requestAnimationFrame(() => {
      this.#frame = null;
      this.#position();
    });
  };

  #avoidAudioControls(viewportTop: number) {
    const doc = this.view.dom.ownerDocument;
    if (this.#trigger.hidden || !doc.elementsFromPoint) return 0;
    if (doc.body.style.pointerEvents === "none") return this.#triggerLift;
    const { left, right, top, height } = this.#trigger.getBoundingClientRect();
    if (!height) return 0;
    const preferredTop = top + this.#triggerLift;
    const gap = 4;
    const seen = new Set<Element>();
    const controls: DOMRect[] = [];
    let candidate = preferredTop;
    // Sample just the narrow column behind the trigger. Read each nearby audio
    // block once and apply the final translation only after testing candidates.
    for (let attempt = 0; attempt < 8 && candidate >= viewportTop + gap; attempt++) {
      for (const x of [left + 1, right - 1]) {
        for (const y of [candidate - gap + 1, candidate + height / 2, candidate + height + gap - 1]) {
          for (const hit of doc.elementsFromPoint(x, y)) {
            const audio = hit.closest(".kakdela-audio");
            if (!audio || !this.view.dom.contains(audio) || seen.has(audio)) continue;
            seen.add(audio);
            for (const control of audio.querySelectorAll('button:not(:disabled), [data-slot="slider"], a[href]')) {
              const bounds = control.getBoundingClientRect();
              if (bounds.width && bounds.height && bounds.right + gap > left && bounds.left - gap < right) {
                controls.push(bounds);
              }
            }
          }
        }
      }
      let next = candidate;
      for (const bounds of controls) {
        if (bounds.bottom + gap > candidate && bounds.top - gap < candidate + height) {
          next = Math.min(next, bounds.top - gap - height);
        }
      }
      if (next === candidate) return preferredTop - candidate;
      candidate = next;
    }
    return 0;
  }

  #position = () => {
    if (!this.view.dom.isConnected) return;
    const viewport = getEditorViewportSnapshot(this.#window);
    const rect = this.view.dom.getBoundingClientRect();
    const style = this.#window.getComputedStyle(this.view.dom);
    const mobile = !this.ctx.get(aiConfigCtx.key).showFloatingTrigger;
    const left = Math.max(
      viewport.offsetLeft + 12,
      mobile ? viewport.offsetLeft + 12 : rect.left + (parseFloat(style.paddingLeft) || 0),
    );
    const right = Math.min(
      viewport.offsetLeft + viewport.width - 12,
      mobile ? viewport.offsetLeft + viewport.width - 12 : rect.right - (parseFloat(style.paddingRight) || 0),
    );
    const width = Math.max(0, right - left);
    this.#layer.style.left = `${left}px`;
    this.#layer.style.width = `${width}px`;
    this.#layer.style.top = `${viewport.offsetTop + viewport.height}px`;
    this.#layer.style.setProperty("--kakdela-ai-viewport-height", `${viewport.height}px`);
    const current = this.#state();
    const height =
      current.phase === "closed" || !this.view.editable ? 0 : this.#surface.getBoundingClientRect().height + 12;
    const lift = this.#avoidAudioControls(viewport.offsetTop);
    if (lift !== this.#triggerLift) {
      this.#triggerLift = lift;
      this.#trigger.style.translate = lift ? `0px ${-lift}px` : "";
    }
    setEditorBottomOverlay(this.view, {
      height,
      exclusive: current.phase === "generating" || current.phase === "review",
    });
    // Keep the largest clearance until teardown. Shrinking the scroll range
    // when a long prompt closes would clamp scrollTop and move the note.
    const activeInset = height > 0 ? height + (mobile ? 64 : 24) : 0;
    this.#scrollInset = Math.max(this.#scrollInset, activeInset);
    this.#space.style.height = `${this.#scrollInset}px`;
    // The trailing space preserves scroll range; scroll-padding describes an
    // actually visible overlay. Keeping the high-water mark here made native
    // insertText reveal a visible caret above an invisible, closed AI panel.
    // A compact journal can put the first editable line below the new
    // surface. Reveal it once, without fighting subsequent manual scrolling.
    if (this.#revealScope && height > 0 && current.phase !== "closed") {
      this.#revealScope = false;
      const bottom = this.view.coordsAtPos(
        current.range.type === "selection" ? current.range.from : current.range.cursor,
      ).bottom;
      const covered = bottom - this.#surface.getBoundingClientRect().top + 12;
      if (covered > 0 && bottom <= viewport.offsetTop + viewport.height) this.#scrollport.scrollTop += covered;
    }
    this.#scrollport.style.scrollPaddingBottom = activeInset > 0 ? `${activeInset}px` : this.#initialScrollPadding;
  };

  update(view: EditorView): void {
    this.#layer.hidden = !view.dom.isConnected;
    const state = this.#state();
    const composing = state.phase === "composing" && view.editable;
    const signature = composing ? `composing:${state.range.type}:${state.kind}` : state.phase;
    const transferFocus =
      signature !== this.#renderSignature && this.#surface.contains(view.dom.ownerDocument.activeElement);
    if (signature !== this.#renderSignature) {
      this.#revealScope = composing && this.#renderSignature === "closed";
      this.#renderSignature = signature;
      // Reconcile the same unkeyed panel when scope changes. Do not unmount or
      // key it by range: prompt, submenu and focus belong to the composing session.
      flushSync(() =>
        this.#root.render(
          composing ? (
            <ComposerPanel
              transcribe={this.ctx.get(aiConfigCtx.key).transcribe}
              openSpeechSettings={this.ctx.get(aiConfigCtx.key).openSpeechSettings}
              scope={state.range.type}
              scopeId={this.#scopeId}
              initialPrompt={
                this.ctx.get(aiSessionCtx.key).failed && this.ctx.get(aiSessionCtx.key).sourceDoc?.eq(view.state.doc)
                  ? this.ctx.get(aiSessionCtx.key).lastInstruction
                  : ""
              }
              kind={state.kind}
              onKindChange={this.#changeKind}
              onClose={this.hide}
              onConfirm={this.#confirm}
              isEditorTarget={this.#isEditorTarget}
            />
          ) : null,
        ),
      );
    }
    this.#surface.dataset.show = String(state.phase !== "closed" && view.editable);
    // Desktop needs trailing room only while the overlay is visible. Mobile
    // keeps its scroll range stable across keyboard/focus transitions.
    this.#space.hidden =
      this.ctx.get(aiConfigCtx.key).showFloatingTrigger && (state.phase === "closed" || !view.editable);
    if (state.phase === "closed" || !view.editable) {
      // Release native reveal constraints before focus returns to the editor,
      // rather than waiting for the deferred overlay positioning pass.
      this.#scrollport.style.scrollPaddingBottom = this.#initialScrollPadding;
    }
    this.#surface.dataset.phase = state.phase;
    if (this.#hostComposing !== composing) {
      this.#hostComposing = composing;
      this.#onComposerChange?.(
        composing ? this.#surface : null,
        composing && state.phase === "composing" ? { kind: state.kind, scope: state.range.type } : undefined,
      );
    }
    this.#surface.setAttribute("aria-busy", String(state.phase === "generating"));
    this.#trigger.hidden =
      !this.ctx.get(aiConfigCtx.key).showFloatingTrigger || !view.editable || state.phase !== "closed";
    const buffer = streamingPluginKey.getState(view.state)?.buffer ?? "";
    this.#preview.textContent = buffer.slice(-2000);
    this.#preview.scrollTop = this.#preview.scrollHeight;
    this.#loading.hidden = state.phase !== "generating";
    this.#loadingLabel.textContent = `${this.ctx.get(aiSessionCtx.key).label || editorText("Генерирую")}…`;
    this.#diff.update(view);
    if (transferFocus) {
      if (state.phase === "generating") this.#cancel.focus({ preventScroll: true });
      else if (state.phase === "review")
        this.#diff.dom
          .querySelector<HTMLButtonElement>(".milkdown-ai-diff-actions-btn-accept")
          ?.focus({ preventScroll: true });
      else if (state.phase === "closed") view.focus();
    }
    this.#schedulePosition();
  }

  destroy(): void {
    this.#destroyed = true;
    abortAIRequestForContext(this.view);
    if (this.#frame !== null) this.#window.cancelAnimationFrame(this.#frame);
    this.#unsubscribeViewport();
    this.#resizeObserver.disconnect();
    this.#placementObserver.disconnect();
    this.#window.removeEventListener("scroll", this.#schedulePosition, true);
    const doc = this.view.dom.ownerDocument;
    doc.removeEventListener("keydown", this.#keyDown, true);
    setEditorBottomOverlay(this.view, { height: 0, exclusive: false });
    this.#scrollport.style.scrollPaddingBottom = this.#initialScrollPadding;
    this.#diff.destroy();
    this.#root.unmount();
    this.#triggerRoot.unmount();
    this.#layer.remove();
    this.#space.remove();
    if (this.#hostComposing) this.#onComposerChange?.(null);
  }
}

export const aiComposer = $prose(
  (ctx) =>
    new Plugin<AIComposerState>({
      key: aiComposerKey,
      state: {
        init: () => ({ phase: "closed" }),
        apply: (transaction, current, oldState, state) => {
          const session = ctx.get(aiSessionCtx.key);
          if (transaction.docChanged && transaction.getMeta(diffPluginKey) && diffPluginKey.getState(state)?.active) {
            ctx.set(aiSessionCtx.key, { ...session, sourceDoc: state.doc });
          }
          return applyComposerState(
            transaction,
            current,
            oldState,
            state,
            session.diffOwnedByAI && session.abortController !== null && session.resultDoc === null,
          );
        },
      },
      filterTransaction(tr, state) {
        if (!tr.docChanged) return true;
        const review = diffPluginKey.getState(state);
        if (!review?.active) return true;
        const session = ctx.get(aiSessionCtx.key);
        const action = tr.getMeta(diffPluginKey)?.type;
        if (!session.diffOwnedByAI || !session.sourceDoc?.eq(state.doc) || !session.resultDoc?.eq(review.newDoc))
          return false;
        if (!["accept", "acceptRange", "acceptAll"].includes(action)) return false;
        // A single hunk may split an otherwise safe pair of changes.
        return safeTaskText(state.doc, tr.doc) && protectedContent(ctx, tr.doc) === protectedContent(ctx, state.doc);
      },
      props: { decorations: composerDecorations },
      view: (view) => new AIComposerProvider(ctx, view),
    }),
);
