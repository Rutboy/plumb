import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@playwright/test";

async function dropIntoChat(page, files) {
  const session = await page.context().newCDPSession(page);
  try {
    const box = await page.locator(".chat-page textarea").boundingBox();
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + 16,
        y: box.y + 10,
        data: { items: [], files, dragOperationsMask: 1 },
      });
    }
  } finally {
    await session.detach();
  }
}

// Use a separate, empty library. Keep the CSV/WAV and memory smoke independent.
export async function chatVideoSmoke(run, ipc, scratch, fixture, library) {
  const profile = join(scratch, "chat-video-" + fixture);
  const documents = async (page) => (await ipc(page, "chat", { command: { kind: "read" } })).documents;
  const cases = ["fallback.mov", "silence.mp4", "no-audio.mp4"].map((source) => {
    const name = fixture + "-" + source;
    const bytes = readFileSync(resolve(".tooling/corpus/fixtures", source));
    return { name, bytes, path: join(scratch, name), audio: source !== "no-audio.mp4" };
  });
  const ready = (page) =>
    expect(page.locator('[data-chat-files] [data-slot="attachment"][data-state="done"]')).toHaveCount(cases.length, {
      timeout: 15000,
    });
  const open = async (page) => {
    assert.deepEqual(await ipc(page, "ai_settings", {}), { provider: null, hasKey: false });
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    await expect(page.locator(".chat-page textarea")).toBeFocused();
  };
  let saved;
  await run(async (page) => {
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await page.reload();
    await open(page);
    assert.deepEqual(await documents(page), []);
    const paths = [];
    try {
      for (const item of cases) {
        writeFileSync(item.path, item.bytes, { flag: "wx" });
        paths.push(item.path);
      }
      await dropIntoChat(page, paths);
      await ready(page);
      saved = await documents(page);
      assert.equal(saved.length, cases.length);
      for (const { name, bytes } of cases) {
        const file = saved.find((f) => f.name === name);
        assert(file?.media && file.status === "READY" && !file.generated && file.byteSize === bytes.length);
      }
    } finally {
      for (const path of paths) unlinkSync(path);
    }
  }, profile);
  await run(async (page) => {
    await open(page);
    await ready(page);
    assert.deepEqual(await documents(page), saved);
  }, profile);
  const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: true });
  try {
    const find = db.prepare(
      "SELECT o.bytes, e.data FROM chat_originals o JOIN chat_extracts e ON e.file=o.file WHERE o.file=?",
    );
    const digest = (data) => createHash("sha256").update(data).digest("hex");
    const hashes = new Set();
    for (const { name, bytes, audio } of cases) {
      const file = saved.find((f) => f.name === name);
      const row = find.get(file.id);
      assert(bytes.equals(row.bytes), "Changed Chat original");
      assert.equal(file.version, digest(bytes) + ":1:" + digest(row.data));
      const meta = JSON.parse(row.data);
      assert.equal(meta.hasAudio, audio);
      assert.equal(meta.container, name.split(".").at(-1));
      if (audio) {
        assert(Math.abs(meta.samples / 16000 - 1) < 0.1);
        assert.equal(meta.hashes.length, 1);
        assert.match(meta.hashes[0], /^[a-f0-9]{64}$/);
        hashes.add(meta.hashes[0]);
      } else {
        assert.equal(meta.samples, 0);
        assert.deepEqual(meta.hashes, []);
      }
      console.log("Chat video after restart", name, meta.hasAudio, meta.samples);
    }
    assert.equal(hashes.size, 2, "Silent audio and the selected tone must differ");
    assert.equal(db.prepare("SELECT count(*) AS n FROM chat_runs").get().n, 0);
  } finally {
    db.close();
  }
}

