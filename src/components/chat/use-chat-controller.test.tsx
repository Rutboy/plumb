import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { expect, vi, it, afterEach } from "vitest";
import { useChatController, type Guard } from "./use-chat-controller";
import type { ChatCommand, ChatRun } from "@/lib/client/ai-chat";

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
