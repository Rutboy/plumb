// KakDela meetings-ui / meetings: real FullCalendar, editor and local store.
import { randomUUID } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const navigation = (page) => page.locator(".journal-navigation-desktop > nav");
const overlay = (page) => page.locator("[data-meeting-overlay]");
const date = new Date("2027-10-18T09:00:00+03:00");

export async function meetingsSmoke(page, ipc, scratch) {
  const workspace = (await ipc(page, "bootstrap", { language: "ru" })).defaultWorkspaceId;
  expect(await ipc(page, "calendar_accounts", { workspace, request: { kind: "settings" } })).toEqual({
    integrations: [],
  });
  const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
  const read = () => ipc(page, "snapshot", { workspace });
  await page
    .context()
    .newCDPSession(page)
    .then((session) => session.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Moscow" }));
  const id = randomUUID(),
    title = "План " + id.slice(0, 6);
  const calendarId = (await read()).calendars[0].id;
  // No connected account or outbound traffic. Let the real IPC receipt win
  // admission, then deliver the original create both now and after restart.
  const requestId = randomUUID();
  const intent = {
    requestId,
    revision: randomUUID(),
    calendar: randomUUID(),
    scope: "instance",
    day: "2027-10-18",
    input: {
      requestId,
      title: "Not sent",
      date: "2027-10-18",
      endDate: "2027-10-18",
      startTime: "09:00",
      endTime: "10:00",
      timeZone: "UTC",
    },
  };
  const receipt = await ipc(page, "calendar_accounts", { workspace, request: { kind: "receipt", intent } });
  expect(receipt).toMatchObject({ phase: "failed", problem: "notAccepted" });
  expect(await ipc(page, "calendar_accounts", { workspace, request: { kind: "write", intent } })).toEqual(receipt);
  const extraId = randomUUID(),
    extraTitle = "Решения " + extraId.slice(0, 8);
  await mutate({ kind: "createNote", id: extraId, title: extraTitle });
  await mutate({
    kind: "event",
    event: {
      id,
      calendarId,
      title,
      start: "2027-10-18T07:00:00Z",
      end: "2027-10-18T08:00:00Z",
      timeZone: "Europe/Moscow",
      allDay: false,
      description: "Обзор",
      location: "",
    },
  });
  await page.clock.setFixedTime(date);
  const item = page.locator('[data-meeting-id="' + id + '"]').first();
  const card = overlay(page);
  for (const [language, theme] of [
    ["ru", "light"],
    ["ru", "dark"],
    ["en", "light"],
    ["en", "dark"],
  ]) {
    const ru = language === "ru";
    await mutate({ kind: "settings", language, theme });
    await page.setViewportSize({ width: 1440, height: 840 });
    await page.reload();
    await button(navigation(page), ru ? "Встречи" : "Meetings").click();
    await expect(item).toBeVisible();
    const context = page.locator("[data-context=meetings]");
    await button(navigation(page), ru ? "Настройки" : "Settings").click();
    const settings = page.locator("[data-settings-shell]");
    await button(settings, ru ? "Встречи" : "Meetings").click();
    await expect(settings.locator("#meeting-folder")).toBeVisible();
    await button(settings, ru ? "Подключить Яндекс Календарь" : "Connect Yandex Calendar").click();
    await expect(settings.locator("#calendar-yandex-username")).toBeFocused();
    await button(settings, ru ? "Отмена" : "Cancel").click();
    await expect(settings.locator("#calendar-yandex-connect")).toBeFocused();
    await button(settings, ru ? "Закрыть" : "Close").click();
    await importScreens(page, context, language, theme, scratch);
    await button(context, ru ? "Открыть поиск" : "Open search").click();
    const search = context.locator('input[type="search"]');
    await search.fill("missing-" + id);
    await expect(item).toHaveCount(0);
    await search.fill(title.toLowerCase());
    await expect(item).toBeVisible();
    await search.press("Escape");
    await expect(button(context, ru ? "Открыть поиск" : "Open search")).toBeFocused();
    const bounds = await item.boundingBox();
    // An empty slot in the same week, followed by a drag across two rows.
    const x = bounds.x + bounds.width / 2,
      y = bounds.y + 2 * bounds.height + 5;
    await page.mouse.click(x, y);
    await expect(page.locator("#meeting-start")).toHaveValue("12:00");
    await expect(page.locator("#meeting-end")).toHaveValue("12:30");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + bounds.height, { steps: 15 });
    await page.mouse.up();
    await expect(page.locator("#meeting-start")).toHaveValue("12:00");
    await expect(page.locator("#meeting-end")).toHaveValue("13:15");
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await item.click();
    await expect(card).toContainText(title);
    await page.screenshot({ path: join(scratch, `meeting-card-${language}-${theme}.png`), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(item).toBeFocused();
    for (const width of [1440, 660]) {
      await page.setViewportSize({ width, height: width === 660 ? 480 : 840 });
      const create = button(page, ru ? "Новая встреча" : "New meeting");
      await create.click();
      await expect(page.locator("#meeting-title")).toBeFocused();
      await expect(card).toHaveAttribute("data-slot", width === 660 ? "dialog-content" : "popover-content");
      await page.screenshot({
        path: join(scratch, `meeting-form-${language}-${theme}-${width}.png`),
        animations: "disabled",
      });
      const box = await card.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height + 1);
      await page.keyboard.press("Escape");
      await expect(create).toBeFocused();
    }
  }
  await page.setViewportSize({ width: 1440, height: 840 });
  await item.click();
  await button(card, "Edit").click();
  await button(card, "Add location").click();
  await card.locator("#meeting-location").fill("Room 42");
  await button(card, "Add call link").click();
  await card.locator("#meeting-call-url").fill("http://example.invalid/");
  await expect(button(card, "Save")).toBeDisabled();
  await card.locator("#meeting-call-url").fill("https://example.invalid/meet");
  await button(card, "Add participants").click();
  await card.locator("#meeting-participants").fill("Alex <alex@example.invalid>");
  await card.locator("#meeting-description").fill("Agenda");
  await button(card, "Save").click();
  await expect(card).toContainText("Room 42");
  await expect(card).toContainText("Alex · alex@example.invalid");
  await expect(card.getByRole("link", { name: "Join call" })).toHaveAttribute("href", "https://example.invalid/meet");
  await button(card, "Link note").click();
  await button(card, "Back").click();
  await expect(button(card, "Link note")).toBeFocused();
  await button(card, "Create note with audio").click();
  await expect(button(page, "Record")).toBeVisible();
  const snapshot = await read();
  const noteId = snapshot.events.find((e) => e.id === id).noteId;
  expect(snapshot.notes.find((n) => n.id === noteId)).toMatchObject({ audioEntryPending: true, markdown: "" });
  expect(snapshot.notes.find((n) => n.id === noteId).folderId).toBe(snapshot.meetingFolder);
  return { workspace, id, noteId, title, extraId, extraTitle, intent };
}

export async function reopenMeeting(
  page,
  ipc,
  { workspace, id, noteId, title, extraId, extraTitle, intent },
  scratch,
  wav,
) {
  expect(await ipc(page, "calendar_accounts", { workspace, request: { kind: "write", intent } })).toMatchObject({
    phase: "failed",
    problem: "notAccepted",
  });
  await page
    .context()
    .newCDPSession(page)
    .then((session) => session.send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Moscow" }));
  await page.clock.setFixedTime(date);
  await page.reload();
  const read = () => ipc(page, "snapshot", { workspace });
  const panel = page.getByTestId("calendar-events-panel");
  await panel.locator(".journal-meeting-link").filter({ hasText: title }).click();
  await expect(button(page, "Record")).toBeVisible();
  await button(page, "Audio actions").click();
  await page.getByRole("menuitem", { name: "Delete block" }).click();
  await expect.poll(async () => (await read()).notes.find((n) => n.id === noteId).audioEntryPending).toBe(false);
  await page.locator(".ProseMirror").click();
  await page.keyboard.insertText("Keep this text");
  await button(navigation(page), "Meetings").click();
  const item = page.locator('[data-meeting-id="' + id + '"]').first();
  await item.click();
  const card = overlay(page);
  await button(card, "Add materials").click();
  await page.getByRole("menuitem", { name: "Link note" }).click();
  await expect(card.getByPlaceholder("Find a note…")).toBeFocused();
  await button(card, "Back").click();
  await expect(button(card, "Add materials")).toBeFocused();
  await expect(card).toContainText("Agenda");
  await button(card, "Add materials").click();
  await page.getByRole("menuitem", { name: "Link note" }).click();
  await card.getByPlaceholder("Find a note…").fill(extraTitle);
  await card.getByRole("option", { name: extraTitle }).click();
  await expect(button(card, "Add materials")).toBeFocused();
  const links = async () => (await read()).meetingNotes.filter((m) => m.eventId === id).map((m) => m.noteId);
  await expect.poll(links).toEqual([noteId, extraId]);
  await button(card, "Note actions for " + extraTitle).click();
  await page.getByRole("menuitem", { name: "Unlink note" }).click();
  await expect.poll(links).toEqual([noteId]);
  await expect(button(card, "Note actions for " + extraTitle)).toHaveCount(0);
  expect((await read()).notes.find((n) => n.id === extraId)).toMatchObject({ title: extraTitle, deletedAt: null });
  await card.getByRole("button", { name: /Note actions for/ }).click();
  await page.getByRole("menuitem", { name: "Add audio" }).click();
  await expect(page.locator(".ProseMirror")).toContainText("Keep this text");
  await expect(button(page, "Record")).toBeVisible();
  if (process.env.PLUMB_TEST_RECORD === "1") {
    await button(page, "Record").click();
    await expect(button(page, "Stop recording")).toBeVisible();
    await page.waitForTimeout(600);
    await button(page, "Stop recording").click();
    await expect(page.locator(".ProseMirror audio")).toHaveCount(1);
    await button(navigation(page), "Meetings").click();
    await item.click();
    await card.getByRole("button", { name: /Note actions for/ }).click();
    await page.getByRole("menuitem", { name: "Add audio" }).click();
    await expect(button(page, "Record")).toBeVisible();
    await expect(page.locator(".ProseMirror audio")).toHaveCount(1);
    const note = (await read()).notes.find((n) => n.id === noteId);
    expect(note.markdown).toContain("/api/audio/");
    expect(note.markdown).toContain("Keep this text");
  }

  const target = page.locator(".kakdela-audio-empty");
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const source = join(scratch, id + ".wav");
  const session = await page.context().newCDPSession(page);
  writeFileSync(source, wav, { flag: "wx" });
  try {
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + 25,
        y: box.y + 10,
        data: { items: [], files: [source], dragOperationsMask: 1 },
      });
    }
    const count = process.env.PLUMB_TEST_RECORD === "1" ? 2 : 1;
    await expect(page.locator(".ProseMirror audio")).toHaveCount(count);
    await button(navigation(page), "Meetings").click();
    const note = (await read()).notes.find((n) => n.id === noteId);
    expect(note.markdown.match(/\/api\/audio\//g)).toHaveLength(count);
    expect(note.markdown).toContain("Keep this text");
  } finally {
    await session.detach();
    unlinkSync(source);
  }
}

async function importScreens(page, context, language, theme, scratch) {
  const ru = language === "ru";
  const dialog = page.locator("[data-calendar-import]");
  const open = button(context, ru ? "Добавить подключённый календарь" : "Add connected calendar");
  await open.click();
  await page.getByRole("menuitem", { name: ru ? "Внешний календарь" : "External calendar" }).click();
  const connections = page.getByRole("dialog", { name: ru ? "Подключённые календари" : "Connected calendars" });
  await button(connections, ru ? "Подключить Яндекс Календарь" : "Connect Yandex Calendar").click();
  await expect(connections.locator("#calendar-yandex-password")).toHaveAttribute("type", "password");
  await expect(connections.locator("#calendar-yandex-server")).toHaveCount(0);
  await button(connections, ru ? "Подключить другой CalDAV" : "Connect another CalDAV").click();
  const address = connections.locator("#calendar-caldav-server");
  await address.fill("http://invalid.test");
  await connections.locator("#calendar-caldav-username").fill("fixture");
  await connections.locator("#calendar-caldav-password").fill("fixture");
  await connections.locator("#calendar-caldav-password").press("Enter");
  await expect(connections.getByRole("alert")).toBeVisible();
  await expect(address).toHaveValue("http://invalid.test");
  await expect(connections.locator("#calendar-caldav-password")).toHaveValue("");
  for (const width of [1440, 660]) {
    await page.setViewportSize({ width, height: width === 660 ? 480 : 840 });
    await connections.evaluate((e) => {
      e.scrollTop = 0;
    });
    await page.screenshot({
      path: join(scratch, "dav-" + language + "-" + theme + "-" + width + ".png"),
      animations: "disabled",
    });
    expect(await connections.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await open.click();
  await page.getByRole("menuitem", { name: ru ? "Добавить календарь по ссылке" : "Add calendar by link" }).click();
  const url = dialog.locator("#calendar-subscription-url");
  await expect(url).toBeFocused();
  await url.fill("file:///invalid");
  await url.press("Enter");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(url).toHaveValue("file:///invalid");
  await url.fill("");
  for (const width of [1440, 660]) {
    await page.setViewportSize({ width, height: width === 660 ? 480 : 840 });
    await page.screenshot({
      path: join(scratch, "subscription-" + language + "-" + theme + "-" + width + ".png"),
      animations: "disabled",
    });
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  await open.click();
  await page.getByRole("menuitem", { name: ru ? "Импортировать календарь" : "Import calendar" }).click();

  await expect(dialog.locator(".border-dashed")).toBeVisible();
  const source = join(scratch, randomUUID() + ".ics");
  const session = await page.context().newCDPSession(page);
  writeFileSync(
    source,
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "X-WR-CALNAME:Local 2027",
      "BEGIN:VEVENT",
      "UID:local-smoke",
      "SUMMARY:RFC Smoke",
      "DTSTART:20231016T120000Z",
      "DURATION:PT1H",
      "RRULE:FREQ=WEEKLY",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
    { flag: "wx" },
  );
  try {
    const box = await dialog.locator(".border-dashed").boundingBox();
    for (const type of ["dragEnter", "dragOver", "drop"])
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + 25,
        y: box.y + 25,
        data: { items: [], files: [source], dragOperationsMask: 1 },
      });
    await expect(dialog.locator("input").first()).toHaveValue("Local 2027");
    await expect(dialog).toContainText(ru ? "1 событие" : "1 event");
    for (const width of [1440, 660]) {
      await page.setViewportSize({ width, height: width === 660 ? 480 : 840 });
      await page.screenshot({
        path: join(scratch, "ics-" + language + "-" + theme + "-" + width + ".png"),
        animations: "disabled",
      });
      const bounds = await dialog.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize().height + 1);
      expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    }
    if (!ru && theme === "dark") {
      await button(dialog, "Import events").click();
      await expect(dialog).toHaveCount(0);
      await page.setViewportSize({ width: 1440, height: 840 });
      const imported = page.locator("[data-meeting-id]").filter({ hasText: "RFC Smoke" }).first();
      await expect(imported).toBeVisible({ timeout: 15000 });
      await imported.click();
      await expect(overlay(page)).toContainText("The .ics file defines the recurrence.");
      await page.keyboard.press("Escape");
      await expect(imported).toBeFocused();
    } else {
      await button(dialog, ru ? "Отменить" : "Cancel").click();
    }
    await expect(dialog).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 840 });
  } finally {
    await session.detach();
    unlinkSync(source);
  }
}

