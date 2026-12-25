import assert from "node:assert/strict";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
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
      JSON.stringify([{ title: "Example", url: "https://example.org/", accessedAt: new Date().toISOString() }]),
    );
  } finally {
    db.close();
  }
  await run(async (page) => {
    await button(page, "Chat").click();
    await expect(page.locator(".chat-page textarea")).toHaveValue(draft);
    await expect(button(page, "Web search")).toHaveAttribute("aria-pressed", "true");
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
    await button(page, "Чат").click();
    await page
      .getByText("Revised " + fixture, { exact: true })
      .first()
      .click();
    await expect(page.locator(".chat-page textarea")).toHaveValue("remember this");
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
