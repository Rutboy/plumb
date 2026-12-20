import { imageBlockConfig } from "../feature/image-block/config";
import { readonlyPresentation, readonlyPresentationKey } from "./readonly";
import {
  preserveReferenceDefinitions,
  referenceDefinitionDocument,
  clearSelectedDocumentDefinitions,
} from "./reference-definitions";
import {
  type DefaultValue,
  defaultValueCtx,
  Editor,
  EditorStatus,
  editorViewCtx,
  editorViewOptionsCtx,
  rootCtx,
} from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { history } from "@milkdown/kit/plugin/history";
import { indent, indentConfig } from "@milkdown/kit/plugin/indent";
import { listener, listenerCtx, type ListenerManager } from "@milkdown/kit/plugin/listener";
import { trailingConfig } from "@milkdown/kit/plugin/trailing";
import { Plugin, PluginKey } from "@milkdown/kit/prose/state";
import { upload, uploadConfig } from "@milkdown/kit/plugin/upload";
import { commonmark, linkSchema, remarkMarker, wrapInHeadingInputRule } from "@milkdown/kit/preset/commonmark";
import { headingInputRule } from "../commands/headings";
import { BlockDuplicateStep } from "../commands/block-duplicate-step";
import { automaticTrailingLineMeta } from "@/lib/editor/transaction-meta";
import { footnoteClipboard } from "./footnote-clipboard";
import { gfm } from "@milkdown/kit/preset/gfm";
import { canceledTaskMarkdown, configureEmptyTaskMarkdown } from "../feature/list-item/markdown";
import type { EditorTaskOptions } from "../feature/list-item/tasks";
import { $prose, getMarkdown } from "@milkdown/kit/utils";

import type { KakDelaFeatureConfig } from "../feature";
import type { DefineFeature } from "../feature/shared";
import { callout } from "../callout";
import { blockquoteKeymap } from "../commands/blockquote";
import { KakDelaFeature } from "../feature";
import { marker } from "../marker";
import { connectionMarkdown, configureConnectionMarkdown } from "../connections/schema";
import { connectionStrongInputRule } from "../connections/input-rules";
import {
  configureTableMarkdown,
  tableBreaksPlugin,
  tableTextKeymap,
  tableTextSelection,
} from "../feature/table/markdown";
import { kakDelaEditorCtx, kakDelaFeaturesCtx, getKakDelaFeatures } from "./slice";

export interface KakDelaEditorBuilderConfig {
  root?: Node | string | null;
  defaultValue?: DefaultValue;
  tasks?: EditorTaskOptions;
}

const trailingEditingLine = $prose((ctx) => {
  const { shouldAppend, getNode } = ctx.get(trailingConfig.key);
  const key = new PluginKey<boolean>("kakdelaTrailingEditingLine");
  return new Plugin({
    key,
    state: {
      init: (_, state) => shouldAppend(state.doc.lastChild, state),
      apply: (tr, pending, _, state) => (tr.docChanged ? shouldAppend(tr.doc.lastChild, state) : pending),
    },
    appendTransaction(transactions, _, state) {
      // Milkdown also appends its line on menu-only transactions. Keep those
      // transactions passive and preserve the original EOF around a copy.
      const hasDocumentChange = transactions.some((tr) => tr.docChanged);
      if (
        !key.getState(state) ||
        (!hasDocumentChange && transactions.every((tr) => tr.getMeta("addToHistory") === false))
      )
        return null;
      if (
        transactions.some((tr) => {
          const root = (tr.getMeta("appendedTransaction") as typeof tr | undefined) ?? tr;
          return root.steps.some((step) => step instanceof BlockDuplicateStep);
        })
      )
        return null;
      const node = getNode(state);
      if (!node || !state.doc.canReplaceWith(state.doc.childCount, state.doc.childCount, node.type)) return null;
      const appended = state.tr.insert(state.doc.content.size, node);
      return hasDocumentChange
        ? appended
        : appended.setMeta(automaticTrailingLineMeta, true).setMeta("addToHistory", false);
    },
  });
});

/**
 * Milkdown composition and lifecycle extracted from Crepe 7.22.1.
 * UI policy lives in KakDelaEditor; this builder stays useful for isolated
 * document/plugin tests without mounting any editor UI features.
 */
export class KakDelaEditorBuilder {
  readonly #editor: Editor;
  #editable = true;

