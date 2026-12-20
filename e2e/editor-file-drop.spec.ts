import { randomUUID } from "node:crypto";
import { expect, type Locator } from "@playwright/test";
import { writeFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test, openNote, snapshot, ipc, importImage, silentWav, mutate } from "./fixtures";
import type { Attachment } from "../src/model";

// Dispatch through the WebView's drag target using real disk-backed File
// objects. Only Plumb can issue the one-use import ticket.
async function dropFiles(target: Locator, entries: [string, Buffer | string][]) {
  const page = target.page();
  const paths = [];
  for (const [name, bytes] of entries) {
    const path = test.info().outputPath(name);
    await writeFile(path, bytes);
    paths.push(path);
  }
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  try {
    for (const type of ["dragEnter", "dragOver", "drop"] as const) {
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        data: { items: [], files: paths, dragOperationsMask: 1 },
      });
    }
  } finally {
    await session.detach();
  }
}

test("Explorer files: one mixed drop imports each member once and keeps the bytes on reopen", async ({ page }) => {
  const image = await importImage(page);
  const dir = await ipc<string>(page, "media_root", {});
  const fixtures: [string, Buffer][] = [
    ["Образец.png", await readFile(join(dir, image.filename))],
    ["Audio.wav", silentWav()],
    ["Документ.pdf", Buffer.from("%PDF-1.7\nSynthetic local PDF")],
  ];
  const { editor, read, reopen } = await openNote(page, "Drop here\n\nTail");
  const before = await read();
  const files = await readdir(dir);
  await dropFiles(editor.locator("p").first(), fixtures);
  await expect.poll(async () => (await read()).markdown.match(/\/api\//g)?.length).toBe(3);
  const saved = await read();
  expect(saved.revision).toBe(before.revision + 1);
  expect(saved.markdown).toContain("Tail");
  const ids = [...saved.markdown.matchAll(/\/api\/(?:images|audio|note-files)\/([a-f0-9-]{36})/g)].map((m) => m[1]);
  expect(new Set(ids).size).toBe(3);
  for (const id of ids) {
    const item = await ipc<Attachment>(page, "attachment_src", { id });
    const expected = fixtures.find(([name]) => name === item.name);
    expect(expected).toBeDefined();
    expect(await readFile(join(dir, item.filename))).toEqual(expected![1]);
  }
  expect((await readdir(dir)).filter((x) => !files.includes(x))).toHaveLength(3);
  await reopen();
  await expect(editor.locator(".editor-note-file-host")).toContainText("Документ.pdf");
  await expect.poll(() => editor.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(240);
  await expect.poll(() => editor.locator("audio").evaluate((el: HTMLAudioElement) => el.readyState)).toBeGreaterThan(0);
  expect(await read()).toEqual(saved);
});

test("Explorer audio target rejects false WAV and accepts a valid retry", async ({ page }) => {
  const { editor, read, reopen } = await openNote(page, "Test audio");
  await editor.locator("p").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await page.locator(".milkdown-slash-menu").getByText("Аудио", { exact: true }).click();
  const empty = editor.locator(".kakdela-audio-empty");
  const dir = await ipc<string>(page, "media_root", {});
  const files = await readdir(dir);
  await dropFiles(empty, [["bad.wav", "Plain text"]]);
  await expect(page.locator(".notice")).toBeVisible();
  await expect(empty).toBeVisible();
  expect(await readdir(dir)).toEqual(files);
  expect((await read()).markdown).not.toContain("/api/audio/");
  await dropFiles(empty, [["valid.wav", silentWav()]]);
  await expect.poll(async () => (await read()).markdown.match(/\/api\/audio\//g)?.length).toBe(1);
  await reopen();
  await expect.poll(() => editor.locator("audio").evaluate((el: HTMLAudioElement) => el.readyState)).toBeGreaterThan(0);
});

test("Explorer calendar target rejects invalid ICS, imports one valid event and no note attachments", async ({
  page,
}) => {
  const dir = await ipc<string>(page, "media_root", {});
  const files = await readdir(dir);
  // New calendars default to the personal workspace in both apps. Use a
  // dedicated local calendar in this test's own workspace.
  const calendarId = randomUUID();
  await mutate(page, { kind: "calendar", id: calendarId, name: "Audit calendar" });
  await page.reload();
  await page.locator(".journal-navigation-desktop > nav").getByRole("button", { name: "Встречи", exact: true }).click();
  await page.getByRole("button", { name: "Импортировать календарь", exact: true }).click();
  const target = page.locator('[aria-label="Область загрузки календаря"]');
  await dropFiles(target, [["invalid.ics", "broken"]]);
  await expect(page.getByRole("alert")).toContainText("Не удалось подготовить календарь");
  const source =
    "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:local-smoke-01\r\nDTSTART;VALUE=DATE:20261020\r\nDTEND;VALUE=DATE:20261021\r\nSUMMARY:День проекта\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
  await dropFiles(target, [["calendar.ics", source]]);
  await page.locator("#calendar-import-target").click();
  await page.getByRole("option", { name: "Audit calendar", exact: true }).click();
  await page.getByRole("button", { name: "Импортировать события", exact: true }).click();
  await expect
    .poll(async () =>
      (await snapshot(page)).events
        .filter((e) => e.calendarId === calendarId && e.title === "День проекта")
        .map((e) => e.end),
    )
    .toEqual(["2026-10-21"]);
  expect(await readdir(dir)).toEqual(files);
});
