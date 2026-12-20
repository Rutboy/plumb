import { lookupNote, test, openDay, openFeed, readNote, setTheme } from "./fixtures";
import { expect, type Locator } from "@playwright/test";
import {
  dragBetweenCells,
  tableCell,
  expectSelectedCells,
  putMarkdownNote,
  expectReadOnlyTableLayout,
  moveToCellEdge,
  dragTableHandle,
  tableWithEmptyCells,
  expectReadOnlyTaskLayout,
} from "./editor-formatting-helpers";

test("CellSelection следует геометрии 4×4 во всех направлениях и не зависит от пустых ячеек", async ({ page }) => {
  const date = "2026-08-13";
  await putMarkdownNote(page, date, tableWithEmptyCells);
  await openDay(page, date);

  const table = page.locator(".ProseMirror .milkdown-table-block table.children");
  await expect(table.locator("tr")).toHaveCount(4);
  await expect(table.locator("th, td")).toHaveCount(16);

  const scenarios = [
    ["A1", "C3", ["A1", "B1", "C1", "A2", "B2", "C2", "A3", "B3", "C3"]],
    ["C3", "A1", ["A1", "B1", "C1", "A2", "B2", "C2", "A3", "B3", "C3"]],
    ["C1", "A3", ["A1", "B1", "C1", "A2", "B2", "C2", "A3", "B3", "C3"]],
    ["A3", "C1", ["A1", "B1", "C1", "A2", "B2", "C2", "A3", "B3", "C3"]],
    ["B1", "B3", ["B1", "B2", "B3"]],
    ["B3", "B1", ["B1", "B2", "B3"]],
    ["A2", "C2", ["A2", "B2", "C2"]],
    ["C2", "A2", ["A2", "B2", "C2"]],
    ["A3", "C3", ["A3", "B3", "C3"]],
    ["C3", "A3", ["A3", "B3", "C3"]],
    ["A1", "C1", ["A1", "B1", "C1"]],
    ["B1", "D4", ["B1", "C1", "D1", "B2", "C2", "D2", "B3", "C3", "D3", "B4", "C4", "D4"]],
  ] as const;

  for (const [from, to, expected] of scenarios) {
    await test.step(`${from} → ${to}`, async () => {
      await dragBetweenCells(page, tableCell(table, from), tableCell(table, to));
      await expectSelectedCells(table, [...expected]);
    });
  }

  const b3Bounds = await tableCell(table, "B3").boundingBox();
  const b2Bounds = await tableCell(table, "B2").boundingBox();
  const b1Bounds = await tableCell(table, "B1").boundingBox();
  expect(b3Bounds).not.toBeNull();
  expect(b2Bounds).not.toBeNull();
  expect(b1Bounds).not.toBeNull();
  await page.mouse.move(b3Bounds!.x + b3Bounds!.width / 2, b3Bounds!.y + b3Bounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(b2Bounds!.x + b2Bounds!.width / 2, b2Bounds!.y + b2Bounds!.height / 2);
  await expectSelectedCells(table, ["B2", "B3"]);
  await page.mouse.move(b1Bounds!.x + b1Bounds!.width / 2, b1Bounds!.y + b1Bounds!.height / 2);
  await expectSelectedCells(table, ["B1", "B2", "B3"]);
  await page.mouse.up();

  await tableCell(table, "B2").locator("p").selectText();
  await expectSelectedCells(table, []);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("B2");
  // Collapse text selection before the next rectangle; the floating text toolbar
  // sits above B2 and can cover A1 now that the rows are compact.
  await page.keyboard.press("ArrowRight");

  await tableCell(table, "A1").click();
  await tableCell(table, "C3").click({ modifiers: ["Shift"] });
  await expectSelectedCells(table, ["A1", "B1", "C1", "A2", "B2", "C2", "A3", "B3", "C3"]);

  const columnHandle = page.locator(".milkdown-table-block .cell-handle[data-role='col-drag-handle']");
  await tableCell(table, "B2").hover();
  await expect(columnHandle).toHaveAttribute("data-show", "true");
  await columnHandle.click();
  await expectSelectedCells(table, ["B1", "B2", "B3", "B4"]);

  const rowHandle = page.locator(".milkdown-table-block .cell-handle[data-role='row-drag-handle']");
  await tableCell(table, "A3").hover();
  await expect(rowHandle).toHaveAttribute("data-show", "true");
  await rowHandle.click();
  await expectSelectedCells(table, ["A3", "B3", "C3", "D3"]);

  await dragBetweenCells(page, tableCell(table, "A2"), tableCell(table, "C3"));
  await expectSelectedCells(table, ["A2", "B2", "C2", "A3", "B3", "C3"]);
  const selectionStyles = await table.evaluate((element) => {
    const rows = element.querySelectorAll("tr");
    const selected = rows[1]!.querySelectorAll("th, td")[0] as HTMLElement;
    const emptySelected = rows[1]!.querySelectorAll("th, td")[2] as HTMLElement;
    const normal = rows[1]!.querySelectorAll("th, td")[3] as HTMLElement;
    return {
      selectedBackground: getComputedStyle(selected).backgroundColor,
      emptySelectedBackground: getComputedStyle(emptySelected).backgroundColor,
      normalBackground: getComputedStyle(normal).backgroundColor,
      selectedText: getComputedStyle(selected.querySelector("p")!).color,
      normalText: getComputedStyle(normal.querySelector("p")!).color,
      overlayContent: getComputedStyle(selected, "::after").content,
    };
  });
  expect(selectionStyles.selectedBackground).toBe(selectionStyles.emptySelectedBackground);
  expect(selectionStyles.selectedBackground).not.toBe(selectionStyles.normalBackground);
  expect(selectionStyles.selectedText).toBe(selectionStyles.normalText);
  expect(selectionStyles.overlayContent).toBe("none");
  await page.screenshot({ path: test.info().outputPath("table-cell-selection.png") });
});

test("clipboard, paste и очистка сохраняют прямоугольную геометрию с пустыми ячейками", async ({ page, context }) => {
  const date = "2026-08-14";
  await putMarkdownNote(page, date, tableWithEmptyCells);
  await openDay(page, date);

  const table = page.locator(".ProseMirror .milkdown-table-block table.children");
  await expect(table.locator("th, td")).toHaveCount(16);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  await dragBetweenCells(page, tableCell(table, "A1"), tableCell(table, "C2"));
  await page.keyboard.press("ControlOrMeta+C");
  const copied = await page.evaluate(async () => {
    const text = await navigator.clipboard.readText();
    const [item] = await navigator.clipboard.read();
    const html = item?.types.includes("text/html") ? await (await item.getType("text/html")).text() : "";
    const document = new DOMParser().parseFromString(html, "text/html");
    return {
      text,
      matrix: Array.from(document.querySelectorAll("tr")).map((row) =>
        Array.from(row.querySelectorAll("th, td")).map((cell) => cell.textContent ?? ""),
      ),
    };
  });
  expect(copied.matrix).toEqual([
    ["A1", "", "C1"],
    ["A2", "B2", ""],
  ]);
  expect(copied.text).toContain("A1");
  expect(copied.text).toContain("C1");
  expect(copied.text).toContain("A2");
  expect(copied.text).toContain("B2");

  await dragBetweenCells(page, tableCell(table, "B3"), tableCell(table, "D4"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(tableCell(table, "B3")).toHaveText("A1");
  await expect(tableCell(table, "C3")).toHaveText("");
  await expect(tableCell(table, "D3")).toHaveText("C1");
  await expect(tableCell(table, "B4")).toHaveText("A2");
  await expect(tableCell(table, "C4")).toHaveText("B2");
  await expect(tableCell(table, "D4")).toHaveText("");
  await expectSelectedCells(table, ["B3", "C3", "D3", "B4", "C4", "D4"]);
  await page.keyboard.press("ControlOrMeta+Z");

  await dragBetweenCells(page, tableCell(table, "B1"), tableCell(table, "C1"));
  await page.keyboard.press("ControlOrMeta+C");
  await dragBetweenCells(page, tableCell(table, "A3"), tableCell(table, "B3"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(tableCell(table, "A3")).toHaveText("");
  await expect(tableCell(table, "B3")).toHaveText("C1");
  await page.keyboard.press("ControlOrMeta+Z");

  await dragBetweenCells(page, tableCell(table, "A1"), tableCell(table, "B1"));
  await page.keyboard.press("ControlOrMeta+C");
  await dragBetweenCells(page, tableCell(table, "C3"), tableCell(table, "D3"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(tableCell(table, "C3")).toHaveText("A1");
  await expect(tableCell(table, "D3")).toHaveText("");
  await page.keyboard.press("ControlOrMeta+Z");

  await dragBetweenCells(page, tableCell(table, "A2"), tableCell(table, "D3"));
  await page.keyboard.press("ControlOrMeta+V");
  await expect(table.locator("tr").nth(1).locator("th, td")).toHaveText(["A1", "", "A1", ""]);
  await expect(table.locator("tr").nth(2).locator("th, td")).toHaveText(["A1", "", "A1", ""]);
  await page.keyboard.press("ControlOrMeta+Z");

  await dragBetweenCells(page, tableCell(table, "B2"), tableCell(table, "C3"));
  await page.keyboard.press("Backspace");
  await expect(tableCell(table, "B2")).toHaveText("");
  await expect(tableCell(table, "C2")).toHaveText("");
  await expect(tableCell(table, "B3")).toHaveText("");
  await expect(tableCell(table, "C3")).toHaveText("");
  await expectSelectedCells(table, ["B2", "C2", "B3", "C3"]);
  await expect(table.locator("tr")).toHaveCount(4);
  await page.keyboard.press("ControlOrMeta+Z");

  await dragBetweenCells(page, tableCell(table, "B2"), tableCell(table, "C3"));
  await page.keyboard.press("Delete");
  await expect(tableCell(table, "B2")).toHaveText("");
  await expect(tableCell(table, "C2")).toHaveText("");
  await expect(tableCell(table, "B3")).toHaveText("");
  await expect(tableCell(table, "C3")).toHaveText("");
  await expectSelectedCells(table, ["B2", "C2", "B3", "C3"]);
  await expect(table.locator("th, td")).toHaveCount(16);
});

test("таблица KakDela Editor поддерживает CellSelection, штатные controls и Markdown round-trip", async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);

  const date = "2026-08-12";
  await openDay(page, date);

  const editor = page.locator(".ProseMirror");
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.click();
  await page.keyboard.type("/");

  async function expectSavedTableShape(rows: number, columns: number) {
    // Each add/delete phase must round-trip before the inverse operation.
    // Otherwise the matrix can observe an old, equal-looking 3×3 revision.
    await expect
      .poll(async () => {
        const response = await lookupNote(page, date);
        if (!response) return [];

        const { markdown } = response;
        return markdown
          .split("\n")
          .filter((line) => line.startsWith("|"))
          .map((line) => line.split("|").length - 2);
      })
      .toEqual(Array.from({ length: rows + 1 }, () => columns));
    await expect(page.locator(".status")).toHaveText("Сохранено");
  }

  const blockMenu = page.locator(".milkdown-slash-menu[data-show='true']");
  await expect(blockMenu.getByText("Таблица", { exact: true })).toBeVisible();
  await blockMenu.getByText("Таблица", { exact: true }).click();

  const table = editor.locator(".milkdown-table-block table.children");
  await expect(table).toBeVisible();
  await expect(editor.locator(":scope > p")).toHaveCount(0);
  await expect(table.locator("tr")).toHaveCount(3);
  const cells = table.locator("th, td");
  await expect(cells).toHaveCount(9);

  await cells.nth(0).click();
  for (const [index, value] of ["A1", "B1", "C1", "A2", "B2", "C2", "A3", "B3", "C3"].entries()) {
    await page.keyboard.type(value);
    if (index < 8) await page.keyboard.press("Tab");
  }

  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("-previous");
  await expect(cells.nth(7)).toHaveText("-previous");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cells.nth(7)).toHaveText("B3");
  await page.keyboard.press("Tab");

  await cells.nth(1).locator("p").selectText();
  await expect(table.locator(".selectedCell")).toHaveCount(0);
  await expect(page.locator(".milkdown-toolbar[data-show='true']")).toBeVisible();
  await page.keyboard.press("Escape");

  await cells.nth(8).click();
  await page.waitForTimeout(50);
  await dragBetweenCells(page, cells.nth(1), cells.nth(7));
  await expect(table.locator(".selectedCell")).toHaveText(["B1", "B2", "B3"]);
  await expect(cells.nth(0)).not.toHaveClass(/selectedCell/);
  await expect(cells.nth(2)).not.toHaveClass(/selectedCell/);

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.keyboard.press("ControlOrMeta+C");
  const copiedColumn = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedColumn).toContain("B1");
  expect(copiedColumn).toContain("B2");
  expect(copiedColumn).toContain("B3");
  expect(copiedColumn).not.toMatch(/A[1-3]|C[1-3]/);
  const copiedHtml = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    if (!item?.types.includes("text/html")) return "";
    return (await item.getType("text/html")).text();
  });
  expect(copiedHtml).toContain("<table");

  await page.keyboard.press("Delete");
  await expect(table.locator(".selectedCell")).toHaveText(["", "", ""]);
  await expect(cells.nth(0)).toHaveText("A1");
  await expect(cells.nth(2)).toHaveText("C1");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(table.locator(".selectedCell")).toHaveText(["B1", "B2", "B3"]);

  const columnHandle = page.locator(".milkdown-table-block .cell-handle[data-role='col-drag-handle']");
  await cells.nth(5).click();
  await page.waitForTimeout(50);
  await cells.nth(5).hover();
  await expect(columnHandle).toHaveAttribute("data-show", "true");
  await columnHandle.click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(cells.nth(2)).toHaveText("B1");
  await expect(cells.nth(5)).toHaveText("B2");
  await expect(cells.nth(8)).toHaveText("B3");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(cells.nth(2)).toHaveText("C1");
  await expect(cells.nth(5)).toHaveText("C2");
  await expect(cells.nth(8)).toHaveText("C3");

  await cells.nth(4).hover();
  await expect(columnHandle).toHaveAttribute("data-show", "true");
  await columnHandle.click();
  await expect(table.locator(".selectedCell")).toHaveText(["B1", "B2", "B3"]);
  const columnActions = columnHandle.locator(".button-group");
  await expect(columnActions).toHaveAttribute("data-show", "true");
  await columnActions.getByRole("button", { name: "Выровнять по центру", exact: true }).click();
  await expect.poll(() => cells.nth(4).evaluate((cell) => getComputedStyle(cell).textAlign)).toBe("center");

  await cells.nth(4).hover();
  // Assert after the old upstream hide window so the owned hover lifecycle,
  // rather than a transient initial state, keeps the row control available.
  await page.waitForTimeout(260);
  const rowHandle = page.locator(".milkdown-table-block .cell-handle[data-role='row-drag-handle']");
  await expect(rowHandle).toHaveAttribute("data-show", "true");
  await rowHandle.click();
  await expect(table.locator(".selectedCell")).toHaveText(["A2", "B2", "C2"]);

  await cells.nth(8).click();
  await page.waitForTimeout(50);
  await dragBetweenCells(page, cells.nth(0), cells.nth(4));
  await expect(table.locator(".selectedCell")).toHaveText(["A1", "B1", "A2", "B2"]);
  await expect(cells.nth(2)).not.toHaveClass(/selectedCell/);
  await expect(cells.nth(5)).not.toHaveClass(/selectedCell/);

  await cells.nth(4).hover();
  await dragTableHandle(page, columnHandle, cells.nth(2), "right");
  await expect(table.locator("tr").first().locator("th, td")).toHaveText(["A1", "C1", "B1"]);
  await cells.nth(5).hover();
  await dragTableHandle(page, columnHandle, cells.nth(1), "left");
  await expect(table.locator("tr").first().locator("th, td")).toHaveText(["A1", "B1", "C1"]);

  await cells.nth(3).hover();
  await dragTableHandle(page, rowHandle, cells.nth(6), "bottom");
  await expect(table.locator("tr").nth(1).locator("th, td")).toHaveText(["A3", "B3", "C3"]);
  await table.locator("tr").last().locator("th, td").first().hover();
  await dragTableHandle(page, rowHandle, table.locator("tr").nth(1).locator("th, td").first(), "top");
  await expect(table.locator("tr").nth(1).locator("th, td")).toHaveText(["A2", "B2", "C2"]);

  const addColumnHandle = page.locator(".milkdown-table-block .line-handle[data-role='y-line-drag-handle']");
  await moveToCellEdge(page, cells.nth(2), "right");
  await expect(addColumnHandle).toHaveAttribute("data-show", "true");
  await addColumnHandle.getByRole("button").click();
  await expect(table.locator("tr").first().locator("th, td")).toHaveCount(4);
  await expectSavedTableShape(3, 4);

  await table.locator("tr").nth(1).locator("th, td").last().hover();
  await columnHandle.click();
  // The owned menu must remain open after its hover/focus timers settle rather
  // than only flashing into view.
  await page.waitForTimeout(260);
  await expect(columnHandle.locator(".button-group")).toHaveAttribute("data-show", "true");
  await columnHandle.getByRole("button", { name: "Удалить столбец", exact: true }).click();
  await expect(table.locator("tr").first().locator("th, td")).toHaveCount(3);
  await expectSavedTableShape(3, 3);

  const addRowHandle = page.locator(".milkdown-table-block .line-handle[data-role='x-line-drag-handle']");
  await moveToCellEdge(page, table.locator("tr").last().locator("th, td").first(), "bottom");
  await expect(addRowHandle).toHaveAttribute("data-show", "true");
  await addRowHandle.getByRole("button").click();
  await expect(table.locator("tr")).toHaveCount(4);
  await expectSavedTableShape(4, 3);

  await table.locator("tr").last().locator("th, td").first().hover();
  await rowHandle.click();
  await expect(rowHandle.locator(".button-group")).toHaveAttribute("data-show", "true");
  await rowHandle.getByRole("button", { name: "Удалить строку", exact: true }).click();
  await expect(table.locator("tr")).toHaveCount(3);
  await expectSavedTableShape(3, 3);

  await moveToCellEdge(page, table.locator("tr").first().locator("th, td").last(), "right");
  await addColumnHandle.getByRole("button").click();
  await expect(table.locator("tr").first().locator("th, td")).toHaveCount(4);
  await moveToCellEdge(page, table.locator("tr").last().locator("th, td").first(), "bottom");
  await addRowHandle.getByRole("button").click();
  await expect(table.locator("tr")).toHaveCount(4);
  await table.locator("tr").last().locator("th, td").last().click();
  await page.waitForTimeout(50);
  await page.keyboard.type("D4");

  let savedMarkdown = "";
  await expect
    .poll(async () => {
      const savedResponse = await readNote(page, date);

      savedMarkdown = savedResponse.markdown as string;
      return savedMarkdown;
    })
    .toContain("D4");
  expect(savedMarkdown).toContain("| A1");
  expect(savedMarkdown).toContain("| A3");
  expect(savedMarkdown).not.toContain("<table");

  await page.reload();
  const restoredTable = page.locator(".ProseMirror .milkdown-table-block table.children");
  await expect(restoredTable.locator("tr")).toHaveCount(4);
  await expect(restoredTable.locator("th, td")).toHaveCount(16);
  await expect(restoredTable).toContainText("D4");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(restoredTable).toBeVisible();
  const mobileMain = page.locator("main");
  const mobileTableWrapper = page.locator(".milkdown-table-block .table-wrapper");
  const mobileOverflow = await mobileTableWrapper.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    right: element.getBoundingClientRect().right,
    overflowX: getComputedStyle(element).overflowX,
  }));
  expect(mobileOverflow.overflowX).toBe("auto");
  // Short columns are content-sized; four short values needn't overflow anymore.
  expect(mobileOverflow.scrollWidth).toBeGreaterThanOrEqual(mobileOverflow.clientWidth);
  expect(mobileOverflow.right).toBeLessThanOrEqual(390);
  expect(await mobileMain.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(390);
});

