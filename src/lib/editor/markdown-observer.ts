import { serializerCtx } from "@milkdown/kit/core";
import { Plugin } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

/** Capture authored transactions before a document change can unmount the view. */
export function observeMarkdown(onChange: (markdown: string) => void) {
  return $prose(
    (ctx) =>
      new Plugin({
        view() {
          return {
            update(view, previous) {
              if (!previous.doc.eq(view.state.doc)) onChange(ctx.get(serializerCtx)(view.state.doc));
            },
          };
        },
      }),
  );
}
