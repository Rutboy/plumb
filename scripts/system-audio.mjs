import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";

const execute = promisify(execFile);
const limit = 10800;

// Run inside the disposable WebView, after checking the library and Windows endpoints.
// Count bytes only. Return the original promises and leave media and IPC data intact.
export function observeRecording() {
  const recorderStart = MediaRecorder.prototype.start;
  const send = window.fetch;
  const append = window.__TAURI_INTERNALS__.convertFileSrc("append_recording", "ipc");
  const stats = { chunks: 0, bytes: 0, replies: 0, committed: 0, outstanding: 0, peak: 0, errors: 0 };
  window.recordingStats = stats;
  MediaRecorder.prototype.start = function (...args) {
    const tracks = this.stream.getAudioTracks();
    if (stats.start || tracks.length !== 1 || !tracks[0].label.includes("SarTest In 1"))
      throw new Error("Expected one synthetic Windows input");
    stats.start = performance.now();
    this.addEventListener("dataavailable", ({ data }) => {
      if (!data.size) return;
      stats.chunks++;
      stats.bytes += data.size;
      stats.outstanding += data.size;
      stats.peak = Math.max(stats.peak, stats.outstanding);
    });
    this.addEventListener("stop", () => {
      stats.elapsed = performance.now() - stats.start;
      stats.released = tracks.every((track) => track.readyState === "ended");
    });
    return recorderStart.apply(this, args);
  };
  window.fetch = function (...args) {
    const result = send.apply(this, args);
    if (args[0] === append) {
      // The raw append frame includes a 36-byte UUID and a 4-byte sequence.
      const size = args[1].body.byteLength - 40;
      result.then(
        (response) => {
          if (response.headers.get("Tauri-Response") !== "ok" || !(size > 0 && size <= stats.outstanding)) {
            stats.errors++;
            return;
          }
          stats.replies++;
          stats.committed += size;
          stats.outstanding -= size;
        },
        () => stats.errors++,
      );
    }
    return result;
  };
}

async function sample(pid) {
  const options = { windowsHide: true, timeout: 15000 };
  const { stdout } = await execute(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-File", resolve("scripts/performance-tree.ps1"), "-RootProcess", String(pid)],
    options,
  );
  const processes = [JSON.parse(stdout)].flat();
  assert(processes.some((p) => p.ProcessId === pid));
  const sum = (field) => processes.reduce((total, p) => total + Number(p[field]), 0);
  // Enumerate the directory without trying to open a delete-on-close file.
  const files = await execute(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'; $root=Get-Item -LiteralPath $env:PLUMB_TEST_LIBRARY; ConvertTo-Json -Compress -InputObject @($root.GetFiles('.tmp*') | ForEach-Object Length)",
    ],
    options,
  );
  const lengths = JSON.parse(files.stdout);
  return {
    workingSet: sum("WorkingSetSize"),
    privateBytes: sum("PrivatePageCount"),
    rendererPrivate: processes.filter((p) => p.Role === "renderer").reduce((n, p) => n + Number(p.PrivatePageCount), 0),
    temporaryFiles: lengths.length,
    temporaryBytes: lengths.reduce((n, x) => n + x, 0),
  };
}

