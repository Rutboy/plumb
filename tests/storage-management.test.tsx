import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { local, type StorageReport } from "@/platform";
import { StorageSection } from "@/components/settings/storage-section";
import { SpaceSettingsDialog } from "@/components/space-settings-dialog";
import { parseSpaceId, spaceNameTaken, type SpaceSummary } from "@/lib/space";
import { setLanguage } from "@/i18n";
import { SpaceNameConflictError } from "@/lib/space-errors";
import { forgetRecovery, hasPendingRecovery, readRecovery, recoveryWriter } from "@/recovery";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
const report: StorageReport = {
  totalBytes: 12000,
  freeBytes: null,
  categories: { database: 4000, media: 8000, chat: 0, backups: 0, other: 0 },
  workspaces: [{ id: "a", name: "Studio", bytes: 3000 }],
  sharedBytes: 4000,
  unassignedBytes: 1000,
  partial: false,
  cleanup: { totalCount: 2, totalBytes: 1000, blocked: null, token: "one", fileCount: 2, bytes: 1000 },
};
const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
it("shows logical bytes and unknown free space, requires analysis, invalidates a changed plan", async () => {
  const read = vi.spyOn(local, "storageReport").mockResolvedValue(report);
  const onCleanup = vi.fn().mockRejectedValue("conflict");
  render(<StorageSection language="en" refresh={0} busy={false} onCleanup={onCleanup} />);
  expect(await screen.findByText("12 KB")).toBeVisible();
  expect(screen.getByText("Unknown")).toBeVisible();
  expect(screen.queryByText("Verify and remove…")).toBeNull();
  await click("Analyze");
  await click("Verify and remove…");
  expect(onCleanup).toHaveBeenCalledExactlyOnceWith("one");
  expect(await screen.findByRole("alert")).toHaveTextContent("Storage changed");
  expect(screen.queryByText("Verify and remove…")).toBeNull();
  expect(read).toHaveBeenCalledTimes(3);
});
it("requires a fresh token after cancellation and reports actual removed, retained and failed files", async () => {
  const read = vi.spyOn(local, "storageReport").mockResolvedValue(report);
  const onCleanup = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ removedBytes: 501, removedFiles: 1, skippedFiles: 1, failedFiles: 0 });
  render(<StorageSection language="ru" refresh={0} busy={false} onCleanup={onCleanup} />);
  await screen.findByText("Studio");
  await click("Анализировать");
  await screen.findByText("Проверить и удалить…");
  read.mockResolvedValue({ ...report, cleanup: { ...report.cleanup, token: "two" } });
  await click("Проверить и удалить…");
  await waitFor(() => expect(screen.getByText("Проверить и удалить…")).toBeEnabled());
  await click("Проверить и удалить…");
  expect(await screen.findByText(/Удалено файлов/)).toHaveTextContent("501 Б");
  expect(screen.getByRole("status")).toHaveTextContent("Сохранено · 1");
  expect(onCleanup.mock.calls).toEqual([["one"], ["two"]]);
});
it("distinguishes all reclaimable bytes from the batch submitted for approval", async () => {
  vi.spyOn(local, "storageReport").mockResolvedValue({
    ...report,
    cleanup: { ...report.cleanup, totalBytes: 301000, totalCount: 98, fileCount: 96 },
  });
  render(<StorageSection language="en" refresh={0} busy={false} onCleanup={vi.fn()} />);
  await screen.findByText("Studio");
  await click("Analyze");
  await screen.findByText(/98 files/);
  expect(screen.getByRole("status")).toHaveTextContent("301 KB");
  expect(screen.getByRole("status")).toHaveTextContent("96");
  expect(screen.getByRole("status")).toHaveTextContent("1 KB");
});

it("explains why retained media can remain when no files qualify for cleanup", async () => {
  vi.spyOn(local, "storageReport").mockResolvedValue({
    ...report,
    cleanup: { totalCount: 0, totalBytes: 0, blocked: null, token: null, fileCount: 0, bytes: 0 },
  });
  render(<StorageSection language="en" refresh={0} busy={false} onCleanup={vi.fn()} />);
  await screen.findByText("Studio");
  await click("Analyze");
  expect(await screen.findByText(/no files qualify for cleanup/i)).toBeVisible();
  expect(screen.getByText(/without a saved checksum/i)).toBeVisible();
  expect(screen.queryByText("Verify and remove…")).toBeNull();
});

it("never authorizes removal with a partial report, even when it contains a token", async () => {
  vi.spyOn(local, "storageReport")
    .mockRejectedValueOnce("file")
    .mockResolvedValue({ ...report, totalBytes: null, partial: true });
  render(<StorageSection language="en" refresh={0} busy={false} onCleanup={vi.fn()} />);
  await click("Retry");
  await screen.findByText(/Some data/);
  expect(screen.getByText("Analyze")).toBeDisabled();
  expect(screen.queryByText("Verify and remove…")).toBeNull();
});

const spaces: SpaceSummary[] = ["Проект", "Café", "ＰＲＯＪＥＣＴ"].map((name) => ({
  name,
  id: parseSpaceId(crypto.randomUUID()),
  role: "OWNER",
  isDefault: false,
}));
it("checks canonical, compatibility and Cyrillic collisions except the current id", () => {
  for (const name of [" проект ", "ПроекТ", "CAFE\u0301", "project"]) expect(spaceNameTaken(spaces, name)).toBe(true);
  expect(spaceNameTaken(spaces, "PROJECT", spaces[2].id)).toBe(false);
  expect(spaceNameTaken([...spaces, { ...spaces[0], name: "😀".repeat(90) }], "New")).toBe(false);
});
it("keeps the name, focuses it on a concurrent conflict and allows correction", async () => {
  setLanguage("en");
  const update = vi.fn().mockRejectedValueOnce(new SpaceNameConflictError()).mockResolvedValueOnce(undefined);
  render(
    <SpaceSettingsDialog
      spaces={spaces}
      space={spaces[0]}
      onUpdated={update}
      onDeleted={vi.fn()}
      onOpenChange={vi.fn()}
    />,
  );
  const field = screen.getByRole("textbox");
  const change = (value: string) => fireEvent.change(field, { target: { value } });
  change(" cafe\u0301 ");
  expect(field).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  change("Concurrent");
  await click("Save");
  expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
  expect(field).toHaveFocus();
  expect(field).toHaveValue("Concurrent");
  change(" Free ");
  await click("Save");
  expect(update).toHaveBeenLastCalledWith({ ...spaces[0], name: "Free" });
});
it("preserves old and background drafts and vetoes cleanup on undecodable buffers", () => {
  localStorage.setItem("plumb:pending:w", JSON.stringify({ id: "old", copyId: "c", title: "", markdown: "first" }));
  const a = recoveryWriter("w", "a"),
    b = recoveryWriter("w", "b");
  a({ title: "", markdown: "second" });
  b({ title: "", markdown: "third" });
  b();
  expect(hasPendingRecovery()).toBe(true);
  forgetRecovery("w", "c");
  expect(readRecovery("w")?.markdown).toBe("second");
  a();
  expect(hasPendingRecovery()).toBe(false);
  localStorage.setItem("plumb:pending:x", "invalid");
  expect(hasPendingRecovery()).toBe(true);
});
