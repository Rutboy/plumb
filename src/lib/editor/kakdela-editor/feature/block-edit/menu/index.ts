import { autoUpdate } from "@floating-ui/dom";
import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { SlashProvider, slashFactory, type SlashProviderOptions } from "@milkdown/kit/plugin/slash";
import { type PluginView, type Selection } from "@milkdown/kit/prose/state";
import { $ctx } from "@milkdown/kit/utils";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { getEditorViewportSnapshot, subscribeEditorViewport } from "@/components/editor-visual-viewport";
import type { BlockEditFeatureConfig } from "../index";
import { Menu } from "./component";
import {
  getBlockMenuInsertionTarget,
  getSelectionBlockMenuInsertionTarget,
  getSlashMenuFilter,
  insertBlockMenuParagraph,
  type BlockMenuInsertionTarget,
} from "./prepare";
import { blockInsertionPreviewKey } from "./insertion-preview";
import type { SlashMenuItem } from "./utils";

export const menu = slashFactory("KAKDELA_MENU");

interface MenuAPI {
  show: (pos: number, onOpenChange?: (open: boolean) => void) => void;
  showAtSelection: (anchor: HTMLElement, onOpenChange?: (open: boolean) => void) => void;
  hide: () => void;
}

export const menuAPI = $ctx({ show: () => {}, showAtSelection: () => {}, hide: () => {} } as MenuAPI, "menuAPICtx");

export function configureMenu(ctx: Ctx, config?: BlockEditFeatureConfig) {
  ctx.set(menu.key, { view: (view) => new MenuView(ctx, view, config) });
}

/** SlashProvider detects the shortcut and positions an invisible dropdown anchor only. */
class MenuView implements PluginView {
  readonly #anchor: HTMLElement;
  readonly #slashAnchor: HTMLElement;
  readonly #boundary: HTMLElement;
  readonly #root: Root;
  readonly #ctx: Ctx;
  readonly #config?: BlockEditFeatureConfig;
  readonly #slashProvider: SlashProvider;
  readonly #view: EditorView;
  readonly #unsubscribeViewport: () => void;
  #menuContent: HTMLDivElement | null = null;
  #buttonTarget: BlockMenuInsertionTarget | null = null;
  #onOpenChange: ((open: boolean) => void) | null = null;
  #filter = "";
  #show = false;
  #renderKey = 0;
  #destroyed = false;
  #dismissed: { doc: ProseMirrorNode; from: number } | null = null;
  #buttonDoc: ProseMirrorNode | null = null;
  #selection: Selection | null = null;
  #cleanupPosition: (() => void) | null = null;

