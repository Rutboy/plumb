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

Keep the KakDela layout, including journal/YYYY/MM/YYYY-MM-DD.md, notes/ and global images/, audio/, files/number/name. Multi-space packages use spaces/name/ before journal and notes. Distinguish the physical source path from the display tree. Use plumb.json version 1 for original titles, dates, folder paths, areas and wiki destinations indexed by portable path. File contents stay readable without it. Preserve identity by allocating all destination IDs before rewriting active links. Explicit Markdown links use relative paths on disk.

KakDela's lib/export.ts writes shared resources outside spaces and emits empty directory entries. docs/import.md describes a single destination. Plumb maps the actual space roots and creates folders only for accepted regular notes. As the reference does not record database IDs, archive flags or task scheduling, these cannot be inferred. Restore a backup to recover a whole Plumb library.
## Using Storage

In Settings → Storage choose Import notes. Choose one folder, one ZIP or a set of files. For loose files, include their assets in the selection. Plumb never searches the surrounding disk. Only UTF-8 .md, .markdown and .txt are note sources. An exact YYYY-MM-DD basename is a civil Journal date. Invalid dates are skipped. Existing days keep their IDs, prior versions and task metadata. TXT loses one leading BOM and converts CRLF and CR to LF. Markdown preserves line endings and BOM. Blank inputs are skipped, except intentional blank notes in a Plumb archive. An empty incoming day never appends. A whitespace-only existing day keeps its prefix. Otherwise new text follows a blank line, three hyphens and another blank line. Multiple inputs follow ascending source path order. Other duplicate titles remain separate. Only paths of accepted regular notes create folders. Matching ordinary folders are reused. A collision with a saved search stops the transaction.

Review each workspace before choosing Import. The first source defaults to the current workspace and others start excluded. Select an existing workspace or create one. Sharing a destination requires confirmation. The startup workspace is unchanged. Check the report for rejected notes and unresolved resources. Referenced local assets are copied once per source path. An unresolved local image can remain an unavailable link. No remote resources, transcription or summaries are requested. An escaped wiki token, including one escaped by the KakDela media exporter, stays literal. A suffix such as “ (2)” in a KakDela filename is part of the imported title. The ZIP does not identify an earlier title.

Relative links resolve within the selection. Split on a literal # before percent decoding so %23 is part of the name. A resolved note opens at the document level. A warning records the original fragment because the local router has no heading navigation. External and same-page links stay unchanged. A missing or ambiguous wiki destination never falls back to the first local match. KakDela's lib/images/markdown.ts serializes the whole tree when changing managed image URLs. Both literal and previously active wiki examples can yield the same escaped text. The importer leaves it intact and reports possible lost links in prose, outside code. Six examples in tests/fixtures/kakdela.zip demonstrate this ambiguity.

The result counts accepted sources separately from created notes and changed days. Several sources can extend a single day. Media counts refer to unique staged IDs. Unused assets, unsupported inputs, damaged or oversized assets, missing references, skipped notes and link warnings have separate reasons. Repeated occurrences may share one displayed explanation. The result appears after the commit receipt, or immediately for a no-op. After an interrupted reply only the commit status and folder count persist in SQLite. A new selection has a new operation ID.

Export notes selects every workspace initially. The ZIP contains current Journal entries, regular notes, Archive, Templates and referenced media. Trash, revisions, private task metadata, keys, settings, Chat and calendars are excluded. Use a backup for full recovery. ZIP, PDF and individual Markdown exports go to Downloads with collision suffixes. Single Markdown keeps the canonical internal references. A portable ZIP uses relative links and original media bytes.

## Format and recovery

The root plumb.json has version 1. Its spaces map pairs each directory slug with a display name, using the empty key for a single space. The notes map uses complete ZIP paths as keys. Values include title, nullable day, area, folder name array and wiki tuples of active occurrence ordinal, destination path or null and original target text. The names map restores media display names. This is placement and link metadata only. UUIDs are allocated locally. Consumers can ignore the manifest and open the Markdown directly. Archive and template paths use archive/ and templates/. Folder metadata does not carry board columns or empty directories.

The main window receives scoped commands, never a renderer-supplied filesystem path. Native code rejects unsafe segments, absolute paths, reparse points, special files, encrypted entries, overlapping entries and NFC/case collisions. It streams through the ZIP reader to EOF for size and CRC verification. Archive names never become extraction paths. M4A uses the existing streaming decoder without inference. The WebView decodes selected images before importing them. File attachments under files/number/name stay opaque even when they contain text.

### Limits and integrity

One selection produces one ZIP. Markdown, relative paths and plumb.json v1 remain readable by other tools. Earlier Plumb and KakDela ZIPs need no conversion. New ZIPs have the ASCII archive comment plumb-stored-v1. This selects the parser. All input remains untrusted.

