import { editorText } from "@/i18n";
import type { Ctx } from "@milkdown/kit/ctx";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import { inlineCodeSchema, toggleInlineCodeCommand } from "@milkdown/kit/preset/commonmark";
import { closeHistory } from "@milkdown/kit/prose/history";
import {
  AudioLines,
  CheckSquare2,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  ImageIcon,
  List,
  ListOrdered,
  Minus,
  PanelTop,
  Paperclip,
  Pilcrow,
  Quote,
  Table2,
  type LucideIcon,
} from "lucide-react";

import {
  runBlockInsert,
  runBlockTransform,
  blockInsertLabels,
  blockTransformLabels,
  type BlockInsertType,
  type BlockTransformType,
} from "../../../commands/block";
import { getKakDelaFeatures } from "../../../core/slice";
import { KakDelaFeature } from "../../../feature";
import { GroupBuilder, type MenuItemGroup } from "../../../utils/group-builder";
import type { BlockEditFeatureConfig } from "../index";
import type { SlashMenuItem } from "./utils";
import { getSlashMenuFilter } from "./prepare";

type TransformItem = {
  key: string;
  type: BlockTransformType;
  icon: LucideIcon;
};

const textItems: TransformItem[] = [
  { key: "text", type: "paragraph", icon: Pilcrow },
  { key: "h1", type: "heading-1", icon: Heading1 },
  { key: "h2", type: "heading-2", icon: Heading2 },
  { key: "h3", type: "heading-3", icon: Heading3 },
  { key: "quote", type: "blockquote", icon: Quote },
  { key: "callout", type: "callout", icon: PanelTop },
];

const listItems: TransformItem[] = [
  { key: "bullet-list", type: "bullet-list", icon: List },
  { key: "ordered-list", type: "ordered-list", icon: ListOrdered },
  { key: "task-list", type: "task-list", icon: CheckSquare2 },
];

function addTransformItems(group: ReturnType<GroupBuilder<SlashMenuItem>["addGroup"]>, items: TransformItem[]) {
  for (const item of items) {
    group.addItem(item.key, {
      label: blockTransformLabels[item.type],
      icon: item.icon,
      kind: "transform",
      onRun: (ctx: Ctx, blockPosition?: number) => runBlockTransform(ctx, item.type, true, blockPosition),
    });
  }
}

function addInsertItem(
  group: ReturnType<GroupBuilder<SlashMenuItem>["addGroup"]>,
  key: string,
  type: BlockInsertType,
  icon: LucideIcon,
) {
  group.addItem(key, {
    label: blockInsertLabels[type],
    icon,
    kind: "insert",
    onRun: (ctx: Ctx, blockPosition?: number) => runBlockInsert(ctx, type, true, blockPosition),
  });
}

/** The original + menu is the canonical model for every insertion entry point. */
export function getGroups(filter?: string, config?: BlockEditFeatureConfig, ctx?: Ctx) {
  const features = ctx && getKakDelaFeatures(ctx).get();
  const builder = new GroupBuilder<SlashMenuItem>();

  const textGroup = builder.addGroup("text", editorText("Текст"));
  addTransformItems(
    textGroup,
    config?.showHeading1 === false ? textItems.filter((item) => item.key !== "h1") : textItems,
  );

  const listGroup = builder.addGroup("list", editorText("Списки"));
  addTransformItems(
    listGroup,
    config?.showTaskList === false ? listItems.filter((item) => item.key !== "task-list") : listItems,
  );

  const advancedGroup = builder.addGroup("advanced", editorText("Дополнительно"));
  addInsertItem(advancedGroup, "divider", "divider", Minus);
  addInsertItem(advancedGroup, "code", "code", Code2);
  if (features?.includes(KakDelaFeature.Table)) {
    addInsertItem(advancedGroup, "table", "table", Table2);
  }
  if (features?.includes(KakDelaFeature.ImageBlock)) {
    advancedGroup.addItem("image", {
      label: blockInsertLabels.image,
      icon: ImageIcon,
      kind: "insert",
      isPremium: () => config?.canCreateImage?.() === false,
      onRun: (ctx: Ctx, blockPosition?: number) => {
        if (config?.canCreateImage?.() === false) {
          config.onImageEntitlementRequired?.();
          return;
        }
        runBlockInsert(ctx, "image", true, blockPosition);
      },
    });
  }

  config?.buildMenu?.(builder);
  if (features?.includes(KakDelaFeature.Audio)) {
    advancedGroup.addItem("audio", {
      label: editorText("Аудио"),
      icon: AudioLines,
      kind: "insert",
      isPremium: () => config?.canCreateAudio?.() === false,
      onRun: (ctx: Ctx, blockPosition?: number) => {
        if (config?.canCreateAudio?.() === false) {
          config.onAudioEntitlementRequired?.();
          return;
        }
        runBlockInsert(ctx, "audio", true, blockPosition);
      },
    });
  }
  if (features?.includes(KakDelaFeature.NoteFile)) addInsertItem(advancedGroup, "file", "file", Paperclip);
  advancedGroup.addItem("inline-code", {
    label: editorText("Строчный код"),
    icon: Code2,
    kind: "inline",
    onRun: (ctx: Ctx, _position?: number, invocation?: "slash" | "button") => {
      const view = ctx.get(editorViewCtx);
      if (invocation === "slash" && getSlashMenuFilter(view.state) !== null) {
        const { $from } = view.state.selection;
        view.dispatch(closeHistory(view.state.tr.delete($from.start(), $from.end())));
      }
      if (!view.state.selection.empty) {
        ctx.get(commandsCtx).call(toggleInlineCodeCommand.key);
        return;
      }
      const mark = inlineCodeSchema.type(ctx);
      const marks = view.state.storedMarks ?? view.state.selection.$from.marks();
      view.dispatch(
        mark.isInSet(marks) ? view.state.tr.removeStoredMark(mark) : view.state.tr.addStoredMark(mark.create()),
      );
    },
  });
  let groups = builder.build();
  if (filter) {
    const normalizedFilter = filter.toLocaleLowerCase("ru");
    groups = groups
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.label.toLocaleLowerCase("ru").includes(normalizedFilter) ||
            (item.key === "audio" && "audio".includes(normalizedFilter)) ||
            (item.key === "file" && "file".includes(normalizedFilter)),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }

  const items = groups.flatMap((group) => group.items);
  items.forEach((item, index) => Object.assign(item, { index }));
  groups.reduce((start, group) => {
    const end = start + group.items.length;
    Object.assign(group, { range: [start, end] });
    return end;
  }, 0);

  return {
    groups: groups as MenuItemGroup<SlashMenuItem>[],
    size: items.length,
  };
}
