# Moving notes

## Interaction design

Plumb 0.16.0 started at 59a2a1c6c655ffee4cc1b34ff12f170b2c845f0b and KakDela at 3352679a0c42151764ebebb6d788dff994d4bc78. Both working trees were clean.

```text
Settings / Storage                 Note / Export >
  Import notes    Export notes       Markdown
  Backups                            PDF
    Create backup    Restore

Import notes                       Import notes
┌ Drop files or a folder ─────┐     Found 8 · 2 journal days
│ MD · Markdown · TXT · ZIP   │     Personal  [Current workspace ▾]
└─────────────────────────────┘     Study     [New workspace     ▾]
[Choose files] [Choose folder]                [Study             ]
                                    1 existing day will be extended
                                    [ ] Confirm merge (shared destination)
                   [Cancel]                      [Cancel] [Import]

Checking files… → Mapping → Preparing 3/8 → Saving… → Imported with warnings
  Notes · days created / extended · folders · images / audio / files
  Skipped · source path and reason per issue                    [Done]

Export notes
  [x] Personal    [x] Study
  Includes Archive and Templates. Use backups for full recovery.
                    [Cancel] [Export ZIP] → Preparing… → Saved in Downloads
```

Reuse the settings group, dialog, select and button primitives. Stack rows in compact windows, scroll long lists and keep keyboard focus inside the modal. Allow cancellation before publishing. Retain the selection on failure. A new import starts a fresh operation. Choosing a directory never changes startup preferences.

## Package design

Keep the KakDela layout, including journal/YYYY/MM/YYYY-MM-DD.md, notes/ and global images/, audio/, files/number/name. Multi-space packages use spaces/name/ before journal and notes. Distinguish the physical source path from the display tree. Use the versioned plumb.json index for original titles, dates, folder paths, areas and wiki destinations indexed by portable path. File contents stay readable without it. Preserve identity by allocating all destination IDs before rewriting active links. Explicit Markdown links use relative paths on disk.

KakDela's lib/export.ts writes shared resources outside spaces and emits empty directory entries. docs/import.md describes a single destination. Plumb maps the actual space roots and creates folders only for accepted regular notes. As the reference does not record database IDs, archive flags or task scheduling, these cannot be inferred. Restore a backup to recover a whole Plumb library.
## Using Storage

In Settings → Storage choose Import notes. Choose one folder, one ZIP or a set of files. For loose files, include their assets in the selection. Plumb never searches the surrounding disk. Only UTF-8 .md, .markdown and .txt are note sources. An exact YYYY-MM-DD basename is a civil Journal date. Invalid dates are skipped. Existing days keep their IDs, prior versions and task metadata. TXT loses one leading BOM and converts CRLF and CR to LF. Markdown preserves line endings and BOM. Blank inputs are skipped, except intentional blank notes in a Plumb archive. An empty incoming day never appends. A whitespace-only existing day keeps its prefix. Otherwise new text follows a blank line, three hyphens and another blank line. Multiple inputs follow ascending source path order. Other duplicate titles remain separate. Only paths of accepted regular notes create folders. Newly created branches with more than 1,000 imported notes start collapsed to keep the workspace responsive. Existing expansion preferences stay unchanged. Matching ordinary folders are reused. A collision with a saved search stops the transaction.

Review each workspace before choosing Import. The first source defaults to the current workspace and others start excluded. Select an existing workspace or create one. Sharing a destination requires confirmation. The startup workspace is unchanged. Check the report for rejected notes and unresolved resources. Referenced local assets are copied once per source path. An unresolved local image can remain an unavailable link. No remote resources, transcription or summaries are requested. An escaped wiki token, including one escaped by the KakDela media exporter, stays literal. A suffix such as “ (2)” in a KakDela filename is part of the imported title. The ZIP does not identify an earlier title.

Relative links resolve within the selection. Split on a literal # before percent decoding so %23 is part of the name. A resolved note opens at the document level. A warning records the original fragment because the local router has no heading navigation. External and same-page links stay unchanged. A missing or ambiguous wiki destination never falls back to the first local match. KakDela's lib/images/markdown.ts serializes the whole tree when changing managed image URLs. Both literal and previously active wiki examples can yield the same escaped text. The importer leaves it intact and reports possible lost links in prose, outside code. Six examples in tests/fixtures/kakdela.zip demonstrate this ambiguity.

