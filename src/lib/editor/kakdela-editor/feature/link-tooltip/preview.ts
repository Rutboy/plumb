import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import { linkPreviewTooltip, linkTooltipAPI, linkTooltipConfig, linkTooltipState } from "./state";
import { TooltipProvider } from "@milkdown/kit/plugin/tooltip";
import { linkSchema } from "@milkdown/kit/preset/commonmark";
import { posToDOMRect } from "@milkdown/kit/prose";
import { TextSelection } from "@milkdown/kit/prose/state";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { registerLinkPreview } from "../../utils/selection-toolbar";
import { PreviewLink } from "./preview-component";

/** Selection interactions outrank passive hover, including queued hover work. */
export function suppressLinkPreview(view: EditorView) {
  const { selection, doc } = view.state;
  return (
    selection instanceof TextSelection &&
    !selection.empty &&
    Boolean(doc.textBetween(selection.from, selection.to).length)
  );
}

// Configure the public Milkdown preview plugin with an owned lifecycle. Link
// insertion/editing still uses the upstream API and its selection bookmark.
export function configureSelectionAwareLinkPreview(ctx: Ctx) {
  ctx.set(linkPreviewTooltip.key, {
    view(view) {
      const content = view.dom.ownerDocument.createElement("div");
      content.className = "milkdown-link-preview";
      const root = createRoot(content);
      const provider = new TooltipProvider({ content, debounce: 0, shouldShow: () => false });
      provider.update(view);
      const cleanupGeometry = registerLinkPreview(view, content);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let hovering = false;
      const cancel = () => {
        clearTimeout(timer);
        timer = undefined;
      };
      const hide = () => {
        cancel();
        hovering = false;
        provider.hide();
      };
      const blocked = () => suppressLinkPreview(view) || ctx.get(linkTooltipState.key).mode === "edit";
      let wasBlocked = blocked();
      let pointer: Pick<MouseEvent, "clientX" | "clientY"> | undefined;
      const scheduleHover = (event: Pick<MouseEvent, "clientX" | "clientY">) => {
        cancel();
        if (blocked()) {
          hide();
          return;
        }
        timer = setTimeout(() => {
          // Selection may have changed during the hover delay.
          if (view.isDestroyed || blocked() || !view.hasFocus()) {
            hide();
            return;
          }
          const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
          const node = hit && view.state.doc.nodeAt(hit.pos);
          const mark = node && linkSchema.type(ctx).isInSet(node.marks);
          if (!hit || !node || !mark) {
            hide();
            return;
          }
          const position = view.state.doc.resolve(hit.pos);
          const from = position.start() + position.parent.childAfter(position.parentOffset).offset;
          const to = from + node.nodeSize;
          const src = mark.attrs.href;
          flushSync(() => {
            root.render(
              createElement(PreviewLink, {
                config: ctx.get(linkTooltipConfig.key),
                src,
                onEdit: () => ctx.get(linkTooltipAPI.key).editLink(mark, from, to),
                onRemove: () => {
                  ctx.get(linkTooltipAPI.key).removeLink(from, to);
                  hide();
                },
              }),
            );
          });
          const rect = posToDOMRect(view, from, to);
          provider.show({ getBoundingClientRect: () => rect }, view);
        }, 50);
      };
      const move = (event: MouseEvent) => {
        pointer = { clientX: event.clientX, clientY: event.clientY };
        scheduleHover(pointer);
      };
      const leave = () => {
        pointer = undefined;
        cancel();
        timer = setTimeout(() => {
          if (!hovering || blocked()) hide();
        }, 50);
      };
      const enterPreview = () => {
        cancel();
        hovering = true;
      };
      const leavePreview = () => {
        hovering = false;
        leave();
      };
      const state = ctx.use(linkTooltipState.key);
      const stateChanged = () => {
        const isBlocked = blocked();
        if (isBlocked) hide();
        // selectionchange can arrive after the pointer has already returned to
        // the link. Don't require another physical mousemove to restore hover.
        else if (wasBlocked && pointer) scheduleHover(pointer);
        wasBlocked = isBlocked;
      };
      state.on(stateChanged);
      view.dom.addEventListener("mousemove", move);
      view.dom.addEventListener("mouseleave", leave);
      content.addEventListener("mouseenter", enterPreview);
      content.addEventListener("mouseleave", leavePreview);
      return {
        update: stateChanged,
        destroy() {
          cleanupGeometry();
          hide();
          state.off(stateChanged);
          view.dom.removeEventListener("mousemove", move);
          view.dom.removeEventListener("mouseleave", leave);
          content.removeEventListener("mouseenter", enterPreview);
          content.removeEventListener("mouseleave", leavePreview);
          root.unmount();
          provider.destroy();
          content.remove();
        },
      };
    },
  });
}