  constructor(ctx: Ctx, view: EditorView, config?: BlockEditFeatureConfig) {
    this.#ctx = ctx;
    this.#config = config;
    this.#view = view;
    const ownerDocument = view.dom.ownerDocument;
    this.#anchor = ownerDocument.createElement("div");
    this.#anchor.className = "kakdela-block-menu-anchor";
    this.#anchor.style.position = "static";
    this.#slashAnchor = ownerDocument.createElement("div");
    this.#slashAnchor.className = "kakdela-block-menu-anchor";
    this.#slashAnchor.append(this.#anchor);
    this.#boundary = ownerDocument.createElement("div");
    this.#boundary.className = "kakdela-block-menu-viewport";
    this.#boundary.setAttribute("aria-hidden", "true");
    ownerDocument.body.append(this.#boundary);
    this.#root = createRoot(this.#anchor);
    const options = (config?.slashMenu ?? {}) as Partial<SlashProviderOptions>;
    const menuRoot = options.root ?? ownerDocument.body;
    menuRoot.append(this.#slashAnchor);
    this.#slashProvider = new SlashProvider({
      content: this.#slashAnchor,
      root: options.root ?? ownerDocument.body,
      debounce: 20,
      shouldShow: this.#shouldShow,
      offset: options.offset ?? 0,
      middleware: options.middleware,
      floatingUIOptions: { ...options.floatingUIOptions, strategy: "fixed" },
    });
    this.#slashProvider.onShow = () => {
      if (!this.#buttonTarget) {
        this.#anchor.style.position = "static";
        this.#anchor.style.removeProperty("--kakdela-block-menu-anchor-height");
        this.#setOpen(true);
      }
    };
    this.#slashProvider.onHide = () => {
      if (!this.#buttonTarget) this.#setOpen(false);
    };
    this.#unsubscribeViewport = subscribeEditorViewport(ownerDocument.defaultView ?? window, () => {
      this.#render();
    });
    this.#render();
    this.update(view);
    ctx.set(menuAPI.key, { show: this.show, showAtSelection: this.showAtSelection, hide: this.hide });
  }

  #shouldShow = (view: EditorView) => {
    if (this.#destroyed || !view.editable || view.composing) return false;
    const { selection, doc } = view.state;
    if (this.#dismissed?.doc === doc && this.#dismissed.from === selection.from) return false;
    if (this.#buttonTarget) return false;
    if (!view.hasFocus() && !this.#menuContent?.contains(view.dom.ownerDocument.activeElement)) return false;
    const filter = getSlashMenuFilter(view.state);
    if (filter === null) return false;
    if (this.#filter !== filter) {
      this.#filter = filter;
      if (this.#show) this.#render();
    }
    return true;
  };

  #setOpen = (open: boolean) => {
    if (this.#destroyed) return;
    if (open === this.#show) return;
    if (open && !this.#show) this.#renderKey += 1;
    this.#show = open;
    this.#render();
    this.#onOpenChange?.(open);
  };

  update = (view: EditorView) => {
    if (this.#buttonTarget) {
      // Focus and selection changes cannot retarget or dismiss a button menu.
      // Only a document change invalidates its immutable insertion position.
      if (view.state.doc !== this.#buttonDoc || !view.editable) this.hide();
      return;
    }
    this.#slashProvider.update(view);
  };

  show = (pos: number, onOpenChange?: (open: boolean) => void) => {
    this.hide();
    const target = getBlockMenuInsertionTarget(this.#ctx, this.#view, pos);
    if (!target) {
      onOpenChange?.(false);
      return;
    }
    this.#dismissed = null;
    this.#buttonTarget = target;
    this.#buttonDoc = this.#view.state.doc;
    this.#onOpenChange = onOpenChange ?? null;
    this.#filter = "";
    // Lock the handle before focusin, plugin updates or dropdown focus management.
    this.#setOpen(true);
    this.#view.dispatch(this.#view.state.tr.setMeta(blockInsertionPreviewKey, target).setMeta("addToHistory", false));
    const preview = this.#view.dom.querySelector<HTMLElement>(".kakdela-block-insertion-preview");
    if (!preview) {
      this.hide();
      return;
    }
    // SlashProvider owns a separate outer anchor. Even its pending debounced
    // selection measurement cannot move the fixed button anchor inside it.
    this.#anchor.style.position = "fixed";
    this.#cleanupPosition = autoUpdate(preview, this.#anchor, () => {
      const rect = preview.getBoundingClientRect();
      Object.assign(this.#anchor.style, { left: rect.left + "px", top: rect.top + "px" });
      // Give Radix the full line so flipping above it cannot cover the preview.
      this.#anchor.style.setProperty("--kakdela-block-menu-anchor-height", rect.height + "px");
    });
    this.#view.focus();
  };

  showAtSelection = (anchor: HTMLElement, onOpenChange?: (open: boolean) => void) => {
    this.hide();
    if (!this.#view.editable || this.#view.composing) {
      onOpenChange?.(false);
      return;
    }
    this.#dismissed = null;
    this.#selection = this.#view.state.selection;
    this.#buttonTarget = getSelectionBlockMenuInsertionTarget(this.#view.state);
    this.#buttonDoc = this.#view.state.doc;
    this.#onOpenChange = onOpenChange ?? null;
    this.#filter = "";
    // Unlike the block handle, TopBar has its own visible anchor. No preview
    // widget, focus call or transaction is needed just to open the menu.
    this.#anchor.style.position = "fixed";
    this.#cleanupPosition = autoUpdate(anchor, this.#anchor, () => {
      const rect = anchor.getBoundingClientRect();
      Object.assign(this.#anchor.style, { left: rect.left + "px", top: rect.top + "px" });
      this.#anchor.style.setProperty("--kakdela-block-menu-anchor-height", rect.height + "px");
    });
    this.#setOpen(true);
  };

  hide = () => {
    this.#dismissed = { doc: this.#view.state.doc, from: this.#view.state.selection.from };
    const hadTarget = this.#buttonTarget !== null;
    this.#buttonTarget = null;
    this.#buttonDoc = null;
    this.#selection = null;
    this.#cleanupPosition?.();
    this.#cleanupPosition = null;
    this.#slashProvider.hide();
    // SlashProvider may already be hidden when TopBar opens independently.
    this.#setOpen(false);
    this.#onOpenChange = null;
    if (hadTarget && blockInsertionPreviewKey.getState(this.#view.state)?.find().length) {
      this.#view.dispatch(this.#view.state.tr.setMeta(blockInsertionPreviewKey, null).setMeta("addToHistory", false));
    }
  };

  #onContentChange = (content: HTMLDivElement | null) => {
    this.#menuContent = content;
  };

  #prepareInsertion = (kind?: SlashMenuItem["kind"]) => {
    const target = this.#buttonTarget;
    if (target && this.#view.state.doc === this.#buttonDoc) {
      const selection = this.#selection;
      this.hide();
      if (kind === "inline") {
        if (selection) this.#view.dispatch(this.#view.state.tr.setSelection(selection).setMeta("addToHistory", false));
        return undefined;
      }
      insertBlockMenuParagraph(this.#ctx, this.#view, target);
      return target.position;
    }
    return null;
  };

  #render = () => {
    const viewport = getEditorViewportSnapshot(this.#view.dom.ownerDocument.defaultView ?? window);
    Object.assign(this.#boundary.style, {
      left: viewport.offsetLeft + "px",
      top: viewport.offsetTop + "px",
      width: viewport.width + "px",
      height: viewport.height + "px",
    });
    this.#root.render(
      createElement(Menu, {
        key: this.#renderKey,
        ctx: this.#ctx,
        config: this.#config,
        show: this.#show,
        filter: this.#filter,
        hide: this.hide,
        boundary: this.#boundary,
        viewport,
        onContentChange: this.#onContentChange,
        invocation: this.#buttonTarget === null ? "slash" : "button",
        prepareInsertion: this.#buttonTarget ? this.#prepareInsertion : undefined,
      }),
    );
  };

  destroy = () => {
    this.#destroyed = true;
    this.#cleanupPosition?.();
    this.#unsubscribeViewport();
    this.#slashProvider.destroy();
    this.#root.unmount();
    this.#slashAnchor.remove();
    this.#boundary.remove();
  };
}
