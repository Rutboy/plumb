import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, type Locator } from "@playwright/test";
import { collectNoteFileReferences } from "../src/lib/note-files/markdown";
import { test, openNote, snapshot, mutate, readNote, ipc, openDay, setTheme } from "./fixtures";
import { addDesktopBlock } from "./editor-formatting-helpers";
import type { Attachment } from "../src/model";
const original = Buffer.from("%PDF-1.7\nSynthetic test file");
const filename = "Требования [R3].pdf";
test("a missing attachment remains recoverable and retry leaves the document intact", async ({ page }) => {
  const markdown = "Before\n\n[Missing.pdf](/api/note-files/" + randomUUID() + ' "kakdela-file-v1")\n\nAfter';
  const { editor, read, reopen } = await openNote(page, markdown);
  const before = await read();
  const card = editor.locator(".editor-note-file-host");
  await expect(card).toContainText("Файл недоступен");
  await card.getByRole("button", { name: "Повторить" }).click();
  await expect(card).toContainText("Файл недоступен");
  await expect(editor).toContainText("After");
  await reopen();
  await expect(card).toContainText("Файл недоступен");
  expect(await read()).toEqual(before);
});
test("ED-25 cancels and retries an import without losing edits to the note", async ({ page }) => {
  const { editor, read, reopen } = await openNote(page, "До загрузки");
  await addDesktopBlock(page, editor.locator(":scope > p").last(), "Файл");
  const block = editor.locator(".editor-note-file-host");
  const picker = block.locator("input[type=file]");
  const attachment = { name: filename, mimeType: "application/pdf", buffer: original };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  await page.route("http://ipc.localhost/paste_attachment", async (route) => {
    ++attempts;
    if (attempts === 1) await gate;
    if (attempts > 2) return route.continue();
    return route.fulfill({
      headers: {
        "Tauri-Response": "error",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Tauri-Response",
      },
      json: "file",
    });
  });
  try {
    await picker.setInputFiles(attachment);
    await expect.poll(() => attempts).toBe(1);
    const text = editor.locator(":scope > p").first();
    await text.click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" и во время загрузки");
    await expect(text).toHaveText("До загрузки и во время загрузки");
    await block.getByRole("button", { name: "Отменить", exact: true }).click();
    release();
    await expect(block.getByRole("button", { name: "Выбрать файл", exact: true })).toBeVisible();
    const stable = /^До загрузки и во время загрузки\s*$/;
    await expect.poll(async () => (await read()).markdown).toMatch(stable);
    await picker.setInputFiles(attachment);
    await expect.poll(() => attempts).toBe(2);
    await expect(block.getByRole("alert")).toHaveText("Не удалось прочитать или записать файл");
    expect((await read()).markdown).toMatch(stable);
    await block.getByRole("button", { name: "Повторить", exact: true }).click();
    await expect(block.getByRole("button", { name: "Скачать", exact: true })).toBeVisible();
    expect(attempts).toBe(3);
    await expect.poll(async () => collectNoteFileReferences((await read()).markdown)).toHaveLength(1);
    await reopen();
    await expect(editor).toContainText("До загрузки и во время загрузки");
    await expect(block.getByRole("button", { name: "Скачать", exact: true })).toBeVisible();
  } finally {
    release();
  }
});
test.describe.configure({ timeout: 120_000 });

async function insertFile(
  page: Page,
  scope: Page | Locator = page,
  method: "slash" | "plus" = "slash",
  name = filename,
) {
  const editor = scope.locator(".ProseMirror");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  const line = editor.locator(":scope > p").last();
  if (method === "plus") {
    await addDesktopBlock(page, line, "Файл");
  } else {
    await line.click();
    if ((await line.innerText()).trim()) {
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
    }
    await page.keyboard.type("/");
    await page.locator(".milkdown-slash-menu[data-show='true']").getByText("Файл", { exact: true }).click();
  }
  const block = editor.locator(".editor-note-file-host").last();
  await block.locator("input[type=file]").setInputFiles({ name, mimeType: "application/pdf", buffer: original });
  await expect(block.getByRole("button", { name: "Скачать", exact: true })).toBeVisible({ timeout: 45_000 });
  return block;
}

