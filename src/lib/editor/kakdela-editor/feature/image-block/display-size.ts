import { beginImageOperation, type ImageOperation } from "./operations";
import { closeHistory } from "@milkdown/kit/prose/history";
import { imageBlockConfig } from "./config";
import type { Node as ProseMirrorNode } from "@milkdown/kit/prose/model";
import { Plugin } from "@milkdown/kit/prose/state";
import type { EditorView } from "@milkdown/kit/prose/view";
import { $prose } from "@milkdown/kit/utils";
import { IMAGE_DISPLAY_WIDTH_ATTRIBUTE, normalizeImageDisplayWidth } from "@/lib/images/markdown-size";

type RenderedImageBlock = {
  block: HTMLElement;
  image: HTMLImageElement;
  node: ProseMirrorNode;
  position: number;
  wrapper: HTMLElement;
};

function renderedImageBlock(view: EditorView, block: HTMLElement): RenderedImageBlock | null {
  let position: number;
  try {
    position = view.posAtDOM(block, 0);
  } catch {
    return null;
  }
  const node = view.state.doc.nodeAt(position);
  const wrapper = block.querySelector<HTMLElement>(":scope > .image-wrapper");
  const image = wrapper?.querySelector<HTMLImageElement>(":scope > img");
  if (node?.type.name !== "image-block" || !wrapper || !image) return null;
  return { block, image, node, position, wrapper };
}

function applyDisplayWidth(rendered: RenderedImageBlock): void {
  const { block, image, node, wrapper } = rendered;
  const displayWidth = normalizeImageDisplayWidth(node.attrs[IMAGE_DISPLAY_WIDTH_ATTRIBUTE]);
  wrapper.style.maxWidth = "100%";
  image.style.maxWidth = "100%";
  image.style.height = "auto";

  if (displayWidth === null) {
    block.removeAttribute("data-display-width");
    image.style.removeProperty("width");
    return;
  }

  block.dataset.displayWidth = String(displayWidth);
  image.style.width = `${displayWidth}px`;
  image.style.height = "auto";
}

function applyDocumentDisplayWidths(view: EditorView): void {
  view.state.doc.descendants((node, position) => {
    if (node.type.name !== "image-block") return;
    const dom = view.nodeDOM(position);
    if (!(dom instanceof HTMLElement)) return;
    const rendered = renderedImageBlock(view, dom);
    if (rendered) applyDisplayWidth(rendered);
  });
}

/**
 * Mouse-only side handles preview locally, then commit one canonical width
 * transaction. Touch scrolling belongs to the browser; touch uses presets.
 */
