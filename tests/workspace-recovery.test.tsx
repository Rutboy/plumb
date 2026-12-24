import { act, cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app";
import { local } from "@/platform";
import { localDateToDateKey } from "@/lib/date";
import type { Note, Settings, Snapshot } from "@/model";

const flush = vi.fn<() => Promise<boolean>>();
vi.mock("@/note-view", () => ({
  NoteView: ({ note, guard }: { note: Note; guard: { current: typeof flush } }) => {
    guard.current = flush;
    return <article>{note.markdown}</article>;
  },
}));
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
  SettingsDialog: ({
    onRestore,
    onBackup,
    onChange,
  }: {
    onRestore(): void;
    onBackup(): void;
    onChange(patch: Partial<Settings>): void;
  }) => (
    <>
      <button type="button" onClick={onBackup}>
        Backup
      </button>
      <button type="button" onClick={onRestore}>
        Restore
      </button>
      <button type="button" onClick={() => onChange({ language: "ru" })}>
        Use Russian
      </button>
    </>
  ),
}));
vi.mock("sonner", () => ({ Toaster: () => null }));
afterEach(() => {
  cleanup();
  flush.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  flush.mockResolvedValue(true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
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
  return { workspace, snapshot };
}

async function answer(name: string, action: string) {
  const prompt = await screen.findByRole("alertdialog", { name });
  expect(within(prompt).getByRole("button", { name: "Cancel" })).toHaveFocus();
  await act(async () => {
    fireEvent.click(within(prompt).getByRole("button", { name: action }));
  });
  expect(screen.queryByRole("alertdialog")).toBeNull();
}

it("keeps the existing library when restore is cancelled", async () => {
  const { snapshot } = setup();
  vi.spyOn(local, "snapshot").mockResolvedValue(snapshot("Original"));
  render(<App />);
  await screen.findByText("Original");
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Restore"));
  await answer("Restore backup", "Cancel");
  expect(local.restore).not.toHaveBeenCalled();
  expect(flush).not.toHaveBeenCalled();
  expect(screen.getByText("Original")).toBeVisible();
});

it("keeps the active language and draft when the editor cannot flush before changing settings", async () => {
  const { snapshot, workspace } = setup();
  vi.spyOn(local, "snapshot").mockResolvedValue(snapshot("Original"));
  const mutate = vi.spyOn(local, "mutate").mockResolvedValue(undefined);
  render(<App />);
  await screen.findByText("Original");
  fireEvent.click(screen.getByText("Settings"));
  const changeLanguage = screen.getByText("Use Russian");

  flush.mockResolvedValueOnce(false);
  await act(async () => fireEvent.click(changeLanguage));
  expect(flush).toHaveBeenCalledTimes(1);
  expect(mutate).not.toHaveBeenCalled();
  expect(document.documentElement).toHaveAttribute("lang", "en");
  expect(screen.getByText("Original")).toBeVisible();

  await act(async () => fireEvent.click(changeLanguage));
  expect(mutate).toHaveBeenCalledWith(workspace, { kind: "settings", language: "ru", theme: "light" });
  expect(document.documentElement).toHaveAttribute("lang", "ru");
});

it("reports a rejected settings write and keeps the previous language until a retry succeeds", async () => {
  const { snapshot, workspace } = setup();
  vi.spyOn(local, "snapshot").mockResolvedValue(snapshot("Original"));
  const mutate = vi.spyOn(local, "mutate").mockRejectedValueOnce("database").mockResolvedValue(undefined);
  render(<App />);
  await screen.findByText("Original");
  fireEvent.click(screen.getByText("Settings"));
  const changeLanguage = screen.getByText("Use Russian");

  await act(async () => fireEvent.click(changeLanguage));
  expect(screen.getByRole("status")).toHaveTextContent("Could not access local storage");
  expect(document.documentElement).toHaveAttribute("lang", "en");
  expect(document.documentElement).toHaveAttribute("data-journal-theme", "light");
  expect(screen.getByText("Original")).toBeVisible();

  await act(async () => fireEvent.click(changeLanguage));
  expect(mutate.mock.calls).toEqual([
    [workspace, { kind: "settings", language: "ru", theme: "light" }],
    [workspace, { kind: "settings", language: "ru", theme: "light" }],
  ]);
  expect(document.documentElement).toHaveAttribute("lang", "ru");
});

it("blocks backup and restore on failed writes and waits for the last edit", async () => {
  const { snapshot } = setup();
  vi.spyOn(local, "snapshot").mockResolvedValue(snapshot("Original"));
  const backup = vi.spyOn(local, "backup").mockResolvedValue("new folder");
  render(<App />);
  expect(await screen.findByText("Original")).toBeVisible();
  for (const name of ["Backup", "Restore"]) {
    flush.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByText("Settings"));
    fireEvent.click(screen.getByText(name));
    if (name === "Restore") await answer("Restore backup", "Restore");
    await waitFor(() => expect(screen.queryByText(name)).toBeNull());
    expect(backup).not.toHaveBeenCalled();
    expect(local.restore).not.toHaveBeenCalled();
  }
  let finish!: (ok: boolean) => void;
  flush.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Backup"));
  fireEvent.click(screen.getByText("Restore"));
  expect(backup).not.toHaveBeenCalled();
  expect(local.restore).not.toHaveBeenCalled();
  finish(true);
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(1));
});

