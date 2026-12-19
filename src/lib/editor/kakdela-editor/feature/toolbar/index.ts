import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorState, PluginView, Selection } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

import { TooltipProvider, tooltipFactory } from "@milkdown/kit/plugin/tooltip";
import { TextSelection } from "@milkdown/kit/prose/state";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import type { GroupBuilder } from "../../utils";
import type { DefineFeature } from "../shared";
import type { ToolbarItem } from "./config";

import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../../feature";
import { Toolbar } from "./component";
import { subscribeEditorBottomOverlay } from "../../utils/bottom-overlay";
import { registerSelectionToolbar } from "../../utils/selection-toolbar";

export { keymapRef } from "../../utils/keyboard-shortcut";
export type { KeymapRef } from "../../utils/keyboard-shortcut";
export type { ToolbarItem } from "./config";

interface ToolbarConfig {
  boldIcon: string;
  codeIcon: string;
  italicIcon: string;
  linkIcon: string;
  markerIcon: string;
  strikethroughIcon: string;
  aiIcon: string;
  /// Accessible names for the built-in items, for localization. Each defaults to
  /// its English label.
  boldLabel: string;
  codeLabel: string;
  italicLabel: string;
  linkLabel: string;
  markerLabel: string;
  strikethroughLabel: string;
  aiLabel: string;
  buildToolbar: (builder: GroupBuilder<ToolbarItem>) => void;
}

export type ToolbarFeatureConfig = Partial<ToolbarConfig>;

const toolbarTooltip = tooltipFactory("KAKDELA_TOOLBAR");

class ToolbarView implements PluginView {
  #tooltipProvider: TooltipProvider;
  #content: HTMLElement;
  #root: Root;
  #selection: Selection;
  #show = false;
  #ctx: Ctx;
  #config?: ToolbarFeatureConfig;
  #cleanupBottomOverlay: () => void;
  #cleanupGeometry: () => void;

  constructor(ctx: Ctx, view: EditorView, config?: ToolbarFeatureConfig) {
    const ownerDocument = view.dom.ownerDocument;
    const content = ownerDocument.createElement("div");
    content.className = "milkdown-toolbar";
    this.#selection = view.state.selection;
    this.#ctx = ctx;
    this.#config = config;
    this.#root = createRoot(content);
    this.#content = content;
    this.#cleanupGeometry = registerSelectionToolbar(view, content);
    this.#cleanupBottomOverlay = subscribeEditorBottomOverlay(view, ({ exclusive }) => {
      content.dataset.bottomOverlayExclusive = String(exclusive);
    });

    this.#tooltipProvider = new TooltipProvider({
      content: this.#content,
      debounce: 20,
      // The 4px-padded block handle extends above a short first text line.
      // Keep both controls clear when they anchor to the same selection start.
      offset: 12,
      shouldShow(view: EditorView) {
        const { doc, selection } = view.state;
        const { empty, from, to } = selection;

        const isEmptyTextBlock = !doc.textBetween(from, to).length && selection instanceof TextSelection;

        const isNotTextBlock = !(selection instanceof TextSelection);

        const activeElement = (view.dom.getRootNode() as ShadowRoot | Document).activeElement;
        const isTooltipChildren = content.contains(activeElement);

        const notHasFocus = !view.hasFocus() && !isTooltipChildren;

        const isReadonly = !view.editable;

        if (notHasFocus || isNotTextBlock || empty || isEmptyTextBlock || isReadonly) return false;

        return true;
      },
    });
    this.#tooltipProvider.onShow = () => {
      this.#show = true;
      this.#render();
    };
    this.#tooltipProvider.onHide = () => {
      this.#show = false;
      this.#render();
    };
    this.update(view);
  }

  #render = () => {
    flushSync(() => {
      this.#root.render(
        createElement(Toolbar, {
          ctx: this.#ctx,
          hide: this.hide,
          config: this.#config,
          selection: this.#selection,
          show: this.#show,
        }),
      );
    });
  };

  update = (view: EditorView, prevState?: EditorState) => {
    this.#tooltipProvider.update(view, prevState);
    this.#selection = view.state.selection;
    this.#render();
  };

  destroy = () => {
    this.#cleanupGeometry();
    this.#cleanupBottomOverlay();
    this.#tooltipProvider.destroy();
    this.#root.unmount();
    this.#content.remove();
  };

  hide = () => {
    this.#tooltipProvider.hide();
  };
}

export const toolbar: DefineFeature<ToolbarFeatureConfig> = (editor, config) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.Toolbar))
    .config((ctx) => {
      ctx.set(toolbarTooltip.key, {
        view: (view) => new ToolbarView(ctx, view, config),
      });
    })
    .use(toolbarTooltip);
};