export const imageDisplaySizePlugin = $prose(
  (ctx) =>
    new Plugin({
      view(initialView) {
        const config = ctx.get(imageBlockConfig.key);
        let latestView = initialView;
        let activeDrag: {
          handle: HTMLElement;
          image: HTMLImageElement;
          pointerId: number;
          operation: ImageOperation;
          startWidth: number;
          startX: number;
          direction: number;
          nextWidth: number;
          moved: boolean;
        } | null = null;

        const finishDrag = (commit: boolean) => {
          const drag = activeDrag;
          if (!drag) return;
          activeDrag = null;
          window.removeEventListener("pointermove", onPointerMove, true);
          window.removeEventListener("pointerup", onPointerUp, true);
          window.removeEventListener("pointercancel", onPointerCancel, true);
          window.removeEventListener("blur", onWindowBlur);
          drag.handle.removeEventListener("lostpointercapture", onLostPointerCapture);
          if (drag.handle.hasPointerCapture?.(drag.pointerId)) {
            drag.handle.releasePointerCapture(drag.pointerId);
          }

          const position = drag.operation.position();
          drag.operation.cancel();
          if (!commit || position === undefined || !drag.moved || drag.nextWidth === drag.startWidth) {
            applyDocumentDisplayWidths(latestView);
            return;
          }
          const image = latestView.state.doc.nodeAt(position);
          if (image?.type.name !== "image-block") return;
          latestView.dispatch(
            closeHistory(latestView.state.tr).setNodeAttribute(position, IMAGE_DISPLAY_WIDTH_ATTRIBUTE, drag.nextWidth),
          );
        };

        const onPointerMove = (event: PointerEvent) => {
          const drag = activeDrag;
          if (!drag || event.pointerId !== drag.pointerId) return;
          event.preventDefault();
          if (!drag.operation.current()) {
            finishDrag(false);
            return;
          }
          let width = Math.max(48, Math.round(drag.startWidth + (event.clientX - drag.startX) * 2 * drag.direction));
          const block = drag.image.closest<HTMLElement>(".milkdown-image-block");
          const editorWidth = Math.floor(
            block?.getBoundingClientRect().width ?? latestView.dom.getBoundingClientRect().width,
          );
          if (editorWidth > 0) width = Math.min(width, editorWidth);
          if (config.maxWidth) width = Math.min(width, config.maxWidth);
          if (config.maxHeight && drag.image.naturalHeight > 0)
            width = Math.min(
              width,
              Math.floor((config.maxHeight * drag.image.naturalWidth) / drag.image.naturalHeight),
            );
          drag.nextWidth = width;
          drag.moved = true;
          drag.image.style.width = `${width}px`;
          drag.image.style.height = "auto";
        };

        const onPointerUp = (event: PointerEvent) => {
          if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
          event.preventDefault();
          finishDrag(true);
        };
        const onPointerCancel = (event: PointerEvent) => {
          if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
          finishDrag(false);
        };
        const onLostPointerCapture = () => finishDrag(false);
        const onWindowBlur = () => finishDrag(false);

        const onPointerDown = (event: PointerEvent) => {
          const handle =
            event.target instanceof Element ? event.target.closest<HTMLElement>(".image-resize-handle") : null;
          if (!handle || !latestView.dom.contains(handle) || !latestView.editable) return;
          if (event.pointerType !== "mouse" || event.button !== 0) return;
          const block = handle.closest<HTMLElement>(".milkdown-image-block");
          const rendered = block ? renderedImageBlock(latestView, block) : null;
          if (!rendered) return;

          const bounds = rendered.image.getBoundingClientRect();
          event.preventDefault();
          event.stopImmediatePropagation();
          finishDrag(false);
          const operation = beginImageOperation(latestView, rendered.position);
          if (!operation) return;
          const startWidth = Math.max(1, Math.round(bounds.width));
          activeDrag = {
            handle,
            image: rendered.image,
            pointerId: event.pointerId,
            operation,
            startWidth,
            startX: event.clientX,
            direction: handle.dataset.side === "left" ? -1 : 1,
            nextWidth: startWidth,
            moved: false,
          };
          try {
            handle.setPointerCapture?.(event.pointerId);
          } catch {
            // Window listeners below still provide a complete mouse/touch drag.
          }
          handle.addEventListener("lostpointercapture", onLostPointerCapture);
          window.addEventListener("pointermove", onPointerMove, true);
          window.addEventListener("pointerup", onPointerUp, true);
          window.addEventListener("pointercancel", onPointerCancel, true);
          window.addEventListener("blur", onWindowBlur);
        };

        const onImageLoad = (event: Event) => {
          if (!(event.target instanceof HTMLImageElement)) return;
          // Apply the canonical width after the new binary has loaded.
          queueMicrotask(() => {
            if (!latestView.isDestroyed) applyDocumentDisplayWidths(latestView);
          });
        };

        initialView.dom.addEventListener("pointerdown", onPointerDown, true);
        initialView.dom.addEventListener("load", onImageLoad, true);
        applyDocumentDisplayWidths(initialView);

        return {
          update(view) {
            latestView = view;
            if (!activeDrag) applyDocumentDisplayWidths(view);
          },
          destroy() {
            finishDrag(false);
            latestView.dom.removeEventListener("pointerdown", onPointerDown, true);
            latestView.dom.removeEventListener("load", onImageLoad, true);
          },
        };
      },
    }),
);
