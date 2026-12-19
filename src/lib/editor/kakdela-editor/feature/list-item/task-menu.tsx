"use client";

import { editorText } from "@/i18n";
import { useRef } from "react";
import { CalendarDays, MoreHorizontal, Repeat2, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { EditorTaskAction, EditorTaskTarget } from "./tasks";

export function TaskItemMenu({
  task,
  sourceKind,
  onAction,
  onActiveChange,
}: {
  task: EditorTaskTarget;
  sourceKind?: "JOURNAL" | "REGULAR";
  onAction(action: EditorTaskAction): void;
  onActiveChange(active: boolean, reason: "open" | "hover" | "focus"): void;
}) {
  const pointerDismissed = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) pointerDismissed.current = false;
        onActiveChange(open, "open");
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon"
          className="kakdela-task-menu-button"
          aria-label={editorText("Действия задачи")}
          aria-description={task.text || editorText("Задача без текста")}
          onPointerEnter={() => onActiveChange(true, "hover")}
          onPointerLeave={() => onActiveChange(false, "hover")}
          onFocus={() => onActiveChange(true, "focus")}
          onBlur={() => onActiveChange(false, "focus")}
        >
          <MoreHorizontal aria-hidden="true" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="kakdela-task-menu w-60 max-w-[calc(100vw-24px)]"
        align="end"
        sideOffset={6}
        collisionPadding={12}
        onPointerDownOutside={(event) => {
          if (event.target instanceof Node && trigger.current?.contains(event.target)) return;
          pointerDismissed.current = true;
          onActiveChange(false, "hover");
          onActiveChange(false, "focus");
        }}
        onCloseAutoFocus={(event) => {
          // A modal dropdown consumes the first outside click. Its default
          // focus restoration would focus the trigger again and re-highlight
          // the task until a second click. Keep restoration for Escape/actions.
          if (pointerDismissed.current) event.preventDefault();
        }}
      >
        <DropdownMenuItem onSelect={() => onAction("schedule")}>
          <CalendarDays aria-hidden="true" />
          <span>{sourceKind === "JOURNAL" ? editorText("Перенести") : editorText("Запланировать")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={task.status !== "OPEN"} onSelect={() => onAction("recurrence")}>
          <Repeat2 aria-hidden="true" />
          {editorText("Повторять")}
        </DropdownMenuItem>
        {task.status === "CANCELED" ? (
          <DropdownMenuItem onSelect={() => onAction("reopen")}>
            <Undo2 aria-hidden="true" />
            {editorText("Открыть снова")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={() => onAction("cancel")}>
            <X aria-hidden="true" />
            {editorText("Отменить задачу")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
