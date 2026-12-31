import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect } from "@playwright/test";
import { desktopPointer } from "./editor-smoke.mjs";
import { checkTone } from "./system-audio.mjs";

// The parent owns all devices. It only accepts three empty, ordered markers
// inside its private directory. No path, process or device ID comes from IPC.
function request(name) {
  console.log("Windows endpoint transition", name);
  writeFileSync(join(process.env.RUNNER_TEMP, "plumb-audio-probe", name), "", { flag: "wx" });
}

function observeInputs() {
  const start = MediaRecorder.prototype.start;
  window.inputLog = [];
  MediaRecorder.prototype.start = function (...args) {
    const tracks = this.stream.getAudioTracks();
    const device = ["SarTest In 1", "SarOther In 1", "SarOther In 2"].find((name) => tracks[0]?.label.includes(name));
    if (tracks.length !== 1 || !device) throw Error("Unexpected Windows input");
    const entry = { device, stopped: false, bytes: 0 };
    window.inputLog.push(entry);
    this.addEventListener("dataavailable", ({ data }) => {
      entry.bytes += data.size;
    });
    this.addEventListener("stop", () => {
      entry.stopped = true;
    });
    Object.defineProperty(entry, "released", { enumerable: true, get: () => tracks[0].readyState === "ended" });
    return start.apply(this, args);
  };
}

async function waitForInput(page, name) {
  await expect
    .poll(
      () =>
        page.evaluate(async (name) => {
          const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
          if (!name) return inputs.length === 0;
          return inputs.some((d) => d.label.includes(name + " In 1"));
        }, name),
      { timeout: 40000, intervals: [500, 1000] },
    )
    .toBe(true);
}

export async function deviceSmoke({ run, ipc, scratch, library, playAudio, chooseMicrophone }) {
  const blocked = process.env.PLUMB_AUDIO_STAGE === "blocked";
  const profile = join(scratch, blocked ? "system-denial" : "device-changes");
  const marker = "System input recovery";
  let workspace;
  const assets = async (page) => {
    const note = (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.markdown.includes(marker));
    return [...(note?.markdown ?? "").matchAll(/\/api\/audio\/([a-f0-9-]+)/g)].map((m) => m[1]);
  };
  await run(async (page, pid) => {
    assert.deepEqual(await ipc(page, "ai_settings", {}), { provider: null, hasKey: false });
    workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await page.reload();
    await page.evaluate(observeInputs);
    // Windows Settings takes focus during both selection and restoration.
    async function focusPlumb() {
      const pointer = await desktopPointer(page, pid);
      try {
        await pointer.send("focus");
      } finally {
        pointer.close();
      }
    }
    const log = () => page.evaluate(() => window.inputLog.map((entry) => ({ ...entry })));
    const rich = page.locator(".ProseMirror").first();
    const button = (name, root = page) => root.getByRole("button", { name, exact: true });
    await rich.click();
    await page.keyboard.insertText(marker);
    for (let i = 0; i < (blocked ? 1 : 2); i++) {
      await rich.press("Control+End");
      await rich.press("Enter");
      await page.keyboard.type("/audio");
      await page.getByRole("menuitem", { name: "Audio", exact: true }).click();
      await expect(button("Record", rich)).toHaveCount(i + 1);
    }
    const blocks = rich.locator(".kakdela-audio");
    const first = blocks.first();
    const second = blocks.last();
    await chooseMicrophone(page, pid, button("Record", first), "Allow");
    if (blocked) {
      const error = first.getByText("Microphone access denied", { exact: true });
      await expect(error).toBeVisible({ timeout: 15000 });
      assert.deepEqual(await log(), []);
      assert.deepEqual(await assets(page), []);
      console.log("System denial prevented recording");
      return;
    }
    await expect(button("Stop recording", first)).toBeVisible({ timeout: 15000 });
    await button("Record", second).click();
    await expect(second.getByText("Another recording is using the microphone", { exact: true })).toBeVisible();
    await delay(4200);
    const current = await log();
    assert.equal(current.length, 1);
    assert(current[0].device === "SarTest In 1" && !current[0].released && current[0].bytes > 0);
    request("unplug");
    await expect(first.getByRole("alert")).toContainText("Microphone unavailable", { timeout: 30000 });
    await expect(button("Save recording as…", first)).toBeVisible();
    assert.deepEqual(await assets(page), []);
    assert((await log())[0].released && (await log())[0].stopped);
    await waitForInput(page, null);
    await button("Record", second).click();
    await expect(second.getByText("Microphone not found", { exact: true })).toBeVisible({ timeout: 15000 });
    assert.equal((await log()).length, 1);
    await button("Retry", first).click();
    await expect.poll(async () => (await assets(page)).length, { timeout: 15000 }).toBe(1);
    const [id] = await assets(page);
    const item = await ipc(page, "attachment_src", { id });
    await checkTone(join(library, "media", item.filename), 1);
    request("change");
    const selected = () =>
      [1, 2].filter((n) => existsSync(join(process.env.RUNNER_TEMP, "plumb-audio-probe", "selected-" + n)));
    await expect.poll(() => selected().length, { timeout: 60000 }).toBe(1);
    const expected = "SarOther In " + selected()[0];
    await focusPlumb();
    await expect
      .poll(
        () =>
          page.evaluate(async (name) => {
            const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
            return (
              [1, 2].every((n) => inputs.some((d) => d.label.includes("SarOther In " + n))) &&
              inputs.some((d) => d.deviceId === "default" && d.label.includes(name))
            );
          }, expected),
        { timeout: 15000 },
      )
      .toBe(true);
    await playAudio(first.locator("audio"));
    await first.locator("audio").evaluate((a) => a.pause());
    await button("Open AI").click();
    const prompt = page.getByRole("textbox", { name: "AI instruction" });
    await expect(prompt).toBeFocused();
    await button("Start dictation").click();
    await expect(button("Convert to text")).toBeVisible();
    await delay(1500);
    await button("Cancel recording").click();
    await expect(prompt).toBeFocused();
    await prompt.press("Escape");
    await expect.poll(async () => (await log())[1]?.released).toBe(true);
    request("reconnect");
    await waitForInput(page, "SarTest");
    await focusPlumb();
    await button("Chat").click();
    const draft = page.locator(".chat-page textarea");
    await expect(draft).toBeFocused();
    await button("Start dictation").click();
    await expect(button("Convert to text")).toBeVisible();
    await delay(1500);
    await page.keyboard.press("Escape");
    await expect(draft).toBeFocused();
    await expect(draft).toHaveValue("");
    await expect.poll(async () => (await log()).filter((e) => e.stopped && e.released).length).toBe(3);
    const entries = await log();
    console.log("Windows device history", entries);
    assert(entries.every((entry) => entry.bytes > 0));
    assert.deepEqual(
      entries.map((e) => e.device),
      ["SarTest In 1", expected, "SarTest In 1"],
    );
    assert.deepEqual(await assets(page), [id]);
  }, profile);
}
