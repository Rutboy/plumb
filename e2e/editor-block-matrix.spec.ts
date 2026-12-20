import { expect, type Page } from "@playwright/test";
import { importAudio, importImage, openNote, test } from "./fixtures";
import { table, footnoteDefinition } from "../tests/fixtures/editor-audit/corpus";
import { dragBetweenCells, tableCell, expectSelectedCells } from "./editor-formatting-helpers";

// Same grip and history contract as editor-block-move and ED-26. Test the
// rendered item, the saved Markdown and a fresh editor for every kind.
type Scenario = {
  kind: string;
  body: string | ((page: Page) => Promise<string>);
  marker: string;
  list?: boolean;
  media?: boolean;
  suffix?: string;
};
const scenarios: Scenario[] = [
  { kind: "paragraph", body: "Review **bold** and *emphasis*", marker: "**bold**" },
  { kind: "heading", body: "## Section", marker: "## Section" },
  { kind: "bullet list", body: "* Parent\n  * Child", marker: "Child", list: true },
  { kind: "ordered list", body: "7. Parent\n8. Next", marker: "7. Parent", list: true },
  { kind: "nested checklist", body: "* [ ] Parent\n  * [x] Child", marker: "[x] Child", list: true },
  { kind: "quote", body: "> Quoted **line**", marker: "Quoted **line**" },
  { kind: "callout", body: "> [!note]\n> A **callout**", marker: "A **callout**" },
  { kind: "divider", body: "***", marker: "***" },
  { kind: "code", body: "```ts\nconst flag = true;\n```", marker: "const flag = true;" },
  { kind: "table", body: table("Grid", 2, 2), marker: "Grid 1" },
  { kind: "link", body: "Read [article](https://example.invalid/path)", marker: "https://example.invalid/path" },
  { kind: "wiki and tag", body: "See [[Target|Alias]] #project", marker: "[[Target|Alias]] #project" },
  { kind: "footnote reference", body: "Reference[^f]", marker: "Reference[^f]", suffix: "\n\n" + footnoteDefinition },
  {
    kind: "image",
    body: async (page) => "![Photo|240](/api/images/" + (await importImage(page)).id + ' "Caption")',
    marker: "/api/images/",
    media: true,
  },
  {
    kind: "audio",
    body: async (page) => "[Audio](" + (await importAudio(page)) + ")",
    marker: "/api/audio/",
    media: true,
  },
];
for (const scenario of scenarios) {
  test("grip, history and reopen · " + scenario.kind, async ({ page }) => {
    const body = typeof scenario.body === "string" ? scenario.body : await scenario.body(page);
    const { editor, read, reopen } = await openNote(
      page,
      ["Before", body, "After", "Last"].join("\n\n") + (scenario.suffix ?? ""),
    );
    const blocks = editor.locator(":scope > p:first-of-type, :scope > p:first-of-type ~ :not(.ProseMirror-widget)");
    await expect(blocks.first()).toHaveText("Before");
    await expect(blocks.nth(2)).toHaveText("After");
    const original = await read();
    const showMenu = async (index: number) => {
      const block = blocks.nth(index);
      if (scenario.list) await block.locator("li p").first().hover();
      else await block.hover();
      await page.getByRole("button", { name: "Действия блока", exact: true }).click();
      const menu = page.getByRole("menu", { name: /^Действия блока ·/ });
      if (scenario.list) {
        await expect(menu).toBeVisible();
        const whole = menu.getByRole("menuitem", { name: "Выбрать весь список" });
        if (index === 1 || (await whole.isVisible())) await whole.click();
        await expect(block).toHaveClass(/kakdela-block-actions-scope/);
      }
      return menu;
    };
    const order = async (moved: boolean) => {
      await expect(blocks.nth(moved ? 1 : 2)).toHaveText("After");
      await expect
        .poll(async () => {
          const text = (await read()).markdown;
          return text.includes(scenario.marker) && text.indexOf("After") < text.indexOf(scenario.marker) === moved;
        })
        .toBe(true);
      const saved = await read();
      expect(saved.checklist).toEqual(original.checklist);
      expect(saved.wikiBindings).toEqual(original.wikiBindings);
      if (scenario.suffix) expect(saved.markdown).toContain(footnoteDefinition);
      if (scenario.media) expect(saved.markdown).toContain(body.match(/\/api\/[a-z]+\/[a-f0-9-]+/)![0]);
    };
    const menu = await showMenu(1);
    if (scenario.media) await expect(menu.getByRole("menuitem", { name: "Дублировать" })).toBeDisabled();
    await menu.getByRole("menuitem", { name: "Переместить ниже" }).click();
    await order(true);
    await page.keyboard.press("Control+z");
    await order(false);
    await page.keyboard.press("Control+Shift+z");
    await order(true);
    const moved = await read();
    if (!scenario.media) {
      const count = await blocks.count();
      await (await showMenu(2)).getByRole("menuitem", { name: "Дублировать" }).click();
      await expect(blocks).toHaveCount(count + 1);
      if (scenario.kind === "ordered list") {
        // Markdown needs different delimiters to keep adjacent ordered lists separate.
        await expect(editor.locator(':scope > ol[start="7"]')).toHaveCount(2);
        await expect.poll(async () => (await read()).markdown).toContain("7. Parent\n8. Next\n\n7) Parent\n8) Next");
      } else {
        await expect.poll(async () => (await read()).markdown.split(scenario.marker).length - 1).toBe(2);
      }
      await page.keyboard.press("Control+z");
      await expect(blocks).toHaveCount(count);
      await expect.poll(async () => (await read()).markdown).toBe(moved.markdown);
    }
    await reopen();
    await order(true);
    expect((await read()).markdown).toBe(moved.markdown);
    if (!scenario.media) {
      if (scenario.kind === "table") {
        // The original table grip deliberately leaves the native cell
        // selection alone. Cut the grid with its real CellSelection.
        const grid = editor.locator("table.children");
        await dragBetweenCells(page, tableCell(grid, "A1"), tableCell(grid, "B3"));
        await expectSelectedCells(grid, ["A1", "B1", "A2", "B2", "A3", "B3"]);
      } else {
        await showMenu(2);
        await editor.focus();
      }
      await page.keyboard.press("Control+x");
      await expect.poll(async () => (await read()).markdown).not.toContain(scenario.marker);
      // Milkdown adds an empty caret landing paragraph after footnote definitions.
      await expect(blocks.nth(scenario.kind === "table" ? 3 : 2)).toHaveText("Last");
      if (scenario.kind === "table") await expect(editor.locator("th, td")).toHaveText(["", "", "", "", "", ""]);
      await page.keyboard.press("Control+z");
      await expect.poll(async () => (await read()).markdown).toBe(moved.markdown);
      await order(true);
      const target = await openNote(page, "Destination");
      await target.editor.locator("p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Control+v");
      await expect.poll(async () => (await target.read()).markdown).toContain(scenario.marker);
      const pasted = await target.read();
      expect(pasted.markdown).toContain("Destination");
      if (scenario.suffix) expect(pasted.markdown).toContain(footnoteDefinition);
      if (original.checklist?.length) {
        expect(pasted.checklist).toHaveLength(original.checklist.length);
        expect(pasted.checklist!.every((item) => !original.checklist!.some((prev) => prev.id === item.id))).toBe(true);
      }
      await target.reopen();
      expect((await target.read()).markdown).toBe(pasted.markdown);
    }
  });
}
