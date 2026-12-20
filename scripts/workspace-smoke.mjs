import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect } from "@playwright/test";

// Reference fixtures and interactions from e2e/visual/ui.spec.ts, sidebar,
// journal, folder-preferences, note-search, smart-folders, tasks and kanban.
export async function workspaceSmoke(page, ipc, scratch) {
  const { workspaces } = await ipc(page, "bootstrap", { language: "ru" });
  const workspace = workspaces[0].id;
  const read = () => ipc(page, "snapshot", { workspace });
  const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
  const nav = page.locator(".journal-navigation-desktop > nav");
  const sidebar = page.locator("aside.sidebar");
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const section = (name) => button(name, nav).click();
  const link = (name, root = sidebar) => root.getByRole("link", { name, exact: true });
  const shot = async (name) => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(scratch, "plumb-" + name + ".png") });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  };
  const date = "2026-10-19";
  const initial = await read();
  const markdown =
    "## Планы на день\n\nСобрать мысли после встречи.\n\n- [ ] Подготовить материалы\n- [ ] Проверить план проекта\n";
  if (!initial.notes.length) {
    const id = randomUUID();
    await mutate({ kind: "settings", language: "ru", theme: "light" });
    await mutate({ kind: "createNote", id, day: date });
    await mutate({ kind: "saveNote", id, revision: 0, markdown, title: "", tags: [], links: [] });
    if (!initial.calendars.length) await mutate({ kind: "calendar", id: randomUUID(), name: "Встречи" });
  } else expect(initial.notes.some((n) => n.day === date)).toBe(true);
  const secondary = randomUUID(),
    otherName = "Проекты " + secondary.slice(0, 5);
  const otherSnapshot = () => ipc(page, "snapshot", { workspace: secondary });
  await mutate({ kind: "workspace", id: secondary, name: otherName });
  const projectNote = randomUUID(),
    projectTitle = "Обзор " + projectNote.slice(0, 5);
  await ipc(page, "mutate", {
    workspace: secondary,
    mutation: { kind: "createNote", id: projectNote, title: projectTitle, day: null, folderId: null },
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.setFixedTime(new Date(date + "T09:00:00+03:00"));
  await page.reload();
  await expect(page.locator(".ProseMirror")).toContainText("Собрать мысли после встречи.");
  await expect(page.locator('[data-checklist-progress="0/2"]')).toBeVisible();
  await shot("journal");
  await sidebar.locator(".rdp-week_number").filter({ hasText: "43" }).getByRole("link").click();
  await expect(page.locator(".feed-entry")).toContainText("Собрать мысли после встречи.");
  await sidebar.locator(".sidebar-month-title").click();
  await expect(page.locator(".feed .content-header")).toContainText(/октябрь/i);
  await page.locator('.sidebar [data-day="2026-10-19"] button').click();
  await expect(page.locator(".ProseMirror")).toContainText("Собрать мысли после встречи.");

  await section("Задачи");
  await expect(page.locator("[data-task-id]")).toHaveCount(2);
  await shot("tasks");
  await section("Заметки");
  await expect(page.locator(".ProseMirror")).toContainText("Собрать мысли после встречи.");
  await section("Встречи");
  await expect(button("Новая встреча")).toBeEnabled();
  await shot("meetings");
  const calName = "Офис " + randomUUID().slice(0, 6);
  const context = page.locator("[data-context=meetings]");
  await button("Создать календарь", context).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Название календаря").fill(calName);
  await form.getByRole("combobox", { name: "Цвет" }).click();
  await page.getByRole("option", { name: "Красный", exact: true }).click();
  await button("Создать календарь", form).click();
  await expect.poll(async () => (await read()).calendars.find((c) => c.name === calName)?.color).toBe("red");
  await button("Настройки календаря " + calName).click();
  await form.getByLabel("Название календаря").fill(calName + " 2");
  await button("Сохранить", form).click();
  await button("Настройки календаря " + calName + " 2").click();
  await button("Удалить календарь", form).click();
  await button("Удалить", page.getByRole("alertdialog")).click();
  await expect.poll(async () => (await read()).calendars.some((c) => c.name.startsWith(calName))).toBe(false);
  // A single calendar is linked to two workspaces. Only the chosen
  // workspace supplies the notes in the event detail and in its journal.
  const primaryCalendar = (await read()).calendars[0];
  await button("Настройки календаря " + primaryCalendar.name).click();
  await form.getByRole("button", { name: /Пространства/ }).click();
  await page.getByRole("menuitemcheckbox", { name: otherName, exact: true }).click();
  await page.keyboard.press("Escape");
  await button("Сохранить", form).click();
  await expect.poll(async () => (await otherSnapshot()).calendars.map((c) => c.id)).toContain(primaryCalendar.id);
  const importName = "Календарь " + randomUUID().slice(0, 5);
  const importFile = async (content) => {
    await page.locator('[aria-label="Область загрузки календаря"]').evaluate(
      (node, [text, name]) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([text], name + ".ics", { type: "text/calendar" }));
        node.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
      },
      [content, importName],
    );
  };
  await button("Импортировать календарь").click();
  await importFile("broken");
  await expect(page.getByRole("alert")).toContainText("Не удалось подготовить календарь");
  const source =
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:local-smoke-01\r\nDTSTART;VALUE=DATE:20261020\r\nDTEND;VALUE=DATE:20261021\r\nSUMMARY:День проекта\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  await importFile(source);
  await button("Импортировать события").click();
  await expect.poll(async () => (await read()).events.find((e) => e.title === "День проекта")?.end).toBe("2026-10-21");
  const visibility = page.locator("[data-context=meetings]").getByRole("checkbox", { name: importName, exact: true });
  await visibility.click();
  await expect(visibility).not.toBeChecked();
  await visibility.click();
  await button("Импортировать календарь").click();
  await importFile(source);
  await page.locator("#calendar-import-target").click();
  await page.getByRole("option", { name: importName }).click();
  await expect(button("Импортировать события")).toBeDisabled();
  await button("Отмена").click();

  await button("Новая встреча").click();
  const eventName = "Планирование " + randomUUID().slice(0, 5);
  await page.locator("#meeting-title").fill(eventName);
  await page.locator("#meeting-repeat").click();
  await page.getByRole("option", { name: "Каждый день", exact: true }).click();
  await button("Создать встречу").click();
  const events = page.locator("[data-meeting-id]").filter({ hasText: eventName });
  await expect.poll(async () => (await read()).events.filter((e) => e.title === eventName).length).toBe(7);
  const draggable = events.nth(1);
  const bounds = await draggable.boundingBox();

  const id = await draggable.getAttribute("data-meeting-id");
  const stored = async () => (await read()).events.find((e) => e.id === id);
  const previous = await stored();
  await page.mouse.move(bounds.x + 20, bounds.y + 10);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 20, bounds.y + 76, { steps: 20 });
  await page.mouse.up();
  await expect.poll(async () => Date.parse((await stored()).start) - Date.parse(previous.start)).toBe(3600000);
  const moved = page.locator('[data-meeting-id="' + id + '"]');
  const handle = moved.locator('[class*="resizeEnd"]').first();
  await expect(handle).toBeAttached();
  const end = await handle.boundingBox();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2 + 33, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => Date.parse((await stored()).end) - Date.parse(previous.end)).toBe(5400000);
  await events.first().click();
  await button("Создать заметку", page.locator("[data-meeting-overlay]")).click();
  await expect(page.locator(".regular-note-title-textarea")).toHaveValue(new RegExp(eventName + " — 19.10.2026"));
  await expect.poll(async () => (await read()).meetingNotes.length).toBeGreaterThan(0);
  await section("Встречи");
  await events.first().click();
  const detail = page.locator("[data-meeting-overlay]");
  await detail.getByRole("combobox", { name: "Заметки пространства" }).click();
  await page.getByRole("option", { name: otherName, exact: true }).click();
  await button("Привязать заметку", detail).click();
  await page.getByRole("option", { name: projectTitle, exact: true }).click();
  await expect(detail.getByText(projectTitle, { exact: true })).toBeVisible();
  const linked = (await otherSnapshot()).meetingNotes.find((m) => m.noteId === projectNote);
  expect(linked.eventId).toBe((await read()).meetingNotes[0].eventId);
  expect((await read()).meetingNotes.some((m) => m.noteId === projectNote)).toBe(false);
  await detail.getByRole("combobox", { name: "Заметки пространства" }).click();
  await page.getByRole("option", { name: workspaces[0].name, exact: true }).click();
  await expect(detail.getByText(projectTitle, { exact: true })).toHaveCount(0);
  await button("Действия встречи").click();
  await page.getByRole("menuitem", { name: "Удалить встречу" }).click();
  const confirmation = page.getByRole("alertdialog");
  await button("Удалить", confirmation).click();
  await expect.poll(async () => (await read()).events.filter((e) => e.title === eventName).length).toBe(6);
  await expect.poll(async () => (await read()).notes.some((n) => n.title.startsWith(eventName))).toBe(true);

  expect((await otherSnapshot()).notes.find((n) => n.id === projectNote)?.title).toBe(projectTitle);
  await section("Заметки");
  await link("Шаблоны").click();
  await expect(page.locator(".regular-notes-page h1")).toHaveText("Шаблоны");
  await shot("templates");
  await button("Новая заметка", page.locator(".regular-notes-page-header")).click();
  const template = page.locator(".regular-note-title-textarea");
  await expect(template).toBeFocused();
  await template.fill("Шаблон " + randomUUID().slice(0, 5));
  await section("Задачи");
  await expect.poll(async () => (await read()).notes.filter((n) => n.area === "templates").length).toBeGreaterThan(0);
  await section("Заметки");
  const createFolder = async (name, board = false) => {
    await button(board ? "Новая доска" : "Новая папка", sidebar).click();
    const modal = page.getByRole("dialog");
    await modal.getByRole("textbox").fill(name);
    await button("Создать", modal).click();
    await expect(modal).toHaveCount(0);
    await expect(link(name)).toBeVisible();
  };
  if (!(await read()).folders.some((f) => f.name === "Планы")) await createFolder("Планы", true);
  else await link("Планы").click();
  await expect(page.locator(".kanban-column")).toHaveCount(3);
  await shot("board");
  const folder = link("Планы").locator("..");
  await expect(folder).toHaveAttribute("aria-expanded", "true");
  await button("Свернуть папку «Планы»").click();
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await link("Планы").click();
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(folder).toHaveAttribute("aria-expanded", "false");
  await button("Раскрыть папку «Планы»").click();
  await button("Скрыть сайдбар").click();
  await expect(sidebar).not.toBeVisible();
  await button("Заметки", nav).hover();
  await expect(sidebar).toBeVisible();
  await sidebar.locator("h2").first().hover();
  await page.keyboard.press("Escape");
  await expect(button("Заметки", nav)).toBeFocused();
  await expect(sidebar).not.toBeVisible();
  await button("Заметки", nav).click();
  await button("Закрепить сайдбар").click();
  await link("Планы").click();
  const columns = page.locator(".kanban-column");
  const first = columns.nth(0);
  await first.locator(".kanban-add-card").click();
  const card = "Проверка " + randomUUID().slice(0, 5);
  await first.locator("form input").fill(card);
  await first.locator("form input").press("Enter");
  const tile = first.locator(".kanban-card").filter({ hasText: card });
  await expect(tile).toBeVisible();
  await tile.locator(".kanban-card-note-open").click();
  await expect(page.locator(".folder-side-peek .ProseMirror")).toBeVisible();
  await page.locator(".folder-side-peek .ProseMirror").click();
  await page.keyboard.insertText("Текст проверки #проект");
  await button("Закрыть", page.locator(".folder-side-peek-toolbar")).click();
  await expect(page.locator(".folder-side-peek")).toHaveCount(0);
  await expect.poll(async () => (await read()).notes.find((n) => n.title === card)?.markdown).toContain("#проект");
  const box = await tile.locator(".kanban-card-note-open").boundingBox(),
    target = await columns.nth(1).boundingBox();
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 45, target.y + 68, { steps: 24 });
  await page.waitForTimeout(150);
  await page.mouse.up();
  await expect(columns.nth(1).locator(".kanban-card").filter({ hasText: card })).toBeVisible();
  await expect
    .poll(async () => {
      const state = await read();
      return state.positions.find((p) => p.id === state.notes.find((n) => n.title === card).id)?.kanbanColumnId;
    })
    .toBe(await columns.nth(1).getAttribute("data-kanban-column-id"));
  // Allow dnd-kit to detach its post-drop click suppression.
  await page.waitForTimeout(100);
  await button("Открыть поиск").click();
  const input = sidebar.locator('input[type="search"]');
  await expect(input).toBeFocused();
  await input.fill(card);
  await expect(sidebar.locator(".note-search-result").filter({ hasText: card })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button("Открыть поиск")).toBeFocused();
  const name = "Материалы " + randomUUID().slice(0, 4);
  await createFolder(name);
  const from = link(card).locator(".."),
    dest = link(name).locator("..");
  await from.dragTo(dest);
  await expect
    .poll(async () => {
      const state = await read();
      return state.notes.find((n) => n.title === card)?.folderId === state.folders.find((f) => f.name === name)?.id;
    })
    .toBe(true);
  // A root drop is distinct from dropping on another folder.
  const tree = sidebar.locator(".regular-note-tree");
  await from.dragTo(tree, { targetPosition: { x: 1, y: 1 } });
  await expect.poll(async () => (await read()).notes.find((n) => n.title === card)?.folderId).toBeNull();
  await from.dragTo(dest);
  await expect.poll(async () => (await read()).notes.find((n) => n.title === card)?.folderId).toBeTruthy();
  await dest.dragTo(link("Архив"));
  await expect(link(name)).toHaveCount(0);
  await link("Архив").click();
  await expect(page.locator(".regular-notes-page").getByRole("link", { name: card })).toBeVisible();
  await section("Задачи");
  const task = page.locator("[data-task-id]").filter({ hasText: "Проверить план проекта" });
  await task.getByRole("button").click();
  await page.getByRole("menuitem", { name: "Перенести", exact: true }).click();
  await button("Завтра").click();
  await button("Перенести").click();
  await expect
    .poll(async () => (await read()).notes.find((n) => n.day === "2026-10-20")?.markdown)
    .toContain("Проверить план проекта");
  await section("Заметки");
  await page.locator('.sidebar [data-day="2026-10-19"] button').click();
  await expect(page.locator(".ProseMirror")).toContainText("Подготовить материалы");
  await expect(page.locator(".ProseMirror")).not.toContainText("Проверить план проекта");
  await page.locator('.sidebar [data-day="2026-10-20"] button').click();
  await expect(page.locator(".ProseMirror")).toContainText("Проверить план проекта");
  await page.locator('.sidebar [data-day="2026-10-20"] button').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Удалить заметку" }).click();
  const alert = page.getByRole("alertdialog");
  await button("Удалить", alert).click();
  await expect.poll(async () => (await read()).notes.some((n) => n.day === "2026-10-20" && !!n.deletedAt)).toBe(true);
  await link("Корзина").click();
  await button("Восстановить").click();
  await expect.poll(async () => (await read()).notes.some((n) => n.day === "2026-10-20" && !n.deletedAt)).toBe(true);
  await section("Задачи");
  await task.getByRole("button").click();
  await page.getByRole("menuitem", { name: "Повторять", exact: true }).click();
  await page.locator("#task-repeat").click();
  await page.getByRole("option", { name: "Каждый день", exact: true }).click();
  await button("Применить").click();
  await expect
    .poll(async () => (await read()).notes.find((n) => n.day === "2026-10-20")?.checklist[0]?.recurrence?.unit)
    .toBe("DAY");
  await task.getByRole("link", { name: "Проверить план проекта", exact: true }).click();
  await page.locator(".ProseMirror .label-wrapper[role=checkbox]").first().click();
  await expect
    .poll(async () => (await read()).notes.find((n) => n.day === "2026-10-21")?.markdown)
    .toContain("[ ] Проверить план проекта");
  await expect(page.locator(".ProseMirror .label-wrapper[role=checkbox]").first()).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect
    .poll(async () => (await read()).notes.find((n) => n.day === "2026-10-20")?.markdown)
    .toContain("[x] Проверить план проекта");

  await section("Настройки");
  const settings = page.getByRole("dialog", { name: "Настройки", exact: true });
  await button("Встречи", settings).click();
  await settings.locator("#meeting-folder").click();
  await button("Новая папка…").click();
  await page.locator("#meeting-folder-name").fill("Протоколы");
  await button("Создать и выбрать").click();
  await expect
    .poll(async () => {
      const state = await read();
      return state.folders.find((f) => f.id === state.meetingFolder)?.name;
    })
    .toBe("Протоколы");
  await button("Закрыть", settings).click();
  const spaces = sidebar.getByRole("button", { name: /^Пространство:/ });
  await spaces.click();
  await page.getByRole("menuitem", { name: "Создать пространство" }).click();
  const spaceName = "Команда " + randomUUID().slice(0, 5);
  await page.locator("#new-space-name").fill(spaceName);
  await button("Создать", page.getByRole("dialog")).click();
  await expect(spaces).toHaveAccessibleName("Пространство: " + spaceName);
  await expect(link("Планы")).toHaveCount(0);
  await spaces.click();
  await page.getByRole("menuitem", { name: "Настройки пространства «" + spaceName + "»" }).click();
  await page.locator("#space-settings-name").fill(spaceName + " 2");
  await button("Сохранить", page.getByRole("dialog")).click();
  await expect(spaces).toHaveAccessibleName("Пространство: " + spaceName + " 2");
  await spaces.click();
  await page.getByRole("menuitem", { name: "Настройки пространства «" + spaceName + " 2»" }).click();
  await button("Удалить пространство").click();
  await button("Удалить", page.getByRole("alertdialog")).click();
  await expect(link("Планы")).toBeVisible();
  await page.setViewportSize({ width: 850, height: 700 });
  const lastDraft = "Короткая запись";
  const rich = page.locator(".ProseMirror");
  await rich.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(lastDraft);
  await nav.evaluate((node) => {
    const tabs = node.querySelectorAll("button");
    tabs[2].click();
    tabs[1].click();
    tabs[0].click();
  });
  await expect(rich).toContainText(lastDraft);
  await expect.poll(async () => (await read()).notes.find((n) => n.day === date)?.markdown).toContain(lastDraft);
  await shot("compact");
  await section("Настройки");
  await page.locator("label").filter({ hasText: "Тёмная" }).click();
  await button("Закрыть", page.getByRole("dialog")).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await shot("dark");
  await page.setViewportSize({ width: 660, height: 480 });
  await button("Открыть навигацию").click();
  const panel = page.getByRole("dialog", { name: "Навигация по Plumb" });
  await expect(panel).toBeVisible();
  await expect(button("Задачи", panel)).toBeVisible();
  await shot("narrow");
  await page.keyboard.press("Escape");
  await expect(button("Открыть навигацию")).toBeFocused();
}
