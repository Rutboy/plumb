import { act, type ComponentProps, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { tFor } from "./i18n";
import { NoteConnectionsDialog } from "./note-connections-dialog";

// KakDela components/note-connections-dialog.test.tsx, through the local navigation callback.
let mounted: { root: Root; host: HTMLElement } | undefined;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

async function setup(backlinks: ComponentProps<typeof NoteConnectionsDialog>["backlinks"] = []) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  mounted = { root, host };
  const openNote = vi.fn();
  const onClose = vi.fn();
  const restoreFocus = vi.fn();
  function Fixture() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Связи
        </button>
        {open && (
          <NoteConnectionsDialog
            backlinks={backlinks}
            outgoing={[]}
            onOpen={openNote}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            restoreFocus={restoreFocus}
            t={tFor("ru")}
          />
        )}
      </>
    );
  }
  await act(async () => root.render(<Fixture />));
  return {
    openNote,
    onClose,
    restoreFocus,
    reopen: () => act(async () => host.querySelector("button")?.click()),
  };
}

afterEach(async () => {
  if (mounted) {
    const { host, root } = mounted;
    mounted = undefined;
    await act(async () => root.unmount());
    host.remove();
  }
  vi.unstubAllGlobals();
});

const button = (text: string) => {
  const target = Array.from(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
    (element) => element.textContent?.trim() === text,
  );
  expect(target).toHaveAccessibleName(text);
  return target!;
};

it("shows a compact saved-state empty panel", async () => {
  const { openNote, onClose } = await setup();
  expect(dialog()).toHaveAccessibleName("Связи");
  const empty = Array.from(dialog()?.querySelectorAll("p") ?? []).find((item) =>
    item.textContent?.startsWith("Обратных ссылок пока нет"),
  );
  expect(empty).toBeVisible();
  expect(openNote).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("groups multiple reference contexts and links to the source occurrence", async () => {
  const { openNote, reopen } = await setup([
    {
      id: "source",
      title: "Встреча",
      references: [
        { ordinal: 0, before: "Обсудили ", label: "Стратегия", after: " на встрече" },
        { ordinal: 2, before: "Продолжили ", label: "Стратегия", after: "" },
      ],
    },
  ]);
  const source = button("Встреча");
  const first = button("Обсудили Стратегия на встрече");
  const second = button("Продолжили Стратегия");
  expect(first.closest("ul")).toBe(second.closest("ul"));
  expect(source.parentElement).toContainElement(first);
  expect(first.querySelector("mark")).toHaveTextContent("Стратегия");
  expect(second.querySelector("mark")).toHaveTextContent("Стратегия");

  await act(async () => source.click());
  expect(openNote).toHaveBeenNthCalledWith(1, "source");
  await reopen();
  await act(async () => button("Обсудили Стратегия на встрече").click());
  expect(openNote).toHaveBeenNthCalledWith(2, "source", 0);
  await reopen();
  await act(async () => button("Продолжили Стратегия").click());
  expect(openNote).toHaveBeenNthCalledWith(3, "source", 2);
});

it("leaves focus to the destination reference when navigating from the dialog", async () => {
  const { openNote, onClose, restoreFocus } = await setup([
    {
      id: "source",
      title: "Встреча",
      references: [{ ordinal: 2, before: "Обсудили ", label: "Стратегия", after: "" }],
    },
  ]);
  await act(async () => button("Обсудили Стратегия").click());
  expect(openNote).toHaveBeenCalledWith("source", 2);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(restoreFocus).not.toHaveBeenCalled();
});
