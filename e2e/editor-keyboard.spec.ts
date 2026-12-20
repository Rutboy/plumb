import { expect, type Locator } from "@playwright/test";
import { corpus, footnoteDefinition, table } from "../tests/fixtures/editor-audit/corpus";
import { importAudio, importImage, checkExport, openNote, putMarkdownNote, readNote, test, today } from "./fixtures";
for (const key of ["Enter", "Space"]) {
  test(`ED-07: table control activated by ${key} changes the saved grid`, async ({ page }) => {
    const initial = `Before\n\n${table("Table", 1, 2)}\n\nAfter`;
    await putMarkdownNote(page, today, initial);
    await page.reload();
    const editor = page.locator(".ProseMirror");
    await expect(editor).toContainText("After");
    const cells = editor.locator("table.children").locator("th,td");
    await expect(cells).toHaveCount(4);
    await cells.nth(3).hover();
    const handle = page.locator(".cell-handle[data-role='col-drag-handle']");
    await handle.click();
    const remove = handle.getByRole("button", { name: "Удалить столбец" });
    await remove.focus();
    await expect(remove).toBeFocused();
    await page.keyboard.press(key);
    await expect.soft(cells).toHaveCount(2, { timeout: 2_000 });
    await expect.soft
      .poll(async () => (await readNote(page, today)).markdown, { timeout: 5_000 })
      .not.toContain("Table 2");
    await page.reload();
    await expect(editor).toContainText("Before");
    await expect(editor).toContainText("After");
    await expect.soft(cells).toHaveCount(2, { timeout: 2_000 });
  });
}

test("ED-13: copying a single reference into another note keeps the footnote meaning", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const target = await openNote(page, "Destination");
  const source = await openNote(page, corpus.footnotes);
  const editor = source.editor;
  await expect(editor).toContainText("Reference");
  await editor.locator("p").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  expect(await page.evaluate(() => getSelection()?.toString())).toContain("Reference");
  await page.keyboard.press("ControlOrMeta+c");
  await target.reopen();
  await expect(editor).toContainText("Destination");
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(editor).toContainText("Reference");
  await expect.poll(async () => (await target.read()).markdown).toContain("Reference");
  const body = (await target.read()).markdown;
  expect(body).toContain("Destination");
  expect.soft(body).toMatch(/\[\^[^\]]+\]: Synthetic explanation/);
  await target.reopen();
  await expect(editor).toContainText("Reference");
  expect((await target.read()).markdown).toBe(body);
  expect((await source.read()).markdown).toContain(footnoteDefinition);
});

test("ED-35: seven hashes typed as Markdown remain literal after saving and exporting", async ({ page }) => {
  const { editor, read, reopen } = await openNote(page, "Anchor");
  await expect(editor).toContainText("Anchor");
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("####### literal");
  await expect.poll(async () => (await read()).markdown).toContain("literal");
  const body = (await read()).markdown;
  expect(body).toContain("Anchor");
  await reopen();
  await expect(editor).toContainText("literal");
  await expect.soft(editor.locator("p").last()).toHaveText("####### literal", { timeout: 2_000 });
  await checkExport(page, await read());
  expect.soft(body).not.toMatch(/^#{1,6} literal$/m);
});

test("control: a single block moves with marks and remains moved after reopening", async ({ page }) => {
  const { editor, read, reopen } = await openNote(page, "First\n\n**Second**\n\nThird");
  await expect(editor).toContainText("Second");
  await editor.locator("p").nth(1).click();
  await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
  await expect(editor.locator("p")).toHaveText(["First", "Third", "Second"]);
  await expect.poll(async () => (await read()).markdown).toMatch(/First\s+Third\s+\*\*Second\*\*/);
  await reopen();
  await expect(editor.locator("p")).toHaveText(["First", "Third", "Second"]);
  await expect(editor.locator("strong")).toHaveText("Second");
});

test("control: formatted HTML clipboard retains list nesting and marks", async ({ page }) => {
  const { editor, read, reopen } = await openNote(page, "Anchor");
  await expect(editor).toContainText("Anchor");
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await paste(editor, { html: "<ul><li><strong>Bold item</strong><ul><li>Nested item</li></ul></li></ul>" });
  await expect(editor.locator("li strong")).toHaveText("Bold item");
  await expect(editor.locator("li ul li")).toHaveText("Nested item");
  await expect.poll(async () => (await read()).markdown).toMatch(/^[*+-] \*\*Bold item\*\*\n +[*+-] Nested item$/m);
  await reopen();
  await expect(editor.locator("li strong")).toHaveText("Bold item");
  await expect(editor.locator("li ul li")).toHaveText("Nested item");
});

async function paste(editor: Locator, data: { html?: string; text?: string; bytes?: number[] }) {
  await editor.evaluate((element, { html, text, bytes }) => {
    const clipboardData = new DataTransfer();
    if (html) clipboardData.setData("text/html", html);
    if (text) clipboardData.setData("text/plain", text);
    if (bytes) clipboardData.items.add(new File([new Uint8Array(bytes)], "audit.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, data);
}

test("ED-34: Shift+Arrow expands across adjacent image, divider and audio blocks", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const img = await importImage(page);
  const imageMarkdown = "![Audit illustration](/api/images/" + img.id + ")";
  const src = await importAudio(page);
  const editor = page.locator(".ProseMirror");
  const audio = `[Meeting](${src})`;
  const source = ["LEFT", imageMarkdown, "---", audio, "RIGHT"].join("\n\n");
  await putMarkdownNote(page, today, source);
  const original = (await readNote(page, today)).markdown;
  await page.reload();
  await expect(editor).toContainText("RIGHT");
  await expect(editor.locator("hr")).toHaveCount(1);
  for (const [text, edge, direction] of [
    [/^LEFT$/, "End", "ArrowRight"],
    [/^RIGHT$/, "Home", "ArrowLeft"],
  ] as const) {
    await page.evaluate(() => navigator.clipboard.writeText("Previous copy"));
    await editor.locator(":scope > p").filter({ hasText: text }).click();
    await page.keyboard.press(edge);
    for (let count = 0; count < 8; count++) await page.keyboard.press(`Shift+${direction}`);
    expect.soft(await page.evaluate(() => getSelection()?.isCollapsed)).toBe(false);
    await page.keyboard.press("ControlOrMeta+c");
    const clipboard = await page.evaluate(async () => {
      // Chromium's default async clipboard reader strips relative image URLs.
      // Check the original HTML that the native paste event receives.
      const read = navigator.clipboard.read.bind(navigator.clipboard) as (options: {
        unsanitized: string[];
      }) => Promise<ClipboardItems>;
      const items = await read({ unsanitized: ["text/html"] });
      const html = items.find((item) => item.types.includes("text/html"));
      return html ? (await html.getType("text/html")).text() : "";
    });
    expect.soft(clipboard).toContain("/api/images/" + img.id);
    expect.soft(clipboard).toMatch(/<hr\b/);
    expect.soft(clipboard).toContain(src);
  }
  await page.reload();
  await expect(editor).toContainText("RIGHT");
  expect((await readNote(page, today)).markdown).toBe(original);
});
