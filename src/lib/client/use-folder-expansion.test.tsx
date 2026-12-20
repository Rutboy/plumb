import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ClientNoteFolder } from "./note-folders";
const save = vi.hoisted(() => vi.fn());
import { useFolderExpansion } from "./use-folder-expansion";
const folders = ["a", "b"].map((id) => ({ id, expanded: true })) as ClientNoteFolder[];
beforeEach(() => {
  save.mockReset().mockResolvedValue(undefined);
});
it("applies saved state on initial load and fresh values on refetch", () => {
  const { result } = renderHook(() => useFolderExpansion("owner", save));
  act(() => result.current.beginLoad()([{ ...folders[0], expanded: false }, folders[1]]));
  expect(result.current.folders.map((f) => f.expanded)).toEqual([false, true]);
  act(() => result.current.beginLoad()(folders));
  expect(result.current.folders.map((f) => f.expanded)).toEqual([true, true]);
});
it("updates instantly, serializes rapid clicks per folder, and saves other folders independently", async () => {
  let release!: () => void;
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const { result } = renderHook(() => useFolderExpansion("owner", save));
  act(() => result.current.beginLoad()(folders));
  act(() => {
    result.current.setExpanded("a", false);
    result.current.setExpanded("a", true);
    result.current.setExpanded("b", false);
  });
  expect(result.current.folders.map((f) => f.expanded)).toEqual([true, false]);
  await waitFor(() =>
    expect(save.mock.calls).toEqual([
      ["a", false],
      ["b", false],
    ]),
  );
  await act(async () => release());
  await waitFor(() =>
    expect(save.mock.calls).toEqual([
      ["a", false],
      ["b", false],
      ["a", true],
    ]),
  );
});
it("does not let stale loads undo optimistic changes, even after the write completes", async () => {
  const { result } = renderHook(() => useFolderExpansion("owner", save));
  act(() => result.current.beginLoad()(folders));
  const staleLoad = result.current.beginLoad();
  await act(async () => result.current.setExpanded("a", false));
  act(() => staleLoad(folders));
  expect(result.current.folders[0].expanded).toBe(false);
  act(() => result.current.beginLoad()(folders));
  expect(result.current.folders[0].expanded).toBe(true);
});
it("keeps the sidebar usable on save failure and tolerates deletion", async () => {
  save.mockRejectedValueOnce(new Error("offline"));
  const { result } = renderHook(() => useFolderExpansion("owner", save));
  act(() => result.current.beginLoad()(folders));
  await act(async () => result.current.setExpanded("a", false));
  expect(result.current.folders[0].expanded).toBe(false);
  expect(result.current.error).toBe("FOLDER_EXPANSION_SAVE_FAILED");
  await act(async () => result.current.setExpanded("a", true));
  expect(result.current.error).toBeNull();
  act(() => result.current.beginLoad()([]));
  expect(result.current.folders).toEqual([]);
});
it("protects a read started during a pending write that resolves after the write", async () => {
  let release!: () => void;
  save.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const { result } = renderHook(() => useFolderExpansion("owner", save));
  act(() => result.current.beginLoad()(folders));
  act(() => result.current.setExpanded("a", false));
  const overlappingLoad = result.current.beginLoad();
  await waitFor(() => expect(save).toHaveBeenCalled());
  await act(async () => release());
  act(() => overlappingLoad(folders));
  expect(result.current.folders[0].expanded).toBe(false);
});
it("clears account state and ignores the old account's in-flight read", () => {
  const { result, rerender } = renderHook(({ owner }) => useFolderExpansion(owner, save), {
    initialProps: { owner: "a" },
  });
  act(() => result.current.beginLoad()(folders));
  const oldLoad = result.current.beginLoad();
  rerender({ owner: "b" });
  act(() => oldLoad(folders));
  expect(result.current.folders).toEqual([]);
});
