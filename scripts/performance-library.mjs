import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const id = (n) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
export const workspace = id(1);
export const noteId = (n) => id(10000 + n);
export const hasChatFixture = (source) => source === "0.9.0" || source === "0.15.0";
const folder = (n) => id(1000 + n);
const day = (n) => new Date(Date.UTC(2026, 11, 21 - n)).toISOString().slice(0, 10);

const migrations = readdirSync("src-tauri/migrations")
  .filter((name) => name.endsWith(".sql"))
  .sort();
for (const [i, name] of migrations.entries()) assert(name.startsWith(String(i + 1).padStart(3, "0") + "_"));
export const currentSchema = migrations.length;

export function fixtureSchema(source) {
  switch (source) {
    case "0.2.3":
      return 10;
    case "0.2.5":
    case "0.2.7":
    case "0.2.8":
    case "0.2.9":
      return 11;
    case "0.9.0":
      return 18;
    case "0.15.0":
      return 26;
    case "clean":
    case "current":
      return currentSchema;
    default:
      throw new Error("Unknown library fixture: " + source);
  }
}

// Use only the migrations the requested application could have applied.
// Never populate a pre-existing directory.
export function generate(library, count, source = "current") {
  assert([100, 1000, 10000].includes(count));
  const schema = fixtureSchema(source);
  assert(schema >= 10 && schema <= currentSchema);
  mkdirSync(library);
  mkdirSync(join(library, "media"));
  const db = new DatabaseSync(join(library, "plumb.sqlite3"));
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
    for (const [i, file] of migrations.slice(0, schema).entries()) {
      db.exec(readFileSync(join("src-tauri/migrations", file), "utf8"));
      db.exec("PRAGMA user_version=" + (i + 1));
    }
    db.exec("UPDATE settings SET language='ru'");
    const insert = (table, columns) => {
      const statement = db.prepare(
        "INSERT INTO " +
          table +
          "(" +
          columns +
          ") VALUES (" +
          columns
            .split(",")
            .map(() => "?")
            .join(",") +
          ")",
      );
      return (...values) => statement.run(...values);
    };
    const space = insert("workspaces", "id,name");
    space(workspace, "Research");
    space(id(2), "Home");
    const folders = Math.max(6, Math.ceil(count / 50));
    for (let i = 0; i < folders; i++) {
      insert("folders", "id,workspace_id,parent_id,name")(
        folder(i),
        workspace,
        i > 2 && i % 4 !== 0 ? folder(i - 1) : null,
        "Folder " + i,
      );
      insert("folder_preferences", "folder_id,expanded,view_mode")(folder(i), 0, i === 1 ? "BOARD" : "LIST");
    }
    for (let c = 0; c < 3; c++)
      insert("kanban_columns", "id,folder_id,name,position")(id(10 + c), folder(1), "Stage " + c, c);
    const media = [];
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    for (let i = 0; i < 24; i++) {
      const key = id(100 + i);
      writeFileSync(join(library, "media", key + ".png"), png);
      insert("attachments", schema < 11 ? "id,name,filename,kind,size" : "id,name,filename,kind,size,sha256")(
        key,
        "Image " + i + ".png",
        key + ".png",
        "image",
        png.length,
        ...(schema < 11
          ? []
          : [source === "0.15.0" && i === 0 ? null : createHash("sha256").update(png).digest("hex")]),
      );
      media.push("![Image " + i + "](/api/images/" + key + ")");
    }
    const note = insert(
      "notes",
      "id,workspace_id,folder_id,day,title,markdown,revision,updated_at,checklist,wiki_bindings",
    );
    const reference = insert("references_index", "note_id,kind,value");
    const history = insert("note_versions", "note_id,revision,title,markdown,updated_at");
    const card = insert("card_positions", "note_id,folder_id,column_id,position");
    const prose = "Результаты проверки проекта. Review decisions, assumptions and proposed changes. ";
    const blocks = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
    const heavy = [
      blocks(500, (i) => i + " " + prose.repeat(3)).join("\n\n"),
      blocks(
        12,
        (i) =>
          "|Code|Date|Status|Budget|\n|---|---|---|---|\n" +
          blocks(12, (j) => "|" + i + "|2026|Review|" + j + "|").join("\n"),
      ).join("\n\n"),
      blocks(500, (i) => "- Item " + i).join("\n"),
      media.join("\n\n"),
    ];
    for (let n = 0; n < count; n++) {
      const journal = n >= 10 && n % 5 === 0;
      const task = n >= 10 && n % 4 === 0;
      const link = n >= 10 && n % 7 === 0;
      const date = journal ? day((n - 10) / 5) : null;
      const parent = journal || n < 10 ? null : n % folders;
      const markdown =
        "Marker" +
        n +
        "Z\n\n" +
        (heavy[n - 4] ?? prose.repeat(1 + (n % 9))) +
        (task ? "\n\n- [ ] Review " + n : "") +
        (link ? "\n\n#project [[Entry 0]]" : "");
      const updated = day(n % 900) + "T08:00:00.000Z";
      note(
        noteId(n),
        workspace,
        parent === null ? null : folder(parent),
        date,
        journal ? "" : "Entry " + n,
        markdown,
        2,
        updated,
        JSON.stringify(
          task
            ? [
                {
                  id: id(30000 + n),
                  plannedDate: n % 12 === 0 ? day(n % 20) : null,
                  recurrence: null,
                  occurrenceDate: null,
                  seriesId: null,
                  nextId: null,
                },
              ]
            : [],
        ),
        JSON.stringify(link ? [{ kind: "WIKI", ordinal: 0, targetId: noteId(0) }] : []),
      );
      if (link) {
        reference(noteId(n), "wiki", "entry 0");
        reference(noteId(n), "tag", "project");
      }
      if (parent === 1) card(noteId(n), folder(1), id(10 + (n % 3)), n);
      history(noteId(n), 1, "Draft", prose, updated);
    }
    for (let c = 0; c < 2; c++) insert("calendars", "id,workspace_id,name")(id(20 + c), workspace, "Calendar " + c);
    const event = insert(
      "events",
      "id,workspace_id,calendar_id,title,start,end,all_day,location,description,time_zone",
    );
    for (let n = 0; n < count / 5; n++)
      event(
        id(50000 + n),
        workspace,
        id(20 + (n % 2)),
        "Review " + n,
        day(n % 730) + "T08:00:00.000Z",
        day(n % 730) + "T08:30:00.000Z",
        0,
        "Room",
        "Agenda",
        "Europe/Moscow",
      );
    insert("meeting_notes", "event_id,note_id")(id(50000), noteId(1));
    if (hasChatFixture(source)) {
      insert("boards", "id,workspace_id,name")(id(800), workspace, "Project");
      insert("tasks", "id,workspace_id,board_id,title,status")(id(801), workspace, id(800), "Review", "doing");
      insert("calendar_links", "calendar_id,workspace_id")(id(20), id(2));
      const wav = Buffer.concat([
        Buffer.from("52494646a400000057415645666d74201000000001000100401f0000803e0000020010006461746180000000", "hex"),
        Buffer.alloc(128),
      ]);
      const filename = id(802) + ".wav";
      writeFileSync(join(library, "media", filename), wav);
      insert("attachments", "id,name,filename,kind,size,sha256")(
        id(802),
        "Meeting.wav",
        filename,
        "audio",
        wav.length,
        createHash("sha256").update(wav).digest("hex"),
      );
      db.prepare("UPDATE notes SET markdown=markdown || ? WHERE id=?").run(
        "\n\n[Recording](/api/audio/" + id(802) + ")",
        noteId(1),
      );
      db.exec("UPDATE chat_settings SET web=1,draft='Unsent prompt'");
      insert("chat_conversations", "id,title,updated,draft")(id(803), "Topic", day(1), "Follow-up");
      insert("chat_scope", "conversation,scope,revision")(id(803), workspace, 1);
      insert("chat_turns", "id,conversation,seq,prompt")(id(804), id(803), 1, "Question");
      insert("chat_runs", "id,turn,answer_id,provider,web,status,answer")(
        id(805),
        id(804),
        id(806),
        "OPENROUTER",
        0,
        "completed",
        "Answer",
      );
      insert("chat_receipts", "run,step,outcome")(id(805), "answer", "completed");
      db.exec(`INSERT INTO memory_facts(id,category,preference,body,attributes,dependencies,fingerprint,revision)
        VALUES('${id(807)}','PREFERENCE','SHORT','SHORT','{}','[]',lower(hex(randomblob(32))),1);
        INSERT INTO memory_changes SELECT id,revision,body,attributes,dependencies,updated FROM memory_facts;
        INSERT INTO memory_origins SELECT id,lower(hex(randomblob(32))) FROM memory_facts;`);
    }
    if (source === "0.15.0") {
      // Represent a library originally upgraded from before attachment digests existed.
      // The unreferenced file must still be counted and must be excluded from cleanup.
      const filename = id(808) + ".png";
      writeFileSync(join(library, "media", filename), png);
      insert("attachments", "id,name,filename,kind,size,sha256")(
        id(808),
        "Legacy spare.png",
        filename,
        "image",
        png.length,
        null,
      );
      insert("workspace_preferences", "id,default_workspace_id")(1, workspace);
    }
    insert("meeting_series", "id,calendar_id,definition")(
      id(30),
      id(20),
      JSON.stringify({
        title: "Standup",
        allDay: false,
        startTime: "09:00",
        endTime: "09:30",
        endDayOffset: 0,
        timeZone: "Europe/Moscow",
        rule: { version: 1, unit: "DAY", interval: 1, startDate: day(365) },
      }),
    );
    db.exec("COMMIT");
    assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
}
