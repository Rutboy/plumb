import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { expect, vi, it, afterEach } from "vitest";
import { useChatController, type Guard } from "./use-chat-controller";
import { recoveryCommand, type ChatCommand, type ChatRun, type ChatDocumentDTO } from "@/lib/client/ai-chat";

const host = vi.hoisted(() => ({
  read: vi.fn(),
  replace: vi.fn(),
  view: { kind: "chat", conversationId: undefined as string | undefined },
  current: "local",
  confirm: vi.fn(),
}));
vi.mock("@/platform", () => ({ chatRequest: host.read }));
vi.mock("@/confirm-action", () => ({ confirmAction: host.confirm }));
vi.mock("@/components/navigation/journal-navigation-state", () => ({ useJournalNavigation: () => ({}) }));
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({
    view: host.view,
    activeSpace: { id: host.current },
    router: { replace: host.replace },
  }),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  host.view = { kind: "chat", conversationId: undefined };
  host.current = "local";
});
function setup(missLookup = false) {
  let row: ChatRun | undefined;
  let sends = 0;
  let ticket = 0;
  const drafts = new Map<string, string>();
  host.read.mockImplementation(async (c: ChatCommand) => {
    switch (c.kind) {
      case "history":
        return [];
      case "draft":
        drafts.set(c.id ?? "", c.text);
        break;
      case "read":
        return {
          draft: drafts.get(c.id ?? "") ?? "",
          web: false,
          title: c.id,
          rows: c.id === "one" && row ? [{ ...row }] : [],
        };
      case "progress":
        return { ...row };
      case "prepare":
        return "ticket" + ++ticket;
      case "send":
        sends++;
        row = {
          run: c.run,
          text: c.text,
          turn: "t",
          answerId: "a",
          cursor: 1,
          status: "streaming",
          answer: "partial",
          error: null,
          sources: [],
          web: false,
        };
        drafts.delete(c.id ?? "");
        if (sends === 1) throw Error("Lost admission reply");
        return "one";
      case "lookup":
        if (missLookup) {
          missLookup = false;
          throw Error("Lost lookup");
        }
        return row?.run === c.run ? "one" : null;
      case "stop":
        if (row?.run === c.run) row.status = "stopped";
        break;
    }
  });
  const guard: Guard = { current: undefined };
  const hook = renderHook(() => useChatController(guard));
  return {
    ...hook,
    guard,
    get sends() {
      return sends;
    },
    complete() {
      if (row) {
        row.answer = "complete";
        row.status = "completed";
      }
    },
  };
}

it("resolves a lost admission, suppresses double send, observes completion across navigation and space changes", async () => {
  const h = setup();
  await waitFor(() => expect(h.result.current.loading).toBe(false));
  await act(async () => h.result.current.setDraft("hello"));
  await act(async () => {
    await Promise.all([h.result.current.send(), h.result.current.send()]);
  });
  expect(h.sends).toBe(1);
  expect(host.replace).toHaveBeenCalledWith("/chat/one?spaceId=local");
  host.view.conversationId = "one";
  h.rerender();
  await waitFor(() => expect(h.result.current.active?.answer).toBe("partial"));
  await act(async () => h.result.current.setDraft("user's next message"));
  expect(await h.guard.current?.()).toBe(true);
  host.view.conversationId = "another";
  h.rerender();
  await waitFor(() => expect(h.result.current.draft).toBe(""));
  host.view.kind = "tasks";
  h.rerender();
  h.complete();
  host.current = "elsewhere";
  host.view = { kind: "chat", conversationId: "one" };
  h.rerender();
  await waitFor(() => expect(h.result.current.messages[0]?.answer).toBe("complete"));
  expect(h.result.current.draft).toBe("user's next message");
  expect(h.sends).toBe(1);
});
it("stops a run, does not reissue it on read, retries only after explicit confirmation", async () => {
  host.view.conversationId = "one";
  const h = setup();
  await waitFor(() => expect(h.result.current.loading).toBe(false));
  await act(async () => h.result.current.send("hello"));
  await act(async () => h.result.current.stop());
  expect(h.result.current.messages[0]?.status).toBe("stopped");
  host.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => h.result.current.send("hello", true));
  expect(h.sends).toBe(1);
  await act(async () => h.result.current.send("hello", true));
  expect(h.sends).toBe(2);
  expect(host.read).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "send", after: "ticket1", run: "ticket2", retry: true }),
  );
});

it("blocks a new purchase if both the admission and the first status reply are lost", async () => {
  const h = setup(true);
  await waitFor(() => expect(h.result.current.loading).toBe(false));
  await act(async () => h.result.current.send("only once"));
  expect(h.result.current.error).toBe("UNKNOWN");
  await act(async () => h.result.current.send("only once"));
  expect(h.sends).toBe(1);
  await act(async () => h.result.current.checkCurrentState());
  expect(host.replace).toHaveBeenCalledWith("/chat/one?spaceId=local");
  expect(h.sends).toBe(1);
});

