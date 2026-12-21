# Plumb 0.2.5 · public alpha candidate

Pre-packaging review on 21 December 2026. **Hold publication on all three targets.** This is a snapshot of the checks available before building the candidate. Keep the final run ID, source ZIP comment, package hashes and installed-test results together with the artifacts. A later build bearing the same version needs its own record.

The clean starting revision was [ee23159](https://github.com/Rutboy/plumb/commit/ee23159db97e05f165aa2a25ef4a3dbf5149750d). Its [push CI](https://github.com/Rutboy/plumb/actions/runs/50795577932) succeeded. The candidate keeps the same application logic, dependencies, storage schema 11 and production CSP. Vite development settings now load only through the development command. An executable scan detected the loopback URL in the old binary and passed after the configuration split. This was embedded configuration. No runtime connection to Vite was demonstrated. The [version decision](versioning.md) is NONE.

## Evidence at the packaging boundary

| Area | Evidence | Limits |
| --- | --- | --- |
| Windows x64 | Windows 11 build 26300, WebView2 159, 31.2 GiB. Separate optimized WebView2 runs with synthetic data | These smoke results use a separate ID and data directory. They cannot establish production install or upgrade safety |
| Frontend | TypeScript, lint, formatting, build, 983 Vitest tests including profiles, 11 version tests and license inventory passed locally | Large Vite chunk and jsdom navigation warnings remain |
| Native | Rustfmt, Clippy and 47 standard Rust tests passed locally | Includes real WAL interruption, schema upgrades, previous backups, invalid data, attachment damage, retry and rollback. Disk failure and power loss remain outside the test |
| Workspace | First journal, notes, folders, boards, task dates, meetings, ICS, navigation, compact windows, Russian and English, system/light/dark, saved preferences and restart | Synthetic fixtures and WebView sizing. Physical display scaling needs separate checks |
| Editor | System input, drag cancellation, move, undo/redo, export, attachments and synthetic audio in the Windows smoke | Recheck actual Explorer/Finder gestures, physical microphone, permission denial and codecs on target systems |
| Crash recovery | Confirmed edit visible after 455 ms. Conflict recovery and restart passed. At 100 ms the edit was absent, at 299 and 391 ms only the recovery buffer survived, at 499 and 749 ms SQLite held the edit | A single timing series gives no durability guarantee for unconfirmed text. See [storage](storage.md#commits-and-interruption) |
| Offline | Bundled assets, local IPC, restricted media scope, external WebView HTTP(S) denied by the harness. Explicit external links use the system browser | No blanket claim about OS or WebView traffic. Repeat with networking disconnected on a disposable machine |
| macOS | Existing universal build workflow verifies both architectures and the license files in APP and mounted DMG | Both Intel and Apple Silicon require installed-app acceptance. Native CI alone cannot establish WKWebView behavior |
| Distribution | Unsigned packaging workflow with a matching source archive, license comparison and SHA-256 manifest | Signing and notarization pending. Do not instruct users to bypass SmartScreen or Gatekeeper |

## Release gates

1. Run [installer CI](build.md#github-actions) on the candidate SHA. Check both ZIP comments, package versions, hashes, notices and personal path scan. Keep the exact packages tested. The Actions retention period is seven days.
2. On disposable Windows systems install the NSIS package with and without WebView2, offline and as a standard user. Check shortcuts, second launch, non-ASCII and spaced paths, 100/125/150% display scaling and ordinary uninstall/reinstall without choosing data removal. Verify updates from 0.2.4 and 0.2.3 (schema 10), then reinstall the same version.
3. Exercise the [installed checklist](build.md#installed-product-checks). Compare the database and attachment bytes across updates. Test rejected and successful restore, current and cached workspaces, history, trash, media, preferences, close and restart. Keep crash tests on synthetic libraries only.
4. Repeat the two-hour 1,000-note workload with no persistent CDP attachment and external process counters. The [previous profile](performance-audit.md) showed +49.14 MiB private bytes over the second half with CDP, including +0.54 MiB JS heap. Stable DOM counts and a short detached control do not resolve this signal. Profile retained allocations if growth repeats. Review a lower-memory PC separately.
5. On each Mac architecture install from DMG, launch, verify local saves, editing, shortcuts, Finder drops, dialogs, recording/playback, close, reopen and upgrade. Record each result independently of Windows.
6. Obtain owner-approved signing identities and timestamp the Windows package. Sign the Mac app with Developer ID, notarize and staple the distribution, verify trust and repeat installation on clean machines. Recompute final hashes after signing. Get the owner's publication decision.

See the [draft release notes](alpha-notes.md), [editor](editor-audit.md), [workspace](workspace-audit.md), [storage](storage-audit.md) and [performance](performance-audit.md) audits for context. The earlier audits describe their own builds.
