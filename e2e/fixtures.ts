import { readFile, readdir, unlink } from "node:fs/promises";
import { join, basename, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium, expect, test as base, type Page } from "@playwright/test";
import type { Bootstrap, Mutation, Snapshot } from "../src/model";

const workspaces = new WeakMap<Page, string>();

export function ipc<T>(page: Page, command: string, args: object) {
  return page.evaluate(({ command, args }) => (window as any).__TAURI_INTERNALS__.invoke(command, args), {
    command,
    args,
  }) as Promise<T>;
}
export function mutate(page: Page, mutation: Mutation) {
  return ipc(page, "mutate", { workspace: workspaces.get(page), mutation });
}
export function snapshot(page: Page) {
  return ipc<Snapshot>(page, "snapshot", { workspace: workspaces.get(page) });
}

export async function checkExport(page: Page, note: { id: string; markdown: string }) {
  const downloads = process.env.PLUMB_TEST_DOWNLOADS;
  if (!downloads) {
    test
      .info()
      .annotations.push({ type: "export", description: "Set PLUMB_TEST_DOWNLOADS to verify the exported file" });
    return;
  }
  const existing = await readdir(downloads);
  const filename = await ipc<string>(page, "save_note_markdown", { workspace: workspaces.get(page), id: note.id });
  expect(filename).toBe(basename(filename));
  expect(existing).not.toContain(filename);
  const target = join(downloads, filename);
  expect(await readFile(target)).toEqual(Buffer.from(note.markdown));
  await unlink(target);
}
export async function lookupNote(page: Page, key: string) {
  const note = (await snapshot(page)).notes.find((n) => n.day === key || n.id === key);
  return note;
}
export async function readNote(page: Page, key: string) {
  const note = await lookupNote(page, key);
  if (!note) throw new Error("Missing test note " + key);
  return { ...note, tasks: (note.checklist ?? []).map(({ id }, ordinal) => ({ id, ordinal })) };
}
export function setTheme(page: Page, theme: "light" | "dark") {
  return mutate(page, { kind: "settings", language: "ru", theme });
}
export const today = "2026-08-10";

