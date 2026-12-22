import { requireWindowsInstall } from "./require-hosted.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { generate, noteId } from "./performance-library.mjs";
import { detachedCycles, checkCycles } from "./performance-retention.mjs";

requireWindowsInstall("installed");
const library = join(process.env.APPDATA, "app.plumb.desktop");
generate(library, 1000);
const endpoint = "http://127.0.0.1:19521";
const child = spawn(process.env.PLUMB_TEST_INSTALL, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-address=127.0.0.1 --remote-debugging-port=19521",
  },
});
const start = Date.now();
function sample(cycle) {
  const tree = JSON.parse(
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-File", "scripts/performance-tree.ps1", String(child.pid)],
      { encoding: "utf8" },
    ),
  );
  assert(tree.some((p) => /webview/i.test(p.Name)));
  const seconds = (Date.now() - start) / 1000;
  const mib = tree.reduce((n, p) => n + Number(p.PrivatePageCount), 0) / 1048576;
  console.log(cycle, seconds, mib.toFixed(2));
  appendFileSync("counters.jsonl", JSON.stringify({ cycle, seconds, mib, tree }) + "\n");
}
try {
  while (!(await fetch(endpoint + "/json/version").catch(() => null))?.ok) {
    assert.equal(child.exitCode, null);
    assert(Date.now() - start < 50000);
    await delay(500);
  }
  const connection = await chromium.connectOverCDP(endpoint);
  const context = connection.contexts()[0];
  const page = context.pages()[0] || (await context.waitForEvent("page"));
  await page.locator(".ProseMirror").first().waitFor({ timeout: 60000 });
  assert.equal(
    normalize(await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("media_root", {}))).toLowerCase(),
    join(library, "media").toLowerCase(),
  );
  sample(0);
  const begin = Date.now();
  process.env.PLUMB_LONG = "1";
  const origin = await detachedCycles(page, endpoint, sample);
  assert(Date.now() - begin >= 7200000);
  for (let i = 1; i <= 5; i++) {
    await delay(60000);
    sample("idle" + i);
  }
  const finish = await chromium.connectOverCDP(endpoint);
  const current = finish.contexts()[0].pages()[0];
  await checkCycles(current, origin);
  const session = await current.context().newCDPSession(current);
  await session.send("HeapProfiler.collectGarbage");
  console.log(
    await session.send("Memory.getDOMCounters"),
    await session.send("Runtime.getHeapUsage"),
    await current.locator(".ProseMirror").count(),
  );
  sample("afterGC");
  await finish.close();
  execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Process -Id " + child.pid + ").CloseMainWindow()"]);
  for (let i = 0; i < 20 && child.exitCode === null; i++) await delay(1000);
  assert.equal(child.exitCode, 0);
  const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: true });
  assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
  const note = db.prepare("SELECT revision,markdown FROM notes WHERE id=?").get(noteId(1));
  assert.equal(note.revision, 252);
  assert.equal(note.markdown.split(" update").length - 1, 250);
  db.close();
  console.log("250 edits verified after exit, revision 252, quick_check ok");
} finally {
  if (child.exitCode === null) child.kill();
}
