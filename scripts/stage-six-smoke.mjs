import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { expect } from "@playwright/test";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const shot = async (page, scratch, name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(scratch, "s6-" + name + ".png") });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};

async function storage(page, ru = false) {
  const dialog = page.locator("[data-settings-shell]");
  await button(page.locator(".journal-navigation-desktop > nav"), ru ? "Настройки" : "Settings").click();
  await button(dialog, ru ? "Хранилище" : "Storage").click();
  await expect(button(dialog, ru ? "Анализировать" : "Analyze")).toBeEnabled();
  return dialog;
}

async function consent(pid, choice) {
  await promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-File", resolve("scripts/smoke-cleanup.ps1"), "-AppId", String(pid), "-Choice", choice],
    { windowsHide: true, timeout: 20000 },
  );
}

export async function localProductSmoke({ run, ipc, scratch, dropMedia, importFixture }) {
  const suffix = randomUUID();
  const profile = join(scratch, "s6-" + suffix);
  const target = join(scratch, "attach-" + suffix + ".txt");
  const bytes = Buffer.alloc(8 * 1024 * 1024, 65);
  const source = "Original " + suffix.slice(0, 5),
    other = "Elsewhere";
  const retained = Buffer.from("Legacy unreferenced content");
  let workspace, orphan, linked, legacy;
  const notes = async (page, id = workspace) => (await ipc(page, "snapshot", { workspace: id })).notes;
  const original = async (page) => (await notes(page)).find((n) => n.title === source);
  const mutate = (page, mutation) => ipc(page, "mutate", { workspace, mutation });
  const second = randomUUID();
  const read = (page) => ipc(page, "storage_report", {});
  await run(async (page) => {
    const boot = await ipc(page, "bootstrap", { language: "en" });
    expect(boot.workspaces).toHaveLength(1);
    workspace = boot.systemWorkspaceId;
    await mutate(page, { kind: "settings", language: "en", theme: "light" });
    await mutate(page, { kind: "workspace", id: second, name: "Project" });
    await mutate(page, { kind: "createNote", id: randomUUID(), title: source });
    await mutate(page, { kind: "createNote", id: randomUUID(), title: other });
    await page.reload();
    await page.setViewportSize({ width: 1150, height: 780 });
    const sidebar = page.locator("aside.sidebar");
    const spaces = sidebar.getByRole("button", { name: /^Workspace:/ });
    const nav = page.locator(".journal-navigation-desktop > nav");
    await button(nav, "Notes").click();
    await spaces.click();
    await page.getByRole("menuitem", { name: "Create workspace" }).click();
    const field = page.locator("#new-space-name");
    await field.fill("  ＰＲＯＪＥＣＴ ");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(button(page.getByRole("dialog"), "Create")).toBeDisabled();
    await shot(page, scratch, "collision");
    await page.keyboard.press("Escape");
    const link = (name) => sidebar.getByRole("link", { name, exact: true });
    await link(source).click();
    const editor = page.locator(".ProseMirror:visible");
    await editor.click();
    await page.keyboard.insertText("before");
    // Delay only delivery of the native drop acknowledgement to this test WebView.
    await page.evaluate(() => {
      const send = window.fetch;
      window.fetch = async (...args) => {
        const response = await send(...args);
        if (String(args[0]).endsWith("/import_drop")) {
          window.fetch = send;
          await new Promise((resolve) => {
            window.finishRead = resolve;
          });
        }
        return response;
      };
    });
    writeFileSync(target, bytes, { flag: "wx" });
    try {
      await dropMedia(page, editor.locator("p").first(), target);
      await page.waitForFunction(() => Boolean(window.finishRead));
      const status = page.getByRole("region", { name: "Media imports" });
      await expect(status).toContainText("Import in progress");
      await link(other).click();
      const title = page.locator(".regular-note-title-textarea:visible");
      await expect(title).toHaveValue(other);
      await link(source).click();
      await expect(title).toHaveValue(source);
      await editor.locator("p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(" concurrent edit");
      await spaces.click();
      await page.getByRole("menuitem", { name: "Project", exact: true }).click();
      await expect(spaces).toHaveAccessibleName("Workspace: Project");
      await expect(status).toBeInViewport();
      await shot(page, scratch, "background");
      await page.evaluate(() => window.finishRead());
      await expect(status).toContainText("File added", { timeout: 20000 });
      await expect.poll(async () => (await original(page))?.markdown).toContain("/api/note-files/");
      const note = await original(page);
      expect(note.markdown).toContain("concurrent edit");
      const links = [...note.markdown.matchAll(/\/api\/note-files\/([a-f0-9-]{36})/g)];
      expect(links).toHaveLength(1);
      linked = await ipc(page, "attachment_src", { id: links[0][1] });
      expect((await notes(page, second)).some((n) => n.markdown.includes(links[0][1]))).toBe(false);
      expect((await notes(page)).find((n) => n.title === other).markdown).toBe("");
      await button(status, "Open note: " + source).click();
      await expect(title).toHaveValue(source);
      await button(status, "Close").click();
    } finally {
      unlinkSync(target);
    }
    orphan = await importFixture(page, "orphan.txt", Buffer.from("Synthetic unreferenced content"));
    legacy = await importFixture(page, "legacy.txt", retained);
    const usage = await read(page);
    expect(usage.partial).toBe(false);
    expect(usage.cleanup.fileCount).toBe(0);
    expect(usage.workspaces.find((s) => s.id === workspace).bytes).toBe(bytes.length);
    await mutate(page, { kind: "settings", language: "ru", theme: "light" });
    await page.reload();
    const dialog = await storage(page, true);
    await shot(page, scratch, "ru");
    await page.setViewportSize({ width: 440, height: 660 });
    await expect(dialog.getByText("Свободно на диске")).toBeVisible();
    await shot(page, scratch, "compact");
    await button(dialog, "Назад").click();
    await expect(button(dialog, "Хранилище")).toBeFocused();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1100, height: 740 });
    await mutate(page, { kind: "settings", language: "en", theme: "dark" });
  }, profile);
  // The runner verified the disposable media root and closed the application.
  // Reproduce a migrated row before the next process takes its opening snapshot.
  const library = process.env.PLUMB_TEST_LIBRARY;
  expect(readFileSync(join(library, ".plumb-smoke-profile"), "utf8")).toBe(
    "Created for the local Plumb installed-app test.\n",
  );
  const db = new DatabaseSync(join(library, "plumb.sqlite3"));
  try {
    expect(
      db.prepare("UPDATE attachments SET sha256=NULL WHERE id=? AND filename=?").run(legacy.id, legacy.filename)
        .changes,
    ).toBe(1);
  } finally {
    db.close();
  }
  await run(async (page, pid) => {
    const root = await ipc(page, "media_root", {});
    const initial = await read(page);
    expect(initial.partial).toBe(false);
    expect(initial.unassignedBytes).toBe(orphan.size + retained.length);
    expect(initial.cleanup.fileCount).toBe(1);
    expect(initial.cleanup.bytes).toBe(orphan.size);
    const dialog = await storage(page);
    await button(dialog, "Analyze").click();
    const remove = button(dialog, "Verify and remove…");
    await expect(remove).toBeEnabled();
    await remove.scrollIntoViewIfNeeded();
    await shot(page, scratch, "dark");
    for (const choice of ["Escape", "Cancel"]) {
      await remove.press("Enter");
      await expect(button(dialog, "Analyze")).toBeDisabled();
      await expect(button(dialog, "Create backup")).toBeDisabled();
      await expect(button(dialog, "General")).toBeDisabled();
      await consent(pid, choice);
      await expect(remove).toBeFocused();
      expect((await read(page)).cleanup.fileCount).toBe(1);
      await button(dialog, "Analyze").click();
      await expect(remove).toBeEnabled();
    }
    await remove.press("Enter");
    await expect(button(dialog, "Analyze")).toBeDisabled();
    await consent(pid, "Remove");
    await expect(dialog.getByText(/Files removed/)).toContainText("· 1");
    const after = await read(page);
    expect(after.cleanup.fileCount).toBe(0);
    expect(after.unassignedBytes).toBe(retained.length);
    expect(initial.categories.media - after.categories.media).toBe(orphan.size);
    expect(readFileSync(join(root, linked.filename)).equals(bytes)).toBe(true);
    expect((await original(page)).markdown).toContain("concurrent edit");
    await page.keyboard.press("Escape");
  }, profile);
  await run(async (page) => {
    expect((await read(page)).cleanup.fileCount).toBe(0);
    const savedLegacy = await ipc(page, "attachment_src", { id: legacy.id });
    expect(readFileSync(join(await ipc(page, "media_root", {}), savedLegacy.filename)).equals(retained)).toBe(true);
    expect((await original(page)).markdown).toContain("/api/note-files/");
    expect(readFileSync(join(await ipc(page, "media_root", {}), linked.filename)).equals(bytes)).toBe(true);
    await button(page.locator(".journal-navigation-desktop > nav"), "Notes").click();
    const link = (name) => page.locator("aside.sidebar").getByRole("link", { name, exact: true });
    await link(other).click();
    const editor = page.locator(".ProseMirror:visible");
    const status = page.getByRole("region", { name: "Media imports" });
    async function paste(mode) {
      await editor.click();
      await editor.evaluate(async (element, mode) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 12;
        const png = await new Promise((resolve) => canvas.toBlob(resolve));
        const clipboardData = new DataTransfer();
        const file = new File([png], "trial.png", { type: "image/png" });
        const original = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = async function () {
          File.prototype.arrayBuffer = original;
          if (mode === "fail") throw new Error("Synthetic read failure");
          await new Promise((resolve) => {
            window.finishRead = resolve;
          });
          return original.call(this);
        };
        clipboardData.items.add(file);
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      }, mode);
    }
    const otherText = async () => (await notes(page)).find((n) => n.title === other)?.markdown;
    await paste("cancel");
    await button(status, "Cancel").click();
    await page.evaluate(() => window.finishRead());
    await expect(status).toContainText("Import cancelled");
    await button(status, "Close").click();
    expect(await otherText()).toBe("");
    await paste("fail");
    await button(status, "Retry").click();
    await expect(status).toContainText("File added");
    await button(status, "Close").click();
    const previous = await otherText();
    expect(previous.match(/\/api\/images\//g)).toHaveLength(1);
    await paste("trash");
    await expect(status).toContainText("Import in progress");
    await link(source).click();
    await expect(page.locator(".regular-note-title-textarea:visible")).toHaveValue(source);
    const deleted = (await notes(page)).find((n) => n.title === other);
    await mutate(page, { kind: "trashNote", id: deleted.id });
    await page.evaluate(() => window.finishRead());
    await expect(button(status, "Save a copy")).toBeVisible();
    const trash = (await notes(page)).find((n) => n.id === deleted.id);
    expect(trash.deletedAt).toBeTruthy();
    expect(trash.markdown).toBe(previous);
    expect((await original(page)).markdown).not.toContain("/api/images/");
    expect(await notes(page)).toHaveLength(2);
    await button(status, "Save a copy").click();
    await expect(status).toContainText("Draft saved as a copy");
    const saved = await notes(page);
    expect(saved).toHaveLength(3);
    const copy = saved.find((n) => n.id !== deleted.id && n.title !== source);
    expect(copy.markdown.match(/\/api\/images\//g)).toHaveLength(2);
    await expect(page.locator(".regular-note-title-textarea:visible")).toHaveValue(source);
    await button(status, "Close").click();
  }, profile);
}
