import type { Editor } from "@milkdown/kit/core";

import { ai } from "./ai";
import { audio } from "./audio";
import { installNoteFiles } from "./note-file";
import { blockEdit } from "./block-edit";
import { cursor } from "./cursor";
import { imageBlock } from "./image-block";
import { KakDelaFeature, type KakDelaFeatureConfig } from "./index";
import { linkTooltip } from "./link-tooltip";
import { listItem } from "./list-item";
import { placeholder } from "./placeholder";
import { table } from "./table";
import { toolbar } from "./toolbar";
import { topBar } from "./top-bar";

export function loadFeature<T extends KakDelaFeature>(feature: T, editor: Editor, config?: KakDelaFeatureConfig[T]) {
  switch (feature) {
    case KakDelaFeature.AI:
      return ai(editor, config as KakDelaFeatureConfig[KakDelaFeature.AI]);
    case KakDelaFeature.Audio:
      return audio(editor, config as KakDelaFeatureConfig[KakDelaFeature.Audio]);
    case KakDelaFeature.NoteFile:
      if (config) return installNoteFiles(editor, config as NonNullable<KakDelaFeatureConfig[KakDelaFeature.NoteFile]>);
      return;
    case KakDelaFeature.ListItem:
      return listItem(editor, config as KakDelaFeatureConfig[KakDelaFeature.ListItem]);
    case KakDelaFeature.LinkTooltip:
      return linkTooltip(editor, config as KakDelaFeatureConfig[KakDelaFeature.LinkTooltip]);
    case KakDelaFeature.ImageBlock:
      return imageBlock(editor, config as KakDelaFeatureConfig[KakDelaFeature.ImageBlock]);
    case KakDelaFeature.Cursor:
      return cursor(editor, config as KakDelaFeatureConfig[KakDelaFeature.Cursor]);
    case KakDelaFeature.BlockEdit:
      return blockEdit(editor, config as KakDelaFeatureConfig[KakDelaFeature.BlockEdit]);
    case KakDelaFeature.Placeholder:
      return placeholder(editor, config as KakDelaFeatureConfig[KakDelaFeature.Placeholder]);
    case KakDelaFeature.Toolbar:
      return toolbar(editor, config as KakDelaFeatureConfig[KakDelaFeature.Toolbar]);
    case KakDelaFeature.Table:
      return table(editor, config as KakDelaFeatureConfig[KakDelaFeature.Table]);
    case KakDelaFeature.TopBar:
      return topBar(editor, config as KakDelaFeatureConfig[KakDelaFeature.TopBar]);
  }
}
