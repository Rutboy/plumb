import { test, readNote, setTheme, today } from "./fixtures";
import { expect } from "@playwright/test";
import {
  expectHandleOnFirstLine,
  expectMenuNearBlock,
  expectSavedMarkdown,
  putMarkdownNote,
} from "./editor-formatting-helpers";

test.use({ viewport: { width: 1440, height: 900 } });

test("desktop + keeps the preview visible when the menu flips above it", async ({ page }, testInfo) => {
  const date = today;
  await putMarkdownNote(page, date, Array.from({ length: 9 }, (_, index) => `Абзац ${index + 1}`).join("\n\n"));
  await page.reload();
  const editor = page.locator(".ProseMirror");
  const target = editor.locator(":scope > p").last();
  await target.hover();
  await expectHandleOnFirstLine(target, page.locator(".editor-block-handle"));
  await page.getByRole("button", { name: "Добавить блок", exact: true }).click();
  const preview = editor.locator(".kakdela-block-insertion-preview");
  const menu = page.getByRole("menu", { name: "Добавить блок", exact: true });
  await expect(preview).toBeVisible();
  await expect(menu).toHaveAttribute("data-side", "top");
  await expectMenuNearBlock(preview, menu);
  const line = (await preview.boundingBox())!;
  const popup = (await menu.boundingBox())!;
  expect(popup.y + popup.height).toBeLessThanOrEqual(line.y + 1);
  await page.screenshot({ path: testInfo.outputPath("insertion-preview-above.png") });
  await page.keyboard.press("Escape");
  await expect(editor.locator(":scope > p")).toHaveCount(9);
});

