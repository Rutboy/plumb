import { test, today, putMarkdownNote } from "./fixtures";
import { expect, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 } });

async function waitForEditorScroll(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

test("desktop caret placement and drag selection do not recenter a long document", async ({ page }) => {
  const cookieNoticeButton = page.getByRole("button", { name: "Понятно" });
  if (await cookieNoticeButton.isVisible()) await cookieNoticeButton.click();

  const date = today;
  expect(date).toBeTruthy();
  const markdown = Array.from(
    { length: 80 },
    (_, index) => `Абзац ${index + 1}: проверка каретки и выделения в длинном документе.`,
  ).join("\n\n");
  await putMarkdownNote(page, date!, markdown);
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");

  const editor = page.locator(".ProseMirror");
  const paragraphs = editor.locator(":scope > p");
  const targetIndex = 52;
  const target = paragraphs.nth(targetIndex);
  await expect(paragraphs).toHaveCount(80);
  await target.evaluate((element) => {
    const desiredBottom = window.innerHeight - 112;
    element.closest("[data-editor-scroll-container]")!.scrollBy({
      top: element.getBoundingClientRect().bottom - desiredBottom,
      behavior: "auto",
    });
  });
  await waitForEditorScroll(page);

  const targetBounds = await target.boundingBox();
  expect(targetBounds).not.toBeNull();
  expect(targetBounds!.y).toBeGreaterThan(900 * 0.7);
  expect(targetBounds!.y + targetBounds!.height).toBeLessThan(900 - 80);

  const scrollBeforeClick = await page.locator(".journal-content").evaluate((element) => element.scrollTop);
  await page.mouse.click(targetBounds!.x + 120, targetBounds!.y + targetBounds!.height / 2);
  await waitForEditorScroll(page);
  const scrollAfterClick = await page.locator(".journal-content").evaluate((element) => element.scrollTop);
  expect(Math.abs(scrollAfterClick - scrollBeforeClick)).toBeLessThanOrEqual(24);
  expect(
    await target.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      return Boolean(selection?.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode));
    }),
  ).toBe(true);

  const dragEnd = paragraphs.nth(targetIndex - 4);
  const dragStartBounds = await target.boundingBox();
  const dragEndBounds = await dragEnd.boundingBox();
  expect(dragStartBounds).not.toBeNull();
  expect(dragEndBounds).not.toBeNull();
  const scrollBeforeDrag = await page.locator(".journal-content").evaluate((element) => element.scrollTop);
  await page.mouse.move(dragStartBounds!.x + 120, dragStartBounds!.y + dragStartBounds!.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragEndBounds!.x + 36, dragEndBounds!.y + dragEndBounds!.height / 2, { steps: 12 });
  await page.mouse.up();
  await waitForEditorScroll(page);

  expect(
    await editor.evaluate((element) => {
      const selection = element.ownerDocument.getSelection();
      return Boolean(
        selection &&
          !selection.isCollapsed &&
          selection.anchorNode &&
          selection.focusNode &&
          element.contains(selection.anchorNode) &&
          element.contains(selection.focusNode),
      );
    }),
  ).toBe(true);
  const scrollAfterDrag = await page.locator(".journal-content").evaluate((element) => element.scrollTop);
  expect(Math.abs(scrollAfterDrag - scrollBeforeDrag)).toBeLessThanOrEqual(24);
});
