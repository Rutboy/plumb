// WebView2, synthetic library, native file dialog and two real process exits.
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { writeFileSync, unlinkSync } from "node:fs";
import { expect } from "@playwright/test";

const calendar = (...events) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...events.map((fields) => "BEGIN:VEVENT\r\n" + fields + "\r\nEND:VEVENT"),
    "END:VCALENDAR",
  ].join("\r\n");
// Before the harness can set the WebView clock, Journal may expand this
// week's Monday on startup. Keep that real slot out of the replay fixture.
const monday = new Date();
monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
const realSlot = monday.toISOString().slice(0, 10).replaceAll("-", "") + "T090000Z";
const series =
  "UID:picker-weekly\r\nSUMMARY:Weekly offline\r\nDTSTART:20231016T090000Z\r\nDURATION:PT1H\r\nRRULE:FREQ=WEEKLY\r\nATTACH:https://example.invalid/never-fetch" +
  (realSlot === "20271018T090000Z" ? "" : "\r\nEXDATE:" + realSlot);
const one = "UID:picker-day\r\nSUMMARY:All day\r\nDTSTART;VALUE=DATE:20271018";
const button = (root, name) => root.getByRole("button", { name, exact: true });
const dialog = (page) => page.locator("[data-calendar-import]");
const nav = (page) => page.locator(".journal-navigation-desktop > nav");

