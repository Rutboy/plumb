import { $ctx } from "@milkdown/kit/utils";
import type { EditorTaskOptions } from "./tasks";

export interface ListItemBlockConfig {
  tasks?: EditorTaskOptions;
  renderLabel: (props: {
    label: string;
    listType: string;
    readonly?: boolean;
    checked?: boolean | null;
    canceled?: boolean;
  }) => string;
}

export const listItemBlockConfig = $ctx(
  {
    renderLabel: ({ label, listType, checked }) =>
      checked == null ? (listType === "bullet" ? "•" : label) : checked ? "☑" : "☐",
  } as ListItemBlockConfig,
  "kakDelaListItemBlockConfigCtx",
);
