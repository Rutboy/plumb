import type { Ctx } from "@milkdown/kit/ctx";
import type { Selection } from "@milkdown/kit/prose/state";

import { editorCtx, EditorStatus } from "@milkdown/kit/core";
import { Fragment, type MouseEvent, type PointerEvent } from "react";
import clsx from "clsx";

import type { ToolbarFeatureConfig } from ".";

import { EditorIcon } from "../../utils/icon";
import { getGroups, type ToolbarItem } from "./config";

type ToolbarProps = {
  ctx: Ctx;
  hide: () => void;
  show: boolean;
  selection: Selection;
  config?: ToolbarFeatureConfig;
};

export function Toolbar({
  ctx,
  config,
  selection,
  show,
}: ToolbarProps) {
  // These controlled props make every PluginView update observable by React.
  void selection;
  void show;

  const runOnPointerDown = (fn?: (editorContext: Ctx) => void) => (
    event: PointerEvent<HTMLButtonElement>,
  ) => {
    event.preventDefault();
    fn?.(ctx);
  };
  const runOnKeyboardClick = (fn?: (editorContext: Ctx) => void) => (
    event: MouseEvent<HTMLButtonElement>,
  ) => {
    // Pointer activation already ran on pointerdown. Native keyboard activation
    // emits a click with detail 0 and must remain available.
    if (event.detail !== 0) return;
    event.preventDefault();
    fn?.(ctx);
  };
  const checkActive = (checker: ToolbarItem["active"]) => {
    if (ctx.get(editorCtx).status !== EditorStatus.Created) return false;
    return checker(ctx);
  };
  const tooltipFor = (item: ToolbarItem) => {
    if (!item.label) return undefined;
    return item.shortcut ? `${item.label} (${item.shortcut})` : item.label;
  };

  return getGroups(config, ctx).map((group, groupIndex) => (
    <Fragment key={group.key}>
      {groupIndex > 0 && <div className="divider" />}
      {group.items.map((item) => {
        const active = checkActive(item.active);
        return (
          <button
            key={item.key}
            type="button"
            className={clsx("toolbar-item", active && "active")}
            data-toolbar-item={item.key}
            title={tooltipFor(item)}
            aria-label={item.label}
            aria-keyshortcuts={item.ariaKeyshortcuts}
            aria-pressed={active}
            onPointerDown={runOnPointerDown(item.onRun)}
            onClick={runOnKeyboardClick(item.onRun)}
          >
            <EditorIcon icon={item.icon} />
          </button>
        );
      })}
    </Fragment>
  ));
}
