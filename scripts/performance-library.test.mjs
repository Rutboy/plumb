import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { currentSchema, fixtureSchema, generate } from "./performance-library.mjs";

test("fixture versions follow the native migration list and reject unknown releases", () => {
  const native = readFileSync("src-tauri/src/store.rs", "utf8");
  assert.equal(currentSchema, native.match(/include_str!\("\.\.\/migrations\/\d+_/g).length);
  assert.equal(fixtureSchema("clean"), currentSchema);
  for (const source of ["0.2.5", "0.2.7", "0.2.8", "0.2.9"]) assert.equal(fixtureSchema(source), 11);
  assert.throws(() => fixtureSchema("unknown"));
});

for (const [source, version] of [
  ["0.2.3", 10],
  ["0.2.9", 11],
  ["0.9.0", 18],
  ["current", currentSchema],
]) {
  test(`generate a real ${source} library without later columns or tables`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "plumb-fixture-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const library = join(root, "library");
    generate(library, 100, source);
    const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: true });
    try {
      assert.equal(db.prepare("PRAGMA user_version").get().user_version, version);
      assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
      for (const table of ["audio_jobs", "chat_runs", "memory_state"]) {
        assert.equal(!!db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table), version >= 18);
      }
      assert.equal(db.prepare("SELECT count(*) n FROM notes").get().n, 100);
      const files = db.prepare("SELECT * FROM attachments").all();
      assert.equal(files.length, source === "0.9.0" ? 25 : 24);
      if (source === "0.9.0") {
        assert.equal(db.prepare("SELECT answer FROM chat_runs").get().answer, "Answer");
        assert.equal(db.prepare("SELECT body FROM memory_facts").get().body, "SHORT");
        assert.equal(db.prepare("SELECT title FROM tasks").get().title, "Review");
        const audio = files.find((item) => item.kind === "audio");
        const note = db.prepare("SELECT markdown FROM notes JOIN meeting_notes ON notes.id=note_id").get();
        assert(note.markdown.includes("/api/audio/" + audio.id));
        assert(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='workspace_preferences'").get());
      }
      for (const file of files) {
        const bytes = readFileSync(join(library, "media", file.filename));
        assert.equal(file.size, bytes.length);
        assert.equal("sha256" in file, version >= 11);
        if (version >= 11) assert.equal(file.sha256, createHash("sha256").update(bytes).digest("hex"));
      }
    } finally {
      db.close();
    }
  });
}
