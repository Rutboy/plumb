import { serializerCtx } from "@milkdown/kit/core";
import { Plugin } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";

/** Record each distinct serialized document in transaction-level regression tests. */
export function observeMarkdown(onChange: (markdown: string) => void) {
  return $prose(
    (ctx) =>
      new Plugin({
        view(view) {
          const serialize = ctx.get(serializerCtx);
          let previousMarkdown = serialize(view.state.doc);
          return {
            update(view, previous) {
              if (previous.doc.eq(view.state.doc)) return;
              const markdown = serialize(view.state.doc);
              // Hydration may attach editor-only IDs without authoring Markdown.
              if (markdown === previousMarkdown) return;
              previousMarkdown = markdown;
              onChange(markdown);
            },
          };
        },
      }),
  );
}
