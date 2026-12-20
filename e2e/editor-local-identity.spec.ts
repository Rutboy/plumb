import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { parseDateKey } from "../src/lib/date";
import { mutate, openNote, test } from "./fixtures";

test("local move retains nested task schedules and wiki targets through undo, redo and reopen", async ({ page }) => {
  const targets = [randomUUID(), randomUUID()];
  for (const [index, id] of targets.entries()) {
    await mutate(page, { kind: "createNote", id, title: ["North", "South"][index], day: null, folderId: null });
  }
  const { read, editor, reopen } = await openNote(page, "Seed");
  const seed = await read();
  const day = parseDateKey("2026-08-13")!;
  const blank = { plannedDate: null, recurrence: null, occurrenceDate: null, seriesId: null, nextId: null };
  const checklist = [
    {
      ...blank,
      id: randomUUID(),
      plannedDate: day,
      seriesId: randomUUID(),
      occurrenceDate: day,
      recurrence: { version: 1 as const, unit: "WEEK" as const, interval: 2, startDate: day },
    },
    { ...blank, id: randomUUID(), plannedDate: day },
    { ...blank, id: randomUUID() },
  ];
  const wikiBindings = targets.map((targetId, ordinal) => ({ kind: "WIKI" as const, ordinal, targetId }));
  await mutate(page, {
    kind: "saveNote",
    id: seed.id,
    revision: seed.revision,
    taskEpoch: seed.taskEpoch,
    title: seed.title,
    markdown: "* [ ] Alpha [[North]]\n  * [x] Child\n* [ ] Beta [[South]]\n\nAfter",
    tags: [],
    links: ["north", "south"],
    checklist,
    wikiBindings,
  });
  await reopen();
  const items = editor.locator("li p");
  const original = await read();
  expect(original.checklist).toEqual(checklist);
  const verify = async (moved: boolean) => {
    await expect(items).toHaveText(moved ? [/Beta/, /Alpha/, /Child/] : [/Alpha/, /Child/, /Beta/]);
    await expect(editor.locator("li li p")).toHaveText("Child");
    await expect
      .poll(async () => {
        const note = await read();
        return { checklist: note.checklist, links: note.wikiBindings?.map((b) => b.targetId) };
      })
      .toEqual({
        checklist: moved ? [checklist[2], checklist[0], checklist[1]] : checklist,
        links: moved ? targets.slice().reverse() : targets,
      });
    const { markdown } = await read();
    expect(markdown.match(/\[\[North\]\]/g)).toHaveLength(1);
    expect(markdown.match(/\[\[South\]\]/g)).toHaveLength(1);
    expect(markdown).toContain("[x] Child");
  };
  await verify(false);
  await items.first().click({ position: { x: 12, y: 10 } });
  await page.keyboard.press("Control+Shift+ArrowDown");
  await verify(true);
  await page.keyboard.press("Control+z");
  await verify(false);
  await page.keyboard.press("Control+Shift+z");
  await verify(true);
  await reopen();
  await verify(true);
});
