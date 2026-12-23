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

## Download and install · Скачать и установить

The current published alpha is [Plumb v0.2.7](https://github.com/Rutboy/plumb/releases/tag/v0.2.7). GitHub Releases is the official download channel. Use the versioned release page for this prerelease.

Текущая опубликованная альфа — [Plumb v0.2.7](https://github.com/Rutboy/plumb/releases/tag/v0.2.7). Скачивайте её со страницы этой версии в GitHub Releases.

| Platform · Платформа | v0.2.7 downloads · Файлы |
| --- | --- |
| Windows x64 | [NSIS installer · Установщик](https://github.com/Rutboy/plumb/releases/download/v0.2.7/Plumb_0.2.7_x64-setup.exe) |
| macOS 13+ · Apple Silicon (arm64) / Intel (x86_64) | [Universal DMG](https://github.com/Rutboy/plumb/releases/download/v0.2.7/Plumb_0.2.7_universal.dmg) · [Universal APP ZIP](https://github.com/Rutboy/plumb/releases/download/v0.2.7/Plumb-universal.app.zip) |
| SHA-256 | [SHA256SUMS](https://github.com/Rutboy/plumb/releases/download/v0.2.7/SHA256SUMS) |

**English**

- **Windows.** The 0.2.7 installer is unsigned and includes the offline WebView2 installer. Check its SHA-256 with `Get-FileHash .\Plumb_0.2.7_x64-setup.exe`, then run it and open Plumb from Start. If SmartScreen shows an unrecognized-app warning and you trust the official download, choose **More info → Run anyway** if available. To uninstall, use **Settings → Apps → Installed apps → Plumb**.
- Windows WebView2 includes Microsoft Defender SmartScreen and sends diagnostic and security data to Microsoft as described in its privacy documentation. [WebView2 privacy](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy)
- **macOS.** The 0.2.7 APP lacks a complete bundle signature and Apple notarization. Gatekeeper can block launch. The next candidate is configured for ad-hoc signing and awaits browser and Finder acceptance. For a verified candidate, compare the DMG hash with `shasum -a 256 <downloaded-file>`, open it in Finder, drag Plumb to **Applications** and try opening it there. For an unidentified-developer warning, use **System Settings → Privacy & Security → Open Anyway** if macOS offers it and you trust the download. Stop if the hash differs or macOS reports damage or malware. [Apple's instructions](https://support.apple.com/en-us/102445)
- Create a full backup in **Settings → Storage → Create backup** before updating. See the [alpha notes](docs/alpha-notes.md) and [release validation](docs/release-validation.md).

**Русский**

- **Windows.** Установщик 0.2.7 без цифровой подписи включает офлайн-установщик WebView2. Сравните SHA-256 файла командой `Get-FileHash .\Plumb_0.2.7_x64-setup.exe`, запустите установщик и откройте Plumb из меню «Пуск». Если SmartScreen предупреждает о неизвестном приложении, вы доверяете официальной загрузке и кнопка доступна, выберите **Подробнее → Выполнить в любом случае**. Для удаления откройте **Параметры → Приложения → Установленные приложения → Plumb**.
- WebView2 в Windows включает Microsoft Defender SmartScreen и отправляет Microsoft диагностические данные и сведения для проверок безопасности в соответствии с документацией Microsoft. [Конфиденциальность WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy)
- **macOS.** У APP из 0.2.7 отсутствуют полноценная подпись бандла и нотаризация Apple. Gatekeeper может заблокировать запуск. Для следующего кандидата настроена ad-hoc подпись, приёмка скачивания в браузере и запуска из Finder ожидается. Для проверенного кандидата сравните хеш DMG с помощью `shasum -a 256 <скачанный-файл>`, откройте DMG в Finder, перетащите Plumb в «Программы» и попробуйте запустить. При предупреждении о неподтверждённом разработчике, если вы доверяете загрузке и macOS предлагает эту возможность, выберите **Системные настройки → Конфиденциальность и безопасность → Всё равно открыть**. При несовпадении хеша или сообщении о повреждении либо вредоносном ПО остановитесь. [Инструкция Apple](https://support.apple.com/ru-ru/102445)
- Перед обновлением сделайте полную резервную копию в **Настройки → Хранилище → Создать резервную копию**.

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
