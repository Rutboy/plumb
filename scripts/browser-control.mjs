import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { generate } from "./performance-library.mjs";

assert.equal(process.env.ACCEPTANCE_HOST, "github-hosted");
assert.equal(process.env.GITHUB_REF, "refs/heads/qa/alpha-0.2.6");
const library = join(process.env.APPDATA, "app.plumb.desktop");
generate(library, 1000);
const endpoint = "http://127.0.0.1:19521/json/list";
async function control(port) {
  const env = { ...process.env };
  if (port)
    env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=19521";
  const child = spawn(process.env.PLUMB_TEST_INSTALL, [], { env });
  let browserPid;
  let count = 0;
  let start = Date.now();
  function sample(label) {
    const tree = JSON.parse(
      execFileSync(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-File", "scripts/performance-tree.ps1", String(child.pid)],
        { encoding: "utf8" },
      ),
    );
    assert.equal(child.exitCode, null);
    const browsers = tree.filter((p) => /webview/i.test(p.Name) && typeof p.Role !== "string");
    assert.equal(browsers.length, 1);
    browserPid ??= browsers[0].ProcessId;
    assert.equal(browsers[0].ProcessId, browserPid);
    const mib = (p) => Number(p.PrivatePageCount) / 1048576;
    console.log(
      "CONTROL",
      label,
      Math.round((Date.now() - start) / 1000),
      count,
      mib(browsers[0]).toFixed(3),
      mib(tree.find((p) => p.Role === "renderer")).toFixed(3),
      mib(tree.find((p) => p.ProcessId === child.pid)).toFixed(3),
    );
  }
  try {
    await delay(24000);
    for (let i = 0; i < 5; i++) {
      sample(port ? "endpoint" : "ordinary");
      await delay(20000);
    }
    if (port) {
      for (let rep = 1; rep <= 10; rep++) {
        for (let i = 0; i < 950; i++) {
          const pages = await (await fetch(endpoint)).json();
          assert(pages.some((p) => p.type === "page" && p.url.includes("tauri.localhost")));
          count++;
          await delay(20);
        }
        sample("poll");
        if (rep === 5 || rep === 10) {
          for (let i = 0; i < 3; i++) {
            await delay(20000);
            sample("pause");
          }
        }
      }
    }
    execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Process -Id " + child.pid + ").CloseMainWindow()"]);
    for (let i = 0; i < 20 && child.exitCode === null; i++) await delay(1000);
    assert.equal(child.exitCode, 0);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}
await control(false);
await delay(6000);
await control(true);
