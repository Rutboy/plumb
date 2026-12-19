import { commandsCtx } from "@milkdown/kit/core";
import { browser } from "@milkdown/kit/prose";
import type { Ctx } from "@milkdown/kit/ctx";
import type { Command } from "@milkdown/kit/prose/state";
import { $useKeymap } from "@milkdown/kit/utils";

import { toggleMarkerCommand } from "../marker";
import { toggleCurrentTaskCommand } from "../feature/list-item/toggle-task";
import { transformCurrentBlockCommand, type BlockTransformType } from "./block";
import { moveSelectedBlocks } from "../feature/block-edit/block-actions";

// An alternate platform can be injected in command tests. Production keeps
// the canonical Mod spelling: Milkdown chains handlers by the literal key
// before ProseMirror normalizes it. Ctrl-Enter would overwrite Mod-Enter,
// losing the existing table-exit handler even when ToggleTask returns false.
export function createEditorKeymap(mac = browser.mac, allowHeading1 = true) {
  const mod = mac === browser.mac ? "Mod" : mac ? "Meta" : "Ctrl";
  const blockModifiers = `${mod}-${mac ? "Alt" : "Shift"}`;
  const focused =
    (command: (ctx: Ctx) => Command) =>
    (ctx: Ctx): Command =>
    (state, dispatch, view) => {
      if (!view?.editable || !view.hasFocus()) return false;
      return command(ctx)(state, dispatch, view);
    };
  const transform = (digit: number, type: BlockTransformType) => ({
    shortcuts: `${blockModifiers}-${digit}`,
    priority: 100,
    command: focused((ctx) => () => {
      ctx.get(commandsCtx).call(transformCurrentBlockCommand.key, { type });
      // Unsupported contexts are a no-op, not a fallback to upstream conversion.
      return true;
    }),
  });
  const move = (direction: "up" | "down") => ({
    shortcuts: `${mod}-Shift-Arrow${direction === "up" ? "Up" : "Down"}`,
    priority: 100,
    command: focused(() => (_state, _dispatch, view) => {
      if (view && !view.composing) moveSelectedBlocks(view, direction);
      return true;
    }),
  });
  return $useKeymap("kakDelaEditing", {
    ToggleTask: {
      shortcuts: `${mod}-Enter`,
      priority: 100,
      command: focused((ctx) => () => ctx.get(commandsCtx).call(toggleCurrentTaskCommand.key)),
    },
    Heading1: allowHeading1
      ? transform(1, "heading-1")
      : {
          shortcuts: `${blockModifiers}-1`,
          priority: 100,
          command: focused(() => () => true),
        },
    Heading2: transform(2, "heading-2"),
    Heading3: transform(3, "heading-3"),
    TaskList: transform(4, "task-list"),
    BulletList: transform(5, "bullet-list"),
    OrderedList: transform(6, "ordered-list"),
    ToggleMarker: {
      shortcuts: `${mod}-Shift-h`,
      command: focused((ctx) => () => ctx.get(commandsCtx).call(toggleMarkerCommand.key)),
    },
    MoveUp: move("up"),
    MoveDown: move("down"),
  });
}

export const editorKeymap = createEditorKeymap();
