import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { expect } from "@playwright/test";

// Real WebView2 clipboard, IPC, guarded navigation and restart. Use a disposable
// Windows user session. Ctrl+X and Ctrl+V replace its clipboard contents.
export async function paritySmoke(run, ipc, scratch, fixture, importFixture, downloads) {
  const [other, source, target, remote, folder, first, second, series] = Array.from({ length: 8 }, () => randomUUID());
  let workspace;
  const profile = join(scratch, "parity-" + fixture);
  const title = "Source " + fixture;
  const name = "Old" + fixture;
  const next = "New" + fixture;
  const chosenName = "Chosen" + fixture;
  const finalName = "Latest" + fixture;
  const bytes = Buffer.from("Plumb " + fixture);
  let file;
  const person = "User_" + fixture;
  const date = "2027-01-21";
  const item = {
    id: first,
    plannedDate: date,
    seriesId: series,
    occurrenceDate: date,
    recurrence: { version: 1, unit: "DAY", interval: 2, startDate: date },
  };
  const read = async (page) => (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.id === source);
  if (!downloads) console.log("Markdown export NOT VERIFIED (set PLUMB_TEST_DOWNLOADS)");
  const verifyExport = async (page, markdown) => {
    if (!downloads) return;
    const path = join(downloads, title + ".md");
    expect(existsSync(path)).toBe(false);
    expect(await ipc(page, "save_note_markdown", { workspace, id: source })).toBe(title + ".md");
    expect(readFileSync(path).equals(Buffer.from(markdown))).toBe(true);
    unlinkSync(path);
    console.log("Markdown export verified byte for byte");
  };
  const open = async (page, href) =>
    page.evaluate((href) => {
      const a = document.createElement("a");
      a.href = href;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, href);
  await run(async (page) => {
    workspace = (await ipc(page, "bootstrap", { language: "ru" })).systemWorkspaceId;
    const mutate = (mutation, space = workspace) => ipc(page, "mutate", { workspace: space, mutation });
    await mutate({ kind: "settings", language: "ru", theme: "light" });
    await mutate({ kind: "workspace", id: other, name: "Space " + fixture });
    await mutate({ kind: "folder", id: folder, name });
    const sibling = randomUUID();
    await mutate({ kind: "folder", id: sibling, name: "Sibling" + fixture });
    file = await importFixture(page, "fixture.txt", bytes);
    for (const [id, heading, body, space, extra] of [
      [remote, "Remote", "Foreign @External @" + person, other, {}],
      [target, "Plan", "@" + person, workspace, { folderId: folder }],
      [randomUUID(), "Plan", "Duplicate", workspace, { folderId: sibling }],
      [
        source,
        title,
        "- [ ] Milk\n- [ ] Milk\n\nEnd\n\n[Visit](/spaces/" +
          other +
          "/notes/" +
          remote +
          ")\n\n[Day](/spaces/" +
          other +
          "/day/" +
          date +
          ")\n\n[fixture.txt](/api/note-files/" +
          file.id +
          ' "kakdela-file-v1")\n\n[[' +
          name +
          "/Plan|Alias]]",
        workspace,
        {},
      ],
    ]) {
      await mutate({ kind: "createNote", id, title: heading, ...extra }, space);
      await mutate(
        {
          kind: "saveNote",
          id,
          title: heading,
          markdown: body,
          revision: 0,
          tags: [],
          links: [],
          ...(id === source
            ? { checklist: [item, { id: second }], wikiBindings: [{ kind: "WIKI", ordinal: 0, targetId: target }] }
            : {}),
        },
        space,
      );
    }
    await page.reload();
    const editor = page.locator(".ProseMirror").first();
    await expect(editor).toBeVisible();
    const visit = async () => {
      await open(page, "/spaces/" + workspace + "/notes/" + source);
      await expect(editor).toContainText("Milk");
    };
    await visit();
    const tasks = editor.locator(".milkdown-list-item-block .content-dom > p").filter({ hasText: /^Milk$/ });
    await tasks.first().hover();
    await page.getByRole("button", { name: "Действия блока", exact: true }).click();
    await page.keyboard.press("Control+x");
    await expect.poll(async () => (await read(page)).checklist.map((t) => t.id)).toEqual([second]);
    const paste = async () => {
      await editor.locator("p").filter({ hasText: /^End$/ }).click();
      await page.keyboard.press("End");
      await page.keyboard.press("Control+v");
    };
    await paste();
    await expect
      .poll(async () => (await read(page)).checklist)
      .toMatchObject([{ id: second, plannedDate: null }, item]);
    // Separate the two pastes into distinct ProseMirror history events.
    await page.waitForTimeout(600);
    await paste();
    await expect(tasks).toHaveCount(3);
    await expect.poll(async () => (await read(page)).checklist.length).toBe(3);
    const copied = (await read(page)).checklist;
    expect(new Set(copied.map((t) => t.id)).size).toBe(3);
    expect(copied.find((t) => t.id !== first && t.id !== second)).toMatchObject({ plannedDate: null, seriesId: null });
    await page.keyboard.press("Control+z");
    await expect.poll(async () => (await read(page)).checklist.length).toBe(2);
    await page.keyboard.press("Control+y");
    await expect.poll(async () => (await read(page)).checklist).toEqual(copied);
    console.log("T15 cut, autosave, paste, copy, undo, redo");
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(" @User_" + fixture.slice(0, 5));
    const suggestion = page.getByRole("option", { name: "@" + person, exact: true });
    await expect(suggestion).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await read(page)).markdown).toContain("@" + person);
    await page.keyboard.insertText(" @User_" + fixture.slice(0, 5));
    await suggestion.click();
    await expect.poll(async () => (await read(page)).markdown.split("@" + person).length).toBe(3);
    await page.reload();
    await expect(editor).toBeVisible();
    await visit();
    await editor.locator("[data-kakdela-mention]").first().click();
    await expect(page.locator(".note-search-result").filter({ hasText: title })).toBeVisible();
    await expect(page.locator(".note-search-result")).toHaveCount(2);
    await page.getByRole("button", { name: "Закрыть поиск" }).click();
    console.log("N25 keyboard, pointer, reopen and search");
    const sidebar = page.locator("aside.sidebar");
    await sidebar.getByRole("link", { name, exact: true }).hover();
    await sidebar.getByRole("button", { name: "Действия с папкой «" + name + "»" }).click();
    await page.getByRole("menuitem", { name: "Переименовать" }).click();
    const form = page.getByRole("dialog");
    await form.getByRole("textbox").fill(next);
    await form.getByRole("button", { name: "Сохранить" }).click();
    await expect(editor).toContainText(next + "/Plan");
    await expect.poll(async () => (await read(page)).markdown).toContain("[[" + next + "/Plan|Alias]]");
    console.log("L05 rename open source");
    // A second writer plans against the open source. Enter text and submit
    // the transaction in one renderer turn, before autosave can dispatch.
    const rename = async (before, after, input = "") => {
      const state = await ipc(page, "snapshot", { workspace, wikiRename: true });
      const n = state.notes.find((note) => note.id === source);
      const expected = "[[" + before + "/Plan|Alias]]";
      expect(n.markdown).toContain(expected);
      const from = Buffer.byteLength(n.markdown.slice(0, n.markdown.indexOf(expected)));
      const replacement = "[[" + after + "/Plan|Alias]]";
      const edits = [{ ordinal: 0, from, to: from + Buffer.byteLength(expected), expected, replacement }];
      const sources = [{ id: source, revision: n.revision, links: [after.toLowerCase() + "/plan"], edits }];
      const mutation = {
        kind: "folder",
        id: folder,
        name: after,
        wikiRename: { token: state.wikiRenameToken, sources },
      };
      await page.evaluate(
        ({ workspace, mutation, input }) => {
          if (input && !document.execCommand("insertText", false, input)) throw Error("Editor input failed");
          return window.__TAURI_INTERNALS__.invoke("mutate", { workspace, mutation });
        },
        { workspace, mutation, input },
      );
      expect((await read(page)).markdown).toBe(n.markdown.replace(expected, replacement));
    };
    await editor.click();
    await page.keyboard.press("Control+End");
    const intermediate = "Moved" + fixture;
    await rename(next, intermediate, " Concurrent");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog.getByRole("textbox").first()).toHaveValue(/Concurrent/);
    const mine = dialog.getByRole("button", { name: "Оставить мою версию" });
    await rename(intermediate, chosenName);
    await mine.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await mine.click();
    await expect(dialog).toBeHidden();
    const chosen = await read(page);
    expect(chosen.markdown).toContain("Concurrent");
    expect(chosen.wikiBindings).toEqual([{ kind: "WIKI", ordinal: 0, targetId: target }]);
    expect(chosen.markdown).toContain("[[" + chosenName + "/Plan|Alias]]");
    expect(chosen.checklist).toEqual(copied);
    expect(await ipc(page, "search", { workspace, query: chosenName })).toContain(source);
    expect(await ipc(page, "search", { workspace, query: next })).not.toContain(source);
    await verifyExport(page, chosen.markdown);
    console.log("E22/L05 local choice after two folder renames");
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(" BeforeVisit");
    await editor.getByRole("link", { name: "Visit" }).click();
    await expect(editor).toContainText("Foreign");
    expect((await read(page)).markdown).toContain("BeforeVisit");
    await visit();
    await open(page, "/spaces/" + other + "/notes/" + randomUUID());
    await expect(page.getByText("Заметка по этой ссылке не найдена", { exact: true })).toBeVisible();
    await expect(editor).toContainText("BeforeVisit");
    await editor.getByRole("link", { name: "Day" }).click();
    await expect(editor).not.toContainText("Milk");
    await visit();
    expect((await ipc(page, "bootstrap", { language: "ru" })).defaultWorkspaceId).toBe(workspace);
    console.log("L01 explicit note and empty day, default unchanged");
    const change = async (suffix) => {
      const n = await read(page);
      await mutate({
        kind: "saveNote",
        id: source,
        title,
        revision: n.revision,
        markdown: n.markdown + suffix,
        tags: [],
        links: [chosenName.toLowerCase() + "/plan"],
        wikiBindings: n.wikiBindings,
      });
    };
    await change(" Stored");
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(" Local");
    await expect(dialog.getByRole("textbox").last()).toHaveValue(/Stored/);
    await page.screenshot({ path: join(scratch, "parity-conflict.png") });
    await dialog.getByRole("button", { name: "Решить позже" }).click();
    await open(page, "/spaces/" + other + "/notes/" + remote);
    await expect(editor).toContainText("Local");
    await page.getByRole("button", { name: "Сравнить версии" }).click();
    const keep = dialog.getByRole("button", { name: "Оставить сохранённую версию" });
    await expect(keep).toBeEnabled();
    await change(" Updated");
    await rename(chosenName, finalName);
    await keep.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await keep.click();
    await expect(dialog).toBeHidden();
    await expect(editor).toContainText("Updated");
    console.log("E22 defer, guard, compare again, keep saved");
  }, profile);
  await run(
    async (page) => {
      const saved = await read(page);
      expect(saved.markdown).toContain("Updated");
      expect(saved.markdown).toContain("[[" + finalName + "/Plan|Alias]]");
      expect(saved.markdown).toContain("Concurrent");
      expect(saved.markdown).toContain("/api/note-files/" + file.id);
      expect(saved.wikiBindings[0].targetId).toBe(target);
      expect(readFileSync(join(await ipc(page, "media_root", {}), file.filename))).toEqual(bytes);
      expect(await ipc(page, "search", { workspace, query: finalName })).toContain(source);
      expect(await ipc(page, "search", { workspace, query: next })).not.toContain(source);
      const { references } = await ipc(page, "snapshot", { workspace });
      expect(references.filter((r) => r.noteId === source && r.kind === "wiki")).toEqual([
        { noteId: source, kind: "wiki", value: finalName.toLowerCase() + "/plan" },
      ]);
      await verifyExport(page, saved.markdown);
      expect(saved.checklist.find((t) => t.id === first)).toMatchObject(item);
      const history = await ipc(page, "history", {
        workspace,
        id: source,
        request: { kind: "snapshot", revision: saved.revision - 1 },
      });
      expect(history.markdown).toContain("Local");
      expect(history.markdown).toContain(chosenName + "/Plan");
      await open(page, "/spaces/" + workspace + "/notes/" + target);
      await expect(page.locator(".ProseMirror").first()).toContainText(person);
      await page.getByRole("button", { name: "Действия заметки", exact: true }).click();
      await page.getByRole("menuitem", { name: "Связи", exact: true }).click();
      await page.getByRole("region", { name: "Обратные ссылки" }).getByRole("button", { name: title }).click();
      await expect(page.locator(".ProseMirror").first()).toContainText("Updated");
      console.log("Restart, history, wiki and recurrence");
      const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
      await mutate({ kind: "settings", language: "en", theme: "dark" });
      await page.reload();
      const editor = page.locator(".ProseMirror").first();
      await expect(editor).toBeVisible();
      await open(page, "/spaces/" + workspace + "/notes/" + source);
      await expect(editor).toContainText("Updated");
      const append = async (text) => {
        await editor.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(text);
      };
      const locked = async (action) => {
        const db = new DatabaseSync(join(dirname(await ipc(page, "media_root", {})), "plumb.sqlite3"), {
          timeout: 1000,
        });
        try {
          db.exec("BEGIN IMMEDIATE");
          await action();
        } finally {
          if (db.isTransaction) db.exec("ROLLBACK");
          db.close();
        }
      };
      const dialog = page.getByRole("alertdialog");
      const retry = page.getByRole("button", { name: "Retry save" });
      await locked(async () => {
        await append(" Retry");
        await expect(retry).toBeVisible({ timeout: 15000 });
        await expect(dialog).toHaveCount(0);
      });
      await retry.click();
      await expect.poll(async () => (await read(page)).markdown).toContain("Retry");
      const concurrent = async (suffix) => {
        const n = await read(page);
        await mutate({
          kind: "saveNote",
          id: source,
          title,
          revision: n.revision,
          markdown: n.markdown + suffix,
          tags: [],
          links: [finalName.toLowerCase() + "/plan"],
          wikiBindings: n.wikiBindings,
        });
      };
      await concurrent(" Other");
      await append(" Chosen");
      const keep = dialog.getByRole("button", { name: "Keep my version" });
      await expect(keep).toBeEnabled();
      await page.setViewportSize({ width: 660, height: 480 });
      await dialog.getByRole("tab", { name: "Saved version" }).click();
      await expect(dialog.getByRole("textbox", { name: "Saved version text" })).toHaveValue(/Other/);
      await expect(dialog.getByRole("tab", { name: "Saved version" })).toHaveAttribute("aria-selected", "true");
      await page.screenshot({ path: join(scratch, "parity-dark.png"), animations: "disabled" });
      await dialog.getByRole("tab", { name: "My version" }).click();
      await locked(async () => {
        await keep.click();
        await expect(dialog.getByRole("button", { name: "Retry", exact: true })).toBeVisible({ timeout: 15000 });
      });
      await dialog.getByRole("button", { name: "Retry", exact: true }).click();
      await keep.click();
      await expect(dialog).toBeHidden();
      await expect(editor).toContainText("Chosen");
      expect((await read(page)).markdown).not.toContain("Other");
      await page.setViewportSize({ width: 1180, height: 780 });
      console.log("SQLite lock, retry, English dark compact tabs, failed decision and keep local");
      await concurrent(" Stable");
      await append(" Interrupted");
      await expect(dialog.getByRole("textbox", { name: "Local version text" })).toHaveValue(/Interrupted/);
      await dialog.getByRole("button", { name: "Resolve later" }).click();
      await expect
        .poll(() => page.evaluate((workspace) => localStorage.getItem("plumb:pending:" + workspace), workspace))
        .toContain("Interrupted");
      await page.waitForTimeout(500);
    },
    profile,
    true,
  );
  await run(async (page) => {
    const recovery = page.getByRole("dialog", { name: "Unsaved text" });
    await expect(recovery.getByRole("textbox")).toHaveValue(/Interrupted/);
    await recovery.getByRole("button", { name: "Save a copy" }).click();
    const editor = page.locator(".ProseMirror").first();
    await expect(editor).toContainText("Interrupted");
    expect((await read(page)).markdown).toContain("Stable");
    await open(page, "/spaces/" + workspace + "/notes/" + source);
    await expect(editor).toContainText("Stable");
    await ipc(page, "mutate", { workspace, mutation: { kind: "trashNote", id: source } });
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(" Rescued");
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("button", { name: "Save a copy" }).click();
    await expect(dialog).toBeHidden();
    await expect(editor).toContainText("Rescued");
    const notes = (await ipc(page, "snapshot", { workspace })).notes;
    expect(notes.find((n) => n.id === source).deletedAt).toBeTruthy();
    expect(notes.some((n) => n.id !== source && n.markdown.includes("Rescued"))).toBe(true);
    console.log("Interrupted conflict, restart and recovery after deletion");
  }, profile);
}
