import { editorText } from "@/i18n";
import { toggleLinkCommand } from "../link-tooltip/state";
import { commandsCtx, editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import type { MarkType } from "@milkdown/kit/prose/model";
import { redo, redoDepth, undo, undoDepth } from "@milkdown/kit/prose/history";
import { TextSelection } from "@milkdown/kit/prose/state";
import {
  Bold,
  CheckSquare2,
  ChevronDown,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Highlighter,
  Italic,
  Link,
  List,
  ListOrdered,
  Pilcrow,
  Plus,
  Ellipsis,
  PanelTop,
  Quote,
  Redo2,
  Strikethrough,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import {
  emphasisSchema,
  isMarkSelectedCommand,
  linkSchema,
  strongSchema,
  toggleEmphasisCommand,
  toggleStrongCommand,
} from "@milkdown/kit/preset/commonmark";
import { strikethroughSchema, toggleStrikethroughCommand } from "@milkdown/kit/preset/gfm";

import { markerSchema, toggleMarkerCommand } from "../../marker";

import {
  blockTransformLabels,
  getCurrentBlockTransformType,
  runBlockTransform,
  type BlockTransformType,
} from "../../commands/block";
import { Sparkles } from "lucide-react";
import { getAIComposerAPI } from "../ai/composer";
import { getKakDelaFeatures } from "../../core/slice";
import { KakDelaFeature } from "../../feature";
import { GroupBuilder } from "../../utils/group-builder";
import { menuAPI } from "../block-edit/menu";
import type { TopBarFeatureConfig } from ".";

export interface TopBarSelectorOption {
  label: string;
  icon: LucideIcon;
  onSelect: (ctx: Ctx) => void;
}

export interface TopBarSelector {
  label: string;
  options: TopBarSelectorOption[];
  activeLabel: (ctx: Ctx) => string;
  activeIcon: (ctx: Ctx) => LucideIcon;
  chevronIcon?: LucideIcon;
}

export type TopBarItem = {
  active: (ctx: Ctx) => boolean;
  disabled?: (ctx: Ctx) => boolean;
  icon: LucideIcon;
  isToggle?: boolean;
  label: string;
  selector?: TopBarSelector;
};

export type HeadingOption = {
  label: string;
  level: number | null;
};

const transformTypes = [
  "paragraph",
  "heading-1",
  "heading-2",
  "heading-3",
  "blockquote",
  "callout",
  "bullet-list",
  "ordered-list",
  "task-list",
] as const satisfies readonly BlockTransformType[];

const transformIcons: Record<BlockTransformType, LucideIcon> = {
  paragraph: Pilcrow,
  "heading-1": Heading1,
  "heading-2": Heading2,
  "heading-3": Heading3,
  "heading-4": Heading4,
  "heading-5": Heading5,
  "heading-6": Heading6,
  blockquote: Quote,
  callout: PanelTop,
  "bullet-list": List,
  "ordered-list": ListOrdered,
  "task-list": CheckSquare2,
};

function isMarkActive(ctx: Ctx, markType: MarkType): boolean {
  const commands = ctx.get(commandsCtx);
  if (commands.call(isMarkSelectedCommand.key, markType)) return true;

  const { state } = ctx.get(editorViewCtx);
  if (state.storedMarks?.some((mark) => mark.type === markType)) return true;
  if (state.selection instanceof TextSelection) {
    return Boolean(state.selection.$cursor?.marks().some((mark) => mark.type === markType));
  }
  return false;
}

function headingSelector(config?: TopBarFeatureConfig): TopBarItem {
  const configuredLabels = new Map(config?.headingOptions?.map(({ label, level }) => [level, label]));
  const labelFor = (type: BlockTransformType) => {
    if (type === "paragraph") return configuredLabels.get(null) ?? blockTransformLabels[type];
    if (type.startsWith("heading-")) {
      return configuredLabels.get(Number(type.slice(-1))) ?? blockTransformLabels[type];
    }
    return blockTransformLabels[type];
  };

  return {
    icon: Pilcrow,
    label: editorText("Тип блока"),
    active: () => false,
    selector: {
      label: editorText("Тип блока"),
      chevronIcon: config?.chevronDownIcon ?? ChevronDown,
      activeIcon: (ctx) => {
        const current = getCurrentBlockTransformType(ctx);
        return current ? transformIcons[current] : Ellipsis;
      },
      activeLabel: (ctx) => {
        const current = getCurrentBlockTransformType(ctx);
        return current ? labelFor(current) : editorText("Тип блока");
      },
      options: transformTypes
        .filter(
          (type) =>
            (config?.showHeading1 !== false || type !== "heading-1") &&
            (config?.showTaskList !== false || type !== "task-list"),
        )
        .map((type) => ({
          label: labelFor(type),
          icon: transformIcons[type],
          onSelect: (ctx) => runBlockTransform(ctx, type),
        })),
    },
  };
}

/** Mobile controls use the same document commands as slash and desktop UI. */
export function getGroups(config?: TopBarFeatureConfig, ctx?: Ctx, onBlockMenuOpenChange?: (open: boolean) => void) {
  const features = ctx && getKakDelaFeatures(ctx).get();
  const builder = new GroupBuilder<TopBarItem>();
  if (features?.includes(KakDelaFeature.AI)) {
    builder.addGroup("ai", editorText("ИИ")).addItem("ai", {
      icon: config?.aiIcon ?? Sparkles,
      label: editorText("ИИ"),
      active: () => false,
      onRun: (ctx) => {
        getAIComposerAPI(ctx).show();
      },
    });
  }
  builder
    .addGroup("history", editorText("История редактирования"))
    .addItem("undo", {
      icon: Undo2,
      label: editorText("Отменить действие"),
      active: () => false,
      disabled: (ctx) => undoDepth(ctx.get(editorViewCtx).state) === 0,
      onRun: (ctx) => {
        const view = ctx.get(editorViewCtx);
        undo(view.state, view.dispatch);
      },
    })
    .addItem("redo", {
      icon: Redo2,
      label: editorText("Повторить действие"),
      active: () => false,
      disabled: (ctx) => redoDepth(ctx.get(editorViewCtx).state) === 0,
      onRun: (ctx) => {
        const view = ctx.get(editorViewCtx);
        redo(view.state, view.dispatch);
      },
    });
  builder.addGroup("heading", editorText("Тип блока")).addItem("heading-selector", headingSelector(config));

  builder
    .addGroup("formatting", editorText("Форматирование"))
    .addItem("bold", {
      icon: config?.boldIcon ?? Bold,
      isToggle: true,
      label: editorText("Жирный"),
      active: (ctx) => isMarkActive(ctx, strongSchema.type(ctx)),
      onRun: (ctx) => {
        ctx.get(commandsCtx).call(toggleStrongCommand.key);
      },
    })
    .addItem("italic", {
      icon: config?.italicIcon ?? Italic,
      isToggle: true,
      label: editorText("Курсив"),
      active: (ctx) => isMarkActive(ctx, emphasisSchema.type(ctx)),
      onRun: (ctx) => {
        ctx.get(commandsCtx).call(toggleEmphasisCommand.key);
      },
    })
    .addItem("strikethrough", {
      icon: config?.strikethroughIcon ?? Strikethrough,
      isToggle: true,
      label: editorText("Зачёркнутый"),
      active: (ctx) => isMarkActive(ctx, strikethroughSchema.type(ctx)),
      onRun: (ctx) => {
        ctx.get(commandsCtx).call(toggleStrikethroughCommand.key);
      },
    })
    .addItem("marker", {
      icon: config?.markerIcon ?? Highlighter,
      isToggle: true,
      label: editorText("Маркер"),
      active: (ctx) => isMarkActive(ctx, markerSchema.type(ctx)),
      onRun: (ctx) => {
        ctx.get(commandsCtx).call(toggleMarkerCommand.key);
      },
    });

  const insertGroup = builder.addGroup("insert", editorText("Вставка"));
  insertGroup.addItem("link", {
    icon: config?.linkIcon ?? Link,
    isToggle: true,
    label: editorText("Ссылка"),
    active: (ctx) => isMarkActive(ctx, linkSchema.type(ctx)),
    onRun: (ctx) => {
      const view = ctx.get(editorViewCtx);
      const { selection, storedMarks } = view.state;
      const link = linkSchema.type(ctx);
      const marks = storedMarks ?? selection.$from.marks();
      if (selection.empty && isMarkActive(ctx, link)) {
        config?.onCancelEmptyLinkInsertion?.();
        view.dispatch(view.state.tr.removeStoredMark(link));
        return;
      }
      if (selection.empty && !link.isInSet(marks)) {
        config?.onEmptyLinkInsertion?.(selection.from);
      } else {
        config?.onCancelEmptyLinkInsertion?.();
      }
      ctx.get(commandsCtx).call(toggleLinkCommand.key);
    },
  });
  if (features?.includes(KakDelaFeature.BlockEdit)) {
    insertGroup.addItem("add-block", {
      icon: Plus,
      label: editorText("Добавить блок"),
      active: () => false,
      onRun: (ctx) => {
        const view = ctx.get(editorViewCtx);
        const anchor = view.dom.parentElement?.querySelector<HTMLElement>('[data-top-bar-action="add-block"]');
        if (anchor) ctx.get(menuAPI.key).showAtSelection(anchor, onBlockMenuOpenChange);
      },
    });
  }

  config?.buildTopBar?.(builder);
  return builder.build();
}
