import fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lockfileHeader } from "./license-inventory.mjs";

const npmLock = "package-lock.json";
const cargoLock = "src-tauri/Cargo.lock";
const inventory = "docs/dependency-inventory.txt";
const versions = [
  ["package.json", [["version"]]],
  [npmLock, [["version"], ["packages", "", "version"]]],
  ["src-tauri/Cargo.toml", "[package]"],
  [cargoLock, "[[package]]"],
  ["src-tauri/tauri.conf.json", [["version"]]],
];
const levels = ["major", "minor", "patch"];
const semver =
  /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseVersion(value) {
  const parsed = value.match(semver);
  if (parsed?.[4]?.split(".").some((identifier) => /^0[0-9]+$/.test(identifier))) return null;
  return parsed;
}

function readFile(root, file) {
  const path = join(root, file);
  const stat = fs.lstatSync(path);
  if (!stat.isFile()) throw new Error(`${file}: expected a regular file`);
  return { file, path, mode: stat.mode & 0o777, source: fs.readFileSync(path, "utf8") };
}

function jsonVersion(source, path) {
  const label = path.length === 1 ? "version" : 'packages[""].version';
  let start = source.search(/\S/);
  for (const key of path) {
    let depth = 0;
    let found;
    if (source[start] === "{") {
      // JSON validity is checked first. Scan the source for offsets so unrelated bytes stay intact.
      for (const match of source.slice(start).matchAll(/("(?:[^"\\]|\\.)*")(\s*:\s*)?|[{}[\]]/g)) {
        const [token, quoted, separator] = match;
        if (depth === 1 && separator && JSON.parse(quoted) === key) {
          if (found !== undefined) throw new Error(`${label}: duplicate JSON field ${JSON.stringify(key)}`);
          found = start + match.index + token.length;
        } else if (token === "{" || token === "[") {
          depth++;
        } else if (token === "}" || token === "]") {
          if (--depth === 0) break;
        }
      }
    }
    if (found === undefined) throw new Error(`${label}: missing version field`);
    start = found;
  }
  const token = source.slice(start).match(/^"(?:[^"\\]|\\.)*"/)?.[0];
  if (!token) throw new Error(`${label}: version must be a JSON string`);
  return { label, start, end: start + token.length, value: JSON.parse(token) };
}

