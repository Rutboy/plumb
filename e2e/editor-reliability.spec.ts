import { expect, type Locator, type Page } from "@playwright/test";
import { test, lookupNote, importImage, openNote, putMarkdownNote, today } from "./fixtures";
import { expectSavedMarkdown as expectSavedJournalMarkdown } from "./editor-formatting-helpers";
const journalMarkdown = async (page: Page, date: string) => (await lookupNote(page, date))?.markdown ?? "";

async function openJournalMarkdown(page: Page, date: string, markdown: string): Promise<Locator> {
  await putMarkdownNote(page, date, markdown);
  await page.reload();

  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  return editor;
}

async function pastePlainText(editor: Locator, text: string) {
  await editor.evaluate((element, value) => {
    // Playwright's selectText updates the DOM range first. Flush that public
    // selectionchange into ProseMirror before dispatching a synthetic paste,
    // otherwise a busy full-suite run can paste at the previous caret.
    element.ownerDocument.dispatchEvent(new Event("selectionchange"));
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", value);
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: clipboard,
      }),
    );
  }, text);
}

async function openLinkInput(page: Page, selection: Locator): Promise<Locator> {
  await selection.selectText();
  const linkButton = page.getByRole("button", { name: "Ссылка" });
  await expect(linkButton).toBeVisible();
  await linkButton.click();

  const input = page.getByPlaceholder("Вставьте ссылку");
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  return input;
}

async function placeCaretInside(element: Locator, offset: number) {
  await element.evaluate((node, position) => {
    const text = Array.from(node.childNodes).find((child) => child.nodeType === Node.TEXT_NODE);
    if (!text) throw new Error("Link has no text node");

    const range = document.createRange();
    range.setStart(text, Math.min(position, text.textContent?.length ?? 0));
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    node.closest<HTMLElement>(".ProseMirror")?.focus();
  }, offset);
}

test("bold, italic и inline code завершаются с клавиатуры, сохраняя focus и позицию ввода", { tag: "@smoke" }, async ({
  page,
}) => {
  const date = today;
  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+B");
  await page.keyboard.insertText("Жирный");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText(" обычный");

  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+I");
  await page.keyboard.insertText("Курсив");
  await page.keyboard.press("ControlOrMeta+I");
  await page.keyboard.insertText(" обычный");

  await page.keyboard.press("Enter");
  await page.keyboard.type("`Код`");
  await expect(editor.locator("code")).toHaveText("Код");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText(" обычный");

  const paragraphs = editor.locator(":scope > p");
  await expect(paragraphs).toHaveCount(3);
  await expect(paragraphs.nth(0)).toHaveText("Жирный обычный");
  await expect(paragraphs.nth(0).locator("strong")).toHaveText("Жирный");
  await expect(paragraphs.nth(1)).toHaveText("Курсив обычный");
  await expect(paragraphs.nth(1).locator("em")).toHaveText("Курсив");
  await expect(paragraphs.nth(2)).toHaveText("Код обычный");
  await expect(paragraphs.nth(2).locator("code")).toHaveText("Код");
  await expect(editor).toBeFocused();

  await expectSavedJournalMarkdown(page, date, /^\*\*Жирный\*\* обычный\n\n\*Курсив\* обычный\n\n`Код` обычный\n?$/);
});

test("Shift+Enter создаёт сохраняемый hard break и оставляет focus в том же paragraph", async ({ page }) => {
  const date = today;
  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");

  await editor.click();
  await page.keyboard.insertText("Первая");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText("Вторая");

  const paragraph = editor.locator(":scope > p");
  await expect(paragraph).toHaveCount(1);
  await expect(paragraph).toHaveText("ПерваяВторая");
  await expect(paragraph.locator("br")).toHaveCount(1);
  await expect(editor).toBeFocused();
  await expectSavedJournalMarkdown(page, date, /^Первая\\\nВторая\n?$/);
});

