import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  constants,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect } from "@playwright/test";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const menu = (page, name) => page.getByRole("menuitem", { name, exact: true });
const corpus = resolve(".tooling/corpus/fixtures");

async function setup(page, ipc) {
  const workspace = (await ipc(page, "bootstrap", { language: "en" })).defaultWorkspaceId;
  await ipc(page, "mutate", { workspace, mutation: { kind: "settings", language: "en", theme: "light" } });
  await page.reload();
  await expect(page.locator(".ProseMirror").first()).toBeVisible();
  return workspace;
}

function assetId(note, kind) {
  const links = [...(note?.markdown ?? "").matchAll(/\/api\/(audio|images)\/([a-f0-9-]{36})/g)];
  if (links.length === 1 && links[0][1] === kind) return links[0][2];
}

async function newAsset(read, kind, previous) {
  await expect
    .poll(
      async () => {
        const id = assetId(await read(), kind);
        return !!id && id !== previous;
      },
      { timeout: 20000 },
    )
    .toBe(true);
  const id = assetId(await read(), kind);
  assert(id && id !== previous);
  return id;
}

export async function mediaNotes({ run, ipc, scratch, fixture, playAudio, mediaDialog, dropMedia }) {
  const profile = join(scratch, "notes-" + fixture);
  const title = "Audio " + fixture;
  const meeting = "Meeting " + fixture;
  const noteId = randomUUID();
  let workspace, regularAudio, meetingAudio;
  const snapshot = (page) => ipc(page, "snapshot", { workspace });
  const regular = async (page) => (await snapshot(page)).notes.find((n) => n.title === title);
  const linked = async (page) => (await snapshot(page)).notes.find((n) => n.id === noteId);
  await run(async (page, pid) => {
    workspace = await setup(page, ipc);
    const rich = page.locator(".ProseMirror").first();
    const add = async (name) => {
      await rich.click();
      await rich.press("Control+End");
      await rich.press("Enter");
      await page.keyboard.type("/audio");
      await menu(page, "Audio").click();
      await dropMedia(page, rich.locator(".kakdela-audio-empty"), join(corpus, name));
    };
    await page.keyboard.press("Control+n");
    const field = page.getByRole("textbox", { name: "Title", exact: true });
    await expect(field).toBeFocused();
    await field.fill(title);
    await rich.click();
    await page.keyboard.insertText("Keep this text");
    await add("voice.wav");
    const wav = await newAsset(() => regular(page), "audio");
    await playAudio(rich.locator("audio"));
    await button(rich, "Audio actions").click();
    await menu(page, "Delete block").click();
    await expect(rich.locator("audio")).toHaveCount(0);
    await expect.poll(async () => (await regular(page)).markdown).not.toContain("/api/audio/");
    await add("enhanced.mp4");
    regularAudio = await newAsset(() => regular(page), "audio", wav);
    const note = await regular(page);
    assert(!note.day && note.markdown.includes("Keep this text"));
    assert.match((await ipc(page, "attachment_src", { id: regularAudio })).filename, /\.m4a$/);
    await playAudio(rich.locator("audio"));
    console.log("Regular note retained text after WAV removal and played E-AC-3 video audio");

    // Seed today's event and the same pending audio entry used by Add materials.
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    const day = new Date().toISOString().slice(0, 10);
    const id = randomUUID();
    const mutate = (mutation) => ipc(page, "mutate", { workspace, mutation });
    await mutate({
      kind: "event",
      event: {
        id,
        calendarId: (await snapshot(page)).calendars[0].id,
        title: meeting,
        start: day + "T10:00:00Z",
        end: day + "T11:00:00Z",
        timeZone: "UTC",
        allDay: false,
        description: "",
        location: "",
      },
    });
    await mutate({ kind: "linkMeetingNote", id, noteId, title: meeting, audio: true });
    await page.reload();
    await page
      .getByTestId("calendar-events-panel")
      .locator(".journal-meeting-link")
      .filter({ hasText: meeting })
      .click();
    await button(rich, "Record").click();
    await expect(button(rich, "Stop recording")).toBeVisible();
    await delay(1800);
    await button(rich, "Pause recording").click();
    await expect(button(rich, "Resume recording")).toBeVisible();
    await button(rich, "Stop recording").click();
    const recorded = await newAsset(() => linked(page), "audio");
    await playAudio(rich.locator("audio"));
    const token = randomUUID();
    const input = join(scratch, "Video " + token + ".mov");
    copyFileSync(join(corpus, "fallback.mov"), input, constants.COPYFILE_EXCL);
    try {
      await button(rich, "Audio actions").click();
      await menu(page, "Replace file").click();
      await mediaDialog(pid, token, "Open");
      meetingAudio = await newAsset(() => linked(page), "audio", recorded);
      await playAudio(rich.locator("audio"));
    } finally {
      unlinkSync(input);
    }
  }, profile);
  await run(async (page) => {
    const meetingNote = await linked(page);
    assert.equal(meetingNote.audioEntryPending, false);
    assert.equal(assetId(meetingNote, "audio"), meetingAudio);
    assert.equal(assetId(await regular(page), "audio"), regularAudio);
    for (const id of [regularAudio, meetingAudio]) {
      const file = await ipc(page, "attachment_src", { id });
      assert.match(file.filename, /\.m4a$/);
      assert(file.size > 0);
    }
  }, profile);
}

