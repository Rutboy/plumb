import { test, setTheme, today, openNote, lookupNote, readNote } from "./fixtures";
import { expect } from "@playwright/test";
import {
  putMarkdownNote,
  expectSavedMarkdown,
  addDesktopBlock,
  longOrderedListMarkdown,
} from "./editor-formatting-helpers";

test("Enter после выполненной задачи создаёт unchecked item, а checkbox сразу меняет зачёркивание", async ({
  page,
}, info) => {
  await setTheme(page, "light");
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(page, date!, "- [x] Выполненная задача");
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");

  const editor = page.locator(".ProseMirror");
  const items = editor.locator(":scope > ul > .milkdown-list-item-block");
  const completedItem = items.first();
  const completedText = completedItem.locator(":scope > .list-item > .children > .content-dom > p");
  const checkedLabel = completedItem.locator(":scope > .list-item > .label-wrapper > .label.checked");

  await expect(completedText).toHaveCSS("text-decoration-line", "line-through");
  await checkedLabel.click();
  await expect(completedItem.locator(".label.unchecked")).toBeVisible();
  await expect(completedText).toHaveCSS("text-decoration-line", "none");
  await completedItem.locator(".label.unchecked").click();
  await expect(checkedLabel).toBeVisible();
  await expect(completedText).toHaveCSS("text-decoration-line", "line-through");

  await page.screenshot({ path: info.outputPath("task-checkbox-controls.png"), animations: "disabled" });

  await completedText.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0).locator(".label.checked")).toBeVisible();
  await expect(items.nth(1).locator(".label.unchecked")).toBeVisible();
  await page.keyboard.insertText("Новая задача");

  await expectSavedMarkdown(page, date!, /^[-*+] \[x\] Выполненная задача\n[-*+] \[ \] Новая задача\n?$/);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-journal-theme", "light");
  await expect(items.nth(0).locator(".label.checked")).toBeVisible();
  await expect(items.nth(1).locator(".label.unchecked")).toBeVisible();
  await expect(items.nth(0).locator(".content-dom > p")).toHaveCSS("text-decoration-line", "line-through");

  await setTheme(page, "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-journal-theme", "dark");
  await expect(items.nth(0).locator(".content-dom > p")).toHaveCSS("text-decoration-line", "line-through");
  await expect(items.nth(1).locator(".content-dom > p")).toHaveCSS("text-decoration-line", "none");
});

test("вложенная выполненная задача создаёт unchecked sibling и не наследует зачёркивание родителя", async ({
  page,
}) => {
  const date = today;
  expect(date).toBeTruthy();
  await putMarkdownNote(
    page,
    date!,
    ["- [x] Родитель", "  - [ ] Дочерняя задача", "  - [x] Вложенная выполненная"].join("\n"),
  );
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");

  const editor = page.locator(".ProseMirror");
  const parent = editor.locator(":scope > ul > .milkdown-list-item-block").first();
  const parentText = parent.locator(":scope > .list-item > .children > .content-dom > p");
  const nestedItems = parent.locator(":scope > .list-item > .children > .content-dom > ul > .milkdown-list-item-block");
  const openChildText = nestedItems.nth(0).locator(":scope > .list-item > .children > .content-dom > p");
  const completedChildText = nestedItems.nth(1).locator(":scope > .list-item > .children > .content-dom > p");

  await expect(parentText).toHaveCSS("text-decoration-line", "line-through");
  await expect(openChildText).toHaveCSS("text-decoration-line", "none");
  await expect(completedChildText).toHaveCSS("text-decoration-line", "line-through");

  await completedChildText.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await expect(nestedItems).toHaveCount(3);
  await expect(nestedItems.nth(1).locator(".label.checked")).toBeVisible();
  await expect(nestedItems.nth(2).locator(".label.unchecked")).toBeVisible();
  await page.keyboard.insertText("Новая вложенная задача");

  await expectSavedMarkdown(
    page,
    date!,
    /^[-*+] \[x\] Родитель\n[ \t]+[-*+] \[ \] Дочерняя задача\n[ \t]+[-*+] \[x\] Вложенная выполненная\n[ \t]+[-*+] \[ \] Новая вложенная задача\n?$/,
  );
});

