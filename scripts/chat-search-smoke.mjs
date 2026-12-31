import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { expect } from "@playwright/test";

const button = (page, name) => page.getByRole("button", { name, exact: true });

// Run the seed step on an isolated 0.18.0 build. The regular smoke harness
// verifies media_root and blocks remote traffic before each callback.
export async function chatSearchSmoke(run, ipc, scratch, fixture, library, seed) {
  const marker = join(library, ".chat-search-seed");
  const path = join(library, "plumb.sqlite3");
  const profile = join(scratch, "chat-search-" + fixture);
  const old = seed
    ? { id: randomUUID(), conversation: randomUUID(), run: randomUUID(), title: "Before upgrade " + fixture }
    : JSON.parse(readFileSync(marker, "utf8"));
  const body = "Original Markdown " + old.id;
  const read = (sql, ...args) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare(sql).get(...args);
    } finally {
      db.close();
    }
  };
  if (seed) {
    await run(async (page) => {
      assert.equal(read("PRAGMA user_version").user_version, 27);
      old.workspace = (await ipc(page, "bootstrap", { language: "en" })).systemWorkspaceId;
      const mutate = (mutation) => ipc(page, "mutate", { workspace: old.workspace, mutation });
      await mutate({ kind: "settings", language: "en", theme: "light" });
      await mutate({ kind: "createNote", id: old.id, title: old.title });
      await mutate({
        kind: "saveNote",
        id: old.id,
        title: old.title,
        revision: 0,
        markdown: body,
        tags: [],
        links: [],
      });
      old.updated = read("SELECT updated_at FROM notes WHERE id=?", old.id).updated_at;
    }, profile);
    const db = new DatabaseSync(path);
    try {
      const turn = randomUUID();
      db.exec("BEGIN IMMEDIATE");
      db.prepare("INSERT INTO chat_conversations VALUES(?,?,?,'')").run(
        old.conversation,
        old.title,
        new Date().toISOString(),
      );
      db.prepare("INSERT INTO chat_scope VALUES(?,?,1)").run(old.conversation, old.workspace);
      db.prepare("INSERT INTO chat_turns VALUES(?,?,1,'Find original')").run(turn, old.conversation);
      db.prepare("INSERT INTO chat_runs VALUES(?,?,?,'OPENAI',0,'completed',NULL,?,?)").run(
        old.run,
        turn,
        randomUUID(),
        "Original [source](#citation-c1)",
        JSON.stringify([{ kind: "note", id: old.id, spaceId: old.workspace, title: old.title, revision: 1 }]),
      );
      db.prepare(
        "INSERT INTO chat_context(run,revision,spaces,today,zone,private) VALUES(?,1,json_array(?),'2026-03-20','UTC',1)",
      ).run(old.run, old.workspace);
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    writeFileSync(marker, JSON.stringify(old), { flag: "wx" });
    console.log("Created schema 27 note, history and synthetic conversation", old);
    return;
  }
  const id = randomUUID();
  const folderId = randomUUID();
  const dates = () => read("SELECT created_at,modified_at FROM notes WHERE id=?", id);
  let saved;
  await run(async (page) => {
    assert.equal(read("PRAGMA user_version").user_version, 28);
    const row = read("SELECT * FROM notes WHERE id=?", old.id);
    assert.equal(row.created_at, null);
    assert.equal(row.modified_at, null);
    assert.equal(row.updated_at, old.updated);
    assert.equal(row.markdown, body);
    assert.equal(read("SELECT count(*) n FROM note_versions WHERE note_id=?", old.id).n, 1);
    await button(page, "Chat").click();
    await page.getByText(old.title, { exact: true }).first().click();
    await page.locator("[data-chat-citation]").first().click();
    await expect(page.locator(".ProseMirror").first()).toContainText(body);
    await button(page, "Return to conversation").click();
    const mutate = (mutation) => ipc(page, "mutate", { workspace: old.workspace, mutation });
    await mutate({ kind: "createNote", id, title: "Created" });
    const created = dates();
    assert.equal(new Date(created.created_at).toISOString(), created.created_at);
    assert.equal(created.modified_at, created.created_at);
    await mutate({ kind: "folder", id: folderId, name: "Stage four", parentId: null, filter: null });
    await mutate({ kind: "saveNote", id, revision: 0, title: "Renamed", markdown: "Revised", tags: [], links: [] });
    await mutate({ kind: "moveNote", id, folderId });
    saved = dates();
    assert.equal(saved.created_at, created.created_at);
    assert(saved.modified_at > created.modified_at);
    assert.equal(read("SELECT folder_id FROM notes WHERE id=?", id).folder_id, folderId);
    console.log("Upgraded old source, preserved technical stamp, new and edited dates", created, saved);
  }, profile);
  // Only the test binary contains the loopback transport. While the app is
  // closed, run the real Chat orchestrator on this same verified library.
  const { stdout } = await promisify(execFile)(
    "cargo",
    [
      "test",
      "--locked",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--lib",
      "desktop_chat_search",
      "--",
      "--ignored",
      "--nocapture",
    ],
    { windowsHide: true },
  );
  assert.match(stdout, /1 passed; 0 failed/);
  console.log(stdout);
  assert.deepEqual(dates(), saved);
  const report = JSON.parse(readFileSync(join(library, ".chat-search-report.json"), "utf8"));
  const [first] = report;
  const list = report.find((row) => row.scenario === "list-task-without-active-column");
  const board = report.find((row) => row.scenario === "restored-board-task");
  const task = list.observed[0].items[0];
  const restored = board.observed[0].items[0];
  assert.equal(task.columnId, null);
  assert.equal(restored.id, task.id);
  assert.equal(restored.noteId, task.noteId);
  assert(restored.columnId);
  const history = read(
    `SELECT c.title, CAST(s.key AS INTEGER)+1 AS citation
    FROM chat_conversations c JOIN chat_turns t ON t.conversation=c.id JOIN chat_runs r ON r.turn=t.id
    JOIN json_each(r.sources) s
    WHERE r.id=? AND s.value->>'kind'='task' AND s.value->>'id'=?`,
    list.run,
    task.id,
  );
  assert(history);
  assert.equal(first.scenario, "latest-created-with-reopen");
  const hit = read(
    `SELECT c.title, n.markdown, r.id, CAST(s.key AS INTEGER)+1 AS citation
    FROM chat_conversations c JOIN chat_turns t ON t.conversation=c.id JOIN chat_runs r ON r.turn=t.id
    JOIN json_each(r.sources) s JOIN notes n ON n.id=s.value->>'id'
    WHERE r.status='completed' AND s.value->>'kind'='note' AND r.id=? AND n.markdown<>''
    ORDER BY c.updated DESC LIMIT 1`,
    first.run,
  );
  assert(hit);
  for (const [language, theme] of [
    ["en", "light"],
    ["ru", "dark"],
    ["en", "dark"],
    ["ru", "light"],
  ]) {
    await run(async (page) => {
      assert.deepEqual(dates(), saved);
      await ipc(page, "mutate", { workspace: old.workspace, mutation: { kind: "settings", language, theme } });
      await page.reload();
      await button(page, language === "en" ? "Chat" : "Чат").click();
      await page.getByText(hit.title, { exact: true }).first().click();
      const citation = page.locator('[data-chat-citation="c' + hit.citation + '"]').first();
      await expect(citation).toBeVisible();
      await page.setViewportSize({ width: 680, height: 500 });
      await expect(page.locator(".chat-page textarea")).toBeInViewport();
      await page.screenshot({ path: join(scratch, "search-" + language + "-" + theme + ".png") });
      await citation.click();
      await expect(page.locator(".ProseMirror").first()).toContainText("Fixture canonical paragraph.");
      console.log("Reopened verified citation after restart", language, theme, hit.id);
      await button(page, language === "en" ? "Return to conversation" : "Вернуться в диалог").click();
      await page.setViewportSize({ width: 1180, height: 780 });
      await page.getByText(history.title, { exact: true }).first().click();
      await page
        .locator('[data-chat-citation="c' + history.citation + '"]')
        .first()
        .click();
      await expect.poll(() => page.evaluate(() => getSelection()?.anchorNode?.textContent)).toContain(task.text);
      const position = read("SELECT folder_id, column_id FROM card_positions WHERE note_id=?", task.noteId);
      assert.equal(position.folder_id, task.folderId);
      assert.equal(position.column_id, restored.columnId);
      console.log("Reopened LIST task after BOARD restoration", language, theme, task.id);
    }, profile);
  }
}
