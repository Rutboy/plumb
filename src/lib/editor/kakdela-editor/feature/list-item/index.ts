import type { Ctx } from "@milkdown/kit/ctx";

import { listItemSchema } from "@milkdown/kit/preset/commonmark";
import { $shortcut } from "@milkdown/kit/utils";

import type { DefineFeature } from "../shared";

import { kakDelaFeatureConfig } from "../../core/slice";
import { bulletIcon, checkBoxCheckedIcon, checkBoxUncheckedIcon } from "../../icons";
import { KakDelaFeature } from "../index";
import { splitTaskListItem } from "./split-task-list-item";
import type { EditorTaskOptions } from "./tasks";
import { listItemBlockConfig } from "./config";
import { listItemBlockView } from "./view";
import { extraTaskMarkerInputRule } from "./task-markers";

export interface ListItemConfig {
  bulletIcon: string;
  checkBoxCheckedIcon: string;
  checkBoxUncheckedIcon: string;
  tasks?: EditorTaskOptions;
}

export type ListItemFeatureConfig = Partial<ListItemConfig>;

const resetTaskItemOnSplit = $shortcut((ctx) => ({
  Enter: {
    key: "Enter",
    priority: 100,
    onRun: () => splitTaskListItem(listItemSchema.type(ctx)),
  },
}));

function configureListItem(ctx: Ctx, config?: ListItemFeatureConfig) {
  ctx.set(listItemBlockConfig.key, {
    tasks: config?.tasks,
    renderLabel: ({ label, listType, checked, canceled }) => {
      if (checked == null) {
        if (listType === "bullet") return config?.bulletIcon ?? bulletIcon;

        return label;
      }

      if (canceled) return config?.checkBoxUncheckedIcon ?? checkBoxUncheckedIcon;
      if (checked) return config?.checkBoxCheckedIcon ?? checkBoxCheckedIcon;

      return config?.checkBoxUncheckedIcon ?? checkBoxUncheckedIcon;
    },
  });
}

export const listItem: DefineFeature<ListItemFeatureConfig> = (editor, config) => {
  editor
    .config(kakDelaFeatureConfig(KakDelaFeature.ListItem))
    .config((ctx) => configureListItem(ctx, config))
    .use([listItemBlockConfig, listItemBlockView])
    .use(resetTaskItemOnSplit)
    .use(extraTaskMarkerInputRule);
};
