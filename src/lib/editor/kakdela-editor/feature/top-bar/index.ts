import type { Ctx } from "@milkdown/kit/ctx";
import type { PluginView } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";

import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { $ctx, $prose } from "@milkdown/kit/utils";
import type { LucideIcon } from "lucide-react";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import type { GroupBuilder } from "../../utils";
import type { DefineFeature } from "../shared";
import type { HeadingOption, TopBarItem } from "./config";

import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../../feature";
import { TopBar } from "./component";

interface TopBarConfig {
  showHeading1?: boolean;
  showTaskList?: boolean;
  headingOptions: HeadingOption[];
  aiIcon: LucideIcon;
  boldIcon: LucideIcon;
  italicIcon: LucideIcon;
  strikethroughIcon: LucideIcon;
  markerIcon: LucideIcon;
  linkIcon: LucideIcon;
  chevronDownIcon: LucideIcon;
  onEmptyLinkInsertion: (position: number) => void;
  onCancelEmptyLinkInsertion: () => void;
  buildTopBar: (builder: GroupBuilder<TopBarItem>) => void;
}

export type TopBarFeatureConfig = Partial<TopBarConfig>;

const topBarPluginKey = new PluginKey("KAKDELA_TOP_BAR");

class TopBarView implements PluginView {
  #container: HTMLElement;
  #root: Root;
  #version = 0;
  #ctx: Ctx;
  #view: EditorView;
  #config?: TopBarFeatureConfig;

  constructor(ctx: Ctx, view: EditorView, config?: TopBarFeatureConfig) {
    const container = document.createElement("div");
    container.className = "milkdown-top-bar";
    this.#container = container;
    this.#ctx = ctx;
    this.#view = view;
    this.#config = config;
    this.#root = createRoot(container);

    // Insert the top bar before the editor content
    const editorRoot = view.dom.parentElement;
    if (editorRoot) {
      editorRoot.insertBefore(container, editorRoot.firstChild);
    }

    this.update(view);
  }

  update = (view: EditorView) => {
    this.#view = view;
    this.#container.style.display = view.editable ? "" : "none";
    this.#version += 1;
    flushSync(() => {
      this.#root.render(
        createElement(TopBar, {
          ctx: this.#ctx,
          config: this.#config,
          view: this.#view,
          version: this.#version,
        }),
      );
    });
  };

  destroy = () => {
    this.#root.unmount();
    this.#container.remove();
  };
}

interface TopBarPluginConfig {
  view: (view: EditorView) => PluginView;
}

const topBarSlice = $ctx(
  {
    view: () => ({
      update: () => {},
      destroy: () => {},
    }),
  } as TopBarPluginConfig,
  "topBarConfig",
);

const topBarPlugin = $prose((ctx) => {
  const config = ctx.get(topBarSlice.key);
  return new Plugin({
    key: topBarPluginKey,
    view: config.view,
  });
});

export const topBar: DefineFeature<TopBarFeatureConfig> = (editor, config) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.TopBar))
    .config((ctx) => {
      ctx.set(topBarSlice.key, {
        view: (view) => new TopBarView(ctx, view, config),
      });
    })
    .use(topBarSlice)
    .use(topBarPlugin);
};
