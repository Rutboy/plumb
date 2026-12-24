import { expect, it, vi, beforeEach } from "vitest";
import { aiPlatform } from "@/platform";
import { aiMessage, streamEditorAIOperation } from "./editor-ai";
vi.mock("@/platform", () => ({ aiPlatform: { prepare: vi.fn(), editorText: vi.fn(), cancel: vi.fn() } }));
const context = { instruction: "edit", text: "sample" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(aiPlatform.prepare).mockResolvedValue("ticket");
  vi.mocked(aiPlatform.cancel).mockResolvedValue();
});
it("waits for the ordered terminal IPC frame", async () => {
  let push!: (s: string | null) => void;
  vi.mocked(aiPlatform.editorText).mockImplementation(async (_op, send) => {
    push = send;
    send("one");
  });
  const stream = streamEditorAIOperation(context, new AbortController().signal)[Symbol.asyncIterator]();
  expect((await stream.next()).value).toBe("one");
  push("two");
  push(null);
  expect((await stream.next()).value).toBe("two");
  expect((await stream.next()).done).toBe(true);
  expect(aiPlatform.editorText).toHaveBeenCalledWith({ ...context, id: "ticket" }, expect.any(Function));
});
it("cancels before the note payload is submitted", async () => {
  const controller = new AbortController();
  const pending = streamEditorAIOperation(context, controller.signal)[Symbol.asyncIterator]().next();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(aiPlatform.editorText).not.toHaveBeenCalled();
  expect(aiPlatform.cancel).toHaveBeenCalledWith("ticket");
});
it("does not recover partial text as a successful response", async () => {
  const controller = new AbortController();
  vi.mocked(aiPlatform.editorText).mockImplementation(async (_op, send) => {
    send("one");
    throw "UNAVAILABLE";
  });
  const stream = streamEditorAIOperation(context, controller.signal)[Symbol.asyncIterator]();
  expect((await stream.next()).value).toBe("one");
  await expect(stream.next()).rejects.toBe("UNAVAILABLE");
  expect(aiPlatform.editorText).toHaveBeenCalledOnce();
  expect(aiMessage("untrusted error").message).not.toContain("untrusted");
});
