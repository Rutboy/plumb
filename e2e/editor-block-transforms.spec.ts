import { test, openNote, today } from "./fixtures";
import { expect } from "@playwright/test";
import {
  putMarkdownNote,
  expectSavedMarkdown,
  openDesktopBlockMenu,
  transformDesktopBlock,
  expectHandleOnFirstLine,
} from "./editor-formatting-helpers";

for (const level of [2, 3]) {
  test(`desktop nested level ${level}: pointer path keeps target, transform and history preserve ancestors`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const date = today;
    await putMarkdownNote(
      page,
      date,
      "1. Parent A\n   1. Child A\n      1. Grandchild A\n      2. Grandchild B\n   2. Child B\n2. Parent B",
    );
    await page.reload();
    await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
    const editor = page.locator(".ProseMirror");
    const handle = page.locator(".editor-block-handle");
    // Leave the caret in the root: hover must own the command independently.
    await editor
      .locator("p")
      .filter({ hasText: /^Parent A$/ })
      .click();
    for (const text of ["Parent A", "Child B", "Grandchild B", "Child A", "Parent B"]) {
      const paragraph = editor.locator("p").filter({ hasText: new RegExp(`^${text}$`) });
      await paragraph.hover();
      await expectHandleOnFirstLine(paragraph, handle);
    }
    const targetText = level === 2 ? "Child B" : "Grandchild B";
    const paragraph = editor.locator("p").filter({ hasText: new RegExp(`^${targetText}$`) });
    await paragraph.hover();
    await expectHandleOnFirstLine(paragraph, handle);
    const button = handle.getByRole("button", { name: "Преобразовать блок", exact: true });
    const buttonBox = (await button.boundingBox())!;
    // Exercise the gap and ancestor gutters, not a teleport to the button.
    await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2, { steps: 20 });
    await expectHandleOnFirstLine(paragraph, handle);
    await button.click();
    const preview = editor.locator(".kakdela-block-transform-preview");
    await expect(preview).toHaveCount(1);
    await expect(preview).not.toContainText("Parent");
    if (level === 3) await expect(preview).not.toContainText("Child");
    await page.getByRole("menuitemradio", { name: "Список задач", exact: true }).click();
    await expect(editor).toBeFocused();
    await expect(editor.locator(":scope > ol")).toHaveCount(1);
    await expect(editor.locator("ol")).toHaveCount(2);
    await expect(editor.locator("ul")).toHaveCount(1);
    await expect(editor.locator(".label.unchecked")).toHaveCount(2);
    const expected =
      level === 2
        ? /^1\. Parent A\n\s+[*-] \[ \] Child A\n\s+1\. Grandchild A\n\s+2\. Grandchild B\n\s+[*-] \[ \] Child B\n2\. Parent B\n?$/
        : /^1\. Parent A\n\s+1\. Child A\n\s+[*-] \[ \] Grandchild A\n\s+[*-] \[ \] Grandchild B\n\s+2\. Child B\n2\. Parent B\n?$/;
    await expectSavedMarkdown(page, date, expected);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor.locator("ol")).toHaveCount(3);
    await expect(editor.locator("ul")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expectSavedMarkdown(page, date, expected);
    await page.reload();
    await expect(editor.locator("ol")).toHaveCount(2);
    await expect(editor.locator(".label.unchecked")).toHaveCount(2);
  });
}

