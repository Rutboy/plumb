import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
if (!directory) throw new Error("Pass the licenses directory extracted from the installer.");

const expected = new Map([
  ["AGPL-3.0-only.txt", "LICENSE"],
  ["THIRD_PARTY_NOTICES.md", "THIRD_PARTY_NOTICES.md"],
  ["OFL.inter.txt", "public/fonts/OFL.inter.txt"],
]);
for (const name of readdirSync("public/licenses")) {
  expected.set(name, join("public/licenses", name));
}

// Installed application checks also run on hosts without the build directory.
const media = join(directory, "ffmpeg");
assert.equal(
  createHash("sha256")
    .update(readFileSync(join(media, "FFmpeg-LGPL-2.1.txt")))
    .digest("hex"),
  "246041b6ecf9bc32d718a62c57877c78b5eb397b6467e74ed7ae2626ab189c30",
);
assert.equal(
  readFileSync(join(media, "FFmpeg-source.txt"), "utf8").trim(),
  "FFmpeg 8.1.4 corresponding source: https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz",
);

for (const [name, source] of expected) {
  const packaged = join(directory, name);
  if (!readFileSync(packaged).equals(readFileSync(source))) {
    throw new Error(`${packaged} differs from ${source}`);
  }
}
console.log(`Verified ${expected.size + 2} license and attribution files in ${directory}`);
