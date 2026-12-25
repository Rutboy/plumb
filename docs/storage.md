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
| `attachments` | Display name, managed filename, class, byte length and nullable SHA-256 |
| `audio_jobs` | Selected provider and opaque connection version, asset and source identities, operation, run ticket, status, failure code, part count, final transcript or summary |
| `audio_stages` | Input digest and text by job, reduction level and segment number |
| `chat_settings` | One library preference for web search and the unsent new-conversation draft |
| `chat_conversations`, `chat_turns` | Conversation title, update time, per-conversation draft and ordered user messages |
| `chat_runs`, `chat_receipts` | Attempts, stable reply IDs, partial or completed text, confirmed web metadata, provider selection, search preference at admission and per-step outcomes |
| `chat_saves` | Note creation operation UUID, originating answer and payload digest |

The canonical note body is Markdown text. The inherited `/api/images/<id>`, `/api/note-files/<id>` and `/api/audio/<id>` spellings are document identifiers. A local adapter resolves them without HTTP. Exporting Markdown saves the canonical note body to the system Downloads folder and gives repeated exports distinct names. Use a Plumb backup to move the document together with its media.

Smart folders are the built-in destinations Recent, Archive, Templates and Trash. Saved searches from older Plumb libraries remain available in the note tree with their original filters.

Journal entries have at most one active record per workspace and civil day. All-day event end dates are exclusive. The journal displays timed events in the device time zone. The calendar also supports a selected IANA zone. Database triggers maintain the title/body search index. TypeScript parses document tags and links, and Rust commits the projections, revision and canonical Markdown in one transaction. Checklist status is written back to the original Markdown.

A note's `checklist` stores ordered task UUIDs, planning dates, series, occurrences and successor references outside Markdown. The editor supplies bindings for reordered checkboxes. Documents with missing trailing bindings receive UUIDs on first load without a content revision. A separate `task_epoch` detects metadata races. Checklist writes validate the source revision and epoch. Moving a block between journal days, its nested task metadata, wiki bindings, the two search projections and history checkpoints share one transaction. Closing a repeating occurrence creates its successor once.

Each folder defaults to expanded and LIST. First BOARD selection creates three columns atomically. Column deletion clears placement, preserving the notes. Folder moves change the subtree's location in one transaction. Moving a note or folder preserves UUIDs, content revisions, edit times and the original Markdown bytes. If a move separates a wiki source and target, its bindings in both the current note and history receive an opaque UUID. Reuniting them restores the original binding. Purging the target leaves its opaque UUID reserved. Backup restore rejects foreign target IDs, including in history. Recursive removal moves active notes to Trash. The original workspace and nonempty workspaces cannot be deleted.

Archive and Templates keep the note's checklist metadata. Their checkboxes remain editable in the source editor, including completion and cancellation of an existing series. The same revision- and epoch-checked note save commits the status and any successor. New planning and recurrence commands are disabled there. Task views and linked journal rows only include active sources.

A local calendar can appear in several workspaces. The original workspace foreign key anchors event storage. Additional links point to that same calendar. Detaching the anchor transfers that key in one transaction. Deleting an empty workspace preserves its calendars in another selected workspace or the personal workspace. Meeting notes are filtered by the current workspace and exclude trashed notes. The first accessible linked note is used in the journal. Removing a workspace link hides that workspace’s materials until it is linked again.

For local meetings, timed values store instants and the authored IANA zone. Series expand only into requested date windows. Each slot can have one event. An edited occurrence keeps its slot and deleting the event leaves a tombstone. Existing linked events are upgraded into `meeting_notes`. Calendar removal leaves the notes intact. ICS import parses a bounded set of occurrences before committing the chosen destination and skipping matching import keys.

## Commits and interruption

SQLite uses foreign keys, WAL and FULL synchronization. Each migration and its `user_version` change share a transaction. First launch prepares a new database under a temporary name. Existing libraries pass version, table layout, `quick_check` and foreign key checks before upgrade. An empty file, an unknown schema or a missing database beside managed media stops opening. Preserve the whole directory including WAL and SHM if opening fails. Resolve access or lock problems and use Retry. Never delete the WAL as a repair step.

