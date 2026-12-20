import { test, lookupNote, today } from "./fixtures";
import { expect } from "@playwright/test";
import {
  expectMenuNearBlock,
  putMarkdownNote,
  expectSavedMarkdown,
  addDesktopBlock,
  expectCollapsedCaretAtTextEnd,
} from "./editor-formatting-helpers";

test("desktop плюс заменяет первую пустую строку маркированным списком", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  expect(date).toBeTruthy();

  const editor = page.locator(".ProseMirror");
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(page.locator(".milkdown-top-bar")).toHaveCount(0);
  await expect(editor.locator(".kakdela-editor-placeholder")).toHaveAttribute("data-placeholder", "Как дела сегодня?");
  await editor.click();
  await editor.locator("p").hover();

  const blockHandle = page.locator(".editor-block-handle");
  await expect(blockHandle).toHaveAttribute("data-show", "true");
  const addButton = blockHandle.getByRole("button", { name: "Добавить блок", exact: true });
  await expect(addButton).toBeVisible();
  await addButton.click();

  const blockMenu = page.getByRole("menu", { name: "Добавить блок", exact: true });
  await expect(blockMenu).toBeVisible();
  await expectMenuNearBlock(editor.locator(":scope > p").last(), blockMenu);
  await expect(blockMenu.getByRole("menuitemradio", { name: "Обычный текст", exact: true })).toBeVisible();
  await expect(blockMenu.getByRole("menuitemradio", { name: "Заголовок 1", exact: true })).toBeVisible();
  await expect(blockMenu.getByText("Heading 1", { exact: true })).toHaveCount(0);
  await expect(editor.locator(":scope > p")).toHaveCount(1);
  await blockMenu.getByRole("menuitemradio", { name: "Маркированный список", exact: true }).click();

  await expect(editor.locator(":scope > ul")).toHaveCount(1);
  await expect(editor.locator(":scope > p")).toHaveCount(0);
  await expect.poll(() => editor.evaluate((element) => element === document.activeElement)).toBe(true);
  await page.keyboard.insertText("Первый пункт");
  await expectSavedMarkdown(page, date!, /^[-*+] Первый пункт\n?$/);
});

test("slash menu заменяет первую пустую строку нумерованным списком", { tag: "@smoke" }, async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();

  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.type("/");
  const blockMenu = page.locator(".milkdown-slash-menu[data-show='true']");
  await expect(blockMenu).toBeVisible();
  await blockMenu.getByText("Нумерованный список", { exact: true }).click();

  await expect(editor.locator(":scope > ol")).toHaveCount(1);
  await expect(editor.locator(":scope > p")).toHaveCount(0);
  await expect.poll(() => editor.evaluate((element) => element === document.activeElement)).toBe(true);
  await page.keyboard.insertText("Первый пункт");
  await expect
    .poll(async () => {
      const response = await lookupNote(page, date);
      return response?.markdown ?? "";
    })
    .toMatch(/^1\. Первый пункт/);
});