// Isolate debugger retention from the recorder. Repeat the same IPC load in
// the same renderer, following the attached/detached control in performance-desktop.
// These are synthetic bytes, never published or passed to a decoder.
export async function recordingMemory(page, pid, endpoint) {
  const origin = await page.evaluate(() => performance.timeOrigin);
  const chunks = 10588;
  const size = 8313;
  const batch = async ({ chunks, size, detached }) => {
    const write = async () => {
      const { invoke } = window.__TAURI_INTERNALS__;
      const id = await invoke("begin_recording", { extension: "webm" });
      try {
        const prefix = new TextEncoder().encode(id);
        let committed = 0;
        for (let sequence = 0; sequence < chunks; sequence++) {
          const chunk = new Blob([new Uint8Array(size).fill(sequence % 251)]);
          const body = new Uint8Array(40 + chunk.size);
          body.set(prefix);
          new DataView(body.buffer).setUint32(36, sequence, true);
          body.set(new Uint8Array(await chunk.arrayBuffer()), 40);
          await invoke("append_recording", body);
          committed += chunk.size;
        }
        return committed;
      } finally {
        await invoke("discard_recording", { id });
      }
    };
    if (!detached) return write();
    setTimeout(async () => {
      try {
        document.title = "Committed " + (await write());
      } catch {
        document.title = "Recording control failed";
      }
    }, 2000);
  };
  console.log("Before IPC", await sample(pid));
  assert.equal(await page.evaluate(batch, { chunks, size, detached: false }), chunks * size);
  await delay(3500);
  const attached = await sample(pid);
  assert.equal(attached.temporaryFiles, 0);
  console.log("Attached IPC", attached);
  await page.evaluate(batch, { chunks, size, detached: true });
  await page.context().browser().close();
  // Sample from outside WebView2 without reconnecting mid-batch.
  for (let i = 1; i <= 30; i++) {
    await delay(10000);
    const reading = await sample(pid);
    console.log("Detached IPC", i, reading);
    if (i >= 8 && reading.temporaryFiles === 0) break;
  }
  const connection = await chromium.connectOverCDP(endpoint);
  try {
    const resumed = connection.contexts()[0].pages()[0];
    assert.equal(await resumed.evaluate(() => performance.timeOrigin), origin);
    assert.equal(await resumed.title(), "Committed " + chunks * size);
    const final = await sample(pid);
    assert.equal(final.temporaryFiles, 0);
    console.log("Reattached after two identical batches", chunks * size, final);
  } finally {
    await connection.close();
  }
}

// Decode just one second per sample, independently of the bundled helpers.
export async function checkTone(path, offset) {
  const { stdout } = await execute(
    process.env.PLUMB_TEST_RECORDING_ENCODER,
    [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-ss",
      String(offset),
      "-i",
      path,
      "-t",
      "1",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-f",
      "s16le",
      "pipe:1",
    ],
    { encoding: "buffer", timeout: 15000, windowsHide: true },
  );
  const samples = stdout.length / 2;
  assert(samples >= 15900);
  let energy = 0,
    sine = 0,
    cosine = 0;
  for (let i = 0; i < samples; i++) {
    const value = stdout.readInt16LE(i * 2);
    const angle = (2 * Math.PI * 440 * i) / 16000;
    energy += value * value;
    sine += value * Math.sin(angle);
    cosine += value * Math.cos(angle);
  }
  const rms = Math.sqrt(energy / samples);
  const fraction = energy ? (2 * (sine * sine + cosine * cosine)) / (samples * energy) : 0;
  console.log("Independent 440 Hz check", { offset, samples, rms, fraction });
  assert(rms > 32 && fraction > 0.35, "Expected the Windows test signal");
}

async function untilSaved(page, pid, rich, long) {
  const deadline = Date.now() + (long ? limit + 1800 : 90) * 1000;
  let nextSample = 0,
    clockChecked = false,
    draftSeen = false;
  const audio = rich.locator("audio").last();
  for (;;) {
    const stats = await page.evaluate(() => window.recordingStats);
    assert(
      stats.start && !stats.errors && stats.peak <= 8 * 1024 * 1024 && stats.bytes <= 128 * 1024 * 1024,
      JSON.stringify(stats),
    );
    if (stats.elapsed != null && (await rich.locator("audio").count()) === (long ? 2 : 1)) {
      console.log("Final capture counters", stats);
      assert(
        stats.released &&
          stats.chunks > 0 &&
          stats.replies === stats.chunks &&
          stats.committed === stats.bytes &&
          stats.outstanding === 0,
      );
      if (long) {
        assert(clockChecked && draftSeen && stats.elapsed >= limit * 1000 && stats.elapsed < (limit + 5) * 1000);
      }
      return audio;
    }
    assert(Date.now() < deadline, "Recording or finalization timed out");
    if (stats.elapsed != null && long) assert(stats.elapsed >= limit * 1000, JSON.stringify(stats));
    if (await rich.locator('.kakdela-audio[data-phase="upload-error"], .kakdela-audio [role="alert"]').count())
      throw Error("Unexpected recording error " + JSON.stringify(stats));
    if (Date.now() >= nextSample) {
      const metrics = await sample(pid);
      const clock = await rich.locator(".kakdela-audio-recorder output").allTextContents();
      console.log("Recording sample", { ...metrics, ...stats, clock });
      if (!stats.elapsed && clock.length === 1) {
        assert.match(clock[0], /^\d\d:\d\d:\d\d$/);
        if (/^(01|02):/.test(clock[0])) clockChecked = true;
        if (metrics.temporaryFiles === 1 && stats.committed > 16 * 1024 * 1024) draftSeen = true;
        if (stats.chunks >= 4) assert(stats.committed > 0 && stats.replies > 0, "Missing IPC acknowledgements");
      }
      nextSample = Date.now() + (stats.elapsed ? 10000 : 60000);
    }
    await delay(!long || stats.elapsed ? 500 : 5000);
  }
}

