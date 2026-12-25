import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { lockfileHeader } from "./license-inventory.mjs";

const check = process.argv[2] === "--check";
const output = "public/licenses";
const cargoManifest = "src-tauri/Cargo.toml";
const targets = {
  "x86_64-pc-windows-msvc": "Windows x64",
  "aarch64-apple-darwin": "macOS arm64",
  "x86_64-apple-darwin": "macOS x64",
};
const readText = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const readJson = (path) => JSON.parse(readText(path));
const digest = (data) => createHash("sha256").update(data).digest("hex");
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const policy = readJson("scripts/license-policy.json");
const issues = [];
const generated = new Map();
const reviewed = new Set();
const approved = new Set(policy.permissive);
const generatedFrontend = new Set(["tailwindcss", "vite", "@vitejs/plugin-react"]);

function run(command, args) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function reviewLicense(item, ecosystem) {
  const key = `${ecosystem}:${item.id}`;
  const review = policy.reviewed[key];
  if (review) {
    reviewed.add(key);
    if (item.license !== review.expression || item.scope !== review.scope || !review.reason) {
      issues.push(`${key}: update the license review for ${item.license} (${item.scope})`);
    }
  } else if (!approved.has(item.license)) {
    issues.push(`${key}: review license ${item.license ?? "(missing)"} (${item.scope})`);
  }
  return review;
}

function noticeFiles(root, declared) {
  const names = new Set(declared ? [declared.replaceAll("\\", "/")] : []);
  function visit(parent) {
    for (const file of readdirSync(join(root, parent), { withFileTypes: true })) {
      const path = [parent, file.name].filter(Boolean).join("/");
      if (file.isDirectory() && file.name !== "node_modules" && !file.name.startsWith(".")) {
        visit(path);
      } else if (
        file.isFile() &&
        /^(?:licen[cs]es?|notice|copying|copyright|authors?|unlicense)(?:[-_.].*)?$/i.test(file.name) &&
        !/\.(?:[cm]?[jt]sx?|rs|py|json|map|html?|test|spec|in)$/i.test(file.name)
      ) {
        names.add(path);
      }
    }
  }
  visit("");
  return [...names].sort(compare);
}

function noticeText(path) {
  const data = readFileSync(path);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    // Some upstream notices are published in Windows-1252.
    text = new TextDecoder("windows-1252").decode(data);
  }
  return text.replace(/\r\n/g, "\n").trim();
}

