# Data model and backups

Tauri resolves the standard application data directory for identifier `app.plumb.desktop`. On Windows this is normally `%APPDATA%\app.plumb.desktop`. On macOS it is normally `~/Library/Application Support/app.plumb.desktop`.

| Tables | Contents |
| --- | --- |
| `settings`, `workspaces` | Theme, persisted language and personal workspace metadata |
| `note_imports` | Schema 27. Operation UUID, digest and committed folder count for [portable imports](transfer.md). Restored with schema 27 backups and cleared for older sources. |
| `workspace_preferences` | Optional UUID of the workspace selected for startup |
| `folders`, `notes` | Folder hierarchy, saved-search folders, regular notes, journal date keys, archive, templates and trash |
| `note_versions` | Earlier note Markdown and titles, tied to the note revision |
| `references_index`, `note_search` | Local tag/wiki projections and Unicode title/body FTS index |
| `folder_preferences` | Disclosure, list/board mode and meeting note destination |
| `kanban_columns`, `card_positions` | Folder-owned columns and fractional note ranks |
| `boards`, `tasks` | Retained rows from early development libraries, excluded from current UI and mutations |
| `calendars`, `events` | Local calendars, colors, descriptions, all-day dates, instants, time zones, event details and ICS keys |
| `calendar_imports`, `ics_files`, `ics_items`, `ics_instances` | File and subscription preparation and receipts, shared time zone definitions, versioned UID groups and original instance identities |
| `dav_writes` | Idempotency receipts, proof and recovery deadlines for conditional calendar operations |
| `dav_candidates`, `dav_denials` | Unbound provider calendars and local withdrawal evidence |
| `dav_accounts`, `dav_calendars`, `dav_windows`, `dav_resources` | Source identity, calendar selection, confirmed windows and per-UID resource metadata |
| `ics_subscriptions`, `ics_credentials` | Read-only calendar binding, polling state and device-only opaque credential inventory |
| `meeting_series`, `meeting_slots`, `meeting_notes` | Wall-clock recurrence rules, exceptions, deleted slots and linked notes |
| `active_events`, `pending_audio_entries` | Read projection of valid occurrences and pending editor shortcuts keyed by note |
| `calendar_links`, `calendar_spaces` | Extra workspace associations and the view of all workspaces using each local calendar |
| `moved_wiki_links` | Opaque identifiers for references whose source and destination have been separated |
| `attachments` | Display name, managed filename, class, byte length and nullable SHA-256 |
| `audio_jobs` | Selected provider and opaque connection version, asset and source identities, operation, run ticket, status, failure code, part count, final transcript or summary |
| `audio_stages` | Input digest and text by job, reduction level and segment number |
| `chat_speech_jobs`, `chat_speech_parts` | Direct transcription of a managed Chat file, pinned file version and speech profile, run ticket, segment digests and text |
| `chat_files`, `chat_originals`, `chat_extracts` | Managed Chat files, original bytes and versioned structured content |
| `chat_snapshots`, `chat_proofs` | Ordered adopted file versions and historical evidence dependencies |
| `chat_followups`, `chat_stages` | Media instructions, confirmed routing and processing receipts |
| `chat_followup_files` | File identity and version for each admitted continuation |
| `chat_web_blocked`, `chat_web_dismissal` | Blocked plan per run and optional dismissal per library |
| `chat_settings` | One library preference for web search and the unsent new-conversation draft |
| `chat_conversations`, `chat_turns` | Conversation title, update time, per-conversation draft and ordered user messages |
| `chat_runs`, `chat_receipts` | Attempts, stable reply IDs, partial or completed text, cited source metadata, provider selection, search preference at admission and per-step outcomes |
| `chat_scope`, `chat_context` | Selected workspace or all workspaces, context revision, admitted IDs, date, zone, activity and private-history flag |
| `dav_chat_policy`, `chat_dav_scope` | Device-only read consent and the frozen upper bound for a Chat run |
| `chat_policy`, `chat_authority` | Conversation policy and immutable run grant with its epoch |
| `chat_actions` | Proposal, preview, baseline, checked changes, status, postimage digest and undo receipt |
| `memory_state`, `memory_runs` | Library identity, generation, settings token, admission fences and pending clarification handles |
| `memory_facts`, `memory_changes`, `memory_origins` | Current facts, revision history and evidence markers |
| `memory_search`, `memory_suppression`, `memory_operations` | Derived FTS5 data, deletion markers and operation receipts |
| `chat_saves` | Note creation operation UUID, originating answer and payload digest |

The canonical note body is Markdown text. The inherited `/api/images/<id>`, `/api/note-files/<id>` and `/api/audio/<id>` spellings are document identifiers. A local adapter resolves them without HTTP. Exporting Markdown saves the canonical note body to the system Downloads folder and gives repeated exports distinct names. Use a portable ZIP for readable notes and media. Use a Plumb backup for all library data, including task schedules and revision history.

Smart folders are the built-in destinations Recent, Archive, Templates and Trash. Saved searches from older Plumb libraries remain available in the note tree with their original filters.

Journal entries have at most one active record per workspace and civil day. All-day event end dates are exclusive. The journal displays timed events in the device time zone. The calendar also supports a selected IANA zone. Database triggers maintain the title/body search index. TypeScript parses document tags and links, and Rust commits the projections, revision and canonical Markdown in one transaction. Checklist status is written back to the original Markdown.

A note's `checklist` stores ordered task UUIDs, planning dates, series, occurrences and successor references outside Markdown. The editor supplies bindings for reordered checkboxes. Documents with missing trailing bindings receive UUIDs on first load without a content revision. A separate `task_epoch` detects metadata races. Checklist writes validate the source revision and epoch. Moving a block between journal days, its nested task metadata, wiki bindings, the two search projections and history checkpoints share one transaction. Closing a repeating occurrence creates its successor once.

Each editor save captures ordered task UUIDs with the corresponding Markdown, including reorderings of identical lines. A mounted editor retains detached checklist entries by UUID after a successful cut save. Its private, single-use clipboard receipt or Undo can restore them. The clipboard and exported text carry no private IDs. Pasting again, ordinary copying or pasting into another editor creates independent tasks without planning or series metadata. Moving tasks between Journal days through scheduling still uses the two-record transaction. The store rejects newly introduced editor IDs already present in another record.