test("остальные основные типы блока начинают пустую заметку с первой строки", async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();

  const editor = page.locator(".ProseMirror");
  const blockMenu = page.locator(".milkdown-slash-menu[data-show='true']");
  const cases = [
    {
      label: "Список задач",
      value: "Первая задача",
      selector: ":scope > ul li",
      markdown: /^[-*+] \[ \] Первая задача\n?$/,
    },
    { label: "Заголовок 1", value: "Первый заголовок", selector: ":scope > h1", markdown: /^# Первый заголовок\n?$/ },
    { label: "Цитата", value: "Первая цитата", selector: ":scope > blockquote", markdown: /^> Первая цитата\n?$/ },
    { label: "Обычный текст", value: "Первый абзац", selector: ":scope > p", markdown: /^Первый абзац\n?$/ },
  ];

  for (const [index, scenario] of cases.entries()) {
    await editor.click();
    if (index > 0) {
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.press("Backspace");
    }
    await page.keyboard.type("/");
    await expect(blockMenu).toBeVisible();
    await blockMenu.getByText(scenario.label, { exact: true }).click();
    await expect.poll(() => editor.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.keyboard.insertText(scenario.value);

    await expect(editor.locator(scenario.selector)).toHaveText(scenario.value);
    await expect(editor.locator(":scope > p")).toHaveCount(scenario.label === "Обычный текст" ? 1 : 0);
    await expect
      .poll(async () => {
        const response = await lookupNote(page, date);
        return response?.markdown ?? "";
      })
      .toMatch(scenario.markdown);
  }
});

test("таблица заменяет первую пустую строку без соседнего paragraph", async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();

  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.type("/");
  const blockMenu = page.locator(".milkdown-slash-menu[data-show='true']");
  await expect(blockMenu).toBeVisible();
  await blockMenu.getByText("Таблица", { exact: true }).click();

  const table = editor.locator(":scope > .milkdown-table-block table.children");
  await expect(table).toBeVisible();
  await expect(editor.locator(":scope > p")).toHaveCount(0);
  await expect.poll(() => editor.evaluate((element) => element === document.activeElement)).toBe(true);
  await page.keyboard.insertText("Первая ячейка");
  await expect(table.locator("th, td").first()).toContainText("Первая ячейка");

  await expect
    .poll(async () => {
      const response = await lookupNote(page, date);
      return response?.markdown ?? "";
    })
    .toMatch(/^\| Первая ячейка/);
});

test("slash menu заменяет пустую строку между двумя абзацами", async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();

  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.type("Первый абзац");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Второй абзац");

  const emptyParagraph = editor.locator(":scope > p").nth(1);
  await emptyParagraph.click();
  await page.keyboard.type("/");
  const blockMenu = page.locator(".milkdown-slash-menu[data-show='true']");
  await expect(blockMenu).toBeVisible();
  await blockMenu.getByText("Маркированный список", { exact: true }).click();
  await page.keyboard.insertText("Пункт между абзацами");

  await expect(editor.locator(":scope > p")).toHaveText(["Первый абзац", "Второй абзац"]);
  await expect(editor.locator(":scope > ul li")).toHaveText("Пункт между абзацами");
  const topLevelBlocks = await editor
    .locator(":scope > *")
    .evaluateAll((elements) =>
      elements.map((element) => element.tagName).filter((tagName) => ["P", "UL"].includes(tagName)),
    );
  expect(topLevelBlocks).toEqual(["P", "UL", "P"]);
  await expect
    .poll(async () => {
      const response = await lookupNote(page, date);
      return response?.markdown ?? "";
    })
    .toMatch(/^Первый абзац\n\n[-*+] Пункт между абзацами\n\nВторой абзац\n?$/);
});

test("пустая строка непустой заметки подсказывает про slash-меню", async ({ page }) => {
  const editor = page.locator(".ProseMirror");
  await expect(editor.locator(".kakdela-editor-placeholder")).toHaveAttribute("data-placeholder", "Как дела сегодня?");

  await editor.click();
  await page.keyboard.type("Сегодня было спокойно");
  await page.keyboard.press("Enter");

  const emptyParagraph = editor.locator(":scope > p").last();
  await expect(emptyParagraph).toHaveClass(/kakdela-slash-placeholder/);
  await expect(emptyParagraph).toHaveAttribute("data-placeholder", "Начните писать или введите /, чтобы открыть меню");
  await expect
    .poll(() => emptyParagraph.evaluate((element) => getComputedStyle(element, "::before").content))
    .toContain("Начните писать");
});

