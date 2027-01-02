import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";

const words = (value) =>
  value
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

export function microphoneSample(root, scratch, fixture) {
  const wav = readFileSync(resolve(root, "ru.wav"));
  const expected = words(readFileSync(resolve(root, "ru.txt"), "utf8"));
  assert(expected.length > 0, "ru.txt must contain the entire spoken phrase");
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  let pcm, format;
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const tag = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const end = offset + 8 + size;
    assert(end <= wav.length, "Truncated WAV chunk");
    if (tag === "fmt ") format = wav.subarray(offset + 8, end);
    if (tag === "data") pcm = wav.subarray(offset + 8, end);
    offset = end + (size % 2);
  }
  assert(format && format.length >= 16, "Missing PCM format");
  assert.equal(format.readUInt16LE(0), 1, "ru.wav must use PCM");
  assert.equal(format.readUInt16LE(2), 1, "ru.wav must be mono");
  assert.equal(format.readUInt32LE(4), 16000, "ru.wav must use 16 kHz");
  assert.equal(format.readUInt32LE(8), 32000, "Unexpected PCM byte rate");
  assert.equal(format.readUInt16LE(12), 2, "Unexpected PCM sample size");
  assert.equal(format.readUInt16LE(14), 16, "ru.wav must be PCM16");
  const bytesPerSecond = 32000;
  assert(
    pcm && pcm.length % 2 === 0 && pcm.length > 0 && pcm.length <= 60 * bytesPerSecond,
    "Use a short PCM16 fixture",
  );
  // Give the recorder time to start, then keep reading silence after the phrase.
  const lead = Buffer.alloc(bytesPerSecond / 2);
  const tail = Buffer.alloc(4 * bytesPerSecond);
  const length = lead.length + pcm.length + tail.length;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  format.copy(header, 20, 0, 16);
  header.write("data", 36);
  header.writeUInt32LE(length, 40);
  const path = join(scratch, "tinyasr-mic-" + fixture + ".wav");
  writeFileSync(path, Buffer.concat([header, lead, pcm, tail]), { flag: "wx" });
  return { path, expected, seconds: Math.ceil((lead.length + pcm.length) / bytesPerSecond) + 1 };
}

async function dictate(page, input, microphone, source) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await expect(input).toHaveValue("");
  await button("Start dictation").click();
  const { seconds, expected } = microphone;
  const clock = page.locator(".kakdela-ai-recording-time");
  await expect
    .poll(
      async () => {
        const [minutes, remainder] = (await clock.textContent()).split(":").map(Number);
        return minutes * 60 + remainder;
      },
      { timeout: (seconds + 15) * 1000 },
    )
    .toBeGreaterThanOrEqual(seconds);
  await button("Convert to text").click();
  await expect.poll(async () => words(await input.inputValue()), { timeout: 60000, message: source }).toEqual(expected);
  console.log(`TinyASR ${source} UI dictation matched all ${expected.length} words`);
}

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
  const microphone = process.env.PLUMB_TEST_RECORD === "1" ? microphoneSample(root, scratch, fixture) : null;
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
  await run(
    async (page) => {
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
      if (microphone) {
        const ai = await page.evaluate(() =>
          window.__TAURI_INTERNALS__.invoke("ai_settings").catch((error) => ({ error })),
        );
        // The Windows credential store can be unavailable in the disposable profile.
        if (ai.error !== "CREDENTIALS") assert.deepEqual(ai, { provider: null, hasKey: false });
        await page.getByRole("button", { name: "Open AI", exact: true }).click();
        await dictate(page, page.getByRole("textbox", { name: "AI instruction" }), microphone, "editor");
        await page.getByRole("button", { name: "Close AI", exact: true }).click();
      }
      await page.getByRole("button", { name: "Chat", exact: true }).click();
      const input = page.locator(".chat-page textarea");
      if (microphone) await dictate(page, input, microphone, "Chat");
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
    },
    profile,
    false,
    undefined,
    microphone?.path,
  );
  await run(async (page) => {
    const [doc] = await documents(page);
    assert.deepEqual(await file(page, doc, "read"), saved);
    await model(page, "remove");
    assert.equal((await settings(page)).model.status, "absent");
    assert.deepEqual(await file(page, doc, "read"), saved);
  }, profile);
}
