# Plumb

Plumb is a free, open-source desktop workspace for notes, tasks, meetings, and personal knowledge. It opens directly into your workspace. You can write, search, organize your library, and make backups offline without creating an account.

## What you can do

- Write Markdown notes or keep a daily journal with a rich editor, wiki links, tags, and attachments.
- Move Markdown, text files, folders or a KakDela ZIP into **Settings → Storage → Import notes**. Check destination workspaces and Journal matches before importing. **Export notes** saves a portable ZIP to Downloads. The note menu also exports Markdown and PDF. See [transfer rules and limits](docs/transfer.md).
- Optionally connect OpenAI or OpenRouter in **Settings → AI** to edit a selection or the current note. Submitting sends that text to the provider and can incur charges. Review changes before accepting them.
- Use **Chat** for conversations, voice prompts and saving replies or selections as notes. History and drafts stay in the local library. Sending uses the selected provider and this conversation's history. On send, Chat can look up notes, tasks, boards and meetings in the selected workspace or all workspaces. Matching content goes to the selected provider. File imports are local. URL subscriptions are excluded. Yandex and other CalDAV meetings require **Use meetings in Chat** for each connection. Chat sees only imported occurrences and reports incomplete coverage. Multi-step answers and evidence checks can cost extra. Ask reviews proposed changes before applying them. Auto permits changes for new requests in that conversation and offers guarded Undo. Attach documents, tables, audio or video for local preparation. After sending, the provider may receive extracted content and audio. Optional **Web search** can send earlier user messages in the same conversation and verified public links as well as text from selected attached documents for separate research. It can cost extra. See [Chat](docs/architecture.md#chat).
- Dictate an instruction for up to ten minutes. Choose **To text** to edit it or explicitly send it. **Transcribe** sends audio in short parts to the selected provider. **Create summary** also sends the transcript for summarization and adds the result after the recording when safe. **Create new summary** reuses the saved transcript and requests another summary. These operations can incur separate charges. See [audio processing and recovery](docs/architecture.md#audio-ai).
- Choose which workspace opens at startup. Organize your library with folders, templates, search, and smart filters. Recover earlier versions of notes or restore items from the trash.
- Switch a folder between list and Kanban views. Each card opens its original note.
- Schedule and repeat Markdown checklist items. Move journal tasks between days with their nested content.
- Plan meetings by day, week, month or agenda. Search across calendars, move or resize events, and manage recurring meetings and exceptions. Open meeting notes and recordings from the Journal.
- Preview and import local ICS files, subscribe to read-only ICS links, or connect Yandex Calendar and other CalDAV services. Connected calendars refresh automatically while Plumb is open. Create, edit or delete external meetings when the server allows it. See [calendar limits and privacy](docs/alpha-notes.md#known-limitations).
- Keep your notes and settings in a local SQLite database. Original attachments are stored locally, and you can back up and restore your library from Settings.

![A journal entry with a meeting and checklist in Plumb's Russian interface](docs/screenshots/journal.png)

![A week of meetings in the local calendar](docs/screenshots/meetings.png)

## Download and install · Скачать и установить

[Plumb 0.15.0 — Alpha](https://github.com/Rutboy/plumb/releases/tag/v0.15.0) is a prerelease. Download it from GitHub Releases using the links below.

[Plumb 0.15.0 — Alpha](https://github.com/Rutboy/plumb/releases/tag/v0.15.0) — предварительная версия. Ссылки ниже ведут на файлы этой версии в GitHub Releases.

| Platform · Платформа | v0.15.0 downloads · Файлы |
| --- | --- |
| Windows x64 | [NSIS installer · Установщик](https://github.com/Rutboy/plumb/releases/download/v0.15.0/Plumb_0.15.0_x64-setup.exe) |
| macOS 13+ · Apple Silicon (arm64) / Intel (x86_64) | [Universal DMG](https://github.com/Rutboy/plumb/releases/download/v0.15.0/Plumb_0.15.0_universal.dmg) · [Universal APP ZIP](https://github.com/Rutboy/plumb/releases/download/v0.15.0/Plumb-universal.app.zip) |
| Source · Исходный код | [plumb-source.zip](https://github.com/Rutboy/plumb/releases/download/v0.15.0/plumb-source.zip) |
| SHA-256 | [SHA256SUMS](https://github.com/Rutboy/plumb/releases/download/v0.15.0/SHA256SUMS) |

**English**

**Upgrading from 0.9.0 or earlier?** Save your work, choose **Settings → Storage → Create backup**, keep the entire backup folder separately and quit Plumb. Run the new installer over your Windows installation or replace the Mac app in **Applications**. On first launch Plumb migrates the library to schema 26. Check your notes, tasks, calendars, Chat and attachments before discarding the old backup. Keep the upgraded library separate from older versions.

Download your package and **SHA256SUMS** into the same folder and run the command below there. Compare your download’s SHA-256 with the matching line in **SHA256SUMS**. Stop if it differs.

- **Windows x64.** In PowerShell, run `Get-FileHash -Algorithm SHA256 .\Plumb_0.15.0_x64-setup.exe`. The installer is unsigned and includes the offline WebView2 installer. Run the verified EXE for your current user and open Plumb from Start. To uninstall, use **Settings → Apps → Installed apps → Plumb**.

  If SmartScreen displays an unrecognized app warning, verify that you downloaded Plumb from the official GitHub Releases page and that the SHA-256 checksum matches. If you trust the download, select **More info → Run anyway**, if this option is available.

- Windows WebView2 includes Microsoft Defender SmartScreen and sends diagnostic and security data to Microsoft as described in its privacy documentation. [WebView2 privacy](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy)
- **macOS 13+.** Run `shasum -a 256 Plumb_0.15.0_universal.dmg` or `shasum -a 256 Plumb-universal.app.zip`. Open the DMG or extract the ZIP, drag Plumb to **Applications** and open it there. Both packages contain the same universal app for Apple Silicon and Intel.
- **First launch on macOS.** Plumb has an ad-hoc signature, no Developer ID signature and no Apple notarization. If Gatekeeper cannot verify the developer and you trust the verified download, use **System Settings → Privacy & Security → Open Anyway** if offered. Stop if macOS reports damage or malware. [Apple’s instructions](https://support.apple.com/en-us/102445)
- **Recording on macOS.** Choose **Record** and allow microphone access when prompted. You can change this later in **System Settings → Privacy & Security → Microphone**.

See [known limitations](docs/alpha-notes.md#known-limitations) and [release validation](docs/release-validation.md).

**Русский**

**Встречи.** Планируйте день, неделю или месяц, ищите встречи в расписании, меняйте время и длительность, настраивайте повторы и исключения. Из Журнала можно открыть связанные заметки и аудиозаписи. Импортируйте файл ICS с предпросмотром, подпишитесь на календарь по ссылке или подключите Яндекс Календарь и другие сервисы CalDAV. Подключённые календари обновляются автоматически, пока Plumb открыт. Подписки доступны только для чтения. Создание, правка и удаление встреч CalDAV зависят от прав на сервере.

Чат учитывает встречи из файлов как локальные. Подписки по ссылке исключены. Для Яндекса и CalDAV доступ по умолчанию выключен. Включайте «Использовать встречи в Чате» только для тех подключений, данные которых вы готовы передать выбранному ИИ-провайдеру. Чат читает уже загруженные встречи и не меняет их на сервере.

**Обновление с 0.9.0 и более ранних версий.** Сохраните изменения, выберите **Настройки → Хранилище → Создать копию**, сохраните всю папку копии отдельно и закройте Plumb. Установите новую версию поверх прежней в Windows или замените приложение в «Программах» на Mac. При первом запуске Plumb обновит библиотеку до схемы 26. Проверьте заметки, задачи, календари, Чат и вложения. Не открывайте обновлённую библиотеку в старой версии.

Скачайте пакет и **SHA256SUMS** в одну папку и выполните в ней команду для своей системы. Сравните SHA-256 скачанного файла с соответствующей строкой в **SHA256SUMS**. При несовпадении не запускайте файл.

- **Windows x64.** Выполните в PowerShell `Get-FileHash -Algorithm SHA256 .\Plumb_0.15.0_x64-setup.exe`. Установщик без цифровой подписи включает офлайн-установщик WebView2. Запустите проверенный EXE для текущего пользователя и откройте Plumb из меню «Пуск». Для удаления откройте **Параметры → Приложения → Установленные приложения → Plumb**.

  Если SmartScreen предупреждает о неизвестном приложении, убедитесь, что Plumb скачан с официальной страницы GitHub Releases, а контрольная сумма SHA-256 совпадает. Если вы доверяете источнику, выберите **Подробнее → Выполнить в любом случае**, если эта возможность доступна.

- WebView2 в Windows включает Microsoft Defender SmartScreen и отправляет Microsoft диагностические данные и сведения для проверок безопасности в соответствии с документацией Microsoft. [Конфиденциальность WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy)
- **macOS 13+.** Выполните `shasum -a 256 Plumb_0.15.0_universal.dmg` или `shasum -a 256 Plumb-universal.app.zip`. Откройте DMG или распакуйте ZIP, перенесите Plumb в «Программы» и запустите оттуда. Оба пакета содержат одно и то же универсальное приложение для Apple Silicon и Intel.
- **Первый запуск на macOS.** У Plumb есть ad-hoc подпись. Подписи Developer ID и нотаризации Apple нет. Если Gatekeeper не может проверить разработчика, вы доверяете источнику и хеш совпал, выберите **Системные настройки → Конфиденциальность и безопасность → Всё равно открыть**, если кнопка доступна. При сообщении о повреждении или вредоносном ПО остановитесь. [Инструкция Apple](https://support.apple.com/ru-ru/102445)
- **Запись на macOS.** Нажмите «Записать» и разрешите доступ к микрофону по запросу. Изменить разрешение можно в разделе **Системные настройки → Конфиденциальность и безопасность → Микрофон**.

См. [известные ограничения](docs/alpha-notes.md#known-limitations) и [результаты проверок](docs/release-validation.md) на английском языке.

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
