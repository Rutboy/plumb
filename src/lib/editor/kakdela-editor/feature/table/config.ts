import { $ctx } from "@milkdown/kit/utils";

export type TableControlType =
  | "add_row"
  | "add_col"
  | "delete_row"
  | "delete_col"
  | "align_col_left"
  | "align_col_center"
  | "align_col_right"
  | "col_drag_handle"
  | "row_drag_handle";

export interface TableBlockConfig {
  renderButton: (type: TableControlType) => string;
}

export const tableBlockConfig = $ctx(
  {
    renderButton(type) {
      if (type === "add_row" || type === "add_col") return "+";
      if (type === "delete_row" || type === "delete_col") return "-";
      if (type === "align_col_left") return "left";
      if (type === "align_col_center") return "center";
      if (type === "align_col_right") return "right";
      return "=";
    },
  } as TableBlockConfig,
  "kakDelaTableBlockConfigCtx",
);
