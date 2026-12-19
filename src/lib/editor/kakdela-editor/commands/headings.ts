import { headingSchema } from "@milkdown/kit/preset/commonmark";
import { editorViewCtx } from "@milkdown/kit/core";
import { textblockTypeInputRule } from "@milkdown/kit/prose/inputrules";
import { $inputRule } from "@milkdown/kit/utils";

// CommonMark ATX headings stop at six hashes. The upstream rule accepts #+.
export const headingInputRule = $inputRule((ctx) =>
  textblockTypeInputRule(/^(#{1,6})[ \t]$/, headingSchema.type(ctx), (match) => {
    const current = ctx.get(editorViewCtx).state.selection.$from.parent;
    const increment = match[1]!.length;
    return {
      level:
        current.type === headingSchema.type(ctx) ? Math.min(6, Number(current.attrs.level) + increment) : increment,
    };
  }),
);
