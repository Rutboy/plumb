import { lookupNote } from "./fixtures";
import { expect, type Locator, type Page } from "@playwright/test";

export async function expectMenuNearBlock(block: Locator, menu: Locator) {
  const [blockBounds, menuBounds, viewport] = await Promise.all([
    block.boundingBox(),
    menu.boundingBox(),
    menu.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
  ]);
  expect(blockBounds).not.toBeNull();
  expect(menuBounds).not.toBeNull();

  const horizontalGap = Math.max(
    0,
    menuBounds!.x - blockBounds!.x - blockBounds!.width,
    blockBounds!.x - menuBounds!.x - menuBounds!.width,
  );
  const verticalGap = Math.max(
    0,
    menuBounds!.y - blockBounds!.y - blockBounds!.height,
    blockBounds!.y - menuBounds!.y - menuBounds!.height,
  );
  expect(horizontalGap).toBeLessThanOrEqual(16);
  expect(verticalGap).toBeLessThanOrEqual(16);
  expect(menuBounds!.x).toBeGreaterThanOrEqual(0);
  expect(menuBounds!.x + menuBounds!.width).toBeLessThanOrEqual(viewport.width);
  expect(menuBounds!.y).toBeGreaterThanOrEqual(0);
  expect(menuBounds!.y + menuBounds!.height).toBeLessThanOrEqual(viewport.height);
}

export async function firstRenderedLine(block: Locator) {
  return block.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (!text.textContent?.trim() || text.parentElement?.closest('[contenteditable="false"]')) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const rect = Array.from(range.getClientRects()).find((rect) => rect.width > 0 && rect.height > 0);
      if (rect) return { y: rect.y, height: rect.height };
    }
    throw new Error("Expected a rendered text line");
  });
}

export async function expectHandleOnFirstLine(block: Locator, handle: Locator) {
  await expect
    .poll(async () => {
      const [line, handleBounds] = await Promise.all([firstRenderedLine(block), handle.boundingBox()]);
      if (!handleBounds) return Infinity;
      return Math.abs(handleBounds.y + handleBounds.height / 2 - line.y - line.height / 2);
    })
    .toBeLessThan(3);
}

export async function dragBetweenCells(page: Page, from: Locator, to: Locator) {
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  const [fromBounds, toBounds] = await Promise.all([from.boundingBox(), to.boundingBox()]);
  expect(fromBounds).not.toBeNull();
  expect(toBounds).not.toBeNull();

  const start = {
    x: fromBounds!.x + fromBounds!.width / 2,
    y: fromBounds!.y + fromBounds!.height / 2,
  };
  const end = {
    x: toBounds!.x + toBounds!.width / 2,
    y: toBounds!.y + toBounds!.height / 2,
  };

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

export function tableCell(table: Locator, coordinate: string) {
  const column = coordinate.charCodeAt(0) - "A".charCodeAt(0);
  const row = Number(coordinate.slice(1)) - 1;
  return table.locator("tr").nth(row).locator("th, td").nth(column);
}

export async function selectedCellCoordinates(table: Locator) {
  return table
    .locator("tr")
    .evaluateAll((rows) =>
      rows.flatMap((row, rowIndex) =>
        Array.from(row.querySelectorAll("th, td")).flatMap((cell, columnIndex) =>
          cell.classList.contains("selectedCell")
            ? [`${String.fromCharCode("A".charCodeAt(0) + columnIndex)}${rowIndex + 1}`]
            : [],
        ),
      ),
    );
}

export async function expectSelectedCells(table: Locator, coordinates: string[]) {
  await expect.poll(() => selectedCellCoordinates(table)).toEqual(coordinates);
}

export { putMarkdownNote } from "./fixtures";
export async function expectSavedMarkdown(page: Page, date: string, expected: RegExp) {
  await expect.poll(async () => (await lookupNote(page, date))?.markdown ?? "").toMatch(expected);
}

export async function openDesktopBlockMenu(page: Page, block: Locator, action: "Добавить блок" | "Преобразовать блок") {
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  await block.click();
  await block.hover();
  const button = page.getByRole("button", { name: action, exact: true });
  await expect(button).toBeVisible();
  await button.click();
  const menu = page.getByRole("menu", {
    name: action,
    exact: true,
  });
  await expect(menu).toBeVisible();
  return menu;
}

export async function transformDesktopBlock(page: Page, block: Locator, type: string) {
  const menu = await openDesktopBlockMenu(page, block, "Преобразовать блок");
  await menu.getByRole("menuitemradio", { name: type, exact: true }).click();
  await expect(menu).toBeHidden();
}

export async function addDesktopBlock(page: Page, block: Locator, type: string) {
  const menu = await openDesktopBlockMenu(page, block, "Добавить блок");
  await menu
    .getByRole("menuitem", { name: type, exact: true })
    .or(menu.getByRole("menuitemradio", { name: type, exact: true }))
    .click();
  await expect(menu).toBeHidden();
  await expect(page.locator(".ProseMirror")).toBeFocused();
}

export async function expectCollapsedCaretAtTextEnd(target: Locator, expectedText: string) {
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const selection = element.ownerDocument.getSelection();

        if (!selection?.isCollapsed || !selection.focusNode || !element.contains(selection.focusNode)) {
          return null;
        }

        const beforeCaret = element.ownerDocument.createRange();
        beforeCaret.selectNodeContents(element);
        beforeCaret.setEnd(selection.focusNode, selection.focusOffset);

        return {
          beforeCaret: beforeCaret.toString(),
          text: element.textContent ?? "",
        };
      }),
    )
    .toEqual({
      beforeCaret: expectedText,
      text: expectedText,
    });
}