On open, Plumb compares the FTS rows with live titles and bodies and rebuilds divergent rows transactionally. The first snapshot of a workspace checks tags and wiki targets using the application's Markdown parsers. Repairs use the source revision and leave note bytes, timestamps and history untouched. These checks do not reconstruct damaged primary records.

In the ordinary rich editor the serialization timer is 220 ms. Autosave waits for 180 ms of quiet with a 500 ms deadline from the first emitted change. These timers schedule work. A busy renderer, composition, a pending write, slow disk or errors can extend the time to COMMIT indefinitely. An acknowledged SQLite commit survives process termination on a functioning filesystem. A renderer receipt is never required to make a committed transaction durable. A missing save receipt triggers a read-back check against the intended next revision, text, bindings and supplied checklist. A conflict keeps the edit available.

The WebView profile holds at most one temporary title and Markdown buffer per workspace. It is cleared on acknowledgement or reversion. Startup offers a separate note for divergent text and asks before discarding it. A copy has a stable new ID. Task planning metadata, wiki bindings, history and media bytes are outside this buffer. It is excluded from backups. Profile deletion, quota limits or termination before serialization or profile persistence can lose unconfirmed edits. See the [storage audit](storage-audit.md) for measurements.

## Files and backups

Schema 11 adds `attachments.sha256`. Imports flush a private temporary file, rename it and verify the published bytes before recording the attachment. A multi-file selection or drop publishes its rows in one transaction. Intentional independent imports have distinct IDs. Reading or exporting an attachment checks the managed name, file type, length and available digest. Existing pre-11 rows have no original digest. Backing them up records a baseline in the snapshot. Restoring legacy media establishes a baseline from the supplied bytes. Earlier same-length damage cannot be identified without a trusted comparison file.

Version history lists up to 50 revision summaries at a time in descending revision order. Selecting a version reads its saved title, canonical Markdown and local wiki bindings. Restoring a different snapshot creates a new revision and keeps the previous version available. A wiki binding stores the target note ID for an occurrence of `[[...]]`. Renaming a target updates those occurrences in active notes and journal entries in its workspace. SQLite commits the title, link edits, affected history checkpoints and index updates together. The original source Markdown stays in history. Occurrences bound to other notes and bytes outside the edited links are preserved.

**Create backup** waits for the current editor and writes a private partial folder under the selected folder. Plumb verifies the SQLite snapshot, copies every registered file from its inventory, checks the bytes and publishes the folder by rename. Keep `plumb.sqlite3`, `plumb.sha256` and `media/` together inside `Plumb-<id>`. Checksums detect accidental changes. They provide no authentication against an attacker who can replace the backup.

**Restore backup** replaces the library after confirmation and an editor flush. Make a separate backup first. Schemas 2–13 are supported. Versions 2 and 3 start with empty wiki bindings. Schema 11 and later require both the database checksum and every media digest. Older backups lack these checks. A partial directory or SQLite sidecars indicate a potentially unfinished snapshot. Restore checks a private copy, stages plain tables and validates relationships and files before the replacement transaction commits. A verified file that conflicts with damaged local bytes can use a digest-qualified filename under the same ID. Existing files are retained. Before COMMIT a crash leaves the previous database, afterwards it leaves the replacement even if the UI received no response. Reopen to check which library is active before retrying.

Before publishing a backup or committing replacement rows, Plumb checks UTF-8 text, workspace IDs against the router's UUID rules, entity IDs, journal dates, recurrence slots and event intervals as well as relational constraints. Structurally valid SQLite files can still fail these checks.

Allow space for the database copy, transaction and incoming files. An interruption can leave private partial files and unreferenced media. Plumb does not automatically reclaim media, including files used only by history or trash.

Storage inherits the operating system account’s filesystem permissions. Its SQLite file, attachments and backups are readable as local files by that account.

## AI connections and note revisions

AI starts disconnected. Rust uses the native Windows Credential Manager or macOS Keychain through `keyring`. The service name includes a digest of the resolved app data path. The selection and the two independent credentials have separate entries. These are per OS user and app data location, shared across workspaces. Moving to a different directory uses a different namespace. A disabled selection leaves both keys intact. Delete removes only the selected entry. A failed vault access blocks AI without blocking the library. There is no plaintext fallback. Saving a key does not test it.