export const test = base.extend({
  context: async ({}, use) => {
    const endpoint = process.env.PLUMB_AUDIT_ENDPOINT;
    if (!endpoint) throw Error("Run npm run test:desktop -- --editor-audit");
    const browser = await chromium.connectOverCDP(endpoint);
    try {
      await use(browser.contexts()[0]);
    } finally {
      await browser.close();
    }
  },
  page: async ({ context, viewport }, use, info) => {
    const page = context.pages()[0];
    page.setDefaultTimeout(7500);
    const library = process.env.PLUMB_TEST_LIBRARY;
    if (!library) throw Error("The desktop harness must supply the disposable library");
    const root = await ipc<string>(page, "media_root", {});
    expect(resolve(root).toLowerCase()).toBe(resolve(library, "media").toLowerCase());
    expect(await readFile(join(library, ".plumb-smoke-profile"), "utf8")).toBe(
      "Created for the local Plumb installed-app test.\n",
    );
    await page.setViewportSize(viewport ?? { width: 1440, height: 900 });
    const workspace = randomUUID();
    const boot = await ipc<Bootstrap>(page, "bootstrap", { language: "ru" });
    await ipc(page, "mutate", {
      workspace: boot.workspaces[0].id,
      mutation: { kind: "workspace", id: workspace, name: "Audit " + workspace.slice(0, 8) },
    });
    workspaces.set(page, workspace);
    await setTheme(page, "light");
    await page.evaluate((id) => localStorage.setItem("plumb:space", id), workspace);
    await page.clock.install({ time: new Date(today + "T12:00:00") });
    await openDay(page, today);
    try {
      await use(page);
      // Fixtures share a WebView. Reloading it with a pending edit triggers
      // recovery in the next workspace, so verify this test settled first.
      if (info.status === info.expectedStatus) {
        await expect(page.locator(".save-saving, .save-error")).toHaveCount(0);
        await expect
          .poll(() => page.evaluate((id) => localStorage.getItem("plumb:pending:" + id), workspace))
          .toBeNull();
      }
    } finally {
      if (info.status !== info.expectedStatus)
        await page.screenshot({ path: info.outputPath("failure.png") }).catch(() => {});
    }
  },
});
export async function openDay(page: Page, date: string) {
  await page.clock.setSystemTime(new Date(date + "T12:00:00"));
  await page.reload();
  await expect(page.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true");
}
export async function putMarkdownNote(page: Page, day: string, markdown: string) {
  const { notes } = await ipc<Snapshot>(page, "snapshot", { workspace: workspaces.get(page) });
  const previous = notes.find((n) => n.day === day);
  const id = previous?.id ?? randomUUID();
  if (!previous) await mutate(page, { kind: "createNote", id, day, folderId: null });
  await mutate(page, {
    kind: "saveNote",
    id,
    revision: previous?.revision ?? 0,
    title: "",
    markdown,
    tags: [],
    links: [],
  });
  expect((await readNote(page, id)).markdown).toBe(markdown);
}
export async function openFeed(page: Page, mode: "week" | "month") {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDay(page, today);
  if (mode === "week")
    await page.locator(".sidebar .rdp-week_number").filter({ hasText: "33" }).getByRole("link").click();
  else await page.locator(".sidebar-month-title").click();
  await expect(page.locator(".feed-entry").first()).toBeVisible();
  await page.setViewportSize(size);
}
export async function openNote(page: Page, content: string | (() => Promise<string>)) {
  const markdown = typeof content === "string" ? content : await content();
  const id = randomUUID();
  const title = "Audit " + id.slice(0, 8);
  await mutate(page, { kind: "createNote", id, title, day: null, folderId: null });
  await mutate(page, { kind: "saveNote", id, revision: 0, markdown, title, tags: [], links: [] });
  const editor = page.locator(".ProseMirror");
  const read = () => readNote(page, id);
  const reopen = async () => {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await page.locator("aside").getByRole("link", { name: title, exact: true }).click();
    await page.setViewportSize(size);
    await expect(editor).toHaveAttribute("contenteditable", "true");
  };
  await reopen();
  expect((await read()).markdown).toBe(markdown);
  return { editor, read, reopen };
}

export async function importImage(page: Page, cropFixture = false) {
  return page.evaluate(async (cropFixture) => {
    const canvas = document.createElement("canvas");
    canvas.width = cropFixture ? 640 : 240;
    canvas.height = cropFixture ? 360 : 120;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = cropFixture ? "#2563eb80" : "#2563eb";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (cropFixture) {
      ctx.fillStyle = "#ff8000";
      ctx.fillRect(24, 24, 240, 160);
    }
    const data = await new Promise<ArrayBuffer>((resolve) => canvas.toBlob((blob) => resolve(blob!.arrayBuffer())));
    const name = new TextEncoder().encode("blue.png");
    const bytes = new Uint8Array(4 + name.length + data.byteLength);
    new DataView(bytes.buffer).setUint32(0, name.length, true);
    bytes.set(name, 4);
    bytes.set(new Uint8Array(data), 4 + name.length);
    return (window as any).__TAURI_INTERNALS__.invoke("paste_attachment", bytes);
  }, cropFixture);
}

export function silentWav() {
  const samples = 1600;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

export async function importAudio(page: Page) {
  return page.evaluate(async (data) => {
    const name = new TextEncoder().encode("sample.wav");
    const bytes = new Uint8Array(4 + name.length + data.length);
    new DataView(bytes.buffer).setUint32(0, name.length, true);
    bytes.set(name, 4);
    bytes.set(data, 4 + name.length);
    const attachment = await (window as any).__TAURI_INTERNALS__.invoke("paste_attachment", bytes);
    return "/api/audio/" + attachment.id;
  }, Array.from(silentWav()));
}
