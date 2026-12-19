import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium, expect } from "@playwright/test";

const exe = process.env.PLUMB_TEST_INSTALL;
assert(process.platform === "win32" && exe && existsSync(exe), "Set PLUMB_TEST_INSTALL to the installed Windows plumb.exe");
assert(process.env.APPDATA, "APPDATA is required for the disposable-profile check");
const scratch = resolve(".tooling", "desktop-smoke");
const library = join(process.env.APPDATA, "app.plumb.desktop");
const marker = join(library, ".plumb-smoke-profile");
if (existsSync(join(library, "plumb.sqlite3"))) assert(existsSync(marker), "Use a disposable Windows account or a fresh Plumb library");
mkdirSync(library, { recursive: true });
writeFileSync(marker, "Created for the local Plumb installed-app test.\n");
mkdirSync(scratch, { recursive: true });
const fixture = randomUUID().slice(0, 8);
const failures = [];
const network = [];
const runFile = promisify(execFile);

async function getPort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function run(perform) {
  const port = await getPort();
  const endpoint = `http://127.0.0.1:${port}`;
  const processHandle = spawn(exe, [], {
    cwd: scratch, stdio: "ignore",
    env: {
      ...process.env,
      WEBVIEW2_USER_DATA_FOLDER: join(scratch, `webview-${port}`),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
        `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1",
        '--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE tauri.localhost, EXCLUDE ipc.localhost, EXCLUDE asset.localhost"',
        "--disable-background-networking", "--no-proxy-server",
      ].join(" "),
    },
  });
  let browser;
  try {
    const deadline = Date.now() + 20000;
    for (;;) {
      assert.equal(processHandle.exitCode, null, "Plumb exited during startup");
      try { browser = await chromium.connectOverCDP(endpoint, { timeout: 800 }); break; }
      catch (error) { if (Date.now() > deadline) throw error; await delay(350); }
    }
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 10000 });
    page.on("pageerror", error => failures.push(error.message));
    page.on("request", request => {
      const url = new URL(request.url());
      if (["http:", "https:"].includes(url.protocol) && !["tauri.localhost", "ipc.localhost", "asset.localhost"].includes(url.hostname)) network.push(url.origin);
    });
    await expect(page.locator("nav.rail")).toBeVisible({ timeout: 20000 });
    await perform(page);
    await runFile("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `if (!(Get-Process -Id ${processHandle.pid}).CloseMainWindow()) { exit 1 }`,
    ], { windowsHide: true });
    if (processHandle.exitCode === null) {
      await Promise.race([once(processHandle, "exit"), delay(10000).then(() => { throw new Error("Plumb did not close"); })]);
    }
  } finally {
    await browser?.close().catch(() => undefined);
    if (processHandle.exitCode === null) processHandle.kill();
  }
}

function ipc(page, command, args) {
  return page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
}

function importFixture(page, name, contents) {
  return page.evaluate(async ({ name, contents }) => {
    const filename = new TextEncoder().encode(name);
    const data = Uint8Array.from(atob(contents), value => value.charCodeAt(0));
    const blob = new Uint8Array(4 + filename.length + data.length);
    new DataView(blob.buffer).setUint32(0, filename.length, true);
    blob.set(filename, 4);
    blob.set(data, 4 + filename.length);
    return window.__TAURI_INTERNALS__.invoke("paste_attachment", blob);
  }, { name, contents: contents.toString("base64") });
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

await run(async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const nav = page.locator("nav.rail");
  const boot = await ipc(page, "bootstrap", { language: "en" });
  assert(boot.workspaces.length >= 1);
  const workspace = boot.workspaces[0].id;
  await nav.getByRole("button", { name: /Settings|Настройки/ }).click();
  await page.getByRole("combobox", { name: /Language|Язык/ }).selectOption("en");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByLabel("Theme", { exact: true }).selectOption("dark");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByLabel("Theme", { exact: true }).selectOption("light");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await nav.getByRole("button", { name: "Notes" }).click();
  await page.keyboard.press("Control+n");
  const title = page.getByRole("textbox", { name: "Title" });
  await title.fill(`Smoke ${fixture}`);
  const rich = page.getByRole("textbox", { name: "Notes", exact: true });
  await rich.click();
  await page.keyboard.insertText("Write in the installed rich editor.");
  await button("Markdown").click();
  await expect(page.getByRole("textbox", { name: "Markdown" })).toHaveValue(/Write in the installed rich editor/);
  assert((await ipc(page, "search", { workspace, query: "installed rich editor" })).length > 0);
  await page.getByRole("textbox", { name: "Markdown" }).fill("# Local smoke\n\n- [ ] Offline task\n\n#work");
  await expect(page.locator(".status")).toHaveText("Saved");
  await button("Rich text").click();
  await expect(rich).toContainText("Offline task");
  await button("Version history").click();
  await expect(page.getByRole("dialog", { name: "Version history" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  const attachment = await importFixture(page, "smoke.png", readFileSync("public/plumb.png"));
  const audioFile = await importFixture(page, "smoke.wav", silentWav());
  const document = await importFixture(page, "smoke.txt", Buffer.from("Local attachment"));
  assert.equal(attachment.kind, "image");
  assert.equal(audioFile.kind, "audio");
  assert.equal(document.kind, "file");
  await button("Markdown").click();
  await page.getByRole("textbox", { name: "Markdown" }).fill([
    "# Local smoke", "- [ ] Offline task", "#work", `![Smoke](/api/images/${attachment.id})`,
    `[Smoke audio](/api/audio/${audioFile.id})`, `[smoke.txt](/api/note-files/${document.id} "kakdela-file-v1")`,
  ].join("\n\n"));
  await expect(page.locator(".status")).toHaveText("Saved");
  await button("Rich text").click();
  const image = rich.locator("img").first();
  try { await expect(image).toBeVisible(); }
  catch (error) {
    const root = await ipc(page, "media_root", {}).catch(error => String(error));
    const diagnostics = await page.evaluate(({ root, filename }) => ({
      imageNodes: [...document.querySelectorAll(".ProseMirror img, .milkdown-image-block, .milkdown-image-inline")]
        .map(node => node.outerHTML.slice(0, 340)),
      assetUrl: window.__TAURI_INTERNALS__.convertFileSrc(root + "/" + filename),
    }), { root, filename: attachment.filename });
    console.error(diagnostics);
    throw error;
  }
  await expect.poll(() => image.evaluate(node => ({ loaded: node.complete && node.naturalWidth > 0, url: new URL(node.src).hostname })))
    .toMatchObject({ loaded: true });
  await expect.poll(() => rich.locator("audio").evaluate(audio => audio.readyState)).toBeGreaterThan(0);
  await expect(rich.getByText("smoke.txt", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New smart folder", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Name", { exact: true }).fill(`Smart ${fixture}`);
  await page.getByRole("dialog").getByLabel("Search filter", { exact: true }).fill("#work");
  await button("Save").click();
  await button(`Smart ${fixture}`).click();
  await expect(page.locator("aside").getByRole("button", { name: `Smoke ${fixture}`, exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Journal" }).click();
  const journalCreate = page.locator("main").getByRole("button", { name: "New note" });
  await expect(journalCreate.or(rich)).toBeVisible();
  if (await journalCreate.isVisible()) await journalCreate.click();
  await rich.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("Offline journal " + fixture);
  await nav.getByRole("button", { name: "Tasks" }).click();
  const journal = (await ipc(page, "snapshot", { workspace })).notes.find(note => note.day && note.markdown.includes(fixture));
  assert(journal?.markdown.includes("Offline journal"), "The rich journal edit was not saved before navigation");
  await button("New board").click();
  await page.getByLabel("Name", { exact: true }).fill(`Board ${fixture}`);
  await button("Save").click();
  await button("New task").click();
  await page.getByLabel("Title", { exact: true }).fill("Schedule review");
  await button("Save").click();
  await expect(page.getByRole("button", { name: "Schedule review" })).toBeVisible();
  await nav.getByRole("button", { name: "Calendar" }).click();
  await button("New event").click();
  await page.getByLabel("Title", { exact: true }).fill(`Meeting ${fixture}`);
  await button("Save").click();
  await expect(page.locator(".event-agenda")).toContainText(`Meeting ${fixture}`);
  await assert.rejects(ipc(page, "mutate", { workspace, mutation: { kind: "trashNote", id: "missing" } }));
  await assert.rejects(ipc(page, "import_drop", { ticket: "unregistered-ticket" }));
  await nav.getByRole("button", { name: "Settings" }).click();
  await page.getByLabel("Language", { exact: true }).selectOption("ru");
  await expect(page.getByRole("heading", { name: "Настройки" })).toBeVisible();
  await page.getByLabel("Язык", { exact: true }).selectOption("en");
  assert((await ipc(page, "search", { workspace, query: "Local smoke" })).length > 0);
});

await run(async page => {
  const boot = await ipc(page, "bootstrap", { language: "en" });
  const workspace = boot.workspaces[0].id;
  const snapshot = await ipc(page, "snapshot", { workspace });
  assert(snapshot.notes.some(note => note.day && note.markdown.includes("Offline journal " + fixture)), "Journal text did not survive a restart");
  const note = page.locator("aside").getByRole("button", { name: `Smoke ${fixture}`, exact: true });
  await note.click();
  await expect(page.getByRole("textbox", { name: "Notes", exact: true })).toContainText("Offline task");
  await page.screenshot({ path: join(scratch, "installed-app.png") });
});

assert.deepEqual(failures, [], "Installed page raised unhandled errors");
assert.deepEqual(network, [], "Installed page attempted an external HTTP request");
console.log("Installed Windows smoke passed: launch, editor, save, history, files, image, audio, smart folder, journal, board, event, IPC validation, bilingual UI, native close, restart and network checks.");
