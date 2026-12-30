// Adapted from @milkdown/components 7.22.1 (MIT); see ../../LICENSE.crepe.
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import type { NodeViewConstructor } from "@milkdown/kit/prose/view";

import { imageSchema } from "@milkdown/kit/preset/commonmark";
import { $view } from "@milkdown/kit/utils";
import DOMPurify from "dompurify";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";

import { ImageBlock, InlineImage } from "./components";
import { imageBlockConfig, inlineImageConfig, type ImageBlockViewConfig, type InlineImageViewConfig } from "./config";
import { imageBlockSchema } from "./schema";
import { NodeSelection } from "@milkdown/kit/prose/state";
import { beginImageOperation, uploadInlineImage } from "./operations";
import { uploadImageFiles } from "./clipboard-paste";
import { canContinueMedia, beginMediaTransfer } from "../../media-transfer";

type GetPos = () => number | undefined;

function stopImageInputEvent(event: Event, dom: HTMLElement) {
  const ownerWindow = dom.ownerDocument.defaultView ?? window;
  const target = event.target;
  if (target instanceof ownerWindow.HTMLInputElement) return true;
  if (target instanceof ownerWindow.Element && target.closest("button, .image-actions")) return true;
  // Leave native label activation and scrolling intact, but do not let the
  // picker start ProseMirror node selection. Drag/drop still reach the editor.
  return (
    (event.type === "mousedown" ||
      event.type === "pointerdown" ||
      event.type === "touchstart" ||
      event.type === "touchend") &&
    target instanceof ownerWindow.Element &&
    Boolean(target.closest(".image-edit"))
  );
}

function setNodeAttribute(view: Parameters<NodeViewConstructor>[1], getPos: GetPos, attr: string, value: unknown) {
  if (!view.editable) return;
  const position = getPos();
  if (position == null) return;
  view.dispatch(
    view.state.tr.setNodeAttribute(position, attr, attr === "src" ? DOMPurify.sanitize(value as string) : value),
  );
}

function resolveDomURL(
  source: string,
  proxy: ((url: string) => Promise<string> | string) | undefined,
  onResolved: (url: string) => void,
  onRejected: (error: unknown) => void,
) {
  if (!proxy) {
    onResolved(source);
    return;
  }
  const result = proxy(source);
  if (typeof result === "string") onResolved(result);
  else void result.then(onResolved).catch(onRejected);
}

class ImageBlockNodeView {
  readonly dom: HTMLElement;
  readonly #root: Root;
  readonly #config: ImageBlockViewConfig;
  #node: ProseMirrorNode;
  #displaySource?: string;
  #resolution = 0;
  #destroyed = false;
  #selected = false;

  constructor(
    initialNode: ProseMirrorNode,
    readonly view: Parameters<NodeViewConstructor>[1],
    readonly getPos: GetPos,
    config: ImageBlockViewConfig,
    readonly uploadFiles: (files: File[], from: number, to: number) => boolean,
  ) {
    this.#node = initialNode;
    this.#displaySource = initialNode.attrs.src;
    this.#config = config;
    this.dom = view.dom.ownerDocument.createElement("div");
    this.dom.className = "milkdown-image-block";
    this.#root = createRoot(this.dom);
    this.#bind(initialNode);
  }