Each folder defaults to expanded and LIST. First BOARD selection creates three columns atomically. Column deletion clears placement, preserving the notes. Folder moves change the subtree's location in one transaction. Moves preserve UUIDs. Within one workspace, a folder rename or a change of parent for a note or subtree also updates incoming UUID-bound wiki targets in live notes, Archive and Journal. Templates and Trash are excluded. Only sources with changed link text receive a revision and edit time. All other Markdown bytes, including historical versions, stay intact. Cross-workspace moves do not rewrite Markdown. If a move separates a wiki source and target, its bindings in both the current note and history receive an opaque UUID. Reuniting them restores the original binding. Purging the target leaves its opaque UUID reserved. Backup restore rejects foreign target IDs, including in history. Recursive removal moves active notes to Trash. The original workspace and nonempty workspaces cannot be deleted.

Archive and Templates keep the note's checklist metadata. Their checkboxes remain editable in the source editor, including completion and cancellation of an existing series. The same revision- and epoch-checked note save commits the status and any successor. New planning and recurrence commands are disabled there. Task views and linked journal rows only include active sources.

## Ordinary note dates

[Schema 28](../src-tauri/migrations/028_note_dates.sql) adds two nullable UTC instants to ordinary notes. New local notes, including independent copies, start with their own creation and modification times. A title or Markdown edit advances `modified_at`, including a rewritten wiki path. A placement change, a binding-only write, a move through Archive or Trash, a restore and an index rebuild preserve the dates. Journal entries use their civil day.

Versions through 27 have no reliable distinction between an imported timestamp, a technical write and an original edit. Upgrade and restore keep every existing `updated_at` byte and leave both source dates NULL. Neither revision zero nor an import receipt proves creation. The next actual edit establishes modification only. A schema 28 backup includes both columns, including unknowns. Restore stages older rows with two NULLs before inserting them into the current schema. The [migration matrix](../src-tauri/src/tests/reliability.rs) checks earlier schemas, rollback on interruption and the supported backup versions.

## Meetings and materials

A local calendar can appear in several workspaces. The original workspace foreign key anchors event storage. Additional links point to that same calendar. Detaching the anchor transfers that key in one transaction. Deleting an empty workspace preserves its calendars in another selected workspace or the personal workspace. Meeting notes are filtered by the current workspace and exclude trashed notes. The first accessible linked note is used in the journal. Removing a workspace link hides that workspace’s materials until it is linked again.

For local meetings, timed values store instants and the authored IANA zone. Series expand only into requested date windows. Each slot can have one event. An edited occurrence keeps its slot and deleting the event leaves a tombstone. Existing linked events are upgraded into `meeting_notes`. Calendar removal leaves the notes intact. File imports use these same events, materials, calendar links and workspace anchors.

[Migration 20](../src-tauri/migrations/020_meeting_materials.sql) adds a view, a strict table and a trigger. It leaves calendar IDs, slots, stored events, note bodies, links and attachment references in place. The Journal, calendar and existing Chat queries use `active_events`. A slot is identified by the series UUID and original civil date. A rule change increments the revision and preserves the anchor, authored hours and zone. The selected slot and moved instances remain exceptions. An end date limits ordinary slots inclusively. Monthly and yearly dates clamp at month end. Pre-20 anchors survive even when a weekday series was created on a weekend. An inactive slot remains stored so it can return with the same UUID and materials if the rule changes again. Deleting a series removes its inactive rows as well. A single deletion leaves its original slot reserved.

Notes created through `linkMeetingNote` use the destination workspace’s live, ordinary folder or fall back to its root. The transaction inserts the note, optional audio shortcut and link together. A repeated request for the same linked UUID does not overwrite the document. Folder preference changes affect future notes only. Trash hides a link. Restore places the returning links after survivors so a newer primary remains first. Folder moves preserve links. Workspace moves follow the note UUID and the destination must also have the calendar for the link to be visible.

`pending_audio_entries` contains only note UUIDs. The editor displays its empty audio block without editing Markdown. An explicit edit dismisses the shortcut, and a committed Markdown change also clears it in SQLite. An additional audio action on an existing document is transient. Unlink, event and calendar removal leave the notes and media alone. Permanent note deletion removes its pending shortcut. The backup table list includes shortcuts from schema 20 onward. Versions 2–19 restore with no pending shortcuts. Version 1 remains an in-place upgrade only. Restore uses the live view and trigger, never executable definitions from the incoming backup.

### Local iCalendar imports

[Migration 21](../src-tauri/migrations/021_calendar_import.sql) adds four strict tables and extends `active_events` with an inclusive original-date cutoff for imported series. It preserves the native projection from schema 20 as `native_active_events`. No old rows are rewritten. Existing calendar and meeting UUIDs, links, revisions, import keys, note bytes and media stay in place.

- `calendar_imports` stores a request UUID, workspace and source fingerprint. One pending request per workspace can be parsing, ready or queued. Reusing the ID with different bytes, filename, zone or a different confirmed destination fails. Confirmation freezes a typed destination. The publishing transaction rechecks workspace links, classifies every UID again, writes the calendar, items, singletons and links, then commits the receipt. Cancellation competes for the same writer. Reading a completed receipt after a lost response never republishes.
- The UTF-8 input lives in the local library until parsing finishes. A ready or queued job retains its prepared document. Cancellation, failure and completion clear the input and staged document. Opening a library or processing a job expires unconfirmed staging after 24 hours. Closing the dialog leaves confirmed work running. Reopening in that workspace resumes an interrupted operation. The library uses the same local file protection as notes. Staging has no separate encryption or log. Backup removes unfinished jobs and vacuums the copy. Restore ignores pending jobs, validates identities and time metadata and never dispatches an imported mutation. Backups from schemas 2–20 start with empty import tables.
- `ics_files` stores VTIMEZONE components once per publication. `ics_items` preserves a version 1 definition containing the normalized VEVENT group, UID, anchor, time zone and flags. The fingerprint covers sorted unique source components and zone definitions. An identical calendar/UID and fingerprint is a duplicate, a different fingerprint is a conflict. Neither overwrites local edits or revives deletions. Missing UIDs imply no deletion. A matching old flattened key has no source fingerprint and conflicts. An opaque legacy key makes all otherwise unknown UIDs in that destination ambiguous. Use a new calendar to import those rules. Dates alone cannot recover lost rules.
- `ics_instances` reserves an original identity within the item. A singleton uses null, DATE uses its civil day, UTC and zoned values use epoch seconds and floating values use the civil timestamp. RECURRENCE-ID survives moves. `event_id` references the canonical `events` UUID and becomes null on deletion. Local exceptions survive subsequent projections. A time edit ends floating projection. Stopping a series retains its source, selected occurrence and edited exceptions. Series deletion retires its UID and removes its events. Notes and audio remain independent.

