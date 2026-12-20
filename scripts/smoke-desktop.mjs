import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const testDownloads = process.env.PLUMB_TEST_DOWNLOADS;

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
    await button("Note actions").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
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
  await expect(rich.locator('[data-placeholder="Как дела сегодня?"]')).toHaveCount(1);
  await checkBlockInsertionPreview("Добавить блок", "Новый блок", "P");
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
  const noteList = page.locator("aside.notes-context");
  await noteList.getByRole("button", { name: saved.title, exact: true }).click();
  await button("Note actions").click();
  await expect(page.getByRole("menuitem", { name: "Version history", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /^(Move note|Move…)$/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const rowActions = noteList.getByRole("button", { name: `Actions for “${movableTitle}”`, exact: true });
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
  await expect(noteList.getByRole("button", { name: movableTitle, exact: true })).toBeVisible();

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
  await noteList.getByRole("button", { name: folderName, exact: true }).filter({ hasText: folderName }).click();
  await page.locator(".notes-collection").getByRole("button", { name: movableTitle, exact: true }).click();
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
  await noteList.getByRole("button", { name: saved.title, exact: true }).click();
  await expect(title).toHaveValue(saved.title);

  await button("Note actions").click();
  const deleteNoteAction = page.getByRole("menuitem", { name: "Delete note", exact: true });
  assert(
    await deleteNoteAction.evaluate((element) => {
      const sample = document.createElement("span");
      sample.style.color = "var(--destructive)";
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

  const attachment = await importFixture(page, "smoke.png", readFileSync("public/plumb.png"));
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
    .getByRole("button", { name: `Smoke ${fixture}`, exact: true })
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
  await audioCard.locator("..").screenshot({ path: join(scratch, "installed-audio-card.png"), animations: "disabled" });
  if (testRecording) {
    await rich.press("Control+End");
    await rich.press("Enter");
    await page.keyboard.type("/audio");
    await page.getByRole("menuitem", { name: "Audio", exact: true }).click();
    await button("Record").click();
    await expect(button("Stop recording")).toBeVisible();
    await delay(400);
    await button("Pause recording").click();
    await expect(button("Resume recording")).toBeVisible();
    await button("Resume recording").click();
    await expect(button("Pause recording")).toBeVisible();
    await delay(750);
    await button("Stop recording").click();
    const recorded = rich.locator('audio:not([aria-label="Smoke audio"])');
    await playAudio(recorded);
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
  const smartFolders = page.locator("section.sidebar-section").filter({ has: button("Smart folders") });
  await expect(smartFolders.getByRole("button")).toHaveText([
    "Smart folders",
    "Recent",
    "Archive",
    "Templates",
    "Trash",
  ]);
  await button(`Smart ${fixture}`).click();
  await expect(page.locator(".notes-collection").getByRole("button", { name: saved.title, exact: true })).toBeVisible();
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
  const journalMeeting = page.getByRole("dialog", { name: "New event", exact: true });
  await expect(journalMeeting).toBeVisible();
  await journalMeeting.getByRole("button", { name: "Close", exact: true }).click();
  await expect(rich).toContainText("Offline journal " + fixture);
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
  const invalidExport = await page.evaluate(
    (workspace) =>
      window.__TAURI_INTERNALS__.invoke("save_note_markdown", { workspace, id: "invalid-id" }).catch(String),
    workspace,
  );
  assert.equal(invalidExport, "invalid");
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
  const linked = snapshot.notes.find((note) => note.title === `Smoke ${fixture}`);
  const restored = snapshot.notes.find((note) => note.title === `Previous link title ${fixture}`);
  assert(linked);
  assert.equal(restored?.markdown, `[[${linked.title}|Historical link]]\r\n`);
  assert.deepEqual(restored?.wikiBindings, [{ kind: "WIKI", ordinal: 0, targetId: linked.id }]);
  const note = page.locator("aside").getByRole("button", { name: `Smoke ${fixture}`, exact: true });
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
