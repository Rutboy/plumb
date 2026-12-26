import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLanguage } from "@/i18n";
import type { ChatDocumentDTO, ChatRun } from "@/lib/client/ai-chat";
import { documentDescription } from "./chat-documents";
import { ChatMessage } from "./chat-message";

vi.mock("./chat-session", () => ({ useChatSession: () => ({}) }));
afterEach(cleanup);

it.each([
  ["TIMEOUT", "Время ожидания истекло", "Request timed out"],
  ["UNAVAILABLE", "Ошибка соединения", "Connection error"],
  ["MEDIA", "Проверьте формат", "format"],
  ["CANCELLED", "Запрос отменён", "Request cancelled"],
])("keeps the cause %s visible with the uncertain charge warning", (error, ru, en) => {
  const row: ChatRun = {
    turn: "turn",
    run: "run",
    answerId: "reply",
    text: "Transcribe",
    cursor: 1,
    web: false,
    answer: "",
    sources: [],
    status: "failed",
    error,
    mediaRun: true,
    uncertain: true,
  };
  for (const language of ["ru", "en"] as const) {
    setLanguage(language);
    const view = render(<ChatMessage row={row} selectionActive={false} settings={() => {}} />);
    const feedback = screen.getByRole("status");
    expect(feedback).toHaveTextContent(language === "ru" ? ru : en);
    expect(feedback).toHaveTextContent(language === "ru" ? "списать средства" : "charged");
    view.unmount();
  }
});

it("distinguishes preparation timeouts, interruptions and unreadable media", () => {
  setLanguage("en");
  const file: ChatDocumentDTO = {
    id: "audio",
    name: "test.wav",
    format: "WAV",
    version: "1",
    status: "FAILED",
    byteSize: 64,
    media: true,
  };
  const describe = (errorCode: string) => documentDescription({ ...file, errorCode });
  expect(describe("TIMEOUT")).toContain("timed out");
  expect(describe("INTERRUPTED")).toContain("interrupted");
  expect(describe("MEDIA")).toContain("audio track");
});
