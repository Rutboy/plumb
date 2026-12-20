import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { tFor } from "./i18n";
import { NoteDeleteConfirmation } from "./note-delete-confirmation";

const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (label: string) =>
  Array.from(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((item) => item.textContent === label)!;
const escape = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

async function setup(confirm: () => Promise<boolean>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  function Fixture() {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={trigger} type="button" onClick={() => setOpen(true)}>
          Note actions
        </button>
        {open && (
          <NoteDeleteConfirmation
            title="A local note"
            t={tFor("en")}
            confirm={confirm}
            close={() => setOpen(false)}
            restoreFocus={() => trigger.current?.focus()}
          />
        )}
      </>
    );
  }
  await act(async () => root.render(<Fixture />));
  const trigger = host.querySelector("button")!;
  trigger.focus();
  await act(async () => trigger.click());
  return {
    trigger,
    async dispose() {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("focuses Cancel and restores focus without deleting", async () => {
  const confirm = vi.fn(async () => true);
  const fixture = await setup(confirm);
  try {
    expect(dialog()).toHaveAccessibleName("Delete note?");
    expect(dialog()).toHaveAccessibleDescription("“A local note” will be moved to Trash.");
    expect(button("Cancel")).toHaveFocus();
    await act(async () => button("Cancel").click());
    expect(dialog()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(fixture.trigger);
    await act(async () => fixture.trigger.click());
    await act(async () => escape());
    expect(dialog()).toBeNull();
    await expect.poll(() => document.activeElement).toBe(fixture.trigger);
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    await fixture.dispose();
  }
});

it("keeps the confirmation open through pending and failed work, then closes after retry", async () => {
  let settle!: (ok: boolean) => void;
  const result = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const confirm = vi.fn().mockReturnValueOnce(result).mockResolvedValueOnce(true);
  const fixture = await setup(confirm);
  try {
    await act(async () => {
      const deleteButton = button("Delete");
      deleteButton.click();
      deleteButton.click();
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dialog()).toHaveAttribute("aria-busy", "true");
    expect(button("Delete")).toBeDisabled();
    expect(button("Cancel")).toBeDisabled();
    await act(async () => escape());
    expect(dialog()).toBeInTheDocument();

    await act(async () => settle(false));
    expect(dialog()?.querySelector('[role="alert"]')).toHaveTextContent("Could not delete note");
    expect(button("Delete")).toBeEnabled();
    await act(async () => button("Delete").click());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
  } finally {
    await fixture.dispose();
  }
});