| Budget | Ordinary imports | Stored Plumb ZIP |
| --- | --- | --- |
| ZIP size and expanded bytes, separately | 256 MiB | 64 GiB |
| Entries including index and directories | 1,000 | 32,000 files, no directory entries |
| Central directory | 4 MiB | 40 MiB |
| Text per note / combined | 512 KiB / 16 MiB | 16 MiB / 96 MiB |
| Manifest | 4 MiB | 16 MiB, required |
| Audio and numbered files | 120 MiB and 64 MiB | Within archive budget |
| Images and other loose assets | 32 MiB | 32 MiB |

The stored profile rejects compression and unequal stored and expanded sizes. It accepts the writer's single-disk ZIP64 layout with a fixed footer. Entry counts and directory sizes are checked before opening the archive. Paths have at most 1,024 UTF-8 bytes, 255 per component and 64 levels. Large media use 128 KiB copy buffers. SHA-256 covers the bytes actually copied. M4A decoding has a separate time budget. ZIP publication requires the expected byte counts and available digests to match.

The finite archive budget bounds temporary disk use. The count, index and text budgets bound parsing and path maps. Images retain the decoder input ceiling. The selected SQLite snapshot includes up to 32,000 live records and 96 MiB of Markdown. Text and metadata are still materialized for whole-library link planning. A transfer session uses at most 192 MiB of encoded JSON per message and IPC chunks of at most 1 MiB of payload. Escaping, rewritten paths, projections, ZIP headers and the index also consume budgets. An oversized note, image or library can still block a full export.

A preview stages files under generated names. Until the UI accepts the preview its session owns these files. Cancel, failed delivery or close releases temporary data. The UI shows processed notes and bytes copied. Cancellation is cooperative during preparation. Final publication cannot be cancelled. A single SQLite transaction covers creations, history, projections, attachment registration and a receipt. The filesystem must support hard links within the library. On failure the transaction rolls back and published files are removed. A surviving stage identifies possible uncommitted publications for cleanup on reopen. A private marker identifies interrupted Downloads output. Repeated requests for an operation acknowledge the same digest or reject a changed payload. After a lost reply check the previous receipt in Import notes. A fresh selection deliberately creates a new import and can append the same text again.

### Local PDF

The note menu freezes the live editor presentation and title before waiting for a save. A detached view lays out A4 content using local theme and WebView metrics. The PDF writer embeds static regular and bold Inter fonts, a Unicode character map, visible text operators, vector outlines, local illustrations and HTTP(S) link annotations. Unsupported glyph runs use the system fallback as small images with ActualText. Their selection depends on the viewer. Audio and file blocks become labels. There is no print dialog, remote fetch, script evaluation, or fallback to an older note. PDF creation limits layout to 150,000 fragments and has a 71 MiB object budget before base64 encoding.

WebView2 printing would need an isolated printable document and Windows callbacks. A separate WKWebView implementation would need its own pagination, link and file publication tests. Sharing the current presentation and a small lazy-loaded writer avoids another browser runtime or platform-specific print jobs. This targets visible content, selection and navigation. It does not reproduce Chromium's tagged accessibility tree.

## Manual acceptance

1. On Windows and macOS use disposable profiles with networking off. Repeat in Russian and English, light and dark, at 1180×780 and 680×520. Record OS, WebView version, application SHA, filenames and screenshots. Test keyboard navigation, Escape, focus return and system picker cancellation.
2. Open Settings → Storage → Import notes. Use the native file chooser for tests/fixtures/kakdela.zip, created by calling KakDela writeNotesArchive on synthetic spaces with an in-memory storage adapter and image/audio resolvers. Map both sources separately. Check six regular notes, two days, four folders and one shared WebP and M4A. Play the silent recording and check that time advances. Check the startup preference.
3. Drop tests/fixtures/transfer-media.zip in the same workspace. Expect one new regular note, one extended day, five images, two different same.txt files, one invalid date and warnings for damaged and missing pictures. Download each file and compare bytes. Repeat in a folder with decomposed Unicode, repeated titles, a reference image and an Obsidian embed. Drop a file in the editor separately and check the usual attachment behavior.
4. Schedule a recurring task on a matching day, append again and reopen. Check identity, history, planning, task IDs and original media. Try a stale revision, a truncated archive, a parent escape, read-only media and insufficient space. Cancel during preparation. Kill the disposable process before and after commit. Reopen, inspect the receipt, check one append at most and check that no unregistered files remain.
5. Export all and then one workspace. Include two same-title targets, a regular date title, Archive, Templates, Trash, aliased wiki links, code and explicit cross-workspace links. Check the archive with an independent ZIP reader. Import into a new profile and compare file hashes, folder paths, dates, bindings and text after replacing generated identifiers. Confirm no secrets or unreferenced media are included.
6. In a long note with tables, images, mixed scripts, links, lists and code, type an end marker and immediately choose Export → PDF. Switch notes while saving. Inspect every page in an independent viewer for the original title, final marker, uncut content and absence of editor controls. Repeat for Journal, dark theme and repeated filenames. Check backup creation, restore and the previous stage's desktop protocol.