for (const { platform, modifier } of [
  { platform: "Win32", modifier: "Control" },
  { platform: "Linux x86_64", modifier: "Control" },
  { platform: "MacIntel", modifier: "Meta" },
]) {
  test(`Link shortcut ${modifier}+K (${platform}) сохраняет Markdown, selection и undo/redo`, async ({ page }) => {
    // ProseMirror resolves Mod once at module load, before editor creation.
    await page.addInitScript((value) => {
      Object.defineProperty(navigator, "platform", { get: () => value });
    }, platform);
    const date = today;
    const editor = await openJournalMarkdown(page, date, "OpenAI");
    await editor.locator("p").selectText();
    await expect(page.getByRole("button", { name: "Ссылка", exact: true })).toBeVisible();
    await page.keyboard.press(`${modifier}+k`);
    const input = page.getByPlaceholder("Вставьте ссылку");
    await expect(input).toBeVisible();
    await expect(input).toBeFocused();
    await expect(page.getByPlaceholder("Найти заметку")).toHaveCount(0);
    await input.fill("https://example.com/shortcut");
    await input.press("Enter");
    const link = editor.getByRole("link", { name: "OpenAI", exact: true });
    await expect(link).toHaveAttribute("href", "https://example.com/shortcut");
    await expect(editor).toBeFocused();
    await expectSavedJournalMarkdown(page, date, /^\[OpenAI\]\(https:\/\/example\.com\/shortcut\)\n?$/);

    await page.keyboard.press(`${modifier}+z`);
    await expect(link).toHaveCount(0);
    await expectSavedJournalMarkdown(page, date, /^OpenAI\n?$/);
    await page.keyboard.press(`${modifier}+Shift+z`);
    await expect(link).toHaveAttribute("href", "https://example.com/shortcut");
    await expectSavedJournalMarkdown(page, date, /^\[OpenAI\]\(https:\/\/example\.com\/shortcut\)\n?$/);

    await placeCaretInside(link, 3);
    await editor.evaluate((element) => element.ownerDocument.dispatchEvent(new Event("selectionchange")));
    await page.keyboard.press(`${modifier}+k`);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("https://example.com/shortcut");
    await input.fill("https://example.com/edited");
    await input.press("Enter");
    await expect(link).toHaveAttribute("href", "https://example.com/edited");
    await expectSavedJournalMarkdown(page, date, /^\[OpenAI\]\(https:\/\/example\.com\/edited\)\n?$/);
    await page.reload();
    await expect(link).toHaveAttribute("href", "https://example.com/edited");
    await expect(editor).toHaveAttribute("contenteditable", "true");

    // No selection: the native popup inserts the URL itself as link text.
    await placeCaretInside(link, "OpenAI".length);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.keyboard.press(`${modifier}+k`);
    await expect(input).toBeFocused();
    await input.fill("https://example.com/empty");
    await input.press("Enter");
    await expect(editor).toBeFocused();
    await page.keyboard.insertText(" after");
    await expectSavedJournalMarkdown(
      page,
      date,
      /^\[OpenAI\]\(https:\/\/example\.com\/edited\)\n\n\[https:\/\/example\.com\/empty\]\(https:\/\/example\.com\/empty\) after\n?$/,
    );

    await page.getByRole("button", { name: "Открыть поиск" }).click();
    const prevented = await page.getByRole("searchbox", { name: "Поиск по заметкам" }).evaluate((outside, mac) => {
      outside.focus();
      const event = new KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      });
      outside.dispatchEvent(event);
      return event.defaultPrevented;
    }, modifier === "Meta");
    expect(prevented).toBe(false);
    await expect(input).toBeHidden();
  });
}