  constructor({ root, defaultValue = "", tasks }: KakDelaEditorBuilderConfig = {}) {
    const rootElement = (typeof root === "string" ? document.querySelector(root) : root) ?? document.body;

    this.#editor = Editor.make()
      .config((ctx) => {
        ctx.inject(kakDelaEditorCtx, this);
        ctx.inject(kakDelaFeaturesCtx, []);
      })
      .config((ctx) => {
        // Keep Plumb's canonical list output for both parsed and typed markers.
        ctx.set(remarkMarker.options.key, { list: false });
        // The virtual cursor and the compact link toggle own how typing exits a link.
        ctx.update(linkSchema.key, (previous) => (schemaCtx) => ({ ...previous(schemaCtx), inclusive: true }));
        configureTableMarkdown(ctx);
        configureConnectionMarkdown(ctx);
        configureEmptyTaskMarkdown(ctx, tasks);
        ctx.set(rootCtx, rootElement);
        ctx.set(defaultValueCtx, defaultValue);
        ctx.set(editorViewOptionsCtx, {
          editable: () => this.#editable,
        });
        ctx.update(indentConfig.key, (value) => ({
          ...value,
          size: 4,
        }));
        ctx.update(uploadConfig.key, (previous) => ({
          ...previous,
          uploader: async (files, schema, ctx) => {
            const features = getKakDelaFeatures(ctx).get();
            const hasImageBlock = features.includes(KakDelaFeature.ImageBlock);
            const nodeType = hasImageBlock ? schema.nodes["image-block"] : schema.nodes.image;
            if (!nodeType) return [];

            const onUpload = hasImageBlock ? ctx.get(imageBlockConfig.key).onUpload : undefined;
            const images = Array.from(files).filter((file) => file.type.includes("image"));
            return Promise.all(
              images.map(async (file) => {
                const src = onUpload ? await onUpload(file) : URL.createObjectURL(file);
                return nodeType.createAndFill({ src })!;
              }),
            );
          },
        }));
        ctx.update(trailingConfig.key, (previous) => ({
          ...previous,
          shouldAppend: (lastNode, state) => {
            // Readonly loading must not prime a trailing paragraph that the
            // upstream plugin inserts when a permission-only transaction runs.
            if (this.readonly) return false;
            if (!previous.shouldAppend(lastNode, state)) return false;
            if (state.doc.childCount === 1) return false;
            return !["bullet_list", "ordered_list", "blockquote", "callout"].includes(lastNode?.type.name ?? "");
          },
        }));
      })
      .use(tableBreaksPlugin)
      .use(preserveReferenceDefinitions)
      .use(commonmark.filter((plugin) => plugin !== wrapInHeadingInputRule))
      .use(headingInputRule)
      .use(referenceDefinitionDocument)
      .use(clearSelectedDocumentDefinitions)
      .use(connectionStrongInputRule)
      .use(listener)
      .use(history)
      .use(indent)
      .use(trailingConfig)
      .use(trailingEditingLine)
      .use(footnoteClipboard)
      .use(clipboard)
      .use(upload)
      .use(tableTextSelection)
      .use(gfm)
      .use(readonlyPresentation(() => this.readonly))
      .use(canceledTaskMarkdown)
      .use(tableTextKeymap)
      .use(marker)
      .use(connectionMarkdown)
      .use(blockquoteKeymap)
      .use(callout);
  }

  addFeature: {
    <T extends KakDelaFeature>(
      feature: DefineFeature<KakDelaFeatureConfig[T]>,
      config?: KakDelaFeatureConfig[T],
    ): KakDelaEditorBuilder;
    <C>(feature: DefineFeature<C>, config?: C): KakDelaEditorBuilder;
  } = (feature: DefineFeature, config?: never) => {
    feature(this.#editor, config);
    return this;
  };

  create = () => this.#editor.create();

  destroy = () => this.#editor.destroy();

  get editor(): Editor {
    return this.#editor;
  }

  get readonly() {
    return !this.#editable;
  }

  setReadonly = (value: boolean) => {
    const changed = this.readonly !== value;
    this.#editable = !value;
    this.#editor.action((ctx) => {
      if (this.#editor.status !== EditorStatus.Created) return;
      const view = ctx.get(editorViewCtx);
      view.setProps({ editable: () => this.#editable });
      if (changed) view.dispatch(view.state.tr.setMeta(readonlyPresentationKey, value).setMeta("addToHistory", false));
    });
    return this;
  };

  getMarkdown = () => this.#editor.action(getMarkdown());

  on = (register: (api: ListenerManager) => void) => {
    if (this.#editor.status !== EditorStatus.Created) {
      this.#editor.config((ctx) => register(ctx.get(listenerCtx)));
    } else {
      this.#editor.action((ctx) => register(ctx.get(listenerCtx)));
    }
    return this;
  };
}
