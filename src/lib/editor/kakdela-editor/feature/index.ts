import type { AIFeatureConfig } from "./ai";
import type { BlockEditFeatureConfig } from "./block-edit";
import type { AudioFeatureConfig } from "./audio/types";
import type { NoteFileConfig } from "./note-file";
import type { CursorFeatureConfig } from "./cursor";
import type { ImageBlockFeatureConfig } from "./image-block";
import type { LinkTooltipFeatureConfig } from "./link-tooltip";
import type { ListItemFeatureConfig } from "./list-item";
import type { PlaceholderFeatureConfig } from "./placeholder";
import type { TableFeatureConfig } from "./table";
import type { ToolbarFeatureConfig } from "./toolbar";
import type { TopBarFeatureConfig } from "./top-bar";

/** UI features owned by KakDela Editor. Milkdown remains the engine. */
export enum KakDelaFeature {
  AI = "ai",
  Audio = "audio",
  NoteFile = "note-file",
  ListItem = "list-item",
  LinkTooltip = "link-tooltip",
  Cursor = "cursor",
  ImageBlock = "image-block",
  BlockEdit = "block-edit",
  Toolbar = "toolbar",
  Placeholder = "placeholder",
  Table = "table",
  TopBar = "top-bar",
}

export interface KakDelaFeatureConfig {
  [KakDelaFeature.AI]?: AIFeatureConfig;
  [KakDelaFeature.Audio]?: AudioFeatureConfig;
  [KakDelaFeature.NoteFile]?: NoteFileConfig;
  [KakDelaFeature.Cursor]?: CursorFeatureConfig;
  [KakDelaFeature.ListItem]?: ListItemFeatureConfig;
  [KakDelaFeature.LinkTooltip]?: LinkTooltipFeatureConfig;
  [KakDelaFeature.ImageBlock]?: ImageBlockFeatureConfig;
  [KakDelaFeature.BlockEdit]?: BlockEditFeatureConfig;
  [KakDelaFeature.Placeholder]?: PlaceholderFeatureConfig;
  [KakDelaFeature.Toolbar]?: ToolbarFeatureConfig;
  [KakDelaFeature.Table]?: TableFeatureConfig;
  [KakDelaFeature.TopBar]?: TopBarFeatureConfig;
}
