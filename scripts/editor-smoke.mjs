import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { createInterface } from "node:readline";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect } from "@playwright/test";

export async function desktopPointer(page, pid) {
  const scale = await page.evaluate(() => devicePixelRatio);
  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      resolve("scripts/desktop-pointer.ps1"),
      String(pid),
    ],
    { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async send(action, ...points) {
      child.stdin.write(
        JSON.stringify({
          action,
          points: points.map(([x, y]) => ({ x: Math.round(x * scale), y: Math.round(y * scale) })),
        }) + "\n",
      );
      expect((await lines.next()).value, "Windows pointer driver stopped").toBe("ok");
    },
    close() {
      child.stdin.end();
    },
  };
}

// KakDela e2e/editor-block-move.spec.ts. The real OS mouse is essential here:
// Playwright's Chromium drag interception can pass with a broken OLE target.
export async function editorSmoke(page, pid, title, read, scratch) {
  await page.keyboard.press("Control+n");
  const field = page.getByRole("textbox", { name: /^(Title|Заголовок)$/ });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await field.fill(title);
  const editor = page.locator(".ProseMirror");
  await editor.click();
  const original = ["First", "Second", "Third", "Fourth"];
  for (const text of original) {
    if (text !== original[0]) await page.keyboard.press("Enter");
    await page.keyboard.type(text);
  }
  const paragraphs = editor.locator(":scope > p");
  await expect(paragraphs).toHaveText(original);
  await expect.poll(async () => (await read())?.markdown.trim().split(/\s+/)).toEqual(original);
  const before = await read();
  const line = page.locator(".kakdela-block-drag-line");
  const preview = page.locator(".kakdela-block-drag-preview");
  const fallback = page.locator(".milkdown-drop-indicator");
  const mouse = await desktopPointer(page, pid);
  await page.evaluate(() => {
    window.dragTrace = [];
    for (const name of ["dragstart", "dragover", "drop", "dragend"]) {
      document.addEventListener(
        name,
        (event) => {
          if (event.isTrusted && window.dragTrace.at(-1) !== name) window.dragTrace.push(name);
        },
        true,
      );
    }
  });
  const start = async (source, destination, above = false) => {
    await page.evaluate(() => {
      window.dragTrace = [];
      document.querySelector("[data-editor-scroll-container]").scrollTop = 0;
    });
    const block = (text) => paragraphs.filter({ hasText: new RegExp("^" + text + "$") });
    const from = await block(source).boundingBox();
    await mouse.send("move", [from.x + 40, from.y + from.height / 2]);
    const grip = page.locator('.editor-block-handle [draggable="true"]');
    await expect(grip).toBeVisible();
    await expect
      .poll(async () => {
        const rect = await page.locator(".editor-block-handle").boundingBox();
        return rect ? Math.abs(rect.y + rect.height / 2 - from.y - from.height / 2) : Infinity;
      })
      .toBeLessThan(3);
    const f = await grip.boundingBox();
    const t = await block(destination).boundingBox();
    const y = t.y + t.height * (above ? 0.25 : 0.75);
    const cy = f.y + f.height / 2;
    await mouse.send("down", [f.x + f.width / 2, cy]);
    await mouse.send(
      "move",
      [f.x + f.width + 12, cy],
      ...Array.from({ length: 12 }, (_, i) => [t.x + 18 + i, cy + ((y - cy) * (i + 1)) / 12]),
      [t.x + 32, y],
    );
    await expect(line).toBeVisible();
    await expect(preview).toContainText(source);
    await expect(fallback).toBeHidden();
    expect((await block(destination).boundingBox()).y).toBeCloseTo(t.y, 1);
  };
  const finish = async (cancel = false) => {
    try {
      if (cancel) {
        await mouse.send("cancel");
        await expect.poll(() => page.evaluate(() => window.dragTrace.at(-1))).toBe("dragend");
      }
    } finally {
      await mouse.send("up");
    }
    await expect(line).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    await expect(fallback).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => window.dragTrace))
      .toEqual(cancel ? ["dragstart", "dragover", "dragend"] : ["dragstart", "dragover", "drop", "dragend"]);
  };
  const saved = async (order, count) => {
    await expect(paragraphs).toHaveText(order);
    await expect.poll(async () => (await read()).markdown.trim().split(/\s+/)).toEqual(order);
    expect((await read()).revision).toBe(before.revision + count);
  };
  try {
    await start("First", "Third");
    await expect(paragraphs).toHaveText(original);
    await delay(850);
    expect(await read()).toEqual(before);
    await page.screenshot({ path: join(scratch, "grip-preview.png") });
    await finish(true);
    await delay(850);
    await saved(original, 0);
    expect(await read()).toEqual(before);
    await start("First", "Third");
    await finish();
    const first = ["Second", "Third", "First", "Fourth"];
    const second = ["Second", "Third", "Fourth", "First"];
    await saved(first, 1);
    await start("Fourth", "First", true);
    expect((await read()).revision).toBe(before.revision + 1);
    await finish();
    await saved(second, 2);
    await page.keyboard.press("Control+z");
    await saved(first, 3);
    await page.keyboard.press("Control+Shift+z");
    await saved(second, 4);
    const target = await paragraphs.first().boundingBox();
    const y = target.y + target.height / 2;
    await mouse.send("down", [target.x + 1, y]);
    await mouse.send("move", [target.x + 20, y], [target.x + 90, y]);
    await mouse.send("up");
    await expect.poll(() => page.evaluate(() => getSelection()?.toString())).toBe("Second");
    await mouse.send("link");
    await expect(page.getByPlaceholder(/^(Вставьте ссылку|Paste a link)$/)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(editor).toBeFocused();
    await saved(second, 4);
    console.log("Windows grip, preview, Escape, two drops, Undo/Redo and stored revisions passed.");
  } catch (error) {
    console.error("Trusted drag events", await page.evaluate(() => window.dragTrace));
    throw error;
  } finally {
    mouse.close();
  }
}

