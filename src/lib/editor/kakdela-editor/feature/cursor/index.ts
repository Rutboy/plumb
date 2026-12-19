import {
  dropIndicatorConfig,
  dropIndicatorDOMPlugin,
  dropIndicatorState,
  gapCursorPlugin,
} from "@milkdown/kit/plugin/cursor";
import { Plugin } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import { createDropIndicatorPlugin } from "prosemirror-drop-indicator";
import { createVirtualCursor } from "prosemirror-virtual-cursor";

import type { DefineFeature } from "../shared";

import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../index";
import { nativeBoundarySelection } from "./keyboard-selection";
import { isBlockMoveDrag } from "../block-edit/drag-data";

interface CursorConfig {
  color: string | false;
  width: number;
  virtual: boolean;
}
export type CursorFeatureConfig = Partial<CursorConfig>;

export const cursor: DefineFeature<CursorFeatureConfig> = (editor, config) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.Cursor))
    .config((ctx) => {
      ctx.update(dropIndicatorConfig.key, () => ({
        class: "kakdela-editor-drop-cursor",
        width: config?.width ?? 4,
        color: config?.color ?? false,
      }));
    })
    .use([gapCursorPlugin, dropIndicatorConfig, dropIndicatorState, dropIndicatorDOMPlugin].flat())
    .use(
      $prose((ctx) => {
        // Milkdown removes its context before ProseMirror destroys plugin views.
        // A pending indicator hide must never resolve the removed context.
        const state = ctx.use(dropIndicatorState.key);
        return createDropIndicatorPlugin({
          onShow: (indicator) => state.set(indicator),
          onHide: () => {
            if (state.get()) state.set(null);
          },
          onDrag: ({ view, event }) => view.editable && !isBlockMoveDrag(event),
        });
      }),
    )
    .use($prose(() => nativeBoundarySelection))
    .use(
      $prose(
        (ctx) =>
          new Plugin({
            view(view) {
              const owner = view.dom.ownerDocument;
              const listeners = new AbortController();
              const state = ctx.use(dropIndicatorState.key);
              const capture = { capture: true, signal: listeners.signal };
              const clear = () => {
                if (state.get()?.view === view) {
                  state.set(null);
                }
              };
              const skipOwned = (event: DragEvent) => {
                if (!isBlockMoveDrag(event)) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
              };
              // The source handles its internal move at document capture. A cancelled
              // move or a move over a second editor is never an external insertion.
              view.dom.addEventListener("dragover", skipOwned, capture);
              view.dom.addEventListener("drop", skipOwned, capture);
              // File controls and editor plugins may consume drop before the stock
              // indicator's listener. Clear its state before either can do so.
              for (const type of [
                "dragstart",
                "drop",
                "dragend",
                "pointercancel",
                "touchcancel",
                "lostpointercapture",
              ]) {
                owner.addEventListener(type, clear, capture);
              }
              owner.addEventListener(
                "keydown",
                (event) => {
                  if (event.key === "Escape") clear();
                },
                capture,
              );
              owner.defaultView?.addEventListener("blur", clear, { signal: listeners.signal });
              return {
                destroy() {
                  listeners.abort();
                  clear();
                },
              };
            },
          }),
      ),
    );

  if (config?.virtual === false) {
    return;
  }

  // `inlineCode` and `marker` are deliberately not inclusive, so that typing
  // at the end of either span leaves it. The virtual cursor handles those
  // boundaries rather than being broken by them: it renders which side the
  // caret is on, and the arrow keys move between the two. So its warning about
  // these marks does not apply.
  const virtualCursor = createVirtualCursor({
    skipWarning: ["inlineCode", "marker", "wiki_link", "member_mention", "connection_tag"],
  });
  editor.use($prose(() => virtualCursor));
};
