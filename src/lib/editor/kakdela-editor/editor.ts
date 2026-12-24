"use client";

import { editorText } from "@/i18n";
import { shift } from "@floating-ui/dom";
import { aiComposerKey } from "./feature/ai/composer-state";
import { abortAIRequestForContext, retireAI } from "./feature/ai/commands";
import { EditorStatus, editorViewCtx } from "@milkdown/kit/core";
import { captureEditorPresentation } from "./presentation";
import { createMarkdownCommands } from "./commands/markdown";
import { editorKeymap, createEditorKeymap } from "./commands/shortcuts";
import { blogHeadingGuard } from "./commands/blog-headings";
import { moveCurrentBlockCommand } from "./commands/move-block";
import { toggleCurrentTaskCommand } from "./feature/list-item/toggle-task";
import {
  createTaskIdentityPlugin,
  refreshTaskBindings,
  focusEditorTask,
  focusTaskMenuAfterMove,
  type EditorTaskOptions,
} from "./feature/list-item/tasks";
import type { DefaultValue, Editor } from "@milkdown/kit/core";
import { editorViewOptionsCtx, remarkStringifyOptionsCtx } from "@milkdown/kit/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/kit/ctx";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import type { Node as ProseMirrorNode, Slice } from "@milkdown/kit/prose/model";
import { Decoration, type EditorView } from "@milkdown/kit/prose/view";
import { CellSelection } from "@milkdown/kit/prose/tables";
import { pasteFootnotes } from "./core/footnote-clipboard";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Spinner } from "@/components/ui/spinner";

import { insertBlockAtEmptyParagraphCommand, transformCurrentBlockCommand } from "./commands/block";
import { KakDelaEditorBuilder } from "./core";
import { KakDelaFeature } from "./feature";
import type { AudioFeatureConfig } from "./feature/audio/types";
import { insertNoteFiles, type NoteFileConfig } from "./feature/note-file";
import { mediaHostCtx, mediaTransportCtx, mediaTransferPlugin, type EditorMediaHost } from "./media-transfer";
import { loadFeature } from "./feature/loader";
import { slashPlaceholderPlugin } from "./feature/block-edit/slash-placeholder";
import {
  clipboardImagePastePlugin,
  dropImageFiles,
  imageFiles,
  pasteClipboardImages,
} from "./feature/image-block/clipboard-paste";
import {
  beginEmptyLinkInsertion,
  cancelEmptyLinkInsertion,
  createEmptyLinkInsertionController,
  createEmptyLinkInsertionSelectionPlugin,
} from "./feature/link-tooltip/selection";
import { createLinkKeymap } from "./feature/link-tooltip/shortcut";
import {
  pasteCellSelection,
  cellSelectionPasteTransaction,
  tableCellSelectionPlugin,
  tableControlPointerCompatibilityPlugin,
} from "./feature/table/interactions";
import {
  bindWikiTarget,
  createConnectionsPlugin,
  refreshConnectionBindings,
  focusEditorReference,
} from "./connections/plugin";
import type { EditorConnectionsOptions } from "./connections/types";

export type KakDelaEditorExperience = "desktop" | "mobile";
export type KakDelaEditorPreset = "notes" | "blog";

export interface KakDelaEditorImageOptions {
  enabled: boolean;
  canCreate?(): boolean;
  onEntitlementRequired?(): void;
  onUploadStart?(): void;
  upload(file: File, signal?: AbortSignal): Promise<string | null>;
  captureUpload?(): ((file: File, signal?: AbortSignal) => Promise<string | null>) | undefined;
  proxyDomURL?(url: string): Promise<string> | string;
}

export interface KakDelaEditorConfig {
  mediaBackground?: EditorMediaHost;
  root?: Node | string | null;
  initialValue?: DefaultValue;
  placeholder?: string;
  experience?: KakDelaEditorExperience;
  ai?: import("./feature/ai").AIFeatureConfig;
  preset?: KakDelaEditorPreset;
  images?: KakDelaEditorImageOptions;
  extensions?: MilkdownPlugin[];
  configure?: (ctx: Ctx) => void;
  transformPastedHTML?: (html: string) => string;
  handlePaste?: (view: EditorView, event: ClipboardEvent, slice: Slice) => boolean;
  audio?: AudioFeatureConfig;
  noteFiles?: NoteFileConfig;
  tasks?: EditorTaskOptions;
  connections?: EditorConnectionsOptions;
  /** A guest reader mounts content views without authoring popups or toolbars. */
  viewOnly?: boolean;
}