export async function mediaFiles({ run, ipc, scratch, fixture, mediaDialog, dropMedia, checkFileDrop }) {
  const profile = join(scratch, "files-" + fixture);
  const marker = "Picture " + fixture;
  const token = randomUUID();
  const source = join(scratch, "Source " + token + ".png");
  const download = join(scratch, "Image " + token + ".png");
  let workspace, journalId, edited;
  const notes = async (page) => (await ipc(page, "snapshot", { workspace })).notes;
  const picture = async (page) => (await notes(page)).find((n) => n.id === journalId);
  await run(async (page, pid) => {
    workspace = await setup(page, ipc);
    const rich = page.locator(".ProseMirror").first();
    await rich.click();
    await page.keyboard.insertText(marker);
    await expect
      .poll(async () => {
        journalId = (await notes(page)).find((note) => note.day && note.markdown.trim() === marker)?.id;
        return journalId;
      })
      .toMatch(/^[a-f0-9-]{36}$/);
    // Dropping a block image inside text splits the paragraph at the drop point.
    await rich.press("End");
    await rich.press("Enter");
    const target = rich.locator("p").nth(1);
    await expect(target).toHaveText("");
    const png = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 160, 180);
      ctx.fillStyle = "blue";
      ctx.fillRect(160, 0, 160, 180);
      return canvas.toDataURL().split(",")[1];
    });
    const sourceBytes = Buffer.from(png, "base64");
    const mediaRoot = await ipc(page, "media_root", {});
    writeFileSync(source, sourceBytes, { flag: "wx" });
    let original;
    try {
      await dropMedia(page, target, source);
      original = await newAsset(() => picture(page), "images");
      const file = await ipc(page, "attachment_src", { id: original });
      assert.equal(file.kind, "image");
      assert.deepEqual(readFileSync(join(mediaRoot, file.filename)), sourceBytes);
      await expect(rich.locator("p").first()).toHaveText(marker);
    } finally {
      unlinkSync(source);
    }
    const image = rich.locator(".image-wrapper img");
    const toolbar = page.getByRole("group", { name: "Image actions", exact: true });
    await expect(image).toHaveCount(1);
    await expect.poll(() => image.evaluate((img) => [img.naturalWidth, img.naturalHeight])).toEqual([320, 180]);
    await image.click();
    await button(toolbar, "Edit").click();
    const dialog = page.getByRole("dialog", { name: "Edit image" });
    await expect(button(dialog, "Save")).toBeEnabled();
    await button(dialog, "Flip horizontally").click();
    await button(dialog, "Save").click();
    await expect(dialog).toHaveCount(0);
    edited = await newAsset(() => picture(page), "images", original);
    const file = await ipc(page, "attachment_src", { id: edited });
    if (!(await toolbar.isVisible())) await image.click();
    await button(toolbar, "More").click();
    await menu(page, "Download").click();
    await mediaDialog(pid, token, "Save", "Image");
    await expect.poll(() => existsSync(download) && statSync(download).size).toBe(file.size);
    const bytes = readFileSync(download);
    assert(bytes.equals(readFileSync(join(mediaRoot, file.filename))));
    const pixels = await page.evaluate(async (data) => {
      const blob = new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/png" });
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, 100, 50);
      bitmap.close();
      return [25, 75].map((x) => [...ctx.getImageData(x, 25, 1, 1).data]);
    }, bytes.toString("base64"));
    assert.deepEqual(pixels, [
      [0, 0, 255, 255],
      [255, 0, 0, 255],
    ]);
    console.log("Saved PNG matched the edited bytes and reflected pixels");
    await checkFileDrop(page, ipc, scratch, workspace, fixture);
  }, profile);
  await run(async (page) => {
    const journal = await picture(page);
    assert(journal?.day);
    assert.equal(journal.markdown.split("\n\n")[0], marker);
    assert.equal(assetId(journal, "images"), edited);
    const file = await ipc(page, "attachment_src", { id: edited });
    assert.deepEqual(readFileSync(join(await ipc(page, "media_root", {}), file.filename)), readFileSync(download));
    assert((await notes(page)).find((n) => n.title === "Attachment " + fixture)?.markdown.includes("before close"));
  }, profile);
}

// A small PCM header and a sparse tail keep normalization active long enough
// to observe the native staging directory without buffering decoded audio.
function writeLongInput(path) {
  const wav = readFileSync(join(corpus, "voice.wav"));
  const data = wav.indexOf("data");
  assert(data > 0 && wav.readUInt32LE(24) === 16000 && wav.readUInt16LE(32) === 2);
  const bytes = 900 * 16000 * 2;
  wav.writeUInt32LE(data + bytes, 4);
  wav.writeUInt32LE(bytes, data + 4);
  writeFileSync(path, wav, { flag: "wx" });
  truncateSync(path, data + 8 + bytes);
}