Explicit replacement of a local file rule transfers original day slots, local tombstones and RFC overrides to the native series in one transaction. The selected occurrence supplies both civil dates and wall minutes in its stored zone (the chosen interpretation for floating time). Its exception retains exact instants, including seconds or the later side of a fold. Native slot and new-series validation still compare exact instants. Its UUID and the series UUID survive. The archived UID and fingerprint still prevent reimport. Ordinary slots follow the new pattern while edited instances stay independent. The native key can represent one slot per civil date. A collision, including a moved seed landing on an existing ordinary slot, fails without changing the source.

### ICS subscriptions

[Migration 22](../src-tauri/migrations/022_calendar_subscriptions.sql) adds an optional source descriptor to calendar jobs. A row in `ics_subscriptions` identifies a read-only calendar across every workspace link. Schema 23 uses HMAC-SHA-256 of the previous normalized URL digest. A random 32-byte key lives only in the library’s ICS vault. The first native worker or subscription operation converts the legacy digest inventory and matching receipts in one transaction. This preserves existing handles without recovering links. Until the vault is available the conversion remains pending. Older ready and queued link previews lack METHOD evidence and require a new preview. A schema 22 backup receives opaque placeholders on restore. A missing secret requires the user to replace the link on that calendar. SQLite stores validators, the parsing zone, binding revision, generation, error category and retry deadline. The calendar data and note history remain ordinary local library data.

