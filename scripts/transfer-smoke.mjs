import { expect } from "@playwright/test";
import { join, resolve } from "node:path";
import { readFileSync, copyFileSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

async function explorerDrops(page, pid, scratch, area, settings, dialog, button) {
  for (const kind of ["txt", "md", "folder", "zip"]) {
    const folder = join(scratch, "test-" + randomUUID());
    const item = join(folder, "PlumbProbe-" + kind);
    mkdirSync(folder);
    if (kind === "folder") {
      mkdirSync(join(item, "A", "B"), { recursive: true });
      writeFileSync(join(item, "A", "B", "Plan.markdown"), "Plan via Explorer");
      writeFileSync(join(item, "2026-03-01.md"), "Journal via Explorer");
    } else if (kind === "zip") copyFileSync("tests/fixtures/transfer-media.zip", item + ".zip");
    else writeFileSync(item + "." + kind, "Explorer " + kind);
    if (kind !== "txt") await button("Import notes", settings).click();
    await area.waitFor();
    const [x, y] = await area.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return [rect.x + rect.width / 2, rect.y + rect.height / 2].map((n) => Math.round(n * devicePixelRatio));
    });
    const { stdout } = await promisify(execFile)(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        resolve("scripts/desktop-pointer.ps1"),
        String(pid),
        folder,
        String(x),
        String(y),
      ],
      { windowsHide: true },
    );
    console.log(kind, stdout.trim());
    await expect(dialog).toContainText("Notes found · " + (kind === "folder" ? 2 : kind === "zip" ? 3 : 1));
    if (kind === "zip") await expect(dialog).toContainText("Days to append · 1");
    await button("Import", dialog).click();
    await expect(dialog).toContainText("Notes created1");
    if (kind === "folder") await expect(dialog).toContainText("Folders created2");
    if (kind === "zip") await expect(dialog).toContainText("Files2");
    await page.screenshot({ path: join(scratch, "explorer-" + kind + ".png") });
    await button("Done", dialog).click();
  }
}