function cargoVersion(source, header) {
  const assignment = (key) => new RegExp(`^[ \\t]*(?:${key}|"${key}"|'${key}')[ \\t]*=`, "gm");
  const stringValue = /^[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)')[ \t]*(?:#[^\r\n]*)?(?=\r?\n|$)/d;
  // Hide multiline string bodies before matching table headers and assignments by line.
  const tokens = /"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''[\s\S]*?'{3,5}|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*/g;
  const tables = source.replace(tokens, (token) => (token.includes("\n") ? token.replace(/[^\r\n]/g, " ") : token));
  const sections = [...tables.matchAll(/^[ \t]*(\[{1,2}[^\r\n]+?\]{1,2})[ \t]*(?:#[^\r\n]*)?(?=\r?$)/gm)];
  const packages = [];
  for (const [index, section] of sections.entries()) {
    if (section[1] !== header) continue;
    const offset = section.index + section[0].length;
    const body = tables.slice(offset, sections[index + 1]?.index);
    if (header === "[[package]]" && assignment("source").test(body)) continue;
    const names = [...body.matchAll(assignment("name"))];
    if (names.length !== 1) continue;
    const name = body.slice(names[0].index + names[0][0].length).match(stringValue);
    if (name && (name[1] ?? name[2]) === "plumb") packages.push({ offset, body });
  }
  if (packages.length !== 1) throw new Error(`expected exactly one local plumb package in ${header}`);
  const [{ offset, body }] = packages;
  const fields = [...body.matchAll(assignment("version"))];
  if (fields.length !== 1) throw new Error("plumb.version: expected exactly one version field");
  const valueOffset = fields[0].index + fields[0][0].length;
  const field = body.slice(valueOffset).match(stringValue);
  if (!field) throw new Error("plumb.version: version must be a quoted string");
  const [start, end] = field.indices[1] ?? field.indices[2];
  return {
    label: "plumb.version",
    start: offset + valueOffset + start,
    end: offset + valueOffset + end,
    value: field[1] ?? field[2],
  };
}

function readVersions(root) {
  const files = versions.map(([file, keys]) => {
    const entry = readFile(root, file);
    try {
      if (Array.isArray(keys)) {
        JSON.parse(entry.source);
        entry.fields = keys.map((path) => jsonVersion(entry.source, path));
      } else {
        entry.fields = [cargoVersion(entry.source, keys)];
      }
      return entry;
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error });
    }
  });
  const values = files.flatMap(({ file, fields }) => fields.map((field) => ({ file, ...field })));
  for (const { file, label, value } of values) {
    if (!parseVersion(value)) {
      throw new Error(`${file} ${label}: expected a valid SemVer version, found ${JSON.stringify(value)}`);
    }
  }
  const version = values[0].value;
  if (values.some(({ value }) => value !== version)) {
    const details = values.map(({ file, label, value }) => `  ${file} ${label} = ${value}`);
    throw new Error(`Plumb version mismatch:\n${details.join("\n")}`);
  }
  return { version, files };
}

function updateInventory(root, files) {
  const entry = readFile(root, inventory);
  const lines = entry.source.split(/(?<=\n)/);
  for (const file of [npmLock, cargoLock]) {
    const lock = files.find((item) => item.file === file);
    const prefix = `# ${file} SHA-256 `;
    const headers = lines.filter((line) => line.startsWith(prefix));
    const original = lockfileHeader(file, lock.source);
    if (headers.length !== 1 || headers[0].replace(/\r?\n$/, "") !== original) {
      throw new Error(`${inventory}: stale checksum for ${file}. Run npm run licenses:generate first.`);
    }
    const index = lines.indexOf(headers[0]);
    lines[index] = lockfileHeader(file, lock.updated) + headers[0].slice(original.length);
  }
  return { ...entry, updated: lines.join("") };
}

export function checkVersion(root) {
  return readVersions(root).version;
}

export function bumpVersion(root, level) {
  const component = levels.indexOf(level);
  if (component === -1) throw new Error("Choose exactly one version bump level: patch, minor or major.");
  const staging = join(root, ".plumb-version-bump");
  try {
    fs.mkdirSync(staging);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(`${staging} already exists. Check for an active bump or backups from an interrupted update.`);
  }

  const applied = [];
  let keepBackups = false;
  try {
    const { version, files } = readVersions(root);
    const [, major, minor, patch, prerelease] = parseVersion(version);
    const parts = [major, minor, patch].map(BigInt);
    // A prerelease already at the selected boundary advances to its stable version.
    if (!prerelease || parts.slice(component + 1).some((part) => part !== 0n)) parts[component] += 1n;
    parts.fill(0n, component + 1);
    const next = parts.join(".");

    for (const entry of files) {
      const replacement = entry.file.endsWith(".json") ? JSON.stringify(next) : next;
      entry.updated = entry.source;
      for (const { start, end } of entry.fields.toSorted((a, b) => b.start - a.start)) {
        entry.updated = entry.updated.slice(0, start) + replacement + entry.updated.slice(end);
      }
    }
    files.push(updateInventory(root, files));

    for (const entry of files) {
      entry.backup = join(staging, "before", entry.file);
      entry.candidate = join(staging, "after", entry.file);
      for (const [path, content] of [
        [entry.backup, entry.source],
        [entry.candidate, entry.updated],
      ]) {
        fs.mkdirSync(dirname(path), { recursive: true });
        fs.writeFileSync(path, content, { mode: entry.mode, flag: "wx" });
      }
    }

    for (const entry of files) {
      if (readFile(root, entry.file).source !== entry.source) {
        throw new Error(`${entry.file} changed during the bump. Inspect the worktree before retrying.`);
      }
      fs.renameSync(entry.candidate, entry.path);
      applied.push(entry);
    }
    if (checkVersion(root) !== next || files.some(({ path, updated }) => fs.readFileSync(path, "utf8") !== updated)) {
      throw new Error("The files on disk differ from the planned version update.");
    }
    return { previous: version, version: next };
  } catch (error) {
    const failures = [];
    for (const entry of applied.reverse()) {
      try {
        if (readFile(root, entry.file).source !== entry.updated) {
          throw new Error("the file was edited after replacement");
        }
        fs.renameSync(entry.backup, entry.path);
      } catch (rollbackError) {
        failures.push(`${entry.file}: ${rollbackError.message}`);
      }
    }
    if (failures.length) {
      keepBackups = true;
      throw new Error(
        `${error.message}\nCould not restore files. Backups remain in ${staging}:\n${failures.join("\n")}`,
      );
    }
    throw error;
  } finally {
    if (!keepBackups) fs.rmSync(staging, { recursive: true, force: true });
  }
}

// Early Node 24 releases lack import.meta.main. Compare canonical paths there
// because temporary directories can be reached through symlinks on macOS.
if (import.meta.main ?? (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const [command, level, ...extra] = process.argv.slice(2);
  try {
    if (command === "check" && level === undefined) {
      console.log(`Plumb version ${checkVersion(root)} is consistent.`);
    } else if (command === "bump" && levels.includes(level) && extra.length === 0) {
      const { previous, version } = bumpVersion(root, level);
      console.log(`Plumb version ${previous} -> ${version} (${level}).`);
    } else {
      throw new Error("Usage: npm run version:check or npm run version:bump -- <patch|minor|major>");
    }
  } catch (error) {
    console.error(`Version command failed: ${error.message}`);
    process.exitCode = 1;
  }
}