function collectNotices(item, review, root) {
  const files = noticeFiles(root, item.licenseFile).map((path) => ({
    label: path,
    text: noticeText(join(root, path)),
  }));
  for (const { file, source } of review?.materials ?? []) {
    if (!source?.startsWith("https://") || file !== file.split(/[\\/]/).at(-1)) {
      throw new Error(`${item.id}: invalid upstream material ${file}`);
    }
    files.push({
      label: `upstream ${file} (${source})`,
      text: readText(join("scripts/license-materials", file)).trim(),
    });
  }
  if (!files.some(({ text }) => text.length > 100)) {
    issues.push(`${item.id}: no substantive license or attribution material for ${item.scope}`);
  }
  if (
    /^(?:MIT|ISC|BSD-[23]-Clause)$/.test(review?.use ?? item.license ?? "") &&
    !files.some(({ text }) => /^[ \t]*(?:copyright\b[ \t]*(?:\(c\)|©)?|©)[ \t]+[\p{L}\p{N}\x60\[]/imu.test(text)) &&
    !review?.attribution
  ) {
    issues.push(`${item.id}: verify and preserve upstream copyright or document its absence`);
  }
  return files;
}

function renderNotices(items, ecosystem, withNotices, filename) {
  const notices = new Map();
  const rows = [];
  for (const item of items.sort((a, b) => compare(a.id, b.id) || compare(a.source, b.source))) {
    const review = reviewLicense(item, ecosystem);
    if (!item.shipped) continue;

    const files = withNotices(item, (root) => collectNotices(item, review, root));
    rows.push(
      `${item.id} | ${item.license} | ${item.scope} | ${item.source} | ${files.map(({ label }) => label).join(", ")}`,
    );
    if (review?.use) rows.push(`  Distribution terms used: ${review.use}`);
    if (review?.attribution) rows.push(`  ${review.attribution}`);
    for (const { label, text } of files) {
      const packages = notices.get(text) ?? [];
      packages.push(`${item.id} / ${label}`);
      notices.set(text, packages);
    }
  }
  const text = [...notices].map(([notice, packages]) => `${packages.join("\n")}\n\n${notice}\n`).join("\n");
  generated.set(join(output, filename), `${rows.join("\n")}\n\n${text}`);
}

function withNpmPackage(item, collect) {
  const manifestPath = join(item.location, "package.json");
  const verify = (root) => {
    const manifest = readJson(join(root, "package.json"));
    if (`${manifest.name}@${manifest.version}` !== item.id || manifest.license !== item.license) {
      throw new Error(`${item.location}: package metadata differs from package-lock.json; run npm ci`);
    }
    return collect(root);
  };
  if (existsSync(manifestPath)) return verify(item.location);
  if (!item.optional || !item.integrity || !item.source.startsWith("https://")) {
    throw new Error(`${item.location}: run npm ci before generating notices`);
  }

  // npm can omit optional binaries that do not match the host. Read the
  // exact tarball without installing it or executing package lifecycle scripts.
  const temp = mkdtempSync(join(tmpdir(), "plumb-npm-license-"));
  try {
    const [packed] = JSON.parse(
      run(process.execPath, [
        process.env.npm_execpath,
        "pack",
        item.source,
        "--json",
        "--ignore-scripts",
        "--pack-destination",
        temp,
      ]),
    );
    if (packed.integrity !== item.integrity) throw new Error(`${item.id}: tarball integrity mismatch`);
    run("tar", ["-xf", join(temp, packed.filename), "-C", temp]);
    return verify(join(temp, "package"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const npmLock = "package-lock.json";
const npmPackages = Object.entries(readJson(npmLock).packages)
  .filter(([location]) => location)
  .map(([location, entry]) => {
    const name = entry.name ?? location.split("node_modules/").at(-1);
    const scope = generatedFrontend.has(name)
      ? "Frontend build output"
      : entry.dev || name.startsWith("@types/")
        ? "Development"
        : "Frontend runtime";
    return {
      id: `${name}@${entry.version}`,
      license: entry.license,
      location,
      optional: entry.optional,
      integrity: entry.integrity,
      source: entry.resolved ?? "",
      shipped: scope !== "Development",
      scope,
    };
  });
renderNotices(npmPackages, "npm", withNpmPackage, "npm.txt");

const cargoLock = "src-tauri/Cargo.lock";
const metadata = JSON.parse(
  run("cargo", ["metadata", "--locked", "--format-version", "1", "--manifest-path", cargoManifest]),
);
const runtimeTrees = Object.entries({ ...targets, "wasm32-unknown-unknown": "Embedded document extractor" }).map(
  ([target, name]) => {
    const tree = run("cargo", [
      "tree",
      "--locked",
      "--manifest-path",
      cargoManifest,
      "-p",
      target === "wasm32-unknown-unknown" ? "plumb-extractor" : "plumb",
      "--target",
      target,
      "--edges",
      "normal,no-proc-macro",
      "--prefix",
      "none",
      "--format",
      "{p}",
      "--color",
      "never",
    ]);
    return [name, new Set([...tree.matchAll(/^(\S+) v(\S+)/gm)].map(([, crate, version]) => `${crate}@${version}`))];
  },
);
const crates = metadata.packages
  .filter((item) => item.source)
  .map((item) => {
    const id = `${item.name}@${item.version}`;
    const shipped = runtimeTrees.filter(([, tree]) => tree.has(id)).map(([platform]) => platform);
    const registry = item.source === "registry+https://github.com/rust-lang/crates.io-index";
    return {
      id,
      license: item.license,
      licenseFile: item.license_file,
      root: dirname(item.manifest_path),
      source: registry ? `https://crates.io/api/v1/crates/${item.name}/${item.version}/download` : item.source,
      shipped: shipped.length > 0,
      scope: shipped.join(", ") || "Build, test or other target",
    };
  });
renderNotices(crates, "cargo", (item, collect) => collect(item.root), "rust.txt");

function inventory(items, lockfile) {
  return [
    lockfileHeader(lockfile, readFileSync(lockfile, "utf8")),
    "# Package | Declared license | Scope | Source | npm lockfile location",
    ...items
      .map((item) =>
        [item.id, item.license ?? "MISSING", item.scope, item.source, item.location].filter(Boolean).join(" | "),
      )
      .sort(compare),
    "",
  ].join("\n");
}
generated.set("docs/dependency-inventory.txt", `${inventory(npmPackages, npmLock)}\n${inventory(crates, cargoLock)}`);

for (const source of [
  "src/lib/editor/kakdela-editor/LICENSE.crepe",
  "src/lib/editor/kakdela-editor/marker/LICENSE.micromark-extension-gfm-strikethrough",
])
  generated.set(join(output, relative(dirname(source), source)), readText(source));

// Pin source-derived and embedded notices that are copied directly by Tauri.
for (const [file, hash] of Object.entries(policy.embedded)) {
  if (!existsSync(file) || digest(readText(file)) !== hash) {
    issues.push(`${file}: verify the upstream notice and update its reviewed hash`);
  }
}
for (const key of Object.keys(policy.reviewed)) {
  if (!reviewed.has(key)) issues.push(`${key}: remove the obsolete license review`);
}
if (check) {
  for (const [file, expected] of generated) {
    if (!existsSync(file) || readText(file) !== expected) issues.push(`${file}: run npm run licenses:generate`);
  }
}
if (issues.length) {
  for (const issue of issues) console.error(issue);
  process.exitCode = 1;
} else if (!check) {
  mkdirSync(output, { recursive: true });
  for (const [file, content] of generated) writeFileSync(file, content);
}
