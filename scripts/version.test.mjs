import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { bumpVersion, checkVersion } from "./version.mjs";

const start = "1.2.3";
const npmLock = "package-lock.json";
const cargoLock = "src-tauri/Cargo.lock";
const cargoManifest = "src-tauri/Cargo.toml";
const tauri = "src-tauri/tauri.conf.json";
const inventory = "docs/dependency-inventory.txt";
const notices = "public/licenses/rust.txt";
const staging = ".plumb-version-bump";

function fixtureFiles(version) {
  const files = {
    "package.json": '{ "name": "plumb", "version": "' + version + '", "dependencies": {"example":"1.2.3"} }\n',
    [npmLock]:
      '{\n  "packages": { "node_modules/example": {"version":"1.2.3"}, "": { "version" : "' +
      version +
      '" } },\n  "version": "' +
      version +
      '"\n}\n',
    [cargoManifest]:
      "[package]\r\nversion = '" +
      version +
      '\' # keep comment\r\nname = "plumb"\r\ndescription = """\r\nversion = "1.2.3"\r\n' +
      '[package]\r\nname = "example"\r\n"""\r\n[dependencies]\r\nexample = "1.2.3"\r\n',
    [cargoLock]:
      'version = 4\n\n[[package]]\nname = "example"\nversion = "1.2.3"\n\n[[package]]\nname = "plumb"\nversion = "' +
      version +
      '"\ndependencies = ["example"]\n',
    [tauri]:
      '{ "app": { "windows": [{ "version": "1.2.3", "title": "Keep local edit" }] }, "version": "' + version + '" }\n',
    [notices]: "Existing third-party notice.\n",
  };
  const header = (file) =>
    "# " + file + " SHA-256 " + createHash("sha256").update(files[file].replace(/\r\n/g, "\n")).digest("hex");
  files[inventory] = [header(npmLock), "example@1.2.3 | MIT", "", header(cargoLock), "example@1.2.3 | MIT", ""].join(
    "\r\n",
  );
  return files;
}

function fixture(t, version = start) {
  const root = fs.mkdtempSync(join(tmpdir(), "plumb-version-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = fixtureFiles(version);
  for (const [file, contents] of Object.entries(original)) {
    const path = join(root, file);
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, contents);
  }
  const snapshot = () =>
    Object.fromEntries(Object.keys(original).map((file) => [file, fs.readFileSync(join(root, file), "utf8")]));
  return { root, original, snapshot };
}

for (const [level, next] of [
  ["patch", "1.2.4"],
  ["minor", "1.3.0"],
  ["major", "2.0.0"],
]) {
  test(level + " updates only the version fields and inventory checksums", (t) => {
    const { root, snapshot } = fixture(t);
    assert.deepEqual(bumpVersion(root, level), { previous: start, version: next });
    assert.equal(checkVersion(root), next);
    assert.deepEqual(snapshot(), fixtureFiles(next));
    assert.equal(fs.existsSync(join(root, staging)), false);
  });
}

test("bumps from a prerelease or a version with build metadata yield a stable version", (t) => {
  for (const [previous, level, next] of [
    ["1.2.3-rc.1+build.007", "patch", "1.2.3"],
    ["1.2.3-rc.1", "minor", "1.3.0"],
    ["1.2.0-rc.1", "minor", "1.2.0"],
    ["2.0.0-rc.1", "major", "2.0.0"],
    ["1.2.3+build.007", "patch", "1.2.4"],
  ]) {
    const { root, snapshot } = fixture(t, previous);
    assert.equal(checkVersion(root), previous);
    assert.deepEqual(bumpVersion(root, level), { previous, version: next });
    assert.deepEqual(snapshot(), fixtureFiles(next));
  }
});

function installCLI(root) {
  fs.mkdirSync(join(root, "scripts"));
  for (const name of ["version.mjs", "license-inventory.mjs"]) {
    fs.copyFileSync(new URL(name, import.meta.url), join(root, "scripts", name));
  }
}

test("the CLI runs through a linked temporary directory without writing on check", (t) => {
  const { root, original, snapshot } = fixture(t);
  installCLI(root);
  const link = join(root, "linked-scripts");
  fs.symlinkSync(join(root, "scripts"), link, process.platform === "win32" ? "junction" : "dir");
  const script = join(link, "version.mjs");
  assert.notEqual(fs.realpathSync(script), script);
  const result = spawnSync(process.execPath, [script, "check"], { encoding: "utf8" });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "Plumb version 1.2.3 is consistent.");
  assert.deepEqual(snapshot(), original);
});