export async function pasteClipboardData(page: Page, data: { html?: string; text: string }) {
  await page.locator(".ProseMirror").evaluate((editor, clipboard) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", clipboard.text);
    if (clipboard.html) dataTransfer.setData("text/html", clipboard.html);
    editor.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dataTransfer,
      }),
    );
  }, data);
}

export async function replaceEditorContentsWithPaste(page: Page, data: { html?: string; text: string }) {
  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await expect(editor).toHaveText("");
  await pasteClipboardData(page, data);
}

export async function expectReadOnlyTableLayout(wrapper: Locator, rowCount: number) {
  const table = wrapper.locator(":scope > table");
  await expect(table).toBeVisible();
  await expect(table.locator("tr")).toHaveCount(rowCount);

  const [wrapperBounds, tableBounds, styles] = await Promise.all([
    wrapper.boundingBox(),
    table.boundingBox(),
    table.evaluate((element) => {
      const renderedTable = element as HTMLTableElement;
      const tableStyles = getComputedStyle(renderedTable);
      const headStyles = getComputedStyle(renderedTable.tHead!);
      const bodyRowStyles = getComputedStyle(renderedTable.tBodies[0]!.rows[0]!);
      return {
        marginTop: tableStyles.marginTop,
        marginBottom: tableStyles.marginBottom,
        borderCollapse: tableStyles.borderCollapse,
        headBorderBottom: headStyles.borderBottomWidth,
        bodyRowBorderBottom: bodyRowStyles.borderBottomWidth,
      };
    }),
  ]);
  expect(wrapperBounds).not.toBeNull();
  expect(tableBounds).not.toBeNull();

  const topGap = tableBounds!.y - wrapperBounds!.y;
  // WebView2 uses a non-overlay Windows scrollbar. Measure the same
  // content gap as headless Chromium, excluding only the native scrollbar.
  const scrollbar = await wrapper.evaluate((el) => {
    const style = getComputedStyle(el);
    return (
      (el as HTMLElement).offsetHeight -
      el.clientHeight -
      parseFloat(style.borderTopWidth) -
      parseFloat(style.borderBottomWidth)
    );
  });
  const bottomGap = wrapperBounds!.y + wrapperBounds!.height - scrollbar - tableBounds!.y - tableBounds!.height;
  expect(topGap).toBeGreaterThanOrEqual(0);
  expect(topGap).toBeLessThanOrEqual(2);
  expect(bottomGap).toBeGreaterThanOrEqual(0);
  expect(bottomGap).toBeLessThanOrEqual(2);
  expect(styles).toEqual({
    marginTop: "0px",
    marginBottom: "0px",
    borderCollapse: "collapse",
    headBorderBottom: "0px",
    bodyRowBorderBottom: "0px",
  });
}

export async function moveToCellEdge(page: Page, cell: Locator, edge: "right" | "bottom") {
  const bounds = await cell.boundingBox();
  expect(bounds).not.toBeNull();
  await page.mouse.move(
    edge === "right" ? bounds!.x + bounds!.width - 2 : bounds!.x + bounds!.width / 2,
    edge === "bottom" ? bounds!.y + bounds!.height - 2 : bounds!.y + bounds!.height / 2,
  );
}

