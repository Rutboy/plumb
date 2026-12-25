import assert from "node:assert/strict";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";

// No generation is requested while a credential is present.
export async function aiSmoke(run, ipc, scratch, fixture) {
  const profile = join(scratch, "ai-" + fixture);
  const settings = (page) => ipc(page, "ai_settings", {});
  const configure = (page, change) => ipc(page, "ai_configure", { change });
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const sample = "Offline text " + fixture;
  await run(async (page) => {
    assert.deepEqual(await settings(page), { provider: null, hasKey: false });
    for (const change of [
      { action: "select", provider: "OTHER" },
      { action: "select", provider: "OPENAI", endpoint: "file:" },
    ]) {
      await assert.rejects(configure(page, change), /INVALID_REQUEST/);
    }
    assert.deepEqual(await settings(page), { provider: null, hasKey: false });
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
    const appearance = async (language, theme) => {
      await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language, theme } });
      await page.reload();
      await page.locator(".ProseMirror").first().waitFor();
    };
    await appearance("en", "light");
    await page.locator(".ProseMirror").first().click();
    await page.keyboard.insertText(sample);
    await button(page, "Open AI").click();
    const prompt = page.getByRole("textbox", { name: "AI instruction" });
    await expect(prompt).toBeFocused();
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(scratch, "ai-light.png") });
    await expect(button(page, "Start dictation")).toBeVisible();
    const target = { asset: randomUUID(), occurrence: randomUUID(), note: randomUUID() };
    assert.deepEqual(await ipc(page, "audio_recovery", { note: target.note }), []);
    assert.deepEqual(await ipc(page, "audio_job", { command: { action: "read", target, summary: false } }), {
      transcript: null,
      summary: null,
    });
    await assert.rejects(
      ipc(page, "audio_job", { command: { action: "start", target, summary: false } }),
      /PROVIDER_REQUIRED/,
    );
    if (process.env.PLUMB_TEST_RECORD === "1") {
      await button(page, "Start dictation").click();
      await expect(button(page, "Convert to text")).toBeVisible();
      await page.waitForTimeout(1250);
      await page.screenshot({ path: join(scratch, "dictation-light.png") });
      await button(page, "Convert to text").click();
      await expect(
        page.getByRole("group", { name: "Dictation" }).getByText("Connect a provider in AI settings."),
      ).toBeVisible();
      await expect(button(page, "Retry transcription")).toBeVisible();
      await button(page, "Cancel recording").click();
      await expect(prompt).toBeFocused();
    }
    await prompt.fill("Sample instruction");
    await prompt.press("Enter");
    await button(page, "Open AI settings").click();
    await expect(page.locator("#ai-provider")).toHaveText("None");
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveValue("Sample instruction");
    await expect(prompt).toBeFocused();
    await prompt.press("Escape");
    await expect(page.locator(".ProseMirror").first()).toContainText(sample);
    await expect
      .poll(async () => (await ipc(page, "snapshot", { workspace })).notes.some((n) => n.markdown.includes(sample)))
      .toBe(true);
    await expect(page.locator(".save-saving")).toHaveCount(0);
    await appearance("ru", "dark");
    await page.setViewportSize({ width: 680, height: 500 });
    await button(page, "Открыть ИИ").click();
    await page.waitForTimeout(300);
    const scope = page.locator(".kakdela-ai-scope-document").first();
    await expect
      .poll(async () =>
        scope.evaluate(
          (node) =>
            node.getBoundingClientRect().bottom <=
            document.querySelector(".kakdela-ai-surface").getBoundingClientRect().top,
        ),
      )
      .toBe(true);
    await page.screenshot({ path: join(scratch, "ai-dark.png") });
    await expect(button(page, "Начать голосовой ввод")).toBeVisible();
    await button(page, "Улучшить текст").click();
    await button(page, "Открыть настройки ИИ").click();
    const select = page.locator("#ai-provider");
    await select.click();
    await expect(page.getByRole("option")).toHaveCount(3);
    await page.getByRole("option", { name: "OpenAI", exact: true }).click();
    await expect(page.locator("#ai-api-key")).toBeVisible();
    await page.screenshot({ path: join(scratch, "ai-settings.png") });
    for (const name of ["OpenAI", "OpenRouter"]) {
      if (name === "OpenRouter") {
        await select.click();
        await page.getByRole("option", { name, exact: true }).click();
      }
      await expect(page.locator("#ai-api-key")).toBeEnabled();
      await page.locator("#ai-api-key").fill(randomUUID());
      await button(page, "Сохранить ключ").click();
      await expect(page.locator("#ai-api-key")).toHaveValue("");
      await expect(button(page, "Заменить ключ")).toBeVisible();
      await page.locator("#ai-api-key").fill(randomUUID());
      await button(page, "Заменить ключ").click();
      await expect(page.locator("#ai-api-key")).toHaveValue("");
      await expect(page.getByText("Ключ сохранён. Его действительность не проверялась.")).toBeVisible();
    }
    await page.keyboard.press("Escape");
    assert.deepEqual(await settings(page), { provider: "OPENROUTER", hasKey: true });
    await expect(page.locator(".kakdela-ai-prompt-input")).toHaveValue("Улучши текст, сохраняя исходный смысл.");
    await expect(page.locator(".kakdela-ai-loading")).toBeHidden();
  }, profile);
  await run(async (page) => {
    await expect(page.locator(".ProseMirror").first()).toContainText(sample);
    assert.deepEqual(await settings(page), { provider: "OPENROUTER", hasKey: true });
    for (const provider of ["OPENROUTER", "OPENAI"]) {
      assert.deepEqual(await configure(page, { action: "select", provider }), { provider, hasKey: true });
      assert.deepEqual(await configure(page, { action: "delete", provider }), { provider, hasKey: false });
    }
    await configure(page, { action: "select", provider: null });
    assert.deepEqual(await settings(page), { provider: null, hasKey: false });
  }, profile);
}

