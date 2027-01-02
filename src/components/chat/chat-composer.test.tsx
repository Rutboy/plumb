import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatComposer } from "./chat-composer";
import { setLanguage } from "@/i18n";
import type { ChatController } from "./use-chat-controller";
import { ChatWebSearchBanner } from "./web-search-banner";
import { chatRequest } from "@/platform";

vi.mock("@/platform", () => ({ local: { onDrop: async () => () => {} }, chatRequest: vi.fn() }));
vi.mock("./use-chat-speech", () => ({
  useChatSpeech: () => ({ input: { current: null }, active: false, speech: { state: { phase: "idle" } } }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function controller() {
  setLanguage("ru");
  return {
    documents: { documents: [] },
    spaces: [],
    scope: "ALL_SPACES",
    mode: "ASK",
    draft: "test",
    messages: [],
    send: vi.fn(),
    stop: vi.fn(),
    checkCurrentState: vi.fn(),
  } as unknown as ChatController;
}

it("preserves Shift+Enter, coarse input and IME, and sends a desktop follow-up", () => {
  const chat = controller();
  const fine = vi.fn().mockReturnValue({ matches: true });
  vi.stubGlobal("matchMedia", fine);
  const view = render(<ChatComposer chat={chat} />);
  const input = screen.getByRole("textbox", { name: "Сообщение для ИИ" });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fine.mockReturnValueOnce({ matches: false });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chat.send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chat.send).toHaveBeenCalledOnce();
  chat.active = { durable: true } as ChatController["active"];
  chat.draft = "";
  view.rerender(<ChatComposer chat={chat} />);
  fireEvent.click(screen.getByRole("button", { name: "Остановить генерацию" }));
  expect(chat.stop).toHaveBeenCalledOnce();
  chat.draft = " ";
  view.rerender(<ChatComposer chat={chat} />);
  expect(screen.getByRole("button", { name: "Отправить сообщение" })).toBeDisabled();
  chat.draft = "more";
  view.rerender(<ChatComposer chat={chat} />);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(chat.send).toHaveBeenCalledTimes(2);
});
it("checks an uncertain admission without resending the draft", () => {
  const chat = controller();
  chat.error = "UNKNOWN";
  chat.busy = true;
  render(<ChatComposer chat={chat} />);
  fireEvent.click(screen.getByRole("button", { name: "Проверить ответ" }));
  expect(chat.checkCurrentState).toHaveBeenCalledOnce();
  expect(chat.send).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox")).toHaveValue("test");
});
it("retains a transcript and offers text settings when the credential store is unavailable", () => {
  const chat = controller();
  chat.error = "CREDENTIALS";
  render(<ChatComposer chat={chat} />);
  expect(screen.getByRole("button", { name: "Открыть настройки ИИ" })).toBeVisible();
  expect(screen.getByText("Не удалось открыть хранилище ключей.")).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("test");
  expect(screen.queryByText("Распознавай речь без интернета")).toBeNull();
});
it("retries dismissal without enabling search or resubmitting the previous question", async () => {
  setLanguage("en");
  vi.mocked(chatRequest).mockRejectedValueOnce(Error()).mockResolvedValueOnce(null);
  render(
    <div>
      <ChatWebSearchBanner />
      <div className="chat-composer-column" data-testid="composer" />
    </div>,
  );
  const close = screen.getByRole("button", { name: /Don't show/ });
  fireEvent.click(close);
  expect(await screen.findByRole("alert")).toBeVisible();
  fireEvent.click(close);
  await waitFor(() => expect(screen.getByTestId("composer")).toHaveFocus());
  expect(vi.mocked(chatRequest).mock.calls).toEqual([[{ kind: "dismissWeb" }], [{ kind: "dismissWeb" }]]);
});
