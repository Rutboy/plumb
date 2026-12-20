import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app";
import { local } from "@/platform";
import { localDateToDateKey } from "@/lib/date";
import type { Note, Snapshot } from "@/model";

vi.mock("@/note-view", () => ({ NoteView: ({ note }: { note: Note }) => <article>{note.markdown}</article> }));
vi.mock("@/components/journal/desktop/desktop-journal-shell", async () => {
  const { useJournalController } = await import("@/components/journal/shared/journal-controller");
  return {
    DesktopJournal: ({ children }: { children: React.ReactNode }) => {
      const controller = useJournalController();
      return (
        <>
          <button type="button" onClick={controller.openSettings}>
            Settings
          </button>
          {children}
        </>
      );
    },
  };
});
vi.mock("@/settings-dialog", () => ({
  SettingsDialog: ({ onRestore }: { onRestore(): void }) => (
    <button type="button" onClick={onRestore}>
      Restore
    </button>
  ),
}));
vi.mock("sonner", () => ({ Toaster: () => null }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("retires the old editor after native restore, even when the new snapshot requires a retry", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("confirm", () => true);
  vi.spyOn(local, "onClose").mockResolvedValue(() => {});
  vi.spyOn(local, "onDrop").mockResolvedValue(() => {});
  vi.spyOn(local, "close").mockResolvedValue(undefined);
  vi.spyOn(local, "restore").mockResolvedValue(true);
  const workspace = crypto.randomUUID();
  vi.spyOn(local, "bootstrap").mockResolvedValue({
    workspaces: [{ id: workspace, name: "Personal" }],
    settings: { theme: "light", language: "en" },
  });
  const snapshot = (markdown: string): Snapshot => ({
    notes: [
      {
        id: crypto.randomUUID(),
        day: localDateToDateKey(new Date()),
        title: "",
        markdown,
        revision: 0,
        area: "notes",
        folderId: null,
        deletedAt: null,
        updatedAt: "",
      },
    ],
    folders: [],
    events: [],
    calendars: [],
    references: [],
  });
  const read = vi
    .spyOn(local, "snapshot")
    .mockResolvedValueOnce(snapshot("Before"))
    .mockRejectedValueOnce("database")
    .mockResolvedValueOnce(snapshot("After"));
  render(<App />);
  expect(await screen.findByText("Before")).toBeVisible();
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Restore"));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("Before")).toBeNull();
  expect(screen.queryByText("Backup restored")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText("After")).toBeVisible());
  expect(read).toHaveBeenCalledTimes(3);
  expect(local.restore).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Backup restored")).toBeNull();
});