export async function transferSmoke(run, ipc, scratch, fixture, downloads, vmLibrary) {
  expect(downloads).toBeTruthy();
  const profile = join(scratch, "transfer-" + fixture);
  let workspace, other;
  const title = "Transfer " + fixture;
  const source = randomUUID();
  const damaged = process.env.PLUMB_TEST_DAMAGED === "1";
  const large = process.env.PLUMB_TEST_LARGE === "1";
  const stress = process.env.PLUMB_TEST_STRESS === "1";
  const reimport = process.env.PLUMB_TEST_REIMPORT;
  const explorer = process.argv.includes("--explorer");
  if (explorer) expect(!!(reimport || large || vmLibrary)).toBe(false);
  const read = async (page, ws) => ipc(page, "snapshot", { workspace: ws });
  await run(async (page, pid) => {
    workspace = (await ipc(page, "bootstrap", { language: "en" })).systemWorkspaceId;
    const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
    await mutate({ kind: "settings", language: "en", theme: "light" });
    if (!reimport && !large && !vmLibrary && !explorer) {
      await mutate({ kind: "createNote", id: source, title, day: null, folderId: null });
      await mutate({
        kind: "saveNote",
        id: source,
        title,
        revision: 0,
        markdown: [
          "# Заголовок " + "Long heading ".repeat(9),
          "## Проверка",
          "[Внешняя ссылка](https://example.org/plumb?q=1#test)",
          "[HTTP](http://example.org/path%23name?p=%25#end) [Mail](mailto:qa@example.org?subject=Plumb%20test) [Phone](tel:+12025550123)",
          "Unicode ABC Ж 漢 😀",
          "> Цитата",
          "1. First\n2. Second",
          "- List\n- [x] Done\n- [ ] Next",
          "~~~\nconst n = 123;\n~~~",
          "| A | B |\n|---|---|\n" +
            Array.from({ length: 120 }, (_, i) => "| Row" + String(i).padStart(3, "0") + " | строка |").join("\n"),
          "Content Кириллица\n\n".repeat(90),
        ].join("\n\n"),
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
    const dialog = page.getByRole("dialog").last();
    if (explorer) return explorerDrops(page, pid, scratch, area, settings, dialog, button);
    if (vmLibrary) {
      const { checkVolume } = await import("./transfer-volume.mjs");
      await checkVolume({
        page,
        dialog,
        settings,
        button,
        drop,
        library: vmLibrary,
        scratch,
        downloads,
        reimport,
        read: () => read(page, workspace),
      });
      return;
    }
    if (large) {
      if (process.env.PLUMB_TEST_CANCEL === "1") {
        await drop(reimport || join(scratch, stress ? "stress-seed.zip" : "large-seed.zip"));
        await expect(dialog).toContainText("Copied ", { timeout: 10000 });
        await button("Cancel", dialog).click();
        await expect(button("Choose files", dialog)).toBeEnabled({ timeout: 15000 });
        expect(readdirSync(process.env.PLUMB_TEST_LIBRARY).filter((x) => x.startsWith(".note-import-"))).toEqual([]);
        expect((await read(page, workspace)).notes).toHaveLength(0);
        console.log("Cancelled import before publication, stage released");
      }
      const start = Date.now();
      await drop(reimport || join(scratch, stress ? "stress-seed.zip" : "large-seed.zip"));
      await expect(dialog).toContainText("Notes found · " + (stress ? 32003 : 1003), { timeout: 120000 });
      await dialog.getByRole("combobox").last().click();
      await page.getByRole("option", { name: "New workspace" }).click();
      await dialog.getByRole("textbox").fill("Study " + fixture);
      await button("Import", dialog).click();
      await expect(dialog).toContainText("Notes created" + (stress ? 32002 : 1002), { timeout: 180000 });
      await expect(dialog).toContainText("Files2");
      if (damaged) await expect(dialog).toContainText("Images2");
      else if (stress || process.env.PLUMB_TEST_IMAGE === "1") await expect(dialog).toContainText("Images1");
      await expect(dialog).toContainText("Days created1");
      if (stress) await expect(button("Done", dialog)).toBeEnabled({ timeout: 120000 });
      console.log("Large import ms", Date.now() - start);
      await button("Done", dialog).click();
      if (reimport && !stress && (damaged || process.env.PLUMB_TEST_IMAGE === "1")) {
        await button("Close", settings).click();
        const { workspaces } = await ipc(page, "bootstrap", { language: "en" });
        let destination;
        for (const ws of workspaces) {
          const item = (await read(page, ws.id)).notes.find((n) => n.title === "N0000");
          if (item) destination = "/spaces/" + ws.id + "/notes/" + item.id;
        }
        expect(destination).toBeTruthy();
        await page.evaluate((id) => {
          const a = document.createElement("a");
          a.href = id;
          document.body.append(a);
          a.click();
          a.remove();
        }, destination);
        await expect
          .poll(
            () =>
              page
                .locator(".ProseMirror img")
                .evaluateAll((images) => images.some((img) => img.naturalWidth === 4096 && img.naturalHeight === 3072)),
            { timeout: 15000 },
          )
          .toBe(true);
        if (damaged) {
          const unavailable = page
            .locator(".ProseMirror [role=status]")
            .filter({ hasText: "Image preview unavailable." });
          await expect(unavailable).toBeVisible({ timeout: 35000 });
          await expect(unavailable.getByRole("button")).toBeEnabled();
          await expect(page.locator(".ProseMirror img")).toHaveCount(1);
          await page.screenshot({ path: join(scratch, "transfer-damaged.png") });
          console.log("Damaged large PNG unavailable, original downloadable and editor responsive");
        }
        console.log("Verified full-resolution 4096x3072 shared image in editor");
      }
      if (!reimport) {
        await button("Export notes", settings).click();
        if (process.env.PLUMB_TEST_CANCEL === "1") {
          const outputs = () =>
            readdirSync(downloads)
              .filter((x) => x.startsWith(".plumb-export-") || /^Plumb.*\.zip$/.test(x))
              .sort();
          const before = outputs();
          await button("Export ZIP", dialog).click();
          await expect(dialog).toContainText("Copied ", { timeout: 60000 });
          await button("Cancel", dialog).click();
          await expect(button("Export ZIP", dialog)).toBeEnabled({ timeout: 15000 });
          expect(outputs()).toEqual(before);
          console.log("Cancelled native copy, no ZIP or partial left");
        }
        const started = Date.now();
        await button("Export ZIP", dialog).click();
        await expect(dialog).toContainText("Saved to Downloads", { timeout: 180000 });
        const zip = (await dialog.locator("p").first().innerText()).split(" — ").at(-1);
        console.log("Large export ms", Date.now() - started, zip);
        copyFileSync(join(downloads, zip), join(scratch, stress ? "stress-export.zip" : "large-export.zip"));
      }
      return;
    }
    await drop(reimport || "tests/fixtures/kakdela.zip");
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
      // Exercise mixed content in both themes and on both kinds of note.
      const body = all.find((n) => n.title.startsWith("Transfer ")).markdown;
      for (const entry of [gallery, imported.find((n) => n.id === journal.id)]) {
        await mutate({
          kind: "saveNote",
          id: entry.id,
          revision: entry.revision,
          title: entry.title,
          markdown: [entry.day ? entry.markdown : "", gallery.markdown, regular.markdown, body].join("\n\n"),
          tags: [],
          links: [],
        });
      }
      await page.reload();
      await button("Settings", nav).waitFor();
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
      const active = page.locator(".ProseMirror").first();
      await active.locator("p").last().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(" Gallery marker " + fixture);
      await expect(active).toContainText("Gallery marker " + fixture);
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
      await page.locator(".ProseMirror").first().locator("p").last().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(" Журнал " + fixture);
      await expect(page.locator(".ProseMirror").first()).toContainText("Журнал " + fixture);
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
    await editor.locator("p").last().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("Final " + fixture);
    await expect(editor).toContainText("Final " + fixture);
    await button("Note actions").click();
    await page.getByRole("menuitem", { name: "Export", exact: true }).hover();
    await page.getByRole("menuitem", { name: "PDF", exact: true }).click();
    await page.evaluate(
      (id) => {
        const link = document.createElement("a");
        link.href = "/notes/" + id;
        document.body.append(link);
        link.click();
        link.remove();
      },
      all.find((n) => n.title === "Друг" && !notes.some((m) => m.id === n.id)).id,
    );
    await expect(page.getByText(new RegExp(title + "\\.pdf"))).toBeVisible({ timeout: 20000 });
    await expect(editor).toContainText("Hello");
    const pdf = readFileSync(join(downloads, title + ".pdf")).toString("latin1");
    expect(pdf).toContain("/ToUnicode");
    expect(pdf).toContain("/Subtype /Link");
    expect(pdf.startsWith("%PDF-")).toBe(true);
    expect(pdf.match(/\/Type \/Page /g).length).toBeGreaterThan(1);
    expect(pdf.endsWith("%%EOF")).toBe(true);
    copyFileSync(join(downloads, title + ".pdf"), join(scratch, "transfer-" + fixture + ".pdf"));
    console.log("Verified", zip, title, fixture);
  }, profile);
  await run(async (page) => {
    if (explorer) {
      const { notes } = await read(page, workspace);
      expect(notes).toHaveLength(5);
      for (const kind of ["txt", "md"])
        expect(notes.find((n) => n.title === "PlumbProbe-" + kind).markdown).toBe("Explorer " + kind);
      expect(notes.find((n) => n.title === "Plan" && n.folderId).markdown).toBe("Plan via Explorer");
      expect(notes.find((n) => n.day === "2026-03-01").markdown).toBe("Journal via Explorer\n\n---\n\nAppended");
      expect(notes.find((n) => n.title === "Gallery").markdown).toContain("End of gallery");
      console.log("Four Explorer drops, five records, single Journal append after restart");
      return;
    }
    if (vmLibrary) {
      const { verifyVolume } = await import("./transfer-volume.mjs");
      verifyVolume(vmLibrary, (await read(page, workspace)).notes, reimport);
      return;
    }
    if (reimport || large) return;
    expect((await read(page, other)).notes).toHaveLength(4);
    expect((await read(page, workspace)).notes.find((n) => n.id === source).markdown).toContain("Final " + fixture);
  }, profile);
}
