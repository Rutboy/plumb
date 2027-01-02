import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { currentSchema, fixtureSchema, generate, hasChatFixture, noteId } from "./performance-library.mjs";
import { requireHosted } from "./require-hosted.mjs";

requireHosted("installed");
const library = join(
  process.platform === "darwin" ? join(process.env.HOME, "Library", "Application Support") : process.env.APPDATA,
  "app.plumb.desktop",
);
const [action, source] = process.argv.slice(2);
assert(["generate", "ready", "before", "fresh", "compare", "restored"].includes(action));
const schema = fixtureSchema(source);
if (action === "generate") generate(library, 100, source);
// A read-only readiness probe can overlap the old application's first WAL write.
// Bound lock waits separately from the 90-second materialization deadline.
const db = new DatabaseSync(join(library, "plumb.sqlite3"), { readOnly: action !== "generate", timeout: 5000 });
if (action === "ready") {
  const start = Date.now();
  const count = db.prepare("SELECT count(*) AS n FROM meeting_slots");
  while (count.get().n === 0 && Date.now() - start < 90000) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(count.get().n, 1);
  console.log("Old version finished first materialization after", Date.now() - start, "ms");
  db.close();
  process.exit(0);
}
if (action === "generate") {
  if (hasChatFixture(source)) writeFileSync(join(library, ".plumb-smoke-profile"), "Synthetic upgrade fixture");
  db.prepare("UPDATE notes SET deleted_at=updated_at WHERE id=?").run(noteId(9));
  db.exec("UPDATE settings SET theme='dark'");
}
const rows = (sql) => db.prepare(sql).all();
const expectedSchema = action === "generate" || action === "before" ? schema : currentSchema;
assert.equal(rows("PRAGMA user_version")[0].user_version, expectedSchema);
assert.equal(
  rows("PRAGMA table_info(attachments)").some((column) => column.name === "sha256"),
  expectedSchema >= 11,
);
assert.equal(rows("PRAGMA integrity_check")[0].integrity_check, "ok");
assert.equal(rows("PRAGMA foreign_key_check").length, 0);
const snapshot = {};
for (const table of [
  "settings",
  "workspaces",
  "notes",
  "folders",
  "references_index",
  "calendar_links",
  "moved_wiki_links",
  "boards",
  "tasks",
  "note_versions",
  "events",
  "calendars",
  "meeting_series",
  "meeting_slots",
  "meeting_notes",
  "card_positions",
  "folder_preferences",
  "kanban_columns",
  ...(source === "0.15.0" ? ["workspace_preferences"] : []),
  ...(hasChatFixture(source)
    ? [
        "chat_settings",
        "chat_conversations",
        "chat_scope",
        "chat_turns",
        "chat_runs",
        "chat_receipts",
        "memory_state",
        "memory_facts",
        "memory_changes",
        "memory_origins",
      ]
    : []),
]) {
  snapshot[table] = rows("SELECT * FROM " + table + " ORDER BY rowid");
}
if (schema < 28 && expectedSchema >= 28) {
  // Compare every pre-upgrade field, and verify that no historic date was fabricated.
  for (const note of snapshot.notes) {
    assert.equal(note.created_at, null);
    assert.equal(note.modified_at, null);
    delete note.created_at;
    delete note.modified_at;
  }
}
if (expectedSchema >= 26) {
  for (const table of ["dav_chat_policy", "dav_chat_access", "chat_dav_scope"]) {
    assert.equal(rows("SELECT count(*) AS n FROM " + table)[0].n, 0, table);
  }
  console.log("No external Chat grants or scopes at schema", expectedSchema);
}
snapshot.media = rows("SELECT * FROM attachments ORDER BY id").map((item) => {
  const digest = createHash("sha256")
    .update(readFileSync(join(library, "media", item.filename)))
    .digest("hex");
  const legacy = source === "0.15.0" && ["Image 0.png", "Legacy spare.png"].includes(item.name);
  // Backup supplies digests in the snapshot. Upgrade and restart preserve the live legacy rows as-is.
  if (schema === 10 || (legacy && action !== "restored")) assert.equal(item.sha256 ?? null, null);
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
  const imageCount = source === "0.15.0" ? 25 : 24;
  assert.equal(snapshot.media.filter((item) => item.kind === "image").length, imageCount);
  assert.equal(snapshot.media.length, imageCount + Number(hasChatFixture(source)));
}
const result = JSON.stringify(snapshot);
const path = join(process.env.RUNNER_TEMP, "fixture.json");
if (action === "before") {
  const expected = JSON.parse(readFileSync(path, "utf8"));
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(snapshot.meeting_slots.length, 1);
  const slot = snapshot.meeting_slots[0];
  assert.equal(slot.series_id, expected.meeting_series[0].id);
  assert.equal(slot.slot, today);
  assert.equal(slot.exception, 0);
  const event = snapshot.events.find((e) => e.id === slot.event_id);
  assert.equal(event.title, "Standup");
  assert.equal(event.calendar_id, expected.meeting_series[0].calendar_id);
  console.log("Verified materialized daily occurrence", slot.slot, event.title);
  expected.events.push(event);
  expected.meeting_slots.push(slot);
  assert.equal(result, JSON.stringify(expected));
  writeFileSync(path, result);
} else if (action === "restored") {
  assert(hasChatFixture(source));
  const expected = JSON.parse(readFileSync(path, "utf8"));
  // Restore rotates the privacy stamp even when restoring the same library.
  assert.notEqual(snapshot.memory_state[0].stamp, expected.memory_state[0].stamp);
  expected.memory_state[0].stamp = snapshot.memory_state[0].stamp;
  assert.equal(result, JSON.stringify(expected));
  console.log("Restored upgraded library and media with a fresh memory stamp");
} else if (action === "compare") {
  const previous = readFileSync(path, "utf8");
  assert(result === previous, "Changed records");
  console.log("Identical rows and attachment bytes", createHash("sha256").update(previous).digest("hex"));
} else writeFileSync(path, result);
db.close();
