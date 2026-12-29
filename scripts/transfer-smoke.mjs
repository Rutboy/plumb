import { expect } from "@playwright/test";
import { join, resolve } from "node:path";
import { readFileSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export async function transferSmoke(run, ipc, scratch, fixture, downloads) {
  expect(downloads).toBeTruthy();
  const profile = join(scratch, "transfer-" + fixture);
  let workspace, other;
  const title = "Transfer " + fixture;
  const source = randomUUID();
  const reimport = process.env.PLUMB_TEST_REIMPORT;
  const read = async (page, ws) => ipc(page, "snapshot", { workspace: ws });
  await run(async (page) => {
    workspace = (await ipc(page, "bootstrap", { language: "en" })).systemWorkspaceId;
    const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
    await mutate({ kind: "settings", language: "en", theme: "light" });
    if (!reimport) {
      await mutate({ kind: "createNote", id: source, title, day: null, folderId: null });
      await mutate({
        kind: "saveNote",
        id: source,
        title,
        revision: 0,
        markdown:
          "# Заголовок\n\n- [x] Done\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n" + "Content Кириллица\n\n".repeat(90),
        tags: [],
        links: [],
      });
    } else expect((await read(page, workspace)).notes).toHaveLength(0);
    await page.reload();
    const button = (name, root = page) => root.getByRole("button", { name, exact: true });
    const nav = page.locator(".journal-navigation-desktop > nav");
    await button("Settings", nav).click();
    const settings = page.locator("[data-settings-shell]");
    await button("Storage", settings).click();
    await button("Import notes", settings).click();
    const area = page.locator("[data-note-import]");
    await area.waitFor();
    async function drop(path) {
      const box = await area.boundingBox();
      const session = await page.context().newCDPSession(page);
      for (const type of ["dragEnter", "dragOver", "drop"]) {
        await session.send("Input.dispatchDragEvent", {
          type,
          x: box.x + 32,
          y: box.y + 30,
          data: { items: [], files: [resolve(path)], dragOperationsMask: 1 },
        });
      }
      await session.detach();
    }
    await drop(reimport || "tests/fixtures/kakdela.zip");
    const dialog = page.getByRole("dialog").last();
    await expect(dialog).toContainText("Notes found · " + (reimport ? 9 : 8));
    await dialog.getByRole("combobox").last().click();
    await page.getByRole("option", { name: "New workspace" }).click();
    await dialog.getByRole("textbox").fill("Study " + fixture);
    await page.screenshot({ path: join(scratch, "transfer-preview.png") });
    await button("Import", dialog).click();
    await expect(dialog).toContainText("Notes created" + (reimport ? 7 : 6));
    await expect(dialog).toContainText("Audio1");
    await expect(dialog).toContainText("Images1");
    await page.screenshot({ path: join(scratch, "transfer-report.png") });
    await button("Done", dialog).click();
    const state = await ipc(page, "bootstrap", { language: "en" });
    expect(state.defaultWorkspaceId).toBe(workspace);
    other = state.workspaces.find((s) => s.name === "Study " + fixture).id;
    const notes = (await read(page, other)).notes;
    const all = [...notes, ...(await read(page, workspace)).notes];
    expect(all).toHaveLength(9);
    expect(all.filter((n) => n.day)).toHaveLength(2);
    expect(all.filter((n) => n.markdown.includes("/api/audio/"))).toHaveLength(6);
    expect(
      notes
        .filter((n) => n.title.startsWith("Один"))
        .map((n) => n.title)
        .sort(),
    ).toEqual(["Один", "Один (2)"]);
    expect(notes.find((n) => n.day).markdown).toBe("День");
    const regular = all.find((n) => n.title === "Друг" && n.markdown.includes("/api/audio/"));
    expect(regular.markdown).toContain("/api/images/");
    expect(regular.markdown).toContain("\\[\\[Друг|ссылка]]");
    expect(regular.wikiBindings).toHaveLength(0);
    if (reimport) {
      expect(all.some((n) => n.title.startsWith("Transfer ") && n.markdown.includes("Заголовок"))).toBe(true);
      console.log("Reimported into empty library", all.length);
      const journal = (await read(page, workspace)).notes.find((n) => n.day);
      await button("Import notes", settings).click();
      await drop("tests/fixtures/transfer-media.zip");
      await expect(dialog).toContainText("Days to append · 1");
      await button("Import", dialog).click();
      await expect(dialog).toContainText("Imported with warnings");
      await expect(dialog).toContainText("Images5");
      await expect(dialog).toContainText("Files2");
      await expect(dialog).toContainText("Skipped1");
      await expect(dialog).toContainText("Damaged file");
      await expect(dialog).toContainText("Missing from selection");
      await expect(dialog).toContainText("Invalid date");
      await page.screenshot({ path: join(scratch, "transfer-partial.png") });
      const { notes: imported } = await read(page, workspace);
      expect(imported.find((n) => n.id === journal.id).markdown).toBe("День\n\n---\n\nAppended");
      const gallery = imported.find((n) => n.title === "Gallery");
      expect(gallery.markdown).toContain("End of gallery");
      const root = await ipc(page, "media_root", {});
      const files = [];
      for (const match of gallery.markdown.matchAll(/\/api\/note-files\/([\da-f-]{36}) "kakdela-file-v1"/g)) {
        const item = await ipc(page, "attachment_src", { id: match[1] });
        expect(item.name).toBe("same.txt");
        files.push(readFileSync(join(root, item.filename)).toString("hex"));
      }
      expect(files).toEqual(["73616d706c6501", "73616d706c6502"]);
      await button("Done", dialog).click();
      const folder = join(scratch, "folder-" + fixture);
      mkdirSync(join(folder, "Nested", "Level"), { recursive: true });
      writeFileSync(join(folder, "Nested", "Level", "One.markdown"), "[[Nested/Target|Alias]]");
      writeFileSync(join(folder, "Nested", "Target.txt"), "Target");
      await button("Import notes", settings).click();
      await drop(folder);
      await expect(dialog).toContainText("Notes found · 2");
      await button("Import", dialog).click();
      await expect(dialog).toContainText("Folders created2");
      const moved = await read(page, workspace);
      expect(moved.notes.find((n) => n.title === "One").wikiBindings[0].targetId).toBe(
        moved.notes.find((n) => n.title === "Target").id,
      );
      console.log("Verified Journal append, partial report, 5 image formats, two same-name files and Markdown folder");
      await button("Done", dialog).click();
      await button("Close", settings).click();
      await page.evaluate((id) => {
        const a = document.createElement("a");
        a.href = "/notes/" + id;
        document.body.append(a);
        a.click();
        a.remove();
      }, gallery.id);
      const images = page.locator(".ProseMirror img");
      await expect
        .poll(() => images.evaluateAll((list) => list.filter((img) => img.naturalWidth === 80).length))
        .toBe(5);
      await button("Note actions").click();
      await page.getByRole("menuitem", { name: "Export", exact: true }).hover();
      await page.getByRole("menuitem", { name: "PDF", exact: true }).click();
      const notice = page.getByText(/Saved Gallery.*\.pdf to Downloads/);
      await expect(notice).toBeVisible({ timeout: 15000 });
      const galleryPdf = (await notice.innerText()).match(/Gallery.*\.pdf/)[0];
      copyFileSync(join(downloads, galleryPdf), join(scratch, "gallery-" + fixture + ".pdf"));
      console.log("Verified managed image PDF", fixture);
      await mutate({ kind: "settings", language: "ru", theme: "dark" });
      await page.reload();
      await page.locator(".journal-navigation-desktop > nav").waitFor();
      await page.evaluate(() => {
        const a = document.createElement("a");
        a.href = "/day/2026-03-01";
        document.body.append(a);
        a.click();
        a.remove();
      });
      await expect(page.locator(".ProseMirror").first()).toContainText("Appended");
      await button("Действия заметки").click();
      await page.getByRole("menuitem", { name: "Экспорт", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      await page.getByRole("menuitem", { name: "PDF", exact: true }).press("Enter");
      const journalNotice = page.getByText(/Файл 2026-03-01.*\.pdf сохранён/);
      await expect(journalNotice).toBeVisible();
      const journalPdf = (await journalNotice.innerText()).match(/2026-03-01.*\.pdf/)[0];
      copyFileSync(join(downloads, journalPdf), join(scratch, "journal-" + fixture + ".pdf"));
      await button("Настройки", nav).click();
      await button("Хранилище", settings).click();
      await button("Импортировать заметки", settings).click();
      const compact = await page.context().newCDPSession(page);
      await compact.send("Emulation.setDeviceMetricsOverride", {
        width: 680,
        height: 520,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await expect(area).toBeVisible();
      await page.screenshot({ path: join(scratch, "transfer-dark.png") });
      await page.keyboard.press("Escape");
      await expect(area).toBeHidden();
      await compact.detach();
      console.log("Verified dark journal PDF, RU keyboard and compact import");
      return;
    }
    await button("Export notes", settings).click();
    await button("Export ZIP", dialog).click();
    await expect(dialog).toContainText("Saved to Downloads");
    const zip = (await dialog.locator("p").first().innerText()).split(" — ").at(-1);
    expect(zip).toMatch(/^Plumb( \(\d+\))?\.zip$/);
    copyFileSync(join(downloads, zip), join(scratch, "transfer-" + fixture + ".zip"));
    await button("Done", dialog).click();
    await button("Close", settings).click();
    await page.evaluate(
      (id) => {
        const a = document.createElement("a");
        a.href = "/spaces/" + id;
        document.body.append(a);
        a.click();
        a.remove();
      },
      other + "/notes/" + regular.id,
    );
    const audio = page.locator("audio").first();
    await expect.poll(() => audio.evaluate((node) => node.readyState)).toBeGreaterThan(0);
    await audio.evaluate((node) => node.play());
    await expect.poll(() => audio.evaluate((node) => node.currentTime)).toBeGreaterThan(0);
    await page.evaluate(
      (id) => {
        const a = document.createElement("a");
        a.href = "/spaces/" + id;
        document.body.append(a);
        a.click();
        a.remove();
      },
      workspace + "/notes/" + source,
    );
    const editor = page.locator(".ProseMirror").first();
    await expect(editor).toContainText("Content");
    await editor.focus();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("Final " + fixture);
    await button("Note actions").click();
    await page.getByRole("menuitem", { name: "Export", exact: true }).hover();
    await page.getByRole("menuitem", { name: "PDF", exact: true }).click();
    await expect(page.getByText(new RegExp(title + "\\.pdf"))).toBeVisible({ timeout: 20000 });
    const pdf = readFileSync(join(downloads, title + ".pdf")).toString("latin1");
    expect(pdf.startsWith("%PDF-")).toBe(true);
    expect(pdf.match(/\/Type \/Page /g).length).toBeGreaterThan(1);
    expect(pdf.endsWith("%%EOF")).toBe(true);
    copyFileSync(join(downloads, title + ".pdf"), join(scratch, "transfer-" + fixture + ".pdf"));
    console.log("Verified", zip, title, fixture);
  }, profile);
  await run(async (page) => {
    if (reimport) return;
    expect((await read(page, other)).notes).toHaveLength(4);
    expect((await read(page, workspace)).notes.find((n) => n.id === source).markdown).toContain("Final " + fixture);
  }, profile);
}
