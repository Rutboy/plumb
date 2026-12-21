import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const bytes = readFileSync(process.argv[2]);
assert(bytes.includes("app.plumb.desktop"), "Unexpected application identifier");
for (const value of ["127.0.0.1:1420", ".plumb-smoke-profile", "PLUMB_TEST_LIBRARY", "--remote-debugging-port="]) {
  for (const encoding of ["utf8", "utf16le"]) {
    assert(!bytes.includes(Buffer.from(value, encoding)), `Development marker in release executable: ${value}`);
  }
}
console.log("Verified Plumb identifier and absence of known development markers");