test("desktop преобразует текущий paragraph в quote, bullet и ordered без потери текста", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(page, date!, "Преобразуемый текст");
  await page.reload();

  const editor = page.locator(".ProseMirror");
  const paragraph = editor.locator(":scope > p");
  const paragraphMenu = await openDesktopBlockMenu(page, paragraph, "Преобразовать блок");
  await expect(paragraphMenu.getByRole("menuitemradio", { name: "Обычный текст", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await paragraphMenu.getByRole("menuitemradio", { name: "Цитата", exact: true }).click();

  const quote = editor.locator(":scope > blockquote");
  await expect(quote).toHaveText("Преобразуемый текст");
  await expect(editor.locator(":scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date!, /^> Преобразуемый текст\n?$/);

  const quoteMenu = await openDesktopBlockMenu(page, quote, "Преобразовать блок");
  await expect(quoteMenu.getByRole("menuitemradio", { name: "Цитата", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await quoteMenu.getByRole("menuitemradio", { name: "Маркированный список", exact: true }).click();

  const bulletList = editor.locator(":scope > ul");
  await expect(bulletList.locator(".content-dom > p")).toHaveText(["Преобразуемый текст"]);
  await expect(editor.locator(":scope > blockquote, :scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date!, /^[-*+] Преобразуемый текст\n?$/);

  const bulletMenu = await openDesktopBlockMenu(page, bulletList, "Преобразовать блок");
  await expect(bulletMenu.getByRole("menuitemradio", { name: "Маркированный список", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await bulletMenu.getByRole("menuitemradio", { name: "Нумерованный список", exact: true }).click();

  const orderedList = editor.locator(":scope > ol");
  await expect(orderedList.locator(".content-dom > p")).toHaveText(["Преобразуемый текст"]);
  await expect(editor.locator(":scope > ul, :scope > blockquote, :scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date!, /^1\. Преобразуемый текст\n?$/);

  await page.keyboard.press("End");
  await page.keyboard.insertText(" — продолжение");
  await expect(orderedList.locator(".content-dom > p")).toHaveText(["Преобразуемый текст — продолжение"]);
  await expectSavedMarkdown(page, date!, /^1\. Преобразуемый текст — продолжение\n?$/);
});

test("desktop преобразует список целиком, а один Undo возвращает исходный тип", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(page, date!, "- Первый\n- Второй");
  await page.reload();

  const editor = page.locator(".ProseMirror");
  const bulletList = editor.locator(":scope > ul");
  await expect(bulletList.locator(".content-dom > p")).toHaveText(["Первый", "Второй"]);
  await transformDesktopBlock(page, bulletList, "Нумерованный список");

  const orderedList = editor.locator(":scope > ol");
  await expect(orderedList.locator(".content-dom > p")).toHaveText(["Первый", "Второй"]);
  await expect(editor.locator(":scope > ul, :scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date!, /^1\. Первый\n2\. Второй\n?$/);

  await page.keyboard.press("ControlOrMeta+z");
  await expect(bulletList.locator(".content-dom > p")).toHaveText(["Первый", "Второй"]);
  await expect(editor.locator(":scope > ol, :scope > p")).toHaveCount(0);
  await expectSavedMarkdown(page, date!, /^[-*+] Первый\n[-*+] Второй\n?$/);

  await transformDesktopBlock(page, bulletList, "Нумерованный список");
  await transformDesktopBlock(page, orderedList, "Список задач");

  const taskList = editor.locator(":scope > ul");
  await expect(taskList.locator(".content-dom > p")).toHaveText(["Первый", "Второй"]);
  await expect(taskList.locator(".label.unchecked")).toHaveCount(2);
  await expect(editor.locator(":scope > ol, :scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date!, /^[-*+] \[ \] Первый\n[-*+] \[ \] Второй\n?$/);
});

test("desktop quote в список сохраняет inline formatting и ссылку", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(page, date!, "> **Важная** [мысль](https://example.com)");
  await page.reload();

  const editor = page.locator(".ProseMirror");
  await transformDesktopBlock(page, editor.locator(":scope > blockquote"), "Маркированный список");

  const list = editor.locator(":scope > ul");
  await expect(list.locator(".content-dom > p")).toHaveText(["Важная мысль"]);
  await expect(list.locator("strong")).toHaveText("Важная");
  await expect(list.getByRole("link", { name: "мысль", exact: true })).toHaveAttribute("href", "https://example.com");
  await expect(editor.locator(":scope > blockquote, :scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date!, /^[-*+] \*\*Важная\*\* \[мысль\]\(https:\/\/example\.com\)\n?$/);
});

test("regular note использует тот же desktop transform и сохраняет Markdown", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  const { editor, read } = await openNote(page, "Текст обычной заметки");
  await expect(editor.locator(":scope > p")).toHaveText("Текст обычной заметки");
  await transformDesktopBlock(page, editor.locator(":scope > p"), "Цитата");

  await expect(editor.locator(":scope > blockquote")).toHaveText("Текст обычной заметки");
  await expect(editor.locator(":scope > p")).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect
    .poll(async () => {
      return (await read()).markdown;
    })
    .toMatch(/^> Текст обычной заметки\n?$/);
});

test("desktop multi-selection transforms four paragraphs into one ordered list and preserves selection/Undo", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  const texts = ["Первый абзац", "Второй абзац", "Третий абзац", "Четвёртый абзац"];
  await putMarkdownNote(page, date, texts.join("\n\n"));
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  const editor = page.locator(".ProseMirror");
  const paragraphs = editor.locator(":scope > p");
  await expect(paragraphs).toHaveText(texts);
  const first = (await paragraphs.first().boundingBox())!;
  const last = (await paragraphs.last().boundingBox())!;
  await page.mouse.move(first.x + 1, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width - 1, last.y + last.height / 2, { steps: 12 });
  await page.mouse.up();
  const selectedText = () =>
    page.evaluate(() => {
      const selection = window.getSelection();
      if (!selection?.rangeCount) return "";
      // Native selection text also includes the node view's list labels.
      return Array.from(selection.getRangeAt(0).cloneContents().querySelectorAll("p"))
        .map((node) => node.textContent)
        .join(" ");
    });
  await expect.poll(selectedText).toBe(texts.join(" "));
  // Do not click the paragraph again: the existing range must reach the command.
  await page.getByRole("button", { name: "Преобразовать блок", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Преобразовать блок", exact: true });
  await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(4);
  await page.screenshot({ path: testInfo.outputPath("multi-block-preview.png") });
  await menu.getByRole("menuitemradio", { name: "Нумерованный список", exact: true }).click();
  await expect(editor.locator(":scope > ol")).toHaveCount(1);
  await expect(editor.locator(":scope > ol > .milkdown-list-item-block")).toHaveCount(4);
  await expect(editor.locator("ol p")).toHaveText(texts);
  await expect(paragraphs).toHaveCount(0);
  await expect(editor.locator(".kakdela-block-transform-preview")).toHaveCount(0);
  await expect.poll(selectedText).toBe(texts.join(" "));
  await expectSavedMarkdown(
    page,
    date,
    /^1\. Первый абзац\n2\. Второй абзац\n3\. Третий абзац\n4\. Четвёртый абзац\n?$/,
  );
  await page.keyboard.press("ControlOrMeta+z");
  await expect(paragraphs).toHaveText(texts);
  await expect(editor.locator(":scope > ol")).toHaveCount(0);
  await expect.poll(selectedText).toBe(texts.join(" "));
});