for (const focused of [false, true]) {
  test(`desktop + fixes insertion target with editor focus=${focused}`, async ({ page }, testInfo) => {
    const date = today;
    await putMarkdownNote(page, date, "Первый\n\nВторой\n\nТретий\n\nЧетвёртый");
    if (focused) await setTheme(page, "dark");
    await page.reload();
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
    const editor = page.locator(".ProseMirror");
    const target = editor.locator(":scope > p").nth(2);
    await expect(target).toHaveText("Третий");
    if (focused) await editor.locator(":scope > p").first().click();
    else await expect(editor).not.toBeFocused();
    await target.hover();
    const handle = page.locator(".editor-block-handle");
    await expectHandleOnFirstLine(target, handle);
    await handle.getByRole("button", { name: "Добавить блок", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Добавить блок", exact: true });
    await expect(menu).toBeVisible();
    await handle.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    await expectHandleOnFirstLine(target, handle);
    const preview = editor.locator(".kakdela-block-insertion-preview");
    await expect(preview).toBeVisible();
    await expect(editor.locator(":scope > p:nth-of-type(3) + .kakdela-block-insertion-preview")).toHaveCount(1);
    await expectMenuNearBlock(preview, menu);
    // A selection/focus event while the dropdown is open must not retarget it.
    if (focused) {
      await editor.evaluate((element) => {
        const paragraph = element.querySelectorAll(":scope > p")[1];
        const range = document.createRange();
        range.setStart(paragraph.firstChild!, 1);
        range.collapse(true);
        document.getSelection()!.removeAllRanges();
        document.getSelection()!.addRange(range);
        element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      });
      await expect(menu).toBeVisible();
      await expectHandleOnFirstLine(target, handle);
      await expectMenuNearBlock(preview, menu);
    }
    await page.screenshot({ path: testInfo.outputPath("insertion-preview.png") });
    await menu.getByRole("menuitemradio", { name: "Заголовок 2", exact: true }).click();
    await expect(preview).toHaveCount(0);
    await page.keyboard.insertText("Вставленный");
    await expect(editor.locator(":scope > p:nth-of-type(3) + h2")).toHaveText("Вставленный");
    await expectSavedMarkdown(page, date, /^Первый\n\nВторой\n\nТретий\n\n## Вставленный\n\nЧетвёртый\n?$/);
  });
}

for (const block of ["## Цель", "* Цель\n* Другой", "* [ ] Цель\n* [x] Другой", "1. Пункт\n2. Другой\n\nЦель"]) {
  test(`desktop + previews after heading, bullet, task or post-list paragraph: ${block}`, async ({ page }) => {
    const date = today;
    await putMarkdownNote(page, date, `Первый\n\n${block}\n\nПоследний`);
    await page.reload();
    const editor = page.locator(".ProseMirror");
    const target = editor.locator("p, h2").filter({ hasText: /^Цель$/ });
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await target.hover();
    await expectHandleOnFirstLine(target, page.locator(".editor-block-handle"));
    await page.getByRole("button", { name: "Добавить блок", exact: true }).click();
    const preview = editor.locator(".kakdela-block-insertion-preview");
    await expect(preview).toBeVisible();
    const menu = page.getByRole("menu", { name: "Добавить блок", exact: true });
    await expect(menu).toBeVisible();
    await expectMenuNearBlock(preview, menu);
    await expect(preview.locator("xpath=following-sibling::*[1]")).toHaveText("Последний");
    await menu.getByRole("menuitemradio", { name: "Заголовок 3", exact: true }).click();
    await page.keyboard.insertText("Добавлен");
    await expect(editor.locator(":scope > h3 + p")).toHaveText("Последний");
    await expect(target).toHaveText("Цель");
  });
}

test("desktop + cancellation preserves Markdown, caret and autosave", async ({ page }) => {
  const date = today;
  await putMarkdownNote(page, date, "Первый\n\nВторой\n\nТретий");
  await page.reload();
  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.locator(":scope > p").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  const caret = () =>
    editor.evaluate(() => {
      const selection = document.getSelection()!;
      return {
        anchor: selection.anchorNode?.textContent,
        offset: selection.anchorOffset,
        focus: selection.focusOffset,
      };
    });
  const originalCaret = await caret();
  const originalMarkdown = (await readNote(page, date)).markdown;
  const initialRevision = (await readNote(page, date)).revision;
  for (const close of ["Escape", "outside"]) {
    await editor.locator(":scope > p").nth(2).hover();
    await page.getByRole("button", { name: "Добавить блок", exact: true }).click();
    await expect(editor.locator(".kakdela-block-insertion-preview")).toBeVisible();
    if (close === "Escape") await page.keyboard.press("Escape");
    else await page.locator("main").getByRole("heading").first().click();
    await expect(page.getByRole("menu", { name: "Добавить блок", exact: true })).toBeHidden();
    await expect(editor.locator(".kakdela-block-insertion-preview")).toHaveCount(0);
    await expect(editor.locator(":scope > p")).toHaveText(["Первый", "Второй", "Третий"]);
    if (close === "Escape") expect(await caret()).toEqual(originalCaret);
  }
  // Observe beyond the real autosave debounce, including a menu closed without a choice.
  await page.waitForTimeout(800);
  expect((await readNote(page, date)).revision).toBe(initialRevision);
  expect((await readNote(page, date)).markdown).toBe(originalMarkdown);
});

for (const level of [1, 2, 3]) {
  test(`desktop + nested list level ${level} inserts at its preview`, async ({ page }) => {
    const date = today;
    await putMarkdownNote(
      page,
      date,
      "Первый\n\n1. Родитель\n   1. Дочерний\n      1. Внук\n      2. Другой внук\n   2. Другой дочерний\n2. Другой родитель\n\nПосле списка",
    );
    await page.reload();
    const editor = page.locator(".ProseMirror");
    const target = editor
      .locator("p")
      .filter({ hasText: new RegExp(`^${["Родитель", "Дочерний", "Внук"][level - 1]}$`) });
    await expect(target).toBeVisible();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await target.hover();
    const handle = page.locator(".editor-block-handle");
    await expectHandleOnFirstLine(target, handle);
    await handle.getByRole("button", { name: "Добавить блок", exact: true }).click();
    const preview = editor.locator(".kakdela-block-insertion-preview");
    await expect(preview).toBeVisible();
    const container = target.locator("xpath=ancestor::ol[1]");
    await expect(container.locator("xpath=following-sibling::*[1]")).toHaveClass(/kakdela-block-insertion-preview/);
    const menu = page.getByRole("menu", { name: "Добавить блок", exact: true });
    await expectMenuNearBlock(preview, menu);
    await menu.getByRole("menuitemradio", { name: "Заголовок 2", exact: true }).click();
    await page.keyboard.insertText("Вставленный");
    await expect(container.locator("xpath=following-sibling::*[1]")).toHaveText("Вставленный");
    await expect(editor.locator("h2")).toHaveText("Вставленный");
    await expect(editor.locator("ol")).toHaveCount(3);
    await expect(target).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("h2")).toHaveCount(0);
  });
}
