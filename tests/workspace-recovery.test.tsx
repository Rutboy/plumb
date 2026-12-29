import { act, cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "@/app";
import { local } from "@/platform";
import { localDateToDateKey } from "@/lib/date";
import { dayPath } from "@/lib/app-view";
import type { Bootstrap, Note, Settings, Snapshot } from "@/model";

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
          <div>{controller.viewPath}</div>
          {controller.spaces.map((space) => (
            <div key={space.id}>
              <button
                type="button"
                onClick={() => controller.router.push(dayPath(space, localDateToDateKey(new Date())))}
              >
                {space.name}
              </button>
              <button type="button" onClick={() => void controller.deleteSpace(space.id).catch(controller.report)}>
                Delete {space.name}
              </button>
            </div>
          ))}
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
    defaultWorkspaceId,
    onSaveDefaultWorkspace,
  }: {
    onRestore(preferenceDirty: boolean): void;
    onBackup(preferenceDirty: boolean): void;
    onChange(patch: Partial<Settings>): void;
    defaultWorkspaceId: string;
    onSaveDefaultWorkspace(id: string): Promise<void>;
  }) => (
    <>
      <button type="button" onClick={() => onBackup(false)}>
        Backup
      </button>
      <button type="button" onClick={() => onRestore(false)}>
        Restore
      </button>
      <button type="button" onClick={() => onChange({ language: "ru" })}>
        Use Russian
      </button>
      <div data-testid="default-workspace">{defaultWorkspaceId}</div>
      <button type="button" onClick={() => void onSaveDefaultWorkspace(otherWorkspace)}>
        Make Project default
      </button>
    </>
  ),
}));
vi.mock("sonner", () => ({ Toaster: () => null }));
const otherWorkspace = "20000000-0000-4000-8000-000000000002";
afterEach(() => {
  cleanup();
  flush.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function setup(defaultToProject = false) {
  flush.mockResolvedValue(true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(local, "onClose").mockResolvedValue(() => {});
  vi.spyOn(local, "onDrop").mockResolvedValue(() => {});
  vi.spyOn(local, "close").mockResolvedValue(undefined);
  vi.spyOn(local, "restore").mockResolvedValue(true);
  const workspace = crypto.randomUUID();
  const state: Bootstrap = {
    workspaces: [
      { id: workspace, name: "Personal" },
      { id: otherWorkspace, name: "Project" },
    ],
    settings: { theme: "light", language: "en" },
    systemWorkspaceId: workspace,
    defaultWorkspaceId: defaultToProject ? otherWorkspace : workspace,
  };
  vi.spyOn(local, "bootstrap").mockImplementation(async () => structuredClone(state));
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
  return { workspace, snapshot, state };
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

it("opens today's journal from the saved preference and ignores the legacy last workspace", async () => {
  const { snapshot, workspace, state } = setup();
  localStorage.setItem("plumb:space", otherWorkspace);
  vi.spyOn(local, "snapshot").mockImplementation(async (id) =>
    snapshot(id === workspace ? "Personal journal" : "Project journal"),
  );
  const write = vi.spyOn(local, "mutate").mockImplementation(async (_workspace, change) => {
    if (change.kind === "defaultWorkspace") state.defaultWorkspaceId = change.id;
    return undefined as never;
  });
  const app = render(<App />);
  const editor = await screen.findByText("Personal journal");
  expect(screen.getByText(dayPath({ id: workspace }, localDateToDateKey(new Date())))).toBeVisible();
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Make Project default"));
  await waitFor(() => expect(screen.getByTestId("default-workspace")).toHaveTextContent(otherWorkspace));
  expect(write).toHaveBeenCalledExactlyOnceWith(workspace, { kind: "defaultWorkspace", id: otherWorkspace });
  expect(screen.getByText("Personal journal")).toBe(editor);
  expect(flush).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Project"));
  await screen.findByText("Project journal");
  fireEvent.click(screen.getByText("Personal"));
  await screen.findByText("Personal journal");
  expect(write).toHaveBeenCalledTimes(1);
  app.unmount();
  localStorage.setItem("plumb:space", workspace);
  render(<App />);
  expect(await screen.findByText("Project journal")).toBeVisible();
  expect(screen.getByText(dayPath({ id: otherWorkspace }, localDateToDateKey(new Date())))).toBeVisible();
});

it("leaves the open note and preference intact when deleting the preferred workspace fails", async () => {
  const { snapshot, workspace, state } = setup(true);
  const read = vi
    .spyOn(local, "snapshot")
    .mockImplementation(async (id) => snapshot(id === workspace ? "Personal journal" : "Project journal"));
  const write = vi
    .spyOn(local, "mutate")
    .mockRejectedValueOnce("not_empty")
    .mockImplementation(async () => {
      state.workspaces.pop();
      state.defaultWorkspaceId = workspace;
      return undefined as never;
    });
  render(<App />);
  await screen.findByText("Project journal");
  fireEvent.click(screen.getByText("Personal"));
  const editor = await screen.findByText("Personal journal");
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Delete Project"));
  expect(await screen.findByRole("status")).toHaveTextContent("Move the items out of this folder first");
  expect(screen.getByTestId("default-workspace")).toHaveTextContent(otherWorkspace);
  expect(screen.getByText("Personal journal")).toBe(editor);
  fireEvent.click(screen.getByText("Delete Project"));
  await waitFor(() => expect(screen.getByTestId("default-workspace")).toHaveTextContent(workspace));
  expect(screen.getByText("Personal journal")).toBe(editor);
  expect(write).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(2);
});

it("opens the restored library's preferred workspace and shows its current journal", async () => {
  const { snapshot, workspace, state } = setup();
  vi.spyOn(local, "snapshot").mockImplementation(async (id) =>
    snapshot(id === workspace ? "Before restore" : "Restored journal"),
  );
  vi.mocked(local.restore).mockImplementation(async () => {
    state.defaultWorkspaceId = otherWorkspace;
    return true;
  });
  render(<App />);
  await screen.findByText("Before restore");
  fireEvent.click(screen.getByText("Settings"));
  fireEvent.click(screen.getByText("Restore"));
  await answer("Restore backup", "Restore");
  expect(await screen.findByText("Restored journal")).toBeVisible();
  expect(screen.getByText(dayPath({ id: otherWorkspace }, localDateToDateKey(new Date())))).toBeVisible();
});

it("offers unsaved text from another workspace before opening the default workspace", async () => {
  const { snapshot, workspace } = setup(true);
  const { recoveryWriter } = await import("@/recovery");
  const original = snapshot("Personal journal");
  recoveryWriter(workspace, original.notes[0].id)({ title: "Pending", markdown: "Unsaved in Personal" });
  const read = vi.spyOn(local, "snapshot").mockResolvedValue(original);
  render(<App />);
  const recovery = await screen.findByRole("dialog", { name: "Unsaved text" });
  expect(within(recovery).getByRole("textbox")).toHaveValue("Pending\nUnsaved in Personal");
  expect(read).toHaveBeenCalledExactlyOnceWith(workspace);
});

it("guards explicit workspace links, rejects missing targets and cancels slower navigation without changing the default", async () => {
  const { workspace, snapshot, state } = setup();
  const from = snapshot("Start");
  const to = snapshot("Destination");
  const id = to.notes[0].id;
  to.notes[0].day = null;
  const read = vi.spyOn(local, "snapshot").mockImplementation(async (space) => (space === workspace ? from : to));
  const write = vi.spyOn(local, "mutate");
  render(<App />);
  await screen.findByText("Start");
  const follow = async (href: string) => {
    const a = document.createElement("a");
    a.href = href;
    document.body.appendChild(a);
    await act(async () => {
      fireEvent.click(a);
    });
    a.remove();
  };
  const path = "/spaces/" + otherWorkspace;
  await follow("/spaces/" + crypto.randomUUID() + "/day/2027-01-21");
  expect(read).toHaveBeenCalledTimes(1);
  flush.mockResolvedValueOnce(false);
  await follow(path + "/notes/" + id);
  expect(read).toHaveBeenCalledTimes(1);
  await follow(path + "/notes/" + crypto.randomUUID());
  expect(screen.getByText("Start")).toBeVisible();
  read.mockResolvedValueOnce({ ...to, notes: [{ ...to.notes[0], deletedAt: "now" }] });
  await follow(path + "/notes/" + id);
  expect(screen.getByText("Start")).toBeVisible();
  read.mockRejectedValueOnce("database");
  await follow(path + "/notes/" + id);
  expect(screen.getByText("Start")).toBeVisible();
  let finish!: (s: Snapshot) => void;
  const slow = new Promise<Snapshot>((resolve) => {
    finish = resolve;
  });
  read.mockReturnValueOnce(slow);
  await follow(path + "/day/2027-01-21");
  await follow(path + "/notes/" + id);
  expect(await screen.findByText("Destination")).toBeVisible();
  await act(async () => finish(to));
  expect(screen.getByText("Destination")).toBeVisible();
  await follow("/spaces/" + workspace + "/day/2027-01-21");
  expect(screen.getByText("/spaces/" + workspace + "/day/2027-01-21")).toBeVisible();
  expect(write).not.toHaveBeenCalled();
  expect(state.defaultWorkspaceId).toBe(workspace);
});
