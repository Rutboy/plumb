import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@playwright/test";

export async function defaultWorkspaceSmoke(page, ipc, scratch) {
  const boot = () => ipc(page, "bootstrap", { language: "ru" });
  const initial = await boot();
  const system = initial.systemWorkspaceId;
  const personal = initial.workspaces[0].name;
  expect(initial.workspaces).toHaveLength(1);
  expect(initial.defaultWorkspaceId).toBe(system);
  const mutate = (workspace, mutation) => ipc(page, "mutate", { workspace, mutation });
  const preferred = randomUUID();
  const other = randomUUID();
  const longName = "Проект " + "Д".repeat(90);
  const otherName = "Пустое пространство";
  const projectJournal = "Today's journal in the preferred workspace";
  const noteTitle = "Открытая заметка";
  const nav = page.locator(".journal-navigation-desktop > nav");
  const settings = page.locator("[data-settings-shell]");
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const select = settings.getByRole("combobox", { name: "Пространство по умолчанию" });
  const options = page.getByRole("listbox");
  const openSettings = () => button("Настройки", nav).click();
  const closeSettings = () => button("Закрыть", settings).click();
  const editor = page.locator(".ProseMirror");
  await page.setViewportSize({ width: 1100, height: 760 });
  await mutate(system, { kind: "settings", language: "ru", theme: "light" });
  await page.reload();
  await openSettings();
  await expect(select).toHaveText(personal);
  await select.press("Enter");
  await expect(options.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(select).toBeFocused();
  await closeSettings();

  await mutate(system, { kind: "workspace", id: preferred, name: longName });
  await mutate(system, { kind: "workspace", id: other, name: otherName });
  const date = await page.evaluate(() => {
    const now = new Date();
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  });
  const journal = randomUUID();
  await mutate(preferred, { kind: "createNote", id: journal, day: date });
  await mutate(preferred, {
    kind: "saveNote",
    id: journal,
    revision: 0,
    markdown: projectJournal,
    title: "",
    tags: [],
    links: [],
  });
  await mutate(system, { kind: "createNote", id: randomUUID(), title: noteTitle });
  await page.reload();
  await button("Заметки", nav).click();
  const sidebar = page.locator("aside.sidebar");
  await sidebar.getByRole("link", { name: noteTitle, exact: true }).click();
  const title = page.locator(".regular-note-title-textarea");
  await expect(title).toHaveValue(noteTitle);
  await editor.evaluate((element) => {
    element.dataset.workspaceSmoke = "original";
  });
  await openSettings();
  await expect(select).toHaveAccessibleDescription("Это пространство будет открываться при запуске Plumb.");
  await select.press("Enter");
  await expect(options.getByRole("option")).toHaveCount(3);
  await expect(options.getByRole("option", { name: personal, exact: true })).toBeFocused();
  await options.getByRole("option", { name: longName, exact: true }).click();
  await expect(select).toBeFocused();
  await expect(select).toHaveAttribute("title", longName);
  expect((await boot()).defaultWorkspaceId).toBe(system);
  await button("Хранилище", settings).click();
  await button("Основные", settings).click();
  await expect(select).toHaveText(longName);
  await closeSettings();
  const discard = page.getByRole("alertdialog", { name: "Закрыть без сохранения?" });
  await button("Продолжить редактирование", discard).click();
  await expect(button("Закрыть", settings)).toBeFocused();
  await expect(select).toHaveText(longName);

  const library = dirname(await ipc(page, "media_root", {}));
  const lock = new DatabaseSync(join(library, "plumb.sqlite3"), { timeout: 1000 });
  try {
    lock.exec("BEGIN IMMEDIATE");
    await button("Сохранить", settings).click();
    await expect(settings.getByRole("alert")).toContainText("Не удалось сохранить пространство", { timeout: 15000 });
    await expect(select).toHaveText(longName);
    expect(lock.prepare("SELECT count(*) AS count FROM workspace_preferences").get().count).toBe(0);
  } finally {
    if (lock.isTransaction) lock.exec("ROLLBACK");
    lock.close();
  }
  await button("Сохранить", settings).click();
  await expect(button("Сохранить", settings)).toBeHidden();
  expect((await boot()).defaultWorkspaceId).toBe(preferred);
  await page.screenshot({ path: join(scratch, "default-workspace-ru-light.png") });
  await closeSettings();
  await expect(title).toHaveValue(noteTitle);
  await expect(editor).toHaveAttribute("data-workspace-smoke", "original");

  await openSettings();
  await settings.locator("label").filter({ hasText: "Тёмная" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await settings.getByRole("combobox", { name: "Язык" }).click();
  await options.getByRole("option", { name: "English", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const english = settings.getByRole("combobox", { name: "Default workspace" });
  await expect(english).toHaveText(longName);
  await expect(english).toHaveAccessibleDescription("This workspace will open when Plumb starts.");
  await page.setViewportSize({ width: 660, height: 480 });
  await button("General", settings).click();
  await english.press("Enter");
  const longOption = options.getByRole("option", { name: longName, exact: true });
  await expect(longOption).toBeFocused();
  expect(await longOption.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: join(scratch, "default-workspace-en-dark.png") });
  await page.keyboard.press("Escape");
  await expect(english).toBeFocused();
  await button("Close", settings).click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await sidebar.getByRole("button", { name: /^Workspace:/ }).click();
  await page.getByRole("menuitem", { name: otherName, exact: true }).click();
  await expect(sidebar.getByRole("button", { name: "Workspace: " + otherName })).toBeVisible();
  expect((await boot()).defaultWorkspaceId).toBe(preferred);
  return { system, preferred, personal, longName, other, otherName, projectJournal, journal };
}

export async function reopenDefaultWorkspace(
  page,
  ipc,
  { system, preferred, personal, longName, other, otherName, projectJournal, journal },
) {
  const boot = () => ipc(page, "bootstrap", { language: "en" });
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const settings = page.locator("[data-settings-shell]");
  const nav = page.locator(".journal-navigation-desktop > nav");
  const select = settings.getByRole("combobox", { name: "Default workspace" });
  const editor = page.locator(".ProseMirror");
  await expect(editor).toHaveText(projectJournal);
  expect(await boot()).toMatchObject({
    defaultWorkspaceId: preferred,
    systemWorkspaceId: system,
    settings: { language: "en", theme: "dark" },
  });
  const switcher = page.locator("aside.sidebar").getByRole("button", { name: /^Workspace:/ });
  await expect(switcher).toHaveAccessibleName("Workspace: " + longName);
  await switcher.click();
  await page.getByRole("menuitem", { name: "Workspace settings for “" + personal + "”", exact: true }).click();
  const workspaceSettings = page.getByRole("dialog", { name: "Workspace settings" });
  await expect(workspaceSettings).toBeVisible();
  await expect(button("Delete workspace", workspaceSettings)).toHaveCount(0);
  await button("Close", workspaceSettings).click();

  await button("Settings", nav).click();
  await select.press("Enter");
  await page.getByRole("option", { name: otherName, exact: true }).click();
  await button("Save", settings).click();
  await expect(button("Save", settings)).toBeHidden();
  await button("Close", settings).click();
  expect((await boot()).defaultWorkspaceId).toBe(other);
  await switcher.click();
  await page.getByRole("menuitem", { name: "Workspace settings for “" + otherName + "”", exact: true }).click();
  await button("Delete workspace", workspaceSettings).click();
  await button("Delete", page.getByRole("alertdialog")).click();
  await expect(workspaceSettings).toBeHidden();
  await expect(editor).toHaveText(projectJournal);
  await button("Settings", nav).click();
  await expect(select).toHaveText(personal);
  expect((await boot()).defaultWorkspaceId).toBe(system);
  await button("Close", settings).click();

  // Model a surviving WebView recovery buffer for an unacknowledged edit.
  const pending = { id: journal, copyId: randomUUID(), title: "Recovered project", markdown: "Unsaved project text" };
  await page.evaluate(
    ({ preferred, pending }) => {
      localStorage.setItem("plumb:pending:" + preferred, JSON.stringify(pending));
    },
    { preferred, pending },
  );
}

export async function recoverPreferredWorkspace(page, ipc, { system, preferred, journal, projectJournal }) {
  const recovery = page.getByRole("dialog", { name: "Unsaved text" });
  await expect(recovery.getByRole("textbox")).toHaveValue("Recovered project\nUnsaved project text");
  await recovery.getByRole("button", { name: "Save a copy" }).click();
  await expect(page.locator(".ProseMirror")).toHaveText("Unsaved project text");
  const snapshot = await ipc(page, "snapshot", { workspace: preferred });
  expect(snapshot.notes.find((note) => note.id === journal).markdown).toBe(projectJournal);
  expect(snapshot.notes.find((note) => note.title === "Recovered project").markdown).toBe("Unsaved project text");
  const state = await ipc(page, "bootstrap", { language: "en" });
  expect(state.defaultWorkspaceId).toBe(system);
}

// Reference fixtures and interactions from e2e/visual/ui.spec.ts, sidebar,
// journal, folder-preferences, note-search, smart-folders, tasks and kanban.
export async function workspaceSmoke(page, ipc, scratch) {
  function checkpoint() {
    if (process.env.PLUMB_OFFLINE_RULE) {
      execFileSync("pwsh", ["-NoProfile", "-File", "scripts/offline.ps1", "-Scenario", "checkpoint"], {
        stdio: "inherit",
        windowsHide: true,
      });
    }
  }
  const { workspaces } = await ipc(page, "bootstrap", { language: "ru" });
  const workspace = workspaces[0].id;
  const read = () => ipc(page, "snapshot", { workspace });
  const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
  const nav = page.locator(".journal-navigation-desktop > nav");
  const logo = page.getByRole("img", { name: "Plumb", exact: true });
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
  const menu = (name) => page.getByRole("menuitem", { name, exact: true });
  const option = (name) => page.getByRole("option", { name, exact: true });
  const day = (value) => sidebar.locator('[data-day="' + value + '"] button');
  const editor = page.locator(".ProseMirror");
  const title = page.locator(".regular-note-title-textarea");
  const typeTask = async (text) => {
    await editor.click();
    await page.keyboard.type("- [ ] ");
    await page.keyboard.insertText(text);
    await expect(editor.getByRole("checkbox")).toHaveCount(1);
  };
  const panelMeetings = page.getByTestId("calendar-events-panel");
  const schedule = page.getByRole("dialog", { name: "Запланировать задачу" });
  const form = page.getByRole("dialog");
  const importName = "Календарь " + randomUUID().slice(0, 5);
  const visibility = page.locator("[data-context=meetings]").getByRole("checkbox", { name: importName, exact: true });
  const view = page.getByRole("combobox", { name: "Вид календаря" });
  const input = sidebar.locator('input[type="search"]');
  const actionsFolder = (label, root = sidebar) => button("Действия с папкой «" + label + "»", root);
  const alert = page.getByRole("alertdialog");
  const createFolder = async (name, board = false) => {
    await button(board ? "Новая доска" : "Новая папка", sidebar).click();
    const modal = page.getByRole("dialog");
    await modal.getByRole("textbox").fill(name);
    await button("Создать", modal).click();
    await expect(modal).toHaveCount(0);
    await expect(link(name)).toBeVisible();
  };
  const initial = await read();
  const markdown =
    "## Планы на день\n\nСобрать мысли после встречи.\n\n- [ ] Подготовить материалы\n- [ ] Проверить план проекта\n";
  if (!initial.notes.length) {
    // A fresh library follows system appearance without reloading the WebView.
    await page.setViewportSize({ width: 660, height: 480 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(logo).toBeVisible();
    await expect(logo).toHaveCSS("background-image", /plumb_logo_w\.svg/);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(logo).toHaveCSS("background-image", /plumb_logo_b\.svg/);
    await page.emulateMedia({ colorScheme: null });
    const id = randomUUID();
    await mutate({ kind: "settings", language: "ru", theme: "light" });
    await mutate({ kind: "createNote", id, day: date });
    await mutate({ kind: "saveNote", id, revision: 0, markdown, title: "", tags: [], links: [] });
    if (!initial.calendars.length) await mutate({ kind: "calendar", id: randomUUID(), name: "Встречи" });
  } else expect(initial.notes.some((n) => n.day === date)).toBe(true);
  const meetingTitle = "Обсудить план проекта";
  const idea = "Идеи на неделю";
  const ideaId = randomUUID();
  await mutate({ kind: "createNote", id: ideaId, title: idea, day: null, folderId: null });
  await mutate({
    kind: "saveNote",
    id: ideaId,
    revision: 0,
    markdown: "Записать следующий шаг.",
    title: idea,
    tags: [],
    links: [],
  });
  await mutate({
    kind: "event",
    event: {
      id: randomUUID(),
      calendarId: (await read()).calendars[0].id,
      title: meetingTitle,
      start: "2026-10-19T08:00:00Z",
      end: "2026-10-19T08:30:00Z",
      allDay: false,
      timeZone: "Europe/Moscow",
      location: "",
      description: "",
      noteId: null,
      importKey: null,
    },
  });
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
  const linkedMeetingId = await workingDay();
  await calendars();
  checkpoint();
  await meetingSeries(linkedMeetingId);
  await templates();
  const { card, cardId, secondTitle, width } = await projectBoard();
  checkpoint();
  await searchAndMove(card, cardId);
  await linksAndRename(card, cardId);
  await journalTasks();
  await journalConflicts();
  checkpoint();
  await spacesAndFolders();
  await archivedSeries();
  checkpoint();
  await searchAndDelete();
  const lastDraft = await sessionPreferences();
  // Give the hosted runner a heartbeat before the restart. Plumb, WebView2
  // and the installer remain blocked throughout every checkpoint.
  checkpoint();
  return { date, lastDraft, secondTitle, importName, width };

  async function workingDay() {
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
    // KakDela tasks.spec.ts: scheduled regular tasks link to an otherwise empty day.
    await expect(panelMeetings).toContainText(meetingTitle);
    await panelMeetings.locator("li").filter({ hasText: meetingTitle }).getByRole("button").click();
    await menu("Добавить заметку").click();
    await expect(title).toHaveValue(new RegExp(meetingTitle));
    const work = "Подготовить первый экран";
    await typeTask(work);
    await shot("note-editor");
    await button("Действия задачи", editor).click();
    await shot("task-context-menu");
    await menu("Запланировать").click();
    await shot("task-dialog");
    await button("Завтра", schedule).click();
    await button("Запланировать", schedule).click();
    await expect(schedule).toBeHidden();
    const workNote = async () => (await read()).notes.find((n) => n.title.startsWith(meetingTitle));
    await expect.poll(async () => (await workNote())?.checklist[0]?.plannedDate).toBe("2026-10-20");
    const workId = (await workNote()).checklist[0].id;
    await section("Задачи");
    const filters = page.getByRole("navigation", { name: "Фильтры задач" });
    const workRow = page.locator('[data-task-id="' + workId + '"]');
    await expect(workRow).toContainText(work);
    for (const [name, count] of [
      ["Из заметок", 1],
      ["Просроченные", 0],
      ["Предстоящие", 3],
      ["Все", 3],
    ]) {
      await link(name, filters).click();
      await expect(link(name, filters)).toHaveAttribute("aria-current", "page");
      await expect(page.locator("[data-task-id]")).toHaveCount(count);
      if (count) await expect(workRow).toBeVisible();
    }
    await section("Заметки");
    await day("2026-10-20").click();
    const linkedTasks = page.getByRole("region", { name: "Задачи из заметок на этот день" });
    await expect(link(work, linkedTasks)).toBeVisible();
    expect((await read()).notes.some((n) => n.day === "2026-10-20")).toBe(false);
    await linkedTasks.getByRole("checkbox").click();
    await expect.poll(async () => (await workNote()).markdown).toContain("[x] " + work);
    await expect(linkedTasks).toBeHidden();
    await day(date).click();
    await panelMeetings.locator(".journal-meeting-link").filter({ hasText: meetingTitle }).click();
    await expect(editor.getByRole("checkbox")).toBeChecked();
    const savedWork = await workNote();
    return (await read()).meetingNotes.find((m) => m.noteId === savedWork.id).eventId;
  }

  async function calendars() {
    await section("Встречи");
    await expect(button("Новая встреча")).toBeEnabled();
    await shot("meetings");
    const calName = "Офис " + randomUUID().slice(0, 6);
    const context = page.locator("[data-context=meetings]");
    await button("Создать календарь", context).click();
    await form.getByLabel("Название календаря").fill(calName);
    await form.getByRole("combobox", { name: "Цвет" }).click();
    await page.getByRole("option", { name: "Красный", exact: true }).click();
    await form.locator("#calendar-description").fill("Внутренние встречи");
    await button("Создать календарь", form).click();
    await expect(button("Создать календарь", context)).toBeFocused();
    await expect.poll(async () => (await read()).calendars.find((c) => c.name === calName)?.color).toBe("red");
    await button("Настройки календаря " + calName).click();
    await expect(form.locator("#calendar-description")).toHaveValue("Внутренние встречи");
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
    const importFile = async (content) => {
      // Use WebView2's disk-backed file handoff and a single-use native ticket.
      const source = join(scratch, randomUUID() + ".ics");
      const box = await page.locator('[aria-label="Область загрузки календаря"]').boundingBox();
      const session = await page.context().newCDPSession(page);
      writeFileSync(source, content, { flag: "wx" });
      try {
        for (const type of ["dragEnter", "dragOver", "drop"]) {
          await session.send("Input.dispatchDragEvent", {
            type,
            x: box.x + 20,
            y: box.y + 10,
            data: { items: [], files: [source], dragOperationsMask: 1 },
          });
        }
        if (content === "broken")
          await expect(page.getByRole("alert")).toContainText("Не удалось подготовить календарь");
        else await form.getByLabel("Название календаря").fill(importName);
      } finally {
        await session.detach();
        unlinkSync(source);
      }
    };
    await button("Добавить подключённый календарь").click();
    await page.getByRole("menuitem", { name: "Импортировать календарь" }).click();
    await importFile("broken");
    await expect(page.getByRole("alert")).toContainText("Не удалось подготовить календарь");
    const source =
      "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:local-smoke-01\r\nDTSTART;VALUE=DATE:20261020\r\nDTEND;VALUE=DATE:20261021\r\nSUMMARY:День проекта\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    await importFile(source);
    await button("Импортировать события").click();
    await expect
      .poll(async () => (await read()).events.find((e) => e.title === "День проекта")?.end)
      .toBe("2026-10-21");
    await visibility.click();
    await expect(visibility).not.toBeChecked();
    await visibility.click();
    await button("Добавить подключённый календарь").click();
    await page.getByRole("menuitem", { name: "Импортировать календарь" }).click();
    await importFile(source);
    await page.locator("#calendar-import-target").click();
    await page.getByRole("option", { name: importName }).click();
    await expect(form.getByRole("alert")).toContainText("Дубликатов: 1");
    await expect(button("Импортировать события")).toBeDisabled();
    await button("Отменить").click();

    for (const name of ["День", "Месяц", "Расписание", "Неделя"]) {
      await view.click();
      await option(name).click();
      await expect(view).toContainText(name);
      await expect(page.locator("[data-meeting-id]").filter({ hasText: meetingTitle }).first()).toBeVisible();
      if (name === "Расписание") {
        const zone = page.getByRole("button", { name: /^Часовой пояс:/ });
        await zone.click();
        await page.getByPlaceholder("Найти часовой пояс…").fill("UTC");
        await page.locator('[cmdk-item][data-value="UTC"]').click();
        await expect(zone).toContainText("UTC");
        await expect(page.locator("[data-meeting-id]").filter({ hasText: meetingTitle }).first()).toContainText(
          "08:00",
        );
        await shot("agenda");
        // The schedule is in UTC, the card and the editor retain the authored zone.
        const row = page.locator("[data-meeting-id]").filter({ hasText: meetingTitle }).first();
        await row.click();
        const card = page.locator("[data-meeting-overlay]");
        await expect(card).toContainText("11:00–11:30");
        await expect(card).toContainText("UTC+3");
        await page.keyboard.press("Escape");
        await expect(row).toBeFocused();
        await zone.click();
        await page.getByPlaceholder("Найти часовой пояс…").fill("Москва");
        await page.locator('[cmdk-item][data-value="Europe/Moscow"]').click();
      }
    }
    await button("Новая встреча").click();
    await page.locator("#meeting-title").fill("День команды");
    await page.getByRole("checkbox", { name: "Весь день" }).click();
    await button("Создать встречу").click();
    const allDay = page.locator("[data-meeting-id]").filter({ hasText: "День команды" });
    await allDay.first().click();
    await button("Редактировать", page.locator("[data-meeting-overlay]")).click();
    await page.locator("#meeting-title").fill("День отдела");
    await button("Сохранить").click();
    await expect
      .poll(async () => (await read()).events.find((e) => e.title === "День отдела"))
      .toMatchObject({ allDay: true, start: date, end: "2026-10-20" });
    const updatedDetail = page.locator("[data-meeting-overlay]");
    await expect(updatedDetail).toContainText("День отдела");
    await button("Закрыть карточку встречи", updatedDetail).click();
    await expect(updatedDetail).toBeHidden();
  }

  async function meetingSeries(linkedMeetingId) {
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
    await section("Заметки");
    await day(date).click();
    const seriesRow = panelMeetings.locator("li").filter({ hasText: eventName });
    await expect(seriesRow).toBeVisible();
    await expect(seriesRow.getByLabel("Повторяется")).toBeVisible();
    await button("Свернуть встречи").click();
    await day("2026-10-20").click();
    await expect(button("Развернуть встречи")).toBeVisible();
    await page.reload();
    await expect(button("Развернуть встречи")).toBeVisible();
    await button("Развернуть встречи").click();
    await expect(seriesRow.getByLabel("Повторяется")).toBeVisible();
    await section("Встречи");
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
    expect(linked.eventId).toBe((await read()).meetingNotes.find((m) => m.eventId !== linkedMeetingId).eventId);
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
  }

  async function templates() {
    await section("Заметки");
    await link("Шаблоны").click();
    await expect(page.locator(".regular-notes-page h1")).toHaveText("Шаблоны");
    await shot("templates");
    await button("Новая заметка", page.locator(".regular-notes-page-header")).click();
    const template = page.locator(".regular-note-title-textarea");
    await expect(template).toBeFocused();
    const templateName = "Шаблон " + randomUUID().slice(0, 5);
    await template.fill(templateName);
    const templateBody = "Рассылка отчёта";
    await typeTask(templateBody);
    await button("Действия задачи", editor).click();
    await menu("Запланировать").click();
    await expect(button("Запланировать", schedule)).toBeDisabled();
    await expect(schedule).toContainText("Задачи архива и шаблонов не участвуют в планировании");
    await button("Закрыть", schedule).first().click();
    await button("Действия задачи", editor).click();
    await menu("Отменить задачу").click();
    await button("Отменить задачу", form).click();
    await expect
      .poll(async () => (await read()).notes.find((n) => n.title === templateName)?.markdown)
      .toContain("[-] " + templateBody);
    await editor.getByRole("checkbox").click();
    await expect
      .poll(async () => (await read()).notes.find((n) => n.title === templateName)?.markdown)
      .toContain("[ ] " + templateBody);
    await section("Задачи");
    await expect.poll(async () => (await read()).notes.filter((n) => n.area === "templates").length).toBeGreaterThan(0);
    await section("Заметки");
    await page.keyboard.press("Control+n");
    await expect(title).toBeFocused();
    await title.fill("Протокол дня");
    const pickTemplate = async () => {
      await button("Действия заметки").click();
      await menu("Шаблоны").click();
      await menu(templateName).click();
    };
    await pickTemplate();
    await expect(editor).toContainText(templateBody);
    await expect(editor).not.toContainText(templateName);
    await expect(page.getByRole("dialog", { name: "Применить шаблон" })).toBeHidden();
    await editor.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(" за неделю");
    await link(idea).click();
    await link("Протокол дня").click();
    await expect(editor).toContainText(templateBody + " за неделю");
    const saved = (await read()).notes;
    expect(saved.find((n) => n.title === "Протокол дня").checklist[0].id).not.toBe(
      saved.find((n) => n.title === templateName).checklist[0].id,
    );
    await link(idea).click();
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("Последний блок");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Home");
    await pickTemplate();
    await button("Вставить в позицию курсора", form).click();
    await expect(editor).toContainText(templateBody);
    const inserted = await editor.innerText();
    expect(inserted.indexOf("Записать следующий шаг.")).toBeGreaterThanOrEqual(0);
    expect(inserted.indexOf("Записать следующий шаг.")).toBeLessThan(inserted.indexOf(templateBody));
    expect(inserted.indexOf(templateBody)).toBeLessThan(inserted.indexOf("Последний блок"));
    await page.keyboard.press("Control+z");
    await expect(editor).not.toContainText(templateBody);
    await expect(editor).toContainText("Последний блок");
    await pickTemplate();
    await button("Заменить текст", form).click();
    await expect(editor).not.toContainText("Последний блок");
    await expect(editor).toContainText(templateBody);
  }

  async function projectBoard() {
    await createFolder("Отдельная доска", true);
    await expect(page.locator(".kanban-column")).toHaveCount(3);
    await createFolder("Планы");
    await link("Планы").click();
    await page.locator(".folder-toolbar").getByLabel("Доска", { exact: true }).click();
    await expect(page.locator(".kanban-column")).toHaveCount(3);
    const folderControls = page.locator(".folder-toolbar");
    await folderControls.getByLabel("Список", { exact: true }).click();
    await expect(page.locator(".kanban-column")).toHaveCount(0);
    await folderControls.getByLabel("Доска", { exact: true }).click();
    await expect(page.locator(".kanban-column")).toHaveCount(3);
    await button("Колонка", folderControls).click();
    const newColumn = page.getByLabel("Название новой колонки");
    await newColumn.fill("Согласование");
    await newColumn.press("Enter");
    await button("Действия с колонкой «Согласование»").click();
    await menu("Переименовать").click();
    const columnName = page.getByRole("textbox", { name: "Название колонки", exact: true });
    await columnName.fill("Ревью");
    await columnName.press("Enter");
    await button("Действия с колонкой «Ревью»").click();
    await menu("Сдвинуть влево").click();
    await expect(page.locator(".kanban-column").nth(2)).toContainText("Ревью");
    await button("Действия с колонкой «Ревью»").click();
    await menu("Удалить колонку").click();
    await button("Удалить колонку", page.getByRole("alertdialog")).click();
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
    await expect(tile).toHaveAttribute("data-kanban-card-id", /^[a-f0-9-]{36}$/);
    const cardId = await tile.getAttribute("data-kanban-card-id");
    const secondTitle = "Следующий шаг";
    await first.locator(".kanban-add-card").click();
    await first.locator("form input").fill(secondTitle);
    await first.locator("form input").press("Enter");
    await button("Действия с заметкой «" + secondTitle + "»", first).click();
    await menu("Выше").click();
    await expect(first.locator(".kanban-card").first()).toContainText(secondTitle);
    await tile.locator(".kanban-card-note-open").click();
    const resize = page.getByRole("separator", { name: "Ширина панели заметки" });
    const before = Number(await resize.getAttribute("aria-valuenow"));
    await resize.press("ArrowLeft");
    await expect(resize).toHaveAttribute("aria-valuenow", String(Math.min(before + 24, 620)));
    await expect(page.locator(".folder-side-peek .ProseMirror")).toBeVisible();
    await page.locator(".folder-side-peek .ProseMirror").click();
    await page.keyboard.insertText("Текст проверки #проект");
    await button("Закрыть", page.locator(".folder-side-peek-toolbar")).click();
    await expect(page.locator(".folder-side-peek")).toHaveCount(0);
    await expect.poll(async () => (await read()).notes.find((n) => n.title === card)?.markdown).toContain("#проект");
    await button("Фильтры", folderControls).click();
    await page.getByRole("checkbox", { name: "#проект" }).click();
    await page.keyboard.press("Escape");
    await expect(tile).toBeVisible();
    await expect(first.locator(".kanban-card")).toHaveCount(1);
    await button("Удалить фильтр #проект").click();
    await expect(first.locator(".kanban-card")).toHaveCount(2);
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
    return { card, cardId, secondTitle, width: Math.min(before + 24, 620) };
  }

  async function searchAndMove(card, cardId) {
    // Allow dnd-kit to detach its post-drop click suppression.
    await page.waitForTimeout(100);
    await button("Открыть поиск").click();
    await expect(input).toBeFocused();
    await input.fill("#про");
    await button("#проект", sidebar).click();
    await expect(sidebar.locator(".note-search-result").filter({ hasText: card })).toBeVisible();
    await input.fill("Текст проверки");
    await expect(sidebar.locator(".note-search-result mark")).toContainText("Текст проверки");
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
    const smart = page.locator(".regular-notes-page");
    await actionsFolder(name, smart).click();
    await menu("Переместить…").click();
    await page.locator("#move-destination").click();
    await option("Без папки").click();
    await button("Переместить", form).click();
    await expect(link(card)).toBeVisible();
    expect((await read()).notes.find((n) => n.id === cardId)).toMatchObject({ title: card, area: "notes" });
    await page.keyboard.press("Control+f");
    await input.fill(card);
    await expect(sidebar.locator(".note-search-location")).toContainText(name);
    await sidebar.locator(".note-search-result").filter({ hasText: card }).click();
    await expect(title).toHaveValue(card);
    await button("Закрыть поиск", sidebar).click();
    await link("Недавнее").click();
    await link(card, smart).click();
    await expect(editor).toContainText("Текст проверки");
  }

  async function linksAndRename(card, cardId) {
    // Bind a target using the actual wiki picker. Follow both directions after a rename.
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(" [[" + idea);
    const suggestions = page.getByRole("listbox", { name: "Связать с заметкой" });
    await suggestions.getByRole("option").filter({ hasText: idea }).first().click();
    const wiki = editor.locator("[data-kakdela-wiki]");
    await expect(wiki).toHaveAttribute("data-kakdela-resolved", "true");
    await expect
      .poll(async () => (await read()).notes.find((n) => n.id === cardId).wikiBindings[0]?.targetId)
      .toBe(ideaId);
    await wiki.click();
    await expect(title).toHaveValue(idea);
    const renamed = "План на неделю";
    await title.fill(renamed);
    const connections = async () => {
      await button("Действия заметки").click();
      await menu("Связи").click();
    };
    await expect
      .poll(async () => (await read()).notes.find((n) => n.id === cardId).markdown)
      .toContain("[[" + renamed + "]]");
    await connections();
    await button(card, form).click();
    await expect(wiki).toHaveText("[[" + renamed + "]]");
    await connections();
    await button(renamed, form).click();
    await expect(title).toHaveValue(renamed);

    const changeSpace = async (target) => {
      await sidebar.getByRole("button", { name: /^Пространство:/ }).click();
      await menu(target).click();
      await expect(button("Пространство: " + target, sidebar)).toBeVisible();
    };
    const transferTarget = async (to) => {
      await button("Действия с заметкой «" + renamed + "»", sidebar).click();
      await menu("Переместить…").click();
      await page.locator("#move-space").click();
      await option(to).click();
      await button("Переместить", form).click();
      await expect(form).toBeHidden();
      await expect(link(renamed)).toHaveCount(0);
    };
    const boundSource = async () => (await read()).notes.find((n) => n.id === cardId);
    const together = await boundSource();
    await transferTarget(otherName);
    const separated = await boundSource();
    expect(separated.wikiBindings[0].targetId).not.toBe(ideaId);
    expect(separated.markdown).toBe(together.markdown);
    await link(card).click();
    await expect(wiki).toHaveText("[[" + renamed + "]]");
    await expect(wiki).toHaveAttribute("data-kakdela-resolved", "false");
    await wiki.click();
    await expect(page.locator(".notice")).toContainText("Заметка по этой ссылке не найдена");
    await expect(title).toHaveValue(card);
    await button("Закрыть", page.locator(".notice")).click();
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("Проверка изоляции");
    await expect.poll(async () => (await boundSource()).markdown).toContain("Проверка изоляции");
    expect((await boundSource()).wikiBindings).toEqual(separated.wikiBindings);
    await changeSpace(otherName);
    await expect(link(card)).toHaveCount(0);
    await link(renamed).click();
    await connections();
    await expect(form.getByLabel("Обратные ссылки")).not.toContainText(card);
    await button("Закрыть", form).first().click();
    await transferTarget(workspaces[0].name);
    await changeSpace(workspaces[0].name);
    await link(card).click();
    await expect(wiki).toHaveAttribute("data-kakdela-resolved", "true");
    expect((await boundSource()).wikiBindings).toEqual(together.wikiBindings);
    // Undo must render against current availability, even if the mark was absent during deletion.
    await editor.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("Временная правка");
    await expect.poll(async () => (await boundSource()).markdown.trim()).toBe("Временная правка");
    await button("Действия с заметкой «" + renamed + "»", sidebar).click();
    await menu("Удалить").click();
    await button("Удалить", alert).click();
    await expect(link(renamed)).toHaveCount(0);
    await editor.click();
    await page.keyboard.press("Control+z");
    await expect(wiki).toHaveText("[[" + renamed + "]]");
    await expect(wiki).toHaveAttribute("data-kakdela-resolved", "false");
    await link("Корзина").click();
    await button("Восстановить").click();
    await link(card).click();
    await expect(wiki).toHaveAttribute("data-kakdela-resolved", "true");
  }

  async function journalTasks() {
    await section("Задачи");
    const task = page.locator("[data-task-id]").filter({ hasText: "Проверить план проекта" });
    const taskId = await task.getAttribute("data-task-id");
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
    await button("Удалить", alert).click();
    await expect.poll(async () => (await read()).notes.some((n) => n.day === "2026-10-20" && !!n.deletedAt)).toBe(true);
    await link("Корзина").click();
    await button("Восстановить").click();
    await expect.poll(async () => (await read()).notes.some((n) => n.day === "2026-10-20" && !n.deletedAt)).toBe(true);
    await section("Задачи");
    await expect(task).toHaveAttribute("data-task-id", taskId);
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

    await section("Задачи");
    const closed = page.getByRole("checkbox", { name: "Показать завершённые и отменённые" });
    await closed.click();
    const original = page.locator('[data-task-id="' + taskId + '"]');
    await original.getByRole("checkbox").click();
    await expect(original).toHaveAttribute("data-task-status", "SCHEDULED");
    await original.getByRole("checkbox").click();
    await expect(original).toHaveAttribute("data-task-status", "DONE");
    await expect(task).toHaveCount(2);
    await closed.click();
    await expect(task).toHaveCount(1);
    await section("Заметки");
  }

  async function journalConflicts() {
    // A journal conflict must keep both versions on cancel and preserve bindings on append.
    const conflictDay = day("2026-10-21");
    await conflictDay.click();
    const savedNext = (await read()).notes.find((n) => n.day === "2026-10-21");
    await conflictDay.click({ button: "right" });
    await menu("Удалить заметку").click();
    await button("Удалить", alert).click();
    await expect(editor).not.toContainText("Проверить план проекта");
    await editor.click();
    await page.keyboard.insertText("Текущая запись");
    await link("Корзина").click();
    await button("Восстановить").click();
    await button("Отмена", alert).click();
    await expect(button("Восстановить")).toBeVisible();
    const currentNext = async () => (await read()).notes.find((n) => n.day === "2026-10-21" && !n.deletedAt);
    const beforeAppend = await currentNext();
    await button("Восстановить").click();
    await button("Добавить текст в конец", alert).click();
    await expect
      .poll(async () => (await currentNext()).markdown)
      .toBe(beforeAppend.markdown + "\n\n" + savedNext.markdown);
    expect((await currentNext()).checklist).toEqual(savedNext.checklist);
    await conflictDay.click();
    await expect(editor).toContainText("Текущая запись");
    await expect(editor).toContainText("Проверить план проекта");
    const merged = await currentNext();
    await conflictDay.click({ button: "right" });
    await menu("Удалить заметку").click();
    await button("Удалить", alert).click();
    await expect(editor).not.toContainText("Текущая запись");
    await editor.click();
    await page.keyboard.insertText("Временная версия");
    await link("Корзина").click();
    await button("Восстановить").click();
    await button("Заменить существующую", alert).click();
    await expect.poll(async () => (await currentNext()).markdown).toBe(merged.markdown);
    expect((await currentNext()).checklist).toEqual(merged.checklist);
  }

  async function spacesAndFolders() {
    await section("Настройки");
    const settings = page.getByRole("dialog", { name: "Настройки", exact: true });
    await button("Встречи", settings).click();
    await settings.locator("#meeting-folder").click();
    await page.getByRole("combobox", { name: "Поиск папок" }).fill("Нет такой папки");
    await page.keyboard.press("Tab");
    await expect(button("Новая папка…")).toBeFocused();
    await page.keyboard.press("Enter");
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
    await createFolder("Для переноса");
    await button("Новая папка", sidebar).click();
    await form.getByRole("textbox").fill("ДЛЯ ПЕРЕНОСА");
    await button("Создать", form).click();
    await expect(form.getByRole("alert")).toContainText("уже есть");
    await expect(form.getByRole("textbox")).toHaveValue("ДЛЯ ПЕРЕНОСА");
    await button("Отмена", form).click();
    await actionsFolder("Для переноса").click();
    await menu("Переименовать").click();
    await form.getByRole("textbox").fill("Библиотека");
    await button("Сохранить", form).click();
    const levels = ["Библиотека", "Документы", "Встречи проекта", "Решения", "Апрель"];
    for (const [index, level] of levels.entries()) {
      if (!index) continue;
      await actionsFolder(levels[index - 1]).click();
      await menu("Новая папка").click();
      await form.getByRole("textbox").fill("   ");
      await expect(button("Создать", form)).toBeDisabled();
      await form.getByRole("textbox").fill(level);
      await button("Создать", form).click();
      await expect(link(level)).toBeVisible();
    }
    await actionsFolder(levels[0]).click();
    await menu("Переместить…").click();
    await page.locator("#move-destination").click();
    await expect(page.getByRole("option", { name: /Апрель/ })).toBeDisabled();
    await page.keyboard.press("Escape");
    await button("Отмена", form).click();
    await actionsFolder("Апрель").click();
    await menu("Новая заметка").click();
    await expect(title).toBeFocused();
    await expect(link("Без названия")).toBeVisible();
    const movedTitle = "Материал для передачи";
    await title.fill(movedTitle);
    await typeTask("Отправить смету");
    await link("Апрель").click();
    const transfer = async (trigger) => {
      await trigger.click();
      await menu("Переместить…").click();
      await page.locator("#move-space").click();
      await option(workspaces[0].name).click();
      await button("Переместить", form).click();
      await expect(form).toBeHidden();
    };
    await transfer(actionsFolder("Библиотека"));
    await expect(link("Библиотека")).toHaveCount(0);
    await expect(link(movedTitle)).toHaveCount(0);
    const shipped = (await read()).notes.find((n) => n.title === movedTitle);
    expect(shipped.markdown).toContain("Отправить смету");
    await page.keyboard.press("Control+n");
    await expect(title).toBeFocused();
    await title.fill(movedTitle);
    await editor.click();
    await page.keyboard.insertText("Второй экземпляр");
    await transfer(button("Действия с заметкой «" + movedTitle + "»", sidebar));
    await expect(link(movedTitle)).toHaveCount(0);
    await button("Открыть поиск").click();
    await input.fill(movedTitle);
    await expect(sidebar.locator(".note-search-result")).toHaveCount(2);
    await page.getByLabel("Фильтр по пространству").click();
    await option(spaceName).click();
    await expect(sidebar).toContainText("Ничего не найдено");
    await page.keyboard.press("Escape");
    await section("Задачи");
    await expect(page.locator("[data-task-id]")).toHaveCount(0);
    await section("Заметки");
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
    await expect(link(movedTitle)).toHaveCount(2);
    const rootFolders = sidebar.locator('.regular-note-folder-row[aria-level="1"] [data-tooltip-label]');
    const names = await rootFolders.allTextContents();
    expect(names).toContain("Библиотека");
    expect(names).toEqual(
      [...names].sort((a, b) => a.localeCompare(b, "ru-RU", { numeric: true, sensitivity: "base" })),
    );
    await actionsFolder("Библиотека").click();
    await menu("Удалить").click();
    await expect(alert).toContainText("Корзину");
    await button("Удалить", alert).click();
    await expect(link(movedTitle)).toHaveCount(1);
    await link("Корзина").click();
    await button("Восстановить").click();
    await expect(link(movedTitle)).toHaveCount(2);
    expect((await read()).notes.find((n) => n.id === shipped.id)).toMatchObject({
      folderId: null,
      checklist: shipped.checklist,
    });
  }

  async function archivedSeries() {
    // A pre-existing series must continue after a status edit outside active task views.
    await page.keyboard.press("Control+n");
    await expect(title).toBeFocused();
    const seriesTitle = "Еженедельная сверка";
    await title.fill(seriesTitle);
    await typeTask("Сверить расходы");
    await button("Действия задачи", editor).click();
    await menu("Повторять").click();
    await page.locator("#task-repeat").click();
    await option("Каждую неделю").click();
    await button("Применить", form).click();
    const seriesNote = async () => (await read()).notes.find((n) => n.title === seriesTitle);
    await expect.poll(async () => (await seriesNote())?.checklist[0]?.recurrence?.unit).toBe("WEEK");
    const prior = (await seriesNote()).checklist[0];
    const moveSeries = async (root, destination) => {
      await button("Действия с заметкой «" + seriesTitle + "»", root).click();
      await menu("Переместить…").click();
      await page.locator("#move-destination").click();
      await option(destination).click();
      await button("Переместить", form).click();
      await expect(form).toBeHidden();
    };
    await moveSeries(sidebar, "Умные папки / Архив");
    await expect(link(seriesTitle)).toHaveCount(0);
    await editor.getByRole("checkbox").click();
    await expect(editor.getByRole("checkbox")).toHaveCount(2);
    await section("Задачи");
    await expect(page.locator("[data-task-id]").filter({ hasText: "Сверить расходы" })).toHaveCount(0);
    await section("Заметки");
    await link("Архив").click();
    await moveSeries(page.locator(".regular-notes-page"), "Без папки");
    await expect(link(seriesTitle)).toBeVisible();
    const { checklist: occurrences } = await seriesNote();
    expect(occurrences).toHaveLength(2);
    expect(occurrences[0]).toMatchObject({ id: prior.id, nextId: occurrences[1].id });
    expect(occurrences[1]).toMatchObject({ seriesId: prior.seriesId, plannedDate: "2026-10-26" });
    await section("Задачи");
    await expect(page.locator('[data-task-id="' + occurrences[1].id + '"]')).toContainText("Сверить расходы");
    await section("Заметки");
  }

  async function searchAndDelete() {
    // Permanent delete must invalidate an open search and leave no match on reopen.
    await page.keyboard.press("Control+n");
    await expect(title).toBeFocused();
    const longName = "Маркер удаления " + "сводка ".repeat(24).trim();
    await title.fill(longName);
    await editor.click();
    await page.keyboard.insertText("Поисковый маркер до правки");
    await expect(link(longName)).toBeVisible();
    await link(longName).hover();
    await expect(page.getByRole("tooltip")).toContainText(longName);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("tooltip")).toBeHidden();
    await page.keyboard.press("Control+f");
    await input.fill("Поисковый маркер до правки");
    await expect(sidebar.locator(".note-search-result")).toHaveCount(1);
    await editor.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("Уникальный маркер после правки");
    await expect(sidebar).toContainText("Ничего не найдено");
    await expect(editor).toBeFocused();
    await page.keyboard.insertText(" и паузы");
    await expect
      .poll(async () => (await read()).notes.find((n) => n.title === longName)?.markdown)
      .toContain("после правки и паузы");
    await expect(input).toHaveValue("Поисковый маркер до правки");
    await input.fill("Уникальный маркер после правки");
    await expect(sidebar.locator(".note-search-result")).toHaveCount(1);
    await button("Действия заметки").click();
    await menu("Удалить заметку").click();
    await button("Удалить", alert).click();
    await expect(alert).toBeHidden();
    await expect(sidebar.locator(".note-search-result")).toHaveCount(0);
    if (await input.isVisible()) await button("Закрыть поиск", sidebar).click();
    await link("Корзина").click();
    await button("Удалить окончательно").click();
    await button("Удалить окончательно", alert).click();
    await expect.poll(async () => (await read()).notes.some((n) => n.title === longName)).toBe(false);
  }

  async function sessionPreferences() {
    await day(date).click();
    await page.setViewportSize({ width: 850, height: 700 });
    await sidebar.locator(".rdp-button_next").click();
    await button("Сегодня", sidebar).click();
    await expect(day(date)).toBeVisible();
    const origin = await page.evaluate(() => performance.timeOrigin);
    for (let i = 0; i < 3; i++) {
      await day("2026-10-20").click();
      await day(date).click();
    }
    await expect(editor).toContainText("Подготовить материалы");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    const lastDraft = "Короткая запись";
    const rich = page.locator(".ProseMirror");
    await rich.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(lastDraft);
    for (let round = 0; round < 4; round++) {
      for (const name of ["Встречи", "Задачи", "Заметки"]) {
        const box = await button(name, nav).boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
    }
    await expect(rich).toContainText(lastDraft);
    await expect.poll(async () => (await read()).notes.find((n) => n.day === date)?.markdown).toContain(lastDraft);
    await shot("compact");
    await section("Настройки");
    const dateSwitch = page.locator("#auto-date-links");
    const thumb = dateSwitch.locator('[data-slot="switch-thumb"]');
    await expect(dateSwitch).toBeChecked();
    await expect(dateSwitch).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await shot("settings-light");
    await page.locator("label").filter({ hasText: "Тёмная" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await shot("settings-dark");
    await button("Закрыть", page.getByRole("dialog")).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await shot("dark");
    await page.setViewportSize({ width: 660, height: 480 });
    await expect(logo).toHaveCSS("background-image", /plumb_logo_w\.svg/);
    await button("Открыть навигацию").click();
    const panel = page.getByRole("dialog", { name: "Навигация по Plumb" });
    await expect(panel).toBeVisible();
    await expect(button("Задачи", panel)).toBeVisible();
    await shot("narrow");
    await page.keyboard.press("Escape");
    await expect(button("Открыть навигацию")).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await button("Свернуть встречи").click();
    await section("Встречи");
    await view.click();
    await option("Расписание").click();
    await visibility.click();
    await expect(visibility).not.toBeChecked();
    await section("Заметки");
    await section("Настройки");
    const checkedColor = await dateSwitch.evaluate((node) => getComputedStyle(node).backgroundColor);
    const offset = async () => (await thumb.boundingBox()).x - (await dateSwitch.boundingBox()).x;
    await expect.poll(offset).toBeGreaterThan(10);
    await dateSwitch.click();
    await expect(dateSwitch).not.toBeChecked();
    await expect.poll(offset).toBeLessThan(3);
    await expect(dateSwitch).not.toHaveCSS("background-color", checkedColor);
    await expect(dateSwitch).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const language = page.getByRole("combobox", { name: "Язык", exact: true });
    await language.focus();
    await page.keyboard.press("Enter");
    const languages = page.getByRole("listbox");
    const russian = languages.getByRole("option", { name: "Русский", exact: true });
    await expect(russian).toBeFocused();
    await expect(russian.locator("svg")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(languages).toBeHidden();
    await expect(language).toBeFocused();
    await expect(page.getByRole("dialog", { name: "Настройки" })).toBeVisible();

    // The desktop harness has verified this is the disposable library. Hold a
    // second connection's write lock to exercise a real SQLite settings failure.
    const library = dirname(await ipc(page, "media_root", {}));
    const lock = new DatabaseSync(join(library, "plumb.sqlite3"), { timeout: 1000 });
    try {
      lock.exec("BEGIN IMMEDIATE");
      await language.click();
      await languages.getByRole("option", { name: "English", exact: true }).click();
      await expect(page.locator(".notice")).toContainText("Не удалось открыть локальное хранилище", { timeout: 15000 });
      await expect(page.locator("html")).toHaveAttribute("lang", "ru");
      await expect(language).toHaveText("Русский");
      await expect(language).toBeFocused();
    } finally {
      if (lock.isTransaction) lock.exec("ROLLBACK");
      lock.close();
    }

    await language.click();
    await languages.getByRole("option", { name: "English", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    const englishLanguage = page.getByRole("combobox", { name: "Language", exact: true });
    await expect(englishLanguage).toHaveText("English");
    await expect(englishLanguage).toBeFocused();
    await shot("settings-english");
    await englishLanguage.press("Space");
    const english = languages.getByRole("option", { name: "English", exact: true });
    await expect(english).toBeFocused();
    await expect(english.locator("svg")).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(russian).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await expect(language).toBeFocused();
    await button("Закрыть", page.getByRole("dialog", { name: "Настройки" })).click();

    const draftDuringLanguageChange = "Дополнение перед сменой языка";
    await rich.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(draftDuringLanguageChange);
    await section("Настройки");
    await language.press("Enter");
    await expect(russian).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(english).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(englishLanguage).toBeFocused();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(dateSwitch).not.toBeChecked();
    await button("Close", page.getByRole("dialog", { name: "Settings" })).click();
    await expect(rich).toContainText(draftDuringLanguageChange);
    await expect
      .poll(async () => (await read()).notes.find((n) => n.day === date)?.markdown)
      .toContain(draftDuringLanguageChange);
    await button("Hide sidebar").click();
    await expect(sidebar).toBeHidden();
    await shot("english");
    return draftDuringLanguageChange;
  }
}

// Restart the actual process with the same isolated WebView profile and SQLite library.
export async function reopenWorkspace(page, { date, lastDraft, secondTitle, importName, width }, scratch) {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.clock.setFixedTime(new Date(date + "T09:00:00+03:00"));
  await page.reload();
  const nav = page.locator(".journal-navigation-desktop > nav");
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator(".ProseMirror")).toContainText(lastDraft);
  await expect(button("Expand meetings")).toBeVisible();
  await expect(page.locator("aside.sidebar")).toBeHidden();
  await button("Notes", nav).click();
  await button("Pin sidebar").click();
  await button("Settings", nav).click();
  await expect(page.getByRole("combobox", { name: "Language", exact: true })).toHaveText("English");
  await expect(page.locator("#auto-date-links")).not.toBeChecked();
  await button("Close", page.getByRole("dialog")).click();
  await button("Meetings", nav).click();
  await expect(page.getByRole("combobox", { name: "Calendar view" })).toContainText("Schedule");
  await expect(page.getByRole("checkbox", { name: importName })).not.toBeChecked();
  await button("Notes", nav).click();
  await page.getByRole("link", { name: "Планы", exact: true }).click();
  await expect(page.locator(".kanban-column")).toHaveCount(3);
  const remaining = page.locator(".kanban-column").first().locator(".kanban-card").filter({ hasText: secondTitle });
  await remaining.locator(".kanban-card-note-open").click();
  await expect(page.getByRole("separator", { name: "Note pane width" })).toHaveAttribute(
    "aria-valuenow",
    String(width),
  );
  await expect(page.locator(".folder-side-peek .regular-note-title-textarea")).toHaveValue(secondTitle);
  await page.screenshot({ path: join(scratch, "plumb-reopened.png") });
}
