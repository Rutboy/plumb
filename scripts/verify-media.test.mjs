import assert from "node:assert/strict";
import test from "node:test";
import { verifyMacDependencies } from "./verify-media.mjs";

const binary = "/tmp/Plumb builds/Plumb.app/Contents/MacOS/plumb-ffmpeg";
const systemLibrary = "/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)";

function tools(architectures, dependencies) {
  const commands = [];
  function run(command, args) {
    commands.push([command, ...args]);
    if (command === "lipo") {
      assert.deepEqual(args, ["-archs", binary]);
      return architectures.join(" ") + "\n";
    }
    const architecture = args[1];
    assert.equal(command, "otool");
    assert.deepEqual(args, ["-arch", architecture, "-L", binary]);
    const qualifier = architectures.length > 1 ? ` (architecture ${architecture})` : "";
    return `${binary}${qualifier}:\n\t${dependencies[architecture]}\n`;
  }
  return { commands, run };
}

test("checks linked dependencies in each universal helper slice", () => {
  const { commands, run } = tools(["x86_64", "arm64"], { x86_64: systemLibrary, arm64: systemLibrary });
  verifyMacDependencies(binary, run);
  assert.deepEqual(commands, [
    ["lipo", "-archs", binary],
    ["otool", "-arch", "x86_64", "-L", binary],
    ["otool", "-arch", "arm64", "-L", binary],
  ]);
});

test("rejects a forbidden dependency in the second universal slice", () => {
  const forbidden = "/opt/homebrew/lib/libavcodec.dylib";
  const { run } = tools(["x86_64", "arm64"], { x86_64: systemLibrary, arm64: systemLibrary + "\n\t" + forbidden });
  assert.throws(() => verifyMacDependencies(binary, run), /arm64.*\/opt\/homebrew\/lib\/libavcodec\.dylib/);
});

test("checks a native-only helper", () => {
  const { run } = tools(["arm64"], { arm64: systemLibrary });
  verifyMacDependencies(binary, run);
});

test("rejects a dependency list for the wrong Mach-O slice", () => {
  const run = (command) => (command === "lipo" ? "arm64\n" : `${binary} (architecture x86_64):\n\t${systemLibrary}\n`);
  assert.throws(() => verifyMacDependencies(binary, run), /Unexpected otool header for arm64/);
});
