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
  revision?: number | string;
  kind: "memory" | "document" | "task" | "note" | "journal" | "meeting" | "folder" | "board" | "space" | "aggregate";
  id: string | null;
  title: string;
  spaceId: string | null;
  url?: undefined;
};
export type ChatCitationDTO =
  | (WebSource & { kind: "web-page"; id: string; inline: boolean })
  | (Omit<LocalSource, "id"> & { id: string; inline: boolean; run: string; index: number });
export type MemorySummary = { enabled: boolean; empty: boolean; generation: number; stamp: string; restored: boolean };
export type MemoryCommand =
  | { action: "read" }
  | { action: "check"; id: string }
  | { action: "clear"; id: string; stamp: string }
  | { action: "toggle"; id: string; stamp: string; enabled: boolean };
export type MemoryResponse = {
  summary: MemorySummary;
  receipt?: { status: "SUCCEEDED" | "FAILED" | "PENDING" | "UNKNOWN" };
};
export type ChatTarget = {
  memory?: { text: string; attributes: Record<string, string>; preference: string | null; updated: number };
  file?: string;
  spaceId: string;
  folder?: string;
  note?: string;
  day?: string;
  task?: string;
  meeting?: string;
  computed?: boolean;
  start?: string;
  allDay?: number;
};
export type ChatDocumentDTO = {
  followup?: number;
  id: string;
  name: string;
  format: string;
  version: string;
  byteSize: number;
  media: boolean;
  status: "READY" | "PROCESSING" | "FAILED";
  errorCode?: string;
  canDownload?: boolean;
  generated?: boolean;
};
export type FileAction =
  | { operation: "list" }
  | { operation: "add"; ticket?: string }
  | { operation: "remove" | "retry" | "check" | "download"; file: string };
export type ChatRun = {
  calendarAccessNotice?: boolean;
  documents?: ChatDocumentDTO[];
  generated?: ChatDocumentDTO[];
  followups?: string[];
  durable?: boolean;
  mediaRun?: boolean;
  uncertain?: boolean;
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
  webBlocked?: boolean;
};
export type ChatPageDTO = {
  documents?: ChatDocumentDTO[];
  mode?: Policy;
  epoch?: number;
  scope?: string;
  revision?: number;
  title: string;
  draft: string;
  web: boolean;
  webDismissed?: boolean;
  rows: ChatRun[];
};
export type ChatCommand =
  | { kind: "memory"; input: MemoryCommand }
  | { kind: "recovery"; id: string }
  | { kind: "files"; id?: string; action: FileAction }
  | { kind: "followup"; run: string; id: string; text: string; files: { id: string; version: string }[] }
  | { kind: "policy"; id: string; epoch: number; mode: Policy }
  | { kind: "action"; id: string; revision: string; command: ActionCommand }
  | { kind: "history"; query: string; offset: number }
  | { kind: "progress"; id: string }
  | { kind: "read"; id?: string; before?: number }
  | { kind: "draft"; id?: string; text: string }
  | { kind: "rename"; id: string; title: string }
  | { kind: "delete"; id: string }
  | { kind: "web"; enabled: boolean }
  | { kind: "dismissWeb" }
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
      files?: Pick<ChatDocumentDTO, "id" | "version">[];
      scope: string;
      revision: number;
      zone: string;
      today: string;
      mode: Policy;
      epoch: number;
    };
export type ChatResult<C extends ChatCommand> = C extends { kind: "memory" }
  ? MemoryResponse
  : C extends { kind: "recovery" }
    ? ChatRun | null
    : C extends { kind: "files"; action: { operation: "check" | "download" } }
      ? ChatDocumentDTO
      : C extends { kind: "files" }
        ? ChatDocumentDTO[]
        : C extends { kind: "action" }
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

// Only exact recovery commands are interpreted locally. Content analysis is
// always delegated to the model's typed tool selection.
export function recoveryCommand(text: string) {
  const key = text
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .trim();
  if (
    [
      "проверьте ответ",
      "проверь ответ",
      "покажите сохранённый ответ",
      "покажи сохранённый ответ",
      "покажите сохраненный ответ",
      "покажи сохраненный ответ",
      "check the answer",
      "show the saved answer",
      "show saved answer",
    ].includes(key)
  )
    return "read";
  if (["повторите запрос", "повтори запрос", "retry request", "retry the request"].includes(key)) return "retry";
  return null;
}
