import { test, openDay, readNote, today } from "./fixtures";
import { expect } from "@playwright/test";
import {
  putMarkdownNote,
  expectSavedMarkdown,
  pasteClipboardData,
  replaceEditorContentsWithPaste,
  markdown,
} from "./editor-formatting-helpers";

test("paste сохраняет Markdown-семантику и удаляет оформление внешнего источника", { tag: "@smoke" }, async ({
  page,
}) => {
  // Use a non-today entry so asynchronous first-account welcome provisioning
  // cannot replace the blank fixture while this test is pasting into it.
  const date = "2026-08-10";
  await putMarkdownNote(page, date, "");
  await openDay(page, date);
  await expect(page.locator(".sidebar .rdp-today")).toHaveAttribute("aria-selected", "true");

  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  await pasteClipboardData(page, {
    text: "Внешний заголовок\n\nЖирный курсив ссылка\n\nПункт\nЗадача\n\nЦитата",
    html: `
      <h2 class="obsidian-heading" id="source" style="font: 30px Arial; color: rgb(255, 0, 0); background: yellow">Внешний заголовок</h2>
      <p data-source="docs" style="font-family: Arial; font-size: 24px; line-height: 2; color: rgb(255, 0, 0)">
        <span style="font-weight: 700; color: blue">Жирный</span>
        <span style="font-style: italic; background: pink">курсив</span>
        <a class="external" href="https://example.com" style="color: green">ссылка</a>
      </p>
      <ul class="contains-task-list"><li>Пункт</li><li data-task="x"><input type="checkbox" checked>Задача</li></ul>
      <blockquote style="font-family: serif">Цитата</blockquote>
    `,
  });

  await expect(editor.locator("h2")).toHaveText("Внешний заголовок");
  await expect(editor.locator("strong")).toHaveText("Жирный");
  await expect(editor.locator("em")).toHaveText("курсив");
  await expect(editor.getByRole("link", { name: "ссылка" })).toHaveAttribute("href", "https://example.com");
  await expect(editor.locator("blockquote")).toContainText("Цитата");
  await expect(editor.locator("li")).toContainText(["Пункт", "Задача"]);

  const pastedStyles = await editor.locator("strong").evaluate((element) => ({
    color: getComputedStyle(element).color,
    fontFamily: getComputedStyle(element).fontFamily,
    fontSize: getComputedStyle(element).fontSize,
    inlineStyle: element.getAttribute("style"),
  }));
  expect(pastedStyles.color).not.toBe("rgb(255, 0, 0)");
  expect(pastedStyles.fontFamily).not.toContain("Arial");
  expect(pastedStyles.fontSize).not.toBe("24px");
  expect(pastedStyles.inlineStyle).toBeNull();

  let savedMarkdown = "";
  await expect
    .poll(async () => {
      const response = await readNote(page, date);
      savedMarkdown = response.markdown;
      return savedMarkdown;
    })
    .toContain("## Внешний заголовок");
  expect(savedMarkdown).toContain("**Жирный**");
  expect(savedMarkdown).toContain("*курсив*");
  expect(savedMarkdown).toContain("[ссылка](https://example.com)");
  expect(savedMarkdown).toContain("[x] Задача");
  expect(savedMarkdown).toContain("> Цитата");

  await replaceEditorContentsWithPaste(page, { text: "## Markdown заголовок\n\n- один\n- два" });
  await expect(editor.locator("h2")).toHaveText("Markdown заголовок");
  await expect(editor.locator("ul li")).toHaveText(["один", "два"]);

  await replaceEditorContentsWithPaste(page, { text: "Первая строка\n\nВторая строка" });
  await expect(editor.locator(":scope > p")).toHaveText(["Первая строка", "Вторая строка"]);
});

