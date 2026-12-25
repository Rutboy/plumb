import assert from "node:assert/strict";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect } from "@playwright/test";

export async function chatSmoke(run, ipc, scratch, fixture, library) {
  const profile = join(scratch, "chat-" + fixture);
  const id = randomUUID(),
    turn = randomUUID(),
    title = "Orbit " + fixture;
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const chat = (page, command) => ipc(page, "chat", { command });
  const draft = "Open question " + fixture;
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
    await page.reload();
    await button(page, "Chat").click();
    await expect(page.locator(".chat-page textarea")).toBeFocused();
    await expect(button(page, "Web search")).toHaveAttribute("aria-pressed", "false");
    await page.screenshot({ path: join(scratch, "chat-empty.png") });
    if (process.env.PLUMB_TEST_RECORD === "1") {
      await button(page, "Start dictation").click();
      await expect(button(page, "Convert to text")).toBeVisible();
      await page.screenshot({ path: join(scratch, "chat-recording.png") });
      await page.keyboard.press("Escape");
      await expect(page.locator(".chat-page textarea")).toBeFocused();
    }
    await button(page, "Web search").click();
    await expect(button(page, "Web search")).toHaveAttribute("aria-pressed", "true");
    await page.locator(".chat-page textarea").fill(draft);
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-ai-access-offer]")).toBeVisible();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
  }, profile);
  const interrupted = randomUUID(),
    partialTitle = "Interrupted " + fixture;
  const db = new DatabaseSync(join(library, "plumb.sqlite3"));
  try {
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
    await button(page, "Chat").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    await expect(button(page, "Web search")).toHaveAttribute("aria-pressed", "true");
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
