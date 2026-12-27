import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { workspace, noteId } from "./performance-library.mjs";

export async function profileInteractions({
  page,
  cdp,
  output,
  measure,
  record,
  resources,
  open,
  section,
  editor,
  sidebar,
  tasks,
  calendar,
}) {
  page.setDefaultTimeout(20000);
  await page.clock.setFixedTime(new Date("2026-12-21T09:00:00+03:00"));
  await page.reload();
  await editor.waitFor();
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const read = () =>
    page.evaluate((workspace) => window.__TAURI_INTERNALS__.invoke("snapshot", { workspace }), workspace);
  const link = (name) => sidebar.getByRole("link", { name, exact: true });
  const initial = await read();
  assert.equal(initial.notes.length, 10000);
  for (let i = 0; i < 3; i++) {
    await measure("hide", async () => {
      await button("Скрыть сайдбар").click();
      await sidebar.waitFor({ state: "hidden" });
    });
    await measure("pin", async () => {
      await section("Заметки");
      await button("Закрепить сайдбар").click();
      await button("Скрыть сайдбар").waitFor();
    });
    for (const width of [850, 1440])
      await measure("resize" + width, () => page.setViewportSize({ width, height: 780 }));
    const target = 10 + 5 * (i + 1);
    const date = initial.notes.find((n) => n.id === noteId(target)).day;
    await measure("journal", async () => {
      await sidebar.locator('[data-day="' + date + '"] button').click();
      await page.waitForFunction(
        (text) => document.querySelector(".ProseMirror")?.textContent.includes(text),
        "Marker" + target + "Z",
      );
    });
  }
  await open(4);
  await editor.click();
  await page.keyboard.press("Control+End");
  const profile = await page.evaluateHandle(() => {
    const keys = [];
    const writes = [];
    const storage = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      const start = performance.now();
      storage.call(this, key, value);
      if (key.startsWith("plumb:pending:")) writes.push({ duration: performance.now() - start, length: value.length });
    };
    const handler = (event) => {
      if (event.key !== "x") return;
      const start = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => keys.push(performance.now() - start)));
    };
    window.addEventListener("keydown", handler, true);
    return {
      finish() {
        Storage.prototype.setItem = storage;
        window.removeEventListener("keydown", handler, true);
        return { keys, writes };
      },
    };
  });
  const start = performance.now();
  for (let i = 0; i < 100; i++) await page.keyboard.press("x", { delay: 40 });
  await resources("typing");
  await delay(1100);
  const { keys, writes } = await profile.evaluate((value) => value.finish());
  await profile.dispose();
  const saved = (await read()).notes.find((n) => n.id === noteId(4));
  assert(saved.markdown.includes("x".repeat(100)));
  assert.equal(keys.length, 100);
  assert(writes.length);
  record("typingSession", performance.now() - start, { keys, writes, revision: saved.revision });
  await open(2);
  for (let i = 0; i < 3; i++) {
    await measure("newNote", async () => {
      await page.keyboard.press("Control+n");
      await page.waitForFunction(() => document.activeElement?.classList.contains("regular-note-title-textarea"));
    });
    await page.keyboard.insertText("New draft " + i);
    await editor.click();
    await page.keyboard.insertText("Body " + i);
    await delay(1200);
    await measure("newFolder", async () => {
      await button("Новая папка", sidebar).click();
      await dialog.getByRole("textbox").fill("Project " + i);
      await button("Создать", dialog).click();
      await link("Project " + i).waitFor();
    });
    const row = link("New draft " + i).locator("..");
    await measure("treeDrag", async () => {
      await row.dragTo(link("Project " + i).locator(".."));
      await sidebar
        .locator(".regular-note-tree-branch")
        .filter({ hasText: "Project " + i })
        .getByRole("link", { name: "New draft " + i })
        .waitFor();
    });
  }
  await tasks();
  await page
    .getByRole("navigation", { name: "Фильтры задач" })
    .getByRole("link", { name: "Из заметок", exact: true })
    .click();
  await delay(600);
  for (let i = 0; i < 3; i++) {
    const first = page.locator("[data-task-id]").first();
    const id = await first.getAttribute("data-task-id");
    const row = page.locator('[data-task-id="' + id + '"]');
    await row.getByRole("button").click();
    await page.getByRole("menuitem", { name: /^(Перенести|Запланировать)$/ }).click();
    await button("Завтра", dialog).click();
    await measure("schedule", async () => {
      await dialog.getByRole("button", { name: /^(Перенести|Запланировать)$/ }).click();
      await dialog.waitFor({ state: "hidden" });
    });
    const current = (await read()).notes.flatMap((n) => n.checklist).find((t) => t.id === id);
    assert(current.plannedDate);
    const done = await first.getAttribute("data-task-id");
    await measure("complete", async () => {
      await first.getByRole("checkbox").click();
      await page.locator('[data-task-id="' + done + '"]').waitFor({ state: "detached" });
    });
    const source = (await read()).notes.find((n) => n.checklist.some((t) => t.id === done));
    assert(source.markdown.includes("[x]"));
  }
  await calendar();
  const view = page.getByRole("combobox", { name: "Вид календаря" });
  for (const name of ["День", "Месяц", "Расписание", "Неделя"]) {
    await measure("view" + name, async () => {
      await view.click();
      await page.getByRole("option", { name, exact: true }).click();
      await page.locator("[data-meeting-id]").first().waitFor();
    });
  }
  await view.click();
  await page.getByRole("option", { name: "Месяц", exact: true }).click();
  for (let i = 0; i < 13; i++) {
    const date = button("Выбрать дату");
    const title = await date.innerText();
    await measure("month", async () => {
      await button("Предыдущий период").click();
      await page.waitForFunction(
        (title) => document.querySelector('[aria-label="Выбрать дату"]')?.innerText !== title,
        title,
      );
      await page.locator("[data-meeting-id]").first().waitFor();
    });
    await delay(500);
  }
  const path = join(output, "large.ics");
  writeFileSync(
    path,
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      ...Array.from(
        { length: 1000 },
        (_, i) =>
          "BEGIN:VEVENT\r\nUID:item" +
          i +
          "\r\nDTSTART:20260601T090000Z\r\nDTEND:20260601T093000Z\r\nRRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:Imported " +
          i +
          "\r\nEND:VEVENT",
      ),
      "END:VCALENDAR",
    ].join("\r\n"),
    { flag: "wx" },
  );
  await button("Добавить подключённый календарь").click();
  await page.getByRole("menuitem", { name: "Импортировать календарь" }).click();
  await delay(400);
  const box = await page.locator('[aria-label="Область загрузки календаря"]').boundingBox();
  await measure("icsPreview", async () => {
    for (const type of ["dragEnter", "dragOver", "drop"])
      await cdp.send("Input.dispatchDragEvent", {
        type,
        x: box.x + 20,
        y: box.y + 10,
        data: { items: [], files: [path], dragOperationsMask: 1 },
      });
    await dialog.getByLabel("Название календаря").fill("Bulk");
  });
  await measure("icsCommit", async () => {
    await button("Импортировать события").click();
    await dialog.waitFor({ state: "hidden" });
  });
  await measure("icsWindow", async () => {
    let after;
    for (;;) {
      const pageResult = await page.evaluate(
        ({ workspace, after }) =>
          window.__TAURI_INTERNALS__.invoke("calendar_import", {
            workspace,
            request: { kind: "range", from: "2026-06-01", to: "2026-06-04", zone: "UTC", after },
          }),
        { workspace, after },
      );
      if (pageResult.complete) break;
      assert(pageResult.after);
      after = pageResult.after;
    }
  });
  assert.equal((await read()).events.filter((e) => e.title.startsWith("Imported ")).length, 3000);
  await resources("imported");
}
