import { test, today } from "./fixtures";
import { expect } from "@playwright/test";
import { expectHandleOnFirstLine, expectSavedMarkdown, putMarkdownNote } from "./editor-formatting-helpers";

for (const key of ["Home", "End"] as const) {
  test(`${key} uses the rendered line inside a wrapped paragraph`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const date = today;
    const text = "Длинная строка текста с переносами между словами. ".repeat(30).trim();
    await putMarkdownNote(page, date, text);
    await page.reload();
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
    const paragraph = page.locator(".ProseMirror > p").first();
    await expect(paragraph).toHaveText(text);
    const line = await paragraph.evaluate((element) => {
      const text = element.firstChild!;
      const characters = Array.from({ length: text.textContent!.length }, (_, index) => {
        const range = element.ownerDocument.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        const rect = range.getBoundingClientRect();
        return { index, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      });
      const lines = [...new Set(characters.map((character) => character.y))];
      const target = characters.filter((character) => character.y === lines[2] && character.width > 0);
      if (target.length < 10) throw new Error("Expected a wrapped interior line");
      const click = target[5]!;
      const last = target.at(-1)!;
      return {
        start: target[0]!.index,
        end: last.index + 1,
        x: click.x + click.width / 2,
        y: click.y + click.height / 2,
      };
    });
    expect(line.start).toBeGreaterThan(0);
    expect(line.end).toBeLessThan(text.length);
    await page.mouse.click(line.x, line.y);
    await page.keyboard.press(key);
    const offset = key === "Home" ? line.start : line.end;
    await expect
      .poll(() =>
        paragraph.evaluate((element) => {
          const selection = element.ownerDocument.getSelection();
          if (!selection?.isCollapsed || !selection.focusNode || !element.contains(selection.focusNode)) return null;
          const before = element.ownerDocument.createRange();
          before.selectNodeContents(element);
          before.setEnd(selection.focusNode, selection.focusOffset);
          return before.toString().length;
        }),
      )
      .toBe(offset);
    await expectHandleOnFirstLine(paragraph, page.locator(".editor-block-handle"));
    await page.keyboard.type("X");
    const expected = `${text.slice(0, offset)}X${text.slice(offset)}`;
    await expect(paragraph).toHaveText(expected);
    await expectSavedMarkdown(page, date, new RegExp(`^${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n?$`));
  });
}