test("read-only Markdown tables keep their rows and scroll locally in feeds", async ({ page }) => {
  await putMarkdownNote(
    page,
    "2026-08-10",
    `| Столбец 1 | Столбец 2 | Столбец 3 |
| --- | --- | --- |
| Одна строка | Короткая таблица | Готово |`,
  );
  await putMarkdownNote(
    page,
    "2026-08-11",
    `| Столбец 1 | Столбец 2 | Столбец 3 |
| --- | --- | --- |
| | Проверка пустых строк | |
| | | |
| | | |`,
  );
  await putMarkdownNote(
    page,
    "2026-08-12",
    `- [x] Выполненный родитель
  - [ ] Невыполненная дочерняя задача`,
  );
  await putMarkdownNote(
    page,
    "2026-08-13",
    `| A | B | C | D | E | F | G | H |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Широкая таблица | B1 | C1 | D1 | E1 | F1 | G1 | H1 |`,
  );

  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, "light");
  await openFeed(page, "week");
  await expect(page.locator("html")).toHaveAttribute("data-journal-theme", "light");
  const compactTable = page.locator(".feed-entry", { hasText: "Короткая таблица" }).locator(".markdown-table-scroll");
  const emptyRowsTable = page
    .locator(".feed-entry", { hasText: "Проверка пустых строк" })
    .locator(".markdown-table-scroll");
  const wideTable = page.locator(".feed-entry", { hasText: "Широкая таблица" }).locator(".markdown-table-scroll");
  await expectReadOnlyTableLayout(compactTable, 2);
  await expectReadOnlyTableLayout(emptyRowsTable, 4);
  await expectReadOnlyTableLayout(wideTable, 2);
  await expect(emptyRowsTable).not.toContainText("<br />");
  const taskEntry = page.locator(".feed-entry", { hasText: "Выполненный родитель" });
  await expectReadOnlyTaskLayout(taskEntry);

  await page.setViewportSize({ width: 768, height: 900 });
  await setTheme(page, "dark");
  await openFeed(page, "month");
  await expect(page.locator("html")).toHaveAttribute("data-journal-theme", "dark");
  await expectReadOnlyTableLayout(
    page.locator(".feed-entry", { hasText: "Проверка пустых строк" }).locator(".markdown-table-scroll"),
    4,
  );
  await expectReadOnlyTaskLayout(page.locator(".feed-entry", { hasText: "Выполненный родитель" }));

  await page.setViewportSize({ width: 390, height: 844 });
  await openFeed(page, "week");
  const mobileMain = page.locator("main");
  const mobileWideTable = page.locator(".feed-entry", { hasText: "Широкая таблица" }).locator(".markdown-table-scroll");
  await expectReadOnlyTableLayout(mobileWideTable, 2);
  const overflow = await mobileWideTable.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    right: element.getBoundingClientRect().right,
    overflowX: getComputedStyle(element).overflowX,
  }));
  expect(overflow.overflowX).toBe("auto");
  expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth);
  expect(overflow.right).toBeLessThanOrEqual(390);
  expect(await mobileMain.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(390);
});
// The browser supplies actual glyph geometry, including nested inline marks.
async function textPoint(element: Locator, offset: number) {
  return element.evaluate((root, offset) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && offset > (node.textContent?.length ?? 0)) {
      offset -= node.textContent?.length ?? 0;
      node = walker.nextNode();
    }
    if (!node) throw new Error("Missing text at offset");
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset);
    const box = range.getBoundingClientRect();
    return { x: box.x, y: box.y + box.height / 2 };
  }, offset);
}