test("всё поддерживаемое форматирование редактора сохраняет аккуратную вёрстку", async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");

  await putMarkdownNote(page, date!, markdown);
  await page.reload();

  const editor = page.locator(".ProseMirror");
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(editor.locator("h1")).toHaveText("Заголовок первого уровня");
  await expect(editor.locator("h2")).toHaveText("Заголовок второго уровня");
  await expect(editor.locator("h3")).toHaveText("Заголовок третьего уровня");
  await expect(editor.locator("strong")).toHaveText("жирным");
  await expect(editor.locator("em")).toHaveText("курсивом");
  await expect(editor.locator("mark")).toHaveText("маркером");
  await expect(editor.getByRole("link", { name: "ссылкой" })).toHaveAttribute("href", "https://example.com");
  await expect(editor.locator("blockquote")).toContainText("Спокойная цитата");
  await expect(editor.locator(".milkdown-list-item-block")).toHaveCount(6);

  await editor.locator("p").first().selectText();
  const toolbar = page.locator(".milkdown-toolbar[data-show='true']");
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Жирный" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Курсив" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Зачёркнутый" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Маркер" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Строчный код" })).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "Ссылка" })).toBeVisible();
  await page.keyboard.press("ArrowRight");

  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(editor.locator(":scope > p").last()).toBeEmpty();
  await expect(editor.locator(".kakdela-editor-placeholder")).toHaveCount(0);

  await editor.focus();
  expect(await editor.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe("none");

  const listLayout = await editor.locator(".milkdown-list-item-block").evaluateAll((items) =>
    items.map((item) => {
      const label = item.querySelector<HTMLElement>(".label-wrapper");
      const paragraph = item.querySelector<HTMLElement>("p");
      if (!label || !paragraph) return null;
      const icon = label.querySelector<SVGElement>(".label:not(.ordered) svg");
      const paragraphRange = document.createRange();
      paragraphRange.selectNodeContents(paragraph);
      const paragraphFirstLineRect = paragraphRange.getClientRects()[0];
      const iconRect = icon?.getBoundingClientRect();
      return {
        height: item.getBoundingClientRect().height,
        iconCenterDifference:
          iconRect && paragraphFirstLineRect
            ? Math.abs(
                (iconRect.top + iconRect.bottom) / 2 - (paragraphFirstLineRect.top + paragraphFirstLineRect.bottom) / 2,
              )
            : null,
        paragraphMarginTop: getComputedStyle(paragraph).marginTop,
        paragraphMarginBottom: getComputedStyle(paragraph).marginBottom,
      };
    }),
  );

  expect(listLayout).not.toContain(null);
  for (const item of listLayout) {
    expect(item!.height).toBeLessThanOrEqual(34);
    if (item!.iconCenterDifference !== null) {
      expect(item!.iconCenterDifference).toBeLessThanOrEqual(1);
    }
    expect(item!.paragraphMarginTop).toBe("0px");
    expect(item!.paragraphMarginBottom).toBe("0px");
  }

  const horizontalBounds = await Promise.all([
    editor.evaluate((element) => element.getBoundingClientRect().right),
    editor.locator("blockquote").evaluate((element) => element.getBoundingClientRect().right),
  ]);
  expect(horizontalBounds[1]).toBeLessThanOrEqual(horizontalBounds[0]);
});

