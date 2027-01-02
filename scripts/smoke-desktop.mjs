import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join, normalize, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";
import { checkFileDrop, desktopPointer, editorSmoke, reopenMoved } from "./editor-smoke.mjs";
import { requireWindowsInstall } from "./require-hosted.mjs";

const exe = process.env.PLUMB_TEST_INSTALL;
assert(!process.argv.slice(2).includes("-"), "Pass desktop options as complete arguments");
assert(
  process.platform === "win32" && exe && existsSync(exe),
  "Set PLUMB_TEST_INSTALL to the installed Windows plumb.exe",
);
assert(process.env.APPDATA, "APPDATA is required for the disposable-profile check");
if (
  process.argv.includes("--transfer") ||
  process.argv.includes("--parity") ||
  process.argv.includes("--calendar-access") ||
  process.argv.includes("--calendar-wire") ||
  process.argv.includes("--meetings") ||
  process.argv.includes("--subscriptions") ||
  process.argv.includes("--calendar-import") ||
  process.argv.includes("--storage") ||
  process.argv.includes("--storage-window") ||
  process.argv.includes("--ai") ||
  process.argv.includes("--media-guards") ||
  process.argv.includes("--media-cancel") ||
  process.argv.includes("--media-notes") ||
  process.argv.includes("--media-files") ||
  process.argv.includes("--chat-video") ||
  process.argv.includes("--tinyasr") ||
  process.argv.includes("--chat-search-seed") ||
  process.argv.includes("--chat-search") ||
  process.argv.includes("--chat") ||
  process.argv.includes("--audio-ai") ||
  process.argv.includes("--recording-memory") ||
  process.argv.includes("--recording") ||
  process.argv.includes("--video") ||
  process.argv.includes("--workspace-preference") ||
  process.argv.includes("--stage-six")
) {
  assert(process.env.PLUMB_TEST_LIBRARY, "This test requires an explicit disposable PLUMB_TEST_LIBRARY");
  assert.notEqual(
    resolve(process.env.PLUMB_TEST_LIBRARY).toLowerCase(),
    join(process.env.APPDATA, "app.plumb.desktop").toLowerCase(),
    "This test cannot target the standard Plumb directory",
  );
}
const scratch = resolve(".tooling", "desktop-smoke");
const library = process.env.PLUMB_TEST_LIBRARY
  ? resolve(process.env.PLUMB_TEST_LIBRARY)
  : join(process.env.APPDATA, "app.plumb.desktop");
const systemAudio = process.argv.includes("--system-audio");
if (systemAudio) {
  assert.deepEqual(process.argv.slice(2), ["--system-audio"]);
  assert.equal(process.env.ACCEPTANCE_HOST, "github-hosted");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(process.env.GITHUB_REPOSITORY, "Rutboy/plumb");
  assert.equal(process.env.WINDOWS_AUDIO_PROBE, "true");
  if (process.env.PLUMB_AUDIO_STAGE === "long") assert.equal(process.env.WINDOWS_AUDIO_CAPTURE, "true");
  else {
    assert.equal(process.env.WINDOWS_AUDIO_DEVICES, "true");
    assert(["blocked", "devices"].includes(process.env.PLUMB_AUDIO_STAGE));
  }
  assert.match(process.env.PLUMB_TEST_ROUTER ?? "", /^[1-9]\d*$/);
  assert(!process.env.PLUMB_TEST_RECORD && !process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS);
  assert.equal(library, join(process.env.RUNNER_TEMP, "plumb-audio-probe", "library"));
  assert(!existsSync(library));
}
const marker = join(library, ".plumb-smoke-profile");
const hosted = process.argv.some((s) => s.startsWith("--ci-") || s === "--native-backup");
const upgradeBackup = process.argv[2] === "--ci-upgrade-backup";
const upgradeSource = process.argv[3] ?? "0.9.0";
if (upgradeBackup) {
  assert(process.argv.length <= 4 && ["0.9.0", "0.15.0"].includes(upgradeSource));
  requireWindowsInstall("installed");
  assert.equal(readFileSync(marker, "utf8"), "Synthetic upgrade fixture");
  await promisify(execFile)(process.execPath, ["scripts/installed-library.mjs", "compare", upgradeSource]);
} else if (hosted) {
  requireWindowsInstall(process.env.PLUMB_OFFLINE_RULE ? "offline" : "installed");
  assert(!existsSync(library));
}
let scale;
const profiling = process.argv.includes("--performance");
if (profiling) {
  assert([resolve(".tooling/perf/library"), resolve(".tooling/perf/candidate/library")].includes(library));
  assert(!existsSync(library), "Performance runs require a fresh directory");
}
if (process.argv.includes("--chat-search-seed")) assert(!existsSync(library), "Use a fresh upgrade fixture");
if (process.argv.includes("--chat-search")) {
  assert.equal(readFileSync(marker, "utf8"), "Created for the local Plumb installed-app test.\n");
  assert(existsSync(join(library, ".chat-search-seed")));
}
if (existsSync(join(library, "plumb.sqlite3")))
  assert(existsSync(marker), "Use a disposable Windows account or a fresh Plumb library");
if (process.argv.includes("--recording-memory")) {
  assert.deepEqual(process.argv.slice(2), ["--recording-memory"]);
  assert(!existsSync(library), "Recording memory measurements require a fresh library");
}
if (process.argv.includes("--calendar-access")) {
  assert(!existsSync(library), "Use a fresh disposable calendar access library");
}
if (
  ["--media-guards", "--media-cancel", "--media-notes", "--media-files", "--chat-video"].some((option) =>
    process.argv.includes(option),
  )
) {
  assert(!existsSync(library), "Media scenarios require a fresh disposable library");
}
if (process.argv.includes("--stage-six")) {
  assert.deepEqual(process.argv.slice(2), ["--stage-six"]);
  assert(!existsSync(library), "Stage 6 needs a new, empty test library");
}
if (process.argv.includes("--workspace-preference")) {
  assert(!existsSync(join(library, "plumb.sqlite3")), "Workspace preference checks require an empty library");
}
mkdirSync(library, { recursive: true });
writeFileSync(marker, "Created for the local Plumb installed-app test.\n");
mkdirSync(scratch, { recursive: true });
const fixture = randomUUID().slice(0, 8);
const failures = [];
const network = [];
const runFile = promisify(execFile);
const localHosts = ["tauri.localhost", "ipc.localhost", "asset.localhost"];
const testRecording = process.env.PLUMB_TEST_RECORD === "1";
const testConsent = process.argv.includes("--consent");
if (testConsent) {
  assert(testRecording && process.argv.includes("--recording") && process.env.ACCEPTANCE_HOST === "github-hosted");
}
const testDownloads = process.env.PLUMB_TEST_DOWNLOADS;

async function getPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function creationRowLayout(row) {
  return row.evaluate((element) => {
    const buttons = [...element.querySelectorAll("button")];
    const rectangles = buttons.map((button) => button.getBoundingClientRect());
    const label = buttons[0].querySelector(".regular-note-create-label");
    const style = getComputedStyle(element);
    return {
      names: buttons.map((button) => button.getAttribute("aria-label")),
      x: rectangles.map((rectangle) => rectangle.x),
      y: rectangles.map((rectangle) => rectangle.y),
      layoutY: buttons.map((button) => button.offsetTop),
      widths: rectangles.map((rectangle) => rectangle.width),
      heights: rectangles.map((rectangle) => rectangle.height),
      layoutHeights: buttons.map((button) => button.offsetHeight),
      gap: Number.parseFloat(style.gap),
      wrap: style.flexWrap,
      rowWidth: element.getBoundingClientRect().width,
      overflows: element.scrollWidth > element.clientWidth,
      labelVisible: getComputedStyle(label).display !== "none",
      grow: getComputedStyle(buttons[0]).flexGrow,
    };
  });
}

async function expectOneCreationRow(row, size, gap, labelVisible = true) {
  const layout = await creationRowLayout(row);
  expect(layout.names).toEqual(["Новая заметка", "Новая папка", "Новая доска"]);
  expect(layout.wrap).toBe("nowrap");
  expect(layout.gap).toBe(gap);
  // Transformed mobile sheets can introduce subpixel floating-point noise.
  for (const height of layout.heights) expect(height).toBeCloseTo(size, 2);
  expect(layout.widths[1]).toBeCloseTo(size, 2);
  expect(layout.widths[2]).toBeCloseTo(size, 2);
  expect(layout.grow).toBe("1");
  expect(layout.labelVisible).toBe(labelVisible);
  expect(layout.overflows).toBe(false);
  expect(Math.max(...layout.y) - Math.min(...layout.y)).toBeLessThan(1);
  expect(Math.abs(layout.widths.reduce((sum, width) => sum + width, 0) + 2 * gap - layout.rowWidth)).toBeLessThan(1);
  return layout;
}

async function requestClose(pid) {
  await runFile(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `if (!(Get-Process -Id ${pid}).CloseMainWindow()) { exit 1 }`],
    { windowsHide: true },
  );
}

