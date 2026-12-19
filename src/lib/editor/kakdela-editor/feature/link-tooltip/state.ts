// Adapted from @milkdown/components 7.22.1 (MIT); see ../../LICENSE.crepe.
import type { Mark } from "@milkdown/kit/prose/model";

import { linkSchema } from "@milkdown/kit/preset/commonmark";
import { tooltipFactory } from "@milkdown/kit/plugin/tooltip";
import { $command, $ctx } from "@milkdown/kit/utils";
import type { MilkdownPlugin } from "@milkdown/kit/ctx";

export interface LinkToolTipState {
  mode: "preview" | "edit";
}

export const linkTooltipState = $ctx({ mode: "preview" } as LinkToolTipState, "kakDelaLinkTooltipStateCtx");

export interface LinkTooltipAPI {
  addLink: (from: number, to: number) => void;
  editLink: (mark: Mark, from: number, to: number) => void;
  removeLink: (from: number, to: number) => void;
}

export const linkTooltipAPI = $ctx(
  {
    addLink: () => {},
    editLink: () => {},
    removeLink: () => {},
  } as LinkTooltipAPI,
  "kakDelaLinkTooltipAPICtx",
);

export interface LinkTooltipConfig {
  linkIcon: string;
  editButton: string;
  confirmButton: string;
  removeButton: string;
  onCopyLink: (link: string) => void;
  inputPlaceholder: string;
}

export const linkTooltipConfig = $ctx(
  {
    linkIcon: "",
    editButton: "",
    removeButton: "",
    confirmButton: "",
    onCopyLink: () => {},
    inputPlaceholder: "Paste link...",
  } as LinkTooltipConfig,
  "kakDelaLinkTooltipConfigCtx",
);

export const linkPreviewTooltip = tooltipFactory("KAKDELA_LINK_PREVIEW");
export const linkEditTooltip = tooltipFactory("KAKDELA_LINK_EDIT");

export const toggleLinkCommand = $command("KakDelaToggleLink", (ctx) => () => (state) => {
  const { doc, selection } = state;
  const mark = linkSchema.type(ctx);
  if (doc.rangeHasMark(selection.from, selection.to, mark)) {
    ctx.get(linkTooltipAPI.key).removeLink(selection.from, selection.to);
    return true;
  }

  ctx.get(linkTooltipAPI.key).addLink(selection.from, selection.to);
  return true;
});

export const linkTooltipPlugin: MilkdownPlugin[] = [
  linkTooltipState,
  linkTooltipAPI,
  linkTooltipConfig,
  linkPreviewTooltip,
  linkEditTooltip,
  toggleLinkCommand,
].flat();
