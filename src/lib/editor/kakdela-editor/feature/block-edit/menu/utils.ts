import type { LucideIcon } from "lucide-react";
import type { Ctx } from "@milkdown/kit/ctx";

export type SlashMenuItem = {
  label: string;
  icon: LucideIcon;
  kind?: "transform" | "insert" | "inline";
  isPremium?: () => boolean;
  onRun?: (ctx: Ctx, blockPosition?: number, invocation?: "slash" | "button") => void;
};
