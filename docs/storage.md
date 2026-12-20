# Data model and backups

Tauri resolves the standard application data directory for identifier `app.plumb.desktop`. On Windows this is normally `%APPDATA%\app.plumb.desktop`. On macOS it is normally `~/Library/Application Support/app.plumb.desktop`.

| Tables | Contents |
| --- | --- |
| `settings`, `workspaces` | Theme, persisted language and personal workspace metadata |
| `folders`, `notes` | Folder hierarchy, saved-search folders, regular notes, journal date keys, archive, templates and trash |
| `note_versions` | Earlier note Markdown and titles, tied to the note revision |
| `references_index`, `note_search` | Local tag/wiki projections and Unicode title/body FTS index |
| `boards`, `tasks` | Standalone board items, status, due dates, recurrence anchors and successor tracking |
| `calendars`, `events` | Calendars, all-day dates, timed events, attached notes and external ICS occurrence identifiers |
| `attachments` | Original display name, app-owned filename, class and byte length |

The canonical note body is Markdown text. The inherited `/api/images/<id>`, `/api/note-files/<id>` and `/api/audio/<id>` spellings are document identifiers. A local adapter resolves them without HTTP. Exporting Markdown saves the canonical note body to the system Downloads folder and gives repeated exports distinct names. Use a Plumb backup to move the document together with its media.

Smart folders are the built-in destinations Recent, Archive, Templates and Trash. Saved searches from older Plumb libraries remain available in the note tree with their original filters.

Journal entries have at most one active record per workspace and civil day. All-day event end dates are exclusive. Timed events are instants displayed in the device time zone. Database triggers maintain the title/body search index. TypeScript parses document tags and links, and Rust commits the projections, revision and canonical Markdown in one transaction. Board checklist status is written back to the original Markdown.

Completing a repeating board task creates its next occurrence in the same transaction. The original due-date anchor survives shorter months. Reopening and completing the same occurrence again does not create a duplicate. Existing dates in v2 libraries become the starting anchors for their respective task entries.

SQLite uses foreign keys, WAL and full synchronization. Each migration runs in a transaction and advances `user_version`. Binary imports are staged, flushed and renamed before the database references them. A crash or interrupted import can leave an unreferenced file, which can still be retained by note history, trash or a backup. This release does not reclaim media automatically.

Version history lists up to 50 revision summaries at a time in descending revision order. Selecting a version reads its saved title, canonical Markdown and local wiki bindings. Restoring a different snapshot creates a new revision and keeps the previous version available. A wiki binding stores the target note ID for an occurrence of `[[...]]`. Renaming a target updates those occurrences in active notes and journal entries in its workspace. SQLite commits the title, link edits, affected history checkpoints and index updates together. The original source Markdown stays in history. Occurrences bound to other notes and bytes outside the edited links are preserved.

**Create backup** makes a new `Plumb-<id>` directory beneath the selected folder. It contains a consistent SQLite snapshot and the managed attachment files. Keep the two together. **Restore backup** checks the schema and file inventory, stages media, and replaces the database contents in a transaction. Backups from schema versions 2 through 4 can be restored. Versions 2 and 3 start with empty wiki bindings. A foreign or incomplete backup fails without replacing live database rows. Make a separate backup before replacing your live library.

Storage inherits the operating system account’s filesystem permissions. Its SQLite file, attachments and backups are readable as local files by that account.