it("sends a file-only snapshot once and keeps a blocked draft local", async () => {
  const h = setup();
  await waitFor(() => expect(h.result.current.loading).toBe(false));
  const file: ChatDocumentDTO = {
    id: "file",
    version: "hash:1:derived",
    name: "data.csv",
    format: "CSV",
    media: false,
    byteSize: 123,
    status: "PROCESSING",
  };
  await act(async () => h.result.current.documents.reset([file]));
  await act(async () => h.result.current.send());
  expect(h.sends).toBe(0);
  await act(async () => h.result.current.documents.reset([{ ...file, status: "READY" }]));
  await act(async () => h.result.current.send());
  expect(h.sends).toBe(1);
  expect(host.read).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "send", text: "", files: [{ id: file.id, version: file.version }] }),
  );
  expect(h.result.current.documents.documents).toEqual([]);
});
it("recognizes complete local recovery commands only", () => {
  expect(recoveryCommand("Покажи сохранённый ответ!")).toBe("read");
  expect(recoveryCommand("Show saved answer")).toBe("read");
  expect(recoveryCommand("Повтори запрос.")).toBe("retry");
  expect(recoveryCommand("Проверь ответ по второму файлу")).toBeNull();
});
it("retains a follow-up when the run closes before admission", async () => {
  host.view.conversationId = "one";
  const h = setup();
  host.read.mockImplementation(async (c: ChatCommand) => {
    if (c.kind === "followup") throw "CHANGED";
    if (c.kind === "history") return [];
    if (c.kind === "read")
      return { draft: "", rows: [{ run: "active", durable: true, status: "streaming", sources: [] }], web: false };
  });
  await act(async () => h.result.current.checkCurrentState());
  await waitFor(() => expect(h.result.current.active?.durable).toBe(true));
  const file: ChatDocumentDTO = {
    id: "more",
    version: "hash:1:derived",
    name: "details.txt",
    format: "TXT",
    media: false,
    byteSize: 16,
    status: "READY",
  };
  await act(async () => h.result.current.documents.reset([file]));
  await act(async () => h.result.current.setDraft("Include decisions"));
  await act(async () => h.result.current.send());
  expect(h.result.current.draft).toBe("Include decisions");
  expect(h.result.current.documents.documents).toEqual([file]);
  expect(h.sends).toBe(0);
  expect(host.read).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "followup",
      run: "active",
      text: "Include decisions",
      files: [{ id: file.id, version: file.version }],
    }),
  );
});

it("reads the last media answer locally after a newer ordinary turn", async () => {
  host.view.conversationId = "one";
  const h = setup();
  await waitFor(() => expect(h.result.current.loading).toBe(false));
  await act(async () => h.result.current.send("ordinary"));
  h.complete();
  await waitFor(() => expect(h.result.current.active).toBeUndefined());
  const read = host.read.getMockImplementation()!;
  host.read.mockImplementation(async (c: ChatCommand) =>
    c.kind === "recovery" ? { run: "media", answerId: "saved", mediaRun: true } : read(c),
  );
  await act(async () => h.result.current.setDraft("Покажи сохранённый ответ"));
  await act(async () => h.result.current.send());
  expect(host.read).toHaveBeenCalledWith({ kind: "recovery", id: "one" });
  expect(h.result.current.returnPosition.current?.run).toBe("media");
  expect(h.sends).toBe(1);
});

it("replays an unacknowledged follow-up with the same id after completion", async () => {
  host.view.conversationId = "one";
  const h = setup();
  let active = true;
  const ids: string[] = [];
  host.read.mockImplementation(async (c: ChatCommand) => {
    if (c.kind === "followup") {
      ids.push(c.id);
      if (ids.length === 1) {
        active = false;
        throw "STORAGE";
      }
      return;
    }
    if (c.kind === "history") return [];
    if (c.kind === "read")
      return {
        draft: "",
        rows: [
          { run: "media", status: active ? "streaming" : "completed", durable: active, mediaRun: true, sources: [] },
        ],
        web: false,
      };
  });
  await act(async () => h.result.current.checkCurrentState());
  await waitFor(() => expect(h.result.current.active?.durable).toBe(true));
  await act(async () => h.result.current.setDraft("Include dates"));
  await act(async () => h.result.current.send());
  await act(async () => h.result.current.checkCurrentState());
  await waitFor(() => expect(h.result.current.active).toBeUndefined());
  await act(async () => h.result.current.send());
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  expect(host.read.mock.calls.some(([cmd]) => cmd.kind === "prepare" || cmd.kind === "send")).toBe(false);
});
