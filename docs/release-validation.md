# Plumb 0.2.6 · public alpha candidate

Pre-packaging review on 21 December 2026. **Hold publication on all three targets.** This is a snapshot of the checks available before building the candidate. Keep the final run ID, source ZIP comment, package hashes and installed-test results together with the artifacts. A later build bearing the same version needs its own record.

The clean starting revision was [ee23159](https://github.com/Rutboy/plumb/commit/ee23159db97e05f165aa2a25ef4a3dbf5149750d). Its [push CI](https://github.com/Rutboy/plumb/actions/runs/50795577932) succeeded. The first [0.2.5 package run](https://github.com/Rutboy/plumb/actions/runs/50866296218) passed, but that candidate is **withdrawn**. Vite development settings now load only through the development command. The executable check found the old embedded loopback URL and passed after the configuration split. No runtime connection to Vite was demonstrated.

## Why 0.2.6

The desktop dialog plugin supplies an asynchronous `window.confirm`. A promise was treated as approval before the restricted IPC call failed. A Windows recovery regression reproduced the missing confirmation and permission error. The earlier backup harness had supplied its own affirmative answer. On Mac the automation expecting a confirmation also failed. Tests of SQLite integrity alone cannot detect this problem.

Plumb now uses its shared alert dialog for replacing a library and discarding unsaved text or audio. A rejected or dismissed prompt keeps the draft. The editor vetoes a destructive transaction while awaiting an answer and checks the source document again before replay. A foreground image insertion cannot be cancelled by a truthy promise. The [version decision](versioning.md) is PATCH, 0.2.5 → 0.2.6. No permission, dependency version, storage format or schema changed.

The reference at KakDela `3352679a0c42151764ebebb6d788dff994d4bc78` uses synchronous browser confirmations in `lib/client/editor-audio.ts` and `lib/editor/kakdela-editor/image-upload-navigation.ts`. Plumb uses `src/local-audio.ts`, the corresponding editor guards under `src/lib/editor/kakdela-editor/` and `src/confirm-action.tsx` with the alert controls used by `src/components/space-settings-dialog.tsx`. See [the migration map](migration.md).

## 0.2.6 local checks

The Windows recovery test failed on the old executable with an ACL rejection and no confirmation. With 0.2.6 it showed the alert, cancelled discard, verified the pending text, saved a separate copy and checked the next launch. The main smoke checked the Russian restore warning, initial focus on Cancel and Escape back to Settings. The standard WebView2 smoke, Markdown exports, synthetic recording, storage crash and timing probes passed in an isolated optimized build. The first edit appeared in SQLite after 454 ms. The audio and image suites passed 84 focused tests, including delayed consent, a changed document and two protected audio blocks. Recheck the actual restore and its cancellation on the installed packages without replacing the confirmation function.

TypeScript, formatting and lint, the frontend build, agent checks, 11 version tests, the 0.2.6 version check, license inventory, rustfmt, Clippy, 47 standard Rust tests and workspace smoke passed. Vitest passed 988/988 with profiles after the restore tests were changed to click the actual confirmation controls. The five recovery tests include explicit cancellation and acceptance. The installed checks must be matched by commit, never inferred from this baseline.

## Baseline evidence on 0.2.5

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
2. On disposable Windows systems install the NSIS package with and without WebView2, offline and as a standard user. Check shortcuts, second launch, non-ASCII and spaced paths, 100/125/150% display scaling and ordinary uninstall/reinstall without choosing data removal. Verify updates from 0.2.5 and 0.2.3 (schema 10), then reinstall the same version.
3. Exercise the [installed checklist](build.md#installed-product-checks). Compare the database and attachment bytes across updates. Test rejected and successful restore, current and cached workspaces, history, trash, media, preferences, close and restart. Keep crash tests on synthetic libraries only.
4. Repeat the two-hour 1,000-note workload with no persistent CDP attachment and external process counters. The [previous profile](performance-audit.md) showed +49.14 MiB private bytes over the second half with CDP, including +0.54 MiB JS heap. Stable DOM counts and a short detached control do not resolve this signal. Profile retained allocations if growth repeats. Review a lower-memory PC separately.
5. On each Mac architecture install from DMG, launch, verify local saves, editing, shortcuts, Finder drops, dialogs, recording/playback, close, reopen and upgrade. Record each result independently of Windows.
6. Obtain owner-approved signing identities and timestamp the Windows package. Sign the Mac app with Developer ID, notarize and staple the distribution, verify trust and repeat installation on clean machines. Recompute final hashes after signing. Get the owner's publication decision.

See the [draft release notes](alpha-notes.md), [editor](editor-audit.md), [workspace](workspace-audit.md), [storage](storage-audit.md) and [performance](performance-audit.md) audits for context. The earlier audits describe their own builds.
