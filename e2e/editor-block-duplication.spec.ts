import { test, openDay, readNote, openNote, putMarkdownNote } from "./fixtures";
import { expect, type Locator, type Page } from "@playwright/test";

function blockMenu(page: Page) {
  return page.getByRole("menu", { name: /^Действия блока ·/ });
}

function duplicateItem(menu: Locator) {
  return menu.getByRole("menuitem", { name: "Дублировать", exact: true });
}

async function openGrip(page: Page, block: Locator, keyboard = false) {
  await block.hover();
  const grip = page.getByRole("button", { name: "Действия блока", exact: true });
  if (keyboard) await grip.press("Enter");
  else await grip.click();
  return blockMenu(page);
}

test("ED-26 duplicates plain and formatted text, then edits, moves and deletes copies independently", async ({
  page,
}, info) => {
  const { editor, read, reopen } = await openNote(
    page,
    "Plain\n\n**Decide** [link](https://example.invalid) [[Note]]\n\nTail",
  );
  const paragraphs = editor.locator(":scope > p");
  const before = await read();
  await expect(duplicateItem(await openGrip(page, paragraphs.first(), true))).toBeEnabled();
  await page.screenshot({ path: info.outputPath("ed26-desktop-light-menu.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  expect(await read()).toEqual(before);
  await openGrip(page, paragraphs.first(), true);
  await page.keyboard.press("End");
  await expect(duplicateItem(blockMenu(page))).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(paragraphs).toHaveText(["Plain", "Plain", "Decide link [[Note]]", "Tail"]);
  await expect(paragraphs.nth(1)).toHaveClass(/kakdela-block-actions-scope/);
  await duplicateItem(await openGrip(page, paragraphs.nth(1))).click();
  await expect(paragraphs).toHaveText(["Plain", "Plain", "Plain", "Decide link [[Note]]", "Tail"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(paragraphs).toHaveCount(4);
  await openGrip(page, paragraphs.nth(1));
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+x");
  await expect(paragraphs).toHaveCount(3);

  await duplicateItem(await openGrip(page, paragraphs.nth(1))).click();
  await expect(paragraphs.nth(2).locator("strong")).toHaveText("Decide");
  await expect(paragraphs.nth(2).getByRole("link", { name: "link" })).toHaveAttribute(
    "href",
    "https://example.invalid",
  );
  await page.screenshot({ path: info.outputPath("ed26-desktop-light-copy.png"), animations: "disabled" });
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("Copy ");
  await expect(paragraphs.nth(2)).toContainText("Copy Decide");
  await expect(paragraphs.nth(1)).toHaveText("Decide link [[Note]]");
  const movedMarkdown = /\*\*Decide\*\*[\s\S]*Tail[\s\S]*Copy/;

  await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
  await expect(paragraphs.nth(3)).toContainText("Copy Decide");
  await expect.poll(async () => (await read()).markdown, { timeout: 20000 }).toMatch(movedMarkdown);
  await expect.poll(async () => (await read()).markdown).toMatch(movedMarkdown);
  // Select the original through its grip, then use the existing native Cut.
  await openGrip(page, paragraphs.nth(1));
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+x");
  await expect(paragraphs).toHaveCount(3);
  await expect.poll(async () => (await read()).markdown, { timeout: 20_000 }).toMatch(/^Plain\s+Tail\s+.*Copy/);
  await reopen();
  await expect(paragraphs.nth(2)).toContainText("Copy Decide");
});

test("ED-26 round-trips a callout, a nested list, a non-default ordered list and a whole table", async ({ page }) => {
  const { editor, read, reopen } = await openNote(
    page,
    [
      "> [!note]\n> An **important** callout",
      "* Nested root\n  * Child\n    * Grandchild",
      "7. Numbered root\n8. Next",
      "| Header | Name |\n| :--- | ---: |\n| **Body** | |",
      "Tail",
    ].join("\n\n"),
  );
  const targets = [
    editor.getByText("An important callout", { exact: true }),
    editor.getByText("Nested root", { exact: true }),
    editor.getByText("Numbered root", { exact: true }),
    editor.getByRole("table").first(),
  ];
  for (const [index, target] of targets.entries()) {
    const menu = await openGrip(page, target.first());
    if (index === 1 || index === 2) await menu.getByRole("menuitem", { name: "Выбрать весь список" }).click();
    await duplicateItem(menu).click();
  }
  const tables = editor.getByRole("table");
  await expect(tables).toHaveCount(2);
  await expect(tables.nth(1).getByRole("row")).toHaveCount(2);
  await expect(tables.nth(1).getByRole("cell").nth(1)).toHaveText("");
  await tables.nth(1).getByText("Body", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" copy");
  await expect(tables.first().getByRole("cell").first()).toHaveText("Body");
  await expect.poll(async () => (await read())?.markdown).toMatch(/\*\*Body\*\*[\s\S]*Body copy/);
  await reopen();
  await expect(editor.getByText("An important callout", { exact: true })).toHaveCount(2);
  await expect(editor.getByText("Grandchild", { exact: true })).toHaveCount(2);
  await expect(editor.locator(":scope > ol[start='7']")).toHaveCount(2);
  await expect(tables.nth(1).getByRole("cell").first()).toHaveText("Body copy");
});

test("ED-26 saves independent task IDs and restores the same IDs after acknowledged Undo and Redo", async ({
  page,
}) => {
  const { editor, read, reopen } = await openNote(
    page,
    "* [ ] Alpha\n  * [x] Child\n    * [-] Grandchild\n* [ ] Beta\n\nTail",
  );
  const originals = (await read())!.tasks;
  await duplicateItem(await openGrip(page, editor.getByText("Beta", { exact: true }))).click();
  await expect.poll(async () => (await read())?.tasks.length).toBe(5);
  const withItem = (await read())!.tasks;
  expect(withItem.slice(0, 4)).toEqual(originals);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await read())?.tasks).toEqual(originals);
  const listMenu = await openGrip(page, editor.getByText("Alpha", { exact: true }));
  await listMenu.getByRole("menuitem", { name: "Выбрать весь список" }).click();
  await duplicateItem(listMenu).click();
  await expect.poll(async () => (await read())?.tasks.length).toBe(8);
  const withList = (await read())!.tasks;
  expect(withList.slice(0, 4)).toEqual(originals);
  expect(new Set(withList.map(({ id }) => id)).size).toBe(8);
  await page.getByRole("button", { name: "Отменить", exact: true }).click();
  await expect.poll(async () => (await read())?.tasks).toEqual(originals);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await read())?.tasks).toEqual(withList);
  await reopen();
  const lists = editor.locator(":scope > ul");
  await expect(lists).toHaveCount(2);
  await lists.nth(1).getByRole("checkbox", { name: "Выполнить задачу" }).first().click();
  await expect.poll(async () => (await read())?.markdown).toMatch(/\[ \] Alpha[\s\S]*\[x\] Alpha/);
  expect((await read())!.tasks).toEqual(withList);
});

test("converted tasks keep their IDs when moved and have independent copies", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 844 });
  const { editor, read, reopen } = await openNote(page, "Before\n\nAlpha **bold**\n\nOutside");
  await editor.getByText("Alpha bold", { exact: true }).click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  // Compact pointer windows retain the desktop editor. Use its task
  // transform shortcut on the same selection as the touch toolbar.
  await page.keyboard.press("Control+Shift+Digit4");
  const incomplete = { name: "Выполнить задачу", exact: true };
  const tasksInEditor = editor.getByRole("checkbox", incomplete);
  await expect(tasksInEditor).toHaveCount(1);
  await expect.poll(async () => (await read()).tasks.length).toBe(1);
  const converted = await read();

  await page.setViewportSize({ width: 1440, height: 900 });
  const task = editor.getByText("Alpha bold", { exact: true });
  await task.click();
  await editor.evaluate((element) => {
    const first = element.querySelector("li p")!.firstChild!;
    const last = [...element.querySelectorAll(":scope > p")].find((paragraph) => paragraph.textContent === "Outside")!
      .firstChild!;
    element.ownerDocument.getSelection()!.setBaseAndExtent(first, 0, last, last.textContent!.length);
  });
  await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toContain("Outside");
  await page.keyboard.press("ControlOrMeta+Shift+ArrowUp");
  const [before, tasks, outside] = converted.markdown.trimEnd().split("\n\n");
  expect([before, outside]).toEqual(["Before", "Outside"]);
  const moved = `${tasks}\n\n${outside}\n\n${before}${converted.markdown.endsWith("\n") ? "\n" : ""}`;
  const content = async () => {
    const { markdown, tasks } = await read();
    return { markdown, tasks };
  };
  await expect.poll(content).toEqual({ tasks: converted.tasks, markdown: moved });

  await task.click();
  await duplicateItem(await openGrip(page, task)).click();
  await expect.poll(async () => (await read()).tasks.length).toBe(2);
  const duplicated = await read();
  expect(duplicated.tasks.slice(0, 1)).toEqual(converted.tasks);
  expect(new Set(duplicated.tasks.map((task) => task.id)).size).toBe(2);
  const completed = duplicated.markdown.lastIndexOf("[ ] Alpha");
  expect(completed).toBeGreaterThan(duplicated.markdown.indexOf("[ ] Alpha"));
  const checked = `${duplicated.markdown.slice(0, completed)}[x]${duplicated.markdown.slice(completed + 3)}`;
  await tasksInEditor.nth(1).click();
  await expect.poll(content).toEqual({ tasks: duplicated.tasks, markdown: checked });
  await reopen();
  await expect(tasksInEditor).toHaveCount(1);
  expect(await content()).toEqual({ tasks: duplicated.tasks, markdown: checked });
});

test("ED-26 duplicates in the Journal through the same grip and saves the day", async ({ page }) => {
  const date = "2050-04-04";
  await putMarkdownNote(page, date, "Journal **plan**\n\nTail");
  await openDay(page, date);
  const paragraphs = page.locator(".ProseMirror > p");
  await expect(paragraphs).toHaveText(["Journal plan", "Tail"]);
  await duplicateItem(await openGrip(page, paragraphs.first())).click();
  await expect(paragraphs.nth(1).locator("strong")).toHaveText("plan");
  await expect
    .poll(async () => {
      const response = await readNote(page, date);
      return response.markdown;
    })
    .toMatch(/^Journal \*\*plan\*\*\s+Journal \*\*plan\*\*/);
  await page.reload();
  await expect(paragraphs).toHaveText(["Journal plan", "Journal plan", "Tail"]);
});
