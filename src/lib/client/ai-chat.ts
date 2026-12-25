import type { Proposal } from "@/components/chat/actions/types";
export type ChatAction = Proposal & {
  revision: string;
  target: string;
  day?: string;
  anchor?: string;
  taskId?: string;
  movedTo?: string;
};
export type Policy = "ASK" | "AUTO";
export type ActionCommand =
  | { operation: "APPLY" | "REJECT" | "UNDO" | "CHECK" }
  | { operation: "REVISE"; spaceId: string; folderId: string | null; title: string };
export const CHAT_MAX_MESSAGE_CHARS = 100_000;
export type ChatConversationDTO = { id: string; title: string; updatedAt: string };
export type WebSource = { url: string; title: string; accessedAt: string };
export type LocalSource = {
  kind: "task" | "note" | "journal" | "meeting" | "folder" | "board" | "space" | "aggregate";
  id: string | null;
  title: string;
  spaceId: string | null;
  url?: undefined;
};
export type ChatCitationDTO =
  | (WebSource & { kind: "web-page"; id: string; inline: boolean })
  | (Omit<LocalSource, "id"> & { id: string; inline: boolean; run: string; index: number });
export type ChatTarget = {
  spaceId: string;
  folder?: string;
  note?: string;
  day?: string;
  task?: string;
  meeting?: string;
  start?: string;
  allDay?: number;
};
export type ChatRun = {
  turn: string;
  run: string;
  answerId: string;
  text: string;
  answer: string;
  cursor: number;
  status: "pending" | "streaming" | "searching" | "stopped" | "interrupted" | "completed" | "failed";
  error: string | null;
  sources: (WebSource | LocalSource)[];
  activity?: string;
  actions?: ChatAction[];
  web: boolean;
};
export type ChatPageDTO = {
  mode?: Policy;
  epoch?: number;
  scope?: string;
  revision?: number;
  title: string;
  draft: string;
  web: boolean;
  rows: ChatRun[];
};
export type ChatCommand =
  | { kind: "policy"; id: string; epoch: number; mode: Policy }
  | { kind: "action"; id: string; revision: string; command: ActionCommand }
  | { kind: "history"; query: string; offset: number }
  | { kind: "progress"; id: string }
  | { kind: "read"; id?: string; before?: number }
  | { kind: "draft"; id?: string; text: string }
  | { kind: "rename"; id: string; title: string }
  | { kind: "delete"; id: string }
  | { kind: "web"; enabled: boolean }
  | { kind: "preference" }
  | { kind: "prepare" }
  | { kind: "scope"; id: string; scope: string; revision: number }
  | { kind: "source"; run: string; index: number }
  | { kind: "stop" | "lookup"; run: string }
  | {
      kind: "send";
      id?: string;
      run: string;
      text: string;
      after?: string;
      web: boolean;
      retry: boolean;
      scope: string;
      revision: number;
      zone: string;
      today: string;
      mode: Policy;
      epoch: number;
    };
export type ChatResult<C extends ChatCommand> = C extends { kind: "action" }
  ? ChatAction[]
  : C extends { kind: "source" }
    ? ChatTarget
    : C extends { kind: "preference" }
      ? boolean
      : C extends { kind: "progress" }
        ? ChatRun
        : C extends { kind: "read" }
          ? ChatPageDTO
          : C extends { kind: "history" }
            ? ChatConversationDTO[]
            : C extends { kind: "lookup" }
              ? string | null
              : C extends { kind: "prepare" | "send" }
                ? string
                : void;
export function isActive(row?: ChatRun) {
  return !!row && ["pending", "streaming", "searching"].includes(row.status);
}
