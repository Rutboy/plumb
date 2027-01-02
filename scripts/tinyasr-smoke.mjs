import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";

// Opt in explicitly. Never touch a normal profile or send a request to a paid provider.
export async function tinyAsrSmoke({ run, ipc, scratch, fixture, dropMedia, library }) {
  const root = process.env.PLUMB_TEST_SPEECH;
  assert(root, "Set PLUMB_TEST_SPEECH to the synthetic speech fixtures directory");
  assert(!existsSync(join(library, "plumb.sqlite3")), "TinyASR smoke requires a fresh disposable library");
  const profile = join(scratch, "tinyasr-" + fixture);
  const settings = (page) => ipc(page, "speech_settings", {});
  const configure = (page, change) => ipc(page, "speech_configure", { change });
  const model = (page, action) => ipc(page, "speech_model", { action });
  const video = resolve(root, "speech.mp4");
  const samples = ["ru", "en"].map((language) => ({
    language,
    audio: readFileSync(resolve(root, language + ".webm")).toString("base64"),
  }));
  assert(existsSync(video));
  const file = (page, doc, action) =>
    ipc(page, "speech_file", {
      command: { action, owner: null, id: doc.id, version: doc.version, expectedProvider: "TINYASR" },
    });
  const documents = async (page) => (await ipc(page, "chat", { command: { kind: "read" } })).documents;
  let saved;
  await run(async (page) => {
    const first = await settings(page);
    assert.equal(first.provider, null);
    assert.equal(first.model.status, "absent");
    assert.equal(first.model.totalBytes, 39215808);
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await model(page, "install");
    await model(page, "cancel");
    await expect.poll(async () => (await settings(page)).model.status, { timeout: 15000 }).toBe("absent");
    await model(page, "install");
    await expect
      .poll(
        async () => {
          const current = await settings(page);
          assert.notEqual(current.model.status, "error", current.model.error);
          return current.ready;
        },
        { timeout: 360000 },
      )
      .toBe(true);
    assert.equal((await settings(page)).provider, "TINYASR");
    const disabled = await configure(page, { action: "select", provider: null });
    assert.equal(disabled.model.status, "installed");
    assert.equal(disabled.ready, false);
    await configure(page, { action: "select", provider: "TINYASR" });
  }, profile);
  await run(async (page) => {
    const after = await settings(page);
    assert.equal(after.provider, "TINYASR");
    assert.equal(after.ready, true);
    for (const { language, audio } of samples) {
      for (const mode of ["auto", language]) {
        await configure(page, { action: "language", language: mode });
        const text = await page.evaluate(async (data) => {
          const api = window.__TAURI_INTERNALS__;
          const id = await api.invoke("ai_prepare");
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          return api.invoke("ai_speech", bytes, {
            headers: { "x-operation": id, "x-speech-provider": "TINYASR" },
          });
        }, audio);
        assert.match(text, language === "ru" ? /[а-яё]{3,}/iu : /[a-z]{3,}/i);
      }
    }
    await configure(page, { action: "language", language: "auto" });
    await page.getByRole("button", { name: "Chat", exact: true }).click();
    const input = page.locator(".chat-page textarea");
    await input.fill("Keep the unsent draft");
    await dropMedia(page, input, video);
    await expect.poll(async () => (await documents(page))[0]?.status, { timeout: 20000 }).toBe("READY");
    const [doc] = await documents(page);
    assert.equal(doc.name, "speech.mp4");
    assert.equal(await file(page, doc, "read"), null);
    await file(page, doc, "start");
    await expect.poll(async () => (await file(page, doc, "read"))?.status, { timeout: 60000 }).toBe("done");
    saved = await file(page, doc, "read");
    assert.equal(saved.provider, "TINYASR");
    assert.match(saved.result, /[а-яёa-z]{3,}/iu);
    await expect(input).toHaveValue("Keep the unsent draft");
  }, profile);
  await run(async (page) => {
    const [doc] = await documents(page);
    assert.deepEqual(await file(page, doc, "read"), saved);
    await model(page, "remove");
    assert.equal((await settings(page)).model.status, "absent");
    assert.deepEqual(await file(page, doc, "read"), saved);
  }, profile);
}
