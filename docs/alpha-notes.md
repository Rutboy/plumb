# Plumb 0.15.0 · alpha

[Plumb 0.15.0 — Alpha](https://github.com/Rutboy/plumb/releases/tag/v0.15.0) is a test release for Windows x64 and macOS 13+ on Apple Silicon and Intel. Notes, Journal, tasks, local meetings and backups work offline without an account.

## Changes since 0.9.0

The Meetings port from KakDela is complete. [The comparison and remaining manual tests](meetings-parity.md) cover 42 scenarios. Compatibility with live services still needs testing.

- **Plan your week.** Switch between day, week, month and agenda, search meetings and choose a time zone. Drag to move or resize a meeting. Change one occurrence or a series, keep exceptions and stop a local repeat. Show one calendar in several workspaces.
- **Keep materials with the meeting.** Open meetings from the Journal. Link several notes, create a note in your preferred meeting folder or record audio into a new or linked note. Disconnecting a calendar preserves your notes and recordings.
- **Import an ICS file offline.** Preview the file before confirming. Plumb checks for duplicates on repeat imports and preserves time zones, recurrence rules and exceptions. Imported meetings are local. You can stop or explicitly replace an imported schedule. Moved and cancelled occurrences are retained. Plumb rejects ambiguous replacements when two occurrences would share a single daily slot.
- **Subscribe by link.** In Meetings, use **+** in the connected calendars section to preview an HTTPS iCalendar feed. Pick a color and workspaces. Subscriptions refresh automatically while Plumb is open. Their meetings are read-only.
- **Connect calendars.** In **Settings → Meetings**, connect Yandex Calendar with an app password or another CalDAV service over HTTPS. Select the calendars to sync. Plumb refreshes nearby periods automatically while open and requests more distant dates as you browse. During temporary outages you can read saved meetings. Check the coverage warning and last successful refresh before relying on availability.
- **Write to a calendar.** Where the server grants the relevant rights and Plumb can verify the change, create, edit, move, resize or delete a meeting in Meetings. Edit a supported series or move or cancel a single occurrence. Changes with guests may send notifications. If another client edited the event, review the server version and your draft. If a response was lost, check the result before retrying.
- **Choose a startup workspace.** Set a default workspace in Settings to open directly into it on the next launch.

## Calendar privacy and Chat

Chat treats file imports as local meetings and excludes subscription events. **Use meetings in Chat** starts off for each Yandex or CalDAV connection. Upgrading grants no access. Review the selected calendars before enabling it. Newly selected calendars need renewed permission. Deselecting a calendar narrows access immediately. Reconnecting or restoring a backup requires fresh permission.

Chat can search already downloaded occurrences by source and time and reports incomplete coverage. It cannot sync calendars or change external events. Linked notes follow normal workspace access rules. Sending a request can share relevant content with your selected AI provider and incur charges. Revoking access cannot recall data already sent.

## Before installing or upgrading

1. Use a separate test profile and sample data. Save changes, choose **Settings → Storage → Create backup**, keep the entire generated folder in a private location and quit Plumb.
2. Follow the [download and checksum instructions](../README.md#download-and-install--скачать-и-установить). Install over the previous Windows version or replace Plumb in **Applications** on macOS. Updates are manual.
3. On first open, Plumb migrates existing libraries to SQLite schema 26, including schema 18 from [0.9.0](https://github.com/Rutboy/plumb/releases/tag/v0.9.0). Check all workspaces, notes, tasks, calendars, Chat history, memory and media. Keep the original backup. An older app needs a compatible copy of its library.
4. [Restoring a backup](storage.md) replaces the entire active library. Keep its database, checksum and media together. Re-enter subscription links and reconnect accounts to resume sync. Review memory settings after restoring.

## Known limitations

- Live Yandex, Yandex 360 and independent CalDAV services, full subscription refresh and recovery, and some system credential store scenarios still need manual acceptance. Use authorized test calendars only. Calendar credentials and subscription links depend on the OS credential store.
- One active Yandex account and one other CalDAV account are supported. Complex external series with exceptions or additional dates cannot be moved as a whole. Series splitting, invitation management and RSVP are unavailable. Server permissions or missing version information can limit a meeting to viewing and local materials.
- This alpha still needs hands-on checks on Windows and macOS, including real microphones, browser downloads, OS prompts, macOS 13 and Windows without WebView2. Windows packages are unsigned. The universal Mac app uses an ad-hoc signature without Developer ID or Apple notarization. SmartScreen or Gatekeeper may intervene. See [release validation](release-validation.md).
- Calendar sync does not sync your entire library across devices. Protect local files and backups with OS access controls. Plumb does not automatically purge unused media. An interruption before a save can lose recent edits. Recovery can offer surviving text but cannot recover unsaved metadata or media.

[Report a bug](https://github.com/Rutboy/plumb/issues/new/choose) with your version, operating system and a synthetic example. For vulnerabilities, use [private reporting](https://github.com/Rutboy/plumb/security/advisories/new). Source is available under AGPL-3.0-only.
