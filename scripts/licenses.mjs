import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const output = "public/licenses";
mkdirSync(output, { recursive: true });

function aggregate(packages, name) {
  const notices = new Map();
  const inventory = [];
  for (const { id, license, root } of packages.toSorted((a, b) => a.id.localeCompare(b.id))) {
    const files = readdirSync(root, { withFileTypes: true })
      .filter(file => file.isFile() && /^(?:licen[cs]e|notice|copying)(?:[-_.].*)?$/i.test(file.name)
        && !/\.(?:js|ts|json)$/i.test(file.name));
    inventory.push(`${id} | ${license ?? "see upstream"} | ${files.map(file => file.name).join(", ") || "no top-level notice file"}`);
    for (const file of files) {
      const notice = readFileSync(join(root, file.name), "utf8").replace(/\r\n/g, "\n").trim();
      const users = notices.get(notice) ?? [];
      users.push(`${id} / ${file.name}`);
      notices.set(notice, users);
    }
  }
  const content = [...notices].map(([notice, users]) => `\n${users.join("\n")}\n\n${notice}\n`).join("\n");
  writeFileSync(join(output, name), inventory.join("\n") + "\n\n" + content);
}

const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const packages = [];
for (const [location, entry] of Object.entries(lock.packages)) {
  if (!location || entry.dev) continue;
  const names = location.split("node_modules/");
  // npm may skip an optional package for the current host.
  try {
    const manifest = JSON.parse(readFileSync(join(location, "package.json"), "utf8"));
    packages.push({ id: `${manifest.name ?? names.at(-1)}@${entry.version}`, license: manifest.license, root: location });
  } catch (error) {
    if (!entry.optional || error.code !== "ENOENT") throw error;
  }
}
aggregate(packages, "npm.txt");

const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--locked", "--format-version", "1", "--manifest-path", "src-tauri/Cargo.toml"], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }));
const crates = metadata.packages.filter(item => item.source).map(item => ({
  id: `${item.name}@${item.version}`, license: item.license, root: dirname(item.manifest_path),
}));
aggregate(crates, "rust.txt");

for (const source of [
  "src/lib/editor/kakdela-editor/LICENSE.crepe",
  "src/lib/editor/kakdela-editor/marker/LICENSE.micromark-extension-gfm-strikethrough",
]) copyFileSync(source, join(output, relative(dirname(source), source)));
