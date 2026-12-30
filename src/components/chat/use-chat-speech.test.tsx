import { setLanguage } from "@/i18n";
setLanguage("ru");
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatController } from "./use-chat-controller";
import { useChatSpeech } from "./use-chat-speech";

const capture = vi.hoisted(() => ({
  callback: vi.fn<(text: string, destination: string) => void>(),
  cancel: vi.fn(),
  phase: "idle",
}));
vi.mock("@/components/ai/speech/use-speech-recorder", () => ({
  useSpeechRecorder: (_: unknown, callback: typeof capture.callback) => {
    capture.callback = callback;
    return { state: { phase: capture.phase }, start: vi.fn(), cancel: capture.cancel };
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  capture.phase = "idle";
});
function controller() {
  return {
    draft: "",
    conversationId: "one",
    accountId: "account:one",
    scope: "space",
    spaces: [{ id: "space" }],
    documents: { blocked: false },
    setDraft: vi.fn(),
    send: vi.fn().mockResolvedValue(undefined),
    busy: false,
    active: undefined,
    stopping: false,
    admitting: false,
    loading: false,
    mutationPending: false,
  } as unknown as ChatController;
}
it("stores the actual transcript before using existing Send", () => {
  const chat = controller();
  const { result } = renderHook(() => useChatSpeech(chat));
  act(() => result.current.start());
  act(() => capture.callback("Сохрани Регистр!", "send"));
  expect(chat.setDraft).toHaveBeenCalledWith("Сохрани Регистр!");
  expect(chat.send).toHaveBeenCalledWith("Сохрани Регистр!");
  expect(vi.mocked(chat.setDraft).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(chat.send).mock.invocationCallOrder[0],
  );
});
it.each(["busy", "loading", "mutationPending", "active"])("preserves text when current %s blocks auto-send", (key) => {
  const initial = controller();
  const { result, rerender } = renderHook(({ chat }) => useChatSpeech(chat), { initialProps: { chat: initial } });
  act(() => result.current.start());
  const next = {
    ...initial,
    ...(key === "documents"
      ? { documents: { blocked: true } }
      : key === "scope"
        ? { spaces: [] }
        : key === "active"
          ? { active: { durable: false } }
          : { [key]: true }),
  } as ChatController;
  rerender({ chat: next });
  act(() => capture.callback("Результат.", "send"));
  expect(next.setDraft).toHaveBeenCalledWith("Результат.");
  expect(next.send).not.toHaveBeenCalled();
});
it.each(["conversationId", "spaceId", "scope"])("rejects a late transcript after changing %s", (key) => {
  const chat = controller();
  const { result, rerender } = renderHook(({ chat }) => useChatSpeech(chat), { initialProps: { chat } });
  act(() => result.current.start());
  rerender({ chat: { ...chat, [key]: "other" } });
  act(() => capture.callback("Чужой текст", "send"));
  expect(chat.setDraft).not.toHaveBeenCalled();
  expect(chat.send).not.toHaveBeenCalled();
  expect(capture.cancel).toHaveBeenCalled();
});
it("keeps the complete oversized transcript editable without sending", () => {
  const chat = controller();
  const { result } = renderHook(() => useChatSpeech(chat));
  act(() => result.current.start());
  const text = "я".repeat(100001);
  act(() => capture.callback(text, "send"));
  expect(chat.setDraft).toHaveBeenCalledWith(text);
  expect(chat.send).not.toHaveBeenCalled();
});
it("appends to a recovered draft and never auto-sends it", () => {
  const chat = controller();
  const { result, rerender } = renderHook(({ chat }) => useChatSpeech(chat), { initialProps: { chat } });
  act(() => result.current.start());
  rerender({ chat: { ...chat, draft: "Восстановлено" } });
  act(() => capture.callback("Речь.", "send"));
  expect(chat.setDraft).toHaveBeenCalledWith("Восстановлено\nРечь.");
  expect(chat.send).not.toHaveBeenCalled();
});
