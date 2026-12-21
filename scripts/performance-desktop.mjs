import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { generate, workspace, noteId } from "./performance-library.mjs";

export async function profileDesktop(run, library) {
  const soak = process.argv.includes("--soak");
  const listeners = process.argv.includes("--listeners");
  const ipcMemory = process.argv.includes("--ipc-memory");
  const control = process.argv.includes("--retention-control");
  const actions = process.argv.includes("--actions");
  const output = join(dirname(library), "run-" + Date.now());
  mkdirSync(output);
  console.log(output);
  const rows = [];
  let size = 0;
  function record(metric, ms, details = {}) {
    rows.push({ size, metric, ms, at: Date.now(), ...details });
    writeFileSync(join(output, "results.json"), JSON.stringify(rows));
    console.log(size, metric, Math.round(ms));
  }
  async function ready(page, _pid, _endpoint, started) {
    page.setDefaultTimeout(180000);
    await page.locator(".ProseMirror[contenteditable=true]").first().waitFor();
    await frames(page);
    const readyMs = Date.now() - started;
    const timing = await page.evaluate(() => ({
      origin: performance.timeOrigin,
      fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
      dom: performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd,
      agent: navigator.userAgent,
    }));
    record("ready", readyMs, { ...timing, nativeToNavigation: timing.origin - started });
  }
  const frames = (page) =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await run(ready, join(output, "first"));
  renameSync(library, join(output, "empty"));
  for (size of soak || listeners || ipcMemory || control ? [1000] : actions ? [10000] : [100, 1000, 10000]) {
    generate(library, size);
    const profile = join(output, "web-" + size);
    if (!soak && !actions && !listeners && !ipcMemory && !control)
      for (let i = 0; i < 3; i++) await run(ready, profile, i === 2);
    await run(async (page, pid, endpoint, started) => {
      await ready(page, pid, endpoint, started);
      let cdp = await page.context().newCDPSession(page);
      function processTree() {
        const tree = JSON.parse(
          execFileSync(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-File", "scripts/performance-tree.ps1", String(pid)],
            { windowsHide: true, encoding: "utf8" },
          ),
        );
        assert(tree.some((p) => /webview/i.test(p.Name)));
        return tree;
      }
      async function resources(label) {
        await cdp.send("HeapProfiler.collectGarbage");
        const dom = await cdp.send("Memory.getDOMCounters");
        const heap = await cdp.send("Runtime.getHeapUsage");
        const tree = processTree();
        const bytes = (suffix) =>
          statSync(join(library, "plumb.sqlite3" + suffix), { throwIfNoEntry: false })?.size ?? 0;
        record(label, Date.now() - started, {
          tree,
          dom,
          heap,
          db: bytes(""),
          wal: bytes("-wal"),
          editors: await page.locator(".ProseMirror").count(),
        });
      }
      await delay(2000);
      await resources("loaded");
      if (ipcMemory) {
        // Compare equal full IPC loads in one process, first with request
        // interception attached and then without a debugging session.
        const origin = await page.evaluate(() => performance.timeOrigin);
        const batch = async ({ workspace, detached }) => {
          const read = async () => {
            for (let i = 0; i < 20; i++) {
              const { notes } = await window.__TAURI_INTERNALS__.invoke("snapshot", { workspace });
              if (notes.length !== 1000) throw Error("Wrong fixture");
            }
          };
          if (!detached) return read();
          setTimeout(async () => {
            for (let i = 0; i < 8; i++) await read();
            document.title = "Finished 160 snapshots";
          }, 1500);
        };
        for (let i = 0; i < 8; i++) {
          await page.evaluate(batch, { workspace, detached: false });
          await resources("attached");
        }
        await page.evaluate(batch, { workspace, detached: true });
        await page.context().browser().close();
        await delay(15000);
        const connection = await chromium.connectOverCDP(endpoint);
        try {
          page = connection.contexts()[0].pages()[0];
          assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
          assert.equal(await page.title(), "Finished 160 snapshots");
          cdp = await page.context().newCDPSession(page);
          await resources("reattached");
        } finally {
          await connection.close();
        }
        return;
      }
      if (control) {
        const { detachedCycles, checkCycles } = await import("./performance-retention.mjs");
        const origin = await detachedCycles(page, endpoint, (cycle) =>
          record("control", Date.now() - started, { tree: processTree(), cycle }),
        );
        const connection = await chromium.connectOverCDP(endpoint);
        try {
          page = connection.contexts()[0].pages()[0];
          await checkCycles(page, origin);
          cdp = await page.context().newCDPSession(page);
          await resources("reattached");
        } finally {
          await connection.close();
        }
        return;
      }
      const sidebar = page.locator("aside.sidebar");
      const editor = page.locator(".ProseMirror").first();
      const section = (name) =>
        page
          .locator(".journal-navigation-desktop > nav")
          .getByRole("button", { name, exact: true })
          .evaluate((el) => el.click());
      async function measure(name, operation) {
        const start = performance.now();
        await operation();
        await frames(page);
        record(name, performance.now() - start);
      }
      const open = (n) =>
        measure(n < 4 ? "note" : "heavy" + n, async () => {
          await sidebar
            .locator('a[href*="/notes/' + noteId(n) + '"]')
            .first()
            .evaluate((el) => el.click());
          await page.waitForFunction(
            (marker) => document.querySelector(".ProseMirror")?.textContent.includes(marker),
            "Marker" + n + "Z",
          );
        });
      const tasks = () =>
        measure("tasks", async () => {
          await section("Задачи");
          await page.locator("[data-task-id]").first().waitFor();
        });
      const calendar = () =>
        measure("calendar", async () => {
          await section("Встречи");
          await page.getByRole("combobox", { name: "Вид календаря" }).waitFor();
        });
      const back = async () => {
        await section("Заметки");
        await editor.waitFor();
      };
      const switchSpace = (name) =>
        measure(name, async () => {
          await sidebar.getByRole("button", { name: /^Пространство:/ }).click();
          await page.getByRole("menuitem", { name, exact: true }).click();
          await sidebar.getByRole("button", { name: "Пространство: " + name, exact: true }).waitFor();
          await (name === "Home" ? page.locator(".regular-notes-page") : editor).waitFor();
        });
      const edit = async () => {
        await editor.click();
        await page.keyboard.press("Control+End");
        await page.keyboard.insertText(" update");
      };
      if (listeners) {
        // Keep the system theme and return to the same mounted note after
        // each batch. Wait out editor initialization timers before GC.
        let warm;
        await open(2);
        for (let batch = 0; batch < 4; batch++) {
          for (let index = 0; index < 8; index++) {
            await switchSpace("Home");
            await switchSpace("Research");
            await open(2);
          }
          await delay(6000);
          await resources("switches");
          const current = rows.at(-1);
          assert.equal(current.editors, 1);
          warm ??= current.dom.jsEventListeners;
          assert(current.dom.jsEventListeners <= warm, "Retained listeners after workspace switches");
        }
        return;
      }
      if (actions) {
        const { profileInteractions } = await import("./performance-interactions.mjs");
        return profileInteractions({
          page,
          cdp,
          output,
          measure,
          record,
          resources,
          open,
          section,
          editor,
          sidebar,
          tasks,
          calendar,
        });
      }
      if (soak) {
        const origin = await page.evaluate(() => performance.timeOrigin);
        const begin = performance.now();
        for (let i = 0; performance.now() - begin < 7200000; i++) {
          await open(4 + (i % 4));
          await delay(2500);
          await open(1);
          await edit();
          await delay(2000);
          await page.locator(".save-saved").waitFor({ state: "attached" });
          await tasks();
          await delay(2500);
          await calendar();
          await delay(3000);
          await back();
          if (i % 5 === 0) {
            await switchSpace("Home");
            await switchSpace("Research");
          }
          await open(2);
          await delay(8000);
          assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
          await resources("settled");
          await delay(10000);
        }
        record("duration", performance.now() - begin);
        await resources("end");
        return;
      }
      for (let i = 0; i < 5; i++) {
        const timings = await page.evaluate(async (workspace) => {
          const invoke = window.__TAURI_INTERNALS__.invoke;
          const start = performance.now();
          const data = await invoke("snapshot", { workspace });
          const elapsed = performance.now() - start;
          const encoded = JSON.stringify(data);
          const stringify = performance.now() - start - elapsed;
          const bytes = new TextEncoder().encode(encoded).length;
          const parseStart = performance.now();
          JSON.parse(encoded);
          const parse = performance.now() - parseStart;
          const searchStart = performance.now();
          const found = await invoke("search", { workspace, query: "Marker2Z" });
          return {
            elapsed,
            stringify,
            parse,
            bytes,
            notes: data.notes.length,
            search: performance.now() - searchStart,
            found: found.length,
          };
        }, workspace);
        assert.equal(timings.notes, size);
        assert.equal(timings.found, 1);
        record("snapshot", timings.elapsed, timings);
      }
      for (let i = 0; i < 20; i++) await open(i % 4);
      for (let i = 0; i < 3; i++) for (let n = 4; n <= 7; n++) await open(n);
      await resources("media");
      await open(1);
      await edit();
      await delay(1200);
      await resources("edited");
      for (let i = 0; i < 3; i++) {
        await measure("expand", async () => {
          await sidebar.getByRole("button", { name: "Раскрыть папку «Folder 1»" }).evaluate((el) => el.click());
          await sidebar.getByRole("button", { name: "Свернуть папку «Folder 1»" }).waitFor();
        });
        await sidebar.getByRole("button", { name: "Свернуть папку «Folder 1»" }).evaluate((el) => el.click());
        for (const [index, selector] of [
          [2, ".folder-list-row"],
          [1, ".kanban-card-note-open"],
        ]) {
          await measure(index === 1 ? "board" : "list", async () => {
            await sidebar.getByRole("link", { name: "Folder " + index, exact: true }).evaluate((el) => el.click());
            await page.locator(selector).first().waitFor();
          });
        }
        await open(3);
        await tasks();
        if (!i) await resources("taskList");
        await calendar();
        if (!i) await resources("meetings");
        await back();
        await switchSpace("Home");
        await switchSpace("Research");
        await measure("search", async () => {
          await page.keyboard.press("Control+f");
          await sidebar.locator('input[type="search"]').fill("Marker" + i + "Z");
          await page.waitForFunction(
            (title) =>
              Array.from(document.querySelectorAll(".note-search-result")).some((el) => el.textContent.includes(title)),
            "Entry " + i,
          );
        });
        await page.keyboard.press("Escape");
      }
      await open(2);
      await delay(6000);
      await resources("idleStart");
      await delay(10000);
      await resources("idleEnd");
    }, profile);
    renameSync(library, join(output, "data-" + size));
  }
}