it("keeps recovery on cancel and forgets it only after explicit discard", async () => {
  const { snapshot, workspace } = setup();
  const { recoveryWriter, readRecovery } = await import("@/recovery");
  const original = snapshot("Original");
  recoveryWriter(workspace, original.notes[0].id)({ title: "Pending", markdown: "unsaved" });
  const pending = readRecovery(workspace)!;
  vi.spyOn(local, "snapshot").mockResolvedValue(original);
  render(<App />);
  const discard = await screen.findByText("Discard");
  fireEvent.click(discard);
  await answer("Discard unsaved text?", "Cancel");
  expect(readRecovery(workspace)).toEqual(pending);
  fireEvent.click(discard);
  await answer("Discard unsaved text?", "Discard");
  expect(readRecovery(workspace)).toBeUndefined();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("recovers text only by consent and retries the same new id", async () => {
  const { snapshot, workspace } = setup();
  const { recoveryWriter, readRecovery } = await import("@/recovery");
  const original = snapshot("Original");
  const source = original.notes[0].id;
  recoveryWriter(workspace, source)({ title: "Pending", markdown: "unsaved #draft" });
  const pending = readRecovery(workspace)!;
  vi.spyOn(local, "snapshot").mockResolvedValue(original);
  const write = vi.spyOn(local, "mutate").mockRejectedValueOnce("file").mockResolvedValue(undefined);
  render(<App />);
  const save = await screen.findByText("Save a copy");
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(save);
  await screen.findByRole("alert");
  expect(readRecovery(workspace)).toEqual(pending);
  fireEvent.click(save);
  await waitFor(() => expect(readRecovery(workspace)).toBeUndefined());
  expect(write.mock.calls[0]).toEqual(write.mock.calls[1]);
  expect(write.mock.calls[0][1]).toMatchObject({
    kind: "recoverDraft",
    id: pending.copyId,
    markdown: pending.markdown,
    tags: ["draft"],
  });
  expect(pending.copyId).not.toBe(source);
});

it("retires the old editor after native restore, even when the new snapshot requires a retry", async () => {
  const { snapshot } = setup();
  const read = vi
    .spyOn(local, "snapshot")
    .mockResolvedValueOnce(snapshot("Before"))
    .mockRejectedValueOnce("database")
    .mockResolvedValueOnce(snapshot("After"));
  render(<App />);
  expect(await screen.findByText("Before")).toBeVisible();
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Restore"));
  expect(local.restore).not.toHaveBeenCalled();
  await answer("Restore backup", "Restore");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("Before")).toBeNull();
  expect(screen.queryByText("Backup restored")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByText("After")).toBeVisible());
  expect(read).toHaveBeenCalledTimes(3);
  expect(local.restore).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Backup restored")).toBeNull();
});
