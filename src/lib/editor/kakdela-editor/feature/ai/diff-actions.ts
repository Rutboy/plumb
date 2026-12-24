import { editorText } from "@/i18n";
/** Diff review actions adapted from Milkdown Crepe 7.22.1 (MIT). */
import type { Ctx } from "@milkdown/kit/ctx";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import type { Node } from "@milkdown/kit/prose/model";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { clearDiffReviewCmd, diffPluginKey } from "@milkdown/kit/plugin/diff";
import { Check, RotateCw, X, type LucideIcon } from "lucide-react";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { buttonVariants } from "@/components/ui/button";
import { acceptAIResultCmd, aiSessionCtx, runAICmd } from "./commands";
import {
  createPointerTapGesture,
  createPointerTapGestureState,
  installPointerTapClickGuard,
} from "../top-bar/pointer-tap";

const panelClass = "milkdown-ai-diff-actions";

export class DiffActionsView {
  readonly #panel: HTMLElement;
  readonly #retryButton: HTMLButtonElement;
  readonly #iconRoots: Root[] = [];
  #diffActive = false;
  #ownedByAI = false;
  #startDoc: Node | null = null;
  readonly #tapGestureState = createPointerTapGestureState();
  readonly #releaseClickGuard: () => void;

  constructor(
    readonly ctx: Ctx,
    view: EditorView,
  ) {
    this.#releaseClickGuard = installPointerTapClickGuard(view.dom.ownerDocument, this.#tapGestureState);
    const panel = document.createElement("div");
    panel.className = panelClass;
    panel.dataset.show = "false";
    panel.setAttribute("aria-label", editorText("Проверка изменений ИИ"));
    this.#retryButton = this.#button("retry", RotateCw, editorText("Повторить"), this.#retry);
    panel.append(
      this.#retryButton,
      this.#button("reject", X, editorText("Отклонить"), this.#reject),
      this.#button("accept", Check, editorText("Принять"), this.#accept),
    );
    this.#panel = panel;
    this.update(view);
  }

  get dom(): HTMLElement {
    return this.#panel;
  }

  #button(variant: string, Icon: LucideIcon, label: string, run: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    const buttonVariant = variant === "accept" ? "default" : "ghost";
    button.className = buttonVariants({
      variant: buttonVariant,
      className: `${panelClass}-btn ${panelClass}-btn-${variant}`,
    });
    button.dataset.slot = "button";
    button.dataset.variant = buttonVariant;
    button.dataset.size = "default";
    const icon = document.createElement("span");
    icon.className = `${panelClass}-icon`;
    icon.setAttribute("aria-hidden", "true");
    const iconRoot = createRoot(icon);
    iconRoot.render(createElement(Icon, { className: "size-4", "aria-hidden": true }));
    this.#iconRoots.push(iconRoot);
    const text = document.createElement("span");
    text.textContent = label;
    button.append(icon, text);
    const gesture = createPointerTapGesture(run, {}, this.#tapGestureState);
    button.addEventListener("pointerdown", gesture.onPointerDown);
    button.addEventListener("pointermove", gesture.onPointerMove);
    button.addEventListener("pointerup", gesture.onPointerUp);
    button.addEventListener("pointercancel", gesture.onPointerCancel);
    button.addEventListener("click", gesture.onClick);
    return button;
  }

  #retry = () => {
    const session = this.ctx.get(aiSessionCtx.key);
    if (!this.#ownedByAI || !session.lastInstruction || !this.#startDoc) return;
    const editorView = this.ctx.get(editorViewCtx);
    if (!editorView.state.doc.eq(this.#startDoc)) return;
    const commands = this.ctx.get(commandsCtx);
    commands.call(clearDiffReviewCmd.key);
    const { doc } = editorView.state;
    const from = Math.min(Math.max(session.lastFrom, 0), doc.content.size);
    const to = Math.min(Math.max(session.lastTo, from), doc.content.size);
    editorView.dispatch(editorView.state.tr.setSelection(TextSelection.create(doc, from, to)));
    commands.call(runAICmd.key, {
      instruction: session.lastInstruction,
      label: session.lastLabel,
      kind: session.lastKind,
    });
  };

  #reject = () => {
    this.ctx.get(commandsCtx).call(clearDiffReviewCmd.key);
  };
  #accept = () => {
    this.ctx.get(commandsCtx).call(acceptAIResultCmd.key);
  };

  update(view: EditorView): void {
    const active = Boolean(diffPluginKey.getState(view.state)?.active);
    if (active !== this.#diffActive) {
      this.#diffActive = active;
      if (active) {
        this.#ownedByAI = this.ctx.get(aiSessionCtx.key).diffOwnedByAI;
        this.#startDoc = view.state.doc;
      } else {
        this.#ownedByAI = false;
        this.#startDoc = null;
        const session = this.ctx.get(aiSessionCtx.key);
        if (session.diffOwnedByAI || session.resultDoc) {
          this.ctx.set(aiSessionCtx.key, { ...session, diffOwnedByAI: false, resultDoc: null });
        }
      }
    }
    const show = active && this.#ownedByAI;
    this.#panel.dataset.show = String(show);
    if (show) {
      const session = this.ctx.get(aiSessionCtx.key);
      this.#retryButton.disabled = !session.lastInstruction || !this.#startDoc?.eq(view.state.doc);
    }
  }

  destroy(): void {
    this.#releaseClickGuard();
    this.#iconRoots.forEach((root) => root.unmount());
    this.#panel.remove();
  }
}
