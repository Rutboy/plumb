export const CHAT_MAX_MESSAGE_CHARS = 100_000;
export type ChatConversationDTO = { id: string; title: string; updatedAt: string };
export type WebSource = { url: string; title: string; accessedAt: string };
export type ChatCitationDTO = WebSource & { kind: "web-page"; id: string; inline: boolean };
export type ChatRun = {
  turn: string;
  run: string;
  answerId: string;
  text: string;
  answer: string;
  cursor: number;
  status: "pending" | "streaming" | "searching" | "stopped" | "interrupted" | "completed" | "failed";
  error: string | null;
  sources: WebSource[];
  web: boolean;
};
export type ChatPageDTO = { title: string; draft: string; web: boolean; rows: ChatRun[] };
export type ChatCommand =
  | { kind: "history"; query: string; offset: number }
  | { kind: "progress"; id: string }
  | { kind: "read"; id?: string; before?: number }
  | { kind: "draft"; id?: string; text: string }
  | { kind: "rename"; id: string; title: string }
  | { kind: "delete"; id: string }
  | { kind: "web"; enabled: boolean }
  | { kind: "preference" }
  | { kind: "prepare" }
  | { kind: "stop" | "lookup"; run: string }
  | { kind: "send"; id?: string; run: string; text: string; after?: string; web: boolean; retry: boolean };
export type ChatResult<C extends ChatCommand> = C extends { kind: "preference" }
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
