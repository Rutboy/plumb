# Plumb

Plumb is a free, open-source desktop app for keeping work notes, tasks and meetings together. Start in today’s journal, follow a link to a project note or turn a checklist into a plan. Your library stays on your computer. You can write, search, plan and back up your work offline without an account.

Available in English and Russian for Windows and macOS.

![Plumb Journal showing the day’s launch notes, checklist and meetings](docs/screenshots/journal.png)

## Download Plumb 0.20.0 · Скачать Plumb 0.20.0

[Release notes and all files · Описание и все файлы](https://github.com/Rutboy/plumb/releases/tag/v0.20.0) · [Installation](#install-and-update) · [Установка и обновление](#установка-и-обновление)

| Platform · Платформа | Download · Скачать |
| --- | --- |
| Windows x64 | [Windows installer (EXE) · Установщик](https://github.com/Rutboy/plumb/releases/download/v0.20.0/Plumb_0.20.0_x64-setup.exe) |
| macOS 13+ · Apple Silicon & Intel | [Universal DMG](https://github.com/Rutboy/plumb/releases/download/v0.20.0/Plumb_0.20.0_universal.dmg) · [Universal APP ZIP](https://github.com/Rutboy/plumb/releases/download/v0.20.0/Plumb-universal.app.zip) |
| Source · Исходный код | [Plumb](https://github.com/Rutboy/plumb/releases/download/v0.20.0/plumb-source.zip) · [FFmpeg 8.1.4](https://github.com/Rutboy/plumb/releases/download/v0.20.0/ffmpeg-8.1.4.tar.xz) |
| Checksums · Контрольные суммы | [SHA256SUMS](https://github.com/Rutboy/plumb/releases/download/v0.20.0/SHA256SUMS) |

## What you can do

**Local transcription in the 0.21.0 source build.** The downloads above are the
published 0.20.0 release. In **Settings → AI → Transcription**, select **Local
model — TinyASR** and install the 39.2 MB package. Once installed, dictation
and transcription work offline without an API key on your computer. Use automatic
English/Russian detection or select English, Russian or Ukrainian. Choose a language
for short clips and recordings with several languages.

Dictate into Chat or the editor, transcribe a recording in a note, or open an audio
or video attachment in Chat and transcribe its audio directly. You can copy the
text without sending a message. Switching providers keeps the model. Remove it
from the same settings to free 44.9 MB. Reinstalling requires internet access.

- **Keep a daily journal.** Start typing to create today’s entry. Open the day’s meetings and move unfinished tasks to another date with their nested items.
- **Build a knowledge base.** Write Markdown in a rich editor, link related notes with wiki links and find them with search, tags and filters. Organize workspaces with folders and templates, choose a startup workspace and recover earlier versions or items in Trash.
- **Plan a project.** Switch a folder to Kanban and move cards between columns. Each card opens the original note. Checklist items also appear in Tasks, where you can schedule them and set repeats.
- **Run meetings.** View a day, week, month or agenda. Search calendars, reschedule meetings and manage recurring events and exceptions. Keep notes and recordings with the meeting.
- **Work with media.** Attach files, edit images, record audio and extract audio from video locally. Continue writing or switch workspaces while a media import runs in the background.
- **Move your notes.** Preview Markdown, text, folders or ZIP imports, including KakDela archives. Export one note as Markdown or PDF, or take a portable ZIP with linked media. See [formats and limits](docs/transfer.md).
- **Ask about your work.** Connect OpenAI or OpenRouter to ask Chat about notes, board cards, deadlines or meetings. Follow citations back to the source, review proposed edits or save a reply as a note. **External AI requires internet access and may cost money.**
- **Manage local storage.** See what uses disk space, review unused files before removing them and make a backup of the whole library.

## Inside Plumb

### Notes

![Markdown editor with a project note and the workspace folder tree](docs/screenshots/notes.png)

### Kanban

![Launch work organized as note cards across several Kanban columns](docs/screenshots/kanban.png)

### Tasks

![Project tasks with different due dates and completion states](docs/screenshots/tasks.png)

### Meetings

![Weekly calendar with scheduled project meetings](docs/screenshots/meetings.png)

### AI Chat

![Chat conversation using the launch workspace as context](docs/screenshots/chat.png)

The conversation is a scripted example in a local test library. No provider generated the reply.

## Install and update

**Before updating from 0.15.0 or earlier**, save your work, choose **Settings → Storage → Create backup**, keep the entire backup folder separately and quit Plumb. Run the new installer over your Windows installation or replace the Mac app in **Applications**. On first launch Plumb migrates the library to schema **28**. Check your notes, tasks, calendars, Chat and attachments. Keep the backup and never open the upgraded library in an older version.

Download your package and **SHA256SUMS** into the same folder and run the command below there. Compare your download’s SHA-256 with the matching line in **SHA256SUMS**. Stop if it differs.

- **Windows x64.** In PowerShell, run `Get-FileHash -Algorithm SHA256 .\Plumb_0.20.0_x64-setup.exe`. The per-user NSIS installer is unsigned and includes the offline WebView2 installer. Run the verified EXE for your current user and open Plumb from Start. To uninstall, use **Settings → Apps → Installed apps → Plumb**.

  If SmartScreen displays an unrecognized app warning, verify that you downloaded Plumb from the official GitHub Releases page and that the SHA-256 checksum matches. If you trust the download, select **More info → Run anyway**, if this option is available.

- Windows WebView2 includes Microsoft Defender SmartScreen and sends diagnostic and security data to Microsoft as described in its privacy documentation. [WebView2 privacy](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy)
- **macOS 13+.** Run `shasum -a 256 Plumb_0.20.0_universal.dmg` or `shasum -a 256 Plumb-universal.app.zip`. Open the DMG or extract the ZIP, drag Plumb to **Applications** and open it there. Both packages contain the same universal app for Apple Silicon and Intel.
- **First launch on macOS.** Plumb has an ad-hoc signature, no Developer ID signature and no Apple notarization. If Gatekeeper cannot verify the developer and you trust the verified download, use **System Settings → Privacy & Security → Open Anyway** if offered. Stop if macOS reports damage or malware. [Apple’s instructions](https://support.apple.com/en-us/102445)
- **Recording on macOS.** Choose **Record** and allow microphone access when prompted. You can change this later in **System Settings → Privacy & Security → Microphone**.

## Установка и обновление

**Обновление с 0.15.0 и более ранних версий.** Сохраните изменения, выберите **Настройки → Хранилище → Создать копию**, сохраните всю папку копии отдельно и закройте Plumb. Установите новую версию поверх прежней в Windows или замените приложение в «Программах» на Mac. При первом запуске Plumb обновит библиотеку до схемы **28**. Проверьте заметки, задачи, календари, Чат и вложения. Не открывайте обновлённую библиотеку в старой версии.

Скачайте пакет и **SHA256SUMS** в одну папку и выполните в ней команду для своей системы. Сравните SHA-256 скачанного файла с соответствующей строкой в **SHA256SUMS**. При несовпадении не запускайте файл.

- **Windows x64.** Выполните в PowerShell `Get-FileHash -Algorithm SHA256 .\Plumb_0.20.0_x64-setup.exe`. Установщик NSIS без цифровой подписи включает офлайн-установщик WebView2. Запустите проверенный EXE для текущего пользователя и откройте Plumb из меню «Пуск». Для удаления откройте **Параметры → Приложения → Установленные приложения → Plumb**.

  Если SmartScreen предупреждает о неизвестном приложении, убедитесь, что Plumb скачан с официальной страницы GitHub Releases, а контрольная сумма SHA-256 совпадает. Если вы доверяете источнику, выберите **Подробнее → Выполнить в любом случае**, если эта возможность доступна.

- WebView2 в Windows включает Microsoft Defender SmartScreen и отправляет Microsoft диагностические данные и сведения для проверок безопасности в соответствии с документацией Microsoft. [Конфиденциальность WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy)
- **macOS 13+.** Выполните `shasum -a 256 Plumb_0.20.0_universal.dmg` или `shasum -a 256 Plumb-universal.app.zip`. Откройте DMG или распакуйте ZIP, перенесите Plumb в «Программы» и запустите оттуда. Оба пакета содержат одно и то же универсальное приложение для Apple Silicon и Intel.
- **Первый запуск на macOS.** У Plumb есть ad-hoc подпись. Подписи Developer ID и нотаризации Apple нет. Если Gatekeeper не может проверить разработчика, вы доверяете источнику и хеш совпал, выберите **Системные настройки → Конфиденциальность и безопасность → Всё равно открыть**, если кнопка доступна. При сообщении о повреждении или вредоносном ПО остановитесь. [Инструкция Apple](https://support.apple.com/ru-ru/102445)
- **Запись на macOS.** Нажмите «Записать» и разрешите доступ к микрофону по запросу. Изменить разрешение можно в разделе **Системные настройки → Конфиденциальность и безопасность → Микрофон**.

**Локальная транскрибация в сборке из исходников 0.21.0.** Ссылки в начале страницы ведут на опубликованную версию 0.20.0. В новой сборке откройте **Настройки → ИИ → Транскрибация**, выберите **Локальная модель — TinyASR** и установите комплект на 39,2 МБ. После этого для распознавания не нужны интернет и API-ключ. Автоматический режим различает русский и английский. Вручную можно выбрать и украинский. Для короткой записи лучше указать язык. На записи с несколькими языками возможны ошибки.

Диктуйте в Чате и редакторе, расшифровывайте запись в заметке или откройте аудио- или видеофайл в Чате и запустите расшифровку прямо из карточки. Текст можно скопировать без отправки сообщения. Отдельно выбранный облачный провайдер речи получает аудио и может взимать плату. Отправка сообщения и создание сводки передают текст внешнему ИИ. Смена провайдера сохраняет модель. Чтобы освободить 44,9 МБ, удалите её в настройках. Для повторной установки понадобится интернет. Сохранённые расшифровки останутся в библиотеке.

**Встречи.** Планируйте день, неделю или месяц, ищите встречи в расписании, меняйте время и длительность, настраивайте повторы и исключения. Из Журнала можно открыть связанные заметки и аудиозаписи. Импортируйте файл ICS с предпросмотром, подпишитесь на календарь по ссылке или подключите Яндекс Календарь и другие сервисы CalDAV. Подключённые календари обновляются автоматически, пока Plumb открыт. Подписки доступны только для чтения. Создание, правка и удаление встреч CalDAV зависят от прав на сервере.

Чат учитывает встречи из файлов как локальные. Подписки по ссылке исключены. Для Яндекса и CalDAV доступ по умолчанию выключен. Включайте «Использовать встречи в Чате» только для тех подключений, данные которых вы готовы передать выбранному ИИ-провайдеру. Чат читает уже загруженные встречи и не меняет их на сервере.

[Результаты проверок и ограничения](docs/release-validation.md) приведены на английском языке.

## Your library and backups

Plumb stores its SQLite database and media in `%APPDATA%\app.plumb.desktop` on Windows and `~/Library/Application Support/app.plumb.desktop` on macOS. Local files and backups are readable by your OS account. Keep copies private, preferably on another device.

In **Settings → Storage**, check usage by workspace and review shared and unassigned media. Cleanup is manual. Older attachments without a recorded checksum count toward usage but cannot be removed by cleanup. See [how Plumb checks unused files](docs/storage.md#managed-storage-and-cleanup).

Before upgrading or uninstalling, choose **Create backup**. Keep the entire generated `Plumb-…` folder together. **Restore backup** replaces the library across all workspaces. Save a separate copy first. Reconnect calendar accounts and subscriptions after restoring and review memory settings. A portable ZIP leaves out history, Chat and calendars. An individual Markdown export leaves attachments behind. See [storage and recovery](docs/storage.md).

### Optional online services and privacy

Plumb keeps provider and calendar credentials outside library backups.
It uses Keychain on macOS and Credential Manager on Windows. If Windows
reports error 8 while creating a new entry, Plumb can protect that entry
with Windows DPAPI for the current user. See [device credentials](docs/storage.md#device-credentials).

Ключи ИИ и данные доступа к календарям хранятся отдельно от резервных копий
библиотеки. В macOS используется Связка ключей, в Windows — Диспетчер учётных
данных. Если при создании новой записи Windows возвращает код 8, Plumb защищает
эту запись с помощью DPAPI для текущего пользователя Windows.

- **Calendars.** Preview and import local ICS files, subscribe to read-only ICS links or connect Yandex Calendar and other CalDAV services. Connected calendars refresh while Plumb is open. Creating, editing and deleting external events depends on server permissions. This does not sync your whole library.
- **AI and Chat.** Add your own provider in **Settings → AI**. Editor requests send the selection or current note. Chat stores history and drafts locally. Sending a message can share conversation history, matching content from the chosen workspace or all workspaces, extracted files and audio. Local ICS imports are searchable. URL subscriptions are excluded. External meetings require **Use meetings in Chat** for each connection. Chat sees only imported occurrences and flags incomplete coverage.
- **Controls and costs.** In Ask mode, review changes before applying them. Auto allows changes for new requests in that conversation and offers guarded Undo. Optional web search can send earlier prompts, verified public links and selected document text for research. Multi-step searches and evidence checks can cost extra. See [Chat and data access](docs/architecture.md#chat).
- **Voice and recordings.** Dictate for up to ten minutes and convert to editable text. Choose the speech provider separately from Chat. TinyASR processes audio locally. OpenAI and OpenRouter receive audio in parts when selected for transcription. Sending a message or requesting a summary shares text with the text provider. Cloud operations may incur charges. See [audio processing and recovery](docs/architecture.md#audio-ai).

### Known limits

Some provider, credential storage, calendar refresh and recovery scenarios remain unverified. Plumb supports one active Yandex account and one other CalDAV account. Complex series have editing limits. Invitations, RSVP and splitting a series are unavailable. An interruption before saving can lose recent changes, especially unsaved metadata and media. See [release validation and platform limits](docs/release-validation.md) and the [calendar contract](docs/architecture.md#calendar-sources).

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
