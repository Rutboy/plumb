import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, normalize, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";

const exe = process.env.PLUMB_TEST_INSTALL;
assert(
  process.platform === "win32" && exe && existsSync(exe),
  "Set PLUMB_TEST_INSTALL to the installed Windows plumb.exe",
);
assert(process.env.APPDATA, "APPDATA is required for the disposable-profile check");
const scratch = resolve(".tooling", "desktop-smoke");
const library = process.env.PLUMB_TEST_LIBRARY
  ? resolve(process.env.PLUMB_TEST_LIBRARY)
  : join(process.env.APPDATA, "app.plumb.desktop");
const marker = join(library, ".plumb-smoke-profile");
if (existsSync(join(library, "plumb.sqlite3")))
  assert(existsSync(marker), "Use a disposable Windows account or a fresh Plumb library");
mkdirSync(library, { recursive: true });
writeFileSync(marker, "Created for the local Plumb installed-app test.\n");
mkdirSync(scratch, { recursive: true });
const fixture = randomUUID().slice(0, 8);
const failures = [];
const network = [];
const runFile = promisify(execFile);
const localHosts = ["tauri.localhost", "ipc.localhost", "asset.localhost"];
const testRecording = process.env.PLUMB_TEST_RECORD === "1";

async function getPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function run(perform) {
  const port = await getPort();
  const endpoint = `http://127.0.0.1:${port}`;
  // The test WebView has a loopback-only reject proxy even before CDP attaches.
  const rejectProxy = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await once(rejectProxy, "listening");
  const processHandle = spawn(exe, [], {
    cwd: scratch,
    stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: join(scratch, `webview-${port}`),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
        `--remote-debugging-port=${port}`,
        "--remote-debugging-address=127.0.0.1",
        '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost, EXCLUDE asset.localhost"',
        `--proxy-server=http://127.0.0.1:${rejectProxy.address().port}`,
        `--proxy-bypass-list=localhost;127.0.0.1;${localHosts.join(";")}`,
        "--disable-background-networking",
        "--disable-quic",
        ...(testRecording ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] : []),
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
        await delay(350);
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
    await expect(page.locator("nav.rail")).toBeVisible({ timeout: 20000 });
    await perform(page);
    await runFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `if (!(Get-Process -Id ${processHandle.pid}).CloseMainWindow()) { exit 1 }`,
      ],
      { windowsHide: true },
    );
    if (processHandle.exitCode === null) {
      await Promise.race([
        once(processHandle, "exit"),
        delay(10000).then(() => {
          throw new Error("Plumb did not close");
        }),
      ]);
    }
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

async function playAudio(audio) {
  await expect.poll(() => audio.evaluate((node) => node.readyState)).toBeGreaterThan(0);
  await audio.evaluate((node) => node.play());
  await expect.poll(() => audio.evaluate((node) => node.currentTime)).toBeGreaterThan(0);
}