The result counts accepted sources separately from created notes and changed days. Several sources can extend a single day. Media counts refer to unique staged IDs. Unused assets, unsupported inputs, damaged or oversized assets, missing references, skipped notes and link warnings have separate reasons. Repeated occurrences may share one displayed explanation. The result appears after the commit receipt, or immediately for a no-op. After an interrupted reply only the commit status and folder count persist in SQLite. A new selection has a new operation ID.

Export notes selects every workspace initially. The ZIP contains current Journal entries, regular notes, Archive, Templates and referenced media. Trash, revisions, private task metadata, keys, settings, Chat and calendars are excluded. Use a backup for full recovery. ZIP, PDF and individual Markdown exports go to Downloads with collision suffixes. Single Markdown keeps the canonical internal references. A portable ZIP uses relative links and original media bytes.

## Format and recovery

Current exports use plumb.json version 2. Import also reads version 1. Its spaces map pairs each directory slug with a display name, using the empty key for a single space. The notes map uses complete ZIP paths as keys. Values include title, nullable day, area, folder name array and wiki tuples of active occurrence ordinal, destination path or null and original target text. The names map restores media display names. The index also preserves known source dates. UUIDs are allocated locally. Consumers can ignore the manifest and open the Markdown directly. Archive and template paths use archive/ and templates/. Folder metadata does not carry board columns or empty directories.

The main window receives scoped commands, never a renderer-supplied filesystem path. Native code rejects unsafe segments, absolute paths, reparse points, special files, encrypted entries, overlapping entries and NFC/case collisions. It streams through the ZIP reader to EOF for size and CRC verification. Archive names never become extraction paths. M4A uses the existing streaming decoder without inference. Plumb checks selected image headers before requesting a preview. File attachments under files/number/name stay opaque even when they contain text.