The [native credential store](#device-credentials) uses the library path and a fresh random handle per connection attempt. It holds the private URL bytes. The device inventory records the handle before writing, and the worker verifies the digest after reading. A missing, incomplete or inaccessible entry prevents a GET. Replacement swaps handles in the same commit as the validated snapshot. Failed, expired, disconnected and superseded handles are collected after commit. A failed removal stays pending for the next sweep. Backup clears staging, handles, inventory and validators and compacts the copy. Restore ignores incoming device state, preserves the live cleanup inventory and unconditionally requires a fresh link. Schema 21 jobs acquire a null source.

The calendar UUID, UID and original occurrence key identify a slot. Floating originals stay civil during deduplication, exception matching and reconciliation. The display zone only projects endpoints. This preserves existing keys through DST gaps. A publication compares already materialized slots, retains unchanged definitions and updates matching events in place. Absent UIDs and retired occurrences remain hidden along with their mappings until they return. The transaction commits the generation and receipt or polling status together. A range page must match the generation signature. The reader records coverage only after the final page. Deleting a calendar cascades through mappings and meeting links while retaining notes and media.

### Calendar accounts

[Migration 23](../src-tauri/migrations/023_calendar_accounts.sql) permits one active account per provider and retains disconnected identities. The source key covers the login and canonical principal and home on the verified origin, with a home or direct collection fallback. The collection key normalizes decoded path segments and a trailing slash. Only the login, origin, opaque hashes, display metadata and status are kept locally. The CalDAV vault holds the complete submitted endpoint and credentials under a random handle. The inventory precedes the write, read-back precedes the binding commit, and unreferenced handles are collected after a swap, restart or restore. Large values use chunks and a final digest marker. Unavailable storage has no plaintext fallback.

Up to 100 calendars can be selected. The first selection prefers primary calendars if identified. Both current provider profiles fall back to the available set. The provider owns the title. Color, description, links and workspace visibility remain local. The common event and instance tables hold normalized occurrences with stable UUIDs. DAV rows have no local recurrence expansion. The resource table stores a locator digest and the original optional ETag. Cached capabilities and per-occurrence validators inform the UI. Each write rechecks live authority, identity and the strong resource validator.

The publication transaction checks the active handle, revision, collection, selection and generation. It retires overlapping slots in the exact confirmed window and updates matching original identities in place. Deselecting or disconnecting hides events without removing note links. A restore rotates the local epoch, clears active handles, pending windows and validators for subscriptions, and requires re-verification. The live credential inventories remain available for cleanup. Event content, local account labels, notes and media are ordinary private backup data.

[Migration 24](../src-tauri/migrations/024_calendar_access.sql) preserves schema 23 libraries and adds an independent inventory generation, deadline and failure count. Newly discovered calendars stay in `dav_candidates` until selected. Selection creates their first workspace association atomically. Existing calendars retain all associations. `last_success` retains the most recent successful period update even when coverage expires or an attempt fails. The two rolling windows must both be fresh for the rolling range to be reported as current.

A confirmed account revocation sets `problem='revoked'`. The `visible_dav` view excludes it. A collection loss sets `available=0`. Triggers delete affected coverage, invalidate in-flight generations and retire individual slots without deleting events, material links or notes. The shared `active_events` view guards snapshots, search, Journal and link operations. A later successful discovery does not clear the retirement flags. Publication revives only the returned identities.

A device-local record in `dav_denials` preserves separate account and collection access epochs across restore. The account epoch also protects collections that were absent on the device when access was revoked. The portable copy contains the connection state, both epochs and retired slots. It contains no local denial inventory, active credential handles or private paths. A restore cannot reauthorize an earlier epoch, even after an unrelated period was refreshed. A portable snapshot of previously readable data remains readable without credentials on a fresh device. Schema 23 backups that already replaced a historical revocation with a generic missing-credential status cannot reconstruct that distinction on a new device.

Divergent non-null denial epochs on restore create a fresh local epoch. Neither branch can undo the withdrawal. A subsequent positive discovery can expose the calendar, and only a confirmed period read can revive its retired slots. A Depth 0 denial inside Multi-Status must name the exact collection and have one unambiguous resource status.

### Calendar consent for Chat

[Migration 26](../src-tauri/migrations/026_calendar_chat.sql) starts with empty authority tables. Each policy binds the verified identity and opaque vault handle to the account, selected calendar IDs and a fresh revision. A settings token covers the account revision, policy revision, availability and collection epochs. Unchanged saves retain the existing grant. Losing selection or availability removes an ID. Rotation of credentials, disconnect, identity mismatch and revocation invalidate consent. A transient failure leaves the grant intact.

The run stores only admitted calendar, workspace and revision tuples. The live view also requires the current source, active handle, selection and workspace membership. Proofs bind the resulting scope digest and query result. Portable backups clear both authority tables. Restore never copies them and clears the previous device grants in the replacement transaction. Historical evidence that depended on an absent grant fails verification even if authorization is granted again.

### Calendar write receipts

[Migration 25](../src-tauri/migrations/025_calendar_writes.sql) adds a durable request UUID and payload digest with source, workspace and calendar identity. The active binding digest includes the UID, occurrence, target hash, validator, revision and proof. The receipt contains no account password, raw resource locator or VCALENDAR. For hard DELETE only, a separate device vault entry can hold the verified private locator (up to 2,048 bytes) for exact verification after interruption. A vault failure prevents dispatch.

The native writer serializes each calendar. PREPARED fences reads, SENT commits the dispatch evidence before the conditional request, CONFIRMED commits the result, and FAILED records a known rejection. Interrupted sends become UNKNOWN. The scheduler checks by reading after at least 30 seconds with increasing delays and Retry-After. Verification stops after 32 checks or 24 hours with an unconfirmed outcome. An explicit retry requires proof of absence for a create or the original validator for a change, unchanged authority, an identical payload and a matching digest of the regenerated bytes. At most three dispatches share one request, timestamp, proof and target.

The receipt command takes the captured workspace and original typed intent. It atomically reserves a missing request as FAILED with problem `notAccepted` and empty authority fields, or reads the existing receipt after checking the payload digest. A late write sees the terminal receipt. A failed check leaves the draft locked until a successful check. The retry flag is excluded from the digest and cannot make a receipt lookup dispatch work. Oversized input fails before admission. A confirmed write followed by a failed UI reload needs only a new snapshot read. Draft contents remain in the open form and are never added to the backup.

Publication retires prior slots for one UID, remaps simple series keys in the transaction, updates occurrences by original identity and invalidates coverage. Notes, audio and links keep their own records. A portable copy retains only the original and new recurrence keys for a retime and discards active authority. An authorized period read with matching UID, resource hash and operation proof reuses the original UUIDs after reauthorization. Restoring even an older copy retains local receipts, rotates credentials and disables redispatch. After reauthorization the same source can settle a PUT by proof only. Normal reads repopulate the restored projection. A restored hard DELETE cannot be confirmed from a missing object alone.

## Commits and interruption

SQLite uses foreign keys, WAL and FULL synchronization. Each migration and its `user_version` change share a transaction. First launch prepares a new database under a temporary name. Existing libraries pass version, table layout, `quick_check` and foreign key checks before upgrade. An empty file, an unknown schema or a missing database beside managed media stops opening. Preserve the whole directory including WAL and SHM if opening fails. Resolve access or lock problems and use Retry. Never delete the WAL as a repair step.

[Migration 19](../src-tauri/migrations/019_workspace_preferences.sql) adds an optional startup workspace preference without rewriting workspaces, theme, language or note data. The store accepts an existing workspace UUID through the typed `defaultWorkspace` mutation. The preference is a soft reference so an absent or invalid value can fall back to the original workspace without blocking access to the rest of the library. Successful deletion clears a matching preference in the same transaction. Workspace ownership and protection still use the original workspace identity. Backups from schema 19 onward include the preference. Restoring an older backup clears the live preference and uses the original workspace from that backup.

On open, Plumb compares the FTS rows with live titles and bodies and rebuilds divergent rows transactionally. The first snapshot of a workspace checks tags and wiki targets using the application's Markdown parsers. Repairs use the source revision and leave note bytes, timestamps and history untouched. These checks do not reconstruct damaged primary records.

In the ordinary rich editor the serialization timer is 220 ms. Autosave waits for 180 ms of quiet with a 500 ms deadline from the first emitted change. These timers schedule work. A busy renderer, composition, a pending write, slow disk or errors can extend the time to COMMIT indefinitely. An acknowledged SQLite commit survives process termination on a functioning filesystem. A renderer receipt is never required to make a committed transaction durable. A missing save receipt triggers a read-back check against the intended next revision, text, bindings and supplied checklist. A conflict keeps the edit available.

After a revision or task epoch rejection the editor compares a fresh read with the attempted base. A confirmed conflict pauses writes and navigation. The comparison reads both versions again on confirmation, including the draft, wiki bindings and task epoch. A changed comparison requires another choice. Keeping the draft uses the regular revision-checked save and current planning for surviving UUIDs. Keeping the stored text checkpoints the stored version at revision R, archives the rejected draft and bindings at R+1, and advances the live revision to R+2 in one immediate transaction. It never publishes the rejected draft to search or tasks. History stores text and bindings, not a second checklist. If the record disappeared, explicit recovery saves a separate note. Repeating recovery of the same draft uses the same copy UUID. Changing the text after a failed attempt allocates a new one.

When keeping a draft with wiki bindings, the editor reads a fresh workspace tree and sends its change token with the save. Only occurrences retaining the original UUID and target text are eligible for path repair. The current catalogue includes the chosen title, and the draft supplies the alias, occurrence order and surrounding text. The same resulting Markdown drives checklist reconciliation, reference projections and the editor after commit. SQLite checks the tree token inside the write transaction alongside the revision and task epoch. A stale choice leaves the draft available for another comparison. History keeps the original bytes.

The WebView profile keeps independent title and Markdown buffers keyed by workspace and note. Acknowledgement or reversion clears only a matching copy UUID. Startup also reads the older single buffer per workspace, skips already committed copies and offers remaining drafts one at a time. Startup offers a separate note for divergent text and asks before discarding it. A copy has a stable new ID. Task planning metadata, wiki bindings, history and media bytes are outside this buffer. It is excluded from backups. Profile deletion, quota limits or termination before serialization or profile persistence can lose unconfirmed edits. See the [storage audit](storage-audit.md) for measurements.

## Workspace names

The native workspace mutation compares trimmed, NFKC-normalized lowercase keys within the write transaction. The forms preflight the same rule and handle an authoritative conflict. Existing UUIDs, names and the schema 28 exact-name constraint stay intact. Previously valid collisions remain readable on upgrade and restore. Renaming to a free key resolves the conflict without rewriting any other workspace.

## Managed storage and cleanup

An attachment can have a valid catalogue entry, a measurable length and **no authority for deletion**. [Migration 11](../src-tauri/migrations/011_attachment_integrity.sql) intentionally leaves the SHA-256 field null for earlier imports. The opening snapshot and subsequent scans validate the identifier, managed name, kind and size, and validate the digest format when present. A regular file of the recorded length contributes to media usage, including the per-workspace, shared or unassigned bucket, even without a digest. A missing file, length mismatch or malformed entry still prevents a complete report and cleanup.

An unreferenced row with a null digest stays unassigned. It cannot enter the opening set of eligible files or a later proposal. Other eligible files remain removable. Cleanup requires the same catalogue entry and a matching digest of the opened file, even when size and modification time match. Recovery rejects a marker without a digest before touching held files. Inspection and cleanup never backfill hashes. The separate [backup and restore contract](#files-and-backups) establishes a baseline for a copied file only. After restart that copy can qualify under the ordinary checks. Its baseline says nothing about damage before copying.

Settings reads logical file lengths and the available capacity of the library volume independently. The [native inspection](../src-tauri/src/store/storage.rs) counts the database, WAL, SHM and rollback journal, managed media, recovery markers and other root files. Chat blobs are part of SQLite. The app creates backups in a user-selected destination outside the managed library. There is no automatic backup directory to scan. An unknown measurement remains unknown. File lengths do not predict the change in physical free space on a compressed or sparse volume.

The media breakdown partitions bytes between one workspace, several workspaces and an unassigned remainder. Unassigned data can include retained files and staging. Only registered media with verified identity and content can be proposed for cleanup. The renderer cannot supply a path or a list of files. The preview lists total eligible bytes and the next batch of up to 96 files to bound open file handles. Each batch needs a fresh review and confirmation. A temporary single-use proposal expires after two minutes or a new analysis. The native confirmation defaults to keeping the files. A cancelled operation does no removal.

- The opening snapshot excludes referenced assets. New and accessed media are protected for the session. After restore a fresh process is required. Unconfirmed editor text or imports veto cleanup in the app.
- A [reference scan](../src-tauri/src/store/storage/references.rs) includes notes in every area, days, templates, Trash, versions, linked meeting materials, Chat and other stored records. Ambiguous references keep the file. Unregistered files and files without verifiable digests are never purged as loose files.
- During removal the store excludes writers, transfers and active recording/import work. It rechecks metadata, digest, references and file safety. A private recovery marker precedes removal of the catalogue entry. A second write transaction checks again before unlink. Recovery can restore a catalogue entry when verified bytes remain. It does not replay a delete. An unreadable marker blocks further cleanup. Successful results distinguish removed logical bytes, skipped files and errors.
- A fresh analysis is needed after a failure or interruption. Cleanup never vacuums retained history, empties Trash or modifies existing backups. It provides no guarantee of forensic erasure.

## Transfer snapshots

The [portable ZIP](transfer.md) uses a read transaction for the selected notes and media catalogue. It keeps stable managed media IDs and verifies the actual copy against available digests. Normal edits after the read cannot replace the selected text. Missing or changed managed media fail the export before publication. A portable import keeps the schema 27 transaction and receipt. Confirmed Journal appends must preserve the exact stored prefix and prior wiki bindings. Separators apply only after nonblank text. The stage uses generated filenames and the Downloads publisher uses private markers. Cancellation never sweeps unrelated files.

Transfer IPC uses separate temporary files for metadata, source text and rewritten text. These files are closed by the OS on process exit. The importer validates contiguous byte ranges and binds the text digest to the operation receipt before acknowledgement. They are outside the backup payload. Receipt checks and decoding the pending commit share the store lock. A timeout cannot race a commit already decoding its request. For new notes, inserting the final text fires the FTS insert trigger once and avoids a full scan for each placeholder update. Nonblank new records start at revision 1 with the same empty version 0 as a first save. Binding validation and reference projection run after assigning identities. Schema 28 carries optional source dates through the same receipt and backup operations.

## Files and backups

Schema 11 adds `attachments.sha256`. Imports flush a private temporary file, rename it and verify the published bytes before recording the attachment. A multi-file selection or drop publishes its rows in one transaction. Intentional independent imports have distinct IDs. Reading or exporting an attachment checks the managed name, file type, length and available digest. Existing pre-11 rows have no original digest. Backing them up records a baseline in the snapshot. Restoring legacy media establishes a baseline from the supplied bytes. Earlier same-length damage cannot be identified without a trusted comparison file.

Normalized audio uses the same durable staging and recovery as portable imports.
The staging file remains beside the library until its verified media hard link
and attachment row are committed. Startup removes a matching orphan link from
an interrupted publication when no attachment row exists. A failed replacement
keeps the previous immutable attachment and Markdown reference.

### Editor audio recording

Rust owns one active draft. `begin_recording` accepts `webm`, `m4a` or `ogg`
as `extension` and returns a UUID. The renderer sends `append_recording` a raw
binary frame with the 36-byte ASCII UUID, a 4-byte little-endian sequence number
starting at zero, and 1 byte to 8 MiB of compressed audio. The renderer waits
for each append before sending the next one and limits the pending queue,
including its current chunk, to 8 MiB. The recorder targets about 64 kbit/s,
one timeslice per second, and three hours of captured audio excluding pauses.

The disk spool is an OS-managed temporary file in the library volume. Rust
acknowledges a chunk after writing and syncing it. It records the confirmed
length under the same lock as the sequence number. A gap, rejected chunk or
write failure for the active draft seals the sequence. A partial write cannot
extend the confirmed prefix, even if truncation fails. The disk spool holds up
to 128 MiB. If it cannot be opened, the draft uses up to 16 MiB of Rust memory.
These drafts belong to the running application and are excluded from backups.
A forced process exit releases the spool without automatically reopening the draft.

`save_recording`, `download_recording` and `discard_recording` take the draft
`id`. Save uses the bounded, offline audio pipeline to recover complete audio
packets from the confirmed prefix. Save counts decoded samples and accepts
at most 10,801 seconds of source audio. For AAC-LC in MP4 it uses the selected
track duration when the decoded count differs by at most 1,024 samples plus
1 ms of final packet padding. Save returns `too_large` above the allowed
duration and keeps the draft available for explicit download. Download
recovers a playable prefix even for overlong audio. The encoding pass uses
decoded sample time and stops at 10,799.950 seconds to leave room for AAC
padding within the three-hour limit. The pipeline verifies a seekable AAC-LC
M4A before publishing it through the ordinary attachment stage. If the prefix
contains no playable samples, the command returns `audio_invalid`. A successful
repeat save returns the existing attachment. The draft stays available after
save, including after a publication error. The download dialog returns
`false` on cancellation. Recovery writes its output on the selected volume,
so downloads can succeed on a different volume when the library volume is
full. If a surviving partial write left extra bytes, or the draft is in RAM,
download also stages its input on the selected volume. Downloads use a
temporary output and replace the selected file only after validation and sync.
Discard drops the temporary input and leaves published attachments intact.

The native tests use synthetic tones. Set `PLUMB_TEST_RECORDING_ENCODER` to an
absolute path to a full FFmpeg executable with lavfi and libopus. Set
`PLUMB_TEST_MEDIA_BIN` to the directory containing the bundled Plumb decoder
sidecars for the target OS. Run
`npm run rust:test -- --lib recording_recovers_playable_webm_mp4_and_ogg_prefixes -- --ignored --test-threads=1`
and
`npm run rust:test -- --lib recording_retries_publication_and_discard_preserves_attachments -- --ignored --test-threads=1`.
To verify the three-hour boundary with exact-length and late-packet Opus
inputs, run
`npm run rust:test -- --lib recording_recovers_at_and_beyond_three_hours -- --ignored --test-threads=1 --nocapture`.
To check acceptance at 10,801 seconds, rejection above that limit and
download after rejection, run
`npm run rust:test -- --lib recording_save_enforces_one_second_tail_and_download_recovers -- --ignored --test-threads=1 --nocapture`.
For NTFS and APFS, set `PLUMB_TEST_SMALL_VOLUME` to an absolute, empty
mount directory on a dedicated local 8–128 MiB test volume, and set
`PLUMB_TEST_RECORDING_OUTPUT_VOLUME` to an absolute writable directory on a
different disposable volume. Use
`npm run rust:test -- --lib recording_exhausted_volume_downloads_and_retries -- --ignored --test-threads=1 --nocapture`.
The probe must encounter real `StorageFull` and the test checks the downloaded
signal before releasing the pressure and retrying library publication.

Version history lists up to 50 revision summaries at a time in descending revision order. Selecting a version reads its saved title, canonical Markdown and local wiki bindings. Restoring a different snapshot creates a new revision and keeps the previous version available. A wiki binding stores the target note ID for an occurrence of `[[...]]`. Renaming a target updates those occurrences in active notes and journal entries in its workspace. SQLite commits the title, link edits, affected history checkpoints and index updates together. Tree changes use the same snapshot token, source revision checks and UTF-8 byte patches. The store scopes permitted target UUIDs to the affected subtree or note. Multiple edits to a source share one checkpoint. A stale plan is rebuilt from current library data. An invalid patch or destination rolls back the transaction. An unambiguous title can replace an old path. Duplicate titles use the folder path where possible. Date-shaped filenames use a folder path or a root .md suffix. A root duplicate or two files with the same path can still require the private binding. The original source Markdown stays in history. Occurrences bound to other notes and bytes outside the edited links are preserved.

**Create backup** waits for the current editor and writes a private partial folder under the selected folder. Plumb verifies the SQLite snapshot, copies every registered file from its inventory, checks the bytes and publishes the folder by rename. Keep `plumb.sqlite3`, `plumb.sha256` and `media/` together inside `Plumb-<id>`. Checksums detect accidental changes. They provide no authentication against an attacker who can replace the backup.

**Restore backup** replaces the library after confirmation and an editor flush. Make a separate backup first. Restore checks schema 2 through the current migration (28). Versions 2 and 3 start with empty wiki bindings. Schema 11 and later require both the database checksum and every media digest. Older backups lack these checks. A partial directory or SQLite sidecars indicate a potentially unfinished snapshot. Restore checks a private copy, stages plain tables and validates relationships and files before the replacement transaction commits. A verified file that conflicts with damaged local bytes can use a digest-qualified filename under the same ID. Existing files are retained. Before COMMIT a crash leaves the previous database, afterwards it leaves the replacement even if the UI received no response. Reopen to check which library is active before retrying.

Before publishing a backup or committing replacement rows, Plumb checks UTF-8 text, workspace IDs against the router's UUID rules, entity IDs, journal dates, recurrence slots and event intervals as well as relational constraints. Structurally valid SQLite files can still fail these checks.

Allow space for the database copy, transaction and incoming files. An interruption can leave private partial files and unreferenced media. Plumb does not automatically reclaim media, including files used only by history or trash.

Storage inherits the operating system account’s filesystem permissions. Its SQLite file, attachments and backups are readable as local files by that account.

## Device credentials

The native vault handles AI keys and selection metadata, subscription URLs,
calendar credentials and private calendar locators. macOS uses Keychain.
On Windows, existing Credential Manager entries stay in Credential Manager.
For a new entry the [Windows adapter](../src-tauri/src/ai/windows_credentials.rs)
tries Credential Manager first. Only if the write returns Win32 error 8
and the entry is confirmed absent before and after the call does it use
[Windows Data Protection](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)
under the current user. Access denial and failed replacement of an existing
credential do not authorize a new storage location.

The protected bytes use a single binary value under
`HKCU\Software\Plumb\ProtectedCredentials\v1`. Its opaque name binds the
library-specific service and logical entry. Decryption also requires the
matching value type. Subsequent replacements and deletion use the same
location. A conflict between the two stores or an unreadable value blocks
use of the credential. Plumb does not store a plaintext copy or include
the registry values in library backups. Windows account access still matters.
Other programs running as the same user may be able to decrypt these values.
No key material is sent to the WebView.

## AI connections and note revisions

AI starts disconnected. The [device credential store](#device-credentials) uses a service name containing a digest of the resolved app data path. The text selection and the two independent credentials have separate entries. These are per OS user and app data location, shared across workspaces. Moving to a different directory uses a different namespace. A disabled selection leaves both keys intact. Delete removes only the selected entry. A failed vault access blocks the affected cloud connection without blocking the library or local speech recognition. Saving a key does not test it.

Only the newly entered password passes from the form to native code. The form clears it after a successful write. Stored secrets are never read back into the WebView, SQLite, the draft buffer or Plumb backups. Restoring a library in place leaves the device connection unchanged. OS account access, credential synchronization, process memory and OS crash dumps remain subject to system policy. Removing a local entry does not revoke a key at its issuer.

Streaming and diff review use transient plugin state. The live document stays at the source until an explicit acceptance. Selection edits before submission use transaction mapping. The final candidate is parsed separately. The editor restores task IDs and wiki targets by ordered occurrence and rejects changes that would alter protected tasks, media or links. A conflicting source invalidates acceptance. External replacement retires the active operation. Navigation and editor teardown abort delivery. Accepted edits and undo flow through the normal Markdown listener, recovery buffer, checklist reconciliation, revision and task epoch checks, history and SQLite transaction. A text correction can change the label of one existing task per proposal. Task shape, attributes, links and ordering stay protected during preview and individual hunk acceptance.

## Audio checkpoints and application receipts

[Schema 29](../src-tauri/migrations/029_transcription.sql) rebuilds the two
audio tables inside the upgrade transaction. It retains existing jobs, stages,
superseded summaries, indexes and note triggers. Only transcription can use
`TINYASR`. Summary jobs keep their own text provider and ticket. A direct Chat
transcript belongs to its original file and is deleted with that file. It
does not create an assistant reply. Older backups have no direct Chat job rows.

Speech preferences and the [optional model](architecture.md#local-speech-package)
are device resources in the application's local data directory
(`%LOCALAPPDATA%\app.plumb.desktop` on Windows and
`~/Library/Application Support/app.plumb.desktop` on macOS). They are outside
the managed media directory and the backup payload. Model installation stages
files beside the destination. After interruption, Plumb discards incomplete
staging and waits for an explicit retry. Removing the model leaves notes,
attachments, saved transcripts and API keys intact. Install it again on a
new machine to resume local processing. Transcripts and partial results are
readable library data and travel in backups.

Schema 12 is additive. Upgrade leaves Markdown, attachments, revisions and task metadata untouched. Old backups restore with empty audio tables. Both tables participate in the verified database snapshot and transactional replacement. Transcripts, partial text and summaries are sensitive plaintext in the local library and its backups. Dictation blobs and API keys are excluded. The connection version is a random identifier rotated by native settings changes. It conveys no access to the vault.

The partial unique indexes admit one transcript per attachment UUID and one current summary per attachment, note and occurrence UUID. In schema 13 a new summary requires an explicit start against the exact run ticket of a ready or applied result. The transaction retires the previous summary and keeps its result and receipt. Previous ready results become copy-only. Another click with the old ticket cannot purchase a second run. Reapplying an existing result only uses the insertion path. Separate imports have independent identities. A note move that preserves its ID retains the target. Trashing blocks new sends. Permanently deleting a note removes its summary jobs and their stages. Shared transcripts follow the managed attachment lifetime. The application stores no derivative audio files.

A cloud `sending` row represents possible provider admission. On startup it becomes `uncertain`. Interrupted local recognition can pause without any repeat-spend prompt. A successful part write and its transition back to `queued` commit together. The final summary goes directly from `sending` to `ready`. A restore rotates unfinished tickets and requires explicit repeat-spend consent for unfinished cloud inference, even if the backup predates submission. Restored ready summaries require manual application. Cancellation invalidates the run, including any late response. Only explicitly reset failed or paused work can discard unfinished stages. An uncertain operation cannot be reset to evade consent.

Both Markdown parsers check the proposed insertion before the editor changes. The application claim changes the run ticket and marks the result for manual review if interrupted. The normal note write verifies the revision, task epoch and exact insertion in the current Markdown. SQLite commits the note change, projections, revision history and `applied` receipt together. A lost acknowledgement permits exact read-back or replay. A stale claim cannot insert again. An ordinary Markdown edit during unresolved application changes the recovery action to copy only, including after a lost response. A later Undo or user edit never rearms automatic insertion. After a conflict check the saved result in the audio block. If the source was removed, the original note offers a separate copy action for its saved summary.

## Chat storage and recovery

[Migration 13](../src-tauri/migrations/013_chat.sql) adds six strict tables. Conversations belong to the library across workspace switches. The first accepted prompt creates the title, user turn and attempt in one transaction. Whitespace is collapsed and the title is limited to 200 UTF-16 units without splitting a character. There is no title inference. History uses case-insensitive title substring search, newest first. Composer drafts are serialized separately from prompt history and cleared on acceptance only when the text still matches.

One accepted turn may have several explicit attempts. A unique index allows only one completed answer per turn. Before each external submission SQLite records a unique run and step pair. A completed answer and its final receipt commit together. On startup and backup replacement an unfinished attempt becomes interrupted and an outstanding submission becomes unknown. Neither transition schedules network work. Local Stop retires delivery and cannot undo a provider charge.

Backup includes plaintext history, sources and drafts. Keep backup directories private. The credential vault and temporary dictation audio are outside the database. Restoring a pre-13 backup supplies an empty Chat with web search off and preserves version 12 audio jobs as current. Restoring a newer snapshot keeps the current device connection. Conversation deletion cascades to prompts, attempts, sources and receipts. Saved notes are independent documents and survive deletion. Earlier backups retain their own copies.

[Migration 14](../src-tauri/migrations/014_chat_context.sql) adds conversation scope and run context. It copies existing receipts into the expanded step constraint inside the migration transaction. A conversation without a scope starts from the active workspace. Existing FTS triggers and open-time repair continue to own the search projection. Moves, archive changes, calendar associations and wiki links are read from live tables. No migration rewrites note bodies or generates chunks at startup.

[Migration 15](../src-tauri/migrations/015_chat_actions.sql) adds policy, authority and proposal tables. One proposal UUID identifies the operation. SHA-256 covers the native plan, including preview and baseline. A manual destination edit also rotates a nonce. Only the exact ready revision within 30 minutes can be applied. CHECK reads current status even after a lost revision acknowledgement. The six independent proposals allowed per response each have a 1 MB plan ceiling. Payloads, previous content and metadata are sensitive plaintext, included in backups. They are never diagnostic logs.

The same transaction commits the final run, receipts, proposals and authorized Auto writes. Per-action savepoints preserve independent successes. Ask writes and Undo have their own transactions. A manual receipt can include digests of the changed read results observed inside the commit. Other proposals in the same response can recognize these exact results. This never updates the original proposal or its target revision. Independent task and card operations check their own preimages and affected board columns even if another row on a discovery page changes. A discovery exception cannot authorize a different change to shared evidence. The native domain uses CreateNote, ChecklistChange, SaveNote, Kanban and TrashNote. Revision, task epoch, live placement and relevant source checks protect writes. Text edits preserve existing bound tasks, wiki occurrences and managed media. A conflicting or unsupported edit requires a new proposal. An automatically applied action records a postimage digest covering all touched records. Undo compares that digest before producing an inverse, writes its own UUID, and trashes a newly created record when safe. Intervening changes block the inverse. No partial application is resumed after restart. A committed result is readable without repeating the mutation. Deleting the conversation removes proposals and undo receipts. The resulting library records remain.

Restore stages both generations of Chat tables when present. Earlier snapshots start with no corresponding grants or proposals. The interruption rules above apply to every paid step. Restored Ready proposals never auto-run on open.

### Chat file storage

[Migration 16](../src-tauri/migrations/016_chat_files.sql) is additive. Originals and generated downloads are SQLite BLOBs in the managed library. This keeps them outside the editor asset protocol and lets the existing online backup, transaction rollback and foreign key cascades cover both metadata and bytes. Large recordings increase database and temporary snapshot sizes. Chat files, partial transcripts and evidence are sensitive plaintext. Deletion removes the accessible rows. It does not securely erase free pages, filesystem history or earlier backups.

A null owner denotes the home draft. Conversation drafts use their own owner. Draft files share a 24-hour expiry anchored to the first file. Opening the library and accessing drafts reclaim expired rows independently of draft text. A processing ticket must still match when the worker publishes. Interrupted local processing allows explicit retry. The original OS path is never stored. A successful send adopts the exact ordered keys in the transaction that creates the user turn. For the legacy nonempty prompt constraint a single blank represents an empty file-only turn and is decoded at the history boundary. A retry uses the same turn. Generated files belong to an answer attempt and cannot be inputs to document tools.

The registry checks byte count, original SHA-256, extractor schema and derived SHA-256. A media proof also pins the digest of the portion returned by the tool. The immutable revision of a new proposal includes the proof digest. A missing proof or changed input blocks dependent actions. The original conversation still shows the historical answer. A summary reserves the confirmed transcript before text generation so a later failure can expose downloads. Short fallback files are removed atomically on successful publication. Backup and restore verify the file registry, snapshot bindings and completed stage digests. Older backups restore with empty file tables. Restore and restart retire active tickets and mark outstanding submissions unknown. Service credentials remain in the OS vault. Conversation deletion cascades to all its files and checkpoints. Independent saved notes and the files selected outside Plumb remain untouched.

### Chat continuation and search preference

[Migration 18](../src-tauri/migrations/018_chat_continuation.sql) adds three strict tables. Restoring a pre-18 backup leaves these tables empty. It preserves the previous search setting and all text-only receipts. The blocked marker follows its run on deletion. Dismissing the introduction neither enables search nor issues a request.

The native writer checks the active media stage, original conversation, draft identities, versions and limits in the transaction that appends the instruction. A text-only turn reading earlier media can acquire its first snapshot here. Replaying a receipt requires the same ordered file versions. Failed admission leaves the draft available. Restore validates each file against the same turn and extraction version. The backup test checks 69 strict tables through schema 26, including an empty device credential inventory.

### Library memory

[Migration 17](../src-tauri/migrations/017_memory.sql) starts a library with memory enabled and empty. There is no extraction on upgrade. WORK stores a workspace UUID, up to 2,000 characters, verified actor, subject, deadline and status fields of up to 300 characters each, and up to 12 canonical dependencies. The stable UUID, revision and timestamps belong to the fact. A preference stores a closed value in a unique length, language or format group. Deleting a conversation does not remove independent facts. Deleting a workspace cascades its work facts.

The native worker serializes settings, admission, local reads and mutations through the library store. A random state token protects changes against a concurrent edit. Toggle, clear and forget advance the generation. The run that commits a forget moves to the new generation. A fresh request may use memory after enabling it. An old authorization cannot be replayed into the new generation. Stop prevents new writes. A fact and its SUCCEEDED receipt commit together. PENDING without a committed effect becomes FAILED on recovery. A missing reply can be UNKNOWN to the caller. Checking a settings UUID that has not arrived fences the late command. Checking a chat receipt is limited to its conversation. Stopped, failed and interrupted runs reconstruct compact operation feedback from receipts.

Search entries are maintained by SQLite triggers and repaired from the facts on open. Forget removes the selected fact, versions, origins and search row. Clear applies this across all workspaces and preferences without changing the switch. Receipts contain technical IDs, hashes and outcomes. Suppression checks message and source hashes. WORK also checks normalized content hashes scoped to the workspace, including previous versions. A new explicit request can authorize saving again. A new user preference is checked against the current user message and generation. Historical content markers for closed preference values do not veto a new request. Old origin hashes and restore tombstones remain in place. A separate library and fact ID tombstone allows restore to distinguish siblings from the same message. The hashes provide equality checks and can be vulnerable to guessing.

Backups include the ordinary memory tables and Chat proofs. Restore builds the search projection locally. Pre-17 copies have no facts. Replacement stages local tombstones before deleting any rows and merges them into the replacement. Even an older snapshot without facts receives a new generation if the library or state token changed. This prevents a pending pre-deletion prompt from gaining fresh write authority on retry. Restore removes known deleted identities and disables restored memory when a snapshot containing facts cannot be matched to the live library and state token. The settings row explains that enabling it may admit previously deleted information. Clear is available while it is off. A different device without the local markers cannot reconstruct the deletion history. Treat the backup as private and restore only a trusted copy.

Logical deletion cannot erase previous backups, SQLite free pages, WAL remnants, filesystem history, earlier provider submissions, or text copied into independent records. Original user messages, historical replies, saved notes and original documents remain readable. Only source IDs and revisions persist in memory citation metadata. Opening a citation resolves the text from current live data.