async function run(perform, profile, crash = false, onImportClose, microphoneFile) {
  assert(!microphoneFile || (testRecording && process.argv.includes("--tinyasr")));
  const port = await getPort();
  const endpoint = `http://127.0.0.1:${port}`;
  // The test WebView has a loopback-only reject proxy even before CDP attaches.
  const rejectProxy = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await once(rejectProxy, "listening");
  const started = Date.now();
  const processHandle = spawn(exe, [], {
    cwd: scratch,
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: profile ?? join(scratch, `webview-${port}`),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
        `--remote-debugging-port=${port}`,
        "--remote-debugging-address=127.0.0.1",
        '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost, EXCLUDE asset.localhost"',
        `--proxy-server=http://127.0.0.1:${rejectProxy.address().port}`,
        `--proxy-bypass-list=localhost;127.0.0.1;${localHosts.join(";")}`,
        "--disable-background-networking",
        "--disable-quic",
        ...(scale ? ["--force-device-scale-factor=" + scale] : []),
        ...(testRecording ? ["--use-fake-device-for-media-stream"] : []),
        ...(testRecording && !testConsent ? ["--use-fake-ui-for-media-stream"] : []),
        ...(microphoneFile ? [`--use-file-for-fake-audio-capture="${microphoneFile}%noloop"`] : []),
      ].join(" "),
    },
  });
  let browser;
  try {
    const deadline = Date.now() + 20000;
    for (;;) {
      assert.equal(processHandle.exitCode, null, "Plumb exited during startup");
      try {
        browser = await chromium.connectOverCDP(endpoint, { timeout: 800 });
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await delay(profiling ? 20 : 350);
      }
    }
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 10000 }));
    page.on("pageerror", (error) => failures.push(error.message));
    await context.route(
      (url) => ["http:", "https:"].includes(url.protocol) && !localHosts.includes(url.hostname),
      async (route) => {
        network.push(new URL(route.request().url()).origin);
        await route.abort("internetdisconnected");
      },
    );
    if (profiling) await page.locator(".journal-navigation-desktop > nav").waitFor({ timeout: 120000 });
    else if (scale) {
      await expect(page.locator(".ProseMirror").first()).toBeVisible({ timeout: 20000 });
      if (await page.evaluate(() => innerWidth < 768)) {
        await expect(page.getByRole("button", { name: "Open navigation" })).toBeVisible();
      } else {
        await expect(page.locator(".journal-navigation-desktop > nav")).toBeVisible();
      }
    } else await expect(page.locator(".journal-navigation-desktop > nav")).toBeVisible({ timeout: 20000 });
    // Guard every launch, including restarts, before fixtures or failure screenshots.
    assert.equal(
      normalize(await ipc(page, "media_root", {})).toLowerCase(),
      join(library, "media").toLowerCase(),
      "Executable uses the wrong test library",
    );
    page.setDefaultTimeout(7500);
    try {
      await perform(page, processHandle.pid, endpoint, started);
    } catch (error) {
      await page.screenshot({ path: join(scratch, "smoke-error.png") }).catch(() => undefined);
      console.error(failures);
      throw error;
    }
    if (crash) {
      const exited = once(processHandle, "exit");
      assert(processHandle.kill("SIGKILL"));
      await exited;
      return;
    }
    await requestClose(processHandle.pid);
    if (onImportClose) {
      // The cancellation response may reach the renderer before the close event.
      // Only a confirmed busy notice warrants a second close request.
      if (await onImportClose(page)) await requestClose(processHandle.pid);
    }
    if (processHandle.exitCode === null) {
      await Promise.race([
        once(processHandle, "exit"),
        delay(profiling ? 180000 : 10000, undefined, { ref: false }).then(() => {
          throw new Error("Plumb did not close");
        }),
      ]);
    }
    if (onImportClose) assert.equal(processHandle.exitCode, 0, "Import cancellation must exit normally");
  } finally {
    await browser?.close().catch(() => undefined);
    if (processHandle.exitCode === null) processHandle.kill();
    await new Promise((resolve) => rejectProxy.close(resolve));
  }
}

function ipc(page, command, args) {
  return page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
}

function importFixture(page, name, contents) {
  return page.evaluate(
    async ({ name, contents }) => {
      const filename = new TextEncoder().encode(name);
      const data = Uint8Array.from(atob(contents), (value) => value.charCodeAt(0));
      const blob = new Uint8Array(4 + filename.length + data.length);
      new DataView(blob.buffer).setUint32(0, filename.length, true);
      blob.set(filename, 4);
      blob.set(data, 4 + filename.length);
      return window.__TAURI_INTERNALS__.invoke("paste_attachment", blob);
    },
    { name, contents: contents.toString("base64") },
  );
}

function silentWav() {
  const samples = 1600;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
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
  wav.writeUInt32LE(samples * 2, 40);
  return wav;
}

async function dropMedia(page, target, file) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const session = await page.context().newCDPSession(page);
  try {
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + 25,
        y: box.y + 10,
        data: { items: [], files: [file], dragOperationsMask: 1 },
      });
    }
  } finally {
    await session.detach();
  }
}

async function playAudio(audio) {
  await expect.poll(() => audio.evaluate((node) => node.readyState)).toBeGreaterThan(0);
  await audio.evaluate((node) => node.play());
  await expect.poll(() => audio.evaluate((node) => node.currentTime)).toBeGreaterThan(0);
}

const mediaDialog = (pid, token, action, fixtureType = action === "Save" ? "Audio" : "Video") =>
  runFile(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      resolve("scripts/smoke-file-dialog.ps1"),
      "-AppId",
      String(pid),
      "-Token",
      token,
      "-Action",
      action,
      "-FixtureType",
      fixtureType,
    ],
    { windowsHide: true, timeout: 18000 },
  );

async function saveAudioDialog(page, pid, token, path, verify) {
  await mediaDialog(pid, token, "Save");
  console.log("Native Save dialog closed after synthetic path verification");
  try {
    await verify();
  } catch (error) {
    // Report only synthetic counts, never paths, user content or dialog text.
    const files = readdirSync(scratch, { withFileTypes: true }).filter(
      (entry) => entry.isFile() && entry.name.includes(token),
    );
    console.error("Missing audio export", {
      doubleExtension: existsSync(path + ".m4a"),
      matchingFiles: files.length,
      exportError: await page.getByText("The file could not be saved", { exact: true }).isVisible(),
    });
    throw error;
  }
}

async function decodeFixture(path) {
  const decoder = process.env.PLUMB_TEST_RECORDING_ENCODER;
  assert(decoder && existsSync(decoder));
  const { stdout } = await runFile(
    decoder,
    ["-nostdin", "-v", "error", "-xerror", "-i", path, "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"],
    { encoding: "buffer", windowsHide: true, timeout: 10000 },
  );
  return stdout;
}

async function recordingPcm(path) {
  const stdout = await decodeFixture(path);
  let peak = 0;
  for (let i = 0; i < stdout.length; i += 2) peak = Math.max(peak, Math.abs(stdout.readInt16LE(i)));
  assert(stdout.length > 32000 && peak > 128, "Expected audible recovered audio over 1 s");
  return stdout;
}

// Exercise native input and foreground activation as well as the WebView click.
// Never handle a permission prompt until the exact Record control received the gesture.
async function chooseMicrophone(page, pid, record, choice) {
  assert(systemAudio || testConsent);
  await record.click({ trial: true });
  const point = await record.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    if (!button.contains(document.elementFromPoint(x, y))) throw Error("Record control obscured");
    window.recordGesture = null;
    button.addEventListener(
      "click",
      (event) => {
        window.recordGesture = {
          trusted: event.isTrusted,
          active: navigator.userActivation.isActive,
          focused: document.hasFocus(),
        };
      },
      { once: true, capture: true },
    );
    return [x, y];
  });
  const mouse = await desktopPointer(page, pid);
  try {
    await mouse.send("down", point);
    await mouse.send("up", point);
  } finally {
    mouse.close();
  }
  await page.waitForFunction(() => window.recordGesture);
  const gesture = await page.evaluate(() => window.recordGesture);
  console.log("Record gesture", gesture);
  assert(gesture.trusted && gesture.active && gesture.focused);
  if (process.env.PLUMB_AUDIO_STAGE === "blocked") {
    // The OS may deny access before a site consent prompt appears.
    await delay(1500);
    if (await page.getByText("Microphone access denied", { exact: true }).isVisible()) return;
  }
  try {
    const { stdout } = await runFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        resolve("scripts/smoke-microphone.ps1"),
        "-AppId",
        String(pid),
        "-Choice",
        choice,
      ],
      { windowsHide: true, timeout: 18000 },
    );
    console.log("Plumb microphone dialog", choice, stdout.trim());
  } catch (error) {
    console.error(
      "Microphone request state",
      await page.evaluate(() => ({
        local: location.origin === "http://tauri.localhost",
        secure: isSecureContext,
        visible: !document.hidden,
        hasMedia: !!navigator.mediaDevices,
        blocks: Array.from(document.querySelectorAll(".kakdela-audio"), (block) => ({
          phase: block.dataset.phase,
          error:
            [
              "Microphone access denied",
              "Microphone unavailable",
              "Microphone not found",
              "Could not record audio",
            ].find((message) => block.querySelector('[role="alert"]')?.textContent === message) ?? "none or other",
        })),
      })),
    );
    throw error;
  }
}