// Only run on the guarded disposable library. Seed a provider completion
// between processes, then let the installed editor own the actual mutation.
export async function audioSmoke(run, ipc, scratch, fixture, library, importFixture, silentWav) {
  const { DatabaseSync } = await import("node:sqlite");
  const marker = "Audio test " + fixture;
  const occurrence = randomUUID();
  const summary = "**Summary**\n\n" + "Summary " + fixture;
  let workspace, note, asset, queued;
  const profile = join(scratch, "audio-" + fixture);
  await run(async (page) => {
    assert.deepEqual(await ipc(page, "ai_settings", {}), { provider: null, hasKey: false });
    workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await page.reload();
    await page.locator(".ProseMirror").first().click();
    await page.keyboard.insertText(marker);
    await expect
      .poll(async () => {
        note = (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.markdown.includes(marker));
        return !!note;
      })
      .toBe(true);
    asset = (await importFixture(page, "silence.wav", silentWav())).id;
    queued = (await importFixture(page, "offline.wav", silentWav())).id;
    await ipc(page, "mutate", {
      workspace,
      mutation: {
        kind: "saveNote",
        id: note.id,
        revision: note.revision,
        title: note.title,
        markdown:
          marker +
          "\n\n[Recording](/api/audio/" +
          asset +
          ' "kakdela-audio:' +
          occurrence +
          '")\n\nTail\n\n[Offline](/api/audio/' +
          queued +
          ")",
        tags: [],
        links: [],
      },
    });
  }, profile);
  const db = new DatabaseSync(join(library, "plumb.sqlite3"));
  try {
    const insert = db.prepare(
      "INSERT INTO audio_jobs(id,asset,note,occurrence,summary,provider,connection,run,status,result) VALUES(?,?,?,?,?,'OPENAI','',?,?,?)",
    );
    insert.run(randomUUID(), asset, note.id, occurrence, 0, randomUUID(), "done", "Synthetic transcript");
    insert.run(randomUUID(), asset, note.id, occurrence, 1, randomUUID(), "ready", summary);
    insert.run(randomUUID(), queued, note.id, "", 0, randomUUID(), "queued", null);
  } finally {
    db.close();
  }
  const read = async (page) => (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.id === note.id);
  await run(async (page) => {
    await expect.poll(async () => (await read(page)).markdown).toContain(summary + "\n\nTail");
    const readJob = () =>
      ipc(page, "audio_job", {
        command: { action: "read", target: { note: note.id, asset: queued, occurrence: null }, summary: false },
      });
    await expect.poll(async () => (await readJob()).transcript?.error).toBe("PROVIDER_REQUIRED");
    await expect(page.getByRole("button", { name: "Resume transcription" })).toBeVisible();
    await page.getByRole("button", { name: "Show transcript", exact: true }).click();
    await expect(page.getByText("Synthetic transcript", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create new summary" })).toBeVisible();
    await page.screenshot({ path: join(scratch, "audio-summary.png") });
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "ru", theme: "dark" } });
  }, profile);
  await run(async (page) => {
    await page.setViewportSize({ width: 680, height: 500 });
    await page.getByRole("button", { name: "Показать расшифровку" }).click();
    await expect(page.getByText("Synthetic transcript", { exact: true })).toBeVisible();
    assert.equal((await read(page)).markdown.split(summary).length, 2);
    await page
      .getByText("Synthetic transcript", { exact: true })
      .evaluate((node) => node.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: join(scratch, "audio-compact.png") });
    await page.getByRole("button", { name: "Заменить аудио текстом" }).click();
    await expect.poll(async () => (await read(page)).markdown).toContain("Synthetic transcript");
  }, profile);
}