/**
 * Product-owned Markdown editor UI, adapted from Crepe 7.22.1. Application
 * code configures product boundaries here and never reaches into feature UI.
 */
export class KakDelaEditor {
  readonly #builder: KakDelaEditorBuilder;
  readonly #markdownCommands = createMarkdownCommands();
  readonly #connections?: EditorConnectionsOptions;

  constructor({
    root,
    initialValue = "",
    placeholder = editorText("Как дела сегодня?"),
    experience = "desktop",
    preset = "notes",
    images,
    extensions = [],
    configure,
    transformPastedHTML,
    handlePaste,
    mediaBackground,
    ai,
    audio,
    noteFiles,
    tasks,
    connections,
    viewOnly = false,
  }: KakDelaEditorConfig = {}) {
    const builder = new KakDelaEditorBuilder({ root, defaultValue: initialValue, tasks });
    this.#connections = connections;
    this.#builder = builder;
    const editor = builder.editor;

    const enabledFeatures = [
      KakDelaFeature.Cursor,
      KakDelaFeature.ListItem,
      ...(!viewOnly ? [KakDelaFeature.LinkTooltip] : []),
      ...(!viewOnly && preset === "notes" && ai ? [KakDelaFeature.AI] : []),
      ...(preset === "notes" && audio ? [KakDelaFeature.Audio] : []),
      ...(preset === "notes" && noteFiles && !viewOnly ? [KakDelaFeature.NoteFile] : []),
      ...(images?.enabled ? [KakDelaFeature.ImageBlock] : []),
      ...(!viewOnly ? [KakDelaFeature.BlockEdit] : []),
      ...(!viewOnly && experience === "desktop" ? [KakDelaFeature.Toolbar] : []),
      ...(!viewOnly ? [KakDelaFeature.Placeholder] : []),
      KakDelaFeature.Table,
      ...(!viewOnly && experience === "mobile" ? [KakDelaFeature.TopBar] : []),
    ];

    const emptyLinkInsertion = createEmptyLinkInsertionController();
    for (const feature of enabledFeatures) {
      switch (feature) {
        case KakDelaFeature.ListItem:
          loadFeature(feature, editor, { tasks });
          break;
        case KakDelaFeature.AI:
          if (ai) loadFeature(feature, editor, { ...ai, showFloatingTrigger: experience === "desktop" });
          break;
        case KakDelaFeature.Audio:
          loadFeature(feature, editor, audio);
          break;
        case KakDelaFeature.NoteFile:
          loadFeature(feature, editor, noteFiles);
          break;
        case KakDelaFeature.LinkTooltip:
          loadFeature(feature, editor, { inputPlaceholder: editorText("Вставьте ссылку") });
          break;
        case KakDelaFeature.ImageBlock:
          loadFeature(feature, editor, {
            mobile: experience === "mobile",
            inlineUploadButton: editorText("Загрузить файл"),
            inlineUploadPlaceholderText: editorText("или вставьте ссылку"),
            blockUploadButton: editorText("Загрузить файл"),
            blockConfirmButton: editorText("Подтвердить"),
            blockUploadPlaceholderText: editorText("или вставьте ссылку"),
            blockCaptionPlaceholderText: editorText("Подпись к изображению"),
            proxyDomURL: images?.proxyDomURL,
            onUpload: async (file) => {
              images?.onUploadStart?.();
              try {
                return (await images?.upload(file)) ?? "";
              } catch {
                return "";
              }
            },
            captureUpload: images?.captureUpload,
          });
          break;
        case KakDelaFeature.BlockEdit:
          loadFeature(feature, editor, {
            mobileMenu: experience === "mobile",
            showTaskList: preset === "notes",
            showHeading1: preset === "notes",
            canCreateAudio: audio?.canCreate,
            onAudioEntitlementRequired: audio?.onEntitlementRequired,
            canCreateImage: images?.canCreate,
            onImageEntitlementRequired: images?.onEntitlementRequired,
            slashMenu: { middleware: [shift({ padding: 8 })] },
          });
          break;
        case KakDelaFeature.Placeholder:
          loadFeature(feature, editor, { text: placeholder, mode: "doc" });
          break;
        case KakDelaFeature.Toolbar:
          loadFeature(feature, editor, {
            aiLabel: editorText("ИИ"),
            boldLabel: editorText("Жирный"),
            italicLabel: editorText("Курсив"),
            strikethroughLabel: editorText("Зачёркнутый"),
            markerLabel: editorText("Маркер"),
            codeLabel: editorText("Строчный код"),
            linkLabel: editorText("Ссылка"),
          });
          break;
        case KakDelaFeature.TopBar:
          loadFeature(feature, editor, {
            showTaskList: preset === "notes",
            showHeading1: preset === "notes",
            headingOptions: [
              { label: editorText("Обычный текст"), level: null },
              ...(preset === "notes" ? [{ label: editorText("Заголовок 1"), level: 1 }] : []),
              { label: editorText("Заголовок 2"), level: 2 },
              { label: editorText("Заголовок 3"), level: 3 },
            ],
            onEmptyLinkInsertion(position: number) {
              beginEmptyLinkInsertion(emptyLinkInsertion, position);
            },
            onCancelEmptyLinkInsertion() {
              cancelEmptyLinkInsertion(emptyLinkInsertion);
            },
          });
          break;
        default:
          loadFeature(feature, editor);
      }
    }

    editor.config((ctx) => {
      // Keep resource links stable across repeated Markdown serialization.
      ctx.update(remarkStringifyOptionsCtx, (previous) => ({
        ...previous,
        resourceLink: true,
      }));
      ctx.update(editorViewOptionsCtx, (previous) => {
        const previousHandlePaste = previous.handlePaste;
        const previousHandleDrop = previous.handleDrop;
        const previousTransformPastedHTML = previous.transformPastedHTML;
        return {
          ...previous,
          transformPastedHTML(html, view) {
            const transformed = previousTransformPastedHTML?.(html, view) ?? html;
            return transformPastedHTML?.(transformed) ?? transformed;
          },
          handlePaste(view, event, slice) {
            const items = Array.from(event.clipboardData?.items ?? []).flatMap((item) => {
              const file = item.kind === "file" ? item.getAsFile() : null;
              return file ? [file] : [];
            });
            const files = items.length ? items : Array.from(event.clipboardData?.files ?? []);
            const filePaste = insertNoteFiles(view, files, view.state.selection.to, noteFiles);
            return (
              pasteClipboardImages(ctx, view, event) ||
              filePaste ||
              (view.state.selection instanceof CellSelection &&
                pasteFootnotes(ctx, view, event, slice, (transaction, content) =>
                  cellSelectionPasteTransaction(view, event, content, transaction),
                )) ||
              pasteCellSelection(view, event, slice) ||
              handlePaste?.(view, event, slice) ||
              previousHandlePaste?.(view, event, slice) ||
              false
            );
          },
          handleDrop(view, event, slice, moved) {
            const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            const fileDrop =
              position !== undefined &&
              !event.defaultPrevented &&
              insertNoteFiles(view, Array.from(event.dataTransfer?.files ?? []), position, noteFiles);
            if (fileDrop) event.preventDefault();
            return (
              dropImageFiles(ctx, view, event) || fileDrop || previousHandleDrop?.(view, event, slice, moved) || false
            );
          },
        };
      });
      ctx.update(uploadConfig.key, (previous) => ({
        ...previous,
        enableHtmlFileUploader: true,
        uploadWidgetFactory(position, spec) {
          const roots = new WeakMap<Node, Root>();
          return Decoration.widget(
            position,
            (view) => {
              const doc = view.dom.ownerDocument;
              const widget = doc.createElement("span");
              widget.className = "image-upload-placeholder";
              widget.setAttribute("role", "status");
              const spinnerHost = doc.createElement("span");
              spinnerHost.className = "inline-flex shrink-0";
              const root = createRoot(spinnerHost);
              root.render(
                createElement(Spinner, {
                  "aria-hidden": true,
                  "aria-label": undefined,
                  role: undefined,
                  className: "text-primary motion-reduce:animate-none",
                }),
              );
              roots.set(widget, root);
              widget.append(spinnerHost, editorText("Загрузка изображения…"));
              return widget;
            },
            {
              ...spec,
              destroy(node) {
                roots.get(node)?.unmount();
                roots.delete(node);
                spec?.destroy?.(node);
              },
            },
          );
        },
        async uploader(files, schema) {
          const imageOptions = images;
          const imageBlock = imageOptions?.enabled ? schema.nodes["image-block"] : null;
          if (!imageOptions || !imageBlock) return [];

          const selectedImages = imageFiles(files);
          if (selectedImages.length === 0) return [];
          imageOptions.onUploadStart?.();
          const nodes = await Promise.all(
            selectedImages.map(async (file): Promise<ProseMirrorNode | null> => {
              try {
                const src = await imageOptions.upload(file);
                return src ? imageBlock.createAndFill({ src }) : null;
              } catch {
                // The product renders upload errors outside the editor. Returning
                // successful nodes lets Milkdown remove its loading decoration.
                return null;
              }
            }),
          );
          return nodes.filter((node): node is ProseMirrorNode => node !== null);
        },
      }));
      configure?.(ctx);
    });

    editor.config((ctx) => {
      ctx.inject(mediaHostCtx, mediaBackground);
      ctx.inject(
        mediaTransportCtx,
        images ? { upload: images.upload, capture: images.captureUpload, start: images.onUploadStart } : undefined,
      );
    });
    editor.use([
      mediaTransferPlugin,
      ...(tasks ? [createTaskIdentityPlugin(tasks)] : []),
      ...(preset === "notes" && connections ? [createConnectionsPlugin(connections)] : []),
      this.#markdownCommands.plugin,
      slashPlaceholderPlugin,
      transformCurrentBlockCommand,
      moveCurrentBlockCommand,
      toggleCurrentTaskCommand,
      ...(preset === "blog" ? createEditorKeymap(undefined, false) : editorKeymap),
      ...(preset === "blog" ? [blogHeadingGuard] : []),
      insertBlockAtEmptyParagraphCommand,
      tableCellSelectionPlugin,
      tableControlPointerCompatibilityPlugin,
      clipboardImagePastePlugin,
      createEmptyLinkInsertionSelectionPlugin(emptyLinkInsertion),
      ...createLinkKeymap(emptyLinkInsertion),
      ...extensions,
    ]);
  }