Only the newly entered password passes from the form to native code. The form clears it after a successful write. Stored secrets are never read back into the WebView, SQLite, the draft buffer or Plumb backups. Restoring a library in place leaves the device connection unchanged. OS account access, credential synchronization, process memory and OS crash dumps remain subject to system policy. Removing a local entry does not revoke a key at its issuer.

Streaming and diff review use transient plugin state. The live document stays at the source until an explicit acceptance. Selection edits before submission use transaction mapping. The final candidate is parsed separately. The editor restores task IDs and wiki targets by ordered occurrence and rejects changes that would alter protected tasks, media or links. A conflicting source invalidates acceptance. External replacement retires the active operation. Navigation and editor teardown abort delivery. Accepted edits and undo flow through the normal Markdown listener, recovery buffer, checklist reconciliation, revision and task epoch checks, history and SQLite transaction. A text correction can change the label of one existing task per proposal. Task shape, attributes, links and ordering stay protected during preview and individual hunk acceptance.

## Audio checkpoints and application receipts

Schema 12 is additive. Upgrade leaves Markdown, attachments, revisions and task metadata untouched. Old backups restore with empty audio tables. Both tables participate in the verified database snapshot and transactional replacement. Transcripts, partial text and summaries are sensitive plaintext in the local library and its backups. Dictation blobs and API keys are excluded. The connection version is a random identifier rotated by native settings changes. It conveys no access to the vault.

The partial unique indexes admit one transcript per attachment UUID and one current summary per attachment, note and occurrence UUID. In schema 13 a new summary requires an explicit start against the exact run ticket of a ready or applied result. The transaction retires the previous summary and keeps its result and receipt. Previous ready results become copy-only. Another click with the old ticket cannot purchase a second run. Reapplying an existing result only uses the insertion path. Separate imports have independent identities. A note move that preserves its ID retains the target. Trashing blocks new sends. Permanently deleting a note removes its summary jobs and their stages. Shared transcripts follow the managed attachment lifetime. The application stores no derivative audio files.

A committed `sending` row represents possible provider admission. On startup it becomes `uncertain`. A successful part write and its transition back to `queued` commit together. The final summary goes directly from `sending` to `ready`. A restore rotates unfinished tickets and requires explicit repeat-spend consent for unfinished inference, even if the backup predates submission. Restored ready summaries require manual application. Cancellation invalidates the run, including any late response. Only explicitly reset failed or paused work can discard unfinished stages. An uncertain operation cannot be reset to evade consent.

Both Markdown parsers check the proposed insertion before the editor changes. The application claim changes the run ticket and marks the result for manual review if interrupted. The normal note write verifies the revision, task epoch and exact insertion in the current Markdown. SQLite commits the note change, projections, revision history and `applied` receipt together. A lost acknowledgement permits exact read-back or replay. A stale claim cannot insert again. An ordinary Markdown edit during unresolved application changes the recovery action to copy only, including after a lost response. A later Undo or user edit never rearms automatic insertion. After a conflict check the saved result in the audio block. If the source was removed, the original note offers a separate copy action for its saved summary.

## Chat storage and recovery

[Migration 13](../src-tauri/migrations/013_chat.sql) adds six strict tables. Conversations belong to the library across workspace switches. The first accepted prompt creates the title, user turn and attempt in one transaction. Whitespace is collapsed and the title is limited to 200 UTF-16 units without splitting a character. There is no title inference. History uses case-insensitive title substring search, newest first. Composer drafts are serialized separately from prompt history and cleared on acceptance only when the text still matches.

One accepted turn may have several explicit attempts. A unique index allows only one completed answer per turn. Before each external submission SQLite records a unique run and step pair. A completed answer and its final receipt commit together. On startup and backup replacement an unfinished attempt becomes interrupted and an outstanding submission becomes unknown. Neither transition schedules network work. Local Stop retires delivery and cannot undo a provider charge.

Backup includes plaintext history, sources and drafts. Keep backup directories private. The credential vault and temporary dictation audio are outside the database. Restoring a pre-13 backup supplies an empty Chat with web search off and preserves version 12 audio jobs as current. Restoring a newer snapshot keeps the current device connection. Conversation deletion cascades to prompts, attempts, sources and receipts. Saved notes are independent documents and survive deletion. Earlier backups retain their own copies.