async function caretOffset(element: Locator) {
  return element.evaluate((root) => {
    const selection = window.getSelection();
    if (!selection?.anchorNode || !root.contains(selection.anchorNode) || !selection.isCollapsed) return -1;
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return range.toString().length;
  });
}

const tableExamples = `## Compact

| Имя | Возраст |
| --- | --- |
| Иван | 28 |
| Анна | 31 |

## Uneven content

| Название | Описание | Статус |
| --- | --- | --- |
| API | Короткое описание | Готово |
| Редактор | Значительно более длинный текст, который должен корректно переноситься | В работе |

## Large

| Название | Описание | Ответственный | Проверка | Состояние | Комментарий |
| --- | --- | --- | --- | --- | --- |
${Array.from({ length: 10 }, (_, i) => `| Строка ${i + 1} | Описание ${i + 1} | Иван | Проверено | В работе | Комментарий |`).join("\n")}

## Multiline & formatted

| Header several words | Formatting |
| --- | --- |
| Several ordinary words | **bold words** *italic words* [link words](https://example.com) and \`inline code\` |
| Первая строка<br>Вторая строка | https://example.com/${"a".repeat(300)} |

After table`;

test("caret placement, text selection and in-cell Enter survive autosave and reload", async ({ page }) => {
  test.setTimeout(60_000);
  await putMarkdownNote(page, "2026-08-15", tableExamples);
  await openDay(page, "2026-08-15");
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  const table = page.locator(".ProseMirror table.children").last();
  await expect(table).toBeVisible();
  await table.scrollIntoViewIfNeeded();
  for (const cell of [table.locator("th").first(), table.locator("td").first(), table.locator("td").nth(1)]) {
    for (const offset of [0, 4, 9, (await cell.innerText()).length]) {
      await page.locator(".ProseMirror > p").last().click();
      await cell.scrollIntoViewIfNeeded();
      const point = await textPoint(cell, offset);
      await page.mouse.click(point.x, point.y);
      await expect.poll(() => caretOffset(cell)).toBe(offset);
      await expect(table.locator(".selectedCell")).toHaveCount(0);
    }
  }
  const cell = table.locator("td").first();
  const start = await textPoint(cell, 3);
  const end = await textPoint(cell, 12);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("eral ordi");
  await expect(table.locator(".selectedCell")).toHaveCount(0);

  const point = await textPoint(cell, 7);
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.insertText("Second line");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Third line");
  await expect(cell.locator("br[data-type='hardbreak']")).toHaveCount(2);
  await expect(cell).toContainText("Second lineThird line");
  await page.screenshot({ path: test.info().outputPath("table-multiline-editing.png") });
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("T");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowDown");
  await expect(table.locator(".selectedCell")).toHaveCount(0);
  await expect
    .poll(async () => (await readNote(page, "2026-08-15")).markdown)
    .toContain("Several<br>Second line<br>Third line ordinary words");
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  await expect(cell.locator("br[data-type='hardbreak']")).toHaveCount(2);
  await expect(cell).toHaveText("SeveralSecond lineThird line ordinary words");
  // Delete and Backspace join visual lines within the same cell; undo restores
  // the break rather than changing the table's rows or another cell.
  await cell.scrollIntoViewIfNeeded();
  const beforeBreak = await textPoint(cell, 7);
  await page.mouse.click(beforeBreak.x, beforeBreak.y);
  await expect(page.locator(".ProseMirror")).toBeFocused();
  await expect.poll(() => caretOffset(cell)).toBe(7);
  await page.keyboard.press("Delete");
  await expect(cell.locator("br[data-type='hardbreak']")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(cell.locator("br[data-type='hardbreak']")).toHaveCount(2);
  const afterBreak = await cell.locator("p").evaluate((paragraph) => {
    const node = paragraph.querySelector("br")!.nextSibling!;
    const range = document.createRange();
    range.setStart(node, 0);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.click(afterBreak.x, afterBreak.y);
  await page.keyboard.press("Backspace");
  await expect(cell.locator("br[data-type='hardbreak']")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(cell.locator("br[data-type='hardbreak']")).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+A");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("Several");
  await expect(cell).toHaveText("SeveralSecond lineThird line ordinary words");
  await openFeed(page, "week");
  await expect(page.locator(".feed-entry td", { hasText: "Second line" }).locator("br")).toHaveCount(2);
});

test("content-sized tables, long tokens, zebra and local scrolling across viewports", async ({ page }, testInfo) => {
  await putMarkdownNote(page, "2026-08-16", tableExamples);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await openDay(page, "2026-08-16");
    const tables = page.locator(".ProseMirror table.children");
    await expect(tables).toHaveCount(4);
    const compact = await tables.nth(0).boundingBox();
    expect(compact!.width).toBeLessThan(260);
    const widths = await tables
      .nth(1)
      .locator("tr")
      .first()
      .locator("th")
      .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
    expect(widths[1]).toBeGreaterThan(widths[0]!);
    expect(widths[1]).toBeLessThanOrEqual(410);
    const colors = await tables
      .nth(0)
      .locator("tr")
      .evaluateAll((rows) => rows.map((row) => getComputedStyle(row.firstElementChild!).backgroundColor));
    expect(new Set(colors).size).toBe(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    for (let index = 0; index < 4; index++) {
      await tables.nth(index).scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath(`table-${viewport.width}-${index}.png`) });
    }
    const wide = tables.nth(2).locator("..");
    if (viewport.width === 390) {
      const scroll = await wide.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
        return { left: element.scrollLeft, width: element.clientWidth, scroll: element.scrollWidth };
      });
      expect(scroll.scroll).toBeGreaterThan(scroll.width);
      expect(scroll.left).toBeGreaterThan(0);
    }
    await setTheme(page, "dark");
    await page.reload();
    await tables.first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`table-${viewport.width}-dark.png`) });
    await setTheme(page, "light");
  }
});
