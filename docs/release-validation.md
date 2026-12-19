# Plumb 0.1.0 validation

| Area | Coverage |
| --- | --- |
| Windows x64 | Built a release NSIS EXE with the offline WebView2 x64 runtime. Verified the Microsoft signature of the embedded runtime and matched the installed binary to the NSIS payload. |
| Installed app | Exercised account-free startup, rich and source editing, note autosave and history, smart folders, journal, image preview, local audio loading, file cards, tasks/boards, a local event, light/dark theme, language switching, IPC validation, native window close and restart persistence. The WebView2 smoke run blocked external DNS resolution and observed no external HTTP requests from the page. |
| Local storage | Rust tests cover a schema upgrade, journal uniqueness, FTS, optimistic revision checks, trash/restore, repeated opening of the database, workspace boundaries, attachment backup and database restoration. |
| Frontend | 96 tests cover transferred editor and Markdown functionality, task parsing and recurrence, immediate capture of a rich edit, local autosave and ICS import with recurrence and time zones. TypeScript, Rust formatting and Clippy are checked separately from the tests. |
| Standalone source | Exported the staged project into a separate directory, then installed from the npm cache, built the frontend and ran a locked offline Cargo check. |
| macOS | The app/DMG build configuration and universal build instructions are present. This Windows environment cannot build or run the macOS packages. Validation on both Apple Silicon and Intel is pending. |

The Windows machine already had the system WebView2 runtime. Installing on a clean Windows image with no runtime, switching off the OS network adapter, recording from a physical microphone, dragging a real file from Explorer/Finder, and running all native dialogs still need platform acceptance checks.

## v1 scope

- Notes, journal, workspaces, folders, text/tag smart filters, search, archive, templates, trash and version history are local workflows.
- The Crepe-derived Markdown editor includes CommonMark, GFM, the inherited marker, callout and checklist behavior, wiki links, tags and managed media. Wiki links resolve by title or journal date. Historical cloud media requires the actual files to be imported locally.
- Task boards have local cards, four statuses and simple repeat schedules. Embedded Markdown checklist items remain in their notes.
- Meetings have local calendars, a month grid, a daily agenda and optional note links. ICS import materializes recurring events up to two years ahead, with safety bounds on unusually large or dense files. It does not subscribe to the source file.
- Native media support is subject to OS codec and microphone permissions. Local backups include referenced and retained media. Automatic pruning of unreferenced assets is deferred.
- Registration, cloud or external calendar connections, collaboration, public sharing, billing, ads, telemetry, AI, transcription and sync are outside this release.
- Plumb remains a local Git repository. The owner’s open-source license decision and public distribution signing are pending.