export async function dragTableHandle(
  page: Page,
  handle: Locator,
  target: Locator,
  edge: "left" | "right" | "top" | "bottom",
) {
  const [handleBounds, targetBounds] = await Promise.all([handle.boundingBox(), target.boundingBox()]);
  expect(handleBounds).not.toBeNull();
  expect(targetBounds).not.toBeNull();

  const start = {
    x: handleBounds!.x + handleBounds!.width / 2,
    y: handleBounds!.y + handleBounds!.height / 2,
  };
  const end = {
    x:
      edge === "left"
        ? targetBounds!.x + 4
        : edge === "right"
          ? targetBounds!.x + targetBounds!.width - 4
          : targetBounds!.x + targetBounds!.width / 2,
    y:
      edge === "top"
        ? targetBounds!.y + 4
        : edge === "bottom"
          ? targetBounds!.y + targetBounds!.height - 4
          : targetBounds!.y + targetBounds!.height / 2,
  };

  // Playwright's pointer API does not consistently start native HTML drag events.
  // Dispatch the drag lifecycle consumed by KakDela Editor's block handles.
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await handle.dispatchEvent("dragstart", {
    bubbles: true,
    cancelable: true,
    clientX: start.x,
    clientY: start.y,
    dataTransfer,
  });
  await page.waitForTimeout(50);
  await page.dispatchEvent("body", "dragover", {
    bubbles: true,
    cancelable: true,
    clientX: end.x,
    clientY: end.y,
    dataTransfer,
  });
  await page.waitForTimeout(50);
  await page.dispatchEvent("body", "drop", {
    bubbles: true,
    cancelable: true,
    clientX: end.x,
    clientY: end.y,
    dataTransfer,
  });
  // A real HTML drag always ends with dragend. The owned NodeView now survives
  // selection changes, so cleanup mustn't rely on it being destroyed by drop.
  await handle.dispatchEvent("dragend", { bubbles: true, dataTransfer });
  await dataTransfer.dispose();
}

export const tableWithEmptyCells = `| A1 |  | C1 | D1 |
| --- | --- | --- | --- |
| A2 | B2 |  | D2 |
|  | B3 | C3 | D3 |
| A4 | B4 | C4 |  |`;

export const markdown = `# Заголовок первого уровня

## Заголовок второго уровня

### Заголовок третьего уровня

Абзац с **жирным**, *курсивом*, ==маркером== и [ссылкой](https://example.com).

- Первый пункт
- Второй пункт

1. Первый шаг
2. Второй шаг

- [ ] Открытая задача
- [x] Выполненная задача

> Спокойная цитата
`;

export function longOrderedListMarkdown() {
  const items = Array.from({ length: 120 }, (_, index) => {
    const number = index + 1;
    if (number === 12) {
      return `${number}. Очень длинный пункт ${"с продолжением, которое должно переноситься по ширине редактора, ".repeat(12)}`;
    }
    if (number === 37) return `${number}.`;
    if (number === 42) {
      return [
        `${number}. Пункт ${number} с вложенными списками`,
        "    1. Вложенный нумерованный пункт",
        "    2. Ещё один вложенный нумерованный пункт",
        "    - Вложенный маркированный пункт",
      ].join("\n");
    }
    return `${number}. Пункт ${number}`;
  });

  return [
    ...items,
    "",
    "Маркированный список с вложенной нумерацией:",
    "",
    "- Маркированный родитель",
    "  1. Нумерованный пункт внутри маркированного списка",
    "  2. Второй нумерованный пункт внутри маркированного списка",
    "",
    "Task list:",
    "",
    "- [ ] Неизменённая задача",
    "- [x] Выполненная задача",
  ].join("\n");
}

export async function expectReadOnlyTaskLayout(entry: Locator) {
  const completedTask = entry.locator(".task-list-item-content-checked");
  const openNestedTask = entry
    .locator(".task-list-item-content:not(.task-list-item-content-checked)")
    .filter({ hasText: "Невыполненная дочерняя задача" });
  const checkboxes = entry.getByRole("checkbox");

  await expect(completedTask).toHaveText("Выполненный родитель");
  await expect(completedTask).toHaveCSS("text-decoration-line", "line-through");
  await expect(completedTask).not.toContainText("Невыполненная дочерняя задача");
  await expect(openNestedTask).toHaveCSS("text-decoration-line", "none");
  await expect(checkboxes).toHaveCount(2);
  await expect(checkboxes.nth(0)).toBeChecked();
  await expect(checkboxes.nth(1)).not.toBeChecked();
  await expect(checkboxes.nth(0)).toBeDisabled();
  await expect(checkboxes.nth(1)).toBeDisabled();
}