  get editor(): Editor {
    return this.#builder.editor;
  }

  get markdownCommands() {
    return this.#markdownCommands.control(this.editor);
  }
  taskControl = {
    refreshBindings: (options?: EditorTaskOptions) => refreshTaskBindings(this.editor, options),
    focusTask: (id: string) => focusEditorTask(this.editor, id),
    focusMenuAfterMove: (id: string) => focusTaskMenuAfterMove(this.editor, id),
  };
  connectionControl = {
    bindWikiTarget: (ordinal: number, target: string, id: string) => bindWikiTarget(this.editor, ordinal, target, id),
    refreshBindings: (authored = false) => refreshConnectionBindings(this.editor, this.#connections, authored),
    focusReference: (ordinal: number) => focusEditorReference(this.editor, ordinal),
  };
  capturePresentation = () => this.editor.action((ctx) => captureEditorPresentation(ctx.get(editorViewCtx).dom));

  create = () => this.#builder.create();
  retireAI = () => {
    if (this.editor.status === EditorStatus.Created) this.editor.action(retireAI);
  };
  aiBusy = () =>
    this.editor.status !== EditorStatus.Created ||
    this.editor.action((ctx) => (aiComposerKey.getState(ctx.get(editorViewCtx).state)?.phase ?? "closed") !== "closed");
  abortAI = () => {
    if (this.editor.status === EditorStatus.Created)
      this.editor.action((ctx) => abortAIRequestForContext(ctx.get(editorViewCtx)));
  };
  destroy = () => {
    this.abortAI();
    return this.#builder.destroy();
  };
  getMarkdown = () => this.#builder.getMarkdown();
  setReadonly = (value: boolean) => this.#builder.setReadonly(value);
}