test("плюс создаёт новый блок и не изменяет заполненный текст", async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(page, date!, "Первая строка\n\nПреобразовать этот текст");
  await page.reload();

  const editor = page.locator(".ProseMirror");
  const paragraphs = editor.locator(":scope > p");
  await expect(paragraphs).toHaveCount(2);
  const paragraph = paragraphs.nth(1);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await paragraph.hover();
  await expect(editor).toHaveAttribute("contenteditable", "true");

  const addButton = page.getByRole("button", { name: "Добавить блок", exact: true });
  await expect(addButton).toBeVisible();
  await addButton.click();
  const blockMenu = page.getByRole("menu", { name: "Добавить блок", exact: true });
  await expect(blockMenu).toBeVisible();
  await blockMenu.getByRole("menuitemradio", { name: "Маркированный список", exact: true }).click();

  await expect(editor.locator("ul li")).toHaveCount(1);
  await expect(editor.locator("ul li")).toBeEmpty();
  await expect(editor.locator(":scope > p")).toHaveCount(2);
  await expect(editor.locator(":scope > p").nth(0)).toHaveText("Первая строка");
  await expect(editor.locator(":scope > p").nth(1)).toHaveText("Преобразовать этот текст");
  await expect.poll(() => editor.evaluate((element) => element === document.activeElement)).toBe(true);
  await page.keyboard.insertText("Новый пункт");
  await expect(editor.locator("ul li")).toHaveText("Новый пункт");
  await expect
    .poll(async () => {
      const response = await lookupNote(page, date);
      const savedMarkdown = response?.markdown ?? "";
      return savedMarkdown
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.replace(/^[-*+] /, "- "));
    })
    .toEqual(["Первая строка", "Преобразовать этот текст", "- Новый пункт"]);
});

test("desktop плюс переиспользует пустой paragraph между блоками и в конце заметки", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  expect(date).toBeTruthy();

  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.insertText("Первый paragraph");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Второй paragraph");
  await expect(editor.locator(":scope > p")).toHaveCount(3);

  await addDesktopBlock(page, editor.locator(":scope > p").nth(1), "Маркированный список");
  const middleListItem = editor.locator(":scope > ul li");
  const middleListText = middleListItem.locator(":scope > .children > .content-dom > p");
  await expectCollapsedCaretAtTextEnd(middleListText, "");
  await page.keyboard.insertText("Пункт между абзацами");
  const middleBlocks = editor.locator(":scope > p, :scope > ul, :scope > ol, :scope > blockquote");
  await expect(middleBlocks).toHaveCount(3);
  expect(await middleBlocks.evaluateAll((blocks) => blocks.map((block) => block.tagName))).toEqual(["P", "UL", "P"]);
  await expect(editor.locator(":scope > p")).toHaveText(["Первый paragraph", "Второй paragraph"]);
  await expect(middleListItem).toHaveText("Пункт между абзацами");
  await expectCollapsedCaretAtTextEnd(middleListText, "Пункт между абзацами");
  await expectSavedMarkdown(page, date!, /^Первый paragraph\n\n[-*+] Пункт между абзацами\n\nВторой paragraph\n?$/);
  await expect(editor).toBeFocused();
  await expectCollapsedCaretAtTextEnd(middleListText, "Пункт между абзацами");

  await putMarkdownNote(page, date!, "Перед последней строкой");
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  // Reload first restores the local cache, then reconciles the API fixture.
  // Start editing only after that external Markdown has reached the editor.
  await expect(editor.locator(":scope > p")).toHaveText(["Перед последней строкой"]);
  await expect(editor.locator(":scope > ul")).toHaveCount(0);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  const lastEmptyParagraph = editor.locator(":scope > p").last();
  await expect(lastEmptyParagraph).toBeEmpty();

  await addDesktopBlock(page, lastEmptyParagraph, "Маркированный список");
  const trailingListItem = editor.locator(":scope > ul li");
  const trailingListText = trailingListItem.locator(":scope > .children > .content-dom > p");
  await expectCollapsedCaretAtTextEnd(trailingListText, "");
  await page.keyboard.insertText("Последний пункт");
  const trailingBlocks = editor.locator(":scope > p, :scope > ul, :scope > ol, :scope > blockquote");
  await expect(trailingBlocks).toHaveCount(2);
  expect(await trailingBlocks.evaluateAll((blocks) => blocks.map((block) => block.tagName))).toEqual(["P", "UL"]);
  await expect(editor.locator(":scope > p")).toHaveText("Перед последней строкой");
  await expect(trailingListItem).toHaveText("Последний пункт");
  await expectCollapsedCaretAtTextEnd(trailingListText, "Последний пункт");
  await expectSavedMarkdown(page, date!, /^Перед последней строкой\n\n[-*+] Последний пункт\n?$/);
  await expect(editor).toBeFocused();
  await expectCollapsedCaretAtTextEnd(trailingListText, "Последний пункт");
});
