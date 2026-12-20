# Data model and backups

Tauri resolves the standard application data directory for identifier `app.plumb.desktop`. On Windows this is normally `%APPDATA%\app.plumb.desktop`. On macOS it is normally `~/Library/Application Support/app.plumb.desktop`.

| Tables | Contents |
| --- | --- |
| `settings`, `workspaces` | Theme, persisted language and personal workspace metadata |
| `folders`, `notes` | Folder hierarchy, saved-search folders, regular notes, journal date keys, archive, templates and trash |
| `note_versions` | Earlier note Markdown and titles, tied to the note revision |
| `references_index`, `note_search` | Local tag/wiki projections and Unicode title/body FTS index |
| `folder_preferences` | Disclosure, list/board mode and meeting note destination |
| `kanban_columns`, `card_positions` | Folder-owned columns and fractional note ranks |
| `boards`, `tasks` | Retained rows from early development libraries, excluded from current UI and mutations |
| `calendars`, `events` | Local calendars, colors, descriptions, all-day dates, instants, time zones, event details and ICS keys |
| `meeting_series`, `meeting_slots`, `meeting_notes` | Wall-clock recurrence rules, exceptions, deleted slots and linked notes |
| `calendar_links`, `calendar_spaces` | Extra workspace associations and the view of all workspaces using each local calendar |
| `moved_wiki_links` | Opaque identifiers for references whose source and destination have been separated |
| `attachments` | Original display name, app-owned filename, class and byte length |

The canonical note body is Markdown text. The inherited `/api/images/<id>`, `/api/note-files/<id>` and `/api/audio/<id>` spellings are document identifiers. A local adapter resolves them without HTTP. Exporting Markdown saves the canonical note body to the system Downloads folder and gives repeated exports distinct names. Use a Plumb backup to move the document together with its media.

Smart folders are the built-in destinations Recent, Archive, Templates and Trash. Saved searches from older Plumb libraries remain available in the note tree with their original filters.

Journal entries have at most one active record per workspace and civil day. All-day event end dates are exclusive. The journal displays timed events in the device time zone. The calendar also supports a selected IANA zone. Database triggers maintain the title/body search index. TypeScript parses document tags and links, and Rust commits the projections, revision and canonical Markdown in one transaction. Checklist status is written back to the original Markdown.

Schema 10 preserves the original notes and attachments. A note's `checklist` stores ordered task UUIDs, planning dates, series, occurrences and successor references outside Markdown. The editor supplies bindings for reordered checkboxes. Existing unindexed documents receive missing UUIDs on first load without a content revision. A separate `task_epoch` detects metadata races. Checklist writes validate the source revision and epoch. Moving a block between journal days, its nested task metadata, wiki bindings, the two search projections and history checkpoints share one transaction. Closing a repeating occurrence creates its successor once.

Each folder defaults to expanded and LIST. First BOARD selection creates three columns atomically. Column deletion clears placement, preserving the notes. Folder moves change the subtree's location in one transaction. Moving a note or folder preserves UUIDs, content revisions, edit times and the original Markdown bytes. If a move separates a wiki source and target, its bindings in both the current note and history receive an opaque UUID. Reuniting them restores the original binding. Purging the target leaves its opaque UUID reserved. Backup restore rejects foreign target IDs, including in history. Recursive removal moves active notes to Trash. The original workspace and nonempty workspaces cannot be deleted.

Archive and Templates keep the note's checklist metadata. Their checkboxes remain editable in the source editor, including completion and cancellation of an existing series. The same revision- and epoch-checked note save commits the status and any successor. New planning and recurrence commands are disabled there. Task views and linked journal rows only include active sources.

A local calendar can appear in several workspaces. The original workspace foreign key anchors event storage. Additional links point to that same calendar. Detaching the anchor transfers that key in one transaction. Deleting an empty workspace preserves its calendars in another selected workspace or the personal workspace. Meeting notes are filtered by the current workspace and exclude trashed notes. The first accessible linked note is used in the journal. Removing a workspace link hides that workspace’s materials until it is linked again.

For local meetings, timed values store instants and the authored IANA zone. Series expand only into requested date windows. Each slot can have one event. An edited occurrence keeps its slot and deleting the event leaves a tombstone. Existing linked events are upgraded into `meeting_notes`. Calendar removal leaves the notes intact. ICS import parses a bounded set of occurrences before committing the chosen destination and skipping matching import keys.

SQLite uses foreign keys, WAL and full synchronization. Each migration runs in a transaction and advances `user_version`. Binary imports are staged, flushed and renamed before the database references them. A crash or interrupted import can leave an unreferenced file, which can still be retained by note history, trash or a backup. This release does not reclaim media automatically.

Version history lists up to 50 revision summaries at a time in descending revision order. Selecting a version reads its saved title, canonical Markdown and local wiki bindings. Restoring a different snapshot creates a new revision and keeps the previous version available. A wiki binding stores the target note ID for an occurrence of `[[...]]`. Renaming a target updates those occurrences in active notes and journal entries in its workspace. SQLite commits the title, link edits, affected history checkpoints and index updates together. The original source Markdown stays in history. Occurrences bound to other notes and bytes outside the edited links are preserved.

**Create backup** makes a new `Plumb-<id>` directory beneath the selected folder. It contains a consistent SQLite snapshot and the managed attachment files. Keep the two together. **Restore backup** checks the schema and file inventory, stages media, and replaces the database contents in a transaction. Backups from schema versions 2 through 10 can be restored. Versions 2 and 3 start with empty wiki bindings. A foreign or incomplete backup fails without replacing live database rows. Make a separate backup before replacing your live library.

Storage inherits the operating system account’s filesystem permissions. Its SQLite file, attachments and backups are readable as local files by that account.
