import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { generate, noteId } from "./performance-library.mjs";

assert.equal(process.env.ACCEPTANCE_HOST, "github-hosted");
const library = join(process.env.APPDATA, "app.plumb.desktop");
const [action, source] = process.argv.slice(2);
const schema = source === "0.2.3" ? 10 : 11;
if (action === "generate") generate(library, 100);
const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: action !== "generate" });
if (action === "generate") {
  db.prepare("UPDATE notes SET deleted_at=updated_at WHERE id=?").run(noteId(9));
  db.exec("UPDATE settings SET theme='dark'");
  if (schema === 10) db.exec("ALTER TABLE attachments DROP COLUMN sha256; PRAGMA user_version=10");
}
const rows = (sql) => db.prepare(sql).all();
assert.equal(rows("PRAGMA user_version")[0].user_version, action === "generate" || action === "before" ? schema : 11);
assert.equal(rows("PRAGMA integrity_check")[0].integrity_check, "ok");
assert.equal(rows("PRAGMA foreign_key_check").length, 0);
const snapshot = {};
for (const table of [
  "settings",
  "workspaces",
  "notes",
  "folders",
  "note_versions",
  "events",
  "calendars",
  "meeting_series",
  "meeting_notes",
  "card_positions",
  "folder_preferences",
  "kanban_columns",
]) {
  snapshot[table] = rows("SELECT * FROM " + table + " ORDER BY rowid");
}
snapshot.media = rows("SELECT * FROM attachments ORDER BY id").map((item) => {
  const digest = createHash("sha256")
    .update(readFileSync(join(library, "media", item.filename)))
    .digest("hex");
  if (schema === 10) assert.equal(item.sha256 ?? null, null);
  else assert.equal(item.sha256, digest);
  return { ...item, sha256: digest };
});
console.log(
  action,
  snapshot.settings,
  Object.entries(snapshot).map(([k, v]) => [k, v.length]),
);
if (source === "clean") {
  assert.equal(snapshot.workspaces.length, 1);
  assert.match(snapshot.workspaces[0].name, /^(Personal|Личное)$/);
  assert.equal(snapshot.settings[0].theme, "system");
  assert.equal(snapshot.notes.length, 0);
} else {
  assert.equal(snapshot.notes.length, 100);
  assert(snapshot.notes.some((n) => n.deleted_at));
  assert(snapshot.notes.some((n) => n.day));
  assert(snapshot.notes.some((n) => n.checklist.includes("plannedDate")));
  assert.equal(snapshot.media.length, 24);
}
const result = JSON.stringify(snapshot);
const path = join(process.env.RUNNER_TEMP, "fixture.json");
if (action === "compare" || action === "before") assert(result === readFileSync(path, "utf8"), "Changed records");
else writeFileSync(path, result);
db.close();
