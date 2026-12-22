# Plumb

Plumb is a free, open-source desktop workspace for notes, tasks, meetings, and personal knowledge. It opens directly into your workspace. You can write, search, organize your library, and make backups offline without creating an account.

## What you can do

- Write Markdown notes or keep a daily journal with a rich editor, wiki links, tags, and attachments.
- Organize your library with workspaces, folders, templates, search, and smart filters. Recover earlier versions of notes or restore items from the trash.
- Switch a folder between list and Kanban views. Each card opens its original note.
- Schedule and repeat Markdown checklist items. Move journal tasks between days with their nested content.
- View meetings by day, week, month or agenda. Import ICS files and link notes to events.
- Keep your notes and settings in a local SQLite database. Attachments stay on your device, and you can back up and restore your library from Settings.

![A journal entry with a meeting and checklist in Plumb's Russian interface](docs/screenshots/journal.png)

![A week of meetings in the local calendar](docs/screenshots/meetings.png)

## Alpha status

Plumb 0.2.7 is an unsigned candidate for internal testing. It protects unsaved recordings when replacing audio after a failed save. The interface supports English and Russian. There is **no cloud sync**. See the [changes and limitations](docs/alpha-notes.md) and [release validation](docs/release-validation.md).

| Target | Package | Historical coverage for 0.2.6 only |
| --- | --- | --- |
| Windows x64 | Per-user NSIS installer with the WebView2 offline installer | Windows Server VM installs, Windows 11 WebView2, SQLite and recovery |
| macOS 13+ on Apple Silicon | Universal APP and DMG | macOS 15 arm64 installation, editing, Finder, backup and restore |
| macOS 13+ on Intel | Same universal packages | macOS 15 Intel installation and interactive checks |

Use [GitHub Releases](https://github.com/Rutboy/plumb/releases) for published downloads. No public release was available at this review. CI testing packages are unsigned.

## First use and backups

On first launch, Plumb opens today's journal in a personal workspace. Start typing to create the entry, or choose **New note** for a separate document. A checklist item in a note also appears in **Tasks**. Use **Meetings** for the calendar.

Plumb stores its database and media in `%APPDATA%\app.plumb.desktop` on Windows and `~/Library/Application Support/app.plumb.desktop` on macOS. Local files and backups are readable by your OS account. Store copies somewhere private, preferably on another device.

Before upgrading or uninstalling, choose **Settings → Storage → Create backup**. Keep the entire generated `Plumb-…` folder together. **Restore backup** replaces the current library across all workspaces. Save a separate copy first. A Markdown export alone leaves attachments behind. See [storage and recovery](docs/storage.md) for details.

## Run from source

Install Node.js 24, stable Rust and the [platform prerequisites](docs/build.md). Development uses the same library as an ordinary install by default. Follow the [isolated setup](docs/build.md#codex) for experiments.

```sh
git clone https://github.com/Rutboy/plumb.git
cd plumb
npm ci
npm run dev
```

Use the [Windows and macOS build commands](docs/build.md) to create a desktop package. The frontend uses React, TypeScript, Vite, Tailwind CSS, and a Milkdown-based editor. Tauri 2 and Rust provide the native shell and local operations, with SQLite for storage.

## Contribute

Report bugs in [Issues](https://github.com/Rutboy/plumb/issues) with the version, OS, architecture and steps to reproduce using sample data. Keep notes, backups and private paths out of reports. Use [Discussions](https://github.com/Rutboy/plumb/discussions) for questions and ideas. See the [contribution guide](CONTRIBUTING.md) for development and validation and the [security policy](SECURITY.md) for private vulnerability reports.

- [Architecture](docs/architecture.md)
- [Data model and backups](docs/storage.md)
- [Migration from KakDela](docs/migration.md)
- [Release validation](docs/release-validation.md)

## License and brand

The Plumb source code is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). See [Third-party notices](THIRD_PARTY_NOTICES.md) for components with their own terms. The source-code license does not automatically grant rights to the Plumb name, logo, or other brand assets.
