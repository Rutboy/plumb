import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function verifyMacDependencies(binary, run = execFileSync) {
  const options = { encoding: "utf8", timeout: 15000 };
  const architectures = run("lipo", ["-archs", binary], options).trim().split(/\s+/);
  assert(
    architectures.every((arch) => arch === "x86_64" || arch === "arm64"),
    `Unexpected Mach-O slices for ${binary}`,
  );
  assert.equal(new Set(architectures).size, architectures.length, `Duplicate Mach-O slices for ${binary}`);
  for (const architecture of architectures) {
    const [header, ...dependencies] = run("otool", ["-arch", architecture, "-L", binary], options)
      .trimEnd()
      .split(/\r?\n/);
    assert(
      header === `${binary}:` || header === `${binary} (architecture ${architecture}):`,
      `Unexpected otool header for ${architecture}: ${header}`,
    );
    assert(dependencies.length > 0, `No linked dependencies reported for ${binary} (${architecture})`);
    for (const dependency of dependencies) {
      assert.match(
        dependency.trim(),
        /^\/(usr\/lib|System\/Library)\//,
        `${binary} (${architecture}): ${dependency.trim()}`,
      );
    }
  }
}

if (import.meta.main ?? (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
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
    if (process.platform === "darwin") verifyMacDependencies(binary);
    console.log("Verified " + binary);
  }
}
