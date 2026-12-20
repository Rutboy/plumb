# Plumb

Plumb is a free, open-source desktop workspace for notes, tasks, meetings, and personal knowledge. It opens directly into your workspace. You can write, search, organize your library, and make backups offline without creating an account.

## What you can do

- Write Markdown notes or keep a daily journal with a rich editor, wiki links, tags, and attachments.
- Organize your library with workspaces, folders, templates, search, and smart filters. Recover earlier versions of notes or restore items from the trash.
- Switch a folder between list and Kanban views. Each card opens its original note.
- Schedule and repeat Markdown checklist items. Move journal tasks between days with their nested content.
- View meetings by day, week, month or agenda. Import ICS files and link notes to events.
- Keep your notes and settings in a local SQLite database. Attachments stay on your device, and you can back up and restore your library from Settings.

![Plumb showing a new daily journal and the monthly calendar](docs/screenshots/journal.png)

The interface is available in English and Russian. CI has built the Windows x64 EXE and the universal macOS APP and DMG for Apple Silicon and Intel. Installed-app validation on macOS and public release signing and notarization are pending. Android and iOS apps are outside the current release scope. Plumb Cloud is planned as an optional paid service. The current app works locally and has no cloud sync.

## Install or build

See [GitHub Releases](https://github.com/Rutboy/plumb/releases) for published installers when available. To run or package Plumb from source, install Node.js 24 and the platform prerequisites in [Build and test](docs/build.md).

```sh
git clone https://github.com/Rutboy/plumb.git
cd plumb
npm ci
npm run dev
```

Use the [Windows and macOS build commands](docs/build.md) to create a desktop package. The frontend uses React, TypeScript, Vite, Tailwind CSS, and a Milkdown-based editor. Tauri 2 and Rust provide the native shell and local operations, with SQLite for storage.

## Contribute

Use [Issues](https://github.com/Rutboy/plumb/issues) for bugs and feature requests and [Discussions](https://github.com/Rutboy/plumb/discussions) for questions and ideas. See the [contribution guide](CONTRIBUTING.md) for development and validation and the [security policy](SECURITY.md) for private vulnerability reports.

- [Architecture](docs/architecture.md)
- [Data model and backups](docs/storage.md)
- [Migration from KakDela](docs/migration.md)
- [Release validation](docs/release-validation.md)

## License and brand

The Plumb source code is licensed under the [GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). See [Third-party notices](THIRD_PARTY_NOTICES.md) for components with their own terms. The source-code license does not automatically grant rights to the Plumb name, logo, or other brand assets. The planned Plumb Cloud service is outside the scope of this repository and its license.
