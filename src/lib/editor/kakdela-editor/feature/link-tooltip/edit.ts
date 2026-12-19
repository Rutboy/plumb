// Adapted from @milkdown/components 7.22.1 (MIT); see ../../LICENSE.crepe.
import type { Ctx } from "@milkdown/kit/ctx";
import type { Mark } from "@milkdown/kit/prose/model";
import type { PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

import { editorViewCtx } from "@milkdown/kit/core";
import { TooltipProvider } from "@milkdown/kit/plugin/tooltip";
import { linkSchema, sanitizeLinkHref } from "@milkdown/kit/preset/commonmark";
import { posToDOMRect } from "@milkdown/kit/prose";
import { TextSelection } from "@milkdown/kit/prose/state";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import { EditLink } from "./edit-component";
import {
  linkEditTooltip,
  linkTooltipAPI,
  linkTooltipConfig,
  linkTooltipState,
} from "./state";

type LinkData = {
  from: number;
  to: number;
  mark: Mark | null;
};

const defaultData = (): LinkData => ({ from: -1, to: -1, mark: null });

export class LinkEditTooltip implements PluginView {
  #content: HTMLElement;
  #provider: TooltipProvider;
  #data = defaultData();
  #root: Root;
  #src = "";
  #renderVersion = 0;
  #ownerDocument: Document;

  constructor(
    readonly ctx: Ctx,
    view: EditorView,
  ) {
    this.#ownerDocument = view.dom.ownerDocument;
    this.#content = this.#ownerDocument.createElement("div");
    this.#content.className = "milkdown-link-edit";
    this.#root = createRoot(this.#content);
    this.#render();

    this.#provider = new TooltipProvider({
      content: this.#content,
      debounce: 0,
      shouldShow: () => false,
    });
    this.#provider.update(view);
  }

  #render = () => {
    flushSync(() => {
      this.#root.render(createElement(EditLink, {
        key: this.#renderVersion,
        config: this.ctx.get(linkTooltipConfig.key),
        src: this.#src,
        onConfirm: this.#confirmEdit,
        onCancel: this.#reset,
      }));
    });
  };

  #reset = () => {
    this.#stopOutsideClickListener();
    this.#provider.hide();
    this.ctx.update(linkTooltipState.key, (state) => ({
      ...state,
      mode: "preview" as const,
    }));
    this.#data = defaultData();
  };

  #onOutsidePointerDown = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Node) || this.#content.contains(target)) return;
    this.#reset();
  };

  #startOutsideClickListener = () => {
    this.#ownerDocument.addEventListener(
      "pointerdown",
      this.#onOutsidePointerDown,
      true,
    );
  };

  #stopOutsideClickListener = () => {
    this.#ownerDocument.removeEventListener(
      "pointerdown",
      this.#onOutsidePointerDown,
      true,
    );
  };

  #confirmEdit = (href: string) => {
    const view = this.ctx.get(editorViewCtx);
    const { from, to, mark } = this.#data;
    const type = linkSchema.type(this.ctx);
    const link = sanitizeLinkHref(href);
    if (mark && mark.attrs.href === link) {
      this.#reset();
      return;
    }

    const transaction = view.state.tr;
    if (mark) transaction.removeMark(from, to, mark);
    if (from === to) {
      if (!link) {
        this.#reset();
        return;
      }
      transaction.insertText(link, from);
      transaction.addMark(from, from + link.length, type.create({ href: link }));
    } else {
      transaction.addMark(from, to, type.create({ href: link }));
    }
    view.dispatch(transaction);
    this.#reset();
  };

  #enterEditMode = (value: string, from: number, to: number) => {
    this.#src = value;
    this.#renderVersion += 1;
    this.#render();
    this.ctx.update(linkTooltipState.key, (state) => ({
      ...state,
      mode: "edit" as const,
    }));
    const view = this.ctx.get(editorViewCtx);
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
    );
    this.#provider.show(
      { getBoundingClientRect: () => posToDOMRect(view, from, to) },
      view,
    );
    this.#startOutsideClickListener();
    const input = this.#content.querySelector<HTMLInputElement>("input");
    input?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      this.#content.querySelector<HTMLInputElement>("input")?.focus({
        preventScroll: true,
      });
    });
  };

  update = (view: EditorView) => {
    const { selection } = view.state;
    if (!(selection instanceof TextSelection)) return;
    const { from, to } = selection;
    if (from === this.#data.from && to === this.#data.to) return;
    this.#reset();
  };

  destroy = () => {
    this.#stopOutsideClickListener();
    this.#provider.destroy();
    this.#root.unmount();
    this.#content.remove();
  };

  addLink = (from: number, to: number) => {
    this.#data = { from, to, mark: null };
    this.#enterEditMode("", from, to);
  };

  editLink = (mark: Mark, from: number, to: number) => {
    this.#data = { from, to, mark };
    this.#enterEditMode(mark.attrs.href, from, to);
  };

  removeLink = (from: number, to: number) => {
    const view = this.ctx.get(editorViewCtx);
    view.dispatch(
      view.state.tr.removeMark(from, to, linkSchema.type(this.ctx)),
    );
    this.#reset();
  };
}

export function configureLinkTooltip(ctx: Ctx) {
  let view: LinkEditTooltip | null = null;
  ctx.update(linkTooltipAPI.key, (api) => ({
    ...api,
    addLink: (from, to) => view?.addLink(from, to),
    editLink: (mark, from, to) => view?.editLink(mark, from, to),
    removeLink: (from, to) => view?.removeLink(from, to),
  }));
  ctx.set(linkEditTooltip.key, {
    view: (editorView) => {
      view = new LinkEditTooltip(ctx, editorView);
      return view;
    },
  });
}
