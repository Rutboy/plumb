import { linkEditTooltip, linkTooltipConfig, linkTooltipPlugin, linkTooltipState } from "./state";
import { configureLinkTooltip } from "./edit";

import type { DefineFeature } from "../shared";

import { kakDelaFeatureConfig } from "../../core/slice";
import { copyIcon, editIcon, removeIcon, confirmIcon } from "../../icons";
import { KakDelaFeature } from "../index";
import { configureSelectionAwareLinkPreview } from "./preview";
import { registerLinkEdit } from "../../utils/selection-toolbar";

interface LinkTooltipConfig {
  linkIcon: string;
  editButton: string;
  removeButton: string;
  confirmButton: string;
  inputPlaceholder: string;
  onCopyLink: (link: string) => void;
}

export type LinkTooltipFeatureConfig = Partial<LinkTooltipConfig>;

export const linkTooltip: DefineFeature<LinkTooltipFeatureConfig> = (editor, config) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.LinkTooltip))
    .config(configureLinkTooltip)
    .config(configureSelectionAwareLinkPreview)
    .config((ctx) => {
      // Own popup geometry and complete focus synchronously on edit submission.
      ctx.update(linkEditTooltip.key, (spec) => ({
        ...spec,
        view(view) {
          const popup = spec.view?.(view);
          const element = view.dom.parentElement?.querySelector<HTMLElement>(".milkdown-link-edit");
          const cleanup = element ? registerLinkEdit(view, element) : () => {};
          const state = ctx.use(linkTooltipState.key);
          let editing = ctx.get(linkTooltipState.key).mode === "edit";
          const completeEdit = () => {
            const nextEditing = ctx.get(linkTooltipState.key).mode === "edit";
            const finished = editing && !nextEditing;
            editing = nextEditing;
            // Upstream defers focus to rAF. A following key can otherwise land
            // in the now-hidden input and leave the link text selected.
            if (finished && element?.contains(view.dom.ownerDocument.activeElement)) view.focus();
          };
          state.on(completeEdit);
          return {
            update: (view, previous) => popup?.update?.(view, previous),
            destroy() {
              state.off(completeEdit);
              cleanup();
              popup?.destroy?.();
            },
          };
        },
      }));
      ctx.update(linkTooltipConfig.key, (prev) => ({
        ...prev,
        linkIcon: config?.linkIcon ?? copyIcon,
        editButton: config?.editButton ?? editIcon,
        removeButton: config?.removeButton ?? removeIcon,
        confirmButton: config?.confirmButton ?? confirmIcon,
        inputPlaceholder: config?.inputPlaceholder ?? "Paste link...",
        onCopyLink: config?.onCopyLink ?? (() => {}),
      }));
    })
    .use(linkTooltipPlugin);
};