export async function chatSmoke(run, ipc, scratch, fixture, library) {
  const profile = join(scratch, "chat-" + fixture);
  const id = randomUUID(),
    turn = randomUUID(),
    title = "Orbit " + fixture;
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const chat = (page, command) => ipc(page, "chat", { command });
  const draft = "Open question " + fixture;
  const memoryTitle = "Style " + fixture;
  const memoryChat = randomUUID(),
    memoryRun = randomUUID(),
    memoryTurn = randomUUID();
  const actionId = randomUUID(),
    noteId = randomUUID(),
    sourceId = randomUUID(),
    actionRun = randomUUID(),
    journalId = randomUUID(),
    taskId = randomUUID(),
    boardId = randomUUID(),
    meetingId = randomUUID();
  const actionTitle = "Decisions " + fixture,
    actionConversation = "Decide " + fixture;
  let workspace;
  await run(async (page) => {
    assert.deepEqual(await ipc(page, "ai_settings", {}), { provider: null, hasKey: false });
    workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await chat(page, { kind: "web", enabled: false });
    await chat(page, { kind: "draft", text: "" });
    // The smoke harness has already verified the dedicated library marker.
    for (const file of (await chat(page, { kind: "read" })).documents) {
      await chat(page, { kind: "files", action: { operation: "remove", file: file.id } });
    }
    await page.reload();
    await button(page, "Settings").click();
    await button(page, "AI").click();
    const memory = page.getByRole("switch", { name: "Memory", exact: true });
    const web = page.getByRole("switch", { name: "Web search" });
    await expect(web).toBeEnabled();
    await expect(web).not.toBeChecked();
    await web.press("Space");
    await expect(web).toBeChecked();
    await expect(memory).toBeChecked();
    await expect(button(page, "Clear memory")).toBeDisabled();
    await memory.press("Space");
    await expect(memory).not.toBeChecked();
    await page.screenshot({ path: join(scratch, "memory-off.png") });
    await page.keyboard.press("Escape");
    await button(page, "Chat").click();
    await expect(page.locator(".chat-page textarea")).toBeFocused();
    await expect(button(page, "Web search")).toHaveCount(0);
    await expect(page.locator("[data-web-search-banner]")).toHaveCount(0);
    await page.screenshot({ path: join(scratch, "chat-empty.png") });
    if (process.env.PLUMB_TEST_RECORD === "1") {
      await button(page, "Start dictation").click();
      await expect(page.getByRole("heading", { name: "Transcribe speech offline" })).toBeVisible();
      await expect(button(page, "Convert to text")).toHaveCount(0);
      await page.screenshot({ path: join(scratch, "chat-speech-offer.png") });
      await button(page, "Dismiss offer").click();
      await expect(button(page, "Start dictation")).toBeFocused();
    }
    assert.equal(await chat(page, { kind: "preference" }), true);
    const file = join(scratch, "Prices-" + fixture + ".csv");
    const clip = join(scratch, "Meeting-" + fixture + ".wav");
    const wav = Buffer.alloc(44 + 16000);
    wav.write("RIFF");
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
    wav.writeUInt32LE(16000, 40);
    writeFileSync(file, "Item,Price\nOrbit,42", { flag: "wx" });
    writeFileSync(clip, wav, { flag: "wx" });
    try {
      await dropIntoChat(page, [file, clip]);
      await expect(page.locator('[data-chat-files] [data-slot="attachment"][data-state="done"]')).toHaveCount(2, {
        timeout: 15000,
      });
      await expect(page.locator("[data-composer-submit]")).toBeEnabled();
      await page.screenshot({ path: join(scratch, "chat-mixed.png") });
      await page.locator(".chat-page textarea").press("Enter");
      await expect(page.locator("[data-ai-access-offer]")).toBeVisible();
      await expect(page.locator(".chat-page textarea")).toHaveValue("");
    } finally {
      unlinkSync(file);
      unlinkSync(clip);
    }
    await page.locator(".chat-page textarea").fill(draft);
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-ai-access-offer]")).toBeVisible();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
  }, profile);
  const interrupted = randomUUID(),
    partialTitle = "Interrupted " + fixture;
  const db = new DatabaseSync(join(library, "plumb.sqlite3"));
  try {
    const fact = randomUUID();
    db.prepare(
      "INSERT INTO memory_facts(id,category,preference,body,attributes,dependencies,fingerprint,revision) VALUES(?,'PREFERENCE','SHORT','SHORT','{}','[]',?,1)",
    ).run(fact, createHash("sha256").update(fact).digest("hex"));
    db.exec("INSERT INTO memory_changes SELECT id,revision,body,attributes,dependencies,updated FROM memory_facts");
    db.prepare("INSERT INTO memory_origins VALUES(?,?)").run(fact, createHash("sha256").update(fixture).digest("hex"));
    db.prepare("INSERT INTO chat_conversations VALUES(?,?,?,'')").run(
      memoryChat,
      memoryTitle,
      new Date().toISOString(),
    );
    db.prepare("INSERT INTO chat_turns VALUES(?,?,1,'My preferences?')").run(memoryTurn, memoryChat);
    db.prepare("INSERT INTO chat_runs VALUES(?,?,?,'OPENAI',0,'completed',NULL,?,?)").run(
      memoryRun,
      memoryTurn,
      randomUUID(),
      "Short [source](#citation-c1)",
      JSON.stringify([{ kind: "memory", id: fact, title: "Memory", revision: 1, spaceId: null }]),
    );
    db.prepare("INSERT INTO chat_web_blocked VALUES(?)").run(memoryRun);
    db.prepare("INSERT INTO chat_scope VALUES(?,?,1)").run(memoryChat, workspace);
    db.prepare(
      "INSERT INTO chat_context(run,revision,spaces,zone,today,private) VALUES(?,1,json_array(?),'UTC','2026-03-20',1)",
    ).run(memoryRun, workspace);
    db.prepare(
      "INSERT INTO memory_runs(run,library,generation,writable) SELECT ?,library,generation+1,1 FROM memory_state",
    ).run(memoryRun);
    db.prepare("INSERT INTO chat_proofs VALUES(?,?)").run(
      memoryRun,
      JSON.stringify({
        calendarAccessNotice: true,
        memory: [{ id: fact, revision: 1, spaceId: null }],
        files: [],
        reads: [],
        history: [],
        media: [],
      }),
    );
    const actionTurn = randomUUID(),
      actionChat = randomUUID();
    const space = db.prepare("SELECT name FROM workspaces WHERE id=?").get(workspace).name;
    db.prepare(
      "INSERT INTO notes(id,title,workspace_id,markdown) VALUES(?,'Minutes',?,'Private synthetic minutes')",
    ).run(sourceId, workspace);
    const columnId = randomUUID(),
      calendarId = randomUUID(),
      cardId = randomUUID();
    db.prepare("INSERT INTO notes(id,workspace_id,day,markdown,checklist) VALUES(?,?,'2026-03-20',?,?)").run(
      journalId,
      workspace,
      "Field journal\n\n- [ ] Verify shipment",
      JSON.stringify([
        { id: taskId, plannedDate: null, occurrenceDate: null, recurrence: null, seriesId: null, nextId: null },
      ]),
    );
    db.prepare("INSERT INTO folders(id,workspace_id,name) VALUES(?,?,'Shipment board')").run(boardId, workspace);
    db.prepare("INSERT INTO folder_preferences(folder_id,view_mode) VALUES(?,'BOARD')").run(boardId);
    db.prepare("INSERT INTO kanban_columns VALUES(?,?,'Planned',1)").run(columnId, boardId);
    db.prepare("INSERT INTO notes(id,workspace_id,folder_id,title) VALUES(?,?,?,'Shipment card')").run(
      cardId,
      workspace,
      boardId,
    );
    db.prepare("INSERT INTO card_positions VALUES(?,?,?,1)").run(cardId, boardId, columnId);
    db.prepare("INSERT INTO calendars(id,workspace_id,name) VALUES(?,?,'Meetings')").run(calendarId, workspace);
    db.prepare(
      "INSERT INTO events(id,workspace_id,calendar_id,title,start,end,all_day,location,description) VALUES(?,?,?,'Shipment check','2026-03-20','2026-03-21',1,'','')",
    ).run(meetingId, workspace, calendarId);
    db.prepare("INSERT INTO meeting_notes VALUES(?,?)").run(meetingId, sourceId);
    db.prepare("INSERT INTO chat_conversations VALUES(?,?,?,'')").run(
      actionChat,
      actionConversation,
      new Date().toISOString(),
    );
    db.prepare("INSERT INTO chat_scope VALUES(?,?,1)").run(actionChat, workspace);
    db.prepare("INSERT INTO chat_turns VALUES(?,?,1,'Create a note with meeting decisions')").run(
      actionTurn,
      actionChat,
    );
    db.prepare("INSERT INTO chat_runs VALUES(?,?,?,'OPENAI',0,'completed',NULL,?,?)").run(
      actionRun,
      actionTurn,
      randomUUID(),
      "Meeting [source](#citation-c1) [source](#citation-c2) [source](#citation-c3) [source](#citation-c4) [source](#citation-c5)",
      JSON.stringify([
        { kind: "note", id: sourceId, spaceId: workspace, title: "Minutes" },
        { kind: "journal", id: journalId, spaceId: workspace, title: "2026-03-20" },
        { kind: "task", id: taskId, spaceId: workspace, title: "Verify shipment" },
        { kind: "board", id: boardId, spaceId: workspace, title: "Shipment board" },
        { kind: "meeting", id: meetingId, spaceId: workspace, title: "Shipment check" },
      ]),
    );
    db.prepare(
      "INSERT INTO chat_context(run,revision,spaces,today,zone,private) VALUES(?,1,json_array(?),'2026-03-20','UTC',1)",
    ).run(actionRun, workspace);
    db.prepare("INSERT INTO chat_policy VALUES(?,'ASK',1)").run(actionChat);
    db.prepare("INSERT INTO chat_authority VALUES(?,'ASK',1)").run(actionRun);
    const before = {
      id: noteId,
      create: true,
      day: null,
      revision: 0,
      epoch: 0,
      markdown: "",
      tags: [],
      links: [],
      checklist: [],
      wikiBindings: [],
    };
    const markdown = "Ship on Monday";
    const plan = JSON.stringify({
      id: actionId,
      target: noteId,
      dependencies: [],
      location: { space, spaceId: workspace, location: "", folderId: null, parent: null },
      before: [before],
      changes: [{ ...before, markdown }],
      input: { type: "create_note", spaceId: workspace, title: actionTitle, folderId: null, markdown },
      preview: { kind: "create", space, spaceId: workspace, title: actionTitle, markdown, location: "" },
    });
    db.prepare(
      "INSERT INTO chat_actions(id,run,revision,plan,status,expires) VALUES(?,?,?,?,'READY',unixepoch()+1800)",
    ).run(actionId, actionRun, createHash("sha256").update(plan).digest("hex"), plan);
    const partialTurn = randomUUID(),
      partialRun = randomUUID();
    db.prepare("INSERT INTO chat_conversations VALUES(?,?,?,'')").run(
      interrupted,
      partialTitle,
      new Date().toISOString(),
    );
    db.prepare("INSERT INTO chat_turns VALUES(?,?,1,'Example')").run(partialTurn, interrupted);
    db.prepare("INSERT INTO chat_runs VALUES(?,?,?,'OPENROUTER',0,'streaming',NULL,?,'[]')").run(
      partialRun,
      partialTurn,
      randomUUID(),
      "Visible " + fixture,
    );
    db.prepare("INSERT INTO chat_receipts VALUES(?,'answer','submitted')").run(partialRun);
    db.prepare("INSERT INTO chat_conversations VALUES(?,?,?,'')").run(id, title, new Date().toISOString());
    db.prepare("INSERT INTO chat_turns VALUES(?,?,1,'Show the mission table')").run(turn, id);
    db.prepare("INSERT INTO chat_runs VALUES(?,?,?,'OPENAI',1,'completed',NULL,?,?)").run(
      randomUUID(),
      turn,
      randomUUID(),
      "## Mission plan\n\nReview the orbit. [Reference](#citation-c1)\n\n| Day | Event |\n|---|---|\n| 1 | Launch |\n\n~~~js\nconst orbit = 1;\n~~~\n\n![image](https://untrusted.invalid/image) <script>bad()</script>",
      JSON.stringify([
        { title: "Example", url: "https://example.org/", accessedAt: new Date().toISOString() },
        { title: "Unused", url: "https://react.dev/", accessedAt: new Date().toISOString() },
      ]),
    );
  } finally {
    db.close();
  }
  await run(async (page) => {
    await button(page, "Settings").click();
    await button(page, "AI").click();
    const web = page.getByRole("switch", { name: "Web search" });
    await expect(web).toBeChecked();
    await web.click();
    await expect(web).toBeEnabled();
    await expect(web).not.toBeChecked();
    await page.keyboard.press("Escape");
    await button(page, "Chat").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    await expect(page.locator("[data-web-search-banner]")).toHaveCount(0);
    const attached = page.locator('[data-chat-files] [data-document-action="open"]');
    await expect(attached).toHaveCount(2);
    const setting = async (enabled) => {
      const { summary } = await chat(page, { kind: "memory", input: { action: "read" } });
      assert.equal(summary.enabled, !enabled);
      const change = await chat(page, {
        kind: "memory",
        input: { action: "toggle", enabled, stamp: summary.stamp, id: randomUUID() },
      });
      assert.equal(change.receipt.status, "SUCCEEDED");
    };
    await setting(true);
    await page.getByText(memoryTitle, { exact: true }).first().click();
    const calendarAccess = button(page, "Meetings settings");
    await calendarAccess.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("Meeting notes folder");
    await page.keyboard.press("Escape");
    await expect(calendarAccess).toBeFocused();
    await button(page, "Enable web search").press("Enter");
    await expect(page.locator("[data-web-search-banner]")).toHaveCount(0);
    await expect(page.locator(".chat-composer-column")).toBeFocused();
    assert.equal(await chat(page, { kind: "preference" }), true);
    assert.equal((await chat(page, { kind: "read", id: memoryChat })).rows.length, 1);
    await button(page, "Memory").press("Enter");
    await expect(page.getByRole("dialog")).toContainText("Short answers");
    await expect(page.getByRole("dialog")).toContainText("From your message");
    await page.screenshot({ path: join(scratch, "memory-source.png") });
    await page.keyboard.press("Escape");
    await setting(false);
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "ru", theme: "dark" } });
    await page.reload();
    await button(page, "Настройки").click();
    await button(page, "ИИ").click();
    await page.setViewportSize({ width: 680, height: 500 });
    const memory = page.getByRole("switch", { name: "Память", exact: true });
    await expect(memory).not.toBeChecked();
    await button(page, "Очистить память").click();
    await expect(button(page, "Отмена")).toBeFocused();
    await page.screenshot({ path: join(scratch, "memory-confirm-compact.png") });
    await button(page, "Очистить память").press("Enter");
    await expect(memory).toBeFocused();
    await expect(button(page, "Очистить память")).toBeDisabled();
    await expect(page.getByText(/^Память пуста/)).toBeVisible();
    await page.screenshot({ path: join(scratch, "memory-cleared-compact.png") });
    await memory.press("Space");
    await expect(memory).toBeChecked();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1180, height: 780 });
    await button(page, "Чат").click();
    await page.setViewportSize({ width: 680, height: 500 });
    await expect(attached).toHaveCount(2);
    await expect(button(page, "Добавить файл")).toBeInViewport();
    await expect(page.locator("[data-composer-submit]")).toBeInViewport();
    await page.screenshot({ path: join(scratch, "chat-mixed-compact.png") });
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await page.setViewportSize({ width: 1180, height: 780 });
    await page.reload();
    await button(page, "Chat").click();
    await attached.first().focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("Prices-");
    await page.keyboard.press("Escape");
    await expect(attached.first()).toBeFocused();
    for (let i = 0; i < 2; i++) {
      await page.locator('[data-chat-files] [data-document-action="remove"]').first().click();
      await expect(attached).toHaveCount(1 - i);
      await expect(page.locator("[data-add-document]")).toBeFocused();
    }
    await page.getByText(memoryTitle, { exact: true }).first().click();
    await expect(button(page, "Source unavailable")).toBeVisible();
    await button(page, "Sources · 1").click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Source unavailable" })).toBeVisible();
    await expect(page.getByRole("dialog")).not.toContainText("Short answers");
    await page.keyboard.press("Escape");
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Delete conversation" }).click();
    await button(page, "Delete conversation").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    await page.getByText(actionConversation, { exact: true }).first().click();
    const panel = page.locator("[data-proposal]");
    await expect(panel).toContainText("Ship on Monday");
    await page.getByRole("button", { name: /Approval mode/ }).click();
    await page.getByRole("menuitemradio", { name: "Approve for me" }).click();
    await expect(panel).toHaveAttribute("data-state", "ready");
    await expect(panel.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
    await page.screenshot({ path: join(scratch, "chat-ready.png") });
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(panel).toHaveAttribute("data-state", "applied");
    assert.equal(
      (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.id === noteId)?.markdown,
      "Ship on Monday",
    );
    await page.locator("[data-chat-citation]").first().click();
    await expect(page.locator(".ProseMirror").first()).toContainText("Private synthetic minutes");
    await button(page, "Return to conversation").click();
    await expect(panel).toHaveAttribute("data-state", "applied");
    for (const n of [2, 3, 4, 5]) {
      const citation = page.locator('[data-chat-citation="c' + n + '"]');
      await citation.click();
      if (n === 2) await expect(page.locator(".ProseMirror").first()).toContainText("Field journal");
      if (n === 3)
        await expect
          .poll(() => page.evaluate(() => getSelection()?.anchorNode?.textContent))
          .toContain("Verify shipment");
      if (n === 4) await expect(page.locator(".kanban-card-note-open").first()).toContainText("Shipment card");
      if (n === 5) {
        await expect(page.locator("[data-meeting-overlay]")).toContainText("Shipment check");
        await page.keyboard.press("Escape");
      }
      const back = page
        .locator('[data-sonner-toast]:not([data-removed="true"])')
        .getByRole("button", { name: "Return to conversation", exact: true });
      await expect(back).toHaveCount(1);
      await back.click();
      await expect(citation).toBeFocused();
    }
    await ipc(page, "mutate", { workspace, mutation: { kind: "trashNote", id: sourceId } });
    await page.locator('[data-chat-citation="c1"]').click();
    await expect(page.getByText("Source unavailable", { exact: true })).toBeVisible();
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Delete conversation" }).click();
    await button(page, "Delete conversation").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    await page.getByText(partialTitle, { exact: true }).first().click();
    await expect(button(page, "Retry generation")).toBeVisible();
    assert.equal((await chat(page, { kind: "progress", id: interrupted })).status, "interrupted");
    await button(page, "Save to note").click();
    await expect(page.getByRole("dialog")).toContainText("Visible part");
    await button(page, "Create note").click();
    await expect
      .poll(async () =>
        (await ipc(page, "snapshot", { workspace })).notes.some((n) => n.markdown === "Visible " + fixture),
      )
      .toBe(true);
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Delete conversation" }).click();
    await button(page, "Delete conversation").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    await button(page, "Open search").click();
    await page.getByRole("searchbox").fill(fixture.toLowerCase());
    await page.getByText(title, { exact: true }).first().click();
    await expect(page.locator(".chat-page table")).toBeVisible();
    await expect(page.locator(".chat-page img,.chat-page script")).toHaveCount(0);
    await page.locator(".chat-scope-trigger").click();
    await page.getByRole("menuitem", { name: "All workspaces" }).click();
    await expect.poll(async () => (await chat(page, { kind: "read", id })).scope).toBe("ALL_SPACES");
    await page.getByRole("button", { name: /Approval mode/ }).click();
    await page.getByRole("menuitemradio", { name: "Approve for me" }).click();
    await expect.poll(async () => (await chat(page, { kind: "read", id })).mode).toBe("AUTO");
    await page.screenshot({ path: join(scratch, "chat-en-light.png") });
    await button(page, "Sources · 1").click();
    await expect(page.getByRole("dialog").locator("a")).toHaveAttribute("href", "https://example.org/");
    await page.keyboard.press("Escape");
    await button(page, "Conversation actions").click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page
      .getByRole("dialog")
      .getByRole("textbox")
      .fill("Revised " + fixture);
    await button(page, "Save").click();
    await expect(page.locator(".chat-heading h1")).toHaveText("Revised " + fixture);
    await page.locator(".chat-page textarea").fill("remember this");
    await page.locator("[data-answer-text] h2").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await page.locator('[role="toolbar"] [data-save-action]').click();
    await expect(page.getByRole("radio", { name: "Selected fragment" })).toBeChecked();
    await button(page, "Create note").click();
    await expect(page.locator("[data-save-success]")).toBeVisible();
    await expect
      .poll(async () =>
        (await ipc(page, "snapshot", { workspace })).notes.some((n) => n.markdown.trim() === "## Mission plan"),
      )
      .toBe(true);
    await page.evaluate(() => getSelection().removeAllRanges());
    await button(page, "Save to note").click();
    await page.getByRole("dialog").getByRole("textbox").fill(title);
    await page.screenshot({ path: join(scratch, "chat-save.png") });
    await button(page, "Create note").click();
    await page.locator("[data-save-success]").filter({ hasText: title }).getByRole("button").click();
    await expect(page.locator(".ProseMirror").first()).toContainText("Mission plan");
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "ru", theme: "dark" } });
  }, profile);
  await run(async (page) => {
    assert.equal(
      (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.id === noteId)?.markdown,
      "Ship on Monday",
    );
    await button(page, "Чат").click();
    await page
      .getByText("Revised " + fixture, { exact: true })
      .first()
      .click();
    await expect(page.locator(".chat-page textarea")).toHaveValue("remember this");
    await expect(page.locator(".chat-scope-trigger")).toContainText("Все пространства");
    await expect(page.getByRole("button", { name: /Подтверждать за меня/ })).toBeVisible();
    for (const [language, theme] of [
      ["ru", "light"],
      ["en", "dark"],
      ["ru", "dark"],
    ]) {
      await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language, theme } });
      await page.reload();
      await button(page, language === "ru" ? "Чат" : "Chat").click();
      await page
        .getByText("Revised " + fixture, { exact: true })
        .first()
        .click();
      await expect(page.locator(".chat-page textarea")).toHaveValue("remember this");
      await page.screenshot({ path: join(scratch, "chat-" + language + "-" + theme + "-desktop.png") });
    }
    await page.setViewportSize({ width: 680, height: 500 });
    await expect(page.locator(".chat-page textarea")).toBeInViewport();
    await page.screenshot({ path: join(scratch, "chat-ru-dark.png") });
    await button(page, "Действия с диалогом").click();
    await page.getByRole("menuitem", { name: "Удалить диалог" }).click();
    await button(page, "Удалить диалог").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    assert.equal((await chat(page, { kind: "history", query: fixture, offset: 0 })).length, 0);
    assert.equal((await ipc(page, "snapshot", { workspace })).notes.filter((n) => n.title === title).length, 1);
  }, profile);
}