test("the CLI checks without writing, rejects invalid arguments and applies a valid bump", (t) => {
  const { root, original, snapshot } = fixture(t);
  installCLI(root);
  const command = (...args) =>
    spawnSync(process.execPath, [join(root, "scripts/version.mjs"), ...args], { encoding: "utf8" });
  const checked = command("check");
  assert.ifError(checked.error);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /Plumb version 1\.2\.3 is consistent/);
  for (const args of [[], ["bump"], ["bump", "foo"], ["bump", "patch", "minor"], ["check", "patch"]]) {
    const invalid = command(...args);
    assert.ifError(invalid.error);
    assert.equal(invalid.status, 1, invalid.stdout);
    assert.match(invalid.stderr, /Usage: npm run version:check/);
  }
  assert.deepEqual(snapshot(), original);
  assert.equal(fs.existsSync(join(root, staging)), false);
  const bumped = command("bump", "patch");
  assert.ifError(bumped.error);
  assert.equal(bumped.status, 0, bumped.stderr);
  assert.match(bumped.stdout, /Plumb version 1\.2\.3 -> 1\.2\.4 \(patch\)/);
  assert.deepEqual(snapshot(), fixtureFiles("1.2.4"));
});

test("a disagreement in the npm root package is reported before any update", (t) => {
  const { root, original, snapshot } = fixture(t);
  original[npmLock] = original[npmLock].replace('"version" : "1.2.3"', '"version" : "1.2.4"');
  fs.writeFileSync(join(root, npmLock), original[npmLock]);
  const mismatch = /version mismatch[\s\S]+package-lock\.json packages\[""\]\.version = 1\.2\.4/;
  assert.throws(() => checkVersion(root), mismatch);
  assert.throws(() => bumpVersion(root, "patch"), mismatch);
  assert.deepEqual(snapshot(), original);
});

test("missing files, missing fields and invalid release versions are diagnosed", (t) => {
  const { root, original, snapshot } = fixture(t);
  fs.unlinkSync(join(root, tauri));
  assert.throws(() => checkVersion(root), /ENOENT.+tauri\.conf\.json/);
  fs.writeFileSync(join(root, tauri), original[tauri].replace(', "version": "1.2.3" }', " }"));
  assert.throws(() => checkVersion(root), /tauri\.conf\.json: version: missing version field/);
  for (const invalid of ["01.2.3", "1.2", "1.2.3-rc.01", "1.2.3+build..7", "1.2.3\n"]) {
    fs.writeFileSync(join(root, tauri), JSON.stringify({ version: invalid }));
    assert.throws(() => checkVersion(root), /tauri\.conf\.json version: expected a valid SemVer version/);
  }
  fs.writeFileSync(join(root, tauri), original[tauri]);
  fs.writeFileSync(join(root, cargoManifest), original[cargoManifest].replace(/^version.+\r\n/m, ""));
  assert.throws(() => checkVersion(root), /Cargo\.toml: plumb\.version: expected exactly one version field/);
  fs.writeFileSync(join(root, cargoManifest), original[cargoManifest]);
  assert.deepEqual(snapshot(), original);
});

test("a stale inventory cannot be refreshed by a version bump", (t) => {
  const { root, original, snapshot } = fixture(t);
  original[cargoLock] = original[cargoLock].replace('version = "1.2.3"', 'version = "1.2.4"');
  fs.writeFileSync(join(root, cargoLock), original[cargoLock]);
  assert.equal(checkVersion(root), start);
  assert.throws(() => bumpVersion(root, "patch"), /stale checksum for src-tauri\/Cargo\.lock/);
  assert.deepEqual(snapshot(), original);
  assert.equal(fs.existsSync(join(root, staging)), false);
});

test("an inventory replacement failure rolls back every version file", (t) => {
  const { root, original, snapshot } = fixture(t);
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === join(root, inventory)) {
      assert.equal(checkVersion(root), "1.2.4");
      throw new Error("injected replacement failure");
    }
    return rename(from, to);
  });
  assert.throws(() => bumpVersion(root, "patch"), /injected replacement failure/);
  assert.deepEqual(snapshot(), original);
  assert.equal(fs.existsSync(join(root, staging)), false);
});

test("an edit made before replacement is preserved and earlier writes are rolled back", (t) => {
  const { root, original, snapshot } = fixture(t);
  const rename = fs.renameSync;
  const edit = original[tauri].replace("Keep local edit", "Keep newer local edit");
  t.mock.method(fs, "renameSync", (from, to) => {
    if (from === join(root, staging, "after", cargoLock)) fs.writeFileSync(join(root, tauri), edit);
    return rename(from, to);
  });
  assert.throws(() => bumpVersion(root, "patch"), /tauri\.conf\.json changed during the bump/);
  assert.deepEqual(snapshot(), { ...original, [tauri]: edit });
  assert.equal(fs.existsSync(join(root, staging)), false);
});