await run(async (page) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const nav = page.locator("nav.rail");
  const noteAction = async (name) => {
    await page.locator('summary[aria-label="Note actions"]').click();
    await button(name).click();
  };
  const media = await ipc(page, "media_root", {});
  assert.equal(
    normalize(media).toLowerCase(),
    join(library, "media").toLowerCase(),
    "Executable uses the wrong test library",
  );
  const boot = await ipc(page, "bootstrap", { language: "en" });
  assert(boot.workspaces.length >= 1);
  const workspace = boot.workspaces[0].id;
  const rich = page.getByRole("textbox", { name: /^(Notes|Заметки)$/ });
  const todayButton = page.locator('.journal-calendar-day[aria-current="date"]');
  await expect(todayButton).toHaveAttribute("aria-pressed", "true");
  await expect(rich).toBeVisible();
  assert.equal(
    (await ipc(page, "snapshot", { workspace })).notes.length,
    0,
    "Opening today's empty editor must not create a note",
  );
  await nav.getByRole("button", { name: /Settings|Настройки/ }).click();
  await page.getByRole("combobox", { name: /Language|Язык/ }).selectOption("ru");
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await button("Светлая").click();
  await page.getByRole("dialog", { name: "Настройки" }).getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(
    page.locator(".notes-context > header").getByRole("heading", { name: "Заметки", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: join(scratch, "installed-journal-ru.png") });
  await nav.getByRole("button", { name: "Настройки" }).click();
  await page.getByRole("combobox", { name: /Language|Язык/ }).selectOption("en");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await button("Dark").click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await button("Light").click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close", exact: true }).click();
  await page.screenshot({ path: join(scratch, "installed-journal.png") });
  await page.keyboard.press("Control+n");
  const title = page.getByRole("textbox", { name: "Title" });
  await title.fill(`Smoke ${fixture}`);
  await rich.click();
  await page.keyboard.insertText("Write in the installed rich editor.");
  await noteAction("Markdown");
  await expect(page.getByRole("textbox", { name: "Markdown" })).toHaveValue(/Write in the installed rich editor/);
  assert((await ipc(page, "search", { workspace, query: "installed rich editor" })).length > 0);
  await page.getByRole("textbox", { name: "Markdown" }).fill("# Local smoke\n\n- [ ] Offline task\n\n#work");
  await expect(page.locator(".status")).toHaveText("Saved");
  await noteAction("Rich text");
  await expect(rich).toContainText("Offline task");
  await noteAction("Version history");
  await expect(page.getByRole("dialog", { name: "Version history" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  const attachment = await importFixture(page, "smoke.png", readFileSync("public/plumb.png"));
  const audioFile = await importFixture(page, "smoke.wav", silentWav());
  const document = await importFixture(page, "smoke.txt", Buffer.from("Local attachment"));
  assert.equal(attachment.kind, "image");
  assert.equal(audioFile.kind, "audio");
  assert.equal(document.kind, "file");
  await noteAction("Markdown");
  await page
    .getByRole("textbox", { name: "Markdown" })
    .fill(
      [
        "# Local smoke",
        "- [ ] Offline task",
        "#work",
        `![Smoke](/api/images/${attachment.id})`,
        `[Smoke audio](/api/audio/${audioFile.id})`,
        `[smoke.txt](/api/note-files/${document.id} "kakdela-file-v1")`,
      ].join("\n\n"),
    );
  await expect(page.locator(".status")).toHaveText("Saved");
  await noteAction("Rich text");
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
  await playAudio(rich.locator('audio[aria-label="Smoke audio"]'));
  await expect(rich.getByText("smoke.txt", { exact: true })).toBeVisible();
  if (testRecording) {
    await rich.press("Control+End");
    await rich.press("Enter");
    await page.keyboard.type("/audio");
    await page.getByRole("menuitem", { name: "Audio", exact: true }).click();
    await button("Record").click();
    await expect(button("Stop recording")).toBeVisible();
    await delay(1100);
    await button("Stop recording").click();
    const recorded = rich.locator('audio:not([aria-label="Smoke audio"])');
    await playAudio(recorded);
    await expect(page.locator(".status")).toHaveText("Saved");
  }
  await page.getByRole("button", { name: "New smart folder", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill(`Smart ${fixture}`);
  await page.getByRole("dialog").getByLabel("Search filter", { exact: true }).fill("#work");
  await button("Save").click();
  await button(`Smart ${fixture}`).click();
  await expect(page.locator("aside").getByRole("button", { name: `Smoke ${fixture}`, exact: true })).toBeVisible();
  await todayButton.click();
  await expect(page.locator(".plumb-note-header-journal")).toBeVisible();
  await rich.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("Offline journal " + fixture);
  await nav.getByRole("button", { name: "Tasks" }).click();
  await expect(page.getByRole("heading", { name: "Tasks", exact: true })).toBeVisible();
  const journal = (await ipc(page, "snapshot", { workspace })).notes.find(
    (note) => note.day && note.markdown.includes(fixture),
  );
  assert(journal?.markdown.includes("Offline journal"), "The rich journal edit was not saved before navigation");
  await button("Boards").click();
  await button("New board").click();
  await page.getByLabel("Name", { exact: true }).fill(`Board ${fixture}`);
  await button("Save").click();
  await button("New task").click();
  const taskTitle = `Schedule review ${fixture}`;
  await page.getByLabel("Title", { exact: true }).fill(taskTitle);
  await page.getByLabel("Due date", { exact: true }).fill(journal.day);
  await button("Save").click();
  await expect(button(taskTitle)).toBeVisible();
  await page.getByLabel("Task dates", { exact: true }).selectOption("undated");
  await expect(button(taskTitle)).toHaveCount(0);
  await page.getByLabel("Task dates", { exact: true }).selectOption("all");
  await expect(button(taskTitle)).toBeVisible();
  await nav.getByRole("button", { name: "Notes" }).click();
  await todayButton.click();
  const reminders = page.getByRole("region", { name: "Tasks for this day" });
  const review = reminders.getByRole("button", { name: taskTitle, exact: true });
  await review.click();
  await expect(review).toHaveAttribute("aria-pressed", "true");
  await nav.getByRole("button", { name: "Meetings" }).click();
  await button("New meeting").click();
  await page.getByLabel("Title", { exact: true }).fill(`Meeting ${fixture}`);
  await button("Save").click();
  const calendarView = page.getByLabel("Calendar view", { exact: true });
  await calendarView.selectOption("Week");
  await expect(page.locator(".calendar-week .calendar-cell")).toHaveCount(7);
  await expect(page.locator(".calendar-week .event-chip").filter({ hasText: `Meeting ${fixture}` })).toBeVisible();
  await calendarView.selectOption("Day");
  await expect(page.locator(".meeting-timetable .calendar-cell")).toHaveCount(1);
  await expect(page.locator(".event-agenda")).toContainText(`Meeting ${fixture}`);
  await assert.rejects(ipc(page, "mutate", { workspace, mutation: { kind: "trashNote", id: "missing" } }));
  await assert.rejects(ipc(page, "import_drop", { ticket: "unregistered-ticket" }));
  await nav.getByRole("button", { name: "Settings" }).click();
  await page.getByLabel("Language", { exact: true }).selectOption("ru");
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await page.getByLabel("Язык", { exact: true }).selectOption("en");
  await page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name: "Close", exact: true }).click();
  assert((await ipc(page, "search", { workspace, query: "Local smoke" })).length > 0);
});

await run(async (page) => {
  const boot = await ipc(page, "bootstrap", { language: "en" });
  const workspace = boot.workspaces[0].id;
  const snapshot = await ipc(page, "snapshot", { workspace });
  assert(
    snapshot.notes.some((note) => note.day && note.markdown.includes("Offline journal " + fixture)),
    "Journal text did not survive a restart",
  );
  const note = page.locator("aside").getByRole("button", { name: `Smoke ${fixture}`, exact: true });
  await note.click();
  const rich = page.getByRole("textbox", { name: "Notes", exact: true });
  await expect(rich).toContainText("Offline task");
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
