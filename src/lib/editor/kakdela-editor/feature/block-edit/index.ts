import type { SlashProviderOptions } from "@milkdown/kit/plugin/slash";

import { block } from "@milkdown/kit/plugin/block";

import type { DeepPartial } from "../../utils";
import type { GroupBuilder } from "../../utils/group-builder";
import type { DefineFeature } from "../shared";
import type { SlashMenuItem } from "./menu/utils";

import { kakDelaFeatureConfig } from "../../core/slice";
import { KakDelaFeature } from "../index";
import { configureBlockHandle } from "./handle";
import { configureMenu, menu, menuAPI } from "./menu";
import { blockTransformPreview } from "./transform-preview";
import { blockInsertionPreview } from "./menu/insertion-preview";
import { blockActions } from "./block-actions";

interface BlockEditConfig {
  mobileMenu?: boolean;
  showTaskList?: boolean;
  showHeading1?: boolean;
  canCreateAudio?: () => boolean;
  onAudioEntitlementRequired?: () => void;
  canCreateImage?: () => boolean;
  onImageEntitlementRequired?: () => void;
  buildMenu: (builder: GroupBuilder<SlashMenuItem>) => void;

  slashMenu: Pick<SlashProviderOptions, "root" | "offset" | "middleware" | "floatingUIOptions">;
}

export type BlockEditFeatureConfig = DeepPartial<BlockEditConfig>;

export const blockEdit: DefineFeature<BlockEditFeatureConfig> = (editor, config) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.BlockEdit))
    .config((ctx) => configureBlockHandle(ctx))
    .config((ctx) => configureMenu(ctx, config))
    .use(menuAPI)
    .use(block)
    .use(blockActions)
    .use(blockTransformPreview)
    .use(blockInsertionPreview)
    .use(menu);
};
