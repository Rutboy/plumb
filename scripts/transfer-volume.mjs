import { expect } from "@playwright/test";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const mib = 1048576;
const body = ("Plumb transfer " + "x".repeat(1000) + "\n").repeat(480);
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
function receipts(library) {
  const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: true });
  try {
    return db.prepare("SELECT COUNT(*) AS n FROM note_imports").get().n;
  } finally {
    db.close();
  }
}
function temporary(library) {
  return readdirSync(library).filter((name) => /^(\.note-import-|\.plumb-export-)/.test(name));
}
export function verifyVolume(library, notes, reimport) {
  expect(notes).toHaveLength(4);
  expect(notes.find((n) => n.title === "Plan").markdown).toBe(body);
  expect(notes.find((n) => n.title === "Plain").markdown).toBe("Offline text");
  expect(notes.find((n) => n.day === "2026-03-01").markdown).toBe("Appended");
  expect(notes.find((n) => n.title === "Gallery").markdown).toContain("End of gallery");
  expect(temporary(library)).toEqual([]);
  expect(receipts(library)).toBe(reimport ? 1 : 2);
  console.log("Verified four notes, exact Markdown and TXT, receipts", receipts(library));
}

function fillRecordingVolume(fd, cluster) {
  const block = Buffer.alloc(mib, 42);
  let written = 0;
  // Finish the last partial MiB one allocation unit at a time.
  for (const size of [mib, cluster]) {
    try {
      while (written <= 96 * mib) {
        const n = writeSync(fd, block, 0, size);
        expect(n).toBeGreaterThan(0);
        written += n;
      }
      throw new Error("Expected a full test volume");
    } catch (error) {
      if (error.code !== "ENOSPC") throw error;
    }
  }
}

// Only on the disposable NTFS image mounted and verified by transfer-vm.ps1.
// Keep the independent Save As destination writable through the failed retry.
export async function withFullRecordingVolume(library, scratch, check) {
  const root = process.env.PLUMB_TEST_SMALL_VOLUME;
  expect(process.platform).toBe("win32");
  expect(process.env.GITHUB_ACTIONS).toBe("true");
  expect(process.env.GITHUB_REPOSITORY).toBe("Rutboy/plumb");
  expect(process.env.ACCEPTANCE_HOST).toBe("github-hosted");
  expect(process.env.CHECK_TRANSFER).toBe("true");
  expect(process.env.GITHUB_WORKFLOW_REF).toBe("Rutboy/plumb/.github/workflows/ci.yml@" + process.env.GITHUB_REF);
  expect(root).toMatch(/^[a-z]:\\transfer$/i);
  expect(root[0].toLowerCase()).not.toBe(process.env.SystemDrive[0].toLowerCase());
  expect(realpathSync(root).toLowerCase()).toBe(root.toLowerCase());
  expect(realpathSync(library).toLowerCase()).toBe(join(root, "library").toLowerCase());
  expect(realpathSync(scratch)[0].toLowerCase()).not.toBe(root[0].toLowerCase());
  const stats = statfsSync(root);
  expect(stats.blocks * stats.bsize).toBeLessThanOrEqual(96 * mib);
  expect(stats.bavail * stats.bsize).toBeGreaterThan(4 * mib);
  const file = join(root, "recording-pressure.bin");
  const fd = openSync(file, "wx");
  try {
    try {
      fillRecordingVolume(fd, stats.bsize);
    } finally {
      closeSync(fd);
    }
    const full = statfsSync(root);
    console.log("Recording retry after ENOSPC, free bytes", full.bavail * full.bsize);
    expect(full.bavail).toBe(0);
    await check();
    expect(temporary(library)).toEqual([]);
  } finally {
    unlinkSync(file);
  }
  expect(statfsSync(root).bavail * stats.bsize).toBeGreaterThan(4 * mib);
}