The optional `createdAt` and `modifiedAt` fields of an ordinary note in the v2 index carry its original creation and last edit instants as UTC strings with millisecond precision, for example `2026-03-08T08:00:00.000Z`. The [writer and reader](../src/lib/transfer.ts) omit unknowns. The [native import](../src-tauri/src/store/transfer.rs) validates each field separately, including the calendar date. Missing or malformed values, earlier Plumb ZIPs without these fields, plain Markdown and KakDela ZIPs without source metadata leave the respective date unknown. The note text, UUID allocation, wiki remapping and Journal conflict rules are unchanged. The local import write time stays separate. See [storage](storage.md#ordinary-note-dates).

### Limits and integrity

One selection produces one ZIP. To restore it, choose the complete ZIP in Import notes, include every desired workspace and review the destinations. Excluding a source can leave links unresolved. Open Markdown directly in another editor for a readable copy. Use a current Plumb build to interpret the v2 index. Prior Plumb and supported KakDela ZIPs need no conversion.

| Budget | Ordinary imports | Stored v1 reader | Stored v2 writer and reader |
| --- | --- | --- | --- |
| ZIP size and expanded bytes | 256 MiB each | 64 GiB each | Single-disk ZIP64, storage and filesystem capacity |
| Entries including metadata | 1,000 | 32,000 | Actual directory and memory budget |
| Central directory | 4 MiB | 40 MiB | Validated offsets, entry count and memory budget |
| Text per note / combined | 512 KiB / 16 MiB | 16 MiB / 96 MiB | SQLite and WebView string limits, working memory |
| Manifest | 4 MiB | 16 MiB | Writer groups 256 records per page |
| Audio and numbered files | 120 MiB and 64 MiB | Within archive budget | Original streams, independent audio validation |
| Images | 32 MiB | 32 MiB | Streamed originals, separate preview policy |

The comment plumb-stored-v2 selects a strict parser. Both stored profiles reject compression, unequal compressed and expanded lengths, directory entries and unsupported ZIP64 layouts. Before the ZIP library allocates an index, v2 checks the directory ends at the footer, has room for every entry, fits the physical file and uses 46 to 1,152 bytes per record on average. Physical paths allow at most 1,024 UTF-8 bytes, 255 per component and 64 directory levels. When a physical note path would be too long the writer allocates a unique shorter one in the same area. V1 restores up to 64 logical folders. V2 stores logical labels separately and checks the memory needed for deep ancestor lists. It does not preserve empty folders or board configuration.

The writer allocates all paths before rewriting references. The first page is plumb.json, followed by plumb/1.json, plumb/2.json and so on. Merge each page's spaces, notes and names maps, rejecting duplicate keys, missing pages or inconsistent note counts. The last member plumb.sha256 contains a lowercase SHA-256 hex digest. For each preceding member in central directory order feed the UTF-8 path length, path bytes, original byte length and lowercase ASCII SHA-256 of the bytes into that hash. Both lengths are unsigned 64-bit little-endian. This detects incomplete or changed members even with recomputed ZIP CRCs. It does not authenticate the producer. Continue to treat all contents as untrusted.

A read transaction captures a catalogue of identities, placements and attachment checksums plus a separate temporary file of raw UTF-8 note bodies. The editor resolves links using the entire catalogue. It requests up to 1 MiB of text at a time, processes one source note or merged Journal destination at a time and sends the projected text back to another temporary file. The v2 importer stages note bytes separately, reads only the bodies needed by the selection and checks the byte ranges before committing. A single import receipt binds the request and its exact body bytes. There is no 192 MiB JSON packet or combined Markdown limit for v2. Both directions still require temporary disk space under the library, including space for original and rewritten text. Downloads also needs space for the completed ZIP.

Before publishing, Plumb uses the same ZIP32/ZIP64 footer parser as the reader. Both require the actual central directory bytes plus 1,024 bytes per member (including the seal), all index pages and the **largest** Markdown member to fit together, regardless of entry order. Streamed media bytes do not enter this sum. The session allowance is one eighth of available physical RAM on Windows or one sixteenth of installed RAM on macOS, with a 96 MiB fallback when detection fails. This is an admission rule, not a process RSS ceiling.

The exporter also runs the import planner on the projected UTF-8 ranges for a clean library, with one distinct destination per source and unchanged names. It measures expanded links, individual restored bodies, deep folder chains, total projected spool size and the serialized commit packet including tags, names and bindings. The packet and each restored document must independently fit the allowance. Import preview and submission start separate sessions. Both need comparable resources. Renaming workspaces, combining sources or appending to existing days changes the cost. During a merge Plumb counts UTF-8 bytes including existing text and separators before appending. A rejected operation publishes no partial ZIP or database change.

On a budget error retry Export ZIP in the same dialog. The retry shortens physical note paths while retaining titles, logical folders, aliases and destinations in the index. Keep linked workspaces together. If even the compact selection exceeds available resources, free memory and retry. For a full move to a larger machine use a verified backup, restore in an **empty disposable profile** there and export the complete selection there. Restore replaces that profile. A backup includes private application state and must never be distributed as the portable ZIP. Disk space, SQLite, WebView string limits, the full catalogue, largest merged day and memory to open the destination workspace still matter.

Native copies use a 128 KiB buffer and verify original sizes and available catalogue digests. Shared originals are copied once per managed ID. Before decoding images, the WebView reads small header ranges for PNG, GIF, JPEG, BMP, WebP and AVIF. It avoids previews above 32,768 pixels on either axis or 67,108,864 pixels in total. Files admitted by each input profile keep their originals and report this preview restriction, including in v1 ZIPs. For images above 32 MiB, the report indicates deferred decoding. The editor loads the managed original on demand. A matching digest does not establish that the image will decode. Smaller images are also checked in the WebView before commit. A WebView decode failure on a sealed v2 original produces a preview warning. The editor checks that the loaded surface can produce a pixel where ImageBitmap is available. This cannot detect every visual defect. It stops a failed or stalled preview (30 seconds) and offers the managed original for download. Re-export preserves its bytes. Ordinary imports can report and skip damaged items. Missing or changed originals, CRC and seal mismatches, invalid media signatures, image/audio fragments shorter than 20 bytes and failed M4A validation remain errors for the strict package. A signature-only image or recording from an editor drop must be recovered separately or via backup before replacing it. Tiny nonempty opaque files are allowed.

A preview stages files under generated names. Until the UI accepts the preview its session owns these files. Cancel, failed delivery or close releases temporary data. The UI shows processed notes and bytes copied. Cancellation is cooperative during preparation. Final publication cannot be cancelled. A single SQLite transaction covers creations, history, projections, attachment registration and a receipt. The filesystem must support hard links within the library. On failure the transaction rolls back and published files are removed. A surviving stage identifies possible uncommitted publications for cleanup on reopen. A private marker identifies interrupted Downloads output. Repeated requests for an operation acknowledge the same digest or reject a changed payload. After a lost reply check the previous receipt in Import notes. A fresh selection deliberately creates a new import and can append the same text again.

### Local PDF

The note menu freezes the live editor presentation and title before waiting for a save. A detached view lays out A4 content using local theme and WebView metrics. The PDF writer embeds static regular and bold Inter fonts, a Unicode character map, visible text operators, vector outlines, local illustrations and URI annotations for HTTP, HTTPS, mailto and tel. Credentials, control characters, file paths and executable schemes are rejected. Glyphs missing from Inter use small system-rendered images with ActualText. Invisible text operators give PDFium positions for selection and a ToUnicode mapping per scalar, including UTF-16 surrogate pairs. The two-byte CID space is finite. ActualText remains available when the map cannot cover a run. MuPDF search and Chrome copy passed for 漢 and 😀 in the Windows fixture. This does not establish support for all scripts, grapheme sequences or viewers. Audio and file blocks become labels. There is no print dialog, remote fetch, script evaluation, or fallback to an older note. PDF creation limits layout to 150,000 fragments and has a 71 MiB object budget before base64 encoding.

WebView2 printing would need an isolated printable document and Windows callbacks. A separate WKWebView implementation would need its own pagination, link and file publication tests. Sharing the current presentation and a small lazy-loaded writer avoids another browser runtime or platform-specific print jobs. This targets visible content, selection and navigation. It does not reproduce Chromium's tagged accessibility tree.

## Manual acceptance

The [automated transfer record](build.md#automated-transfer-acceptance) covers Windows stage acceptance. Keep these cases for regression tests and the remaining macOS release checks. For disk pressure, release space, close a failed preview to discard its staged files and select the source again after confirming that the import did not commit. The warning mentions free space together with paths and pending saves. The native volume tests distinguish storage exhaustion from other I/O failures.

1. On Windows and macOS use disposable profiles with networking off. Repeat in Russian and English, light and dark, at 1180×780 and 680×520. Record OS, WebView version, application SHA, filenames and screenshots. Test keyboard navigation, Escape, focus return and system picker cancellation.
2. Open Settings → Storage → Import notes. Use the native file chooser for tests/fixtures/kakdela.zip, created by calling KakDela writeNotesArchive on synthetic spaces with an in-memory storage adapter and image/audio resolvers. Map both sources separately. Check six regular notes, two days, four folders and one shared WebP and M4A. Play the silent recording and check that time advances. Check the startup preference.
3. Drop tests/fixtures/transfer-media.zip in the same workspace. Expect one new regular note, one extended day, five images, two different same.txt files, one invalid date and warnings for damaged and missing pictures. Download each file and compare bytes. Repeat in a folder with decomposed Unicode, repeated titles, a reference image and an Obsidian embed. Drop a file in the editor separately and check the usual attachment behavior.
4. Schedule a recurring task on a matching day, append again and reopen. Check identity, history, planning, task IDs and original media. Try a stale revision, a truncated archive, a parent escape, read-only media and insufficient space. Cancel during preparation. Kill the disposable process before and after commit. Reopen, inspect the receipt, check one append at most and check that no unregistered files remain.
5. Export all and then one workspace. Include two same-title targets, a regular date title, Archive, Templates, Trash, aliased wiki links, code and explicit cross-workspace links. Check the archive with an independent ZIP reader. Import into a new profile and compare file hashes, folder paths, dates, bindings and text after replacing generated identifiers. Confirm no secrets or unreferenced media are included.
6. In a long note with tables, images, mixed scripts, links, lists and code, type an end marker and immediately choose Export → PDF. Switch notes while saving. Inspect every page in an independent viewer for the original title, final marker, uncut content and absence of editor controls. Repeat for Journal, dark theme and repeated filenames. Check backup creation, restore and the previous stage's desktop protocol.