async function busyNotice(page) {
  const notice = page.locator(".notice");
  await expect(notice).toContainText("Finish the attachment or recording first");
  await button(notice, "Close").click();
  await expect(notice).toHaveCount(0);
}

async function importClose(page) {
  await expect
    .poll(
      async () =>
        page.isClosed() ||
        page
          .locator(".notice")
          .isVisible()
          .catch(() => page.isClosed()),
    )
    .toBe(true);
  if (page.isClosed()) return false;
  await busyNotice(page);
  await expect(button(page, "Cancel import")).toHaveCount(0);
  const cancelled = page.locator('.kakdela-audio[data-phase="empty"]');
  await expect(cancelled).toHaveCount(1);
  await expect(cancelled.locator(".kakdela-audio-error")).toHaveCount(0);
  return true;
}

export async function mediaGuards({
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
}) {
  const { withFullRecordingVolume } = await import("./transfer-volume.mjs");
  const marker = "Guard " + fixture;
  const profile = join(scratch, "guards-" + fixture);
  const token = randomUUID();
  const mov = join(scratch, "Video " + token + ".mov");
  const wav = join(scratch, "Long " + token + ".wav");
  const temporary = () => readdirSync(library).filter((name) => /^(\.note-import-|\.tmp)/.test(name));
  let workspace, asset, path, original, files;
  const read = async (page) =>
    (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.day && n.markdown.includes(marker));
  const intact = async (page) => {
    assert.equal(assetId(await read(page), "audio"), asset);
    assert.deepEqual(readdirSync(join(library, "media")).sort(), files);
    assert(readFileSync(path).equals(original));
    assert.deepEqual(temporary(), []);
    await playAudio(page.locator(".ProseMirror audio"));
  };
  writeLongInput(wav);
  try {
    await run(
      async (page, pid) => {
        workspace = await setup(page, ipc);
        const rich = page.locator(".ProseMirror").first();
        const addBlock = async () => {
          await rich.press("Control+End");
          await rich.press("Enter");
          await page.keyboard.type("/audio");
          await menu(page, "Audio").click();
        };
        await rich.click();
        await page.keyboard.insertText(marker);
        await addBlock();
        await button(rich, "Record").click();
        const stop = button(rich, "Stop recording");
        await expect(stop).toBeVisible();
        await delay(1500);
        await rich.locator("p").first().click();
        await page.keyboard.press("Control+a");
        await page.keyboard.press("Backspace");
        const discard = page.getByRole("alertdialog", { name: "Discard this recording?" });
        await button(discard, "Cancel").click();
        await expect(discard).toHaveCount(0);
        await expect(stop).toBeVisible();
        await page.keyboard.press("Control+n");
        await busyNotice(page);
        await expect(stop).toBeVisible();
        await requestClose(pid);
        await busyNotice(page);
        await expect(stop).toBeVisible();
        await stop.click();
        asset = await newAsset(() => read(page), "audio");
        const file = await ipc(page, "attachment_src", { id: asset });
        path = join(library, "media", file.filename);
        original = readFileSync(path);
        assert(original.length > 0);
        files = readdirSync(join(library, "media")).sort();
        await expect.poll(temporary).toEqual([]);
        console.log("Recording survived cancelled deletion, navigation and close");
        copyFileSync(join(corpus, fullVolume ? "fallback.mov" : "unsupported.mov"), mov, constants.COPYFILE_EXCL);
        try {
          const replace = async () => {
            await button(rich, "Audio actions").click();
            await menu(page, "Replace file").click();
            await mediaDialog(pid, token, "Open");
            await expect(rich.locator(".kakdela-audio-error")).toContainText(
              fullVolume ? "Could not read or write the file" : "This audio codec is not supported",
            );
          };
          if (fullVolume) await withFullRecordingVolume(library, scratch, replace);
          else await replace();
        } finally {
          unlinkSync(mov);
        }
        await intact(page);
        console.log(
          "Original audio intact after failed MOV replacement",
          fullVolume ? "on full NTFS" : "with unsupported audio",
        );
        await addBlock();
        const start = async () => {
          await dropMedia(page, rich.locator(".kakdela-audio-empty"), wav);
          await expect(button(rich, "Cancel import")).toBeVisible();
          await expect
            .poll(() => temporary().some((name) => name.startsWith(".note-import-")), { timeout: 15000 })
            .toBe(true);
          await expect(button(rich, "Cancel import")).toBeVisible();
        };
        await start();
        await button(rich, "Cancel import").click();
        await expect(button(rich, "Cancel import")).toHaveCount(0);
        await expect.poll(temporary).toEqual([]);
        await intact(page);
        await start();
      },
      profile,
      false,
      importClose,
    );
  } finally {
    unlinkSync(wav);
  }
  await run(intact, profile);
}