for (const mac of [false, true]) {
  test(`editor P0/P1 shortcuts, history and autosave (mac=${mac})`, async ({ page }) => {
    // Exercise the production platform detection, including Meta bindings on
    // Windows CI. This does not simulate shortcuts reserved by the host OS.
    await page.addInitScript(
      (platform) => {
        Object.defineProperty(navigator, "platform", { get: () => platform });
      },
      mac ? "MacIntel" : "Win32",
    );
    const date = "2026-08-10";
    await putMarkdownNote(
      page,
      date,
      "H1\n\nH2\n\nH3\n\nTask\n\nBullet\n\nOrdered\n\nMarker\n\nBefore\n\nMoving\n\nAfter\n\n| Column |\n| --- |\n| Cell |\n\nTable tail",
    );
    await openDay(page, date);
    const editor = page.locator(".ProseMirror");
    await expect(editor).toHaveAttribute("contenteditable", "true");
    const mod = mac ? "Meta" : "Control";
    for (const [index, text] of ["H1", "H2", "H3", "Task", "Bullet", "Ordered"].entries()) {
      await editor
        .locator("p")
        .filter({ hasText: new RegExp(`^${text}$`) })
        .click();
      await page.keyboard.press(`${mod}+${mac ? "Alt" : "Shift"}+Digit${index + 1}`);
      await expect(
        editor
          .locator(index < 3 ? `h${index + 1}` : index === 5 ? "ol p" : "ul p")
          .filter({ hasText: new RegExp(`^${text}$`) }),
      ).toBeVisible();
    }
    const task = editor
      .locator(".milkdown-list-item-block")
      .filter({ has: page.locator("p").filter({ hasText: /^Task$/ }) });
    await task.locator("p").click();
    await page.keyboard.press(`${mod}+Enter`);
    await expect(task.locator(".label.checked")).toBeVisible();
    await page.keyboard.press(`${mod}+z`);
    await expect(task.locator(".label.unchecked")).toBeVisible();
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect(task.locator(".label.checked")).toBeVisible();

    // A failed task command must fall through to the existing Mod-Enter table
    // command, on both platforms, rather than overwrite its normalized binding.
    await editor.getByRole("cell", { name: "Cell", exact: true }).click();
    await page.keyboard.press(`${mod}+Enter`);
    await page.keyboard.insertText("Table exit");
    await expect(editor.locator(":scope > p", { hasText: "Table exit" })).toHaveCount(1);

    await editor
      .locator("p")
      .filter({ hasText: /^Marker$/ })
      .selectText();
    await page.keyboard.press(`${mod}+Shift+h`);
    await expect(editor.locator("mark")).toHaveText("Marker");
    const markerButton = page.locator(".milkdown-toolbar[data-show='true']").getByRole("button", { name: "Маркер" });
    await expect(markerButton).toHaveAttribute("aria-keyshortcuts", mac ? "Meta+Shift+H" : "Control+Shift+H");
    await page.keyboard.press(`${mod}+Shift+h`);
    await expect(editor.locator("mark")).toHaveCount(0);
    await page.keyboard.press(`${mod}+Shift+h`);

    const moving = editor.locator("p").filter({ hasText: /^Moving$/ });
    await moving.selectText();
    await page.keyboard.press(`${mod}+Shift+ArrowUp`);
    const tail = editor.locator(":scope > p").filter({ hasText: /^(Before|Moving|After)$/ });
    await expect(tail).toHaveText(["Moving", "Before", "After"]);
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("Moving");
    await page.keyboard.press(`${mod}+z`);
    await expect(tail).toHaveText(["Before", "Moving", "After"]);
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect(tail).toHaveText(["Moving", "Before", "After"]);
    await page.keyboard.press(`${mod}+Shift+ArrowDown`);
    await expect(tail).toHaveText(["Before", "Moving", "After"]);
    await expectSavedMarkdown(page, date, /==Marker==[\s\S]*Before\n\nMoving\n\nAfter/);
    const saved = (await readNote(page, date)).markdown as string;
    for (const part of ["# H1", "## H2", "### H3", "[x] Task", "1. Ordered"]) expect(saved).toContain(part);
    expect(saved).toMatch(/^[-*+] Bullet$/m);
    await page.reload();
    await expect(task.locator(".label.checked")).toBeVisible();
    await expect(editor.locator("mark")).toHaveText("Marker");
    await expect(tail).toHaveText(["Before", "Moving", "After"]);
    await expect(editor.locator(":scope > p", { hasText: "Table exit" })).toHaveCount(1);

    const outsideHandled = await page.evaluate((isMac) => {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
      const results = ["Enter", "H", "ArrowUp", "ArrowDown", "1", "2", "3", "4", "5", "6"].map((key) => {
        const digit = /^\d$/.test(key);
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          metaKey: isMac,
          ctrlKey: !isMac,
          shiftKey: digit ? !isMac : key !== "Enter",
          altKey: digit && isMac,
        });
        input.dispatchEvent(event);
        return event.defaultPrevented;
      });
      input.remove();
      return results;
    }, mac);
    expect(outsideHandled).toEqual(Array(10).fill(false));
  });
}

test("маркер toolbar переключается, показывает active state и переживает autosave/reload", async ({ page }) => {
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(page, date!, "Текст для маркера");
  await page.reload();

  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  const paragraph = editor.locator(":scope > p").first();
  await paragraph.selectText();

  const toolbar = page.locator(".milkdown-toolbar[data-show='true']");
  const markerButton = toolbar.getByRole("button", { name: "Маркер" });
  await expect(markerButton).toBeVisible();
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await expect(markerButton).toHaveAttribute("title", mac ? "Маркер (⇧⌘H)" : "Маркер (Ctrl+Shift+H)");
  await expect(markerButton).toHaveAttribute("aria-keyshortcuts", mac ? "Meta+Shift+H" : "Control+Shift+H");
  await expect(markerButton).toHaveAttribute("aria-pressed", "false");
  await markerButton.click();

  await expect(editor.locator("mark")).toHaveText("Текст для маркера");
  await expect(markerButton).toHaveAttribute("aria-pressed", "true");
  await expect(markerButton).toHaveClass(/active/);
  await expectSavedMarkdown(page, date!, /^==Текст для маркера==\n?$/);

  await page.reload();
  await expect(editor.locator("mark")).toHaveText("Текст для маркера");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.locator("mark").selectText();
  const restoredToolbar = page.locator(".milkdown-toolbar[data-show='true']");
  const restoredMarkerButton = restoredToolbar.getByRole("button", { name: "Маркер" });
  await expect(restoredMarkerButton).toHaveAttribute("aria-pressed", "true");

  await restoredMarkerButton.focus();
  await expect(restoredMarkerButton).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor.locator("mark")).toHaveCount(0);
  await expectSavedMarkdown(page, date!, /^Текст для маркера\n?$/);
});