// Synthetic account inventory only. The harness verifies a fresh library and its
// resolved native path before any fixture writes. No secret is ever registered.
export async function calendarAccessSmoke({ run, profile, ipc, library, scratch }) {
  const { DatabaseSync } = await import("node:sqlite");
  const calendar = randomUUID(),
    extra = randomUUID(),
    yandex = randomUUID();
  let workspace;
  await run(async (page) => {
    workspace = (await ipc(page, "bootstrap", { language: "ru" })).defaultWorkspaceId;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "ru", theme: "light" } });
  }, profile);
  function betweenRuns(seed) {
    const db = new DatabaseSync(join(library, "plumb.sqlite3"));
    try {
      db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
      seed(db);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }
  betweenRuns((db) => {
    for (const [provider, ids] of [
      ["CALDAV", [calendar, extra]],
      ["YANDEX", [yandex]],
    ]) {
      const account = randomUUID();
      db.prepare(`INSERT INTO dav_accounts(id,provider,account,origin,identity,handle,active,revision,retry)
        VALUES(?,?,?,'https://calendar.example.invalid',?,?,1,?,unixepoch()+86400)`).run(
        account,
        provider,
        provider + "@example.invalid",
        randomUUID(),
        randomUUID(),
        randomUUID(),
      );
      for (const [index, id] of ids.entries()) {
        db.prepare("INSERT INTO calendars(id,workspace_id,name) VALUES(?,?,?)").run(
          id,
          workspace,
          provider + " " + index,
        );
        db.prepare(
          "INSERT INTO dav_calendars(calendar_id,account_id,collection,capabilities,selected) VALUES(?,?,?,'{}',?)",
        ).run(id, account, randomUUID(), index === 0 ? 1 : 0);
      }
    }
    // The first generic save fails. Granting the sibling does not change
    // the failed selection or its revision and makes a retry possible.
    db.exec(`CREATE TRIGGER smoke_chat_failure BEFORE INSERT ON dav_chat_policy
     WHEN (SELECT provider FROM dav_accounts WHERE id=NEW.account_id)='CALDAV'
       AND NOT EXISTS(SELECT 1 FROM dav_chat_policy)
     BEGIN SELECT RAISE(ABORT,'synthetic'); END`);
  });
  const granted = async (page) => {
    const settings = await ipc(page, "calendar_accounts", { workspace, request: { kind: "settings" } });
    return Object.fromEntries(settings.integrations.map((i) => [i.provider, i.chatCalendarIds.sort()]));
  };
  const check = async (page, caldav, ya) =>
    expect.poll(() => granted(page)).toEqual({ CALDAV: [...caldav].sort(), YANDEX: ya });
  const toggle = (page, provider) => page.getByRole("switch", { name: provider });
  const shot = async (page, key) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize().width,
    );
    await page.screenshot({ path: join(scratch, "calendar-access-" + key + ".png"), animations: "disabled" });
  };
  await run(async (page) => {
    await page.setViewportSize({ width: 1440, height: 840 });
    await button(navigation(page), "Настройки").click();
    const settings = page.locator("[data-settings-shell]");
    await button(settings, "Встречи").click();
    const generic = toggle(settings, /Использовать встречи в Чате.*CalDAV/);
    const ya = toggle(settings, /Использовать встречи в Чате.*Яндекс/);
    await expect(generic).toBeEnabled();
    await expect(generic).not.toBeChecked();
    await expect(ya).not.toBeChecked();
    await check(page, [], []);
    await generic.press("Space");
    await expect(settings.getByText("Не удалось сохранить доступ Чата.")).toBeVisible();
    await check(page, [], []);
    await shot(page, "error-ru");
    await ya.press("Space");
    await check(page, [], [yandex]);
    await button(settings, "Повторить").click();
    await check(page, [calendar], [yandex]);
    const second = settings.getByRole("checkbox", { name: "CALDAV 1" });
    await second.click();
    await expect(second).toBeChecked();
    await check(page, [calendar], [yandex]);
    const update = button(settings, "Обновить разрешение");
    await expect(update).toBeEnabled();
    await update.scrollIntoViewIfNeeded();
    await shot(page, "partial-ru");
    await update.press("Enter");
    await check(page, [calendar, extra], [yandex]);
    await second.click();
    await expect(second).not.toBeChecked();
    await check(page, [calendar], [yandex]);
    await second.click();
    await expect(second).toBeChecked();
    await expect(update).toBeVisible();
    await check(page, [calendar], [yandex]);
    await button(settings, "Закрыть").click();
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "dark" } });
  }, profile);
  betweenRuns((db) =>
    db.exec(
      "DROP TRIGGER smoke_chat_failure; UPDATE dav_accounts SET handle=NULL,problem='credentials' WHERE provider='YANDEX'",
    ),
  );
  await run(async (page) => {
    await page.setViewportSize({ width: 1440, height: 840 });
    await button(navigation(page), "Meetings").click();
    const open = button(page.locator("[data-context=meetings]"), "Add connected calendar");
    await open.click();
    await page.getByRole("menuitem", { name: "External calendar" }).click();
    const dialog = page.getByRole("dialog", { name: "Connected calendars" });
    const generic = toggle(dialog, /Use meetings in Chat.*CalDAV/);
    const ya = toggle(dialog, /Use meetings in Chat.*Yandex/);
    await expect(ya).toBeDisabled();
    await expect(ya).not.toBeChecked();
    await expect(dialog.getByText("Reconnect the calendar to enable Chat access.")).toBeVisible();
    await expect(generic).toBeChecked();
    await check(page, [calendar], []);
    await page.setViewportSize({ width: 660, height: 480 });
    const update = button(dialog, "Update permission");
    await update.scrollIntoViewIfNeeded();
    await shot(page, "partial-en-compact");
    await generic.press("Space");
    await check(page, [], []);
    await expect(generic).not.toBeChecked();
    await expect(update).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }, profile);
}