  #render = () => {
    flushSync(() => {
      this.#root.render(
        <ImageBlock
          src={this.#displaySource}
          documentSrc={this.#node.attrs.src}
          caption={this.#node.attrs.caption}
          alt={this.#node.attrs.alt ?? ""}
          displayWidth={this.#node.attrs.displayWidth}
          selected={this.#selected}
          readonly={!this.view.editable}
          config={this.#config}
          backgroundUpload={canContinueMedia(this.view)}
          uploadFiles={(files) => {
            if (files.length === 1 && !canContinueMedia(this.view)) return false;
            const position = this.getPos();
            return !this.#destroyed && this.view.editable && position !== undefined
              ? this.uploadFiles(files, position, position + this.#node.nodeSize)
              : false;
          }}
          setAttr={(attr, value) => {
            if (this.#destroyed) return;
            if (attr === "caption") {
              const position = this.getPos();
              if (!this.view.editable || position === undefined) return;
              this.view.dispatch(
                this.view.state.tr
                  .setNodeAttribute(position, "alt", value)
                  .setNodeAttribute(position, "caption", value),
              );
            } else setNodeAttribute(this.view, this.getPos, attr, value);
          }}
          select={() => {
            const position = this.getPos();
            if (!this.#destroyed && this.view.editable && position !== undefined) {
              this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, position)));
              // An image-only document may already have this NodeSelection.
              // An explicit activation must still reveal its tools.
              if (!this.#destroyed) this.selectNode();
            }
          }}
          columnWidth={() =>
            Math.max(
              1,
              Math.floor(
                Math.min(
                  this.dom.getBoundingClientRect().width || this.view.dom.clientWidth,
                  this.#config.maxWidth ?? Infinity,
                ),
              ),
            )
          }
          beginOperation={() => {
            const position = this.getPos();
            return !this.#destroyed && position !== undefined ? beginImageOperation(this.view, position) : null;
          }}
        />,
      );
    });
  };

  #bind = (node: ProseMirrorNode) => {
    this.#node = node;
    const resolution = ++this.#resolution;
    this.#displaySource = this.#config.proxyDomURL ? undefined : node.attrs.src;
    this.#render();
    resolveDomURL(
      node.attrs.src,
      this.#config.proxyDomURL,
      (url) => {
        if (this.#destroyed || resolution !== this.#resolution) return;
        this.#displaySource = url;
        this.#render();
      },
      () => {
        if (this.#destroyed || resolution !== this.#resolution) return;
        this.#displaySource = "";
        this.#render();
      },
    );
  };

  update = (node: ProseMirrorNode) => {
    if (node.type !== this.#node.type) return false;
    this.#bind(node);
    return true;
  };

  stopEvent = (event: Event) => stopImageInputEvent(event, this.dom);

  selectNode = () => {
    this.#selected = true;
    this.dom.classList.add("selected");
    this.#render();
  };

  deselectNode = () => {
    this.#selected = false;
    this.dom.classList.remove("selected");
    this.#render();
  };

  destroy = () => {
    this.#destroyed = true;
    this.#resolution += 1;
    this.#root.unmount();
    this.dom.remove();
  };
}

class InlineImageNodeView {
  readonly dom: HTMLElement;
  readonly #root: Root;
  readonly #config: InlineImageViewConfig;
  #node: ProseMirrorNode;
  #displaySource?: string;
  #resolution = 0;
  #destroyed = false;

  constructor(
    initialNode: ProseMirrorNode,
    readonly view: Parameters<NodeViewConstructor>[1],
    readonly getPos: GetPos,
    config: InlineImageViewConfig,
  ) {
    this.#node = initialNode;
    this.#displaySource = initialNode.attrs.src;
    this.#config = config;
    this.dom = view.dom.ownerDocument.createElement("span");
    this.dom.className = "milkdown-image-inline";
    this.#root = createRoot(this.dom);
    this.#bind(initialNode);
  }

  #render = () => {
    flushSync(() => {
      this.#root.render(
        <InlineImage
          backgroundUpload={canContinueMedia(this.view)}
          documentSrc={this.#node.attrs.src}
          src={this.#displaySource}
          alt={this.#node.attrs.alt}
          title={this.#node.attrs.title}
          readonly={!this.view.editable}
          config={{
            ...this.#config,
            onUpload: (file) => {
              const pos = this.getPos();
              const transfer =
                !this.#destroyed && pos !== undefined
                  ? beginMediaTransfer(this.view, {
                      kind: "image",
                      from: pos,
                      to: pos + this.#node.nodeSize,
                      src: String(this.#node.attrs.src),
                    })
                  : undefined;
              if (!transfer) return uploadInlineImage(this.view, this.getPos, () => this.#config.onUpload(file));
              return transfer.start([file], this.#config.captureUpload?.() ?? this.#config.onUpload).then(() => "");
            },
          }}
          setAttr={(attr, value) => setNodeAttribute(this.view, this.getPos, attr, value)}
        />,
      );
    });
  };

  #bind = (node: ProseMirrorNode) => {
    this.#node = node;
    const resolution = ++this.#resolution;
    this.#displaySource = this.#config.proxyDomURL ? undefined : node.attrs.src;
    this.#render();
    resolveDomURL(
      node.attrs.src,
      this.#config.proxyDomURL,
      (url) => {
        if (this.#destroyed || resolution !== this.#resolution) return;
        this.#displaySource = url;
        this.#render();
      },
      () => {
        if (this.#destroyed || resolution !== this.#resolution) return;
        this.#displaySource = "";
        this.#render();
      },
    );
  };

  update = (node: ProseMirrorNode) => {
    if (node.type !== this.#node.type) return false;
    this.#bind(node);
    return true;
  };

  stopEvent = (event: Event) => stopImageInputEvent(event, this.dom);

  selectNode = () => this.dom.classList.add("selected");
  deselectNode = () => this.dom.classList.remove("selected");

  destroy = () => {
    this.#destroyed = true;
    this.#resolution += 1;
    this.#root.unmount();
    this.dom.remove();
  };
}

export const imageBlockView = $view(
  imageBlockSchema.node,
  (ctx): NodeViewConstructor =>
    (node, view, getPos) =>
      new ImageBlockNodeView(node, view, getPos, ctx.get(imageBlockConfig.key), (files, from, to) =>
        uploadImageFiles(ctx, view, files, from, to),
      ),
);

export const inlineImageView = $view(
  imageSchema.node,
  (ctx): NodeViewConstructor =>
    (node, view, getPos) =>
      new InlineImageNodeView(node, view, getPos, ctx.get(inlineImageConfig.key)),
);
