import { cleanup, act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { chatRequest } from "@/platform";
import { useMemorySettings } from "./use-memory-settings";

vi.mock("@/platform", () => ({ chatRequest: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it("checks a lost clear acknowledgement after remount and blocks a second mutation", async () => {
  const summary = { enabled: false, generation: 2, stamp: "before", empty: false, restored: false };
  const request = vi.mocked(chatRequest);
  request.mockResolvedValueOnce({ summary }).mockRejectedValueOnce("timeout");
  const view = renderHook(useMemorySettings);
  await waitFor(() => expect(view.result.current.state).toBe("idle"));
  await act(() => view.result.current.clear());
  expect(view.result.current.state).toBe("unknown");
  await act(() => view.result.current.toggle(true));
  expect(request).toHaveBeenCalledTimes(2);
  const command = request.mock.calls[1][0];
  if (command.kind !== "memory" || command.input.action !== "clear") throw Error("Expected clear");
  view.unmount();
  request.mockResolvedValueOnce({
    summary: { ...summary, stamp: "after", generation: 3, empty: true },
    receipt: { status: "SUCCEEDED" },
  });
  const again = renderHook(useMemorySettings);
  await waitFor(() => expect(again.result.current.state).toBe("success"));
  expect(request).toHaveBeenLastCalledWith({ kind: "memory", input: { action: "check", id: command.input.id } });
  expect(again.result.current.summary).toMatchObject({ enabled: false, empty: true });
});