export async function systemAudioSmoke({ run, ipc, scratch, library, playAudio, chooseMicrophone }) {
  const profile = join(scratch, "system-audio");
  const marker = "Windows system recording";
  let workspace;
  const ids = async (page) => {
    const note = (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.markdown.includes(marker));
    return [...(note?.markdown ?? "").matchAll(/\/api\/audio\/([a-f0-9-]+)/g)].map((m) => m[1]);
  };
  const assets = [];
  for (const long of [false, true]) {
    await run(async (page, pid) => {
      if (!long) {
        workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
        await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
        await page.reload();
      }
      const rich = page.locator(".ProseMirror").first();
      const button = (name) => rich.getByRole("button", { name, exact: true });
      if (long) {
        assert.deepEqual(await ids(page), assets);
        await playAudio(rich.locator("audio"));
        await rich.locator("audio").evaluate((a) => a.pause());
      }
      await rich.click();
      await rich.press("Control+End");
      if (!long) await page.keyboard.insertText(marker);
      await rich.press("Enter");
      await page.keyboard.type("/audio");
      await page.getByRole("menuitem", { name: "Audio", exact: true }).click();
      await page.evaluate(observeRecording);
      console.log("Before recording", { long, ...(await sample(pid)) });
      if (!long) {
        await chooseMicrophone(page, pid, button("Record"), "Cancel");
        await expect(rich.getByText("Microphone access denied", { exact: true })).toBeVisible();
        assert.equal(await page.evaluate(() => window.recordingStats.start), undefined);
        assert.deepEqual(await ids(page), []);
      }
      await chooseMicrophone(page, pid, button("Record"), "Allow");
      try {
        await expect(button("Stop recording")).toBeVisible({ timeout: 15000 });
      } catch (error) {
        console.error("Capture did not start", {
          denied: await rich.getByText("Microphone access denied", { exact: true }).isVisible(),
          absent: await rich.getByText("Microphone not found", { exact: true }).isVisible(),
          unavailable: await rich.getByText("Microphone unavailable", { exact: true }).isVisible(),
          stats: await page.evaluate(() => window.recordingStats),
        });
        throw error;
      }
      if (!long) {
        await delay(3100);
        await button("Pause recording").click();
        await expect(button("Resume recording")).toBeVisible();
        const clock = rich.locator(".kakdela-audio-recorder output");
        const paused = await clock.innerText();
        await delay(2500);
        assert.equal(await clock.innerText(), paused);
        await button("Resume recording").click();
        await expect(button("Pause recording")).toBeVisible();
        await delay(3100);
        await button("Stop recording").click();
      }
      const audio = await untilSaved(page, pid, rich, long);
      await expect.poll(async () => (await ids(page)).length, { timeout: 15000 }).toBe(assets.length + 1);
      const references = await ids(page);
      assert.deepEqual(references.slice(0, -1), assets);
      const id = references.at(-1);
      assert(!assets.includes(id));
      assets.push(id);
      const item = await ipc(page, "attachment_src", { id });
      assert.match(item.filename, /\.m4a$/);
      assert(item.size > 0 && item.size <= 120 * 1024 * 1024);
      await playAudio(audio);
      const duration = await audio.evaluate((a) => {
        a.pause();
        return a.duration;
      });
      console.log("Saved recording", { duration, bytes: item.size, ...(await sample(pid)) });
      assert(long ? duration >= limit - 5 && duration <= limit : duration > 5 && duration < 8);
      for (const offset of [1, duration - 2]) await checkTone(join(library, "media", item.filename), offset);
    }, profile);
  }
  await run(async (page, pid) => {
    assert.deepEqual(await ids(page), assets);
    const audio = page.locator(".ProseMirror audio");
    await expect(audio).toHaveCount(2);
    await playAudio(audio.last());
    assert.equal((await sample(pid)).temporaryFiles, 0);
  }, profile);
  console.log("WebView2 system capture, pause, automatic stop and restart passed");
}