test("длинный ordered list расширяет gutter и выравнивает marker по baseline текста", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const date = today;
  expect(date).toBeTruthy();

  const sourceMarkdown = longOrderedListMarkdown();
  await putMarkdownNote(page, date!, sourceMarkdown);
  await page.reload();

  const editor = page.locator(".ProseMirror");
  const orderedList = editor.locator(":scope > ol").first();
  const topLevelItems = orderedList.locator(":scope > .milkdown-list-item-block");
  await expect(topLevelItems).toHaveCount(120);

  const measureTopLevelItems = () =>
    topLevelItems.evaluateAll((items) =>
      items.map((item, index) => {
        const label = item.querySelector<HTMLElement>(":scope > .list-item > .label-wrapper > .label.ordered");
        const wrapper = item.querySelector<HTMLElement>(":scope > .list-item > .label-wrapper");
        const paragraph = item.querySelector<HTMLElement>(":scope > .list-item > .children > .content-dom > p");
        if (!label || !wrapper || !paragraph) return null;

        const labelRange = document.createRange();
        labelRange.selectNodeContents(label);
        const labelLineTops = [
          ...new Set(
            Array.from(labelRange.getClientRects())
              .filter((rect) => rect.width > 0 && rect.height > 0)
              .map((rect) => Math.round(rect.top * 10) / 10),
          ),
        ];
        const paragraphRange = document.createRange();
        paragraphRange.selectNodeContents(paragraph);
        const paragraphLineLefts = Array.from(paragraphRange.getClientRects())
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => Math.round(rect.left * 10) / 10);
        const labelRect = label.getBoundingClientRect();
        const wrapperRect = wrapper.getBoundingClientRect();
        const paragraphRect = paragraph.getBoundingClientRect();
        const labelTextRect = labelRange.getClientRects()[0];
        const paragraphFirstLineRect = paragraphRange.getClientRects()[0];
        const labelStyle = getComputedStyle(label);
        const paragraphStyle = getComputedStyle(paragraph);

        return {
          number: index + 1,
          marker: label.textContent?.trim(),
          markerLineCount: labelLineTops.length,
          markerWidth: labelRect.width,
          markerClientWidth: label.clientWidth,
          markerScrollWidth: label.scrollWidth,
          wrapperWidth: wrapperRect.width,
          markerWhiteSpace: getComputedStyle(label).whiteSpace,
          gapToText: paragraphRect.left - wrapperRect.right,
          baselineDifference:
            labelTextRect && paragraphFirstLineRect
              ? Math.abs(labelTextRect.bottom - paragraphFirstLineRect.bottom)
              : null,
          markerFontSize: labelStyle.fontSize,
          paragraphFontSize: paragraphStyle.fontSize,
          paragraphLineLefts,
        };
      }),
    );

  const measureIconItems = () =>
    editor.locator(".label.bullet, .label.checked, .label.unchecked").evaluateAll((labels) =>
      labels.map((label) => {
        const item = label.closest(".milkdown-list-item-block");
        const paragraph = item?.querySelector<HTMLElement>(":scope > .list-item > .children > .content-dom > p");
        const icon = label.querySelector<SVGElement>("svg");
        const wrapper = label.parentElement;
        if (!paragraph || !icon || !wrapper) return null;

        const paragraphRange = document.createRange();
        paragraphRange.selectNodeContents(paragraph);
        const paragraphFirstLineRect = paragraphRange.getClientRects()[0];
        const iconRect = icon.getBoundingClientRect();

        return {
          centerDifference: paragraphFirstLineRect
            ? Math.abs(
                (iconRect.top + iconRect.bottom) / 2 - (paragraphFirstLineRect.top + paragraphFirstLineRect.bottom) / 2,
              )
            : null,
          labelWidth: getComputedStyle(label).width,
          wrapperWidth: getComputedStyle(wrapper).width,
        };
      }),
    );

  const desktopLayout = await measureTopLevelItems();
  expect(desktopLayout).not.toContain(null);
  for (const number of [1, 8, 9, 10, 11, 18, 19, 20, 21, 98, 99, 100, 101, 118, 119, 120]) {
    const item = desktopLayout[number - 1]!;
    expect(item.marker).toBe(`${number}.`);
    expect(item.markerLineCount).toBe(1);
    expect(item.markerWhiteSpace).toBe("nowrap");
    expect(item.markerScrollWidth).toBeLessThanOrEqual(item.markerClientWidth + 1);
    expect(item.wrapperWidth).toBeGreaterThanOrEqual(item.markerWidth);
    expect(item.gapToText).toBeGreaterThan(0);
    expect(item.baselineDifference).not.toBeNull();
    expect(item.baselineDifference!).toBeLessThanOrEqual(0.5);
    expect(item.markerFontSize).toBe(item.paragraphFontSize);
  }
  expect(desktopLayout[99]!.wrapperWidth).toBeGreaterThan(desktopLayout[8]!.wrapperWidth);

  const desktopIconLayout = await measureIconItems();
  expect(desktopIconLayout).not.toContain(null);
  expect(desktopIconLayout.length).toBeGreaterThanOrEqual(4);
  for (const item of desktopIconLayout) {
    expect(item!.centerDifference).not.toBeNull();
    expect(item!.centerDifference!).toBeLessThanOrEqual(1);
    expect(item).toMatchObject({ labelWidth: "24px", wrapperWidth: "24px" });
  }

  const longItem = desktopLayout[11]!;
  expect(longItem.paragraphLineLefts.length).toBeGreaterThan(1);
  for (const lineLeft of longItem.paragraphLineLefts.slice(1)) {
    expect(Math.abs(lineLeft - longItem.paragraphLineLefts[0]!)).toBeLessThanOrEqual(1);
  }

  await editor.evaluate((element) => {
    element.style.fontSize = "19px";
    element.style.lineHeight = "2.05";
  });
  const customTypographyLayout = await measureTopLevelItems();
  for (const number of [1, 9, 10, 20, 99, 100]) {
    const item = customTypographyLayout[number - 1]!;
    expect(item.baselineDifference).not.toBeNull();
    expect(item.baselineDifference!).toBeLessThanOrEqual(0.5);
    expect(item.markerFontSize).toBe(item.paragraphFontSize);
  }
  const customTypographyIconLayout = await measureIconItems();
  for (const item of customTypographyIconLayout) {
    expect(item).not.toBeNull();
    expect(item!.centerDifference).not.toBeNull();
    expect(item!.centerDifference!).toBeLessThanOrEqual(1);
  }
  await editor.evaluate((element) => {
    element.style.removeProperty("font-size");
    element.style.removeProperty("line-height");
  });

  await expect(topLevelItems.nth(36).locator(":scope > .list-item > .children > .content-dom > p")).toBeEmpty();

  const mixedItem = topLevelItems.nth(41);
  await expect(mixedItem.locator(".children ol > .milkdown-list-item-block")).toHaveCount(2);
  await expect(mixedItem.locator(".children ul > .milkdown-list-item-block")).toHaveCount(1);
  const bulletParent = editor.locator(":scope > ul", { hasText: "Маркированный родитель" });
  await expect(bulletParent.locator("ol > .milkdown-list-item-block")).toHaveCount(2);

  const lastParagraph = topLevelItems.nth(119).locator(":scope > .list-item > .children > .content-dom > p");
  await lastParagraph.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" — сохранено");
  await expectSavedMarkdown(page, date!, /120\. Пункт 120 — сохранено/);
  await page.reload();
  await expect(editor.locator(":scope > ol").first().locator(":scope > .milkdown-list-item-block")).toHaveCount(120);
  await expect(
    editor.locator(":scope > ol").first().locator(":scope > .milkdown-list-item-block").nth(119),
  ).toContainText("Пункт 120 — сохранено");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const mobileItems = editor.locator(":scope > ol").first().locator(":scope > .milkdown-list-item-block");
  await expect(mobileItems).toHaveCount(120);
  const mobileLayout = await mobileItems.evaluateAll((items) =>
    items
      .map((item, index) => {
        if (![1, 8, 9, 10, 12, 19, 20, 99, 100, 119, 120].includes(index + 1)) return null;
        const label = item.querySelector<HTMLElement>(":scope > .list-item > .label-wrapper > .label.ordered");
        const wrapper = item.querySelector<HTMLElement>(":scope > .list-item > .label-wrapper");
        const paragraph = item.querySelector<HTMLElement>(":scope > .list-item > .children > .content-dom > p");
        if (!label || !wrapper || !paragraph) return null;
        const range = document.createRange();
        range.selectNodeContents(label);
        const lineTops = [...new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top * 10) / 10))];
        const paragraphRange = document.createRange();
        paragraphRange.selectNodeContents(paragraph);
        const paragraphLineLefts = Array.from(paragraphRange.getClientRects())
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => Math.round(rect.left * 10) / 10);
        const labelTextRect = range.getClientRects()[0];
        const paragraphFirstLineRect = paragraphRange.getClientRects()[0];
        const labelStyle = getComputedStyle(label);
        const paragraphStyle = getComputedStyle(paragraph);
        return {
          number: index + 1,
          marker: label.textContent?.trim(),
          markerLineCount: lineTops.length,
          markerFits: label.scrollWidth <= label.clientWidth + 1,
          gapToText: paragraph.getBoundingClientRect().left - wrapper.getBoundingClientRect().right,
          baselineDifference:
            labelTextRect && paragraphFirstLineRect
              ? Math.abs(labelTextRect.bottom - paragraphFirstLineRect.bottom)
              : null,
          markerFontSize: labelStyle.fontSize,
          paragraphFontSize: paragraphStyle.fontSize,
          paragraphLineLefts,
        };
      })
      .filter(Boolean),
  );
  expect(mobileLayout).toHaveLength(11);
  for (const item of mobileLayout) {
    expect(item!.marker).toBe(`${item!.number}.`);
    expect(item!.markerLineCount).toBe(1);
    expect(item!.markerFits).toBe(true);
    expect(item!.gapToText).toBeGreaterThan(0);
    expect(item!.baselineDifference).not.toBeNull();
    expect(item!.baselineDifference!).toBeLessThanOrEqual(0.5);
    expect(item!.markerFontSize).toBe(item!.paragraphFontSize);
  }
  const mobileIconLayout = await measureIconItems();
  for (const item of mobileIconLayout) {
    expect(item).not.toBeNull();
    expect(item!.centerDifference).not.toBeNull();
    expect(item!.centerDifference!).toBeLessThanOrEqual(1);
    expect(item).toMatchObject({ labelWidth: "24px", wrapperWidth: "24px" });
  }
  const mobileLongItem = mobileLayout.find((item) => item?.number === 12)!;
  expect(mobileLongItem.paragraphLineLefts.length).toBeGreaterThan(1);
  for (const lineLeft of mobileLongItem.paragraphLineLefts.slice(1)) {
    expect(Math.abs(lineLeft - mobileLongItem.paragraphLineLefts[0]!)).toBeLessThanOrEqual(1);
  }
  expect(await page.locator("main").evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const kind of ["journal", "regular"]) {
  test("пустой checkbox через плюс переживает autosave и переоткрытие " + kind, async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const regular = kind === "regular" ? await openNote(page, "") : undefined;
    const read = regular?.read ?? (() => readNote(page, today));
    await addDesktopBlock(page, editor.locator(":scope > p").first(), "Список задач");
    await expect(editor.locator(".label.unchecked")).toHaveCount(1);
    await expect
      .poll(async () => (regular ? await regular.read() : await lookupNote(page, today))?.markdown)
      .toContain("[ ]");
    const sent = (await read()).markdown;
    await expect(page.locator(".status")).toHaveText("Сохранено");
    if (regular) {
      await page.getByRole("button", { name: "Новая заметка", exact: true }).click();
      await expect(editor.locator(".label.unchecked")).toHaveCount(0);
      await regular.reopen();
    } else {
      await page.locator('[data-day="2026-08-11"] button').click();
      await expect(editor.locator(".label.unchecked")).toHaveCount(0);
      await page.locator('[data-day="2026-08-10"] button').click();
    }
    await expect(editor.locator(".label.unchecked")).toHaveCount(1);
    await expect(editor.locator(".label.bullet")).toHaveCount(0);
    await expect(editor.locator(".content-dom > p")).toHaveText("");
    expect((await read()).markdown).toBe(sent);
  });
}
