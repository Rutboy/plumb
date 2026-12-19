import { markRule } from "@milkdown/kit/prose";
import type { MilkdownPlugin } from "@milkdown/kit/ctx";
import { toggleMark } from "@milkdown/kit/prose/commands";
import {
  $command,
  $inputRule,
  $markSchema,
  $remark,
} from "@milkdown/kit/utils";

import { remarkMarker } from "./remark-marker";

export { remarkMarker } from "./remark-marker";

export const remarkMarkerPlugin = $remark<"remarkMarker", undefined>(
  "remarkMarker",
  () => remarkMarker,
);

export const markerSchema = $markSchema("marker", () => ({
  inclusive: false,
  parseDOM: [{ tag: "mark" }],
  toDOM: () => ["mark", { "data-kakdela-marker": "true" }],
  parseMarkdown: {
    match: (node) => node.type === "marker",
    runner: (state, node, markType) => {
      state.openMark(markType);
      state.next(node.children);
      state.closeMark(markType);
    },
  },
  toMarkdown: {
    match: (mark) => mark.type.name === "marker",
    runner: (state, mark) => {
      state.withMark(mark, "marker");
    },
  },
}));

export const toggleMarkerCommand = $command("ToggleMarker", (ctx) => () => (
  toggleMark(markerSchema.type(ctx))
));

export const markerInputRule = $inputRule((ctx) => (
  markRule(/(?<![=\\])==(?=\S)(.+?\S)==$/, markerSchema.type(ctx))
));

export const marker: MilkdownPlugin[] = [
  remarkMarkerPlugin,
  markerSchema,
  markerInputRule,
  toggleMarkerCommand,
].flat();
