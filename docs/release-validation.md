# Plumb 0.1.1 validation

| Area | Coverage |
| --- | --- |
| Windows app | The 0.1.1 desktop smoke uses a release build with an isolated data directory. It exercises opening today's journal, creating the entry only on the first write, note editing and restart persistence, file cards, image and audio playback, synthetic microphone recording, task lists and boards, meetings, settings and native close. The test WebView rejects external HTTP(S) through a loopback proxy and CDP interception. |
| Local storage | 7 Rust tests cover schema upgrade, journal uniqueness, FTS, optimistic revisions, trash/restore, workspace boundaries, attachment backup, prior-schema restore, recurring task completion and editing/reimporting ICS occurrences. |
| Frontend | 100 tests cover the editor and Markdown, task dates and recurrence, immediate capture of a rich edit, autosave, live editor localization, calendar navigation and ICS import. TypeScript, Rust formatting and Clippy are checked separately. |
| Standalone source | Exported the staged project into a separate directory, then installed from the npm cache, built the frontend and ran a locked offline Cargo check. |

## Desktop builds and installers

| Check | Status |
| --- | --- |
| Windows x64 build | Confirmed in CI. |
| Windows NSIS EXE | Confirmed in CI. The EXE includes the offline WebView2 runtime. |
| Universal macOS build | Confirmed in CI for Apple Silicon and Intel. |
| macOS APP and DMG | Both generated in CI. |
| macOS installation and full runtime acceptance | Pending on Apple Silicon and Intel. |
| Public release signing and notarization | Pending. |

The [0.1.1 installer run](https://github.com/Rutboy/plumb/actions/runs/50541499407) built the Windows and macOS packages. The Windows installer and installed payload were also exercised locally on 0.1.0.

The Windows machine already had the system WebView2 runtime. A clean Windows image without WebView2, an OS-level disconnect, recording from a physical microphone, dragging a real file from Explorer/Finder, and all native dialogs still need platform acceptance checks.

## Acceptance checklist

| Criterion | Status |
| --- | --- |
| Independent local Plumb repository | Local Git, project lockfiles and independent source build. |
| KakDela source preserved | The reference checkout remains at the reviewed revision with a clean worktree. |
| Tauri 2 and Rust local kernel | Implemented with typed IPC and SQLite. |
| Account-free, offline startup | Covered on Windows with external HTTP(S) denied for the test WebView. |
| Main KakDela offline scenarios | Core workflows are available. Embedded checklist scheduling and several calendar workflows remain below source parity. |
| Local data survives restart | Covered by native storage and installed Windows tests. |
| Attachments and media | Installed smoke covers files, images, local playback and synthetic recording. Platform interaction checks remain. |
| Cloud backend independence | Static frontend assets, local IPC and filesystem-backed attachments. |
| Familiar KakDela interface | Uses the production desktop layout and KakDela visual references for the rail, notes context, journal editor, task list, meetings time grid and settings dialog. Notes opens on today's journal. Boards remain available within Tasks. |
| English and Russian localization | App UI catalogs and runtime switching are in place, including editor menus and notifications. OS controls follow the system language. Full manual coverage on both platforms is pending. |
| Windows and macOS builds | CI built the Windows EXE and universal macOS APP and DMG. Installed-app validation on macOS is pending. |
| Future mobile support | Storage and frontend logic are separate from desktop adapters. Mobile pickers and media integration still need implementation and device tests. |
| Tests and current documentation | Test results, architecture, build instructions and migration scope are documented. |
| Local Git history | Implementation and acceptance changes are recorded locally. |

## v1 scope

- Notes, journal, workspaces, folders, text/tag smart filters, search, archive, templates, trash and version history are local workflows.
- The Crepe-derived Markdown editor includes CommonMark, GFM, the inherited marker, callout and checklist behavior, wiki links, tags and managed media. Wiki links resolve by title or journal date. Historical cloud media requires the actual files to be imported locally.
- Task boards have local cards, four statuses, due-date filters and journal reminders. Repetition retains its original calendar anchor. Embedded Markdown checklist items remain in their notes and can be toggled from Tasks. They do not have their own schedule.
- Meetings have day, week and month views and one optional note link per event. ICS import materializes recurring events up to two years ahead, with safety bounds on unusually large or dense files. Imported occurrences can be edited locally. Recurring meeting authoring, time-grid drag/resize and multiple note links per meeting remain below source parity.
- Native media support is subject to OS codec and microphone permissions. Local backups include referenced and retained media. Automatic pruning of unreferenced assets is deferred.
- Registration, cloud or external calendar connections, collaboration, public sharing, billing, ads, telemetry, AI, transcription and sync are outside this release.
- Plumb source is licensed under [AGPL-3.0-only](../LICENSE). Public distribution signing is pending.
