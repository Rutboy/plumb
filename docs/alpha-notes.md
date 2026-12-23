# Plumb 0.2.7 · published alpha

Plumb is a local desktop workspace for Markdown notes, a daily journal, tasks and meetings. Start writing without an account. Work in English or Russian, with a light, dark or system theme.

- Organize notes with folders, boards, workspaces, tags and wiki links. Use history and trash to recover earlier work.
- Plan and repeat tasks from your notes. View meetings in a calendar or agenda, import ICS files and link notes.
- Attach local files, images and audio. Create and restore a whole-library backup from **Settings → Storage**.
- This build includes editor and workspace fixes, stronger checks on local files and backups, and faster navigation in large libraries.
- Since 0.2.6, restoring a library and discarding unsaved text or recordings require explicit confirmation in Plumb.
- In 0.2.7, choosing or dropping another file after an audio save error also requires confirmation. Cancel, close the picker or fail to import the replacement and you can still retry the original recording. A late confirmation cannot replace an already recovered draft.

## Before testing

Use a separate test profile and sample data. If upgrading, close Plumb after saving and keep a complete backup elsewhere. Install the new package manually. There is no automatic updater or cloud sync.

## Known limitations

- An interruption before a save completes can lose recent typing. A recovery prompt can offer a separate copy of surviving text. It cannot recover unsaved metadata or media.
- Restoring replaces the whole library. Keep the database, checksum and media directory together. Local files and backups rely on OS access controls. Plumb does not automatically purge unused media.
- ICS import creates local events. It does not keep an external calendar in sync. Recording and playback depend on OS permissions and codecs.
- Long-session WebView2 memory, lower-memory systems and platform-specific integration still need validation. See [release checks](https://github.com/Rutboy/plumb/blob/main/docs/release-validation.md) for the candidate's scope.
- The published Windows installer is unsigned. The macOS 0.2.7 APP lacks a complete bundle signature and notarization, and Gatekeeper can block launch. See [downloads and installation](../README.md#download-and-install--скачать-и-установить).

[Report a bug](https://github.com/Rutboy/plumb/issues/new/choose) with your version, operating system and a synthetic example. For vulnerabilities, use [private reporting](https://github.com/Rutboy/plumb/security/advisories/new). Source is available under AGPL-3.0-only.
