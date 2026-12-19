import { strongSchema } from "@milkdown/kit/preset/commonmark";
import { markRule } from "@milkdown/kit/prose";
import { $inputRule } from "@milkdown/kit/utils";

// Supplement CommonMark's strong rule with literal underscores in **content**.
// Keep its boundaries and mark handling. Semantic marks protect delimiters via
// MarkSpec.code; an outer delimiter is still allowed to format the whole token.
export const connectionStrongInputRule = $inputRule((ctx) => markRule(
  /(?<![\w:/])\*\*([^*]+?)\*\*(?![\w/])$/,
  strongSchema.type(ctx),
  { getAttr: () => ({ marker: "*" }) },
));