export async function calendarImportSmoke({ run, profile, scratch, ipc, runFile }) {
  const token = randomUUID();
  const title = "Calendar " + token;
  const file = join(scratch, title + ".ics");
  const secondary = randomUUID();
  const otherName = "Shared " + token.slice(0, 8);
  const localTitle = "Edited " + token.slice(0, 8);
  let workspace, originalName, jobId, destination, calendarId, weeklyId, noteId, seriesId;
  const visibility = (page) =>
    page.locator("[data-context=meetings]").getByRole("checkbox", { name: title, exact: true });
  async function switchTo(page, name) {
    await page.getByRole("button", { name: /^Workspace:/ }).click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await expect(button(page, "Workspace: " + name)).toBeVisible();
  }
  const read = (page) => ipc(page, "snapshot", { workspace });
  const job = (page, request) => ipc(page, "calendar_import", { workspace, request });
  async function open(page) {
    await page.clock.setFixedTime(new Date("2027-10-18T10:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 840 });
    await page.reload();
    await button(nav(page), "Meetings").click();
    await button(page, "Add connected calendar").click();
    await page.getByRole("menuitem", { name: "Import calendar" }).click();
  }
  writeFileSync(file, calendar(series, one), { flag: "wx" });
  try {
    await run(
      async (page, pid) => {
        const boot = await ipc(page, "bootstrap", { language: "en" });
        workspace = boot.defaultWorkspaceId;
        originalName = boot.workspaces.find((w) => w.id === workspace).name;
        await ipc(page, "mutate", { workspace, mutation: { kind: "workspace", id: secondary, name: otherName } });
        await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
        await open(page);
        const pick = async (action) => {
          await button(dialog(page), "Choose file").click();
          await runFile(
            "powershell.exe",
            [
              "-NoProfile",
              "-NonInteractive",
              "-File",
              resolve("scripts/calendar-file-dialog.ps1"),
              "-AppId",
              String(pid),
              "-Token",
              token,
              "-Action",
              action,
            ],
            { windowsHide: true, timeout: 18000 },
          );
        };
        await pick("Cancel");
        await expect(button(dialog(page), "Choose file")).toBeVisible();
        expect(await job(page, { kind: "status" })).toBeNull();
        await pick("Open");
        await expect(dialog(page).getByLabel("Calendar name")).toHaveValue(title);
        await expect(dialog(page)).toContainText("2 events");
        const ready = await job(page, { kind: "status" });
        expect(ready).toMatchObject({
          state: "ready",
          summary: { eventCount: 2, seriesCount: 1, warnings: ["UNSUPPORTED_ATTACHMENTS"], range: { unbounded: true } },
        });
        jobId = ready.id;
        expect((await read(page)).calendars.some((c) => c.name === title)).toBe(false);
      },
      profile,
      true,
    );
  } finally {
    unlinkSync(file);
  }
  // The file no longer exists. Restore the preview from the staged document.
  await run(
    async (page) => {
      await open(page);
      await expect(dialog(page).getByLabel("Calendar name")).toHaveValue(title);
      expect((await job(page, { kind: "status" })).id).toBe(jobId);
      destination = { kind: "new", name: title, color: "green", spaceIds: [workspace, secondary] };
      // Terminate exactly between the durable confirmation and publication.
      expect((await job(page, { kind: "confirm", id: jobId, destination })).state).toBe("queued");
      expect((await read(page)).calendars.some((c) => c.name === title)).toBe(false);
    },
    profile,
    true,
  );
  await run(async (page) => {
    await open(page);
    await expect(dialog(page)).toHaveCount(0);
    const weekly = page.locator("[data-meeting-id]").filter({ hasText: "Weekly offline" }).first();
    await expect(weekly).toBeVisible({ timeout: 15000 });
    const receipt = await job(page, { kind: "status", id: jobId });
    expect(receipt).toMatchObject({ state: "completed", result: { added: 2, duplicates: 0, conflicts: 0 } });
    calendarId = receipt.result.calendarId;
    for (const request of [
      { kind: "confirm", id: jobId, destination },
      { kind: "publish", id: jobId },
      { kind: "cancel", id: jobId },
    ]) {
      expect((await job(page, request)).result).toEqual(receipt.result);
    }
    const snapshot = await read(page);
    expect(snapshot.calendars.filter((c) => c.name === title)).toHaveLength(1);
    const meetings = snapshot.events.filter((e) => e.calendarId === calendarId);
    expect(meetings).toHaveLength(2);
    weeklyId = meetings.find((e) => e.title === "Weekly offline").id;
    const imported = page.locator('[data-meeting-id="' + weeklyId + '"]').first();
    await imported.click();
    const card = page.locator("[data-meeting-overlay]");
    await button(card, "Edit").click();
    await card.locator("#meeting-title").fill(localTitle);
    await button(card, "Save").click();
    await expect(card).toContainText(localTitle);
    await button(card, "Create note with audio").click();
    await expect(button(page, "Record")).toBeVisible();
    noteId = (await read(page)).events.find((e) => e.id === weeklyId).noteId;
    expect(noteId).toBeTruthy();
    await button(nav(page), "Meetings").click();
    await expect(imported).toContainText(localTitle);
    await visibility(page).click();
    await expect(imported).toHaveCount(0);
    await switchTo(page, otherName);
    await expect(visibility(page)).toBeChecked();
    await expect(imported).toContainText(localTitle);
    await switchTo(page, originalName);
    await expect(visibility(page)).not.toBeChecked();
    const fresh = randomUUID();
    await job(page, {
      kind: "stage",
      id: fresh,
      filename: "second.ics",
      zone: "UTC",
      body: calendar(
        series,
        one.replace("All day", "Conflicting title"),
        "UID:new\r\nSUMMARY:New local\r\nDTSTART;VALUE=DATE:20271019",
      ),
    });
    await button(page, "Add connected calendar").click();
    await page.getByRole("menuitem", { name: "Import calendar" }).click();
    await dialog(page).locator("#calendar-import-target").click();
    await page.getByRole("option", { name: title, exact: true }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Duplicates: 1. Conflicts: 1.");
    await button(dialog(page), "Import events").click();
    await expect(dialog(page).getByRole("alert")).toContainText("Imported 1 event");
    await dialog(page).locator("button").filter({ hasText: "Close" }).first().click();
    await expect(dialog(page)).toHaveCount(0);
  }, profile);
  await run(async (page) => {
    const snapshot = await read(page);
    expect(snapshot.calendars.filter((c) => c.id === calendarId)).toMatchObject([
      { name: title, color: "green", spaceIds: [workspace, secondary] },
    ]);
    const events = snapshot.events.filter((e) => e.calendarId === calendarId);
    expect(events.map((e) => e.title).sort()).toEqual(["All day", localTitle, "New local"]);
    expect(events.find((e) => e.title === localTitle)).toMatchObject({ id: weeklyId, noteId });
    expect(snapshot.notes.find((n) => n.id === noteId)).toMatchObject({ audioEntryPending: true, markdown: "" });
    await button(nav(page), "Meetings").click();
    await expect(visibility(page)).not.toBeChecked();
    await switchTo(page, otherName);
    await expect(visibility(page)).toBeChecked();
    // Editing the title and creating materials must leave the RFC rule intact.
    seriesId = events.find((e) => e.id === weeklyId).icsSeries;
    expect(seriesId).toBeTruthy();
    await page.clock.setFixedTime(new Date("2027-10-18T10:00:00Z"));
    await page.reload();
    await button(nav(page), "Meetings").click();
    // Reload opens the default workspace, where this calendar was hidden.
    await expect(visibility(page)).not.toBeChecked();
    await visibility(page).click();
    const card = page.locator("[data-meeting-overlay]");
    await page
      .locator('[data-meeting-id="' + weeklyId + '"]')
      .first()
      .click();
    const editRule = async () => {
      await button(card, "Meeting actions").click();
      await page.getByRole("menuitem", { name: "Repeat", exact: true }).click();
      await expect(card.locator("#meeting-repeat")).toContainText("Rule from .ics file");
      await expect(button(card, "Replace rule")).toBeDisabled();
    };
    await editRule();
    await button(card, "Cancel").click();
    expect((await read(page)).events.find((e) => e.id === weeklyId).icsSeries).toBe(seriesId);
    await editRule();
    await card.locator("#meeting-repeat").click();
    await page.getByRole("option", { name: "Daily", exact: true }).click();
    await button(card, "Replace rule").click();
    await expect
      .poll(async () => (await read(page)).series.find((s) => s.id === seriesId)?.definition.rule.unit)
      .toBe("DAY");
    await expect.poll(async () => (await read(page)).events.filter((e) => e.title === localTitle).length).toBe(7);
  }, profile);
  await run(async (page) => {
    const snapshot = await read(page);
    expect(snapshot.series.filter((s) => s.id === seriesId)).toHaveLength(1);
    expect(snapshot.events.find((e) => e.id === weeklyId)).toMatchObject({
      title: localTitle,
      noteId,
      icsSeries: null,
    });
    expect(snapshot.notes.find((n) => n.id === noteId)).toMatchObject({ audioEntryPending: true });
    const slots = snapshot.slots.filter((s) => s.seriesId === seriesId);
    expect(slots.filter((s) => s.slot === "2027-10-18")).toEqual([expect.objectContaining({ eventId: weeklyId })]);
    expect(new Set(slots.map((s) => s.eventId)).size).toBe(slots.length);
    await page.clock.setFixedTime(new Date("2027-10-18T10:00:00Z"));
    await page.reload();
    await button(nav(page), "Meetings").click();
    await expect(page.locator("[data-meeting-id]").filter({ hasText: localTitle })).toHaveCount(7);
    await page
      .locator('[data-meeting-id="' + weeklyId + '"]')
      .first()
      .click();
    const card = page.locator("[data-meeting-overlay]");
    await expect(card).toContainText(localTitle);
    await button(card, "Meeting actions").click();
    await page.getByRole("menuitem", { name: "Repeat", exact: true }).click();
    await expect(card.locator("#meeting-repeat")).toContainText("Daily");
    await button(card, "Cancel").click();
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
  }, profile);
}

// The harness verifies a disposable library before any fixture writes.
// Prepare a synthetic response with the native file parser, then transplant
// only its preview between processes. Never allow a test URL through DNS.
export async function subscriptionSmoke({ run, ipc, profile, library }) {
  const { DatabaseSync } = await import("node:sqlite");
  const token = randomUUID();
  const name = "Offline " + token.slice(0, 8);
  let workspace, cal, event, note;
  const job = (page, request) => ipc(page, "calendar_import", { workspace, request });
  const read = (page) => ipc(page, "snapshot", { workspace });
  const settings = (page) => button(page, "Calendar settings " + name);
  async function meetings(page) {
    await page.clock.setFixedTime(new Date("2027-10-18T10:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 840 });
    await page.reload();
    await button(nav(page), "Meetings").click();
  }
  async function stage(replace) {
    const file = randomUUID(),
      id = randomUUID();
    await run(async (page) => {
      workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
      await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
      await job(page, {
        kind: "stage",
        id: file,
        filename: "example.ics",
        zone: "UTC",
        body: calendar(
          "UID:" +
            token +
            "\r\nSUMMARY:" +
            (replace ? "Revised" : "External") +
            "\r\nDTSTART:20271018T090000Z\r\nDURATION:PT1H",
        ),
      });
      expect((await job(page, { kind: "prepare", id: file })).state).toBe("ready");
    }, profile);
    const db = new DatabaseSync(join(library, "plumb.sqlite3"));
    const preview = db.prepare("SELECT document,summary FROM calendar_imports WHERE id=? AND state='ready'").get(file);
    db.close();
    await run(async (page) => {
      await job(page, { kind: "cancel", id: file });
      const staged = await job(page, {
        kind: "subscribe",
        id,
        zone: "UTC",
        url: "webcal://calendar.invalid/export?key=" + randomUUID(),
        target: cal,
      });
      expect(staged.state).toBe("parsing");
      expect(JSON.stringify(staged).includes("calendar.invalid")).toBe(false);
    }, profile);
    const libraryDb = new DatabaseSync(join(library, "plumb.sqlite3"));
    try {
      expect(
        libraryDb
          .prepare(
            "UPDATE calendar_imports SET state='ready',document=?,summary=? WHERE id=? AND state='parsing' AND source IS NOT NULL",
          )
          .run(preview.document, preview.summary, id).changes,
      ).toBe(1);
    } finally {
      libraryDb.close();
    }
  }
  await stage(false);
  await run(async (page) => {
    await meetings(page);
    await button(page, "Add connected calendar").click();
    await page.getByRole("menuitem", { name: "Add calendar by link" }).click();
    await dialog(page).getByLabel("Calendar name").fill(name);
    await button(dialog(page), "Connect calendar").click();
    await expect(dialog(page)).toHaveCount(0);
    const snapshot = await read(page);
    cal = snapshot.calendars.find((c) => c.name === name).id;
    const external = snapshot.events.find((e) => e.calendarId === cal);
    expect(external.readOnly).toBe(true);
    event = external.id;
    await page
      .locator('[data-meeting-id="' + event + '"]')
      .first()
      .click();
    const card = page.locator("[data-meeting-overlay]");
    await expect(button(card, "Edit")).toHaveCount(0);
    await button(card, "Create note with audio").click();
    await expect(button(page, "Record")).toBeVisible();
    note = (await read(page)).events.find((e) => e.id === event).noteId;
    expect(note).toBeTruthy();
  }, profile);
  await stage(true);
  await run(async (page) => {
    await meetings(page);
    await settings(page).click();
    await button(page, "Change link").click();
    await expect(dialog(page)).toContainText("Linked notes will be preserved.");
    await button(dialog(page), "Replace link").click();
    await expect(dialog(page)).toHaveCount(0);
    expect((await read(page)).events.find((e) => e.id === event)).toMatchObject({
      title: "Revised",
      calendarId: cal,
      noteId: note,
    });
    await settings(page).click();
    await button(page, "Disconnect subscription").click();
    await button(page.getByRole("alertdialog"), "Disconnect subscription").click();
    await expect(settings(page)).toHaveCount(0);
    const snapshot = await read(page);
    expect(snapshot.events.some((e) => e.id === event)).toBe(false);
    expect(snapshot.notes.some((n) => n.id === note)).toBe(true);
    const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: true });
    try {
      await expect.poll(() => db.prepare("SELECT count(*) n FROM ics_credentials").get().n, { timeout: 15000 }).toBe(0);
    } finally {
      db.close();
    }
  }, profile);
}
