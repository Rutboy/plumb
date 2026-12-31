import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

// Check the packaged helpers themselves, even if a full FFmpeg is on PATH.
const directory = process.argv[2];
assert(directory, "Pass the packaged executable directory");
for (const name of ["ffmpeg", "ffprobe"]) {
  const binary = resolve(directory, "plumb-" + name + (process.platform === "win32" ? ".exe" : ""));
  const run = (...args) => execFileSync(binary, args, { encoding: "utf8", timeout: 15000 });
  const version = run("-version");
  assert(version.startsWith(name + " version 8.1.4 "), version);
  for (const flag of ["--disable-network", "--disable-gpl", "--disable-nonfree", "--disable-autodetect"]) {
    assert(version.includes(flag), flag);
  }
  const protocols = run("-hide_banner", "-protocols")
    .split(/\r?\n/)
    .filter((line) => /^\s+\S/.test(line));
  assert.deepEqual([...new Set(protocols.map((line) => line.trim()))].sort(), ["fd", "pipe"]);
  if (process.platform === "darwin") {
    const linked = execFileSync("otool", ["-L", binary], { encoding: "utf8" });
    for (const path of linked.trim().split("\n").slice(1)) {
      assert.match(path.trim(), /^\/(usr\/lib|System\/Library)\//);
    }
  }
  console.log("Verified " + binary);
}