test("selection toolbar outranks link hover while crossing the link to format text", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = "2026-08-10";
  const selected = "Выбранный текст";
  await putMarkdownNote(page, date, `[${"Ссылка рядом с меню ".repeat(5)}](https://example.com/hover)\n\n${selected}`);
  await openDay(page, date);
  const editor = page.locator(".ProseMirror");
  const paragraph = editor.locator("p").filter({ hasText: selected });
  const link = editor.locator("a");
  const preview = page.locator(".milkdown-link-preview");
  const toolbar = page.locator(".milkdown-toolbar");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await paragraph.click();
  await link.hover({ position: { x: 4, y: 4 } });
  await expect(preview).toBeVisible();
  await paragraph.selectText();
  await expect(toolbar).toBeVisible();
  await expect(preview).toBeHidden();
  const originalURL = page.url();
  const pageCount = context.pages().length;

  // Cross an exposed part of the link on the way to the toolbar. Wait longer
  // than the preview delay, so an asynchronously opened preview cannot escape.
  const bounds = (await link.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 5, bounds.y + 5, { steps: 12 });
  await page.waitForTimeout(150);
  await expect(toolbar).toBeVisible();
  await expect(preview).toBeHidden();
  const bold = toolbar.getByRole("button", { name: "Жирный", exact: true });
  const button = (await bold.boundingBox())!;
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2, { steps: 12 });
  await page.waitForTimeout(150);
  await expect(bold).toBeVisible();
  await expect(preview).toBeHidden();
  await page.screenshot({ path: test.info().outputPath("selection-toolbar.png") });
  expect(
    await bold.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }),
  ).toBe(true);
  // Raw pointer click: locator retries must not mask disappearing controls.
  await page.mouse.down();
  await page.mouse.up();
  await expect(paragraph.locator("strong")).toHaveText(selected);
  await expectSavedMarkdown(page, date, /\*\*Выбранный текст\*\*/);
  expect(page.url()).toBe(originalURL);
  expect(context.pages()).toHaveLength(pageCount);

  await page.keyboard.press("ArrowRight");
  await expect(toolbar).toBeHidden();
  await link.hover({ position: { x: 4, y: 4 } });
  await expect(preview).toBeVisible();
  await preview.locator(".link-edit-button").click();
  const input = page.getByPlaceholder("Вставьте ссылку");
  await expect(input).toBeFocused();
  await input.fill("https://example.com/edited-hover");
  await input.press("Enter");
  await expect(link).toHaveAttribute("href", "https://example.com/edited-hover");
  // Finish the edit (including its focus handoff and canonical ACK) before
  // exercising a separate hover/navigation interaction with the new link.
  await expect(input).toBeHidden();
  await expect(editor).toBeFocused();
  await expectSavedMarkdown(page, date, /\]\(https:\/\/example\.com\/edited-hover\)/);
  await page.keyboard.press("ArrowRight");
  await link.hover({ position: { x: 4, y: 4 } });
  await expect(preview).toBeVisible();
  // Observe the actual request at the desktop boundary without launching
  // a system browser or allowing an outbound HTTP request.
  let opened = "";
  await page.route("http://ipc.localhost/open_external", async (route) => {
    opened = route.request().postDataJSON().url;
    await route.fulfill({
      headers: {
        "Tauri-Response": "ok",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Tauri-Response",
      },
      json: null,
    });
  });
  await preview.locator(".link-display").click();
  await expect.poll(() => opened).toBe("https://example.com/edited-hover");
});
