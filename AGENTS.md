# Plumb engineering instructions

- Keep Plumb self-contained. Treat the adjacent KakDela checkout as a read-only reference. Never load its node_modules, configuration, database, assets or credentials during a Plumb build or at runtime.
- Keep the installed app account-free and offline. Bundle UI assets, and use Tauri IPC for local operations. The Vite server belongs to development.
- Keep editor syntax compatible with the inherited Markdown model. Preserve existing bytes until the user actually edits a document. Keep application translations out of user content.
- Preserve the boundary between React product logic, typed IPC, the SQLite store and native dialogs/media adapters. Use narrow capabilities on the main window and validate file identifiers and paths.
- Use sequential transactional migrations in `src-tauri/migrations`. Protect existing notes, attachments and backups when changing a schema or file operation.
- Keep dependency lockfiles and third-party notices current. Preserve the `AGPL-3.0-only` license and existing upstream notices. Obtain the project owner's approval before publishing releases.
- Use synthetic data for tests and screenshots. Keep application libraries, backups, credentials, signing files and generated bundles out of Git.
- Before completion, run TypeScript, relevant tests and the build. Distinguish frontend checks, native tests and product scenarios verified from an installed bundle.