// Only short, synthetic WebView2 recordings. Stall the third read until Stop
// so Rust has already committed two chunks before the injected read failure.
async function recordAndRetry(page, rich, pid) {
  assert(testRecording);
  const button = (name) => page.getByRole("button", { name, exact: true });
  await rich.press("Control+End");
  await rich.press("Enter");
  await page.keyboard.type("/audio");
  await page.getByRole("menuitem", { name: "Audio", exact: true }).click();
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    const prefix = [];
    Blob.prototype.arrayBuffer = async function () {
      if (!this.type.startsWith("audio/")) return read.call(this);
      if (prefix.length < 2) {
        prefix.push(this);
        return read.call(this);
      }
      Blob.prototype.arrayBuffer = read;
      await new Promise((resolve) => {
        window.failChunkRead = resolve;
        window.webmPrefix = new Blob(prefix, { type: this.type });
      });
      throw new Error("Synthetic recording chunk read failure");
    };
  });
  if (testConsent) {
    await chooseMicrophone(page, pid, button("Record"), "Cancel");
    await expect(rich.getByText("Microphone access denied", { exact: true })).toBeVisible();
    await expect(rich.locator("audio")).toHaveCount(0);
    await chooseMicrophone(page, pid, button("Record"), "Allow");
  } else {
    await button("Record").click();
  }
  await expect(button("Stop recording")).toBeVisible();
  await delay(400);
  await button("Pause recording").click();
  await expect(button("Resume recording")).toBeVisible();
  await button("Resume recording").click();
  await expect(button("Pause recording")).toBeVisible();
  await page.waitForFunction(() => !!window.failChunkRead, undefined, { timeout: 15000 });
  await button("Stop recording").click();
  await page.evaluate(() => window.failChunkRead());
  const failed = rich.locator('.kakdela-audio[data-phase="upload-error"]');
  await expect(failed.getByRole("button", { name: "Save recording as…" })).toBeVisible();
  await failed.getByRole("button", { name: "Choose another file" }).click();
  const discard = page.getByRole("alertdialog", { name: "Discard this recording?" });
  await discard.getByRole("button", { name: "Cancel" }).click();
  await expect(discard).toHaveCount(0);
  const retry = failed.getByRole("button", { name: "Retry" });
  let recovered;
  if (testConsent) {
    const { withFullRecordingVolume } = await import("./transfer-volume.mjs");
    const token = randomUUID();
    const path = join(scratch, "Audio " + token + ".m4a");
    assert(!existsSync(path));
    await withFullRecordingVolume(library, scratch, async () => {
      await retry.click();
      await expect(failed.getByRole("alert")).toContainText("Could not read or write the file", { timeout: 15000 });
      await expect(rich.locator("audio")).toHaveCount(0);
      await failed.getByRole("button", { name: "Save recording as…" }).click();
      await saveAudioDialog(page, pid, token, path, async () => {
        await expect(retry).toBeEnabled({ timeout: 15000 });
        await expect.poll(() => existsSync(path)).toBe(true);
      });
      recovered = await recordingPcm(path);
      console.log("Recovered recording on independent volume, M4A bytes", statSync(path).size);
      unlinkSync(path);
    });
  }
  await retry.click();
  const recorded = rich.locator('audio:not([aria-label="Smoke audio"])');
  await playAudio(recorded);
  await expect.poll(() => recorded.evaluate((node) => node.duration)).toBeGreaterThan(1);
  return recovered;
}

const moveTitle = "Grip " + fixture;
async function checkGrip(page, pid) {
  const { workspaces } = await ipc(page, "bootstrap", { language: "en" });
  const workspace = workspaces[0].id;
  const read = async () => (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.title === moveTitle);
  await editorSmoke(page, pid, moveTitle, read, scratch);
  await checkFileDrop(page, ipc, scratch, workspace, fixture);
}

