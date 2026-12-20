import { editorViewCtx } from "@milkdown/kit/core";
import { setLanguage } from "@/i18n";
import { fireEvent, screen, waitFor } from "@testing-library/dom";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { KakDelaEditor } from "../../../editor";
import { menuAPI } from ".";

let editor: KakDelaEditor | undefined;
let fixtureTimeouts: MockInstance<typeof setTimeout>;

beforeEach(() => {
  setLanguage("ru");
  fixtureTimeouts = vi.spyOn(globalThis, "setTimeout");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(0, 0, 10, 18)],
  });
});
afterEach(async () => {
  setLanguage("en");
  await editor?.destroy();
  editor = undefined;
  // Cancel the fixture's remaining Milkdown timers before jsdom teardown.
  for (const timeout of fixtureTimeouts.mock.results) {
    if (timeout.type === "return") clearTimeout(timeout.value);
  }
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  { experience: "mobile", matches: false, mobile: true },
  { experience: "desktop", matches: false, mobile: false },
  { experience: "desktop", matches: true, mobile: true },
] as const)(
  "$experience editor with media match=$matches uses mobile menu=$mobile and shared commands",
  async ({ experience, matches, mobile }) => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches, addEventListener() {}, removeEventListener() {} })),
    );
    const root = document.createElement("div");
    document.body.append(root);
    editor = new KakDelaEditor({ root, experience, initialValue: "" });
    await editor.create();
    editor.editor.action((ctx) => {
      ctx.get(editorViewCtx).setProps({ handleScrollToSelection: () => true });
      ctx.get(menuAPI.key).show(0);
    });
    const menu = await screen.findByRole("menu", { name: "Добавить блок" });
    expect(menu.getAttribute("data-presentation")).toBe(mobile ? "mobile" : null);
    fireEvent.click(screen.getByRole("menuitem", { name: "Таблица" }));
    await waitFor(() => expect(root.querySelector(".milkdown-table-block")).not.toBeNull());
    expect(editor.getMarkdown()).toContain("|");
  },
);

it.each(["desktop", "mobile"] as const)(
  "updates an already open %s slash menu as its query changes",
  async (experience) => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
    );
    const root = document.createElement("div");
    document.body.append(root);
    editor = new KakDelaEditor({ root, experience, initialValue: "" });
    await editor.create();
    const view = editor.editor.action((ctx) => ctx.get(editorViewCtx));
    view.setProps({ handleScrollToSelection: () => true });
    view.focus();
    view.dispatch(view.state.tr.insertText("/"));
    const menu = await screen.findByRole("menu", { name: "Добавить блок" });
    const items = () => menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]');
    const labels = () => Array.from(items(), (item) => item.textContent);
    const unfiltered = labels();
    expect(unfiltered).toContain("Таблица");

    // Let the menu open before typing: one fast transaction can hide a stale render.
    view.dispatch(view.state.tr.insertText("заг"));
    await waitFor(() => expect(labels()).toEqual(["Заголовок 1", "Заголовок 2", "Заголовок 3"]));
    expect(items()[0]).toHaveAttribute("data-selected", "true");
    expect(view.hasFocus()).toBe(true);

    view.dispatch(view.state.tr.delete(2, 5));
    await waitFor(() => expect(labels()).toEqual(unfiltered));
    expect(screen.getByRole("menu", { name: "Добавить блок" })).toBe(menu);
    expect(view.hasFocus()).toBe(true);

    view.dispatch(view.state.tr.insertText("заг"));
    await waitFor(() => expect(items()).toHaveLength(3));
    // The external editor can commit the filtered DOM before React replaces its
    // window keydown effect. Flush that effect before sending the next key.
    await act(() => Promise.resolve());
    fireEvent.keyDown(view.dom, { key: "ArrowDown" });
    await waitFor(() => expect(items()[1]).toHaveAttribute("data-selected", "true"));
    fireEvent.keyDown(view.dom, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Добавить блок" })).toBeNull());
    expect(root.querySelectorAll(".ProseMirror > h2")).toHaveLength(1);
    expect(editor.getMarkdown()).not.toContain("/заг");
  },
);
