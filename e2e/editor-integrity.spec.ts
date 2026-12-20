import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import {
  boardFixture,
  corpus,
  regularFixture,
  referenceSource,
  unusedDefinition,
} from "../tests/fixtures/editor-audit/corpus";
import { test, openNote, putMarkdownNote, openDay, readNote, today, checkExport, mutate, snapshot } from "./fixtures";

for (const kind of ["journal", "regular"] as const) {
  test(`control: ${kind} round-trip keeps mixed blocks, marks, nesting and task identity`, async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const note = kind === "regular" ? await openNote(page, regularFixture.markdown) : undefined;
    if (!note) {
      await putMarkdownNote(page, today, corpus.mixed);
      await openDay(page, today);
    }
    const read = note?.read ?? (() => readNote(page, today));
    const original = await read();
    expect(original.markdown.trim()).toBe(corpus.mixed);
    expect(original.tasks).toHaveLength(1);
    expect(original.tasks[0].id).toBeTruthy();
    await expect(editor).toContainText("Audit mixed");
    const blocks = editor.locator(":scope > *");
    const renderedBlocks = () =>
      blocks.evaluateAll((items) => {
        // The editor can add a trailing empty paragraph as a caret landing point.
        const last = items.at(-1);
        const content = last?.tagName === "P" && !last.textContent ? items.slice(0, -1) : items;
        return content.map((element) => element.tagName);
      });
    const rendered = await renderedBlocks();
    await expect(editor.locator("strong")).toHaveText("bold");
    await expect(editor.locator("em")).toHaveText("emphasis");
    await expect(editor.locator("li ul li")).toContainText("Nested item");
    await expect(editor.locator("table th")).toHaveText(["Audit 1", "Audit 2"]);
    await editor.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Round trip");
    await expect(editor).toContainText("Round trip");
    await expect.poll(async () => (await read()).markdown).toContain("Round trip");
    const saved = await read();
    expect(saved.tasks).toEqual(original.tasks);
    for (const marker of ["**bold**", "*emphasis*", "> Quoted line", "Nested item", "/favicon.ico", "Audit code"]) {
      expect(saved.markdown).toContain(marker);
    }
    const ordered = [
      "Audit mixed",
      "Round trip",
      "Quoted line",
      "Audit task",
      "Audit illustration",
      "Audit 1",
      "Audit code",
    ];
    const positions = ordered.map((marker) => saved.markdown.indexOf(marker));
    expect(positions[0]).toBeGreaterThanOrEqual(0);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    if (note) await note.reopen();
    else await page.reload();
    await expect(editor).toContainText("Round trip");
    await expect(editor.locator("li ul li")).toContainText("Nested item");
    expect(await renderedBlocks()).toEqual(rendered);
    expect((await read()).tasks).toEqual(original.tasks);
    await checkExport(page, saved);
  });
}

test("control: a board split saves the edited card without changing its neighbor", async ({ page }) => {
  const editor = page.locator(".ProseMirror");
  const boardId = randomUUID();
  await mutate(page, { kind: "folder", id: boardId, name: boardFixture.title, parentId: null, filter: null });
  await mutate(page, { kind: "folderView", id: boardId, viewMode: "BOARD" });
  const columnId = (await snapshot(page)).columns!.find((c) => c.folderId === boardId)!.id;
  const cards: { id: string }[] = [];
  for (const card of boardFixture.cards) {
    const id = randomUUID();
    await mutate(page, {
      kind: "kanban",
      folderId: boardId,
      action: { kind: "createCard", id, columnId, title: card.title },
    });
    await mutate(page, { kind: "saveNote", id, revision: 0, ...card, tags: [], links: [] });
    cards.push({ id });
  }
  await page.reload();
  await page.locator("aside").getByRole("link", { name: boardFixture.title, exact: true }).click();
  const clickCard = (id: string) => page.locator(`[data-kanban-card-id="${id}"] .kanban-card-open`).click();
  await clickCard(cards[0].id);
  await expect(editor).toContainText("Audit mixed");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await editor.locator("p").first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" Split edit");
  await clickCard(cards[1].id);
  await expect(editor).toContainText("Nested task");
  const neighbor = (await readNote(page, cards[1].id)).markdown;
  expect(neighbor.trim()).toBe(boardFixture.cards[1].markdown);
  await expect.poll(async () => (await readNote(page, cards[0].id)).markdown).toContain("Split edit");
  await clickCard(cards[0].id);
  await expect(editor).toContainText("Split edit");
  expect((await readNote(page, cards[1].id)).markdown).toBe(neighbor);
});

for (const kind of ["journal", "regular"] as const) {
  test("ED-02 " + kind + " keeps used and unused reference definitions across edits", async ({ page }) => {
    const editor = page.locator(".ProseMirror");
    const note = kind === "regular" ? await openNote(page, corpus.references) : undefined;
    if (!note) {
      await putMarkdownNote(page, today, corpus.references);
      await page.reload();
    }
    const read = note?.read ?? (() => readNote(page, today));
    expect((await read()).markdown).toContain(unusedDefinition);
    await expect(editor).toContainText("Start uses one.");
    const link = editor.getByRole("link", { name: "one" });
    await expect(link).toHaveAttribute("href", "https://example.invalid/used");
    const last = editor.locator("p").last();
    await last.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" added");
    await expect.poll(async () => (await read()).markdown).toContain("End added");
    const saved = await read();
    expect(saved.markdown).toContain(unusedDefinition);
    expect(saved.markdown).toContain("[used-source]:");
    if (note) await note.reopen();
    else await page.reload();
    await expect(editor).toContainText("End added");
    await expect(link).toHaveAttribute("href", "https://example.invalid/used");
    await checkExport(page, saved);
    expect(saved.markdown).toContain(referenceSource);
    await last.click();
    await expect(editor).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.type(" again");
    await expect.poll(async () => (await read()).markdown).toContain("End added again");
    const final = (await read()).markdown;
    expect(final.match(/\[forecast-source\]:/g)).toHaveLength(1);
    expect(final.match(/\[used-source\]:/g)).toHaveLength(1);
  });
}
