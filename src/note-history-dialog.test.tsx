import { fireEvent, screen, waitFor, within } from "@testing-library/dom";
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tFor } from "./i18n";
import type { Version } from "./model";
import { NoteActionsMenu } from "./note-actions-menu";
import { NoteHistoryDialog } from "./note-history-dialog";

const native = vi.hoisted(() => ({
  historyPage: vi.fn<typeof import("./platform").local.historyPage>(),
  historySnapshot: vi.fn<typeof import("./platform").local.historySnapshot>(),
}));
vi.mock("./platform", () => ({ local: native, attachmentUrl: vi.fn().mockResolvedValue("") }));

// KakDela components/note-history-dialog.test.tsx, desktop local storage instead of the account API.
// Viewer/read-only, BASIC menu admission, current/empty state, and lazy archived restore keep their UI assertions.
// Mobile duplicates, owner/legacy retention copy and the paid-capability 403 flow have no local counterpart.
// note-actions-history-access.test.tsx belongs to the web capability resolver, including its identity races.
const workspace = "10000000-0000-4000-8000-000000000002";
const noteId = "10000000-0000-4000-8000-000000000003";
const current = { title: null, markdown: "Текущий текст" };
const restore = vi.fn<(version: Version) => Promise<boolean>>();
let mounted: { root: Root; host: HTMLElement } | undefined;
let originalScrollIntoView: PropertyDescriptor | undefined;
const originalRangeRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");

beforeAll(() => {
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 18)],
  });
});

afterAll(() => {
  if (originalRangeRects) Object.defineProperty(Range.prototype, "getClientRects", originalRangeRects);
  else Reflect.deleteProperty(Range.prototype, "getClientRects");
});

async function renderMenu(readonly = false) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  mounted = { root, host };
  function Fixture() {
    const [historyOpen, setHistoryOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const t = tFor("ru");
    return (
      <>
        <NoteActionsMenu
          currentId={noteId}
          notes={[]}
          language="ru"
          readOnly={readonly}
          draft={false}
          ready
          exporting={false}
          trigger={trigger}
          commands={() => undefined}
          applyMarkdown={() => false}
          exportMarkdown={vi.fn()}
          openHistory={() => setHistoryOpen(true)}
          openConnections={vi.fn()}
          openDelete={vi.fn()}
          restore={vi.fn()}
          removePermanently={vi.fn()}
          t={t}
        />
        {historyOpen && (
          <NoteHistoryDialog
            workspace={workspace}
            noteId={noteId}
            current={current}
            journal
            language="ru"
            readonly={readonly}
            close={() => {
              setHistoryOpen(false);
              requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
            }}
            restore={restore}
            t={t}
          />
        )}
      </>
    );
  }
  await act(async () => root.render(<Fixture />));
}

const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });
const history = () => screen.getByRole("dialog", { name: "История версий" });

async function open() {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole("button", { name: "Действия заметки" }), { key: "Enter" });
  });
  const item = await screen.findByRole("menuitem", { name: /История версий/ });
  expect(item).not.toHaveAttribute("aria-disabled", "true");
  expect(item).not.toHaveClass("text-muted-foreground");
  expect(item).toHaveAccessibleName("История версий");
  expect(item.querySelector("svg.lucide-crown")).toBeNull();
  await click(item);
}

describe("note history shared menu", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    native.historyPage.mockResolvedValue({ revisions: [], nextCursor: null });
    restore.mockResolvedValue(true);
  });

  afterEach(async () => {
    if (mounted) {
      const { root, host } = mounted;
      mounted = undefined;
      await act(async () => root.unmount());
      host.remove();
    }
    if (originalScrollIntoView) Object.defineProperty(Element.prototype, "scrollIntoView", originalScrollIntoView);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  it("desktop opens read-only history without restore or a paid marker", async () => {
    const updatedAt = "2026-09-01T12:00:00Z";
    native.historyPage.mockResolvedValue({ revisions: [{ revision: 1, updatedAt }], nextCursor: null });
    native.historySnapshot.mockResolvedValue({
      revision: 1,
      updatedAt,
      title: "",
      markdown: "Старая обещанная версия",
    });
    await renderMenu(true);
    await open();
    await click(await screen.findByRole("button", { name: /1 сентября/ }));
    expect(await screen.findByText("Старая обещанная версия")).toBeVisible();
    expect(native.historySnapshot).toHaveBeenCalledWith(workspace, noteId, 1);
    expect(within(history()).queryByRole("heading", { name: "Без названия" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Восстановить эту версию" })).not.toBeInTheDocument();
    expect(restore).not.toHaveBeenCalled();
  });

  it("desktop opens history without a paid requirement", async () => {
    await renderMenu();
    await open();
    const dialog = history();
    expect(await within(dialog).findByText(/Пока нет сохранённых версий/)).toBeVisible();
    expect(native.historyPage).toHaveBeenCalledExactlyOnceWith(workspace, noteId, null);
    expect(within(dialog).getByRole("navigation", { name: "Версии заметки" })).toBeVisible();
    await click(within(dialog).getByRole("button", { name: "Закрыть" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(restore).not.toHaveBeenCalled();
  });

  it("desktop opens current state and the empty history", async () => {
    await renderMenu();
    await open();
    expect(history()).toBeVisible();
    expect(await screen.findByText(/Пока нет сохранённых версий/)).toBeVisible();
    expect(await screen.findByText("Текущий текст")).toBeVisible();
    expect(native.historyPage).toHaveBeenCalledExactlyOnceWith(workspace, noteId, null);
    expect(native.historySnapshot).not.toHaveBeenCalled();
  });

  it("loads one snapshot on selection, shows historical title and restores only after confirmation", async () => {
    const old = {
      revision: 1,
      updatedAt: "2026-09-08T12:00:00Z",
      title: "Старый заголовок",
      markdown: "**Старый текст**",
    };
    native.historyPage.mockResolvedValue({ revisions: [{ revision: 1, updatedAt: old.updatedAt }], nextCursor: null });
    native.historySnapshot.mockResolvedValue(old);
    await renderMenu();
    await open();
    const version = await screen.findByRole("button", { name: /8 сентября/ });
    expect(native.historyPage).toHaveBeenCalledExactlyOnceWith(workspace, noteId, null);
    expect(native.historySnapshot).not.toHaveBeenCalled();
    await click(version);
    expect(await screen.findByRole("heading", { name: "Старый заголовок" })).toBeVisible();
    expect((await screen.findByText("Старый текст")).tagName).toBe("STRONG");
    expect(native.historySnapshot).toHaveBeenCalledExactlyOnceWith(workspace, noteId, old.revision);
    await click(screen.getByRole("button", { name: "Восстановить эту версию" }));
    expect(restore).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "Восстановить эту версию?" });
    await click(within(confirm).getByRole("button", { name: "Восстановить" }));
    await waitFor(() => expect(restore).toHaveBeenCalledExactlyOnceWith(old));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "История версий" })).not.toBeInTheDocument());
  });
});
