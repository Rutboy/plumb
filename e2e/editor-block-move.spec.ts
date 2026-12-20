import { expect } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, openNote, importImage } from "./fixtures";
import { expectHandleOnFirstLine } from "./editor-formatting-helpers";

const library = process.env.PLUMB_TEST_LIBRARY!;
const NOTE_AUTOSAVE_DEBOUNCE_MS = 600;

test("moves a desktop paragraph, retains native formatting, and saves after Undo/Redo", async ({ page }) => {
  const { editor, reopen, read } = await openNote(page, "First\n\nSecond **bold**\n\nLast");
  const paragraphs = editor.locator(":scope > p");
  const revision = (await read()).revision;
  await paragraphs.first().hover();
  await page.getByRole("button", { name: "Действия блока", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Действия блока · Абзац" });
  await expect(menu.getByRole("menuitem", { name: "Переместить выше" })).toBeDisabled();
  await page.keyboard.press("Escape");
  expect((await read()).revision).toBe(revision);
  await paragraphs.nth(1).click();
  await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");
  await expect(paragraphs).toHaveText(["Second bold", "First", "Last"]);
  await expect(paragraphs.first().locator("strong")).toHaveText("bold");
  await expect.poll(async () => (await read()).markdown).toMatch(/^Second \*\*bold\*\*/);
  expect((await read()).revision).toBe(revision + 1);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect(paragraphs).toHaveText(["First", "Second bold", "Last"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(paragraphs).toHaveText(["Second bold", "First", "Last"]);
  await expect.poll(async () => (await read()).markdown).toMatch(/^Second \*\*bold\*\*/);
  await reopen();
  await expect(paragraphs).toHaveText(["Second bold", "First", "Last"]);
});

test("native grip drag clears both indicators and saves only committed moves", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { editor, reopen, read } = await openNote(page, "First\n\nSecond\n\nThird\n\nFourth");
  const cookie = page.getByRole("button", { name: "Понятно", exact: true });
  if (await cookie.isVisible()) await cookie.click();
  const paragraphs = editor.locator(":scope > p");
  const line = page.locator(".kakdela-block-drag-line");
  const preview = page.locator(".kakdela-block-drag-preview");
  const fallback = page.locator(".milkdown-drop-indicator");
  const revision = (await read()).revision;
  const start = async (source: string, destination: string, side: "before" | "after" = "after") => {
    const block = (text: string) => paragraphs.filter({ hasText: new RegExp(`^${text}$`) });
    // Drop scrolls the moved selection into view. Bring the next source out
    // from under the sticky header before targeting its floating grip.
    const scrollport = page.locator("[data-editor-scroll-container]").filter({ has: editor });
    await scrollport.evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
    await expect.poll(() => scrollport.evaluate((element) => element.scrollTop)).toBe(0);
    const sourceBlock = block(source);
    await sourceBlock.hover();
    const grip = page.getByRole("button", { name: "Действия блока", exact: true });
    await expect(grip).toHaveAttribute("draggable", "true");
    // The same floating grip can still be visible on the previous block.
    await expectHandleOnFirstLine(sourceBlock, page.locator(".editor-block-handle"));
    await grip.hover();
    const from = (await grip.boundingBox())!;
    // Reposition at the measured grip after scrolling can move it.
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width + 12, from.y + from.height / 2);
    const to = (await block(destination).boundingBox())!;
    const x = to.x + 30;
    const edge = (box: typeof to) => box.y + box.height * (side === "before" ? 0.25 : 0.75);
    const y = edge(to);
    await page.mouse.move(x, y, { steps: 12 });
    // Chromium needs an extra movement over the destination during native drag.
    const current = (await block(destination).boundingBox())!;
    await page.mouse.move(current.x + 32, edge(current));
    await expect(line).toBeVisible();
    await expect(preview).toContainText(source);
    await expect(fallback).toBeHidden();
  };
  const cleared = async () => {
    await expect(line).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(fallback).toBeHidden();
  };

  await start("First", "Third");
  await expect(paragraphs).toHaveText(["First", "Second", "Third", "Fourth"]);
  // Hold a valid preview through a full autosave window before cancelling.
  await page.waitForTimeout(NOTE_AUTOSAVE_DEBOUNCE_MS + 250);
  expect((await read()).revision).toBe(revision + 0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await cleared();
  await expect(paragraphs).toHaveText(["First", "Second", "Third", "Fourth"]);
  expect((await read()).revision).toBe(revision + 0);

  await start("First", "Third");
  await page.mouse.up();
  await cleared();
  await expect(paragraphs).toHaveText(["Second", "Third", "First", "Fourth"]);
  await expect.poll(async () => (await read()).markdown).toMatch(/^Second\s+Third\s+First\s+Fourth/);
  expect((await read()).revision).toBe(revision + 1);

  await start("Fourth", "First", "before");
  expect((await read()).revision).toBe(revision + 1);
  await page.mouse.up();
  await cleared();
  await expect(paragraphs).toHaveText(["Second", "Third", "Fourth", "First"]);
  await expect.poll(async () => (await read()).markdown).toMatch(/^Second\s+Third\s+Fourth\s+First/);
  expect((await read()).revision).toBe(revision + 2);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(paragraphs).toHaveText(["Second", "Third", "First", "Fourth"]);
  await expect.poll(async () => (await read()).markdown).toMatch(/^Second\s+Third\s+First\s+Fourth/);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(paragraphs).toHaveText(["Second", "Third", "Fourth", "First"]);
  await expect.poll(async () => (await read()).markdown).toMatch(/^Second\s+Third\s+Fourth\s+First/);
  await reopen();
  await expect(paragraphs).toHaveText(["Second", "Third", "Fourth", "First"]);
  await cleared();
  await paragraphs.last().click();
  await page.keyboard.press("End");
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "—pasted");
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(paragraphs.last()).toHaveText("First—pasted");
  await cleared();
  // The next fixture reloads the WebView. Confirm the paste reached SQLite
  // before that reload can legitimately offer recovery of the pending edit.
  await expect.poll(async () => (await read()).markdown).toContain("First—pasted");
});

test("moves a heading, text, task list, table and image as one range with no uploads", async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  let src = "",
    asset = "";
  const { editor, read } = await openNote(page, async () => {
    const file = await importImage(page);
    src = "/api/images/" + file.id;
    asset = join(library, "media", file.filename);
    return [
      "Before",
      "## Section",
      "Context **bold**",
      "- [ ] Task A\n  - [x] Nested task",
      "| Label | Value |\n| :--- | ---: |\n| Cell | |",
      `![Figure](${src} "Caption")`,
      "Tail inside range",
      "After",
      "End of note",
    ].join("\n\n");
  });
  const originalAsset = readFileSync(asset);
  expect(originalAsset.byteLength).toBeGreaterThan(0);
  const cookie = page.getByRole("button", { name: "Понятно", exact: true });
  if (await cookie.isVisible()) await cookie.click();
  const before = await read();
  expect(before.tasks).toHaveLength(2);
  const mediaBefore = readdirSync(join(library, "media"));
  await editor.getByRole("heading", { name: "Section" }).click();
  await editor.evaluate((element) => {
    const header = element.querySelector("h2")!.firstChild!;
    const tail = Array.from(element.querySelectorAll("p")).find((p) => p.textContent === "Tail inside range")!
      .firstChild!;
    element.ownerDocument.getSelection()!.setBaseAndExtent(tail, 4, header, 2);
  });
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain("Context bold");
  // The gutter yields to an overlapping formatting toolbar. Use another
  // sibling in the same range to exercise its shared grip without overlap.
  await editor.getByText("Task A", { exact: true }).hover();
  const grip = page.getByRole("button", { name: "Действия блока", exact: true });
  await expect(grip).toBeVisible();
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await grip.dispatchEvent("mousedown", { button: 0, bubbles: true });
  await grip.dispatchEvent("dragstart", { dataTransfer: transfer, bubbles: true });
  const following = editor.getByText("After", { exact: true });
  await following.scrollIntoViewIfNeeded();
  const dropAtFollowing = async () => {
    const area = (await following.boundingBox())!;
    return {
      clientX: area.x + area.width / 2,
      clientY: area.y + area.height - 4,
      bubbles: true,
      dataTransfer: transfer,
    };
  };
  await editor.dispatchEvent("dragover", await dropAtFollowing());
  await expect(page.locator(".kakdela-block-drag-preview")).toContainText("6 блоков");
  await expect(page.locator(".kakdela-block-drag-line")).toBeInViewport();
  await expect(page.locator(".ProseMirror").locator("..").locator(".milkdown-toolbar")).toBeHidden();
  expect((await read()).markdown).toBe(before.markdown);
  await page.screenshot({ path: info.outputPath("ed10-desktop-group-drag.png"), animations: "disabled" });
  const drop = await dropAtFollowing();
  await editor.dispatchEvent("dragover", drop);
  await editor.dispatchEvent("drop", drop);
  await transfer.dispose();
  await expect(page.locator(".kakdela-block-drag-line")).toHaveCount(0);
  await expect(page.locator(".milkdown-drop-indicator")).toBeHidden();
  await expect(editor.locator(":scope > p").nth(1)).toHaveText("After");
  await expect(editor.locator(":scope > .kakdela-block-actions-scope")).toHaveCount(6);
  await expect
    .poll(async () => (await read()).markdown)
    .toMatch(/^Before\s+After\s+## Section[\s\S]*Tail inside range/);
  const moved = await read();
  expect(moved.tasks).toEqual(before.tasks);
  expect(moved.markdown).toContain(src);
  expect(readFileSync(asset)).toEqual(originalAsset);
  expect(readdirSync(join(library, "media"))).toEqual(mediaBefore);
  await page.screenshot({ path: info.outputPath("ed10-desktop-group-moved.png"), animations: "disabled" });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator(":scope > p").nth(-2)).toHaveText("After");
  await expect.poll(async () => (await read()).markdown).toMatch(/^Before\s+## Section/);
  expect((await read()).tasks).toEqual(before.tasks);
});

test("reorders existing tasks and recovers a moved draft after SQLite refuses a write", async ({ page }) => {
  const { editor, reopen, read } = await openNote(page, "* [ ] Alpha\n* [x] Beta\n* [ ] Gamma\n\nAfter");
  const before = await read();
  expect(before.tasks).toHaveLength(3);
  const lock = new DatabaseSync(join(library, "plumb.sqlite3"));
  const retry = page.getByRole("button", { name: "Повторить сохранение" });
  try {
    lock.exec("BEGIN IMMEDIATE");
    const alpha = editor.locator("li p").filter({ hasText: /^Alpha$/ });
    await alpha.click();
    await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
    await expect(editor.locator("li p")).toHaveText(["Beta", "Alpha", "Gamma"]);
    await expect(retry).toBeVisible({ timeout: 15000 });
    expect(await read()).toEqual(before);
    await expect(editor.locator("li p")).toHaveText(["Beta", "Alpha", "Gamma"]);
  } finally {
    lock.close();
  }
  await retry.click();
  await expect
    .poll(async () => (await read()).markdown, { timeout: 20_000 })
    .toMatch(/^\* \[x\] Beta\s+\* \[ \] Alpha/);
  const after = await read();
  expect(after.tasks.map(({ id }) => id)).toEqual([before.tasks[1].id, before.tasks[0].id, before.tasks[2].id]);
  expect(after.tasks.map(({ ordinal }) => ordinal)).toEqual([0, 1, 2]);
  await reopen();
  await expect(editor.locator("li p")).toHaveText(["Beta", "Alpha", "Gamma"]);
});
