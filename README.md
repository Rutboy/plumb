# Plumb

Plumb is a local desktop workspace for Markdown notes, a daily journal, tasks and meetings. It opens to a personal workspace on first launch. Notes, versions, settings and calendar data live in SQLite, and attachments live in the same application data directory. The interface supports English and Russian.

## Run from source

Install Node.js 24 and the platform prerequisites in [Build and test](docs/build.md).

```sh
npm ci
npm run dev
```

In the app, use **New note** or **Ctrl/Cmd+N** to start a note, **Journal** to write by date, and **Ctrl/Cmd+F** or **Ctrl/Cmd+K** to find notes. **Settings → Backups** creates or restores a local copy of the library.

## Project documentation

- [Migration from KakDela](docs/migration.md)
- [Architecture](docs/architecture.md)
- [Data model and backups](docs/storage.md)
- [Build and test](docs/build.md)
- [Release validation](docs/release-validation.md)
- [Contributing](CONTRIBUTING.md)
- [Source provenance and license proposal](THIRD_PARTY_NOTICES.md)

The project is prepared for open-source release. A license for repository-owned code still needs the owner’s approval.
