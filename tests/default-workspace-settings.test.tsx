import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLanguage, tFor } from "@/i18n";
import { SettingsDialog } from "@/settings-dialog";

const fixtures = vi.hoisted(() => ({
  mobile: false,
  spaces: [
    { id: "10000000-0000-4000-8000-000000000001", name: "Personal" },
    { id: "20000000-0000-4000-8000-000000000002", name: "Project" },
  ],
}));

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => fixtures.mobile }));
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({ activeSpace: fixtures.spaces[0], spaces: fixtures.spaces }),
}));
vi.mock("@/components/meeting-folder-settings", () => ({ MeetingFolderSettings: () => null }));

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

function setup(mobile: boolean) {
  fixtures.mobile = mobile;
  setLanguage("en");
  const save = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
  const close = vi.fn();
  function Settings() {
    const [open, setOpen] = useState(true);
    const [preferred, setPreferred] = useState(fixtures.spaces[0].id);
    return open ? (
      <SettingsDialog
        settings={{ language: "en", theme: "light" }}
        defaultWorkspaceId={preferred}
        t={tFor("en")}
        onChange={() => {}}
        onBackup={() => {}}
        onRestore={() => {}}
        onSaveDefaultWorkspace={async (id) => {
          await save(id);
          setPreferred(id);
        }}
        onClose={() => {
          close();
          setOpen(false);
        }}
      />
    ) : null;
  }
  render(<Settings />);
  if (mobile) fireEvent.click(screen.getByRole("button", { name: "General" }));
  return { save, close };
}

const select = () => screen.getByRole("combobox", { name: "Default workspace" });
const saveButton = () => screen.getByRole("button", { name: "Save" });

async function choose(name: string) {
  fireEvent.keyDown(select(), { key: "Enter" });
  const list = await screen.findByRole("listbox");
  expect(within(list).getAllByRole("option")).toHaveLength(2);
  fireEvent.click(within(list).getByRole("option", { name }));
}

it.each([false, true])("saves only on success and retains the draft across sections (compact=%s)", async (mobile) => {
  const { save } = setup(mobile);
  save.mockRejectedValueOnce("database");
  expect(select()).toHaveTextContent("Personal");
  expect(select()).toHaveAccessibleDescription("This workspace will open when Plumb starts.");
  expect(screen.getByRole("button", { name: "About the default workspace" })).toBeVisible();
  await choose("Project");
  expect(save).not.toHaveBeenCalled();
  if (mobile) fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "Storage" }));
  if (mobile) fireEvent.click(screen.getByRole("button", { name: "Back" }));
  fireEvent.click(screen.getByRole("button", { name: "General" }));
  expect(select()).toHaveTextContent("Project");
  fireEvent.click(saveButton());
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the default workspace");
  expect(select()).toHaveTextContent("Project");
  fireEvent.click(saveButton());
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument());
  expect(save.mock.calls).toEqual([[fixtures.spaces[1].id], [fixtures.spaces[1].id]]);
  expect(select()).toHaveTextContent("Project");
});

it("clears the draft on reverting and asks before discarding it on close", async () => {
  const { save, close } = setup(false);
  await choose("Project");
  await choose("Personal");
  expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  await choose("Project");
  const closeButton = screen.getByRole("button", { name: "Close" });
  closeButton.focus();
  fireEvent.click(closeButton);
  const prompt = await screen.findByRole("alertdialog", { name: "Close without saving?" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(within(prompt).getByRole("button", { name: "Continue editing" }));
  await waitFor(() => expect(closeButton).toHaveFocus());
  expect(select()).toHaveTextContent("Project");
  fireEvent.click(closeButton);
  fireEvent.click(await screen.findByRole("button", { name: "Close without saving" }));
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});
