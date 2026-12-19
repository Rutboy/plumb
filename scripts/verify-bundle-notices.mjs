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

for (const [name, source] of expected) {
  const packaged = join(directory, name);
  if (!readFileSync(packaged).equals(readFileSync(source))) {
    throw new Error(`${packaged} differs from ${source}`);
  }
}
console.log(`Verified ${expected.size} license and attribution files in ${directory}`);