export async function checkVolume({
  page,
  dialog,
  settings,
  button,
  drop,
  library,
  scratch,
  downloads,
  reimport,
  read,
}) {
  const root = process.env.PLUMB_TEST_SMALL_VOLUME;
  expect(root).toMatch(/^[a-z]:\\transfer$/i);
  const target = reimport ? library : downloads;
  expect(realpathSync(target).toLowerCase()).toBe(join(root, reimport ? "library" : "output").toLowerCase());
  const file = join(root, "pressure.bin");
  const stats = statfsSync(root);
  expect(stats.blocks * stats.bsize).toBeLessThanOrEqual(96 * mib);
  const click = (name) => button(name, dialog).click();
  const open = (name) => button(name, settings).click();
  const archive = join(downloads, "Plumb.zip");
  const folder = join(scratch, "offline");
  if (reimport) {
    await drop(reimport);
    await expect(dialog).toContainText("Notes found · 4");
  } else {
    mkdirSync(join(folder, "A", "B"), { recursive: true });
    writeFileSync(join(folder, "A", "B", "Plan.markdown"), body);
    writeFileSync(join(folder, "Plain.txt"), "Offline text");
    await drop(folder);
    await expect(dialog).toContainText("Notes found · 2");
    await click("Import");
    await expect(dialog).toContainText("Folders created2");
    await click("Done");
    await open("Import notes");
    await drop("volume-media.zip");
    await expect(dialog).toContainText("Notes found · 3");
    await click("Import");
    await expect(dialog).toContainText("Files2");
    await expect(dialog).toContainText("Images5");
    await click("Done");
    verifyVolume(library, (await read()).notes, false);
    await open("Export notes");
  }
  const action = reimport ? "Import" : "Export ZIP";
  const source = reimport ? reimport : join(folder, "A", "B", "Plan.markdown");
  const before = hash(source);
  const media = () =>
    readdirSync(join(library, "media"))
      .sort()
      .map((name) => hash(join(library, "media", name)));
  const originals = media();
  const outputs = readdirSync(downloads);
  // Allow the rewritten text spool on import, but not the SQLite publication.
  const space = statfsSync(root);
  const reserve = (reimport ? 0.75 : 4) * mib;
  const bytes = space.bavail * space.bsize - reserve;
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThan(96 * mib);
  writeFileSync(file, Buffer.alloc(bytes, 42), { flag: "wx" });
  try {
    console.log(action, "free bytes", statfsSync(root).bavail * space.bsize, "source SHA256", before);
    await click(action);
    const alert = dialog.getByRole("alert");
    await expect(alert).toContainText("free space", { timeout: 30000 });
    console.log(await alert.innerText());
    await expect(button(action, dialog)).toBeEnabled();
    expect(readdirSync(downloads)).toEqual(outputs);
    expect(hash(source)).toBe(before);
    expect(media()).toEqual(originals);
    if (reimport) {
      expect(receipts(library)).toBe(0);
      expect((await read()).notes).toHaveLength(0);
      await click("Cancel");
      await expect.poll(() => temporary(library)).toEqual([]);
    } else verifyVolume(library, (await read()).notes, false);
    console.log("Failure preserved source, media and outputs. No temporary transfer files");
  } finally {
    unlinkSync(file);
  }
  if (reimport) {
    await open("Import notes");
    await drop(reimport);
    await expect(dialog).toContainText("Notes found · 4");
  }
  await click(action);
  await expect(dialog).toContainText(reimport ? "Notes created3" : "Saved to Downloads", { timeout: 30000 });
  await click("Done");
  expect(hash(source)).toBe(before);
  const { notes } = await read();
  verifyVolume(library, notes, reimport);
  console.log("Retry succeeded, ZIP SHA256", hash(archive));
  if (!reimport) return;
  await open("Close");
  await page.evaluate(
    (id) => {
      const a = document.createElement("a");
      a.href = "/notes/" + id;
      document.body.append(a);
      a.click();
      a.remove();
    },
    notes.find((n) => n.title === "Gallery").id,
  );
  await expect
    .poll(() =>
      page.locator(".ProseMirror img").evaluateAll((list) => list.filter((img) => img.naturalWidth === 80).length),
    )
    .toBe(5);
  for (const format of ["Markdown", "PDF"]) {
    await button("Note actions").click();
    await page.getByRole("menuitem", { name: "Export", exact: true }).hover();
    await page.getByRole("menuitem", { name: format, exact: true }).click();
    const path = join(downloads, format === "PDF" ? "Gallery.pdf" : "Gallery.md");
    await expect.poll(() => existsSync(path), { timeout: 20000 }).toBe(true);
    if (format === "Markdown")
      expect(readFileSync(path, "utf8")).toBe(notes.find((n) => n.title === "Gallery").markdown);
    console.log("Offline", format, hash(path));
  }
}