test("desktop Link создаёт и обновляет ссылку, закрывается без изменений и сохраняет focus", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  const editor = await openJournalMarkdown(page, date, "OpenAI\n\nОтмена\n\nПустая ссылка");
  const paragraphs = editor.locator(":scope > p");

  const createInput = await openLinkInput(page, paragraphs.nth(0));
  await createInput.fill("https://example.com/first");
  await createInput.press("Enter");
  await expect(createInput).toBeHidden();

  let link = editor.getByRole("link", { name: "OpenAI", exact: true });
  await expect(link).toHaveAttribute("href", "https://example.com/first");
  await expect(editor).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText(" продолжение");
  await expect(paragraphs.nth(0)).toHaveText("OpenAI продолжение");
  await expect(link).toHaveText("OpenAI");
  await expectSavedJournalMarkdown(
    page,
    date,
    /^\[OpenAI\]\(https:\/\/example\.com\/first\) продолжение\n\nОтмена\n\nПустая ссылка\n?$/,
  );

  await placeCaretInside(link, 2);
  await expect(editor).toBeFocused();
  expect(await link.evaluate((element) => element.contains(window.getSelection()?.anchorNode ?? null))).toBe(true);
  await link.selectText();

  const linkButton = page.getByRole("button", { name: "Ссылка" });
  await expect(linkButton).toBeVisible();
  await linkButton.click();
  await expect(link).toHaveCount(0);
  await expect(linkButton).toBeVisible();
  await linkButton.click();

  const updateInput = page.getByPlaceholder("Вставьте ссылку");
  await expect(updateInput).toBeVisible();
  await updateInput.fill("https://example.com/updated");
  await updateInput.press("Enter");
  await expect(updateInput).toBeHidden();
  link = editor.getByRole("link", { name: "OpenAI", exact: true });
  await expect(link).toHaveAttribute("href", "https://example.com/updated");
  await expect(editor).toBeFocused();
  await expectSavedJournalMarkdown(
    page,
    date,
    /^\[OpenAI\]\(https:\/\/example\.com\/updated\) продолжение\n\nОтмена\n\nПустая ссылка\n?$/,
  );
  const stableDesktopMarkdown = await journalMarkdown(page, date);

  const escapeInput = await openLinkInput(page, paragraphs.nth(1));
  await escapeInput.fill("https://example.com/cancelled");
  await escapeInput.press("Escape");
  await expect(escapeInput).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(paragraphs.nth(1).getByRole("link")).toHaveCount(0);

  const outsideInput = await openLinkInput(page, paragraphs.nth(1));
  await outsideInput.fill("https://example.com/outside");
  await page.locator(".day-editor").getByRole("heading").first().click();
  await expect(outsideInput).toBeHidden();
  await expect(paragraphs.nth(1).getByRole("link")).toHaveCount(0);
  await expect.poll(() => journalMarkdown(page, date)).toBe(stableDesktopMarkdown);

  await paragraphs.nth(2).click();
  await page.keyboard.press("End");
  await expect(page.getByRole("button", { name: "Ссылка" })).toHaveCount(0);
  await expect.poll(() => journalMarkdown(page, date)).toBe(stableDesktopMarkdown);

  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const mobileEditor = page.locator(".ProseMirror");
  await expect(mobileEditor).toHaveAttribute("contenteditable", "true");
  await mobileEditor.locator(":scope > p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");

  const mobileLinkButton = page.getByRole("button", { name: "Ссылка" });
  await expect(mobileLinkButton).toBeVisible();
  await mobileLinkButton.click();
  const emptySelectionInput = page.getByPlaceholder("Вставьте ссылку");
  await expect(emptySelectionInput).toBeVisible();
  await emptySelectionInput.fill("https://example.com/empty-selection");
  await emptySelectionInput.press("Enter");
  await expect(emptySelectionInput).toBeHidden();

  const insertedLink = mobileEditor.getByRole("link", {
    name: "https://example.com/empty-selection",
    exact: true,
  });
  await expect(insertedLink).toHaveAttribute("href", "https://example.com/empty-selection");
  await expect(mobileEditor).toBeFocused();
  await placeCaretInside(insertedLink, "https://example.com/empty-selection".length);
  await expect(mobileLinkButton).toHaveClass(/active/);
  await mobileLinkButton.click();
  await expect(emptySelectionInput).toBeHidden();
  await page.keyboard.insertText(" после");
  await expect(mobileEditor.locator(":scope > p").last()).toHaveText("https://example.com/empty-selection после");
  await expect(insertedLink).toHaveText("https://example.com/empty-selection");

  let saved = "";
  await expect
    .poll(async () => {
      saved = await journalMarkdown(page, date);
      return saved.includes("https://example.com/empty-selection") && saved.includes(" после");
    })
    .toBe(true);
  expect(saved).toContain("[OpenAI](https://example.com/updated) продолжение");
  expect(saved).not.toContain("https://example.com/first");
  expect(saved).not.toContain("cancelled");
  expect(saved).not.toContain("outside");
  expect(saved).toContain(" после");
});