export async function reopenMoved(page, title, fixture) {
  await page
    .locator("aside")
    .getByRole("link", { name: "Attachment " + fixture, exact: true })
    .click();
  await expect(page.locator(".ProseMirror")).toContainText("Drop here before close");
  await expect(page.locator(".editor-note-file-name")).toHaveAttribute("title", "Explorer-" + fixture + ".txt");
  await page.locator("aside").getByRole("link", { name: title, exact: true }).click();
  const blocks = page.locator(".ProseMirror > p");
  await expect(blocks).toHaveText(["Second", "Third", "Fourth", "First"]);
  await blocks.last().click();
  await page.keyboard.press("End");
  await blocks.last().evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "—pasted");
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(blocks.last()).toHaveText("First—pasted");
  await expect(page.locator(".kakdela-block-drag-preview,.kakdela-block-drag-line")).toHaveCount(0);
  await expect(page.locator(".milkdown-drop-indicator")).toBeHidden();
}

// Separate from the OS grip test. CDP supplies a real disk-backed File to
// WebView2 so a broken host handoff cannot pass via a synthetic DOM drop.
export async function checkFileDrop(page, ipc, scratch, workspace, fixture) {
  const name = "Explorer-" + fixture + ".txt";
  const source = join(scratch, name);
  const bytes = Buffer.from("Plumb file drop " + fixture);
  const media = await ipc(page, "media_root", {});
  const title = "Attachment " + fixture;
  await page.keyboard.press("Control+n");
  const field = page.getByRole("textbox", { name: /^(Title|Заголовок)$/ });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await field.fill(title);
  const editor = page.locator(".ProseMirror");
  await editor.click();
  await page.keyboard.insertText("Drop here");
  const box = await editor.locator("p").first().boundingBox();
  const session = await page.context().newCDPSession(page);
  writeFileSync(source, bytes, { flag: "wx" });
  try {
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await session.send("Input.dispatchDragEvent", {
        type,
        x: box.x + 20,
        y: box.y + 10,
        data: { items: [], files: [source], dragOperationsMask: 1 },
      });
    }
    const read = async () =>
      (await ipc(page, "snapshot", { workspace })).notes.find((n) => n.title === title)?.markdown;
    await expect.poll(read).toContain(name);
    const matches = [...(await read()).matchAll(/\/api\/note-files\/([\da-f-]{36})/g)];
    expect(matches).toHaveLength(1);
    const item = await ipc(page, "attachment_src", { id: matches[0][1] });
    expect(item.name).toBe(name);
    expect(readFileSync(join(media, item.filename))).toEqual(bytes);
    await expect(editor.locator(".image-upload-placeholder")).toHaveCount(0);
    console.log("WebView2 file drop saved a single attachment with identical bytes.");
  } finally {
    await session.detach();
    unlinkSync(source);
  }
  // Return directly to CloseMainWindow without waiting for autosave.
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" before close");
}