test("ED-25 attaches a file in a board card side peek and reopens it", async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("aside.sidebar").getByRole("button", { name: "Новая доска", exact: true }).click();
  const create = page.getByRole("dialog");
  await create.getByRole("textbox").fill("Материалы");
  await create.getByRole("button", { name: "Создать" }).click();
  await expect(page.locator(".kanban-column")).toHaveCount(3);
  const state = await snapshot(page);
  const folderId = state.folders.find((f) => f.name === "Материалы")!.id;
  const columnId = state.columns![0].id;
  const createCard = async (title: string) => {
    const id = randomUUID();
    await mutate(page, { kind: "kanban", folderId, action: { kind: "createCard", id, columnId, title } });
    return id;
  };
  const target = await createCard("Требования");
  const neighbor = await createCard("Соседняя карточка");
  const read = async (id: string) => (await readNote(page, id)).markdown;
  const neighborBefore = await read(neighbor);
  await page.reload();
  await page.locator("aside").getByRole("link", { name: "Материалы", exact: true }).click();
  const open = page.locator('[data-kanban-card-id="' + target + '"] .kanban-card-open');
  await open.click();
  const peek = page.getByRole("complementary", { name: "Редактор заметки" });
  await expect(peek).toBeVisible();
  const longName = "ОченьДлинноеИмяБезПробелов".repeat(4) + ".pdf";
  const attachment = await insertFile(page, peek, "slash", longName);
  const card = attachment.locator(".editor-note-file");
  const name = card.locator(".editor-note-file-name");
  await expect(name).toHaveAttribute("title", longName);
  await expect(name).toHaveCSS("font-size", "14px");
  await expect(name.locator("span").last()).toHaveText(".pdf");
  const geometry = await card.evaluate((element) => {
    const button = element.querySelector("button")!;
    const bounds = element.getBoundingClientRect();
    return {
      overflow: element.scrollWidth - element.clientWidth,
      inset: bounds.right - button.getBoundingClientRect().right,
      border: getComputedStyle(button).borderTopWidth,
    };
  });
  expect(geometry.overflow).toBe(0);
  expect(geometry.inset).toBeGreaterThanOrEqual(16);
  expect(geometry.border).toBe("1px");
  await expect.poll(async () => collectNoteFileReferences(await read(target))).toHaveLength(1);
  const [file] = collectNoteFileReferences(await read(target));
  expect(file?.id).toBeDefined();
  await attachment.locator(".editor-note-file-description").click();
  await peek.getByRole("button", { name: "Действия блока", exact: true }).click();
  await page.getByRole("menuitem", { name: "Дублировать", exact: true }).click();
  await expect
    .poll(async () => collectNoteFileReferences(await read(target)).map((reference) => reference.id))
    .toEqual([file.id, file.id]);
  await peek.getByRole("button", { name: "Закрыть", exact: true }).click();
  await page.locator('[data-kanban-card-id="' + neighbor + '"] .kanban-card-open').click();
  await expect(peek.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
  await expect(peek.locator(".editor-note-file-host")).toHaveCount(0);
  expect(await read(neighbor)).toBe(neighborBefore);
  await peek.getByRole("button", { name: "Закрыть", exact: true }).click();
  await open.click();
  await expect(peek.getByRole("button", { name: "Скачать", exact: true })).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("ed25-side-peek.png"), animations: "disabled" });
});

test("ED-25 attaches a file to a meeting note", async ({ page }, info) => {
  await openDay(page, "2050-04-01");
  const panel = page.getByTestId("calendar-events-panel");
  await panel.getByRole("button", { name: "Создать встречу", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Новая встреча", exact: true });
  await form.getByLabel("Название", { exact: true }).fill("Обсуждение требований");
  await form.getByRole("button", { name: "Создать встречу", exact: true }).click();
  await expect(form).toBeHidden();
  await panel.getByRole("button", { name: "Действия встречи «Обсуждение требований»" }).click();
  await page.getByRole("menuitem", { name: "Добавить заметку", exact: true }).click();
  await insertFile(page, page, "plus");
  const noteId = (await snapshot(page)).events.find((e) => e.title === "Обсуждение требований")!.noteId!;
  await expect.poll(async () => collectNoteFileReferences((await readNote(page, noteId)).markdown)).toHaveLength(1);
  const saved = await readNote(page, noteId);
  expect(collectNoteFileReferences(saved.markdown)).toHaveLength(1);
  await setTheme(page, "dark");
  await page.reload();
  await page.locator("aside").getByRole("link", { name: saved.title, exact: true }).click();
  await expect(page.getByRole("button", { name: "Скачать", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("ed25-meeting-dark.png"), animations: "disabled" });
});

test("ED-25 copies and moves a newly attached PDF, then saves Undo and Redo with the same original", async ({
  page,
}, info) => {
  const { editor, read: current, reopen } = await openNote(page, "## Обсуждение\n\nИтоги встречи");
  const read = async () => (await current()).markdown;
  const cards = editor.locator(".editor-note-file-host");
  const media = await ipc<string>(page, "media_root", {});
  const files = await readdir(media);
  await insertFile(page);
  await expect.poll(async () => collectNoteFileReferences(await read())).toHaveLength(1);
  const [file] = collectNoteFileReferences(await read());
  expect(file?.id).toBeDefined();

  const grip = page.getByRole("button", { name: "Действия блока", exact: true });
  const actions = page.getByRole("menu", { name: "Действия блока · Файл" });
  const act = async (card: Locator, name: string) => {
    await card.hover();
    await grip.click();
    await actions.getByRole("menuitem", { name, exact: true }).click();
  };
  await act(cards.first(), "Переместить выше");
  await act(cards.first(), "Дублировать");
  await expect(cards.getByRole("button", { name: "Скачать", exact: true })).toHaveCount(2);
  await act(cards.last(), "Переместить ниже");
  await expect
    .poll(async () => {
      const markdown = await read();
      const tail = markdown.indexOf("Итоги встречи");
      return {
        ids: collectNoteFileReferences(markdown).map((reference) => reference.id),
        separated: markdown.indexOf(file.href) < tail && tail < markdown.lastIndexOf(file.href),
      };
    })
    .toEqual({ ids: [file.id, file.id], separated: true });
  const moved = await read();

  await act(cards.first(), "Удалить блок");
  await expect(cards).toHaveCount(1);
  await expect
    .poll(async () => collectNoteFileReferences(await read()).map((reference) => reference.id))
    .toEqual([file.id]);
  const attachment = await ipc<Attachment>(page, "attachment_src", { id: file.id });
  expect(await readFile(join(media, attachment.filename))).toEqual(original);
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(read).toBe(moved);
  await expect(cards.getByRole("button", { name: "Скачать", exact: true })).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect
    .poll(async () => collectNoteFileReferences(await read()).map((reference) => reference.id))
    .toEqual([file.id]);
  await expect(cards.getByRole("button", { name: "Скачать", exact: true })).toHaveCount(1);
  expect((await readdir(media)).filter((f) => !files.includes(f))).toEqual([attachment.filename]);
  await reopen();
  await expect(cards.getByRole("button", { name: "Скачать", exact: true })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("ed25-combined-ready.png"), animations: "disabled" });
});