if (systemAudio) {
  const hooks = { run, ipc, scratch, library, playAudio, chooseMicrophone };
  if (process.env.PLUMB_AUDIO_STAGE === "long") {
    const { systemAudioSmoke } = await import("./system-audio.mjs");
    await systemAudioSmoke(hooks);
  } else {
    const { deviceSmoke } = await import("./audio-devices.mjs");
    await deviceSmoke(hooks);
  }
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
} else if (process.argv.includes("--recording-memory")) {
  const { recordingMemory } = await import("./system-audio.mjs");
  await run(recordingMemory);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
} else if (process.argv.includes("--media-guards") || process.argv.includes("--media-cancel")) {
  const fullVolume = process.argv.includes("--media-guards");
  assert(testRecording);
  if (fullVolume) assert.equal(process.env.ACCEPTANCE_HOST, "github-hosted");
  const { mediaGuards } = await import("./media-notes.mjs");
  await mediaGuards({
    run,
    ipc,
    scratch,
    fixture,
    library,
    playAudio,
    mediaDialog,
    dropMedia,
    requestClose,
    fullVolume,
  });
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log(fullVolume ? "WebView2 media guards passed" : "WebView2 media cancellation passed");
} else if (process.argv.includes("--media-notes") || process.argv.includes("--media-files")) {
  const { mediaNotes, mediaFiles } = await import("./media-notes.mjs");
  const check = process.argv.includes("--media-notes") ? mediaNotes : mediaFiles;
  if (check === mediaNotes) assert(testRecording, "Meeting recording requires the synthetic WebView2 device");
  await check({ run, ipc, scratch, fixture, playAudio, mediaDialog, dropMedia, checkFileDrop });
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("WebView2", check.name, "passed");
} else if (process.argv.includes("--video")) {
  const token = randomUUID();
  const profile = join(scratch, "video-" + token);
  const marker = "Extract " + token;
  const input = join(scratch, "Video " + token + ".mov");
  const download = join(scratch, "Audio " + token + ".m4a");
  const fixtures = resolve(".tooling/corpus/fixtures");
  assert(!existsSync(download));
  let workspace, asset;
  async function references(page) {
    const note = (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.markdown.includes(marker));
    if (note) assert(note.day, "Expected the Journal entry");
    return [...(note?.markdown ?? "").matchAll(/\/api\/audio\/([a-f0-9-]{36})/g)].map((match) => match[1]);
  }
  async function verifyTone(path, hz) {
    const stdout = await decodeFixture(path);
    assert(
      Math.abs(stdout.length / 32000 - 1) < 0.1,
      "Unexpected audio length after extracting from three seconds of video",
    );
    let crossings = 0;
    for (let i = 8000; i < 24000; i += 2) if (stdout.readInt16LE(i - 2) <= 0 && stdout.readInt16LE(i) > 0) crossings++;
    assert(Math.abs(crossings * 2 - hz) < 6, "Unexpected selected track");
    console.log("Extracted", crossings * 2, "Hz,", stdout.length / 32000, "seconds");
  }
  copyFileSync(join(fixtures, "fallback.mov"), input, constants.COPYFILE_EXCL);
  try {
    await run(async (page, pid) => {
      workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
      await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
      await page.reload();
      const rich = page.locator(".ProseMirror").first();
      const audio = rich.locator("audio");
      const media = await ipc(page, "media_root", {});
      const menu = async (name) => {
        await rich.getByRole("button", { name: "Audio actions" }).click();
        await page.getByRole("menuitem", { name, exact: true }).click();
      };
      await rich.click();
      await page.keyboard.insertText(marker);
      await rich.press("Enter");
      await page.keyboard.type("/audio");
      await page.getByRole("menuitem", { name: "Audio", exact: true }).click();
      await dropMedia(page, rich.locator(".kakdela-audio-empty"), join(fixtures, "tail.mp4"));
      await expect.poll(() => references(page), { timeout: 20000 }).toHaveLength(1);
      const [old] = await references(page);
      const original = await ipc(page, "attachment_src", { id: old });
      assert.match(original.filename, /\.m4a$/);
      await verifyTone(join(media, original.filename), 220);
      await playAudio(audio);
      await menu("Replace file");
      await mediaDialog(pid, token, "Cancel");
      await expect(rich.locator('.kakdela-audio[data-phase="ready"]')).toHaveCount(1);
      assert.deepEqual(await references(page), [old]);
      await menu("Replace file");
      await mediaDialog(pid, token, "Open");
      await expect
        .poll(
          async () => {
            const ids = await references(page);
            return ids.length === 1 && ids[0] !== old;
          },
          { timeout: 20000 },
        )
        .toBe(true);
      [asset] = await references(page);
      const current = await ipc(page, "attachment_src", { id: asset });
      assert.match(current.filename, /\.m4a$/);
      assert(current.size > 0 && current.size < 1024 * 1024);
      await verifyTone(join(media, current.filename), 880);
      await playAudio(audio);
      await menu("Save audio as…");
      await saveAudioDialog(page, pid, token, download, async () => {
        await expect.poll(() => existsSync(download) && statSync(download).size).toBe(current.size);
      });
      assert(readFileSync(download).equals(readFileSync(join(media, current.filename))));
      await verifyTone(download, 880);
    }, profile);
  } finally {
    unlinkSync(input);
  }
  await run(async (page) => {
    assert.deepEqual(await references(page), [asset]);
    await playAudio(page.locator(".ProseMirror audio"));
  }, profile);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("WebView2 video drop, picker cancellation, replacement, download and restart passed");
} else if (process.argv.includes("--recording")) {
  const profile = join(scratch, "recording-" + fixture);
  const marker = "Recorded " + fixture;
  let workspace, asset;
  await run(async (page, pid) => {
    workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
    await page.reload();
    const rich = page.locator(".ProseMirror").first();
    await rich.click();
    await page.keyboard.insertText(marker);
    const recovered = await recordAndRetry(page, rich, pid);
    await expect
      .poll(async () => {
        const note = (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.markdown.includes(marker));
        const ids = [...(note?.markdown ?? "").matchAll(/\/api\/audio\/([a-f0-9-]+)/g)];
        asset = ids[0]?.[1];
        return ids.length;
      })
      .toBe(1);
    const item = await ipc(page, "attachment_src", { id: asset });
    assert.match(item.filename, /\.m4a$/);
    assert(item.size > 0 && item.size <= 120 * 1024 * 1024);
    if (testConsent) {
      const saved = await recordingPcm(join(library, "media", item.filename));
      assert(saved.equals(recovered), "Retry changed the recovered signal");
    }
    const prefix = await page.evaluate(async () => {
      const blob = window.webmPrefix;
      if (!blob.type.startsWith("audio/webm") || blob.size > 512 * 1024) throw Error("Unexpected WebM fixture");
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    writeFileSync(join(library, "synthetic.webm"), Buffer.from(prefix), { flag: "wx" });
    console.log("WebView2 synthetic prefix bytes", prefix.length, "saved M4A bytes", item.size);
  }, profile);
  await run(async (page) => {
    await playAudio(page.locator(".ProseMirror audio"));
    const note = (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.markdown.includes(marker));
    assert(note.markdown.includes("/api/audio/" + asset));
  }, profile);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("WebView2 synthetic recording recovery, playback and restart passed");
} else if (process.argv.includes("--transfer")) {
  const { transferSmoke } = await import("./transfer-smoke.mjs");
  await transferSmoke(
    run,
    ipc,
    scratch,
    fixture,
    testDownloads,
    process.argv.includes("--volume") ? library : undefined,
  );
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows transfer smoke passed");
} else if (process.argv.includes("--parity")) {
  const { paritySmoke } = await import("./parity-smoke.mjs");
  await paritySmoke(run, ipc, scratch, fixture, importFixture, testDownloads);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows parity smoke passed");
} else if (process.argv.includes("--chat-search-seed") || process.argv.includes("--chat-search")) {
  const { chatSearchSmoke } = await import("./chat-search-smoke.mjs");
  await chatSearchSmoke(run, ipc, scratch, fixture, library, process.argv.includes("--chat-search-seed"));
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows Chat search smoke passed");
} else if (process.argv.includes("--tinyasr")) {
  const { tinyAsrSmoke } = await import("./tinyasr-smoke.mjs");
  await tinyAsrSmoke({ run, ipc, scratch, fixture, dropMedia, library });
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows TinyASR smoke passed");
} else if (process.argv.includes("--chat-video")) {
  const { chatVideoSmoke } = await import("./chat-smoke.mjs");
  await chatVideoSmoke(run, ipc, scratch, fixture, library);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows Chat video smoke passed");
} else if (process.argv.includes("--chat") || process.argv.includes("--ci-chat")) {
  const { chatSmoke } = await import("./chat-smoke.mjs");
  await chatSmoke(run, ipc, scratch, fixture, library);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows Chat smoke passed");
} else if (process.argv.includes("--audio-ai")) {
  const { audioSmoke } = await import("./ai-smoke.mjs");
  await audioSmoke(run, ipc, scratch, fixture, library, importFixture, silentWav);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows audio recovery smoke passed");
} else if (process.argv.includes("--ai") || process.argv.includes("--ci-ai")) {
  const { aiSmoke } = await import("./ai-smoke.mjs");
  await aiSmoke(run, ipc, scratch, fixture);
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
  console.log("Windows AI smoke passed");
} else if (process.argv.includes("--ci-scale")) {
  for (scale of [1, 1.25, 1.5]) {
    await run(async (page) => {
      const state = await page.evaluate(() => [
        innerWidth,
        innerHeight,
        devicePixelRatio,
        document.documentElement.scrollWidth,
        navigator.language,
      ]);
      console.log(scale, state);
      assert.equal(state[2], scale);
      assert(state[3] <= state[0]);
      await expect(page.locator(".ProseMirror").first()).toBeVisible();
      if (state[0] < 768) {
        await expect(page.getByRole("img", { name: "Plumb" }).first()).toBeVisible();
        await page.getByRole("button", { name: "Open navigation" }).click();
        await expect(page.locator('.mobile-bar [role="img"][aria-label="Plumb"]')).toBeAttached();
      }
      await page.getByRole("button", { name: /^Settings$|^Настройки$/ }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      if (state[0] < 768) await expect(page.getByRole("img", { name: "Plumb" }).first()).toBeVisible();
    });
  }
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
} else if (upgradeBackup) {
  const temp = join(process.env.TEMP, "plumb-backup-test-" + fixture);
  mkdirSync(temp);
  await run(async (page, pid) => {
    if (upgradeSource === "0.15.0") {
      const { id, workspace } = await import("./performance-library.mjs");
      const current = join(library, "media");
      const unassigned = statSync(join(current, id(808) + ".png")).size;
      const total = readdirSync(current).reduce((sum, file) => sum + statSync(join(current, file)).size, 0);
      const report = () => ipc(page, "storage_report", {});
      await expect.poll(async () => (await report()).cleanup.blocked).toBeNull();
      const usage = await report();
      assert.equal(usage.partial, false);
      assert.equal(usage.categories.media, total);
      assert.equal(usage.unassignedBytes, unassigned);
      assert.equal(usage.workspaces.find((space) => space.id === workspace)?.bytes, total - unassigned);
      assert.equal(usage.cleanup.fileCount, 0);
      assert.equal(usage.cleanup.token, null);
      console.log("Storage includes referenced and unassigned legacy files with no eligible cleanup");
    }
    async function pick(path) {
      await runFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-File", resolve("scripts/picker.ps1"), "-AppId", String(pid), "-Path", path],
        { windowsHide: true, timeout: 14000 },
      );
    }
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.locator(".journal-navigation-desktop > nav").getByRole("button", { name: "Настройки" }).click();
    await button("Хранилище").click();
    await button("Создать копию").click();
    await pick(temp);
    const notice = page.locator(".notice");
    await expect(notice).toContainText("Копия создана", { timeout: 15000 });
    // Keep the native dialog under the exact temporary root accepted by picker.ps1.
    const path = join(temp, (await notice.innerText()).match(/Plumb-[0-9a-f-]{36}/)[0]);
    assert(existsSync(join(path, "plumb.sqlite3")));
    console.log(`Created backup of upgraded ${upgradeSource} library`);
    await button("Восстановить копию").click();
    const warning = page.getByRole("alertdialog", { name: "Восстановить копию" });
    await warning.getByRole("button", { name: "Восстановить", exact: true }).click();
    await pick(path);
    await expect(notice).toContainText("Копия восстановлена", { timeout: 15000 });
  });
  assert.deepEqual(network, []);
  assert.deepEqual(failures, []);
} else if (process.argv.includes("--native-backup")) {
  assert.equal(process.env.ACCEPTANCE_HOST, "github-hosted");
  const profile = join(scratch, "native-" + fixture);
  const temp = join(process.env.TEMP, "plumb-backup-test-" + fixture);
  mkdirSync(temp);
  await run(async (page, pid) => {
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
    await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "dark" } });
    await page.reload();
    const editor = page.locator(".ProseMirror[contenteditable=true]").first();
    await editor.click();
    const item = await importFixture(page, "audit.txt", Buffer.from("audit-media"));
    await page.keyboard.insertText("Snapshot " + fixture + " /api/note-files/" + item.id);
    async function pick(path) {
      await runFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-File", resolve("scripts/picker.ps1"), "-AppId", String(pid), "-Path", path],
        { windowsHide: true, timeout: 14000 },
      );
    }
    const button = (name) => page.getByRole("button", { name, exact: true });
    const settings = page.locator(".journal-navigation-desktop > nav").getByRole("button", { name: "Settings" });
    await settings.click();
    await button("Storage").click();
    console.log("settings");
    await button("Create backup").click();
    await pick(temp);
    await expect(page.locator(".notice")).toContainText("Backup created", { timeout: 12000 });
    const backup = (await page.locator(".notice").innerText()).match(/Plumb-[0-9a-f-]{36}/)[0];
    const path = join(temp, backup);
    assert.equal(readFileSync(join(path, "media", item.filename), "utf8"), "audit-media");
    console.log("backup", path);
    const old = (await ipc(page, "snapshot", { workspace })).notes[0];
    assert(old.markdown.includes(fixture));
    const history = await ipc(page, "history", { workspace, id: old.id });
    const cached = await ipc(page, "snapshot", { workspace, known: "" });
    assert.equal(await ipc(page, "snapshot", { workspace, known: cached.snapshotToken }), null);
    const change = {
      kind: "saveNote",
      id: old.id,
      title: "",
      revision: old.revision,
      markdown: "Later",
      tags: [],
      links: [],
    };
    await ipc(page, "mutate", { workspace, mutation: change });
    const dirty = await ipc(page, "snapshot", { workspace, known: cached.snapshotToken });
    assert.equal(dirty.notes[0].markdown, "Later");
    const warning = page.getByRole("alertdialog", { name: "Restore backup" });
    await button("Restore backup").click();
    await expect(warning).toContainText("replace the current library");
    await warning.getByRole("button", { name: "Cancel" }).click();
    await expect(warning).toHaveCount(0);
    assert.equal((await ipc(page, "snapshot", { workspace })).notes[0].markdown, "Later");
    const damaged = join(path, "media", item.filename);
    const original = readFileSync(damaged);
    const bad = Buffer.from(original);
    bad[0] ^= 1;
    writeFileSync(damaged, bad);
    await button("Restore backup").click();
    await warning.getByRole("button", { name: "Restore", exact: true }).click();
    await pick(path);
    await expect(page.locator(".notice")).toContainText("backup is incomplete or incompatible", { timeout: 12000 });
    const afterFailure = (await ipc(page, "snapshot", { workspace })).notes[0];
    assert.equal(afterFailure.markdown, "Later");
    assert.equal(afterFailure.revision, old.revision + 1);
    console.log("same-size corruption was rejected by the native restore, later revision preserved");
    writeFileSync(damaged, original);
    await button("Restore backup").click();
    await warning.getByRole("button", { name: "Restore", exact: true }).click();
    await pick(path);
    await expect(page.locator(".notice")).toContainText("Backup restored", { timeout: 12000 });
    await expect(editor).toContainText(fixture);
    assert.deepEqual((await ipc(page, "snapshot", { workspace })).notes[0], old);
    assert.deepEqual((await ipc(page, "snapshot", { workspace, known: dirty.snapshotToken })).notes[0], old);
    assert.deepEqual(await ipc(page, "history", { workspace, id: old.id }), history);
    console.log("native restore matched receipt and snapshot");
  }, profile);
  await run(async (page) => {
    await expect(page.locator(".ProseMirror").first()).toContainText(fixture);
    console.log("native restore restart passed");
  }, profile);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
} else if (profiling) {
  const { profileDesktop } = await import("./performance-desktop.mjs");
  await profileDesktop(run, library);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
} else if (process.argv.includes("--storage-window") || (hosted && process.argv.includes("--ci-timing"))) {
  const profile = join(scratch, "window-" + randomUUID());
  const committed = new Set();
  for (const wait of [100, 300, 390, 500, 750]) {
    const token = "Edit" + wait + fixture;
    let workspace;
    let elapsed;
    await run(
      async (page) => {
        workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
        const editor = page.locator(".ProseMirror[contenteditable=true]").first();
        await editor.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(token);
        const start = Date.now();
        await delay(wait);
        elapsed = Date.now() - start;
      },
      profile,
      true,
    );
    await run(async (page) => {
      const state = await ipc(page, "snapshot", { workspace });
      const persisted = state.notes.some((note) => note.markdown.includes(token));
      const recovery = page.getByRole("dialog").locator("textarea");
      const buffered = (await recovery.count()) && (await recovery.inputValue()).includes(token);
      console.log("Kill after %d ms, SQLite %s, recovery %s", elapsed, persisted, Boolean(buffered));
      if (persisted) committed.add(token);
      for (const earlier of committed) assert(state.notes.some((note) => note.markdown.includes(earlier)));
      if (buffered) {
        await page.getByRole("button", { name: /Save a copy|Сохранить копию/ }).click();
        await expect(recovery).toHaveCount(0);
      }
    }, profile);
  }
  assert(committed.size > 0);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
} else if (process.argv.includes("--storage") || (hosted && process.argv.includes("--ci-crash"))) {
  const profile = join(scratch, "storage-" + randomUUID());
  const confirmed = "Confirmed" + fixture;
  const external = "Concurrent" + fixture;
  const pending = "Pending" + fixture;
  const editor = (page) => page.locator(".ProseMirror[contenteditable=true]").first();
  let workspace;
  let id;
  const notes = async (page) => (await ipc(page, "snapshot", { workspace })).notes;
  await run(
    async (page) => {
      workspace = (await ipc(page, "bootstrap", { language: "en" })).workspaces[0].id;
      assert.equal((await notes(page)).length, 0, "Storage smoke requires an empty library");
      await editor(page).click();
      const start = Date.now();
      await page.keyboard.insertText(confirmed);
      let note;
      while (Date.now() - start < 7500) {
        note = (await notes(page)).find((candidate) => candidate.markdown.includes(confirmed));
        if (note) break;
        await delay(20);
      }
      assert(note, "Timed out waiting for the committed journal edit");
      console.log("First edit visible through SQLite snapshot after %d ms", Date.now() - start);
      id = note.id;
      await expect(page.locator(".save-saved")).toBeVisible();
    },
    profile,
    true,
  );
  await run(
    async (page) => {
      await expect(editor(page)).toContainText(confirmed);
      const note = (await notes(page)).find((n) => n.id === id);
      assert.equal(note.revision, 1);
      await ipc(page, "mutate", {
        workspace,
        mutation: { kind: "saveNote", id, revision: 1, title: "", markdown: external, tags: [], links: [] },
      });
      await editor(page).click();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(pending);
      await expect(page.locator(".save-error")).toBeVisible();
      assert.equal((await notes(page)).find((n) => n.id === id).markdown, external);
      // Allow the separate WebView profile to persist its best-effort buffer.
      await delay(2000);
    },
    profile,
    true,
  );
  await run(async (page) => {
    await expect(page.getByRole("dialog").locator("textarea")).toHaveValue(new RegExp(pending));
    const discard = page.getByRole("button", { name: /^(Discard|Удалить черновик)$/ });
    await discard.click();
    const prompt = page.getByRole("alertdialog", { name: /Discard unsaved text|Удалить несохранённый текст/ });
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: /Cancel|Отмена/ }).click();
    await expect(page.getByRole("dialog").locator("textarea")).toHaveValue(new RegExp(pending));
    await page.getByRole("button", { name: /Save a copy|Сохранить копию/ }).click();
    await expect(editor(page)).toContainText(pending);
    const rows = await notes(page);
    assert.equal(rows.length, 2);
    assert.equal(rows.find((n) => n.id === id).markdown, external);
    assert(rows.some((n) => n.id !== id && n.markdown.includes(confirmed) && n.markdown.includes(pending)));
  }, profile);
  await run(async (page) => {
    await expect(page.getByRole("dialog")).toHaveCount(0);
    assert.equal((await notes(page)).length, 2);
  }, profile);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Storage crash, conflict, recovery and restart passed.");
} else if (process.argv.includes("--editor-audit")) {
  await run(async (page, _pid, endpoint) => {
    const audit = spawn(
      process.execPath,
      [
        resolve("node_modules/@playwright/test/cli.js"),
        "test",
        "--config=playwright.editor-audit.config.ts",
        ...process.argv.slice(process.argv.indexOf("--editor-audit") + 1),
      ],
      { stdio: "inherit", env: { ...process.env, PLUMB_AUDIT_ENDPOINT: endpoint, PLUMB_TEST_LIBRARY: library } },
    );
    const [code] = await once(audit, "exit");
    assert.equal(code, 0, "Editor audit failed");
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
} else if (process.argv.includes("--grip")) {
  await run(checkGrip);
  await run((page) => reopenMoved(page, moveTitle, fixture));
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
} else if (process.argv.includes("--stage-six")) {
  const { localProductSmoke } = await import("./stage-six-smoke.mjs");
  await localProductSmoke({ run, ipc, scratch, dropMedia, importFixture });
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Stage 6 isolated WebView2 checks passed.");
} else if (process.argv.includes("--workspace-preference")) {
  const { defaultWorkspaceSmoke, reopenDefaultWorkspace, recoverPreferredWorkspace } = await import(
    "./workspace-smoke.mjs"
  );
  const profile = join(scratch, "workspace-preference-" + randomUUID());
  let saved;
  await run(async (page) => {
    saved = await defaultWorkspaceSmoke(page, ipc, scratch);
  }, profile);
  await run((page) => reopenDefaultWorkspace(page, ipc, saved), profile);
  await run((page) => recoverPreferredWorkspace(page, ipc, saved), profile);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Default workspace WebView2 checks passed.");
} else if (process.argv.includes("--calendar-wire")) {
  const { copyFileSync, readdirSync, constants } = await import("node:fs");
  const db = join(library, "plumb.sqlite3");
  assert(!existsSync(db), "Use a fresh disposable Tauri library");
  const output = join(scratch, "wire-" + randomUUID());
  mkdirSync(output);
  await runFile(
    "cargo",
    ["test", "--locked", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "export_wire_snapshot", "--", "--ignored"],
    { env: { ...process.env, PLUMB_WIRE_EXPORT: output } },
  );
  const [backup] = readdirSync(output);
  assert(backup?.startsWith("Plumb-"));
  // Use the entire sanitized backup from the TLS tests. Never inject parsed
  // events or credentials into the live app.
  copyFileSync(join(output, backup, "plumb.sqlite3"), db, constants.COPYFILE_EXCL);
  const profile = join(scratch, "calendar-wire-" + randomUUID());
  await run(async (page) => {
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
    const data = await ipc(page, "snapshot", { workspace });
    expect(data.events).toHaveLength(2);
    expect(data.events.map((e) => e.title).sort()).toEqual(["Changed", "Test"]);
    await page.clock.setFixedTime(new Date("2026-06-11T12:00:00Z"));
    await page.setViewportSize({ width: 1440, height: 840 });
    await page.reload();
    await page
      .locator(".journal-navigation-desktop > nav")
      .getByRole("button", { name: "Meetings", exact: true })
      .click();
    for (const event of data.events) {
      expect(event.readOnly).toBe(true);
      const item = page.locator('[data-meeting-id="' + event.id + '"]').first();
      await expect(item).toBeVisible();
      await item.click();
      const card = page.locator("[data-meeting-overlay]");
      await expect(card).toContainText(event.title);
      await expect(card.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
    }
    await expect(page.getByText("External calendar data for this period may be incomplete.")).toBeVisible();
    await page.getByRole("button", { name: "Add connected calendar" }).click();
    await page.getByRole("menuitem", { name: "External calendar" }).click();
    const dialog = page.getByRole("dialog", { name: "Connected calendars" });
    await expect(dialog.getByText("Reconnect required")).toBeVisible();
    await expect(dialog.locator("time")).toHaveCount(1);
    const success = await dialog.locator("time").getAttribute("datetime");
    await page.keyboard.press("Escape");
    for (const [language, theme, width] of [
      ["ru", "light", 1440],
      ["ru", "dark", 660],
      ["en", "light", 660],
      ["en", "dark", 1440],
    ]) {
      const ru = language === "ru";
      await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language, theme } });
      await page.setViewportSize({ width: 1440, height: 840 });
      await page.reload();
      const nav = page.locator(".journal-navigation-desktop > nav");
      await nav.getByRole("button", { name: ru ? "Встречи" : "Meetings", exact: true }).click();
      await page
        .getByRole("button", { name: ru ? "Добавить подключённый календарь" : "Add connected calendar" })
        .click();
      await page.getByRole("menuitem", { name: ru ? "Внешний календарь" : "External calendar" }).click();
      const connections = page.getByRole("dialog", { name: ru ? "Подключённые календари" : "Connected calendars" });
      await expect(connections.getByText(ru ? "Нужно подключить заново" : "Reconnect required")).toBeVisible();
      await expect(connections.locator("time")).toHaveAttribute("datetime", success);
      await expect(connections.getByText(ru ? "Синхронизация приостановлена" : "Sync paused")).toHaveCount(2);
      await expect(connections.getByRole("checkbox").first()).toBeDisabled();
      await page.setViewportSize({ width, height: width === 660 ? 480 : 840 });
      await connections.locator("time").scrollIntoViewIfNeeded();
      expect(await connections.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await page.screenshot({
        path: join(scratch, "dav-status-" + language + "-" + theme + ".png"),
        animations: "disabled",
      });
      if (theme !== "dark" || ru) await page.keyboard.press("Escape");
    }
    await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(dialog.getByText("Reconnect required")).toHaveCount(0);
  }, profile);
  await run(async (page) => {
    const workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
    const data = await ipc(page, "snapshot", { workspace });
    expect(data.events.map((e) => e.title)).toEqual(["Changed"]);
  }, profile);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Verified HTTPS calendars, offline display and local disconnect after restart.");
} else if (process.argv.includes("--subscriptions")) {
  const { subscriptionSmoke } = await import("./calendar-import-smoke.mjs");
  await subscriptionSmoke({ run, ipc, library, profile: join(scratch, "subscriptions-" + randomUUID()) });
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Subscription recovery, replacement and disconnect passed.");
} else if (process.argv.includes("--calendar-access")) {
  const { calendarAccessSmoke } = await import("./meetings-smoke.mjs");
  const profile = join(scratch, "calendar-access-" + randomUUID());
  await calendarAccessSmoke({ run, profile, ipc, library, scratch });
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Calendar Chat access, restart and reconnection checks passed.");
} else if (process.argv.includes("--calendar-import")) {
  const { calendarImportSmoke } = await import("./calendar-import-smoke.mjs");
  const profile = join(scratch, "calendar-import-" + randomUUID());
  await calendarImportSmoke({ run, profile, scratch, ipc, runFile });
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Calendar picker, crash recovery and replay passed.");
} else if (process.argv.includes("--meetings")) {
  const { meetingsSmoke, reopenMeeting } = await import("./meetings-smoke.mjs");
  const profile = join(scratch, "meetings-" + randomUUID());
  let saved;
  await run(async (page) => {
    saved = await meetingsSmoke(page, ipc, scratch);
  }, profile);
  await run((page) => reopenMeeting(page, ipc, saved, scratch, silentWav()), profile);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Meetings WebView2 checks passed.");
} else if (process.argv.includes("--workspace")) {
  const { workspaceSmoke, reopenWorkspace } = await import("./workspace-smoke.mjs");
  const profile = join(scratch, "workspace-" + randomUUID());
  let saved;
  await run(async (page) => {
    saved = await workspaceSmoke(page, ipc, scratch);
  }, profile);
  await run((page) => reopenWorkspace(page, saved, scratch), profile);
  assert.deepEqual(failures, []);
  assert.deepEqual(network, []);
  console.log("Workspace WebView2 checks passed.");
} else {
  await run(async (page, pid) => {
    const button = (name) => page.getByRole("button", { name, exact: true });
    const nav = page.locator(".journal-navigation-desktop > nav");
    const noteAction = async (name) => {
      await button("Note actions").click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const boot = await ipc(page, "bootstrap", { language: "en" });
    assert(boot.workspaces.length >= 1);
    const workspace = boot.workspaces[0].id;
    const rich = page.getByRole("textbox", { name: /^(Notes|Заметки)$/ });
    async function checkBlockInsertionPreview(buttonName, label, tag) {
      const paragraph = rich.locator(":scope > p").first();
      await paragraph.click();
      await paragraph.hover();
      await page.locator(".editor-block-handle").getByRole("button", { name: buttonName, exact: true }).click();
      const preview = rich.locator(".kakdela-block-insertion-preview");
      await expect(preview).toBeVisible();
      await expect
        .poll(() => preview.evaluate((element) => [element.tagName, getComputedStyle(element, "::before").content]))
        .toEqual([tag, JSON.stringify(label)]);
      await page.keyboard.press("Escape");
      await expect(preview).toHaveCount(0);
    }
    const todayButton = page.locator(".sidebar .rdp-today button");
    await expect(page.locator(".sidebar .rdp-today")).toHaveAttribute("aria-selected", "true");
    await expect(rich).toBeVisible();
    assert.equal(
      (await ipc(page, "snapshot", { workspace })).notes.length,
      0,
      "Opening today's empty editor must not create a note",
    );
    await nav.getByRole("button", { name: /Settings|Настройки/ }).click();
    await page.getByRole("combobox", { name: /Language|Язык/ }).click();
    await page.getByRole("option", { name: "Русский", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
    await button("Хранилище").click();
    await button("Восстановить копию").click();
    const replace = page.getByRole("alertdialog", { name: "Восстановить копию" });
    await expect(replace.getByRole("button", { name: "Отмена" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(replace).toHaveCount(0);
    await expect(button("Восстановить копию")).toBeVisible();
    await button("Основные").click();
    await page.locator("label").filter({ hasText: "Светлая" }).click();
    await page.getByRole("dialog", { name: "Настройки" }).getByRole("button", { name: "Закрыть", exact: true }).click();
    await expect(
      page.locator(".desktop-sidebar .sidebar-header").getByRole("heading", { name: "Заметки", exact: true }),
    ).toBeVisible();
    await expect(rich.locator('[data-placeholder="Как дела сегодня?"]')).toHaveCount(1);
    await expectOneCreationRow(page.locator(".sidebar .regular-note-create-actions"), 40, 8);
    await checkBlockInsertionPreview("Добавить блок", "Новый блок", "P");
    await page.screenshot({ path: join(scratch, "installed-journal-ru.png") });
    await nav.getByRole("button", { name: "Настройки" }).click();
    await page.getByRole("combobox", { name: /Language|Язык/ }).click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await page.locator("label").filter({ hasText: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.locator("label").filter({ hasText: "Light" }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close", exact: true }).click();
    await page.screenshot({ path: join(scratch, "installed-journal.png") });
    await page.keyboard.press("Control+n");
    const title = page.getByRole("textbox", { name: "Title" });
    await title.fill(`Smoke ${fixture}`);
    await expect(rich.locator('[data-placeholder="Note text…"]')).toHaveCount(1);
    await rich.click();
    await page.keyboard.insertText("Write in the installed rich editor.");
    await expect(page.locator(".status")).toHaveText("Saved");
    const { notes } = await ipc(page, "snapshot", { workspace });
    const saved = notes.find((note) => note.title === `Smoke ${fixture}`);
    assert(saved?.markdown.includes("Write in the installed rich editor."));
    assert((await ipc(page, "search", { workspace, query: "installed rich editor" })).length > 0);
    if (testDownloads) {
      const filenames = [`${saved.title}.md`, `${saved.title} (1).md`];
      const targets = filenames.map((filename) => join(testDownloads, filename));
      assert(
        targets.every((path) => !existsSync(path)),
        "Markdown smoke filenames must be unused",
      );
      const bytes = Buffer.from(saved.markdown);
      try {
        for (const [index, filename] of filenames.entries()) {
          await button("Note actions").click();
          await page.getByRole("menuitem", { name: "Export", exact: true }).hover();
          await page.getByRole("menuitem", { name: "Markdown", exact: true }).click();
          await expect(page.getByText(`Saved ${filename} to Downloads`, { exact: true })).toBeVisible();
          assert.deepEqual(readFileSync(targets[index]), bytes);
        }
        assert.deepEqual(readFileSync(targets[0]), bytes);
      } finally {
        for (const target of targets) {
          if (existsSync(target) && readFileSync(target).equals(bytes)) rmSync(target);
        }
      }
      console.log("Windows Markdown export saved exact bytes under distinct filenames.");
    }
    await noteAction("Version history");
    const history = page.getByRole("dialog", { name: "Version history", exact: true });
    await expect(history.getByRole("region", { name: "Version preview" })).toContainText(
      "Write in the installed rich editor.",
    );
    await history.getByRole("navigation", { name: "Note versions" }).getByRole("button").nth(1).click();
    await history.getByRole("button", { name: "Restore this version", exact: true }).click();
    const confirmRestore = page.getByRole("alertdialog", { name: "Restore this version?", exact: true });
    await confirmRestore.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(confirmRestore).toHaveCount(0);
    await history.getByRole("button", { name: "Close", exact: true }).click();
    await expect(button("Note actions")).toBeFocused();

    const destination = randomUUID();
    const movable = randomUUID();
    const folderName = `Move folder ${fixture}`;
    const movableTitle = `Move target ${fixture}`;
    await ipc(page, "mutate", {
      workspace,
      mutation: { kind: "folder", id: destination, name: folderName, parentId: null, filter: null },
    });
    await ipc(page, "mutate", {
      workspace,
      mutation: { kind: "createNote", id: movable, title: movableTitle, folderId: null, day: null },
    });
    await page.reload();
    const noteList = page.locator("aside.sidebar");
    await noteList.getByRole("link", { name: saved.title, exact: true }).click();
    await button("Note actions").click();
    await expect(page.getByRole("menuitem", { name: "Version history", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /^(Move note|Move…)$/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const rowActions = noteList.getByRole("button", { name: `Note actions for “${movableTitle}”`, exact: true });
    const moveDialog = page.getByRole("dialog", { name: `Move “${movableTitle}”`, exact: true });
    const openMove = async () => {
      await rowActions.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menuitem", { name: "Move…", exact: true }).click();
      await expect(moveDialog).toBeVisible();
    };
    await openMove();
    await moveDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(moveDialog).toHaveCount(0);
    await expect(rowActions).toBeFocused();
    await openMove();
    await moveDialog.getByRole("combobox", { name: "New location" }).click();
    await page.getByRole("option", { name: folderName, exact: true }).click();
    await moveDialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(moveDialog).toHaveCount(0);
    await expect(title).toHaveValue(saved.title);
    await expect(rich).toContainText("Write in the installed rich editor.");
    const moved = (await ipc(page, "snapshot", { workspace })).notes.find((note) => note.id === movable);
    assert.equal(moved?.folderId, destination);
    assert.equal(moved?.title, movableTitle);
    assert.equal(moved?.revision, 0);
    assert.equal(moved?.markdown, "");
    await expect(noteList.getByRole("link", { name: movableTitle, exact: true })).toBeVisible();

    const historicalTitle = `Previous link title ${fixture}`;
    const historicalMarkdown = `[[${saved.title}|Historical link]]\r\n`;
    const historicalBindings = [{ kind: "WIKI", ordinal: 0, targetId: saved.id }];
    const currentBindings = [{ kind: "WIKI", ordinal: 1, targetId: saved.id }];
    await ipc(page, "mutate", {
      workspace,
      mutation: {
        kind: "saveNote",
        id: movable,
        revision: 0,
        title: historicalTitle,
        markdown: historicalMarkdown,
        tags: [],
        links: [saved.title.toLowerCase()],
        wikiBindings: historicalBindings,
      },
    });
    await ipc(page, "mutate", {
      workspace,
      mutation: {
        kind: "saveNote",
        id: movable,
        revision: 1,
        title: movableTitle,
        markdown: `[[Missing ${fixture}]]\n\n[[${saved.title}|Current link]]`,
        tags: [],
        links: [saved.title.toLowerCase()],
        wikiBindings: currentBindings,
      },
    });
    await page.reload();
    await noteList.getByRole("link", { name: folderName, exact: true }).filter({ hasText: folderName }).click();
    await page.locator(".folder-list").getByRole("link", { name: movableTitle, exact: true }).click();
    await expect(title).toHaveValue(movableTitle);
    await expect(rich).toContainText("Current link");
    await noteAction("Version history");
    await history.getByRole("navigation", { name: "Note versions" }).getByRole("button").nth(1).click();
    await expect(history.getByRole("region", { name: "Version preview" })).toContainText("Historical link");
    await history.getByRole("button", { name: "Restore this version", exact: true }).click();
    await confirmRestore.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(history).toHaveCount(0);
    await expect(title).toHaveValue(historicalTitle);
    await expect(rich).toContainText("Historical link");
    const restored = (await ipc(page, "snapshot", { workspace })).notes.find((note) => note.id === movable);
    assert.equal(restored?.revision, 3, "Restore should create exactly one historical revision");
    assert.equal(restored?.markdown, historicalMarkdown);
    assert.deepEqual(restored?.wikiBindings, historicalBindings);
    const beforeRestore = await ipc(page, "history", {
      workspace,
      id: movable,
      request: { kind: "snapshot", revision: 2 },
    });
    assert.deepEqual(beforeRestore.wikiBindings, currentBindings);
    await noteList.getByRole("link", { name: saved.title, exact: true }).click();
    await expect(title).toHaveValue(saved.title);

    await button("Note actions").click();
    const deleteNoteAction = page.getByRole("menuitem", { name: "Delete note", exact: true });
    assert(
      await deleteNoteAction.evaluate((element) => {
        const sample = document.createElement("span");
        sample.style.color = "var(--destructive-action-foreground)";
        document.body.append(sample);
        const matches = getComputedStyle(element).color === getComputedStyle(sample).color;
        sample.remove();
        return matches;
      }),
      "The note menu must use the destructive action color",
    );
    await deleteNoteAction.click();
    const deleteNote = page.getByRole("alertdialog", { name: "Delete note?", exact: true });
    await expect(deleteNote).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(deleteNote).toHaveCount(0);
    await expect(button("Note actions")).toBeFocused();
    await expect(title).toHaveValue(saved.title);

    const attachment = await importFixture(page, "smoke.png", readFileSync("src-tauri/icons/icon.png"));
    const audioFile = await importFixture(page, "smoke.wav", silentWav());
    const document = await importFixture(page, "smoke.txt", Buffer.from("Local attachment"));
    assert.equal(attachment.kind, "image");
    assert.equal(audioFile.kind, "audio");
    assert.equal(document.kind, "file");
    // Populate a legacy Markdown fixture through the normal store boundary and
    // check that the installed editor reopens those canonical references.
    await nav.getByRole("button", { name: "Tasks" }).click();
    await ipc(page, "mutate", {
      workspace,
      mutation: {
        kind: "saveNote",
        id: saved.id,
        revision: saved.revision,
        title: saved.title,
        markdown: [
          "# Local smoke",
          "## Second level",
          "### Third level",
          "#### Fourth level",
          "##### Fifth level",
          "###### Sixth level",
          "Plain **bold** *emphasis* ~~struck~~ ==highlight== `inline code` and [[Linked note]].",
          "> Quoted line",
          "> [!note]\n> Callout body",
          "- Unordered item\n  - Nested item",
          "1. Ordered item\n2. Another item",
          "- [ ] Offline task",
          "- [-] Canceled task",
          "---",
          "| Left | Right |\n| --- | :---: |\n| Table value | 42 |",
          "```text\nCode block\n```",
          "Footnote reference[^audit].",
          "#work",
          `![Smoke](/api/images/${attachment.id})`,
          `Inline ![Smoke inline](/api/images/${attachment.id}) image.`,
          `[Smoke audio](/api/audio/${audioFile.id})`,
          `[smoke.txt](/api/note-files/${document.id} \"kakdela-file-v1\")`,
          "[^audit]: Footnote body",
        ].join("\n\n"),
        tags: ["work"],
        links: [],
      },
    });
    await page.reload();
    await page
      .locator("aside")
      .getByRole("link", { name: `Smoke ${fixture}`, exact: true })
      .click();
    await expect(rich).toContainText("Offline task");
    for (const [selector, content] of [
      ["h1", "Local smoke"],
      ["h2", "Second level"],
      ["h3", "Third level"],
      ["h4", "Fourth level"],
      ["h5", "Fifth level"],
      ["h6", "Sixth level"],
      ["strong", "bold"],
      ["em", "emphasis"],
      ["del", "struck"],
      ["mark", "highlight"],
      ["code", "inline code"],
      ["[data-kakdela-wiki]", "Linked note"],
      ["blockquote", "Quoted line"],
      ["aside.kakdela-callout", "Callout body"],
      ["ul li li", "Nested item"],
      ["ol li", "Ordered item"],
      ["table.children", "Table value"],
      ["pre", "Code block"],
      ["[data-type=footnote_definition]", "Footnote body"],
    ]) {
      await expect(rich.locator(selector).filter({ hasText: content }).first()).toBeVisible();
    }
    await expect(rich.locator("hr")).toHaveCount(1);
    const image = rich.locator("img").first();
    try {
      await expect(image).toBeVisible();
    } catch (error) {
      const root = await ipc(page, "media_root", {}).catch((error) => String(error));
      const diagnostics = await page.evaluate(
        ({ root, filename }) => ({
          imageNodes: [
            ...document.querySelectorAll(".ProseMirror img, .milkdown-image-block, .milkdown-image-inline"),
          ].map((node) => node.outerHTML.slice(0, 340)),
          assetUrl: window.__TAURI_INTERNALS__.convertFileSrc(root + "/" + filename),
        }),
        { root, filename: attachment.filename },
      );
      console.error(diagnostics);
      throw error;
    }
    await expect
      .poll(() =>
        image.evaluate((node) => ({ loaded: node.complete && node.naturalWidth > 0, url: new URL(node.src).hostname })),
      )
      .toMatchObject({ loaded: true });
    await expect
      .poll(() => rich.locator('img[alt="Smoke inline"]').evaluate((node) => node.complete && node.naturalWidth > 0))
      .toBe(true);
    await playAudio(rich.locator('audio[aria-label="Smoke audio"]'));
    await expect(rich.getByText("smoke.txt", { exact: true })).toBeVisible();
    const fileCard = rich.locator(".editor-note-file[data-ready]");
    await expect(fileCard.locator(".ui-label")).toHaveCSS("font-size", "14px");
    await expect(fileCard.locator(".ui-meta")).toHaveCSS("font-size", "12px");
    await expect(fileCard.locator(".editor-note-file-name > span").last()).toHaveText(".txt");
    await expect(fileCard).toHaveCSS("padding-inline-start", "16px");
    const audioCard = rich.locator(".kakdela-audio-player").first();
    await expect(audioCard.locator('[data-slot="slider-track"]')).toHaveCSS("height", "4px");
    await expect(audioCard.locator('[data-slot="slider-track"]')).toBeVisible();
    await expect(audioCard.locator(".kakdela-audio-time")).toHaveCSS("font-size", "12px");
    await expect(audioCard).toHaveCSS("padding-inline-start", "16px");
    await fileCard.screenshot({ path: join(scratch, "installed-file-card.png"), animations: "disabled" });
    await audioCard
      .locator("..")
      .screenshot({ path: join(scratch, "installed-audio-card.png"), animations: "disabled" });
    if (testRecording) {
      await recordAndRetry(page, rich);
      await expect
        .poll(async () => {
          const snapshot = await ipc(page, "snapshot", { workspace });
          return snapshot.notes.find((note) => note.id === saved.id)?.markdown.match(/\/api\/audio\//g)?.length;
        })
        .toBe(2);
      await expect(page.locator(".status")).toHaveText("Saved");
    }
    await rich.press("Control+End");
    await rich.press("Enter");
    await rich.evaluate((editor) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", '<p><img src="blob:missing" alt="Clipboard fallback smoke image"></p>');
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    const imageFeedback = page.locator(".image-upload-feedback[role=alert]");
    await expect(imageFeedback).toHaveCount(1);
    await expect(imageFeedback).toContainText("through the Image menu");
    await expect(rich).toContainText("Clipboard fallback smoke image");
    await expect(rich.locator("img")).toHaveCount(2);
    await expect(page.locator(".status")).toHaveText("Saved");
    const savedSearch = randomUUID();
    await ipc(page, "mutate", {
      workspace,
      mutation: { kind: "folder", id: savedSearch, name: `Smart ${fixture}`, parentId: null, filter: "#work" },
    });
    await page.reload();
    const smartFolders = page.locator(".sidebar-section").filter({ has: button("Smart folders") });
    await expect(smartFolders.getByRole("link")).toHaveText(["Recent", "Archive", "Templates", "Trash"]);
    await noteList.getByRole("link", { name: "Smart " + fixture, exact: true }).click();
    await expect(page.locator(".folder-list").getByRole("link", { name: saved.title, exact: true })).toBeVisible();
    assert.equal(
      (await ipc(page, "snapshot", { workspace })).folders.find((folder) => folder.id === savedSearch)?.filter,
      "#work",
    );
    await todayButton.click();
    await expect(page.locator(".journal-note-header")).toBeVisible();
    await rich.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText("Offline journal " + fixture);
    await checkBlockInsertionPreview("Add block", "New block", "DIV");
    await button("Create meeting").click();
    const journalMeeting = page.getByRole("dialog", { name: "New meeting", exact: true });
    await expect(journalMeeting).toBeVisible();
    await journalMeeting.getByRole("button", { name: "Close", exact: true }).click();
    await expect(rich).toContainText("Offline journal " + fixture);
    await nav.getByRole("button", { name: "Tasks" }).click();
    await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
    const journal = (await ipc(page, "snapshot", { workspace })).notes.find(
      (note) => note.day && note.markdown.includes(fixture),
    );
    assert(journal?.markdown.includes("Offline journal"), "The rich journal edit was not saved before navigation");
    const task = page.locator("[data-task-id]").filter({ hasText: "Offline task" });
    await expect(task).toBeVisible();
    await expect(page.getByText("Canceled task", { exact: true })).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Show completed and canceled" }).click();
    await expect(page.getByText("Canceled task", { exact: true })).toBeVisible();
    await task.getByRole("checkbox").click();
    await expect(task).toHaveAttribute("data-task-status", "DONE");
    assert(
      (await ipc(page, "snapshot", { workspace })).notes
        .find((n) => n.id === saved.id)
        .markdown.includes("[x] Offline task"),
    );
    await task.getByRole("checkbox").click();
    await expect(task).toHaveAttribute("data-task-status", "OPEN");
    await nav.getByRole("button", { name: "Notes" }).click();
    await button("New board").click();
    const boardName = "Board " + fixture;
    await page.getByRole("dialog").getByRole("textbox").fill(boardName);
    await button("Create").click();
    await expect(page.locator(".kanban-column")).toHaveCount(3);
    const first = page.locator(".kanban-column").first();
    await first.locator(".kanban-add-card").click();
    await first.locator("form input").fill("Card " + fixture);
    await first.locator("form input").press("Enter");
    await expect(first.locator(".kanban-card")).toContainText("Card " + fixture);
    const snapshot = await ipc(page, "snapshot", { workspace });
    assert.equal(snapshot.notes.filter((n) => n.title === "Card " + fixture).length, 1);
    assert.equal(
      snapshot.notes.find((n) => n.title === "Card " + fixture).folderId,
      snapshot.folders.find((f) => f.name === boardName).id,
    );
    await page.screenshot({ path: join(scratch, "board.png") });
    await nav.getByRole("button", { name: "Meetings" }).click();
    // Today's next half-hour can be tomorrow, outside the visible day or week.
    // A future date has a deterministic 09:00 default in the calendar zone.
    const period = button("Choose date");
    const currentPeriod = await period.innerText();
    await button("Next period").click();
    await expect(period).not.toHaveText(currentPeriod);
    await button("New meeting").click();
    await page.locator("#meeting-title").fill("Meeting " + fixture);
    await button("Create meeting").click();
    await expect(
      page
        .locator("[data-meeting-id]")
        .filter({ hasText: "Meeting " + fixture })
        .first(),
    ).toBeVisible();
    const calendarView = page.getByLabel("Calendar view", { exact: true });
    for (const name of ["Month", "Week", "Day", "Schedule"]) {
      await calendarView.click();
      await page.getByRole("option", { name, exact: true }).click();
      await expect(
        page
          .locator("[data-meeting-id]")
          .filter({ hasText: "Meeting " + fixture })
          .first(),
      ).toBeVisible();
    }
    await assert.rejects(ipc(page, "mutate", { workspace, mutation: { kind: "trashNote", id: "missing" } }));
    await assert.rejects(ipc(page, "import_drop", { ticket: "unregistered-ticket" }));
    const invalidExport = await page.evaluate(
      (workspace) =>
        window.__TAURI_INTERNALS__.invoke("save_note_markdown", { workspace, id: "invalid-id" }).catch(String),
      workspace,
    );
    assert.equal(invalidExport, "invalid");
    await nav.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Language", { exact: true }).click();
    await page.getByRole("option", { name: "Русский", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
    await page.getByLabel("Язык", { exact: true }).click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close", exact: true }).click();
    assert((await ipc(page, "search", { workspace, query: "Local smoke" })).length > 0);
    await nav.getByRole("button", { name: "Notes" }).click();
    await checkGrip(page, pid);
  });

  await run(async (page) => {
    const boot = await ipc(page, "bootstrap", { language: "en" });
    const workspace = boot.workspaces[0].id;
    const snapshot = await ipc(page, "snapshot", { workspace });
    assert(
      snapshot.notes.some((note) => note.day && note.markdown.includes("Offline journal " + fixture)),
      "Journal text did not survive a restart",
    );
    await reopenMoved(page, moveTitle, fixture);
    const linked = snapshot.notes.find((note) => note.title === `Smoke ${fixture}`);
    const restored = snapshot.notes.find((note) => note.title === `Previous link title ${fixture}`);
    assert(linked);
    assert.equal(restored?.markdown, `[[${linked.title}|Historical link]]\r\n`);
    assert.deepEqual(restored?.wikiBindings, [{ kind: "WIKI", ordinal: 0, targetId: linked.id }]);
    const note = page.locator("aside").getByRole("link", { name: `Smoke ${fixture}`, exact: true });
    await note.click();
    const rich = page.getByRole("textbox", { name: "Notes", exact: true });
    await expect(rich).toContainText("Offline task");
    await expect(rich).toContainText("Clipboard fallback smoke image");
    await playAudio(rich.locator('audio[aria-label="Smoke audio"]'));
    if (testRecording) await expect(rich.locator('audio:not([aria-label="Smoke audio"])')).toHaveCount(1);
    await page.screenshot({ path: join(scratch, "installed-app.png") });
  });

  assert.deepEqual(failures, [], "Installed page raised unhandled errors");
  assert.deepEqual(network, [], "Installed page attempted an external HTTP request");
  console.log(
    "Installed Windows smoke passed: launch, editor, save, history, files, image, audio, smart folder, journal, board, event, IPC validation, bilingual UI, native close, restart and network checks.",
  );
  if (testRecording) console.log("Synthetic microphone recording, playback and persistence passed.");
}
