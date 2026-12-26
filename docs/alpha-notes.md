# Plumb 0.9.0 · alpha

Plumb is a local desktop workspace for Markdown notes, a daily journal, tasks and meetings. Start writing without an account. Work in English or Russian, with a light, dark or system theme.

- Organize notes with folders, boards, workspaces, tags and wiki links. Use history and trash to recover earlier work.
- Plan and repeat tasks from your notes. View meetings in a calendar or agenda, import ICS files and link notes.
- Attach local files, images and audio. Create and restore a whole-library backup from **Settings → Storage**.
- Earlier updates included editor and workspace fixes, stronger checks on local files and backups, and faster navigation in large libraries.
- Since 0.2.6, restoring a library and discarding unsaved text or recordings require explicit confirmation in Plumb.
- In 0.2.7, choosing or dropping another file after an audio save error also requires confirmation. Cancel, close the picker or fail to import the replacement and you can still retry the original recording. A late confirmation cannot replace an already recovered draft.

## Changes since 0.2.9

- **Chat and editor AI.** Connect OpenAI or OpenRouter in **Settings → AI**. Use Chat for conversations, voice prompts, workspace search and proposed changes. Review editor suggestions before applying them. Chat can prepare documents and spreadsheets locally and continue from attached audio or video.
- **Local history and memory.** Chat history, drafts, saved replies and library memory are stored alongside your notes in the local SQLite library. Review, disable or clear memory in Settings. Provider credentials live in the operating system's credential store.
- **Provider and search controls.** AI requests use the provider you select. Requests may send the text, files, audio or relevant workspace context needed for that operation. Web search is optional and asks for permission. AI features require internet access and provider requests may incur charges. Core notes, tasks, meetings and backups work offline.
- **Library upgrade.** The app brings existing libraries to SQLite schema 18 on opening. Save your changes, create a complete backup in **Settings → Storage**, and quit Plumb before running the new Windows installer or replacing the app in **Applications** on macOS. Check your library after reopening.
- **Document processing.** The embedded document extractor uses the updated ZIP library with upstream security fixes.

## Changes in 0.2.9

[Plumb 0.2.9](https://github.com/Rutboy/plumb/releases/tag/v0.2.9) fixes a first-launch block caused by an incomplete macOS bundle signature. The universal app now has an ad-hoc signature with the microphone entitlement on both Apple Silicon and Intel. This restores the permission prompt when you start recording. The 0.2.8 draft was never published.

## Before testing

Use a separate test profile and sample data. If upgrading, close Plumb after saving and keep a complete backup elsewhere. Install the new package manually. There is no automatic updater or cloud sync.

## Known limitations

- An interruption before a save completes can lose recent typing. A recovery prompt can offer a separate copy of surviving text. It cannot recover unsaved metadata or media.
- Restoring replaces the whole library. Keep the database, checksum and media directory together. Local files and backups rely on OS access controls. Plumb does not automatically purge unused media.
- ICS import creates local events. It does not keep an external calendar in sync. Recording and playback depend on OS permissions and codecs.
- Long-session WebView2 memory, lower-memory systems and platform-specific integration still need validation. See [release checks](https://github.com/Rutboy/plumb/blob/main/docs/release-validation.md) for the scope of testing.
- The published Windows installer is unsigned. SmartScreen may warn on Windows. The macOS app has no Developer ID signature or Apple notarization. Gatekeeper can still block first launch. See [downloads and installation](../README.md#download-and-install--скачать-и-установить).

[Report a bug](https://github.com/Rutboy/plumb/issues/new/choose) with your version, operating system and a synthetic example. For vulnerabilities, use [private reporting](https://github.com/Rutboy/plumb/security/advisories/new). Source is available under AGPL-3.0-only.