test("Enter и Backspace естественно выводят из list, task list и blockquote без потери текста", async ({ page }) => {
  const date = today;
  const scenarios = [
    {
      name: "маркированный список",
      markdown: "- Пункт",
      text: "Пункт",
      block: ":scope > ul li",
      container: ":scope > ul",
      after: "После списка",
      afterPattern: /^[-*+] Пункт\n\nПосле списка\n?$/,
      liftedPattern: /^Пункт\n?$/,
    },
    {
      name: "нумерованный список",
      markdown: "1. Шаг",
      text: "Шаг",
      block: ":scope > ol li",
      container: ":scope > ol",
      after: "После шагов",
      afterPattern: /^1\. Шаг\n\nПосле шагов\n?$/,
      liftedPattern: /^Шаг\n?$/,
    },
    {
      name: "список задач",
      markdown: "- [ ] Задача",
      text: "Задача",
      block: ":scope > ul li",
      container: ":scope > ul",
      after: "После задач",
      afterPattern: /^[-*+] \[ \] Задача\n\nПосле задач\n?$/,
      liftedPattern: /^Задача\n?$/,
    },
    {
      name: "цитата",
      markdown: "> Цитата",
      text: "Цитата",
      block: ":scope > blockquote",
      container: ":scope > blockquote",
      after: "После цитаты",
      afterPattern: /^> Цитата\n\nПосле цитаты\n?$/,
      liftedPattern: /^Цитата\n?$/,
    },
  ];

  for (const scenario of scenarios) {
    await test.step(`${scenario.name}: Enter на пустом продолжении`, async () => {
      const editor = await openJournalMarkdown(page, date, scenario.markdown);
      const block = editor.locator(scenario.block).first();
      await block.locator("p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      const saved = expectSavedJournalMarkdown(page, date, scenario.afterPattern);
      await page.keyboard.insertText(scenario.after);

      await expect(editor).toContainText(scenario.text);
      await expect(editor.getByText(scenario.after, { exact: true })).toBeVisible();
      await expect(editor).toBeFocused();
      await saved;
      await expectSavedJournalMarkdown(page, date, scenario.afterPattern);
    });

    await test.step(`${scenario.name}: Backspace в начале первого блока`, async () => {
      const editor = await openJournalMarkdown(page, date, scenario.markdown);
      const block = editor.locator(scenario.block).first();
      await block.locator("p").first().click();
      await page.keyboard.press("Home");
      // Chromium/Linux updates a native Home selection asynchronously. Start
      // the Backspace scenario only once its required caret position exists.
      await expect
        .poll(() =>
          block
            .locator("p")
            .first()
            .evaluate((paragraph) => {
              const selection = window.getSelection();
              if (!selection?.isCollapsed || !selection.anchorNode || !paragraph.contains(selection.anchorNode))
                return false;
              // Home may anchor at the paragraph element or a text node. The DOM
              // offset alone is not a text position (especially in blockquotes).
              const beforeCaret = paragraph.ownerDocument.createRange();
              beforeCaret.selectNodeContents(paragraph);
              beforeCaret.setEnd(selection.anchorNode, selection.anchorOffset);
              return beforeCaret.toString() === "";
            }),
        )
        .toBe(true);
      const saved = expectSavedJournalMarkdown(page, date, scenario.liftedPattern);
      await page.keyboard.press("Backspace");

      await expect(editor.locator(scenario.container)).toHaveCount(0);
      await expect(editor.locator(":scope > p").first()).toHaveText(scenario.text);
      await expect(editor).toBeFocused();
      await saved;
      await expectSavedJournalMarkdown(page, date, scenario.liftedPattern);
    });
  }
});

test("Ctrl+End и Enter выводят из завершающей цитаты в обычный paragraph", async ({ page }) => {
  const date = today;
  const editor = await openJournalMarkdown(page, date, "Текст перед цитатой\n\n> Спокойная цитата");

  await editor.locator(":scope > p").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");

  const quoteParagraphs = editor.locator(":scope > blockquote > p");
  await expect(quoteParagraphs).toHaveCount(2);
  await expect(quoteParagraphs.last()).toBeEmpty();

  await page.keyboard.press("Enter");
  const blocks = editor.locator(":scope > p, :scope > blockquote");
  await expect(blocks).toHaveCount(3);
  expect(await blocks.evaluateAll((elements) => elements.map((element) => element.tagName))).toEqual([
    "P",
    "BLOCKQUOTE",
    "P",
  ]);

  const continuation = editor.locator(":scope > p").last();
  await expect(continuation).toBeEmpty();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("Продолжение");

  await expect(continuation).toHaveText("Продолжение");
  await expectSavedJournalMarkdown(page, date, /^Текст перед цитатой\n\n> Спокойная цитата\n\nПродолжение\n?$/);
});

test("image, table и divider имеют клавиатурный выход в следующий paragraph", async ({ page }) => {
  const date = today;
  const imageSrc = "/api/images/" + (await importImage(page)).id;
  const source = `Перед изображением

![Сохранённый alt](${imageSrc} "Граница изображения")

После изображения

| A | B |
| --- | --- |
| C | D |

После таблицы

---

После разделителя`;
  const editor = await openJournalMarkdown(page, date, source);

  const image = editor.locator("img").first();
  await expect(image).toBeVisible();
  await image.click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("Клавиатура: ");
  await expect(editor.locator(":scope > p", { hasText: "Клавиатура: После изображения" })).toHaveCount(1);
  await expect(editor).toBeFocused();

  const table = editor.getByRole("table");
  await table.getByRole("cell", { name: "D", exact: true }).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.keyboard.insertText("Клавиатура: после таблицы");
  await expect(editor.locator(":scope > p", { hasText: "Клавиатура: после таблицы" })).toHaveCount(1);
  await expect(editor.getByText("После таблицы", { exact: true })).toHaveCount(1);
  await expect(editor).toBeFocused();

  const divider = editor.locator("hr");
  await expect(divider).toBeVisible();
  await divider.click();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText("Клавиатура: ");
  await expect(editor.locator(":scope > p", { hasText: "Клавиатура: После разделителя" })).toHaveCount(1);
  await expect(editor).toBeFocused();

  let saved = "";
  await expect
    .poll(async () => {
      saved = await journalMarkdown(page, date);
      return saved;
    })
    .toContain("Клавиатура: После разделителя");
  expect(saved).toContain(imageSrc);
  expect(saved).toContain("Клавиатура: После изображения");
  expect(saved).toContain("| A");
  expect(saved).toContain("| C");
  expect(saved).toContain("Клавиатура: после таблицы");
  expect(saved).toContain("После таблицы");
});

test("Undo откатывает inline formatting и paste одной пользовательской операцией", async ({ page }) => {
  const date = today;
  const editor = await openJournalMarkdown(page, date, "Текст для формата\n\nЗаменить вставкой");
  const paragraphs = editor.locator(":scope > p");

  await paragraphs.nth(0).selectText();
  await page.keyboard.press("ControlOrMeta+B");
  await expect(paragraphs.nth(0).locator("strong")).toHaveText("Текст для формата");
  await expectSavedJournalMarkdown(page, date, /^\*\*Текст для формата\*\*\n\nЗаменить вставкой\n?$/);

  await page.keyboard.press("ControlOrMeta+Z");
  await expect(paragraphs.nth(0).locator("strong")).toHaveCount(0);
  await expect(paragraphs.nth(0)).toHaveText("Текст для формата");
  await expect(editor).toBeFocused();
  await expectSavedJournalMarkdown(page, date, /^Текст для формата\n\nЗаменить вставкой\n?$/);

  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await expect(paragraphs.nth(0).locator("strong")).toHaveText("Текст для формата");
  await expectSavedJournalMarkdown(page, date, /^\*\*Текст для формата\*\*\n\nЗаменить вставкой\n?$/);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(paragraphs.nth(0).locator("strong")).toHaveCount(0);

  await paragraphs.nth(1).selectText();
  await pastePlainText(editor, "Первая вставка\n\nВторая вставка");
  await expect(editor.locator(":scope > p")).toHaveText(["Текст для формата", "Первая вставка", "Вторая вставка"]);
  await expectSavedJournalMarkdown(page, date, /^Текст для формата\n\nПервая вставка\n\nВторая вставка\n?$/);

  await page.keyboard.press("ControlOrMeta+Z");
  await expect(editor.locator(":scope > p")).toHaveText(["Текст для формата", "Заменить вставкой"]);
  await expect(editor).toBeFocused();
  await expectSavedJournalMarkdown(page, date, /^Текст для формата\n\nЗаменить вставкой\n?$/);

  await page.keyboard.press("ControlOrMeta+Shift+Z");
  await expect(editor.locator(":scope > p")).toHaveText(["Текст для формата", "Первая вставка", "Вторая вставка"]);
  await expectSavedJournalMarkdown(page, date, /^Текст для формата\n\nПервая вставка\n\nВторая вставка\n?$/);
});

test("regular note использует то же завершение sticky mark и сохраняет Markdown", async ({ page }) => {
  const { editor, read } = await openNote(page, "");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+B");
  await page.keyboard.insertText("Важное");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.insertText(" продолжение");

  const paragraph = editor.locator(":scope > p");
  await expect(paragraph).toHaveText("Важное продолжение");
  await expect(paragraph.locator("strong")).toHaveText("Важное");
  await expect(editor).toBeFocused();

  await expect
    .poll(async () => {
      return (await read()).markdown;
    })
    .toMatch(/^\*\*Важное\*\* продолжение\n?$/);
});
